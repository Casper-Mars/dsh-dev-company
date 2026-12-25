/**
 * 会话调度器（方案 §2.1 / §2.2 / §2.3 / §2.4）：候选查询 + 认领 + ensureSession + followup + 五种触发钩子。
 *
 * 一轮派发（`runPass`）的顺序写死：
 *
 *   1. 回收段（只有 tick / Host 启动有）：`renewLeases()` / `sweepExpiredLeases()` / `recoverOnStartup()`；
 *   2. 候选（方案 §2.2）：`state=queued` 且 `blocked_by` 全部 `done` / `cancelled`，按 `created_at, id` FIFO
 *      （`listWorkitems` 的排序就是 FIFO）；
 *   3. 逐个候选判「该不该派」：`to` 是人 → 不派（方案 §2.2）；会话已有 working → 不派（一 session 一条 working）；
 *      承接方就是 preset id（`to` 直接决定会话与 preset）；都不拦才走下一步；
 *   4. 认领（`runtime.claim`，队列内 CAS）：`rowsAffected = 1` 才算成功；
 *   5. `ensureSession` → `followup`（`renderDispatchPrompt` 渲染的文本）；
 *   6. ensure / followup 失败：`runtime.releaseLease` 按 `attempt / max_attempts` 分支（方案 §2.2）——未到上限
 *      清 lease 退回 `queued`（下一轮重试），到上限落 `failed`（`reason = 'dispatch_failed'`，不再重试）。
 *
 * 触发时机（方案 §2.3）对应六个钩子：`onWorkitemCreated`（新工单创建）、`onDependencyResolved`（依赖
 * 工单变 done / cancelled）、`onReviewRejected`（审核驳回）、`onReviewApproved`（审核通过：通知原 agent + 解锁依赖）、`onHostStartup`（Host 启动）、`onTick`
 * （定时扫：续租 + 过期回收 + 失败重试）。三个带工单号的钩子按该工单所属**项目**扫候选，不是只扫那一张：
 * 派发顺序是会话内 FIFO（方案 §2.2「空出后取该会话最早的候选」），只派指定 id 会插队。
 *
 * **并发：pass 单飞**（`enqueuePass`）——同一个调度器实例同一时间只跑一轮，并发触发在内部排成 FIFO 链，
 * 各自拿到自己那一轮的结果。为什么必须单飞：会话键是 `<project>--<preset>`（两个角色映射到同一 preset 就
 * 共用一个会话），而 `claim` 的占用预检与 DB 唯一索引 `ux_workitems_session_working` 的键是
 * `(project_id, to)`；两轮 pass 并发时，先到的一轮在 `await ensureSession` 处让出，后到的一轮认领**另一个
 * to** 的工单时预检查不到占用，两张工单就都投进同一个会话。单飞 + pass 内不失效的 busy 快照才是会话占用的
 * 真闸门；DB 那条唯一索引只兜「同角色同项目重复 working」（见 `wiki/modules/runtime.md`）。
 *
 * **单飞是实例级闸门，所以整个 Host 只建一个调度器实例**（`createSessionDispatcher` 调一次，作为服务挂在
 * 插件 / ctx 上，与 runtime 同一条不变量）：按项目 / 按请求 / 按会话各建一个 = 每实例一条链，两实例并发又把
 * 上面那个双派窗口放回来（会话占用只看得到自己实例的链）。
 *
 * 单飞的代价（接线层必须知道）：
 * - **不合并同类轮次**：五个触发各占一轮，tick 与事件触发的轮次不会合并成一次；`setInterval` 别叠加打 tick
 *   ——一轮没跑完时下一轮排在链上，间隔小于一轮耗时就会**逐轮堆积**（堆积的是排队项，不是并发）；
 * - **`ensureSession` 与 `deliver` 必须自带超时**：单飞不打断在跑的那一轮，一个慢调用会顶住整条链
 *   （`ensureSession` 里的宿主 create / resume、`deliver` 的 followup 都算）；
 * - **一轮挂住 = 所有触发停摆**（不报错也不推进，链上没有超时）：要么等它自己返回，要么接线层加看门狗；
 * 「同类触发在飞时就并入现有轮次」（in-flight 合并）留给接线层（dev09）；
 * - **重入被拒而非挂死**：`deliver` / `ensureSession` / 其它回调里再调本调度器的钩子，直接 reject
 *   `DispatchReentrancyError`（与 `SerialQueue` 同口径：令牌还没 done 才算重入，轮留下的延后回调正常排队）。
 *
 * 回收段的异常（例如 `agents.get` 探针抛错）**不吞**：直接冒给钩子调用方，由接线层的 ticker 兜（与 runtime
 * 探针「异常冒给调用方」同口径）；吞掉反而会让「会话探针坏了」表现为静默不派发。
 *
 * 依赖注入：runtime（整个 Host 只建一个实例）、ensureSession、deliver 全部从外面传，
 * 单测可以全部 fake；本层不读 `ctx`、不直接依赖宿主服务。
 *
 * 方案没写死、已由 Leader 裁定（2026-12-20，非人工拍板；回写进方案 §2.1 / §2.2 / §2.5）：
 * - 派发失败（ensure / followup 失败）后按 `attempt / max_attempts` 分两路：未到上限清 lease 回 `queued`
 *   （attempt 不回退，下一次认领再 +1），到上限落 `failed` + `reason = 'dispatch_failed'`（见 `releaseLease`）；
 * - followup 文本只放工单事实、不放操作指示（`renderDispatchPrompt`，与 kit `dispatch-format.ts` 同口径）；
 * - resume 时 header 缺 `agentPreset` → 按 kit 退回本次请求的 preset 并挂上（见 `session-ensure.ts`）。
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import { createUserMessage, type UserMessage } from '@deepseek-ai/dsh-llm/message'
import { WorkitemError, isHumanTarget, type WorkItem, type WorkitemState } from '../domain/workitem.js'
import {
  composeSessionId,
  type EnsureAgent,
  type EnsureAgentsLike,
  type EnsureOutcome,
  type EnsureSessionResult,
  type SessionTarget,
} from './session-ensure.js'
import {
  DISPATCH_FAILED_REASON,
  type SessionLiveProbe,
  type WorkitemRuntime,
} from './workitem-runtime.js'

/**
 * 在某一轮派发里又调同一个调度器的钩子：会在这条单飞链上等自己，直接拒掉而不是挂死
 * （与 `SerialQueueReentrancyError` 同口径）。
 */
