/**
 * WorkItem runtime：单写者串行队列 + 认领 CAS + lease 续租 / 过期回收（方案 §2.2 / §2.3 / §2.5）。
 *
 * 这一层是**写操作的单写者门面**：六个 WorkItem 工具的写（create / update / submit / cancel）在这里
 * 包成异步方法排队执行；认领（claim）、续租（renewLeases）、回收（sweepExpiredLeases /
 * recoverOnStartup）也在同一条队列上。一个 runtime 实例共用一条 FIFO 串行队列（`SerialQueue`），
 * 「一次只执行一个事务」：队列任务之间不交叉，任务里的写事务由 `withImmediateTransaction` 同步闭合。
 *
 * 事务口径：
 * - 业务写（create / update / submit / cancel）：队列里直接调 `createWorkitemTools` 的同步工具，
 *   它们内部都走唯一写入入口 `writeWorkitem`；
 * - 认领 CAS：`UPDATE ... WHERE id = ? AND state = 'queued'`，`rowsAffected = 1` 才算认领成功
 *   （方案 §2.2；串行队列是第一道保险，CAS 与 `ux_workitems_session_working` 是第二道）；
 * - 续租：`UPDATE ... WHERE id = ? AND state = 'working' AND lease_id = ?`，只续读快照时那条 lease；
 * - 回收：按 `attempt` / `max_attempts` 分支，`attempt < max_attempts` 清 lease 回 `queued`，
 *   `attempt >= max_attempts` 落 `failed`（`reason = 'lease_expired'`）；
 * - 派发失败释放：`releaseLease(id, leaseId)`——调度器（dev04）在 ensureSession / followup 失败后调它，
 *   `UPDATE ... WHERE id = ? AND state = 'working' AND lease_id = ?` 清 lease；落哪按 `attempt / max_attempts`
 *   分支（方案 §2.2 / §2.5，Leader 追认 2026-12-20）：`attempt < max_attempts` → 回 `queued`（attempt /
 *   started_at 保留，下一次认领再 +1），`attempt >= max_attempts` → `failed` + `reason = 'dispatch_failed'` +
 *   `finished_at`。
 *
 * 会话 live 的判定不归这一层：由注入的 `isSessionLive` 探针回答（dev04 调度器提供；本卡单测自己模拟）。
 * 探针缺省「永远不 live」——没有接线时 lease 不会被续，过期后被回收，不会把 lease 挂死在 working 上。
 *
 * 方案没写死、本卡先定的两处（交付说明里列为待 Leader 裁定）：
 * - `lease_lost` 错误形状在 `workitem-tools.ts`（`WorkitemError('lease_lost')`，`field='lease_id'`）；
 * - 回收入口是两个方法：tick 用 `sweepExpiredLeases()`（`lease_until < now`），Host 启动用
 *   `recoverOnStartup()`（上一进程留下的 `working` 全部按过期回收，不看 `lease_until`）。
 *
 * 读（`workitem_list` / `workitem_get`）不排队：单写者只约束写；读直接走同步工具。
 */
import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { WorkitemError, assertTransition, type WorkItem } from '../domain/workitem.js'
import { requireText } from '../domain/validation.js'
import { withImmediateTransaction } from '../store/connection.js'
import { asRecord, textOf } from '../tools/row-values.js'
import { listWorkitems, persistWorkitem, readWorkitem } from '../tools/workitem-rows.js'
import {
  createWorkitemTools,
  type WorkitemCancelArgs,
  type WorkitemCreateArgs,
  type WorkitemGetArgs,
  type WorkitemListArgs,
  type WorkitemSubmitArgs,
  type WorkitemUpdateArgs,
} from '../tools/workitem-tools.js'
import { SerialQueue } from './serial-queue.js'

/** `lease_ttl` 的缺省值（毫秒）：方案 §2.5 / §5.2 写 60s。 */
export const DEFAULT_LEASE_TTL_MS = 60_000

/** `lease_ttl` 的上界（24h）：再大 `new Date(now + ttl).toISOString()` 会越出 Date 范围抛裸 `RangeError`；超出按 `invalid_argument` 拒。 */
export const MAX_LEASE_TTL_MS = 24 * 60 * 60 * 1000

/** lease 过期到上限落 `failed` 时写进 `reason` 的固定文本（方案 §2.5：`lease_expired`）。 */
export const LEASE_EXPIRED_REASON = 'lease_expired'

