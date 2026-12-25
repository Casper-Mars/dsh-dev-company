/**
 * 审核决定（方案第三节 / §5.1 / §5.3）：Web 收件箱与卡片回调共用这一份 decide。
 *
 * 一份逻辑：通过 / 打回的状态迁移、reason 必填、decided_by 记录、gate_decisions 落库与决定后的会话唤醒
 * 都在这里；Web 收件箱与卡片回调（`src/im/callback.ts`）都调同一个 `createReviewDecider` 实例，
 * 别在两边各写一份校验或各开一个写事务。
 *
 * 写入口与队列：
 * - 整个决定排在 runtime 的同一条串行队列上（`runtime.runWrite`），不绕过队列（方案 §2.5 的单写者）；
 * - 工单行仍走唯一业务写入口 `writeWorkitem`：一个 `BEGIN IMMEDIATE` 里「读现状 → 状态门 → 落库 → 读回」；
 * - `gate_decisions` 那一行在 `writeWorkitem` 的 plan 回调里插——plan 就在同一个事务内执行，所以
 *   「工单状态迁移」与「审核决定」要么都落、要么都回滚（不改 `writeWorkitem` 的签名）。
 *
 * 状态口径（方案第三节）：
 * - 只有 `in_review` 且 `requires_review=true` 的工单可以审核；其余状态 / 免审工单报 `invalid_transition`；
 * - 通过 → `done`（写 `finished_at`、清 `reason`）；打回 → `queued`（`reason = 打回理由`，必填）；
 * - `decided_by` 必填：Web 是 `human:web`，卡片回调是 `human:feishu:<open_id>`（open_id 就在里面）；
 * - `reason` 打回必填（去首尾空白后非空）；通过可选，存进 gate_decisions.reason（没带就是 NULL）；
 * - 被拒的决定不落任何东西（校验在事务前、状态门在事务内，抛错整笔回滚）。
 *
 * 决定后的会话唤醒（方案 §2.3）：
 * - 打回 → 调注入的 `onReviewRejected(workitemId)`（调度器的「审核驳回」钩子）；
 * - 通过 → 调注入的 `onReviewApproved(workitemId)`（通知处理该工单的 agent，并解锁 blocked_by）；
 * - 钩子从外面注入，**不依赖真实调度器**；不注入就只落库、不做唤醒（result.wake.hook 为 `null`）；
 * - 唤醒在队列**外**触发：调度钩子会再进 runtime（claim / list），放进 `runWrite` 回调会撞队列重入；
 * - 唤醒钩子抛错不回滚已落库的决定：warn 一声并在 result.wake.error 里带出来（决定已经生效，
 *   调用方不该因为唤醒失败去重试打回 / 通过——重试只会撞 `invalid_transition`）。
 */
import type { DatabaseSync } from 'node:sqlite'
import { describeValue } from '../domain/error-text.js'
import { WorkitemError, assertTransition, type WorkItem, type WorkitemState } from '../domain/workitem.js'
import { requireText, validateReason } from '../domain/validation.js'
import {
  insertGateDecision,
  type GateDecision,
  type GateDecisionValue,
} from '../store/gate-decision-rows.js'
import { writeWorkitem } from '../tools/workitem-tools.js'
import type { WorkitemRuntime } from './workitem-runtime.js'

/** 审核决定：通过 / 打回（与 `gate_decisions.decision` 同值）。 */
export type ReviewDecision = GateDecisionValue

/**
 * 一次审核决定的入参（Web 收件箱与卡片回调都喂这个形状）。
 *
 * 字段名口径：工单编号在这里叫 `workitem_id`（报错的 `field` 也是 `workitem_id`）；
 * 六个工具层同义字段叫 `id`，两边不统一是沿用各自入口的命名，别互相套用。
 */
export interface ReviewDecideInput {
  workitem_id: string
  decision: ReviewDecision
  /** 打回必填；通过可选（`validateReason` 同一份校验）。空串 / 纯空白按「没带」。 */
  reason?: string | null
  /** 决定人：Web 用 `human:web`，飞书用 `human:feishu:<open_id>`。 */
  decided_by: string
  /** 通过时是否通知处理该工单的 agent 会话；缺省 true（飞书卡片/旧客户端），Web 弹窗显式传。 */
  notify_session?: boolean
}

/** 唤醒钩子第二参：`notify` 为 false 时，通过只解锁依赖、不通知原 agent 会话（打回钩子忽略）。 */
export interface ReviewWakeOptions {
  notify: boolean
}

/** 唤醒钩子（签名与调度器 `onReviewRejected` / `onReviewApproved` 兼容，返回值忽略）。 */
export type ReviewWakeHook = (workitemId: string, options: ReviewWakeOptions) => unknown

/** 可注入的唤醒钩子；不注入就只落库（钩子与真实调度器解耦，单测用 spy / fake）。 */
export interface ReviewWakeHooks {
  onReviewRejected?: ReviewWakeHook
  onReviewApproved?: ReviewWakeHook
}

/** 构造审核决定器需要的依赖。 */
export interface ReviewDeciderDeps {
  /** 与其它写操作共用的 runtime（决定排同一条串行队列，见文件头）。 */
  runtime: WorkitemRuntime
  /** store 连接（要已 migrate）；`gate_decisions` 与工单状态同事务落库。 */
  db: DatabaseSync
  /** 时钟；缺省 `() => new Date()`，时间一律 `toISOString()`（RFC3339 毫秒 UTC）。 */
  now?: () => Date
  /** 决定后的会话唤醒钩子（调度器提供）；不注入就不唤醒。 */
  wake?: ReviewWakeHooks
  /** warn 日志（唤醒失败时用；缺省 `console.warn`）。 */
  warn?: (message: string) => void
}