export class DispatchReentrancyError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'DispatchReentrancyError'
  }
}

/** 日志前缀。 */
const TAG = '[dsh-dev-company/dispatch]'

/**
 * `blocked_by` 的满足状态（方案 §6「done / cancelled 才满足依赖（failed 不自动解锁）」）。
 * `failed` 不在里面：失败的依赖不自动解锁下游，得人改依赖关系。
 */
const DEPENDENCY_SATISFIED_STATES: readonly WorkitemState[] = ['done', 'cancelled']

/** 派发触发时机（方案 §2.3 的五条，与五个钩子一一对应）。 */
export type DispatchTrigger =
  | 'new_workitem'
  | 'dependency_resolved'
  | 'review_rejected'
  | 'review_approved'
  | 'host_startup'
  | 'tick'

/**
 * 候选没派出去的原因。`session_busy` / `not_queued` / `not_found` / `conflict` 也来自 `claim` 的冲突结果，
 * 其余是调度器自己的判断。
 *
 * 三个「派发失败」的 reason 要分清**这张工单还能不能重试**：
 * - `ensure_failed` / `followup_failed`：派发没成且 attempt 还没到上限 → 正常情况下已清 lease 退回
 *   `queued`，下一轮触发会再派；
 * - `dispatch_failed`：attempt 已到 `max_attempts` → 工单已落 `failed`（`reason = 'dispatch_failed'`），
 *   终态，不再进候选（与「回 queued 等重试」在 `DispatchPass` 里因此不会同形）。
 *
 * **`ensure_failed` / `followup_failed` 也覆盖「释放未命中」**（`releaseClaim` 返回 `unreleased`：
 * `not_found` / `not_working` / `lease_mismatch` / `conflict`）：那种情况下**什么都没清**——工单状态由
 * lease 过期回收兜底（仍是 `working` 等过期，或已被回收 / 重新认领换了 lease），或者它已在
 * `ensureSession` / `deliver` 的 await 期间被 cancel / 改 `blocked_by` 移走（不再进候选）。这两种都不另立
 * reason：`skipped` 的 reason 只回答「这一轮为什么没派出去」，工单是不是终态由它自己的 `state` 说话。
 */