/**
 * 派发失败（ensure / followup 失败）且 `attempt >= max_attempts` 时落 `failed` 写进 `reason` 的固定文本
 * （Leader 追认 2026-12-20，非人工拍板；方案 §2.2 / §2.5）。与 `lease_expired` 区分开：一个是 lease 到期，
 * 一个是派发投不出去。
 */
export const DISPATCH_FAILED_REASON = 'dispatch_failed'

/** 会话标识：方案 §2.1 路由键 = `to` + `project_id`（`from` 不参与路由）。 */
export interface WorkitemSessionRef {
  project_id: string
  to: string
}

/**
 * 「会话是否 live」探针（dev04 调度器提供）：true 才给该会话的 `working` 工单续租。
 * 允许同步返回或 Promise；探针抛错不吞——异常直接冒给调用方，本轮不续租（让调用方决定怎么处置）。
 */
export type SessionLiveProbe = (session: WorkitemSessionRef) => boolean | Promise<boolean>

/** 构造 runtime 的依赖：与六个工具同源（db / from / now / nextId），另加 lease 与会话探针。 */
export interface WorkitemRuntimeDeps {
  /** store 连接（要已 migrate）；runtime 不自己开 / 关连接。 */
  db: DatabaseSync
  /** 调用方身份，`workitem_create` 的 `from` 取它（同 `WorkitemToolDeps.from`）。 */
  from: string | (() => string)
  /** 时钟；缺省 `() => new Date()`，时间一律 `toISOString()`（RFC3339 毫秒 UTC）。 */
  now?: () => Date
  /** 工单 id 生成器；缺省 `w_<uuid>`（同工具层）。 */
  nextId?: () => string
  /** lease id 生成器；缺省 `lease_<uuid>`。 */
  nextLeaseId?: () => string
  /** lease 时长（毫秒）；缺省 60_000（方案 §5.2 的 `lease_ttl: 60s`），上界 24h（`MAX_LEASE_TTL_MS`），超界报 `invalid_argument` / `field = 'lease_ttl'`。 */
  leaseTtlMs?: number
  /**
   * 新建工单的 `max_attempts`（方案 §5.2 的 `max_attempts: 300` 配置，由接线层注入）；缺省 300。
   * 透传给 `createWorkitemTools`——回收 / 释放分支读的是工单行上的 `max_attempts`，只有**新落库**的工单吃这份配置。
   */
  maxAttempts?: number
  /** 会话是否 live 的探针；缺省永远 false（不续租，过期后由回收处理）。 */
  isSessionLive?: SessionLiveProbe
}

/** 认领失败的原因：`not_found` 工单不存在；`not_queued` 当前不是 queued（已被认领 / 终态）；`session_busy` 同会话已有别的 working；`conflict` CAS 没命中（第二道保险）。 */
export type ClaimConflictReason = 'not_found' | 'not_queued' | 'session_busy' | 'conflict'

/** 认领结果（方案 §2.2）：`claimed: true` 带认领后的整行；失败带原因与当时读到的工单。 */
export type ClaimOutcome =
  | { claimed: true; workitem: WorkItem }
  | { claimed: false; reason: ClaimConflictReason; workitem: WorkItem | null }

/** 释放没命中的原因：`not_found` 工单不存在；`not_working` 当前不是 working；`lease_mismatch` 不是认领时那条 lease；`conflict` CAS 没命中（第二道保险）。 */
export type ReleaseConflictReason = 'not_found' | 'not_working' | 'lease_mismatch' | 'conflict'

/**
 * 释放一次认领的结果（方案 §2.2 的派发失败分支）。
 *
 * `released: true` 时 `state` 说明落到哪：`attempt < max_attempts` → `queued`（等下一次派发）；
 * `attempt >= max_attempts` → `failed`（`reason = 'dispatch_failed'`，终态）。`released: false` 带没命中的原因与当时读到的工单。
 */
export type ReleaseOutcome =
  | { released: true; state: 'queued' | 'failed'; workitem: WorkItem }
  | { released: false; reason: ReleaseConflictReason; workitem: WorkItem | null }

/** 一次 lease 回收的结果：回了 queued 的与落 failed 的工单 id。 */
export interface LeaseSweepResult {
  requeued: string[]
  failed: string[]
}

