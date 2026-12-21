/**
 * WorkItem runtime（方案 §2.2 / §2.3 / §2.5）：单写者串行队列、认领 CAS、租约续租 / 过期回收 /
 * 重启回收、submit（与 update）的 lease_id 匹配（409 lease_lost 语义）。
 *
 * 对应卡片行为清单：
 * ① 并发发起 N 次认领只有 1 次成功，其余拿到冲突结果；
 * ② 两路并发写同一工单只落一条、串行队列无交叉事务（用 instrument 过的 `db.exec` 记录 BEGIN/COMMIT 深度）；
 * ③ 租约过期按 attempt / max_attempts 分支：未到上限清租约回 queued，到上限落 failed（reason=lease_expired）；
 * ③b 派发失败释放（releaseLease）同样按 attempt / max_attempts 分支：未到上限回 queued，到上限落 failed
 *    并写 reason=dispatch_failed（与 lease_expired 分开）；
 * ④ 错误 lease_id 提交报 lease_lost 且库中状态不变；
 * ⑤ 进程重启后遗留 working 被按过期回收（新连接 + 新 runtime 的 `recoverOnStartup`）。
 *
 * 「会话 live」探针由测试自己模拟（liveSessions 集合），不接 agents / 会话基础设施（接线归 dev04 / dev09）。
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { WorkitemError, type WorkItem } from '../src/domain/workitem.js'
import { SerialQueueReentrancyError } from '../src/runtime/serial-queue.js'
import {
  DEFAULT_LEASE_TTL_MS,
  DISPATCH_FAILED_REASON,
  LEASE_EXPIRED_REASON,
  MAX_LEASE_TTL_MS,
  createWorkitemRuntime,
  type ClaimOutcome,
  type WorkitemRuntime,
  type WorkitemSessionRef,
} from '../src/runtime/workitem-runtime.js'
import { openStoreAndMigrate } from '../src/store/migrate.js'
import { INDEXES } from '../src/store/schema.js'
import type { WorkitemCreateArgs } from '../src/tools/workitem-tools.js'

const NOW = '2026-01-01T00:00:00.000Z'
const LEASE_TTL_MS = 60_000

let dir: string
let db: DatabaseSync
let clockMs: number
let idSeq: number
let leaseSeq: number
let liveSessions: Set<string>
let probeCalls: WorkitemSessionRef[]
let runtime: WorkitemRuntime

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'dev-company-workitem-runtime-'))
  db = openStoreAndMigrate(path.join(dir, 'store.db'))
  seedProduct(db, 'prod-1')
  seedProject(db, 'proj-1', 'prod-1')
  clockMs = Date.parse(NOW)
  idSeq = 0
  leaseSeq = 0
  liveSessions = new Set()
  probeCalls = []
  runtime = createWorkitemRuntime({
    db,
    from: 'human:web',
    now: () => new Date(clockMs),
    nextId: () => 'w' + ++idSeq,
    nextLeaseId: () => 'lease-' + ++leaseSeq,
    leaseTtlMs: LEASE_TTL_MS,
    maxAttempts: 3,
    isSessionLive: (session) => {
      probeCalls.push(session)
      return liveSessions.has(session.project_id + '--' + session.to)
    },
  })
})

afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

function seedProduct(handle: DatabaseSync, productId: string): void {
  handle
    .prepare('INSERT INTO products (product_id, name, git_url, create_time, update_time) VALUES (?, ?, ?, ?, ?)')
    .run(productId, '研发公司', 'https://example.com/dev-company.git', NOW, NOW)
}

function seedProject(handle: DatabaseSync, projectId: string, productId: string, seqNo = 1): void {
  handle
    .prepare(
      'INSERT INTO projects (project_id, product_id, seq_no, name, create_time, update_time) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run(projectId, productId, seqNo, '项目 ' + projectId, NOW, NOW)
}

function advance(ms: number): void {
  clockMs += ms
}

function isoNow(): string {
  return new Date(clockMs).toISOString()
}

async function create(overrides: Partial<WorkitemCreateArgs> = {}): Promise<WorkItem> {
  return runtime.workitem_create({
    project_id: 'proj-1',
    title: '写方案',
    input_content: '背景：实现 WorkItem\n约束：不改 store',
    to: 'dev',
    ...overrides,
  })
}

function claimedWorkitem(outcome: ClaimOutcome): WorkItem {
  expect(outcome.claimed).toBe(true)
  if (!outcome.claimed) throw new Error('期望认领成功，实际失败：' + outcome.reason)
  return outcome.workitem
}

async function claimOrThrow(id: string): Promise<WorkItem> {
  return claimedWorkitem(await runtime.claim(id))
}

async function rejectionOf(run: () => Promise<unknown>): Promise<WorkitemError> {
  try {
    await run()
  } catch (error) {
    if (error instanceof WorkitemError) return error
    throw error
  }
  throw new Error('期望拒绝，但没有拒绝')
}

interface TxTrace {
  begins: number
  depth: number
  maxDepth: number
  overlaps: number
}

/** 给连接的 `exec` 挂钩子：记录 BEGIN / COMMIT 的嵌套深度，验证「一次只执行一个事务」。 */
function traceTransactions(handle: DatabaseSync): TxTrace {
  const trace: TxTrace = { begins: 0, depth: 0, maxDepth: 0, overlaps: 0 }
  const originalExec = handle.exec.bind(handle)
  handle.exec = (sql: string): void => {
    if (/^\s*BEGIN\b/i.test(sql)) {
      trace.begins += 1
      trace.depth += 1
      if (trace.depth > 1) trace.overlaps += 1
      trace.maxDepth = Math.max(trace.maxDepth, trace.depth)
    } else if (/^\s*(?:COMMIT|ROLLBACK)\b/i.test(sql)) {
      trace.depth = Math.max(0, trace.depth - 1)
    }
    originalExec(sql)
  }
  return trace
}

