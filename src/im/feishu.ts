/**
 * 飞书审核卡片的出站客户端（方案 §5.1 / §5.2 的 `im` 配置）：**发卡**与 **patch 原卡** 两个动作。
 *
 * 接线层（`src/wiring.ts`）在 `im.enabled=true` 时用它建 `createReviewCardPoller` 的 messenger；
 * 回调（`src/im/callback.ts` 的 `createCardActionHandler`）不经过这里，由宿主 / 网关把事件翻成
 * `ImCardAction` 之后直接调它。
 *
 * **Webhook 路由本卡没接**（登记为遗留，见方案 §5.2）：宿主对插件**公开**了
 * `ctx.webServer.register({ kind: 'exact' | 'prefix', path, handler | resource })`（`@deepseek-ai/dsh-host-webserver`，
 * 官方 web 组合里已挂 `dsh-host-webserver`），所以「没有路由 seam」不是理由——只是路由与飞书事件解析
 * 归下一张卡，本卡只把出站客户端与回调处理器（`ctx.devCompany.cardActionHandler`）交出来。
 *
 * **自带超时**（卡片约束）：每次 HTTP 调用都带自己的 `AbortController` + 定时器（`timeoutMs` 缺省 10s），
 * 超时与网络失败都翻成可读的中文错误——poller 把单张失败记进 `skipped`、下一轮重试；
 * 接口上就靠这条保证「单飞的一轮不会被一个慢请求顶住整条链」。
 *
 * 传输出口可注入（`fetchImpl`）：单测注入假 `fetch`，**不连真网络、不使用真实 app_secret**。
 * 不读环境变量、不写磁盘、不打印凭据（`app_secret` 只进 token 请求体）。
 */
import type { ImCardMessenger } from './types.js'

/** 日志前缀。 */
const TAG = '[dsh-dev-company/im]'

/** 飞书开放平台的默认基址。 */
export const FEISHU_BASE_URL = 'https://open.feishu.cn'

/** 单次 HTTP 调用默认超时（毫秒）：卡片约束要求「客户端调用自带超时」，方案没写死数值，本卡定 10s。 */
export const DEFAULT_FEISHU_TIMEOUT_MS = 10_000

/** `fetch` 的最小签名（注入假实现时不需要 DOM 类型）。 */
export type FeishuFetchLike = (input: string, init?: RequestInit) => Promise<Response>

/** 构造飞书客户端的选项（`appId` / `appSecret` 来自 patch 的 `im` 段）。 */
export interface FeishuMessengerOptions {
  appId: string
  appSecret: string
  /** 单次调用超时（毫秒）；缺省 {@link DEFAULT_FEISHU_TIMEOUT_MS}。 */
  timeoutMs?: number
  /** 传输实现；缺省 `globalThis.fetch`（单测注入假实现）。 */
  fetchImpl?: FeishuFetchLike
  /** 开放平台基址；缺省 {@link FEISHU_BASE_URL}。 */
  baseUrl?: string
  /** 时钟（毫秒）；缺省 `Date.now`（token 过期判断用，测试可钉死）。 */
  now?: () => number
  /** warn 日志（token 刷新等降级路径）。 */
  warn?: (message: string) => void
}

/** 飞书接口的业务错误（`code !== 0`）或传输层错误，都带可读中文与动作名。 */
export class FeishuClientError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'FeishuClientError'
  }
}

interface FeishuEnvelope {
  code?: unknown
  msg?: unknown
  tenant_access_token?: unknown
  expire?: unknown
  data?: { message_id?: unknown }
}

/** 把一次调用的失败原因说清楚（动作 + 路径 + 原因）。 */
function failure(action: string, path: string, detail: string): FeishuClientError {
  return new FeishuClientError(TAG + ' ' + action + ' 失败（' + path + '）：' + detail)
}