export type DispatchSkipReason =
  | 'human_target'
  | 'session_busy'
  | 'not_queued'
  | 'not_found'
  | 'conflict'
  | 'missing_lease'
  | 'ensure_failed'
  | 'followup_failed'
  | 'dispatch_failed'

/** 一条没派出去的候选。 */
export interface DispatchSkip {
  readonly workitem_id: string
  readonly reason: DispatchSkipReason
}

/** 一条派发成功的工单：落在哪个会话、带哪条 lease、ensure 的结局是什么。 */
export interface DispatchedItem {
  readonly workitem_id: string
  readonly project_id: string
  readonly to: string
  readonly preset: string
  readonly session_id: string
  readonly lease_id: string
  readonly outcome: EnsureOutcome
}

/** 一轮调度的结果：派发了什么、跳过了什么、回收段回收了什么。 */
export interface DispatchPass {
  readonly trigger: DispatchTrigger
  readonly dispatched: readonly DispatchedItem[]
  /**
   * 本轮**快照**里被跳过的候选（不是「所有尚未派发的工单」）：全量扫的触发（`onTick` / `onHostStartup`，
   * 以及不带工单号的 `onDependencyResolved`）会扫到每个项目，所以其中必然含**所有** `to=human` 的待办
   * （`human_target`）与所有被会话占用挡下的候选（`session_busy`）。按项目的触发只含该项目的候选。
   * 调用方别把 `skipped` 当待办队列用。
   *
   * 派发失败分两种：`ensure_failed` / `followup_failed` 是**回 queued 等重试**（`attempt < max_attempts`）；
   * `dispatch_failed` 是**到上限落 failed**（终态）。终态那一种记在这里而不是本结构的 `failed`——
   * `failed` 只记**回收段**（`onTick` / `onHostStartup`）里到上限的工单。
   */
  readonly skipped: readonly DispatchSkip[]
  /** `onTick` 续上租的工单（其余触发为空）。 */
  readonly renewed: readonly string[]
  /** 本轮回收退回 queued 的工单（`onTick` / `onHostStartup`）。 */
  readonly requeued: readonly string[]
  /** 本轮回收到上限落 failed 的工单（`onTick` / `onHostStartup`）。 */
  readonly failed: readonly string[]
}

/** 派发范围：按项目扫（三个带工单号的钩子），或全量扫（tick / Host 启动）。 */
export interface DispatchScope {
  readonly project_id?: string
}

/** followup 投递（宿主 `agent.followup` + `createUserMessage` 的替身）：把渲染好的文本交给会话。 */
export type DispatchDelivery = (agent: EnsureAgent, text: string) => void | Promise<void>

/** 带 followup 能力的会话 agent 的最小结构替身（宿主 Agent 的形状）。 */
export interface FollowupAgent extends EnsureAgent {
  followup(message: UserMessage): void | Promise<void>
}

/** 缺省投递：渲染成宿主 user message 交给 `agent.followup`（与 kit 的投递同一条路）。 */
const defaultDelivery: DispatchDelivery = (agent: EnsureAgent, text: string): void | Promise<void> => {
  const capable = agent as Partial<FollowupAgent>
  if (typeof capable.followup !== 'function') {
    throw new TypeError('会话 agent ' + agent.id + ' 不支持 followup（缺 followup 方法）')
  }
  return (agent as FollowupAgent).followup(
    createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }),
  )
}