describe('认领 CAS（方案 §2.2）', () => {
  it('queued → working：写 lease_id / lease_until / attempt+1 / started_at / updated_at', async () => {
    const created = await create()
    const outcome = await runtime.claim(created.id)
    const claimed = claimedWorkitem(outcome)
    expect(claimed.id).toBe('w1')
    expect(claimed.state).toBe('working')
    expect(claimed.lease_id).toBe('lease-1')
    expect(claimed.lease_until).toBe(new Date(Date.parse(NOW) + LEASE_TTL_MS).toISOString())
    expect(claimed.attempt).toBe(1)
    expect(claimed.started_at).toBe(NOW)
    expect(claimed.updated_at).toBe(NOW)
    expect(runtime.workitem_get({ id: created.id })).toEqual(claimed)
  })

  it('工单不存在 / 已不是 queued：返回冲突结果而不是抛错', async () => {
    expect(await runtime.claim('w-missing')).toEqual({
      claimed: false,
      reason: 'not_found',
      workitem: null,
    })

    const created = await create()
    await claimOrThrow(created.id)
    const again = await runtime.claim(created.id)
    expect(again.claimed).toBe(false)
    if (!again.claimed) {
      expect(again.reason).toBe('not_queued')
      expect(again.workitem?.state).toBe('working')
    }
  })

  it('id 缺失 / 非字符串：报 invalid_argument（字段 id）', async () => {
    const blank = await rejectionOf(() => runtime.claim('  '))
    expect(blank.code).toBe('invalid_argument')
    expect(blank.field).toBe('id')
    const wrongType = await rejectionOf(() => runtime.claim(42 as never))
    expect(wrongType.code).toBe('invalid_argument')
    expect(wrongType.field).toBe('id')
  })

  it('同会话已有 working：session_busy；不同 to 的会话可以各认领一条', async () => {
    const dev1 = await create({ title: 'dev 单 1', to: 'dev' })
    const dev2 = await create({ title: 'dev 单 2', to: 'dev' })
    const pm1 = await create({ title: 'pm 单', to: 'pm' })
    await claimOrThrow(dev1.id)

    const busy = await runtime.claim(dev2.id)
    expect(busy.claimed).toBe(false)
    if (!busy.claimed) {
      expect(busy.reason).toBe('session_busy')
      expect(busy.workitem?.state).toBe('queued')
    }
    expect(runtime.workitem_get({ id: dev2.id }).state).toBe('queued')

    const otherSession = claimedWorkitem(await runtime.claim(pm1.id))
    expect(otherSession.id).toBe(pm1.id)
    expect(otherSession.state).toBe('working')
    expect(otherSession.lease_id).toBe('lease-2')
  })

  it('并发 N 次认领同一工单：只成功 1 次，其余拿到冲突结果，事务不交叉', async () => {
    const created = await create()
    const trace = traceTransactions(db)
    const outcomes = await Promise.all(Array.from({ length: 5 }, () => runtime.claim(created.id)))
    const winners = outcomes.filter((outcome) => outcome.claimed)
    expect(winners).toHaveLength(1)
    const losers = outcomes.filter((outcome) => !outcome.claimed)
    expect(losers).toHaveLength(4)
    for (const loser of losers) {
      if (!loser.claimed) expect(loser.reason).toBe('not_queued')
    }
    const stored = runtime.workitem_get({ id: created.id })
    expect(stored.state).toBe('working')
    expect(stored.attempt).toBe(1)
    expect(stored.lease_id).toBe('lease-1')
    expect(trace.maxDepth).toBe(1)
    expect(trace.overlaps).toBe(0)
    expect(trace.depth).toBe(0)
    expect(trace.begins).toBe(5)
  })

  it('并发认领同一会话的多张 queued 工单：只有先到的那张成功，其余 session_busy', async () => {
    const items: WorkItem[] = []
    for (let index = 0; index < 4; index += 1) {
      items.push(await create({ title: '工单 ' + (index + 1), to: 'dev' }))
    }
    const outcomes = await Promise.all(items.map((item) => runtime.claim(item.id)))
    const winners = outcomes.flatMap((outcome, index) =>
      outcome.claimed ? [items[index]?.id ?? ''] : [],
    )
    expect(winners).toEqual([items[0]?.id])
    const losers = outcomes.filter((outcome) => !outcome.claimed)
    expect(losers).toHaveLength(3)
    for (const loser of losers) {
      if (!loser.claimed) expect(loser.reason).toBe('session_busy')
    }
  })

  it('同会话占用预检与 ux_workitems_session_working 唯一索引同源（列与部分条件）', () => {
    const index = INDEXES.find((item) => item.name === 'ux_workitems_session_working')
    expect(index, 'schema 里找不到 ux_workitems_session_working 索引').toBeDefined()
    expect(index?.table).toBe('workitems')
    const sql = index?.sql ?? ''
    // runtime claim() 的预检 SQL：WHERE project_id = ? AND "to" = ? AND state = ? ('working')
    // 这里只从 INDEXES 读索引与字面量比对：索引的列 / 部分条件被改而预检没同步时这条断言红；
    // 只改预检 SQL 的反向漂移不覆盖，靠 session_busy 行为用例兜底
    const columnList = /ON "workitems" \(([^)]*)\)/.exec(sql)?.[1]
    expect(columnList?.replaceAll('"', '').split(',').map((part) => part.trim())).toEqual([
      'project_id',
      'to',
    ])
    const where = /WHERE\s+(.+)$/.exec(sql)?.[1]?.trim()
    expect(where).toBe(`"state" = 'working'`)
  })
})