/** runtime 的门面：写操作（含 lease）全部排同一条串行队列；读直接透传工具。 */
export interface WorkitemRuntime {
  workitem_create(input: WorkitemCreateArgs): Promise<WorkItem>
  workitem_list(input?: WorkitemListArgs): WorkItem[]
  workitem_get(input: WorkitemGetArgs): WorkItem
  workitem_update(input: WorkitemUpdateArgs): Promise<WorkItem>
  workitem_submit(input: WorkitemSubmitArgs): Promise<WorkItem>
  workitem_cancel(input: WorkitemCancelArgs): Promise<WorkItem>
  /** 认领 CAS：queued → working，写 lease / attempt + 1 / started_at。 */
  claim(id: string): Promise<ClaimOutcome>
  /** 给「working 且会话 live」的工单续租；返回续上的工单 id。 */
  renewLeases(): Promise<string[]>
  /**
   * 释放一次认领（派发失败用，方案 §2.2）：`working` 且 `lease_id` 匹配才动手，走同一条串行队列的
   * `BEGIN IMMEDIATE`。落哪按 `attempt / max_attempts` 分支：`attempt < max_attempts` 清 lease 回 `queued`
   * （attempt / started_at 保留，下一次认领再 `attempt + 1`）；`attempt >= max_attempts` 落 `failed`、
   * `reason = 'dispatch_failed'`、写 `finished_at`、清 lease（与过期回收的 `lease_expired` 区分）。
   */
  releaseLease(id: string, leaseId: string): Promise<ReleaseOutcome>
  /** 定时 tick 的回收：`lease_until < now` 的 working 按 attempt / max_attempts 回收。 */
  sweepExpiredLeases(): Promise<LeaseSweepResult>
  /** Host 启动的回收：上一进程留下的 working 全部按过期回收（不看 lease_until）。 */
  recoverOnStartup(): Promise<LeaseSweepResult>
  /**
   * 在同一个串行队列里跑自定义写操作（后续审核决定 / 调度动作复用同一条队列的入口）。
   * 回调里**不要**再调本 runtime 的异步写方法（会等自己，队列直接拒 `SerialQueueReentrancyError`）。
   */
  runWrite<T>(operation: () => T | Promise<T>): Promise<T>
}