/**
 * 建飞书卡片客户端：`sendCard` / `patchCard` 两个动作，**每次调用自带超时**。
 *
 * token（`tenant_access_token`）按 `expire` 提前 60s 过期缓存，首次用到时取；
 * 取 token 失败不缓存失败结果——下一次调用会再试。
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
  const fetchImpl: FeishuFetchLike =
    options.fetchImpl ?? ((input, init) => (globalThis.fetch as FeishuFetchLike)(input, init))
  const baseUrl = (options.baseUrl ?? FEISHU_BASE_URL).replace(/\/+$/, '')
  const now = options.now ?? Date.now
  const warn = options.warn ?? ((message: string): void => console.warn(message))

  /** 带超时的一次 JSON 调用：返回解析后的响应体；超时 / 网络 / 非法 JSON 都抛可读错误。 */
  const call = async (
    action: string,
    path: string,
    init: { method: string; headers?: Record<string, string>; body?: unknown },
  ): Promise<FeishuEnvelope> => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    let response: Response
    try {
      response = await fetchImpl(baseUrl + path, {
        method: init.method,
        signal: controller.signal,
        ...(init.headers === undefined ? {} : { headers: init.headers }),
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      })
    } catch (error) {
      if (controller.signal.aborted) {
        throw failure(action, path, '超过 ' + timeoutMs + 'ms 未返回（已中止）')
      }
      throw failure(action, path, error instanceof Error ? error.message : String(error))
    } finally {
      clearTimeout(timer)
    }
    const text = await response.text()
    let parsed: FeishuEnvelope
    try {
      parsed = JSON.parse(text === '' ? '{}' : text) as FeishuEnvelope
    } catch {
      throw failure(action, path, '响应不是 JSON（HTTP ' + response.status + '）')
    }
    if (parsed.code !== 0) {
      throw failure(
        action,
        path,
        'code=' + String(parsed.code ?? '（缺）') + ' msg=' + String(parsed.msg ?? '（空）'),
      )
    }
    return parsed
  }

  let cachedToken: { value: string; expiresAt: number } | undefined
  const token = async (): Promise<string> => {
    if (cachedToken !== undefined && now() < cachedToken.expiresAt) return cachedToken.value
    const body = await call('取 tenant_access_token', '/open-apis/auth/v3/tenant_access_token/internal', {
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: { app_id: appId, app_secret: appSecret },
    })
    const value = typeof body.tenant_access_token === 'string' ? body.tenant_access_token.trim() : ''
    if (value === '') throw failure('取 tenant_access_token', '/open-apis/auth/v3/tenant_access_token/internal', '响应里没有 tenant_access_token')
    const expireSeconds = typeof body.expire === 'number' && body.expire > 0 ? body.expire : 0
    // 提前 60s 过期（剩余不足 60s 时按剩余一半算，避免每次调用都重取）
    const ttlMs = Math.max(0, expireSeconds * 1000 - 60_000)
    cachedToken = { value, expiresAt: now() + (ttlMs > 0 ? ttlMs : Math.max(0, expireSeconds * 500)) }
    if (expireSeconds === 0) {
      warn(TAG + ' tenant_access_token 响应没带 expire，按立即过期处理（每次调用重取）')
    }
    return value
  }

  const authHeaders = async (): Promise<Record<string, string>> => ({
    'content-type': 'application/json; charset=utf-8',
    authorization: 'Bearer ' + (await token()),
  })

  return {
    async sendCard(chatId: string, cardJson: string): Promise<string> {
      const path = '/open-apis/im/v1/messages?receive_id_type=chat_id'
      const action = '发卡'
      const body = await call(action, path, {
        method: 'POST',
        headers: await authHeaders(),
        body: { receive_id: chatId, msg_type: 'interactive', content: cardJson },
      })
      const messageId = body.data?.message_id
      if (typeof messageId !== 'string' || messageId.trim() === '') {
        throw failure(action, path, '响应里没有 data.message_id')
      }
      return messageId
    },
    async patchCard(messageId: string, cardJson: string): Promise<void> {
      const path = '/open-apis/im/v1/messages/' + encodeURIComponent(messageId)
      await call('patch 卡片', path, {
        method: 'PATCH',
        headers: await authHeaders(),
        body: { content: cardJson },
      })
    },
  }
}
