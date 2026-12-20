/**
 * 卡片回调（方案 §5.1 / §5.3）：把一次按钮操作翻译成一次审核决定。
 *
 * 流程：校验群（`allowedChatIds`）→ 校验按钮 → 按 `message_id` 在 `im_card` 里找到工单 → 调**同一套审核逻辑**
 * （`src/runtime/review.ts` 的 `decide`：同一个入参形状、同一份校验、同一份落库；Web 收件箱也调它）→
 * 结果翻成 toast。`decided_by` 记 `human:feishu:<open_id>`（open_id 就是飞书操作人）。
 *
 * 回调**永远不抛错**：每种失败都变成用户能看懂的 toast（飞书客户端只显示 toast，返回错误只会显示通用失败）。
 * - 群不在白名单 → warning「无权操作这张卡片」；
 * - 按钮不是 approve / reject → warning「未知的操作」；
 * - message_id 查不到卡片 → warning「该卡片已失效，请回 Web 查看」；
 * - 打回没填 reason → warning「打回必须填写理由」；
 * - 工单已经不在 in_review（已通过 / 已打回 / 已被别人处理）→ info「该事项已处理，无需重复操作」；
 * - 其余失败 → warn 日志 + error「平台暂时不可用，请稍后重试」。
 *
 * 幂等：不另建动作日志（store 只有 `im_card` / `gate_decisions` 两张表）——重复点击靠审核决定的
 * 状态门兜底：第一次通过后工单是 `done`、第一次打回后是 `queued`，再点只会得到
 * `invalid_transition` 的 info toast，不会多写 `gate_decisions`，也不会再唤醒会话。
 *
 * 会话唤醒仍在审核决定里（`onReviewRejected` / `onDependencyResolved` 钩子从外面注入），本文件不直接
 * 依赖调度器。
 */
import type { DatabaseSync } from 'node:sqlite'
import { WorkitemError } from '../domain/workitem.js'
import type { ReviewDecider, ReviewDecision } from '../runtime/review.js'
import { findImCardByMessageId } from '../store/im-card-rows.js'
import type { ImCardAction, ImCardActionResult, ImCardToastType } from './types.js'

/** 日志前缀。 */
const TAG = '[dsh-dev-company/im]'

/** 飞书操作人的身份前缀（与平台原实现一致：`human:feishu:<open_id>`）。 */
export const FEISHU_ACTOR_PREFIX = 'human:feishu:'

/** 构造卡片回调处理器的依赖。 */
export interface CardActionHandlerDeps {
  /** store 连接（按 message_id 找 `im_card` 投影）。 */
  db: DatabaseSync
  /** 审核决定入口（`createReviewDecider(...).decide`）——与 Web 收件箱共用同一个，别在这里再写一份。 */
  decide: ReviewDecider['decide']
  /** 允许回调的群（方案 §5.2 的 `im.allowed_chat_ids`）。 */
  allowedChatIds: readonly string[]
  /** info 日志（成功回调的审计行：工单 / 动作 / open_id / 群）。 */
  info?: (message: string) => void
  /** warn 日志（失败 / 被拒路径）。 */
  warn?: (message: string) => void
}

/** 卡片回调处理器：一次卡片操作进，一个 toast 出。 */
export interface CardActionHandler {
  handle(action: ImCardAction): Promise<ImCardActionResult>
}

function toast(type: ImCardToastType, content: string): ImCardActionResult {
  return { type, content }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 建卡片回调处理器：把卡片操作转成 `decide` 调用，失败一律翻 toast（不抛错）。 */
export function createCardActionHandler(deps: CardActionHandlerDeps): CardActionHandler {
  const { db, decide } = deps
  const allowed = new Set(deps.allowedChatIds)
  const info = deps.info ?? ((message: string): void => {})
  const warn = deps.warn ?? ((message: string): void => console.warn(message))

  const handle = async (action: ImCardAction): Promise<ImCardActionResult> => {
    const chatId = typeof action.chatId === 'string' ? action.chatId : ''
    if (!allowed.has(chatId)) {
      warn(TAG + ' 卡片回调来自未授权的群（chat=' + JSON.stringify(chatId) + '）')
      return toast('warning', '无权操作这张卡片')
    }
    if (action.action !== 'approve' && action.action !== 'reject') {
      return toast('warning', '未知的操作')
    }
    const decision: ReviewDecision = action.action
    const messageId = typeof action.messageId === 'string' ? action.messageId : ''
    const record = messageId === '' ? null : findImCardByMessageId(db, messageId)
    if (record === null) {
      warn(TAG + ' 卡片回调找不到卡片（message_id=' + JSON.stringify(messageId) + '）')
      return toast('warning', '该卡片已失效，请回 Web 查看')
    }
    const openId = typeof action.openId === 'string' ? action.openId.trim() : ''
    if (openId === '') {
      warn(TAG + ' 卡片回调缺少操作人 open_id（workitem=' + record.workitem_id + '）')
      return toast('warning', '无法识别操作人，请回 Web 查看')
    }
    const rawReason = action.form?.reason
    // 字符串去首尾空白；非字符串**原样**透传给 decide 的 reason 校验（别吞成空串，否则通过路径的
    // 非法 reason 会被静默忽略、拒绝路径的文案也分不出是哪一种错）
    const reason =
      typeof rawReason === 'string'
        ? rawReason.trim()
        : (rawReason as string | undefined)
    const decidedBy = FEISHU_ACTOR_PREFIX + openId
    info(
      TAG +
        ' 卡片操作（workitem=' +
        record.workitem_id +
        ', action=' +
        decision +
        ', open_id=' +
        openId +
        ', chat=' +
        chatId +
        '）',
    )
    try {
      const outcome = await decide({
        workitem_id: record.workitem_id,
        decision,
        reason: reason === '' ? undefined : reason,
        decided_by: decidedBy,
      })
      if (outcome.wake.error !== undefined) {
        warn(
          TAG +
            ' 审核决定已落库，但会话唤醒失败（workitem=' +
            record.workitem_id +
            ', hook=' +
            (outcome.wake.hook ?? 'none') +
            '）：' +
            outcome.wake.error,
        )
      }
      return toast('success', decision === 'approve' ? '已通过' : '已打回')
    } catch (error) {
      return failureToast(error, decision, warn)
    }
  }

  return { handle }
}

/**
 * 审核失败翻成 toast（映射见文件头）。
 *
 * `reason` 的报错按 `decision` 区分：只有**打回**缺 reason 说「打回必须填写理由」；通过路径带了非字符串
 * reason 时是参数不合法，按原始错误文案提示（别说成打回理由——那张卡根本不是打回）。
 */
function failureToast(
  error: unknown,
  decision: ReviewDecision,
  warn: (message: string) => void,
): ImCardActionResult {
  if (error instanceof WorkitemError) {
    if (error.code === 'invalid_argument') {
      if (error.field === 'reason' && decision === 'reject') {
        return toast('warning', '打回必须填写理由')
      }
      return toast('warning', error.message)
    }
    if (error.code === 'invalid_transition') {
      return toast('info', '该事项已处理，无需重复操作')
    }
    if (error.code === 'not_found') {
      return toast('warning', '该卡片已失效，请回 Web 查看')
    }
  }
  warn(TAG + ' 卡片回调处理失败：' + messageOf(error))
  return toast('error', '平台暂时不可用，请稍后重试')
}
