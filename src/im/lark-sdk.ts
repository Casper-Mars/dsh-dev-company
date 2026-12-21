/**
 * 飞书**官方 SDK**（`@larksuiteoapi/node-sdk`）的唯一适配层：三处 SDK 用法都在这里懒加载 + 注入，
 * 不一半 SDK 一半手写 HTTP。
 *
 * | 用途 | SDK 面 |
 * |------|--------|
 * | 出站发卡 / patch 原卡 | `Client` 的 `im.v1.message.create` / `im.v1.message.patch` |
 * | 文档导入 | `Client` 的 `drive.v1.media.uploadAll` / `drive.v1.importTask.create` / `drive.v1.importTask.get` |
 * | 卡片回调入站（长连接） | `WSClient` + `EventDispatcher`（只订阅 `card.action.trigger`） |
 *
 * 三条口径：
 * - **懒加载**：本文件只在 `loadLarkSdk()` 里 `await import('@larksuiteoapi/node-sdk')`，其余地方只
 *   `import type`——`im.enabled=false` 的宿主根本不加载这个 SDK（体积不小，没必要为关着的配置付启动成本）；
 * - **注入**：接口形状（`LarkSdkLike`）就是单测替身要实现的全部——单测注入假 SDK（或只替换 `httpInstance`
 *   这一层传输），**不连真飞书、不用真实 app_secret**；
 * - **超时**：SDK 的 axios 实例没有默认超时。默认适配器按 `timeoutMs` 给每次 HTTP 请求带上 axios 的
 *   `timeout`（真中止），调用侧再用 `withDeadline` 兜一层可读超时（防止 SDK 卡住把轮询挂住）。
 */
import type { HttpInstance } from '@larksuiteoapi/node-sdk'

/** 日志前缀。 */
const TAG = '[dsh-dev-company/im]'

/** 单次调用默认超时（毫秒）：卡片约束要求「客户端调用自带超时」，方案没写死数值，本卡定 10s。 */
export const DEFAULT_FEISHU_TIMEOUT_MS = 10_000

/** 飞书 SDK 的日志口（结构同 SDK 的 `Logger`；`info` / `debug` / `trace` 走 no-op，不刷屏）。 */
export interface LarkLoggerLike {
  error(...args: unknown[]): void
  warn(...args: unknown[]): void
  info(...args: unknown[]): void
  debug(...args: unknown[]): void
  trace(...args: unknown[]): void
}

/** SDK 传输层的一次请求（axios 形状的最小子集）。 */
export interface LarkHttpRequestOptions {
  url?: string
  method?: string
  headers?: Record<string, string>
  params?: Record<string, unknown>
  data?: unknown
  timeout?: number
  [key: string]: unknown
}

/**
 * SDK 传输层的注入面（`Client` 的生成方法只走 `request`；取 tenant token / app ticket 走 `post`）。
 * 单测注入假传输 = **只换 HTTP，SDK 本身照跑**（适配层测试用）；也可整份 `LarkSdkLike` 注入。
 */
export interface LarkHttpInstanceLike {
  request<T = unknown>(options: LarkHttpRequestOptions): Promise<T>
  post<T = unknown>(url: string, data?: unknown, options?: LarkHttpRequestOptions): Promise<T>
}

/** SDK 的接口响应信封（SDK 已把响应体解开；业务错误 `code !== 0` 不抛，由调用方判）。 */
export interface LarkApiResponse<T = unknown> {
  code?: number
  msg?: string
  data?: T
}

/** 发消息的入参（SDK `im.v1.message.create`；`receive_id_type=chat_id`）。 */
export interface LarkCreateMessagePayload {
  params: { receive_id_type: 'chat_id' }
  data: { receive_id: string; msg_type: string; content: string }
}

/** 更新卡片消息的入参（SDK `im.v1.message.patch`）。 */
export interface LarkPatchMessagePayload {
  path: { message_id: string }
  data: { content: string }
}