describe('派发失败释放租约（releaseLease，方案 §2.2）', () => {
  it('working + 匹配 lease → 清租约回 queued（attempt / started_at 保留），可再次认领', async () => {
    const created = await create()
    const claimed = await claimOrThrow(created.id)
    advance(1000)

    const released = await runtime.releaseLease(created.id, claimed.lease_id as string)
    expect(released.released).toBe(true)
    if (released.released) {
      // attempt 1 < max_attempts(3)：未到上限 → 回 queued
      expect(released.state).toBe('queued')
      expect(released.workitem.state).toBe('queued')
      expect(released.workitem.lease_id).toBeNull()
      expect(released.workitem.lease_until).toBeNull()
      // attempt 不回退（下一次认领再 +1），started_at 保留
      expect(released.workitem.attempt).toBe(1)
      expect(released.workitem.started_at).toBe(NOW)
      expect(released.workitem.updated_at).toBe(isoNow())
    }
    expect(runtime.workitem_get({ id: created.id }).state).toBe('queued')

    // 退回后能重新认领：attempt 2、新 lease
    const again = claimedWorkitem(await runtime.claim(created.id))
    expect(again.attempt).toBe(2)
    expect(again.lease_id).toBe('lease-2')
    expect(again.lease_until).toBe(new Date(clockMs + LEASE_TTL_MS).toISOString())
  })

  it('lease 不匹配 → lease_mismatch，库不变（旧租约不能释放别人新认领的）', async () => {
    const created = await create()
    const first = await claimOrThrow(created.id)
    await runtime.releaseLease(created.id, first.lease_id as string)
    const second = await claimOrThrow(created.id)

    const stale = await runtime.releaseLease(created.id, first.lease_id as string)
    expect(stale.released).toBe(false)
    if (!stale.released) {
      expect(stale.reason).toBe('lease_mismatch')
      expect(stale.workitem?.state).toBe('working')
      expect(stale.workitem?.lease_id).toBe(second.lease_id)
    }
    expect(runtime.workitem_get({ id: created.id }).state).toBe('working')
  })

  it('不是 working / 不存在：not_working 与 not_found，不抛错', async () => {
    const missing = await runtime.releaseLease('w-missing', 'lease-x')
    expect(missing).toEqual({ released: false, reason: 'not_found', workitem: null })

    const created = await create()
    const notWorking = await runtime.releaseLease(created.id, 'lease-x')
    expect(notWorking.released).toBe(false)
    if (!notWorking.released) {
      expect(notWorking.reason).toBe('not_working')
      expect(notWorking.workitem?.state).toBe('queued')
    }
    // 终态也不给释放
    await runtime.workitem_cancel({ id: created.id, reason: '不做了' })
    const cancelled = await runtime.releaseLease(created.id, 'lease-x')
    expect(cancelled.released).toBe(false)
    if (!cancelled.released) expect(cancelled.reason).toBe('not_working')
  })

  it('并发两路释放同一条租约：只有一路成功，另一路被状态门拦下（not_working）', async () => {
    const created = await create()
    const claimed = await claimOrThrow(created.id)
    const trace = traceTransactions(db)
    const outcomes = await Promise.all([
      runtime.releaseLease(created.id, claimed.lease_id as string),
      runtime.releaseLease(created.id, claimed.lease_id as string),
    ])
    expect(outcomes.filter((outcome) => outcome.released)).toHaveLength(1)
    const loser = outcomes.find((outcome) => !outcome.released)
    // 状态门先于 lease 匹配：第二路读到的已经是 queued（不是「lease 变了」）
    expect(loser !== undefined && !loser.released && loser.reason).toBe('not_working')
    expect(runtime.workitem_get({ id: created.id }).state).toBe('queued')
    expect(trace.maxDepth).toBe(1)
    expect(trace.overlaps).toBe(0)
  })

  it('派发失败且 attempt 到上限 → 落 failed、reason=dispatch_failed、写 finished_at、清 lease', async () => {
    const created = await create({ title: '投不出去的一张' })
    // 第一次、第二次派发失败：attempt < max_attempts(3) → 回 queued
    for (const expectedAttempt of [1, 2]) {
      const claimed = await claimOrThrow(created.id)
      expect(claimed.attempt).toBe(expectedAttempt)
      const released = await runtime.releaseLease(created.id, claimed.lease_id as string)
      expect(released.released).toBe(true)
      if (released.released) {
        expect(released.state).toBe('queued')
        expect(released.workitem.state).toBe('queued')
        expect(released.workitem.reason).toBeNull()
        expect(released.workitem.finished_at).toBeNull()
      }
    }
    // 第三次：attempt = 3 >= max_attempts → 落 failed
    const third = await claimOrThrow(created.id)
    expect(third.attempt).toBe(3)
    advance(1000)
    const exhausted = await runtime.releaseLease(created.id, third.lease_id as string)
    expect(exhausted.released).toBe(true)
    if (exhausted.released) {
      expect(exhausted.state).toBe('failed')
      expect(exhausted.workitem.state).toBe('failed')
      expect(exhausted.workitem.reason).toBe(DISPATCH_FAILED_REASON)
      expect(exhausted.workitem.reason).not.toBe(LEASE_EXPIRED_REASON)
      expect(exhausted.workitem.finished_at).toBe(isoNow())
      expect(exhausted.workitem.lease_id).toBeNull()
      expect(exhausted.workitem.lease_until).toBeNull()
      expect(exhausted.workitem.attempt).toBe(3)
      expect(exhausted.workitem.started_at).toBe(NOW)
    }
    const stored = runtime.workitem_get({ id: created.id })
    expect(stored.state).toBe('failed')
    expect(stored.reason).toBe('dispatch_failed')
    // 终态不再接受释放（也不再被认领）
    const again = await runtime.releaseLease(created.id, third.lease_id as string)
    expect(again.released).toBe(false)
    if (!again.released) expect(again.reason).toBe('not_working')
    expect((await runtime.claim(created.id)).claimed).toBe(false)
  })

  it('id / lease_id 缺失报 invalid_argument，不落库', async () => {
    const created = await create()
    const claimed = await claimOrThrow(created.id)
    const blankId = await rejectionOf(() => runtime.releaseLease('  ', claimed.lease_id as string))
    expect(blankId.code).toBe('invalid_argument')
    expect(blankId.field).toBe('id')
    const blankLease = await rejectionOf(() => runtime.releaseLease(created.id, '   '))
    expect(blankLease.code).toBe('invalid_argument')
    expect(blankLease.field).toBe('lease_id')
    expect(runtime.workitem_get({ id: created.id }).state).toBe('working')
  })
})