/**
 * 构造调度器的依赖。
 *
 * **整个 Host 只建一个调度器实例**（`createSessionDispatcher` 调一次，作为服务挂在插件 / ctx 上——与 runtime
 * 同一条不变量）：单飞（`enqueuePass`）是**实例级**的闸门——按项目 / 按请求 / 按会话各建一个调度器 = 每实例
 * 一条 FIFO 链，两个实例并发时各自都能看到「自己这轮开始时没有 working」，会话占用的闸门就没了，
 * 两个角色映射同一 preset 时会双派进同一个会话。
 */
export interface SessionDispatcherDeps {
  /**
   * WorkItem runtime：**整个 Host 只建一个实例**（方案 §2.5），调度循环复用它做 claim / 续租 / 回收 / 读。
   * 不要按请求 / 会话 / 文件各建实例，也不要绕开它直接调同步工具。
   */
  runtime: WorkitemRuntime
  /** 会话确保（`session-ensure.ts` 的 `ensureSession`，或单测的 fake）：确保会话就绪后返回 agent。 */
  ensureSession: (target: SessionTarget) => Promise<EnsureSessionResult | undefined>
  /** followup 投递；缺省 `createUserMessage` + `agent.followup`。 */
  deliver?: DispatchDelivery
  /** info 日志（成功路径）。 */
  info?: (message: string) => void
  /** warn 日志（所有降级 / 失败路径都会调用；缺省 `console.warn`）。 */
  warn?: (message: string) => void
}

/**
 * 调度器：六个触发钩子，每个跑一轮派发并返回这一轮的结果。
 *
 * **整个 Host 一个实例**：钩子内部排一条 FIFO 链（单飞），并发触发排队、各自拿到自己那一轮的结果；前一轮抛错
 * 不挡后一轮，只有那一轮的调用方收到 reject。实例级单飞是会话占用的闸门，多个实例 = 闸门失效（见
 * `SessionDispatcherDeps`）。同一轮里再调钩子会被拒（`DispatchReentrancyError`），不挂死。
 * 钩子不做节流也不合并同类轮次：`setInterval` 别叠加，一轮挂住会顶住后面所有触发（调用方给
 * `ensureSession` / `deliver` 自带超时）。
 */
export interface SessionDispatcher {
  /** 触发 1：新工单创建（工单已落库在 queued）。按该工单所属项目扫候选。 */
  onWorkitemCreated(workitemId: string): Promise<DispatchPass>
  /** 触发 2：依赖工单变 done / cancelled，解锁 blocked_by。给了 id 就按它的项目扫，不给就全量扫。 */
  onDependencyResolved(workitemId?: string): Promise<DispatchPass>
  /** 触发 3：审核驳回（in_review → queued）。按该工单所属项目扫候选。 */
  onReviewRejected(workitemId: string): Promise<DispatchPass>
  /**
   * 触发 4：审核通过（in_review → done）。`notify=false` 时不通知处理该工单的 agent 会话，
   * 但仍按项目扫候选解锁依赖（缺省 true，与旧行为一致）。
   */
  onReviewApproved(workitemId: string, notify?: boolean): Promise<DispatchPass>
  /** 触发 5：Host 启动——`recoverOnStartup` 回收上一进程遗留的 working，再全量扫 queued。 */
  onHostStartup(): Promise<DispatchPass>
  /** 触发 6：定时 tick——续租 → 过期回收（失败重试）→ 全量扫 queued。 */
  onTick(): Promise<DispatchPass>
}

/** 回收段的结果（只有 tick / Host 启动有内容）。 */
interface ReclaimPortion {
  readonly renewed: readonly string[]
  readonly requeued: readonly string[]
  readonly failed: readonly string[]
}

const NO_RECLAIM: ReclaimPortion = { renewed: [], requeued: [], failed: [] }

/**
 * 渲染派发文本（followup 的内容）。**只放工单事实**：编号、lease、标题、承接方、交接内容与输入文件，
 * 不放「怎么开工 / 怎么交付」这类操作指示——那属于角色自己的规范（同 kit `dispatch-format.ts` 的口径）。
 *
 * 字段是方案 §2.2 要求的「`followup`(workitem id + lease_id + title + input_content + inputs)」，
 * 措辞与排版待 Leader 裁定。
 */