/**
 * 上传素材的入参（SDK `drive.v1.media.uploadAll`）。
 *
 * `parent_node` 在 SDK 的类型里是必填，但 `parent_type=ccm_import_open`（导入场景）不需要它——
 * 平台原实现上传时也不带；这里声明成可选、构造 payload 时不填（适配层做类型收敛）。
 */
export interface LarkUploadAllPayload {
  data: {
    file_name: string
    parent_type: 'ccm_import_open'
    size: number
    extra?: string
    file: Buffer
    parent_node?: string
  }
}

/** 建导入任务的入参（SDK `drive.v1.importTask.create`）。 */
export interface LarkCreateImportTaskPayload {
  data: {
    file_extension: string
    file_token: string
    type: string
    file_name?: string
    point: { mount_type: number; mount_key: string }
  }
}

/** 导入任务结果（SDK `drive.v1.importTask.get` 的 `data.result`）。 */
export interface LarkImportResult {
  job_status?: number
  job_error_msg?: string
  url?: string
}

/** 出站 + 文档导入用到的 SDK `Client` 子集（结构形状，单测 fake 只要实现这些）。 */
export interface LarkClientLike {
  im: {
    v1: {
      message: {
        create(payload: LarkCreateMessagePayload): Promise<LarkApiResponse<{ message_id?: string }>>
        patch(payload: LarkPatchMessagePayload): Promise<LarkApiResponse<unknown>>
      }
    }
  }
  drive: {
    v1: {
      media: {
        uploadAll(payload: LarkUploadAllPayload): Promise<{ file_token?: string } | null>
      }
      importTask: {
        create(payload: LarkCreateImportTaskPayload): Promise<LarkApiResponse<{ ticket?: string }>>
        get(payload: { path: { ticket: string } }): Promise<LarkApiResponse<{ result?: LarkImportResult }>>
      }
    }
  }
}

/** 建 SDK `Client` 的选项。 */
export interface LarkClientOptions {
  appId: string
  appSecret: string
  /** 每次 HTTP 请求的 axios 超时（毫秒）；缺省不设（调用侧仍有 `withDeadline`）。 */
  timeoutMs?: number
  logger?: LarkLoggerLike
  /** 传输层替换（只换 HTTP；适配层测试用）。 */
  httpInstance?: LarkHttpInstanceLike
}

/** SDK 的 `EventDispatcher` 最小形状（只用到 `register`）。 */
export interface LarkEventDispatcherLike {
  register(handles: Record<string, (data: unknown) => unknown>): unknown
}

/** SDK 的 `WSClient` 最小形状（只用到 `start` / `close`）。 */
export interface LarkWsClientLike {
  start(params: { eventDispatcher: LarkEventDispatcherLike }): Promise<void> | void
  close(params?: { force?: boolean }): void
}

/** 建 `EventDispatcher` 的选项（长连接不需要 verification token / encrypt key，传空串）。 */
export interface LarkEventDispatcherOptions {
  verificationToken: string
  encryptKey: string
  logger: LarkLoggerLike
}

/** 建 `WSClient` 的选项。 */
export interface LarkWsClientOptions {
  appId: string
  appSecret: string
  autoReconnect: boolean
  logger: LarkLoggerLike
  /** 首连握手与 HTTP 端点发现（pullConnectConfig）的单次超时（毫秒）；缺省无超时。 */
  timeoutMs?: number
  onReady?: () => void
  onError?: (error: Error) => void
  onReconnecting?: () => void
  onReconnected?: () => void
}

