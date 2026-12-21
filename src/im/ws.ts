/**
 * 飞书卡片回调的**长连接**入口（方案 §5.1 / §5.2，与平台原实现同口径）：`WSClient` + `EventDispatcher`，
 * 只订阅 `card.action.trigger`，把事件翻成 `ImCardAction` 交给 `createCardActionHandler`（同一份审核决定），
 * 再把结果翻回飞书要的 toast 响应。
 *
 * 走**官方 SDK**（`@larksuiteoapi/node-sdk`）：SDK 的适配层、懒加载与注入面都在 `src/im/lark-sdk.ts`；
 * 本文件不 import SDK。为什么是长连接而不是 Webhook：长连接只要 `app_id` / `app_secret`（与现有 `im` 配置
 * 是同一份），不要 verification token / encrypt key，也不占宿主的 web 路由——宿主侧因此少一处接线。
 *
 * 形状边界（同 `feishu.ts`）：SDK 从外面注入（`sdk`），缺省在 `start()` 里**懒加载**——`im.enabled=false`
 * 的宿主根本不加载这个 SDK；单测注入假 SDK，**不连真飞书、不用真实 app_secret、不访问网络**。
 *
 * 失败口径：`start()` **永不 reject**（缺凭据是构造期抛可读错；SDK 加载 / 连接 / 启动抛错都 warn 一行），
 * 所以接线层 fire-and-forget 调用它不会把宿主顶崩——飞书连不上只意味着卡片回调暂时不可用，
 * 轮询发卡、Web 收件箱与六件工具照常。
 *
 * 回调响应口径：事件处理器返回 `{ toast: { type, content } }`（飞书 `card.action.trigger` 回调响应形状，
 * 与平台原实现的 `CardActionTriggerResponse{Toast}` 一致）；不返回 `card`（改卡仍由轮询的 patch 负责，
 * 重复点击靠审核决定的状态门兜底，见 `callback.ts`）。
 */
import type { CardActionHandler } from './callback.js'
import {
  DEFAULT_FEISHU_TIMEOUT_MS,
  createSdkLogger,
  loadLarkSdk,
  messageOf,
  type LarkEventDispatcherLike,
  type LarkSdkLike,
  type LarkWsClientLike,
} from './lark-sdk.js'
import type { ImCardAction, ImCardActionResult, ImCardToastType } from './types.js'

/** 日志前缀。 */
const TAG = '[dsh-dev-company/im]'

/** 订阅的卡片回调事件名（飞书事件 / 回调类型，EventDispatcher 的 handler key）。 */
export const CARD_ACTION_EVENT_KEY = 'card.action.trigger'

/** 长连接回调的装配 / 启动错误（缺凭据等构造期问题）。 */
export class ImConnectionError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ImConnectionError'
  }
}