export function renderDispatchPrompt(workitem: WorkItem): string {
  const lines: string[] = [
    '【工单派发】',
    '',
    '工单：' + workitem.id,
    '标题：' + workitem.title,
    '项目：' + workitem.project_id,
    '承接方：' + workitem.to + '（交办方 ' + workitem.from + '）',
    '认领：lease_id=' + (workitem.lease_id ?? '（无）') + '，尝试 ' + workitem.attempt + '/' + workitem.max_attempts,
    '审核：' + (workitem.requires_review ? '需要人审（提交落 in_review）' : '免审（提交即 done）'),
  ]
  const reason = workitem.reason?.trim() ?? ''
  if (reason !== '') lines.push('上次驳回 / 失败原因：' + reason)
  lines.push('', '交接内容：', workitem.input_content)
  lines.push('', '输入文件：')
  if (workitem.inputs.length === 0) {
    lines.push('- 无')
  } else {
    for (const input of workitem.inputs) {
      lines.push(
        '- id=' + input.id + ' title=' + input.title + ' kind=' + input.kind + ' path=' + input.path,
      )
    }
  }
  return lines.join('\n')
}

/**
 * 渲染审核通过通知（发给处理该工单的 agent 会话）。只放工单事实，不放操作指示。
 */
export function renderReviewApprovedPrompt(workitem: WorkItem): string {
  return [
    '【审核通过】',
    '',
    '工单：' + workitem.id,
    '标题：' + workitem.title,
    '项目：' + workitem.project_id,
    '承接方：' + workitem.to,
    '状态：' + workitem.state,
  ].join('\n')
}