describe('租约续租（方案 §2.5）', () => {
  it('只给探针说 live 的会话续租：lease_id 不变、lease_until 顺延 ttl、updated_at 变', async () => {
    const dev = await create({ title: 'dev 单', to: 'dev' })
    const pm = await create({ title: 'pm 单', to: 'pm' })
    await claimOrThrow(dev.id)
    await claimOrThrow(pm.id)
    liveSessions.add('proj-1--dev')
    advance(30_000)

    const renewed = await runtime.renewLeases()
    expect(renewed).toEqual([dev.id])
    expect(probeCalls).toContainEqual({ project_id: 'proj-1', to: 'dev' })
    expect(probeCalls).toContainEqual({ project_id: 'proj-1', to: 'pm' })
    const afterDev = runtime.workitem_get({ id: dev.id })
    expect(afterDev.state).toBe('working')
    expect(afterDev.lease_id).toBe('lease-1')
    expect(afterDev.lease_until).toBe(new Date(Date.parse(NOW) + 30_000 + LEASE_TTL_MS).toISOString())
    expect(afterDev.updated_at).toBe(isoNow())

    const afterPm = runtime.workitem_get({ id: pm.id })
    expect(afterPm.lease_until).toBe(new Date(Date.parse(NOW) + LEASE_TTL_MS).toISOString())
    expect(afterPm.updated_at).toBe(NOW)
  })

  it('探针是 async 时也等结果后再续租；没有 working 时不续租也不报错', async () => {
    const created = await create()
    await claimOrThrow(created.id)
    const asyncRuntime = createWorkitemRuntime({
      db,
      from: 'human:web',
      now: () => new Date(clockMs),
      leaseTtlMs: LEASE_TTL_MS,
      isSessionLive: async () => {
        await Promise.resolve()
        return true
      },
    })
    advance(1000)
    expect(await asyncRuntime.renewLeases()).toEqual([created.id])
    expect(runtime.workitem_get({ id: created.id }).lease_until).toBe(
      new Date(clockMs + LEASE_TTL_MS).toISOString(),
    )

    // 全部处理完后没有任何 working：探针不被调用，返回空
    advance(LEASE_TTL_MS + 1)
    await runtime.sweepExpiredLeases()
    probeCalls = []
    expect(await runtime.renewLeases()).toEqual([])
    expect(probeCalls).toEqual([])
  })
})