/** 官方 SDK 的注入面（三处用法一份形状；缺省由 {@link loadLarkSdk} 懒加载真实 SDK）。 */
export interface LarkSdkLike {
  createClient(options: LarkClientOptions): LarkClientLike
  createEventDispatcher(options: LarkEventDispatcherOptions): LarkEventDispatcherLike
  createWsClient(options: LarkWsClientOptions): LarkWsClientLike
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export { messageOf }

/**
 * 判 SDK 的响应信封：`code === 0` 才算成功，否则把 code / msg 交给调用方的错误工厂翻成可读错。
 * 两个调用方（出站 / 文档导入）共用这一份判定，错误类由调用方注入（`failure(detail)` 决定文案与类型）。
 */
export function expectLarkOk<T extends LarkApiResponse>(
  response: T | null | undefined,
  failure: (detail: string) => Error,
): T {
  if (response === undefined || response === null) throw failure('响应为空')
  if (response.code !== 0) {
    throw failure(
      'code=' + String(response.code ?? '（缺）') + ' msg=' + String(response.msg ?? '（空）'),
    )
  }
  return response
}

/** 把 SDK 日志转进接线层 warn 的日志口（error / warn → warn，其余静默）。 */
export function createSdkLogger(warn: (message: string) => void): LarkLoggerLike {
  const forward = (...args: unknown[]): void => {
    warn(TAG + ' 飞书 SDK：' + args.map((arg) => String(arg)).join(' '))
  }
  return { error: forward, warn: forward, info: () => {}, debug: () => {}, trace: () => {} }
}

/** 给传输层每一次请求带上 axios `timeout`（缺省值，调用方显式给了就不覆盖）。 */
function withRequestTimeout(base: LarkHttpInstanceLike, timeoutMs: number): LarkHttpInstanceLike {
  return {
    request: (options) =>
      base.request({ ...options, ...(options.timeout === undefined ? { timeout: timeoutMs } : {}) }),
    post: (url, data, options) =>
      base.post(url, data, {
        ...options,
        ...(options?.timeout === undefined ? { timeout: timeoutMs } : {}),
      }),
  }
}

/**
 * 懒加载真实 SDK，并包成 {@link LarkSdkLike}：`im.enabled=false` 的宿主不会走到这里（调用方按需才 `await`）。
 *
 * `createClient` 建的 `Client` 由 SDK 自管 tenant_access_token（按 appId 缓存，出站与导入共用一份）；
 * 建 `Client` 时把我们的日志口与超时包进它的 `httpInstance`。
 */
export async function loadLarkSdk(): Promise<LarkSdkLike> {
  const sdk = await import('@larksuiteoapi/node-sdk')
  const { Client, EventDispatcher, WSClient } = sdk
  const defaultHttp = sdk.defaultHttpInstance as unknown as LarkHttpInstanceLike
  return {
    createClient: (options) => {
      const base = options.httpInstance ?? defaultHttp
      const httpInstance = options.timeoutMs === undefined ? base : withRequestTimeout(base, options.timeoutMs)
      const client = new Client({
        appId: options.appId,
        appSecret: options.appSecret,
        ...(options.logger === undefined ? {} : { logger: options.logger }),
        httpInstance: httpInstance as unknown as HttpInstance,
      })
      return client as unknown as LarkClientLike
    },
    createEventDispatcher: (options) =>
      new EventDispatcher(options) as unknown as LarkEventDispatcherLike,
    createWsClient: (options) => {
      // 长连接的首连（pullConnectConfig 的 HTTP 端点发现 + WebSocket 握手）也要有超时：
      // 同一份 httpInstance 包装（axios timeout）与 handshakeTimeoutMs 一起传进去
      const httpInstance =
        options.timeoutMs === undefined
          ? (defaultHttp as unknown as HttpInstance)
          : (withRequestTimeout(defaultHttp, options.timeoutMs) as unknown as HttpInstance)
      const ws = new WSClient({
        appId: options.appId,
        appSecret: options.appSecret,
        autoReconnect: options.autoReconnect,
        logger: options.logger,
        httpInstance,
        ...(options.timeoutMs === undefined ? {} : { handshakeTimeoutMs: options.timeoutMs }),
        ...(options.onReady === undefined ? {} : { onReady: options.onReady }),
        ...(options.onError === undefined ? {} : { onError: options.onError }),
        ...(options.onReconnecting === undefined ? {} : { onReconnecting: options.onReconnecting }),
        ...(options.onReconnected === undefined ? {} : { onReconnected: options.onReconnected }),
      })
      return ws as unknown as LarkWsClientLike
    },
  }
}

/** 惰性建 SDK `Client`：第一次调用才加载 SDK / 建客户端，建不起来不缓存失败（下一次调用再试）。 */
export interface LazyLarkClientOptions {
  appId: string
  appSecret: string
  timeoutMs: number
  logger: LarkLoggerLike
  sdk?: LarkSdkLike
}

/** 返回一个「取 Client」的函数：同一实例只建一个 `Client`（SDK 的 token 缓存在它身上）。 */
export function createLazyLarkClient(options: LazyLarkClientOptions): () => Promise<LarkClientLike> {
  let pending: Promise<LarkClientLike> | undefined
  return () => {
    if (pending === undefined) {
      pending = (async () => {
        const sdk = options.sdk ?? (await loadLarkSdk())
        return sdk.createClient({
          appId: options.appId,
          appSecret: options.appSecret,
          timeoutMs: options.timeoutMs,
          logger: options.logger,
        })
      })().catch((error: unknown) => {
        // 建不起来（SDK 加载失败 / 构造抛错）不缓存失败结果：下一次调用再试
        pending = undefined
        throw error
      })
    }
    return pending
  }
}

/**
 * 等一次异步调用最多 `timeoutMs` 毫秒；超时抛 `onTimeout()` 给的错误（调用方翻成自己的可读错）。
 *
 * 这是「每次调用自带超时」的调用侧兜底：真实适配器另外给 axios 配了 `timeout`（真中止），
 * 这里保证不论 SDK / 假 SDK 卡在哪，调用方（轮询的一轮、回调）都不会被一个慢请求挂住。
 */
export function withDeadline<T>(
  pending: Promise<T>,
  timeoutMs: number,
  onTimeout: () => Error,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(onTimeout()), timeoutMs)
  })
  return Promise.race([pending, timeout]).finally(() => {
    if (timer !== undefined) clearTimeout(timer)
  })
}

