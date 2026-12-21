/**
 * 飞书审核卡片的出站客户端（方案 §5.1 / §5.2 的 `im` 配置）：**发卡**与 **patch 原卡** 两个动作。
 *
 * 走**官方 SDK**（`@larksuiteoapi/node-sdk` 的 `Client`）：`im.v1.message.create`（`receive_id_type=chat_id`）/
 * `im.v1.message.patch`——SDK 的适配层与懒加载都在 `src/im/lark-sdk.ts`，本文件不 import SDK，
 * 也不自己拼 HTTP / 调 tenant_access_token（`Client` 自管 token 缓存）。
 *
 * 接线层（`src/wiring.ts`）在 `im.enabled=true` 时用它建 `createReviewCardPoller` 的 messenger；
 * 出站只到发卡 / patch 两个动作，**回调入站不经过这里**。
 *
 * **回调入站走长连接**（方案 §5.1 / §5.2）：`src/im/ws.ts` 用 SDK 的 `WSClient` + `EventDispatcher` 订阅
 * `card.action.trigger`（只要 `app_id` / `app_secret`，不要 verification token / encrypt key，也不占宿主的
 * web 路由），把事件翻成 `ImCardAction` 后交给 `src/im/callback.ts` 的 `createCardActionHandler`。
 *
 * **每次调用自带超时**：SDK 的 axios 实例没有默认超时——适配层按 `timeoutMs`（缺省 10s）给每次 HTTP 请求配
 * axios `timeout`（真中止），这里再用 `withDeadline` 兜一层可读超时（`超过 Nms 未返回`）；poller 把单张失败记进
 * `skipped`、下一轮重试，接口上就靠这条保证「单飞的一轮不会被一个慢请求顶住整条链」。
 *
 * 错误口径不变：SDK 的业务错误（`code !== 0`）与传输错误都翻成可读中文 `FeishuClientError`（带动作、路径、
 * code / msg）；SDK 的客户端从外面注入（`sdk`，单测用假 SDK），**不连真网络、不使用真实 app_secret**。
 * 不读环境变量、不写磁盘、不打印凭据（`app_secret` 只进 SDK 的 Client 构造参数）。
 */
import {
  createLazyLarkClient,
  createSdkLogger,
  withDeadline,
  type LarkApiResponse,
  type LarkClientLike,
  type LarkSdkLike,
} from './lark-sdk.js'
import type { ImCardMessenger } from './types.js'

/** 日志前缀。 */
const TAG = '[dsh-dev-company/im]'

/** 单次调用默认超时（毫秒）：卡片约束要求「客户端调用自带超时」，方案没写死数值，本卡定 10s。 */
export const DEFAULT_FEISHU_TIMEOUT_MS = 10_000

/** 构造飞书客户端的选项（`appId` / `appSecret` 来自 patch 的 `im` 段）。 */
export interface FeishuMessengerOptions {
  appId: string
  appSecret: string
  /** 单次调用超时（毫秒）；缺省 {@link DEFAULT_FEISHU_TIMEOUT_MS}。 */
  timeoutMs?: number
  /** 官方 SDK 注入（单测用假 SDK，不连真网络）；缺省懒加载 `@larksuiteoapi/node-sdk`。 */
  sdk?: LarkSdkLike
  /** warn 日志（SDK 的 error / warn 转进来）。 */
  warn?: (message: string) => void
}

/** 飞书接口的业务错误（`code !== 0`）或传输层错误，都带可读中文与动作名。 */
export class FeishuClientError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'FeishuClientError'
  }
}

/** 把一次调用的失败原因说清楚（动作 + 路径 + 原因）。 */
function failure(action: string, path: string, detail: string): FeishuClientError {
  return new FeishuClientError(TAG + ' ' + action + ' 失败（' + path + '）：' + detail)
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 判 SDK 的响应信封：`code === 0` 才算成功，否则把 code / msg 翻成可读错。 */
function ok<T extends LarkApiResponse>(
  action: string,
  path: string,
  response: T | null | undefined,
): T {
  if (response === undefined || response === null) throw failure(action, path, '响应为空')
  if (response.code !== 0) {
    throw failure(
      action,
      path,
      'code=' + String(response.code ?? '（缺）') + ' msg=' + String(response.msg ?? '（空）'),
    )
  }
  return response
}

/**
 * 建飞书卡片客户端：`sendCard` / `patchCard` 两个动作，**每次调用自带超时**。
 *
 * `Client` 第一次用到时才建（`createLazyLarkClient`）：`im.enabled=true` 但一直没发卡 / 没 patch 时，
 * SDK 连加载都不会发生；建客户端失败不缓存失败结果——下一次调用会再试。
 */
export function createFeishuMessenger(options: FeishuMessengerOptions): ImCardMessenger {
  const appId = options.appId.trim()
  const appSecret = options.appSecret.trim()
  if (appId === '') throw new FeishuClientError(TAG + ' 缺少 app_id：im.enabled=true 时必填')
  if (appSecret === '') throw new FeishuClientError(TAG + ' 缺少 app_secret：im.enabled=true 时必填')
  const timeoutMs = options.timeoutMs ?? DEFAULT_FEISHU_TIMEOUT_MS
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) {
    throw new FeishuClientError(TAG + ' timeoutMs 必须是正整数（毫秒），收到 ' + JSON.stringify(timeoutMs))
  }
  const warn = options.warn ?? ((message: string): void => console.warn(message))
  const client = createLazyLarkClient({
    appId,
    appSecret,
    timeoutMs,
    logger: createSdkLogger(warn),
    ...(options.sdk === undefined ? {} : { sdk: options.sdk }),
  })

  /** 一次 SDK 调用：懒建客户端 → 带可读超时的等待 → 把 SDK / 传输错误翻成 `FeishuClientError`。 */
  const call = async <T>(
    action: string,
    path: string,
    run: (client: LarkClientLike) => Promise<T>,
  ): Promise<T> => {
    let resolved: LarkClientLike
    try {
      resolved = await client()
    } catch (error) {
      throw failure(action, path, '客户端建不起来：' + messageOf(error))
    }
    try {
      return await withDeadline(run(resolved), timeoutMs, () =>
        failure(action, path, '超过 ' + timeoutMs + 'ms 未返回'),
      )
    } catch (error) {
      if (error instanceof FeishuClientError) throw error
      throw failure(action, path, messageOf(error))
    }
  }

  return {
    async sendCard(chatId: string, cardJson: string): Promise<string> {
      const action = '发卡'
      const path = '/open-apis/im/v1/messages?receive_id_type=chat_id'
      const response = ok(
        action,
        path,
        await call(action, path, (resolved) =>
          resolved.im.v1.message.create({
            params: { receive_id_type: 'chat_id' },
            data: { receive_id: chatId, msg_type: 'interactive', content: cardJson },
          }),
        ),
      )
      const messageId = response.data?.message_id
      if (typeof messageId !== 'string' || messageId.trim() === '') {
        throw failure(action, path, '响应里没有 data.message_id')
      }
      return messageId
    },
    async patchCard(messageId: string, cardJson: string): Promise<void> {
      const action = 'patch 卡片'
      const path = '/open-apis/im/v1/messages/' + encodeURIComponent(messageId)
      ok(
        action,
        path,
        await call(action, path, (resolved) =>
          resolved.im.v1.message.patch({ path: { message_id: messageId }, data: { content: cardJson } }),
        ),
      )
    },
  }
}