describe('租约过期回收（方案 §2.5）', () => {
  it('未过期不回收；恰好到期（lease_until == now）不算过期；超过才回收', async () => {
    const created = await create()
    await claimOrThrow(created.id)
    advance(LEASE_TTL_MS - 1)
    expect(await runtime.sweepExpiredLeases()).toEqual({ requeued: [], failed: [] })
    advance(1)
    expect(await runtime.sweepExpiredLeases()).toEqual({ requeued: [], failed: [] })
    expect(runtime.workitem_get({ id: created.id }).state).toBe('working')
    advance(1)
    expect(await runtime.sweepExpiredLeases()).toEqual({ requeued: [created.id], failed: [] })
  })

  it('attempt 未到上限：清租约回 queued，attempt / started_at 保留，updated_at 变', async () => {
    const created = await create()
    await claimOrThrow(created.id)
    advance(LEASE_TTL_MS + 1)
    const result = await runtime.sweepExpiredLeases()
    expect(result).toEqual({ requeued: [created.id], failed: [] })
    const stored = runtime.workitem_get({ id: created.id })
    expect(stored.state).toBe('queued')
    expect(stored.lease_id).toBeNull()
    expect(stored.lease_until).toBeNull()
    expect(stored.attempt).toBe(1)
    expect(stored.started_at).toBe(NOW)
    expect(stored.updated_at).toBe(isoNow())
    expect(stored.finished_at).toBeNull()
  })

  it('attempt 到 max_attempts：落 failed，reason=lease_expired，清租约并写 finished_at', async () => {
    const created = await create()
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      await claimOrThrow(created.id)
      advance(LEASE_TTL_MS + 1)
      const result = await runtime.sweepExpiredLeases()
      if (attempt < 3) {
        expect(result).toEqual({ requeued: [created.id], failed: [] })
      } else {
        expect(result).toEqual({ requeued: [], failed: [created.id] })
      }
    }
    const stored = runtime.workitem_get({ id: created.id })
    expect(stored.state).toBe('failed')
    expect(stored.reason).toBe(LEASE_EXPIRED_REASON)
    expect(stored.reason).toBe('lease_expired')
    expect(stored.lease_id).toBeNull()
    expect(stored.lease_until).toBeNull()
    expect(stored.attempt).toBe(3)
    expect(stored.finished_at).toBe(isoNow())
    expect(stored.updated_at).toBe(isoNow())
  })

  it('同一批回收多个会话（不同 to）的过期 working，按 created_at / id 顺序返回', async () => {
    const dev = await create({ title: 'dev 单', to: 'dev' })
    const pm = await create({ title: 'pm 单', to: 'pm' })
    await claimOrThrow(dev.id)
    await claimOrThrow(pm.id)
    advance(LEASE_TTL_MS + 1)
    const result = await runtime.sweepExpiredLeases()
    expect(result).toEqual({ requeued: [dev.id, pm.id], failed: [] })
    expect(runtime.workitem_get({ id: dev.id }).state).toBe('queued')
    expect(runtime.workitem_get({ id: pm.id }).state).toBe('queued')
  })

  it('回收回 queued 后可再次认领：attempt 递增、换新 lease_id', async () => {
    const created = await create()
    await claimOrThrow(created.id)
    advance(LEASE_TTL_MS + 1)
    await runtime.sweepExpiredLeases()
    const reclaimed = await claimOrThrow(created.id)
    expect(reclaimed.state).toBe('working')
    expect(reclaimed.attempt).toBe(2)
    expect(reclaimed.lease_id).toBe('lease-2')
    expect(reclaimed.lease_until).toBe(new Date(clockMs + LEASE_TTL_MS).toISOString())
  })
})

