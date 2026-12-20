/**
 * 飞书验收卡片的公共形状（方案 §5.1 / §5.2）。
 *
 * 飞书客户端、配置、轮询节奏全部**依赖注入**：本目录不 import 任何飞书 SDK、不发网络请求；
 * 发卡 / 改卡、卡片回调都从外面传进来（单测用 fake）。
 */

/** 出站卡片通道：发新卡返回 message_id，patch 原卡按 message_id 改。 */
export interface ImCardMessenger {
  sendCard(chatId: string, cardJson: string): Promise<string>
  patchCard(messageId: string, cardJson: string): Promise<void>
}

/** 一次卡片回调（飞书事件解出来的最小形状；action = 按钮 name，form = 表单字段）。 */
export interface ImCardAction {
  messageId: string
  chatId: string
  /** 飞书操作人 open_id（记进 gate_decisions.decided_by）。 */
  openId: string
  /** 按钮 name：`approve` / `reject`。 */
  action: string
  /**
   * 表单字段（按组件 name，例如 `reason`）。值是不可信输入（飞书事件解析出来的 JSON，可能不是
   * 字符串）：回调**原样**交给审核决定，由 `decide` 的 `reason` 校验去拒，别在回调里静默吞成空串。
   */
  form?: Readonly<Record<string, unknown>>
}

/** 卡片回调的 toast 结果（回调永远返回 toast，不抛错）。 */
export type ImCardToastType = 'success' | 'info' | 'warning' | 'error'

export interface ImCardActionResult {
  type: ImCardToastType
  content: string
}

/** 卡片轮询的配置（方案 §5.2 的 `im.allowed_chat_ids` / `im.max_cards`；app_id / app_secret 归接线）。 */
export interface ImCardConfig {
  /** 允许发卡 / 回调的群；第一项是发卡群（与原生实现一致）。空数组 = 不发卡（warn）。 */
  allowedChatIds: readonly string[]
  /** 每轮最多打理的待审核工单数（方案 §5.1）。 */
  maxCards: number
}