/** 一次带超时的 SDK 调用的依赖（出站 / 文档导入共用；错误类由 `failure` 注入）。 */
export interface LarkCallDeps {
  /** 取 SDK Client（惰性建；建不起来抛出的原始错会被翻成「客户端建不起来」）。 */
  client: () => Promise<LarkClientLike>
  timeoutMs: number
  /** 调用方的错误工厂：`(动作, 路径, 细节) => 可读 Error`。 */
  failure: (action: string, path: string, detail: string) => Error
}

/**
 * 建一个「带超时的 SDK 调用」函数：懒建客户端 → 等调用最多 `timeoutMs` 毫秒 → 超时 / 传输 / 客户端错误
 * 都由注入的 `failure` 翻成调用方可读错（错误类型统一由调用方决定）。
 *
 * 出站（`feishu.ts`）与文档导入（`importer.ts`）共用这一份，不再各写一遍 `call`。
 */
export function createLarkCall(deps: LarkCallDeps): <T>(
  action: string,
  path: string,
  run: (client: LarkClientLike) => Promise<T>,
) => Promise<T> {
  return async <T>(action: string, path: string, run: (client: LarkClientLike) => Promise<T>): Promise<T> => {
    let resolved: LarkClientLike
    try {
      resolved = await deps.client()
    } catch (error) {
      throw deps.failure(action, path, '客户端建不起来：' + messageOf(error))
    }
    let timedOut = false
    try {
      return await withDeadline(run(resolved), deps.timeoutMs, () => {
        timedOut = true
        return new Error('lark call timed out')
      })
    } catch (error) {
      if (timedOut) throw deps.failure(action, path, '超过 ' + deps.timeoutMs + 'ms 未返回')
      throw deps.failure(action, path, messageOf(error))
    }
  }
}