function objectOf(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function stringOf(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/**
 * 把 `card.action.trigger` 事件载荷翻成 `ImCardAction`（**只读不抛**：缺字段落空串，由回调处理器翻 toast）。
 *
 * 两种载荷都认：
 * - `EventDispatcher` 解析后交给 handler 的**扁平形状**（v2：`header` / `event` 被摊到顶层，
 *   `operator` / `context` / `action` 在顶层）；
 * - 原始事件（`{ schema, header, event: { ... } }`，手工重放 / 别的入口给过来时）。
 * 字段映射照平台原实现的 `dispatch`：`context.open_message_id` → messageId、`context.open_chat_id` → chatId、
 * `operator.open_id` → openId、`action.name` → action、`action.form_value` → form（**值原样透传**，
 * 不做字符串化 / 吞空——表单值是不可信输入，交给审核决定的 reason 校验判）。
 */
export function cardActionFromEvent(payload: unknown): ImCardAction {
  const root = objectOf(payload) ?? {}
  const event = objectOf(root.event) ?? root
  const context = objectOf(event.context) ?? {}
  const operator = objectOf(event.operator) ?? {}
  const action = objectOf(event.action) ?? {}
  const form = objectOf(action.form_value)
  const mapped: ImCardAction = {
    messageId: stringOf(context.open_message_id),
    chatId: stringOf(context.open_chat_id),
    openId: stringOf(operator.open_id),
    action: stringOf(action.name),
  }
  if (form !== undefined) mapped.form = form
  return mapped
}

/** 一次卡片回调的响应（飞书 `card.action.trigger` 回调响应：只带 toast，不带 card）。 */
export interface CardActionToastResponse {
  toast: { type: ImCardToastType; content: string }
}

/** 回调结果 → 飞书响应（与 `card.ts` 的 toast 类型集一一对应）。 */
export function cardActionResponse(result: ImCardActionResult): CardActionToastResponse {
  return { toast: { type: result.type, content: result.content } }
}

/** 长连接回调入口：一个实例管一条长连接。 */
export interface CardActionConnection {
  /** 建 dispatcher / WSClient 并开始收事件（幂等：同一实例只建一个连接）。**永不 reject**（失败只 warn）。 */
  start(): Promise<void>
  /** 停连接（幂等；未启动时无操作）。 */
  stop(): void
}

/** 构造长连接回调入口的依赖。 */
export interface CardActionConnectionDeps {
  /** 飞书应用的 app_id（`im.app_id`）。 */
  appId: string
  /** 飞书应用的 app_secret（`im.app_secret`；只进 SDK，不进日志）。 */
  appSecret: string
  /** 卡片回调处理器（`createCardActionHandler` 的产物，与 Web 收件箱共用同一份 `decide`）。 */
  handler: CardActionHandler
  /** 官方 SDK 注入（单测用假实现，不连真网络）；缺省懒加载 `@larksuiteoapi/node-sdk`。 */
  sdk?: LarkSdkLike
  /** 首连握手与端点发现的单次超时（毫秒）；缺省 {@link DEFAULT_FEISHU_TIMEOUT_MS}。 */
  timeoutMs?: number
  /** info 日志（连接就绪 / 启动成功 / 停止）。 */
  info?: (message: string) => void
  /** warn 日志（启动失败 / 断线重连 / SDK 错误）。 */
  warn?: (message: string) => void
}

/**
 * 建长连接回调入口：`start()` 建一个 `EventDispatcher`（只注册 `card.action.trigger`）与一个 `WSClient`
 * （`autoReconnect: true`，重连由 SDK 自己管），把每条卡片操作交给 `handler`，返回 toast 响应。
 *
 * 缺 `app_id` / `app_secret` 在**构造期**抛 `ImConnectionError`（可读，接线层接住后只 warn）。
 * `start()` 永不 reject：SDK 加载、构造、`start()` 抛错都只 warn；已经 `stop()` 过就不再建 / 建了立刻关。
 */
export function createCardActionConnection(deps: CardActionConnectionDeps): CardActionConnection {
  const appId = deps.appId.trim()
  const appSecret = deps.appSecret.trim()
  if (appId === '') {
    throw new ImConnectionError(TAG + ' 缺少 app_id：im.enabled=true 时长连接回调需要它')
  }
  if (appSecret === '') {
    throw new ImConnectionError(TAG + ' 缺少 app_secret：im.enabled=true 时长连接回调需要它')
  }
  const info = deps.info ?? ((message: string): void => {})
  const warn = deps.warn ?? ((message: string): void => console.warn(message))
  const timeoutMs = deps.timeoutMs ?? DEFAULT_FEISHU_TIMEOUT_MS
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) {
    throw new ImConnectionError(
      TAG + ' timeoutMs 必须是正整数（毫秒），收到 ' + JSON.stringify(timeoutMs),
    )
  }
  // SDK 自己的日志：error / warn 转进接线层的 warn，其余静默（连接就绪与失败由 onReady / onError 报）
  const sdkLogger = createSdkLogger(warn)

  let stopped = false
  let client: LarkWsClientLike | undefined
  let pending: Promise<void> | undefined

  const ensureStarted = async (): Promise<void> => {
    try {
      const sdk = deps.sdk ?? (await loadLarkSdk())
      if (stopped) return
      const dispatcher = sdk.createEventDispatcher({
        verificationToken: '',
        encryptKey: '',
        logger: sdkLogger,
      })
      dispatcher.register({
        [CARD_ACTION_EVENT_KEY]: async (data: unknown): Promise<CardActionToastResponse> => {
          const action = cardActionFromEvent(data)
          let result: ImCardActionResult
          try {
            result = await deps.handler.handle(action)
          } catch (error) {
            // 回调处理器承诺不抛错；这里再兜一层，别让一次事件把长连接的响应变成 500
            warn(TAG + ' 卡片回调处理器抛错（已翻成 error toast）：' + messageOf(error))
            result = { type: 'error', content: '平台暂时不可用，请稍后重试' }
          }
          return cardActionResponse(result)
        },
      })
      const ws = sdk.createWsClient({
        appId,
        appSecret,
        autoReconnect: true,
        timeoutMs,
        logger: sdkLogger,
        // 「已启动」只在 onReady（首次握手成功）时打：SDK 的 start() 不等连上就返回，而且对不合形状的
        // app_id 只打日志不抛错——提前报「已启动」会变成假信号
        onReady: () =>
          info(TAG + ' 飞书长连接已启动并已就绪（卡片回调走 ' + CARD_ACTION_EVENT_KEY + ' 长连接）'),
        onReconnecting: () => warn(TAG + ' 飞书长连接断开，SDK 正在重连'),
        onReconnected: () => info(TAG + ' 飞书长连接已重连'),
        onError: (error) => warn(TAG + ' 飞书长连接错误（SDK 重试仍失败）：' + messageOf(error)),
      })
      client = ws
      await ws.start({ eventDispatcher: dispatcher })
      if (stopped) {
        // start 期间就被 stop 了：建好的连接立刻关掉（不留一条没人管的连接；stop 已经关过就不再关第二次）
        if (client === ws) {
          client = undefined
          try {
            ws.close()
          } catch {
            // 收尾失败不影响结论（连接本来就要停）
          }
        }
      }
    } catch (error) {
      // 已经 stop 过（拆卸期间启动失败）就不再报，避免拆卸尾巴上的噪音
      if (stopped) return
      warn(
        TAG +
          ' 飞书长连接启动失败，卡片回调暂时不可用（轮询发卡 / Web 收件箱 / 六件工具照常，宿主不受影响）：' +
          messageOf(error),
      )
    }
  }

  const start = (): Promise<void> => {
    if (pending !== undefined) return pending
    if (stopped) return Promise.resolve()
    pending = ensureStarted()
    return pending
  }

  const stop = (): void => {
    stopped = true
    const ws = client
    client = undefined
    if (ws === undefined) return
    try {
      ws.close()
      info(TAG + ' 飞书长连接已停止')
    } catch (error) {
      warn(TAG + ' 关闭飞书长连接失败：' + messageOf(error))
    }
  }

  return { start, stop }
}