describe('重启回收（方案 §2.3 / §2.5）', () => {
  it('新连接 + 新 runtime：tick 回收不碰未过期 working，recoverOnStartup 直接按过期回收（不看 lease_until）', async () => {
    const storePath = path.join(dir, 'restart.db')
    const db1 = openStoreAndMigrate(storePath)
    seedProduct(db1, 'prod-1')
    seedProject(db1, 'proj-1', 'prod-1')
    let clock = Date.parse(NOW)
    let idSeq1 = 0
    let leaseSeq1 = 0
    const runtime1 = createWorkitemRuntime({
      db: db1,
      from: 'human:web',
      now: () => new Date(clock),
      nextId: () => 'w' + ++idSeq1,
      nextLeaseId: () => 'lease-' + ++leaseSeq1,
      leaseTtlMs: LEASE_TTL_MS,
      maxAttempts: 3,
    })
    const created = await runtime1.workitem_create({
      project_id: 'proj-1',
      title: '重启前在跑',
      input_content: '内容',
      to: 'dev',
    })
    const claimed = claimedWorkitem(await runtime1.claim(created.id))
    expect(claimed.state).toBe('working')
    expect(claimed.lease_until).toBe(new Date(Date.parse(NOW) + LEASE_TTL_MS).toISOString())
    db1.close()

    // 「进程重启」：新连接 + 新 runtime；时钟还没过 lease_until
    const db2 = openStoreAndMigrate(storePath)
    try {
      clock = Date.parse(NOW) + 10_000
      let idSeq2 = 0
      let leaseSeq2 = 0
      const runtime2 = createWorkitemRuntime({
        db: db2,
        from: 'human:web',
        now: () => new Date(clock),
        nextId: () => 'w-r2-' + ++idSeq2,
        nextLeaseId: () => 'lease-r2-' + ++leaseSeq2,
        leaseTtlMs: LEASE_TTL_MS,
      })
      // tick 回收只扫 lease_until < now：未过期的不动
      expect(await runtime2.sweepExpiredLeases()).toEqual({ requeued: [], failed: [] })
      expect(runtime2.workitem_get({ id: created.id }).state).toBe('working')

      // Host 启动回收：上一进程留下的 working 直接按过期回收
      expect(await runtime2.recoverOnStartup()).toEqual({ requeued: [created.id], failed: [] })
      const recovered = runtime2.workitem_get({ id: created.id })
      expect(recovered.state).toBe('queued')
      expect(recovered.lease_id).toBeNull()
      expect(recovered.lease_until).toBeNull()
      expect(recovered.attempt).toBe(1)
      expect(recovered.updated_at).toBe(new Date(clock).toISOString())

      // 重启后重新认领换了 lease：上一进程的旧 lease_id 提交按 lease_lost 拒
      const reclaimed = claimedWorkitem(await runtime2.claim(created.id))
      expect(reclaimed.lease_id).toBe('lease-r2-1')
      const stale = await rejectionOf(() =>
        runtime2.workitem_submit({
          id: created.id,
          lease_id: claimed.lease_id ?? '',
          output_content: '旧进程的提交',
        }),
      )
      expect(stale.code).toBe('lease_lost')
      expect(runtime2.workitem_get({ id: created.id }).output_content).toBe('')
    } finally {
      db2.close()
    }
  })

  it('重启时 attempt 已到上限的遗留 working：recoverOnStartup 落 failed（reason=lease_expired）', async () => {
    const storePath = path.join(dir, 'restart-max.db')
    const db1 = openStoreAndMigrate(storePath)
    seedProduct(db1, 'prod-1')
    seedProject(db1, 'proj-1', 'prod-1')
    let clock = Date.parse(NOW)
    let idSeq1 = 0
    let leaseSeq1 = 0
    const runtime1 = createWorkitemRuntime({
      db: db1,
      from: 'human:web',
      now: () => new Date(clock),
      nextId: () => 'w' + ++idSeq1,
      nextLeaseId: () => 'lease-' + ++leaseSeq1,
      leaseTtlMs: LEASE_TTL_MS,
      maxAttempts: 3,
    })
    const created = await runtime1.workitem_create({
      project_id: 'proj-1',
      title: '第三次认领时重启',
      input_content: '内容',
      to: 'dev',
    })
    // 自然走满三轮：认领 → 过期回收（前两轮回 queued，第三轮留在 working 等重启）
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      claimedWorkitem(await runtime1.claim(created.id))
      clock += LEASE_TTL_MS + 1
      if (attempt < 3) {
        expect(await runtime1.sweepExpiredLeases()).toEqual({ requeued: [created.id], failed: [] })
      }
    }
    expect(runtime1.workitem_get({ id: created.id }).attempt).toBe(3)
    expect(runtime1.workitem_get({ id: created.id }).state).toBe('working')
    db1.close()

    const db2 = openStoreAndMigrate(storePath)
    try {
      const runtime2 = createWorkitemRuntime({
        db: db2,
        from: 'human:web',
        now: () => new Date(clock),
        leaseTtlMs: LEASE_TTL_MS,
        maxAttempts: 3,
      })
      expect(await runtime2.recoverOnStartup()).toEqual({ requeued: [], failed: [created.id] })
      const stored = runtime2.workitem_get({ id: created.id })
      expect(stored.state).toBe('failed')
      expect(stored.reason).toBe('lease_expired')
      expect(stored.lease_id).toBeNull()
      expect(stored.lease_until).toBeNull()
      expect(stored.finished_at).toBe(new Date(clock).toISOString())
    } finally {
      db2.close()
    }
  })
})