/** 建调度器：一份 deps 建出六个触发钩子，共用同一份 runtime / ensureSession / deliver。 */
export function createSessionDispatcher(deps: SessionDispatcherDeps): SessionDispatcher {
  const { runtime, ensureSession } = deps
  const deliver = deps.deliver ?? defaultDelivery
  const info = deps.info ?? ((): void => {})
  const warn = deps.warn ?? ((message: string): void => console.warn(message))

  /** 会话键：`<project_id>--<to>`（承接角色即 preset id）。 */
  const sessionKeyOf = (item: { project_id: string; to: string }): string =>
    composeSessionId(item.project_id, item.to)

  /**
   * 当前有 working 工单的会话键。单飞 pass 保证这份快照在整轮里不被别的 pass 作废，轮内派出的会话由
   * `busy.add` 补进来；`claim` 的预检 + DB 唯一索引是另一道（只兜同角色同项目）的险。
   */
  const busySessions = (): Set<string> =>
    new Set(runtime.workitem_list({ state: 'working' }).map((item) => sessionKeyOf(item)))

  /** 依赖工单的状态；读不到（外键保证不会发生）按「未满足」保守处理，但留一条 warn。 */
  const dependencyState = (id: string): WorkitemState | undefined => {
    try {
      return runtime.workitem_get({ id }).state
    } catch (error) {
      if (error instanceof WorkitemError && error.code === 'not_found') {
        warn(TAG + ' 依赖工单 ' + id + ' 不存在，按 blocked_by 未满足处理')
        return undefined
      }
      throw error
    }
  }

  const dependenciesSatisfied = (item: WorkItem): boolean =>
    item.blocked_by.every((depId) => {
      const state = dependencyState(depId)
      return state !== undefined && DEPENDENCY_SATISFIED_STATES.includes(state)
    })

  /** 候选（方案 §2.2）：`state=queued` 且 `blocked_by` 全部 done / cancelled；FIFO。 */
  const candidates = (scope: DispatchScope): WorkItem[] =>
    runtime
      .workitem_list(
        scope.project_id === undefined
          ? { state: 'queued' }
          : { project_id: scope.project_id, state: 'queued' },
      )
      .filter((item) => dependenciesSatisfied(item))

  /**
   * 派发失败后的释放（方案 §2.2 / §2.5，Leader 追认 2026-12-20）：交给 runtime 按 `attempt / max_attempts`
   * 分支——未到上限清 lease 回 `queued`（等下一次派发），到上限落 `failed`（`reason = 'dispatch_failed'`）。
   * 释放本身没命中时只 warn：lease 到期后过期回收会把它退回 queued，不会挂死在 working。
   *
   * @returns `'queued'` 回 queued 等重试 / `'failed'` 到上限已落终态 / `'unreleased'` 没命中（什么都没清：
   * 等 lease 过期回收兜底，或工单已被 cancel / 改 `blocked_by` 移走）。调用方只按 `'failed'` 与其余两值区分
   * `skipped` 的 reason（`dispatch_failed` 与 `ensure_failed` / `followup_failed`）——`unreleased` 与 `queued`
   * 记同一个 reason，口径见 `DispatchSkipReason`。
   */
  const releaseClaim = async (
    workitem: WorkItem,
    leaseId: string,
  ): Promise<'queued' | 'failed' | 'unreleased'> => {
    const released = await runtime.releaseLease(workitem.id, leaseId)
    if (!released.released) {
      warn(
        TAG +
          ' 派发失败后释放 lease 未命中（workitem=' +
          workitem.id +
          ', reason=' +
          released.reason +
          '）：lease 到期后由过期回收退回 queued',
      )
      return 'unreleased'
    }
    if (released.state === 'failed') {
      warn(
        TAG +
          ' 工单 ' +
          workitem.id +
          ' 派发失败且 attempt 已到上限（' +
          workitem.attempt +
          '/' +
          workitem.max_attempts +
          '），落 failed（reason=' +
          DISPATCH_FAILED_REASON +
          '）',
      )
      return 'failed'
    }
    return 'queued'
  }

  const runPass = async (
    trigger: DispatchTrigger,
    scope: DispatchScope,
    reclaim: () => Promise<ReclaimPortion>,
  ): Promise<DispatchPass> => {
    const reclaimed = await reclaim()
    const dispatched: DispatchedItem[] = []
    const skipped: DispatchSkip[] = []
    const busy = busySessions()

    for (const candidate of candidates(scope)) {
      if (isHumanTarget(candidate.to)) {
        // 方案 §2.2：to = human 不建会话、不派发；工单留在 queued 进收件箱
        skipped.push({ workitem_id: candidate.id, reason: 'human_target' })
        continue
      }
      const key = sessionKeyOf(candidate)
      if (busy.has(key)) {
        skipped.push({ workitem_id: candidate.id, reason: 'session_busy' })
        continue
      }
      const preset = candidate.to

      const claimed = await runtime.claim(candidate.id)
      if (!claimed.claimed) {
        // not_queued / session_busy / conflict：别人先摆了这一手（或这一张已经被改走了）
        skipped.push({ workitem_id: candidate.id, reason: claimed.reason })
        continue
      }
      const workitem = claimed.workitem
      const leaseId = workitem.lease_id
      if (leaseId === null) {
        // claim 成功必然写了 lease_id（领域契约）；读到 null 说明有人绕过写入入口改了库
        warn(TAG + ' 认领成功但读不到 lease_id（workitem=' + workitem.id + '），本轮不投递')
        skipped.push({ workitem_id: workitem.id, reason: 'missing_lease' })
        continue
      }

      let ensured: EnsureSessionResult | undefined
      try {
        ensured = await ensureSession({ project_id: workitem.project_id, preset })
      } catch (error) {
        // ensureSession 的契约是「绝不抛错」；注入的 fake / 将来改坏时一律按派发失败处理
        warn(TAG + ' ensureSession 抛错（workitem=' + workitem.id + '）：' + messageOf(error))
        ensured = undefined
      }
      if (ensured === undefined) {
        const released = await releaseClaim(workitem, leaseId)
        // 到上限 → 已落 failed（终态，不再重试）；否则回 queued 等下一轮
        skipped.push({
          workitem_id: workitem.id,
          reason: released === 'failed' ? 'dispatch_failed' : 'ensure_failed',
        })
        continue
      }

      try {
        await deliver(ensured.agent, renderDispatchPrompt(workitem))
      } catch (error) {
        warn(
          TAG +
            ' followup 失败（workitem=' +
            workitem.id +
            ', session=' +
            ensured.sessionId +
            '）：' +
            messageOf(error),
        )
        const released = await releaseClaim(workitem, leaseId)
        skipped.push({
          workitem_id: workitem.id,
          reason: released === 'failed' ? 'dispatch_failed' : 'followup_failed',
        })
        continue
      }

      // 这一会话现在忙了：同一轮里它的后续候选直接跳过（不必再去 claim 撞一次 session_busy）
      busy.add(key)
      dispatched.push({
        workitem_id: workitem.id,
        project_id: workitem.project_id,
        to: workitem.to,
        preset,
        session_id: ensured.sessionId,
        lease_id: leaseId,
        outcome: ensured.outcome,
      })
      info(
        TAG +
          ' 已派发工单 ' +
          workitem.id +
          '（session=' +
          ensured.sessionId +
          ', ' +
          ensured.outcome +
          ', lease=' +
          leaseId +
          '）',
      )
    }

    return { trigger, dispatched, skipped, ...reclaimed }
  }

  const emptyPass = (trigger: DispatchTrigger): DispatchPass => ({
    trigger,
    dispatched: [],
    skipped: [],
    ...NO_RECLAIM,
  })

  /** 带工单号的触发按它所属项目扫；工单不存在就 warn 一声、这一轮不派发。 */
  const scopeOfWorkitem = (workitemId: string, trigger: DispatchTrigger): DispatchScope | undefined => {
    try {
      return { project_id: runtime.workitem_get({ id: workitemId }).project_id }
    } catch (error) {
      if (error instanceof WorkitemError && error.code === 'not_found') {
        warn(TAG + ' 触发（' + trigger + '）的工单 ' + workitemId + ' 不存在，本轮不派发')
        return undefined
      }
      throw error
    }
  }

  /** 带工单号触发的派发（在单飞链里跑）：查范围和跑一轮都在链内，读到的状态不会过时。 */
  const passForWorkitem = (
    trigger: DispatchTrigger,
    workitemId: string,
  ): Promise<DispatchPass> => {
    const scope = scopeOfWorkitem(workitemId, trigger)
    if (scope === undefined) return Promise.resolve(emptyPass(trigger))
    return runPass(trigger, scope, () => Promise.resolve(NO_RECLAIM))
  }

  /** 审核通过后通知处理该工单的 agent 会话（to=human 不通知；失败只 warn，不影响后续依赖派发）。 */
  const notifyReviewApproved = async (item: WorkItem): Promise<void> => {
    if (isHumanTarget(item.to)) return
    let ensured: EnsureSessionResult | undefined
    try {
      ensured = await ensureSession({ project_id: item.project_id, preset: item.to })
    } catch (error) {
      warn(TAG + ' 审核通过通知 ensureSession 抛错（workitem=' + item.id + '）：' + messageOf(error))
      return
    }
    if (ensured === undefined) {
      warn(TAG + ' 审核通过未能确保会话（workitem=' + item.id + '，role=' + item.to + '），跳过通知')
      return
    }
    try {
      await deliver(ensured.agent, renderReviewApprovedPrompt(item))
    } catch (error) {
      warn(
        TAG +
          ' 审核通过通知 followup 失败（workitem=' +
          item.id +
          ', session=' +
          ensured.sessionId +
          '）：' +
          messageOf(error),
      )
    }
  }

  /**
   * 单飞链：**同一个调度器实例**同一时间只跑一轮 pass，并发触发按到达顺序排队，各自拿到自己那一轮的结果。
   *
   * 为什么必须单飞：会话键是 `<project>--<preset>`（两个角色同 preset 共用一个会话），而 `claim` 的占用
   * 预检与 DB 唯一索引 `ux_workitems_session_working` 的键是 `(project_id, to)`。两轮并发时，先到的一轮
   * 在 `await ensureSession` 处让出，后到的一轮认领另一个 `to` 的工单时预检查不到占用，两张工单就都会
   * 投进同一个会话。单飞 + 轮内不变的 busy 快照是会话占用的闸门——而这条链是**实例级**的，
   * 所以整个 Host 只能有一个调度器实例。
   *
   * 两条边界（与 `SerialQueue` 同口径）：
   * - 前一轮失败不挡住后一轮：链尾只记「已结束」，某一轮的 rejection 只交给它的调用方；
   * - 链上重入**被拒而不是挂死**：`deliver` / `ensureSession` 等回调继承了在跑那一轮的异步上下文，
   *   此时再调钩子直接 reject `DispatchReentrancyError`；令牌 settle 后置 done，轮里留下的延后回调
   *   （`setTimeout` 等）再调钩子正常排队，不误报重入。
   */
  let passTail: Promise<void> = Promise.resolve()
  const passToken = new AsyncLocalStorage<{ done: boolean }>()
  const enqueuePass = (run: () => Promise<DispatchPass>): Promise<DispatchPass> => {
    const current = passToken.getStore()
    if (current !== undefined && !current.done) {
      return Promise.reject(
        new DispatchReentrancyError(
          '一轮派发里不能再调调度器的钩子：那一轮还在跑，再调会在这条单飞链上等自己（死锁）；' +
            '要在派发过程中触发下一轮，交给接线层在轮外调',
        ),
      )
    }
    const token = { done: false }
    const result = passTail.then(() => passToken.run(token, run))
    const settle = (): void => {
      token.done = true
    }
    void result.then(settle, settle)
    // 链尾只关心「这一轮结束了没有」；成败由调用方拿 result 处理，不能把链卡死
    passTail = result.then(
      (): void => undefined,
      (): void => undefined,
    )
    return result
  }

  return {
    onWorkitemCreated(workitemId: string): Promise<DispatchPass> {
      return enqueuePass(() => passForWorkitem('new_workitem', workitemId))
    },
    onDependencyResolved(workitemId?: string): Promise<DispatchPass> {
      return enqueuePass(() =>
        workitemId === undefined
          ? runPass('dependency_resolved', {}, () => Promise.resolve(NO_RECLAIM))
          : passForWorkitem('dependency_resolved', workitemId),
      )
    },
    onReviewRejected(workitemId: string): Promise<DispatchPass> {
      return enqueuePass(() => passForWorkitem('review_rejected', workitemId))
    },
    onReviewApproved(workitemId: string, notify = true): Promise<DispatchPass> {
      return enqueuePass(async () => {
        const scope = scopeOfWorkitem(workitemId, 'review_approved')
        if (scope === undefined) return emptyPass('review_approved')
        if (notify) {
          const item = runtime.workitem_get({ id: workitemId })
          await notifyReviewApproved(item)
        }
        return runPass('review_approved', scope, () => Promise.resolve(NO_RECLAIM))
      })
    },
    onHostStartup(): Promise<DispatchPass> {
      return enqueuePass(() =>
        runPass('host_startup', {}, async () => {
          // 上一进程留下的 working 一律按过期回收（不看 lease_until），再扫全部 queued
          const recovered = await runtime.recoverOnStartup()
          return { renewed: [], requeued: recovered.requeued, failed: recovered.failed }
        }),
      )
    },
    onTick(): Promise<DispatchPass> {
      return enqueuePass(() =>
        runPass('tick', {}, async () => {
          const renewed = await runtime.renewLeases()
          const expired = await runtime.sweepExpiredLeases()
          return { renewed, requeued: expired.requeued, failed: expired.failed }
        }),
      )
    },
  }
}

/**
 * 会话 live 探针（方案 §2.5：tick 只给「working 且会话 live」的工单续租）：`agents.get(会话号)` 命中即 live。
 *
 * - 会话号 = `<project_id>--<to>`（`composeSessionId`，与 `ensureSession` 同一出口）；
 * - 不吞 `agents.get` 的异常：按 runtime 的口径把异常冒给调用方（那一轮不续租）。
 */
export function createSessionLiveProbe(deps: { agents: EnsureAgentsLike }): SessionLiveProbe {
  return (session) => {
    const live = deps.agents.get(composeSessionId(session.project_id, session.to))
    return live !== undefined && live !== null
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