/** 建 runtime：一份 deps 建出六个工具 + 一条串行队列 + lease 相关方法。 */
export function createWorkitemRuntime(deps: WorkitemRuntimeDeps): WorkitemRuntime {
  const { db } = deps
  const now = deps.now ?? ((): Date => new Date())
  const leaseTtlMs = deps.leaseTtlMs ?? DEFAULT_LEASE_TTL_MS
  if (!Number.isSafeInteger(leaseTtlMs) || leaseTtlMs <= 0 || leaseTtlMs > MAX_LEASE_TTL_MS) {
    throw new WorkitemError(
      'invalid_argument',
      'leaseTtlMs 必须是 1..' +
        MAX_LEASE_TTL_MS +
        ' 的正整数（毫秒），收到 ' +
        JSON.stringify(leaseTtlMs),
      'lease_ttl',
    )
  }
  const nextLeaseId = deps.nextLeaseId ?? ((): string => 'lease_' + randomUUID())
  const isSessionLive: SessionLiveProbe = deps.isSessionLive ?? ((): boolean => false)
  const tools = createWorkitemTools({
    db,
    from: deps.from,
    now: deps.now,
    nextId: deps.nextId,
    // max_attempts 的校验与缺省在工具层一份（这里只透传，不复制一份判定）
    ...(deps.maxAttempts === undefined ? {} : { maxAttempts: deps.maxAttempts }),
  })
  const queue = new SerialQueue()

  /** 认领：`BEGIN IMMEDIATE` 里读现状 → 预检（状态 / 同会话占用）→ 条件 UPDATE（CAS）→ 读回。 */
  const claim = (id: string): Promise<ClaimOutcome> =>
    queue.run(() => {
      // 入参校验放进队列任务里：异步方法统一以 rejected Promise 报错，不在调用栈上同步抛
      const workitemId = requireText(id, 'id', { trim: true })
      return withImmediateTransaction(db, (): ClaimOutcome => {
        const current = readWorkitem(db, workitemId)
        if (current === null) return { claimed: false, reason: 'not_found', workitem: null }
        if (current.state !== 'queued') {
          return { claimed: false, reason: 'not_queued', workitem: current }
        }
        // 一 session 同时只派一个（方案 §2.2）：同 (project_id, to) 已有 working 就不给认领；
        // 预检把「撞唯一索引」变成可判定的冲突结果（唯一索引本身仍是第二道保险）。
        // **判据必须与 src/store/schema.ts 的 ux_workitems_session_working 同源**：列 (project_id, "to")
        // + 部分索引条件 state = 'working'；改索引时这里同步改（tests/workitem-runtime.spec.ts 有交叉断言会红）。
        const busy = db
          .prepare(
            'SELECT 1 AS found FROM workitems WHERE project_id = ? AND "to" = ? AND state = ? LIMIT 1',
          )
          .get(current.project_id, current.to, 'working')
        if (busy !== undefined) return { claimed: false, reason: 'session_busy', workitem: current }
        const at = now()
        const nowIso = at.toISOString()
        const leaseUntilIso = new Date(at.getTime() + leaseTtlMs).toISOString()
        // lease_id 在事务里取：与落库值同源，不在事务外产生会影响落库的值
        const leaseId = requireText(nextLeaseId(), 'lease_id', { trim: true })
        const result = db
          .prepare(
            "UPDATE workitems SET state = 'working', lease_id = ?, lease_until = ?, attempt = attempt + 1," +
              ' started_at = ?, updated_at = ? WHERE id = ? AND state = ?',
          )
          .run(leaseId, leaseUntilIso, nowIso, nowIso, workitemId, 'queued')
        if (Number(result.changes) !== 1) {
          // CAS 没命中：读回当前行给调用方看（正常走不到：预检与 UPDATE 在同一个写事务里）
          return { claimed: false, reason: 'conflict', workitem: readWorkitem(db, workitemId) }
        }
        const claimed = readWorkitem(db, workitemId)
        if (claimed === null) {
          throw new WorkitemError('not_found', '工单 ' + workitemId + ' 认领后读不到', 'id')
        }
        return { claimed: true, workitem: claimed }
      })
    })

  /**
   * 释放一次认领（派发失败时调度器调它）：`working` 且 `lease_id` 匹配才动手，落哪按 `attempt / max_attempts` 分支。
   *
   * 与认领对称：`BEGIN IMMEDIATE` 里读现状 → 预检（状态 / lease 匹配）→ 分支出下一版 → 条件 UPDATE 看
   * `changes === 1` → 读回。预检把「lease 已被回收 / 换了新 lease」变成可判定的 `lease_mismatch`，
   * 条件 UPDATE 仍是第二道保险。两个分支与过期回收的同名分支同形（方案 §2.5）：
   * - `attempt < max_attempts`：清 lease 回 `queued`（attempt / started_at 保留，下一次认领再 +1）；
   * - `attempt >= max_attempts`：落 `failed`、`reason = 'dispatch_failed'`、写 `finished_at`、清 lease
   *   （Leader 追认 2026-12-20，非人工拍板；与过期回收的 `lease_expired` 区分）。
   */
  const releaseLease = (id: string, leaseId: string): Promise<ReleaseOutcome> =>
    queue.run(() => {
      const workitemId = requireText(id, 'id', { trim: true })
      const lease = requireText(leaseId, 'lease_id', { trim: true })
      return withImmediateTransaction(db, (): ReleaseOutcome => {
        const current = readWorkitem(db, workitemId)
        if (current === null) return { released: false, reason: 'not_found', workitem: null }
        if (current.state !== 'working') {
          return { released: false, reason: 'not_working', workitem: current }
        }
        if (current.lease_id !== lease) {
          return { released: false, reason: 'lease_mismatch', workitem: current }
        }
        const at = now()
        const nowIso = at.toISOString()
        const exhausted = current.attempt >= current.max_attempts
        const nextState = exhausted ? 'failed' : 'queued'
        // 领域状态机的边：working → queued（退回重试）/ working → failed（到上限）
        assertTransition(current.state, nextState, workitemId)
        const result = exhausted
          ? db
              .prepare(
                "UPDATE workitems SET state = 'failed', lease_id = NULL, lease_until = NULL, reason = ?," +
                  ' finished_at = ?, updated_at = ? WHERE id = ? AND state = ? AND lease_id = ?',
              )
              .run(DISPATCH_FAILED_REASON, nowIso, nowIso, workitemId, 'working', lease)
          : db
              .prepare(
                "UPDATE workitems SET state = 'queued', lease_id = NULL, lease_until = NULL, updated_at = ?" +
                  ' WHERE id = ? AND state = ? AND lease_id = ?',
              )
              .run(nowIso, workitemId, 'working', lease)
        if (Number(result.changes) !== 1) {
          // CAS 没命中（正常走不到：预检与 UPDATE 在同一个写事务里）
          return { released: false, reason: 'conflict', workitem: readWorkitem(db, workitemId) }
        }
        const released = readWorkitem(db, workitemId)
        if (released === null) {
          throw new WorkitemError('not_found', '工单 ' + workitemId + ' 释放后读不到', 'id')
        }
        return { released: true, state: nextState, workitem: released }
      })
    })

  /** 续租：先在队列外问探针（可能 async），再把「续上探针说 live 的那些」放进队列做 guarded UPDATE。 */
  const renewLeases = async (): Promise<string[]> => {
    const working = listWorkitems(db, { state: 'working' }).filter((item) => item.lease_id !== null)
    const live: WorkItem[] = []
    for (const item of working) {
      // 顺序问探针：会话数有限，探针可能查会话表；不并发打满
      if (await isSessionLive({ project_id: item.project_id, to: item.to })) live.push(item)
    }
    if (live.length === 0) return []
    return queue.run(() =>
      withImmediateTransaction(db, (): string[] => {
        const at = now()
        const nowIso = at.toISOString()
        const leaseUntilIso = new Date(at.getTime() + leaseTtlMs).toISOString()
        const renew = db.prepare(
          "UPDATE workitems SET lease_until = ?, updated_at = ? WHERE id = ? AND state = 'working' AND lease_id = ?",
        )
        const renewed: string[] = []
        for (const item of live) {
          // 只续读快照时那条 lease：探针期间被回收 / 重新认领换了 lease_id 的不动
          const result = renew.run(leaseUntilIso, nowIso, item.id, item.lease_id)
          if (Number(result.changes) === 1) renewed.push(item.id)
        }
        return renewed
      }),
    )
  }

  /**
   * 回收：`startup` 为 false 只扫 `lease_until < now` 的 working；为 true 扫全部 working
   * （上一进程留下的 lease 在本进程里已不可信）。整批在一个 `BEGIN IMMEDIATE` 事务里：
   * 读现状 → 领域状态机校验（working → queued / failed）→ 整行落库。
   */
  const sweep = (startup: boolean): Promise<LeaseSweepResult> =>
    queue.run(() =>
      withImmediateTransaction(db, (): LeaseSweepResult => {
        const nowIso = now().toISOString()
        const select = startup
          ? "SELECT id FROM workitems WHERE state = 'working' ORDER BY created_at ASC, id ASC"
          : "SELECT id FROM workitems WHERE state = 'working' AND lease_until IS NOT NULL AND lease_until < ?" +
            ' ORDER BY created_at ASC, id ASC'
        const rows = startup ? db.prepare(select).all() : db.prepare(select).all(nowIso)
        const requeued: string[] = []
        const failed: string[] = []
        for (const raw of rows) {
          const id = textOf(asRecord(raw).id)
          const current = readWorkitem(db, id)
          if (current === null || current.state !== 'working') continue
          if (current.attempt >= current.max_attempts) {
            // attempt 已到上限：落 failed，reason 固定 lease_expired（方案 §2.5）
            assertTransition(current.state, 'failed', id)
            persistWorkitem(
              db,
              {
                ...current,
                state: 'failed',
                lease_id: null,
                lease_until: null,
                reason: LEASE_EXPIRED_REASON,
                finished_at: nowIso,
                updated_at: nowIso,
              },
              true,
              undefined,
            )
            failed.push(id)
          } else {
            // 未到上限：清 lease 回 queued，等下一次派发（attempt 保留，认领时再 +1）
            assertTransition(current.state, 'queued', id)
            persistWorkitem(
              db,
              {
                ...current,
                state: 'queued',
                lease_id: null,
                lease_until: null,
                updated_at: nowIso,
              },
              true,
              undefined,
            )
            requeued.push(id)
          }
        }
        return { requeued, failed }
      }),
    )

  return {
    workitem_create: (input: WorkitemCreateArgs): Promise<WorkItem> =>
      queue.run(() => tools.workitem_create(input)),
    workitem_list: (input: WorkitemListArgs = {}): WorkItem[] => tools.workitem_list(input),
    workitem_get: (input: WorkitemGetArgs): WorkItem => tools.workitem_get(input),
    workitem_update: (input: WorkitemUpdateArgs): Promise<WorkItem> =>
      queue.run(() => tools.workitem_update(input)),
    workitem_submit: (input: WorkitemSubmitArgs): Promise<WorkItem> =>
      queue.run(() => tools.workitem_submit(input)),
    workitem_cancel: (input: WorkitemCancelArgs): Promise<WorkItem> =>
      queue.run(() => tools.workitem_cancel(input)),
    claim,
    releaseLease,
    renewLeases,
    sweepExpiredLeases: (): Promise<LeaseSweepResult> => sweep(false),
    recoverOnStartup: (): Promise<LeaseSweepResult> => sweep(true),
    runWrite: <T>(operation: () => T | Promise<T>): Promise<T> => queue.run(operation),
  }
}