describe('submit / update 的 lease_id 匹配（方案 §2.5 提交校验 / 409 lease_lost）', () => {
  it('错误 lease_id 提交报 lease_lost，库里状态与字段不变；对上了才落库', async () => {
    const created = await create()
    await claimOrThrow(created.id)
    advance(1000)
    const before = runtime.workitem_get({ id: created.id })

    const wrong = await rejectionOf(() =>
      runtime.workitem_submit({ id: created.id, lease_id: 'lease-wrong', output_content: '不该落库' }),
    )
    expect(wrong.code).toBe('lease_lost')
    expect(wrong.field).toBe('lease_id')
    expect(wrong.message).toContain('lease_lost')
    expect(runtime.workitem_get({ id: created.id })).toEqual(before)

    const submitted = await runtime.workitem_submit({
      id: created.id,
      lease_id: 'lease-1',
      output_content: '完成',
    })
    expect(submitted.state).toBe('in_review')
    expect(submitted.output_content).toBe('完成')
    expect(submitted.lease_id).toBeNull()
  })

  it('过期回收 + 重新认领后：旧 lease_id 提交报 lease_lost，新 lease 才能提交', async () => {
    const created = await create()
    const firstClaim = await claimOrThrow(created.id)
    expect(firstClaim.lease_id).toBe('lease-1')
    advance(LEASE_TTL_MS + 1)
    await runtime.sweepExpiredLeases()
    await claimOrThrow(created.id)
    advance(1000)
    const before = runtime.workitem_get({ id: created.id })

    const stale = await rejectionOf(() =>
      runtime.workitem_submit({ id: created.id, lease_id: 'lease-1', output_content: '旧租约提交' }),
    )
    expect(stale.code).toBe('lease_lost')
    expect(stale.field).toBe('lease_id')
    expect(runtime.workitem_get({ id: created.id })).toEqual(before)

    const submitted = await runtime.workitem_submit({
      id: created.id,
      lease_id: 'lease-2',
      output_content: '新租约提交',
    })
    expect(submitted.state).toBe('in_review')
    expect(submitted.output_content).toBe('新租约提交')
  })

  it('update 带错 lease_id 同样报 lease_lost，字段不变', async () => {
    const created = await create()
    await claimOrThrow(created.id)
    const wrong = await rejectionOf(() =>
      runtime.workitem_update({ id: created.id, lease_id: 'lease-wrong', title: '改标题' }),
    )
    expect(wrong.code).toBe('lease_lost')
    expect(wrong.field).toBe('lease_id')
    expect(runtime.workitem_get({ id: created.id }).title).toBe('写方案')

    const updated = await runtime.workitem_update({
      id: created.id,
      lease_id: 'lease-1',
      title: '改标题',
    })
    expect(updated.title).toBe('改标题')
    expect(updated.state).toBe('working')
  })
})

