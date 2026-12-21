/**
 * 官方飞书 SDK（`src/im/lark-sdk.ts` 的 `LarkSdkLike`）的测试替身：
 * 出站 / 文档导入用的**假 Client** + 长连接用的**假 dispatcher / WSClient**。
 * **不连真飞书、不用真实 app_secret、不访问网络**。
 */
import type {
  LarkApiResponse,
  LarkClientLike,
  LarkClientOptions,
  LarkCreateImportTaskPayload,
  LarkCreateMessagePayload,
  LarkEventDispatcherLike,
  LarkEventDispatcherOptions,
  LarkImportResult,
  LarkPatchMessagePayload,
  LarkSdkLike,
  LarkUploadAllPayload,
  LarkWsClientOptions,
} from '../src/im/lark-sdk.js'

/** 假 Client 记下的调用（断言「调了哪个 SDK 方法、带什么入参」用）。 */
export interface FakeClientCalls {
  messages: LarkCreateMessagePayload[]
  patches: LarkPatchMessagePayload[]
  uploads: LarkUploadAllPayload[]
  importTasks: LarkCreateImportTaskPayload[]
  importPolls: Array<{ path: { ticket: string } }>
}

/** 逐方法覆盖假 Client 的回应（缺省走 happy path；可以返回 Promise / 抛错来模拟慢调用与失败）。 */
export interface FakeClientHandlers {
  createMessage?(payload: LarkCreateMessagePayload): unknown
  patchMessage?(payload: LarkPatchMessagePayload): unknown
  uploadAll?(payload: LarkUploadAllPayload): unknown
  createImportTask?(payload: LarkCreateImportTaskPayload): unknown
  getImportTask?(payload: { path: { ticket: string } }): unknown
}

/** 一个假 Client（出站发卡 / patch + 文档导入三步）。 */
export interface FakeLarkClient {
  readonly client: LarkClientLike
  readonly calls: FakeClientCalls
}

/** 建假 Client：记录每次调用；缺省回应 = 发卡给递增 message_id、上传给 ft_1、建任务给 tk_1、轮询完成给固定 url。 */
export function createFakeLarkClient(handlers: FakeClientHandlers = {}): FakeLarkClient {
  const calls: FakeClientCalls = {
    messages: [],
    patches: [],
    uploads: [],
    importTasks: [],
    importPolls: [],
  }
  let messageSeq = 0
  const client: LarkClientLike = {
    im: {
      v1: {
        message: {
          async create(payload) {
            calls.messages.push(payload)
            messageSeq += 1
            if (handlers.createMessage !== undefined) {
              return (await handlers.createMessage(payload)) as LarkApiResponse<{ message_id?: string }>
            }
            return { code: 0, msg: 'ok', data: { message_id: 'om_' + messageSeq } }
          },
          async patch(payload) {
            calls.patches.push(payload)
            if (handlers.patchMessage !== undefined) {
              return (await handlers.patchMessage(payload)) as LarkApiResponse<unknown>
            }
            return { code: 0, msg: 'ok', data: {} }
          },
        },
      },
    },
    drive: {
      v1: {
        media: {
          async uploadAll(payload) {
            calls.uploads.push(payload)
            if (handlers.uploadAll !== undefined) {
              return (await handlers.uploadAll(payload)) as { file_token?: string } | null
            }
            return { file_token: 'ft_1' }
          },
        },
        importTask: {
          async create(payload) {
            calls.importTasks.push(payload)
            if (handlers.createImportTask !== undefined) {
              return (await handlers.createImportTask(payload)) as LarkApiResponse<{ ticket?: string }>
            }
            return { code: 0, msg: 'ok', data: { ticket: 'tk_1' } }
          },
          async get(payload) {
            calls.importPolls.push(payload)
            if (handlers.getImportTask !== undefined) {
              return (await handlers.getImportTask(payload)) as LarkApiResponse<{
                result?: LarkImportResult
              }>
            }
            return {
              code: 0,
              msg: 'ok',
              data: { result: { job_status: 0, url: 'https://feishu.example/docx/abc' } },
            }
          },
        },
      },
    },
  }
  return { client, calls }
}

/** 假 SDK：记录注册到 dispatcher 的 handler、建的 WSClient、start / close 次数、Client 构造参数。 */
export interface FakeLarkSdk {
  readonly sdk: LarkSdkLike
  /** 注册到 EventDispatcher 的 handler（`card.action.trigger` 那一条）。 */
  readonly handlers: Map<string, (data: unknown) => unknown>
  /** 建过的 WSClient 构造参数（一份一条长连接）。 */
  readonly clients: LarkWsClientOptions[]
  /** `WSClient.start()` 的调用记录。 */
  readonly starts: Array<{ eventDispatcher: LarkEventDispatcherLike }>
  /** `WSClient.close()` 被调了几次。 */
  closes(): number
  /** 出站 / 文档导入用的假 Client。 */
  readonly client: FakeLarkClient
  /** `createClient` 的调用参数（一次一个 SDK Client）。 */
  readonly clientOptions: LarkClientOptions[]
  /** `createEventDispatcher` 的调用参数。 */
  readonly dispatcherOptions: LarkEventDispatcherOptions[]
}

/**
 * 建假 SDK：`createClient` 回同一个假 Client（记录构造参数），`createEventDispatcher` 把 handler 记进
 * `handlers`，`createWsClient` 的 `start` 记进 `starts`（`options.start` 可让启动失败；成功后按
 * `options.ready`（默认 true）调 `onReady`，模拟首次握手成功）、`close` 计数。
 */
export function createFakeLarkSdk(
  options: {
    /** 让 `WSClient.start()` 失败（默认成功）。 */
    start?: () => Promise<void>
    /** 成功启动后是否调 `onReady`（默认调：模拟首次握手成功，「已启动」日志才会出现）。 */
    ready?: boolean
    client?: FakeLarkClient
    handlers?: FakeClientHandlers
  } = {},
): FakeLarkSdk {
  const client = options.client ?? createFakeLarkClient(options.handlers)
  const handlers = new Map<string, (data: unknown) => unknown>()
  const clients: LarkWsClientOptions[] = []
  const starts: Array<{ eventDispatcher: LarkEventDispatcherLike }> = []
  const clientOptions: LarkClientOptions[] = []
  const dispatcherOptions: LarkEventDispatcherOptions[] = []
  let closes = 0
  const sdk: LarkSdkLike = {
    createClient: (params) => {
      clientOptions.push(params)
      return client.client
    },
    createEventDispatcher: (params) => {
      dispatcherOptions.push(params)
      return {
        register: (map) => {
          for (const [key, fn] of Object.entries(map)) handlers.set(key, fn)
          return undefined
        },
      }
    },
    createWsClient: (params) => {
      clients.push(params)
      return {
        async start(started) {
          starts.push(started)
          if (options.start !== undefined) await options.start()
          // 启动成功（start 没抛）才算首次握手成功：调 onReady（「已启动并已就绪」的日志只在这里打）
          if (options.ready !== false) params.onReady?.()
        },
        close() {
          closes += 1
        },
      }
    },
  }
  return {
    sdk,
    handlers,
    clients,
    starts,
    closes: () => closes,
    client,
    clientOptions,
    dispatcherOptions,
  }
}