/** 决定后实际调用的唤醒钩子名；`null` 表示没注入对应钩子。 */
export type ReviewWakeHookName = 'onReviewRejected' | 'onReviewApproved'

/** 唤醒结果：调了哪个钩子；抛错时 `error` 带消息（决定已落库，不回滚）。 */
export interface ReviewWakeOutcome {
  hook: ReviewWakeHookName | null
  error?: string
}

/** 一次审核决定的结果：落库后的工单、写进去的 gate_decisions 行、唤醒结果。 */
export interface ReviewDecisionResult {
  workitem: WorkItem
  gate: GateDecision
  wake: ReviewWakeOutcome
}

/** 审核决定器：Web 收件箱与卡片回调用同一个实例（逻辑只有这一份）。 */
export interface ReviewDecider {
  decide(input: ReviewDecideInput): Promise<ReviewDecisionResult>
}

/** 日志前缀。 */
const TAG = '[dsh-dev-company/review]'

function validateDecision(value: unknown): ReviewDecision {
  if (value !== 'approve' && value !== 'reject') {
    throw new WorkitemError(
      'invalid_argument',
      'decision 必须是 approve / reject 之一（收到 ' + describeValue(value) + '）',
      'decision',
    )
  }
  return value
}

/** 建审核决定器：一份 deps 建出一个 decide，所有决定走 runtime 的同一条串行队列。 */
export function createReviewDecider(deps: ReviewDeciderDeps): ReviewDecider {
  const { runtime, db } = deps
  const now = deps.now ?? ((): Date => new Date())
  const warn = deps.warn ?? ((message: string): void => console.warn(message))
  const wake = deps.wake ?? {}

  const triggerWake = async (
    workitemId: string,
    decision: ReviewDecision,
    options: ReviewWakeOptions,
  ): Promise<ReviewWakeOutcome> => {
    const hookName: ReviewWakeHookName =
      decision === 'approve' ? 'onReviewApproved' : 'onReviewRejected'
    const hook = wake[hookName]
    if (hook === undefined) return { hook: null }
    try {
      await hook(workitemId, options)
      return { hook: hookName }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      warn(
        TAG +
          ' 审核决定已落库，但唤醒钩子 ' +
          hookName +
          ' 失败（workitem=' +
          workitemId +
          '）：' +
          message,
      )
      return { hook: hookName, error: message }
    }
  }

  const decide = async (input: ReviewDecideInput): Promise<ReviewDecisionResult> => {
    // 入参校验在进队列之前：不合法的决定不占队列、不碰库；异步方法统一以 rejected Promise 报错
    const workitemId = requireText(input.workitem_id, 'workitem_id', { trim: true })
    const decision = validateDecision(input.decision)
    const decidedBy = requireText(input.decided_by, 'decided_by', { trim: true })
    const notifySession = input.notify_session
    if (notifySession !== undefined && typeof notifySession !== 'boolean') {
      throw new WorkitemError(
        'invalid_argument',
        'notify_session 必须是布尔值（收到 ' + describeValue(notifySession) + '）',
        'notify_session',
      )
    }
    const rawReason =
      decision === 'reject'
        ? requireText(input.reason, 'reason', { trim: true })
        : validateReason(input.reason)
    // 打回时 rawReason 必是非空字符串（上面 requireText 拦过）；通过时可以没带，存成 NULL
    const reason: string | null = rawReason ?? null

    const written = await runtime.runWrite((): { workitem: WorkItem; gate: GateDecision } => {
      let gate: GateDecision | undefined
      const workitem = writeWorkitem(db, workitemId, (current) => {
        if (current === null) {
          throw new WorkitemError('not_found', '工单 ' + workitemId + ' 不存在', 'id')
        }
        if (!current.requires_review) {
          throw new WorkitemError(
            'invalid_transition',
            '工单 ' + current.id + ' 的 requires_review=false：免审工单不进入审核',
            'requires_review',
          )
        }
        if (current.state !== 'in_review') {
          throw new WorkitemError(
            'invalid_transition',
            '工单 ' +
              current.id +
              ' 当前状态是 ' +
              current.state +
              '：只有 in_review 的工单可以审核（通过 → done，打回 → queued）',
            'state',
          )
        }
        const target: WorkitemState = decision === 'approve' ? 'done' : 'queued'
        assertTransition(current.state, target, current.id)
        const at = now().toISOString()
        const next: WorkItem = {
          ...current,
          state: target,
          lease_id: null,
          lease_until: null,
          // 通过清掉上次打回原因（与 gate_decisions 的历史行分开）；打回写这次的理由
          reason: decision === 'approve' ? null : reason,
          updated_at: at,
        }
        if (target === 'done') next.finished_at = at
        // plan 在 writeWorkitem 的事务内执行：这一行与工单状态迁移同事务提交 / 回滚
        gate = insertGateDecision(db, {
          workitem_id: current.id,
          decision,
          decided_by: decidedBy,
          reason,
          create_time: at,
        })
        return { record: next }
      })
      if (gate === undefined) {
        throw new WorkitemError('corrupt', '工单 ' + workitemId + ' 审核后没有记录审核决定', 'decision')
      }
      return { workitem, gate }
    })

    // 唤醒在队列外触发（见文件头）：钩子会再进 runtime
    const wakeOutcome = await triggerWake(workitemId, decision, { notify: notifySession !== false })
    return { workitem: written.workitem, gate: written.gate, wake: wakeOutcome }
  }

  return { decide }
}