describe('单写者串行队列（方案 §2.5）', () => {
  it('runWrite 与写方法共用一条队列：异步任务没结束，后来的写等着、读不到未落库工单', async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const order: string[] = []
    const slow = runtime.runWrite(async () => {
      order.push('slow-start')
      await gate
      order.push('slow-end')
      return 'slow-done'
    })
    const createPromise = create({ title: '排队写' })
    await Promise.resolve()
    await Promise.resolve()
    expect(order).toEqual(['slow-start'])
    expect(runtime.workitem_list({ project_id: 'proj-1' })).toEqual([])
    release()
    expect(await slow).toBe('slow-done')
    const created = await createPromise
    expect(created.title).toBe('排队写')
    expect(order).toEqual(['slow-start', 'slow-end'])
    expect(runtime.workitem_list({ project_id: 'proj-1' })).toEqual([created])
  })

  it('两路并发提交同一工单：只落先到的一条，后到的被状态门拒，事务不交叉', async () => {
    const created = await create()
    await claimOrThrow(created.id)
    const trace = traceTransactions(db)
    const results = await Promise.allSettled([
      runtime.workitem_submit({ id: created.id, lease_id: 'lease-1', output_content: '第一路' }),
      runtime.workitem_submit({ id: created.id, lease_id: 'lease-1', output_content: '第二路' }),
    ])
    expect(results[0]?.status).toBe('fulfilled')
    expect(results[1]?.status).toBe('rejected')
    if (results[1]?.status === 'rejected') {
      const error: unknown = results[1].reason
      expect(error).toBeInstanceOf(WorkitemError)
      expect((error as WorkitemError).code).toBe('invalid_transition')
    }
    const stored = runtime.workitem_get({ id: created.id })
    expect(stored.state).toBe('in_review')
    expect(stored.output_content).toBe('第一路')
    expect(stored.lease_id).toBeNull()
    expect(trace.maxDepth).toBe(1)
    expect(trace.overlaps).toBe(0)
    expect(trace.depth).toBe(0)
    // 钩子挂在 create / claim 之后：这里只数两路提交，各开一个 BEGIN IMMEDIATE 事务
    expect(trace.begins).toBe(2)
  })

  it('runWrite 回调里再调 runtime 的写方法：被拒 SerialQueueReentrancyError，不死锁', async () => {
    let inner: unknown
    const outer = await runtime.runWrite(async () => {
      try {
        await create()
      } catch (error) {
        inner = error
      }
      return 'outer-done'
    })
    expect(outer).toBe('outer-done')
    expect(inner).toBeInstanceOf(SerialQueueReentrancyError)
    expect(runtime.workitem_list({ project_id: 'proj-1' })).toEqual([])
  })
})

describe('构造参数', () => {
  it('lease_ttl 默认 60s（与方案 §5.2 一致）', () => {
    expect(DEFAULT_LEASE_TTL_MS).toBe(60_000)
  })

  it('leaseTtlMs 不是正整数：构造时报 invalid_argument（字段 lease_ttl）', () => {
    for (const bad of [0, -1, 1.5, Number.NaN]) {
      try {
        createWorkitemRuntime({ db, from: 'human:web', leaseTtlMs: bad })
        throw new Error('期望抛错，但没有抛：' + bad)
      } catch (error) {
        expect(error).toBeInstanceOf(WorkitemError)
        const failure = error as WorkitemError
        expect(failure.code).toBe('invalid_argument')
        expect(failure.field).toBe('lease_ttl')
      }
    }
  })

  it('leaseTtlMs 超过上界（24h）：报 invalid_argument（field = lease_ttl），不是裸 RangeError', () => {
    try {
      createWorkitemRuntime({ db, from: 'human:web', leaseTtlMs: MAX_LEASE_TTL_MS + 1 })
      throw new Error('期望抛错，但没有抛')
    } catch (error) {
      expect(error).toBeInstanceOf(WorkitemError)
      const failure = error as WorkitemError
      expect(failure.code).toBe('invalid_argument')
      expect(failure.field).toBe('lease_ttl')
      expect(failure.message).toContain('leaseTtlMs')
    }
  })

  it('leaseTtlMs 贴上界（24h）可用：认领后 lease_until = now + 24h', async () => {
    const runtime24h = createWorkitemRuntime({
      db,
      from: 'human:web',
      now: () => new Date(clockMs),
      nextId: () => 'w-24h',
      nextLeaseId: () => 'lease-24h',
      leaseTtlMs: MAX_LEASE_TTL_MS,
    })
    const created = await runtime24h.workitem_create({
      project_id: 'proj-1',
      title: '长 lease',
      input_content: '内容',
      to: 'dev',
    })
    const claimed = claimedWorkitem(await runtime24h.claim(created.id))
    expect(claimed.lease_until).toBe(new Date(Date.parse(NOW) + MAX_LEASE_TTL_MS).toISOString())
  })
})
