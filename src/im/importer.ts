/**
 * 飞书**文档导入**客户端（方案 §5.2「每材料最多 2 次文档导入」，与平台原实现同口径）：
 * 一份 markdown 变飞书 docx，三步在同一个方法里做完——
 *
 *   1. 上传：SDK `drive.v1.media.uploadAll`（`file_name=<name>.md`、`parent_type=ccm_import_open`、`size`、
 *      `extra={"obj_type":"docx","file_extension":"md"}` + `file`）→ `file_token`；
 *   2. 建导入任务：SDK `drive.v1.importTask.create`（`file_extension=md` / `file_token` / `type=docx` /
 *      `file_name` / `point={mount_type:1, mount_key:<doc_folder_token>}`）→ `ticket`；
 *   3. 等结果：SDK `drive.v1.importTask.get` 轮询 `result.job_status`（`0` 完成 / `1` 失败 / 其余按处理中继续等），
 *      完成给 `url`，失败 / 超时抛可读错。
 *
 * 三步必须在一起：上传的 file_token 5 分钟就过期（平台原实现的注释），拆开调没有意义。
 *
 * 走**官方 SDK**（`@larksuiteoapi/node-sdk` 的 `Client`）：SDK 的适配层、懒加载与 `tenant_access_token`
 * 缓存都在 `src/im/lark-sdk.ts`；本文件不 import SDK、不自己拼 HTTP。每次调用自带超时（`timeoutMs` 缺省 10s：
 * 适配层给 axios 配 timeout，调用侧再 `withDeadline` 兜一层可读超时）。
 *
 * 失败口径：缺 `app_id` / `app_secret` / `doc_folder_token` 在**构造期**抛 `FeishuImportError`（可读中文）；
 * 缺 `doc_folder_token` 的错误文案直接写着「卡片产物链接回退文件名」——接线层接住后只 warn，
 * poller 用缺省的产物链接（文件名），发卡照常。SDK 从外面注入（`sdk`），单测用假 SDK，**不连真网络**。
 */
import { Buffer } from 'node:buffer'
import { DEFAULT_FEISHU_TIMEOUT_MS } from './feishu.js'
import {
  createLazyLarkClient,
  createSdkLogger,
  withDeadline,
  type LarkApiResponse,
  type LarkClientLike,
  type LarkSdkLike,
} from './lark-sdk.js'

/** 日志前缀。 */
const TAG = '[dsh-dev-company/im]'

/** 轮询导入任务的缺省间隔（毫秒；与平台原实现同值 1.5s）。 */
export const DEFAULT_IMPORT_POLL_INTERVAL_MS = 1500

/** 等导入结果的缺省上限（毫秒；与平台原实现同值 45s）。 */
export const DEFAULT_IMPORT_WAIT_TIMEOUT_MS = 45_000

/** 文档导入的错误（构造期缺配置 / 三步里任一步的业务或传输失败），都带可读中文与动作名。 */
export class FeishuImportError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'FeishuImportError'
  }
}

/** 文档导入器：把一份 markdown 导入成飞书 docx，返回文档 URL。 */
export interface DocImporter {
  /** `name` 是文档标题（上传文件名加 `.md`）；`content` 是 markdown 正文。失败抛 `FeishuImportError`。 */
  importMarkdown(name: string, content: string | Uint8Array): Promise<string>
}

/** 构造文档导入器的选项（`appId` / `appSecret` / `folderToken` 来自 patch 的 `im` 段）。 */
export interface DocImporterOptions {
  appId: string
  appSecret: string
  /** `im.doc_folder_token`：导入落盘的云文档目录 token。 */
  folderToken: string
  /** 单次调用超时（毫秒）；缺省 {@link DEFAULT_FEISHU_TIMEOUT_MS}。 */
  timeoutMs?: number
  /** 轮询间隔（毫秒）；缺省 {@link DEFAULT_IMPORT_POLL_INTERVAL_MS}。 */
  pollIntervalMs?: number
  /** 等导入结果的上限（毫秒）；缺省 {@link DEFAULT_IMPORT_WAIT_TIMEOUT_MS}。 */
  waitTimeoutMs?: number
  /** 官方 SDK 注入（单测用假 SDK，不连真网络）；缺省懒加载 `@larksuiteoapi/node-sdk`。 */
  sdk?: LarkSdkLike
  /** 时钟（毫秒）；缺省 `Date.now`（等待上限用，测试可钉死）。 */
  now?: () => number
  /** 等下一次轮询（毫秒）；缺省 `setTimeout`（单测可注入不真等的实现）。 */
  sleep?: (ms: number) => Promise<void>
  /** warn 日志（SDK 的 error / warn 转进来）。 */
  warn?: (message: string) => void
}

/** 把一次调用的失败原因说清楚（动作 + 路径 + 原因）。 */
function failure(action: string, path: string, detail: string): FeishuImportError {
  return new FeishuImportError(TAG + ' ' + action + ' 失败（' + path + '）：' + detail)
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 正整数（毫秒）选项的校验：缺省取默认值，非法就抛可读错。 */
function positiveMs(value: number | undefined, fallback: number, name: string): number {
  const resolved = value ?? fallback
  if (!Number.isSafeInteger(resolved) || resolved <= 0) {
    throw new FeishuImportError(
      TAG + ' ' + name + ' 必须是正整数（毫秒），收到 ' + JSON.stringify(resolved),
    )
  }
  return resolved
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
 * 建文档导入器。
 *
 * 缺凭据 / 缺 `doc_folder_token` 在构造期抛 `FeishuImportError`（可读中文，不等到第一次导入）。
 * 导入一个文档 = 三次 SDK 调用（uploadAll → importTask.create → importTask.get 轮询），每次调用自带超时。
 */
export function createDocImporter(options: DocImporterOptions): DocImporter {
  const appId = options.appId.trim()
  const appSecret = options.appSecret.trim()
  const folderToken = options.folderToken.trim()
  if (appId === '') {
    throw new FeishuImportError(TAG + ' 缺少 app_id：文档导入需要飞书应用凭据（im.app_id）')
  }
  if (appSecret === '') {
    throw new FeishuImportError(TAG + ' 缺少 app_secret：文档导入需要飞书应用凭据（im.app_secret）')
  }
  if (folderToken === '') {
    throw new FeishuImportError(
      TAG +
        ' 缺少 doc_folder_token：文档导入不可用，卡片产物链接回退文件名（要链接请配 im.doc_folder_token）',
    )
  }
  const timeoutMs = positiveMs(options.timeoutMs, DEFAULT_FEISHU_TIMEOUT_MS, 'timeoutMs')
  const pollIntervalMs = positiveMs(
    options.pollIntervalMs,
    DEFAULT_IMPORT_POLL_INTERVAL_MS,
    'pollIntervalMs',
  )
  const waitTimeoutMs = positiveMs(options.waitTimeoutMs, DEFAULT_IMPORT_WAIT_TIMEOUT_MS, 'waitTimeoutMs')
  const now = options.now ?? Date.now
  const sleep =
    options.sleep ??
    ((ms: number): Promise<void> =>
      new Promise((resolve) => {
        setTimeout(resolve, ms)
      }))
  const warn = options.warn ?? ((message: string): void => console.warn(message))
  const client = createLazyLarkClient({
    appId,
    appSecret,
    timeoutMs,
    logger: createSdkLogger(warn),
    ...(options.sdk === undefined ? {} : { sdk: options.sdk }),
  })

  /** 一次 SDK 调用：懒建客户端 → 带可读超时的等待 → 把 SDK / 传输错误翻成 `FeishuImportError`。 */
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
      if (error instanceof FeishuImportError) throw error
      throw failure(action, path, messageOf(error))
    }
  }

  const upload = async (docName: string, bytes: Uint8Array): Promise<string> => {
    const action = '上传文档'
    const path = '/open-apis/drive/v1/medias/upload_all'
    const response = await call(action, path, (resolved) =>
      resolved.drive.v1.media.uploadAll({
        data: {
          file_name: docName + '.md',
          parent_type: 'ccm_import_open',
          size: bytes.byteLength,
          extra: '{"obj_type":"docx","file_extension":"md"}',
          file: Buffer.from(bytes),
        },
      }),
    )
    const fileToken = typeof response?.file_token === 'string' ? response.file_token.trim() : ''
    if (fileToken === '') throw failure(action, path, '响应里没有 file_token')
    return fileToken
  }

  const createTask = async (docName: string, fileToken: string): Promise<string> => {
    const action = '创建导入任务'
    const path = '/open-apis/drive/v1/import_tasks'
    const response = ok(
      action,
      path,
      await call(action, path, (resolved) =>
        resolved.drive.v1.importTask.create({
          data: {
            file_extension: 'md',
            file_token: fileToken,
            type: 'docx',
            file_name: docName,
            point: { mount_type: 1, mount_key: folderToken },
          },
        }),
      ),
    )
    const ticket = typeof response.data?.ticket === 'string' ? response.data.ticket.trim() : ''
    if (ticket === '') throw failure(action, path, '响应里没有 data.ticket')
    return ticket
  }

  const wait = async (ticket: string): Promise<string> => {
    const action = '等导入结果'
    const path = '/open-apis/drive/v1/import_tasks/' + encodeURIComponent(ticket)
    const deadline = now() + waitTimeoutMs
    for (;;) {
      if (now() > deadline) {
        throw failure(action, path, '等了 ' + waitTimeoutMs + 'ms 仍未完成（ticket=' + ticket + '）')
      }
      const response = ok(
        action,
        path,
        await call(action, path, (resolved) =>
          resolved.drive.v1.importTask.get({ path: { ticket } }),
        ),
      )
      const result = response.data?.result
      const status = result?.job_status
      if (status === 0) {
        const url = typeof result?.url === 'string' ? result.url.trim() : ''
        if (url === '') throw failure(action, path, '导入任务成功但响应里没有 url')
        return url
      }
      if (status === 1) {
        throw failure(action, path, '导入任务失败：' + String(result?.job_error_msg ?? '（空）'))
      }
      await sleep(pollIntervalMs)
    }
  }

  const importMarkdown = async (name: string, content: string | Uint8Array): Promise<string> => {
    const docName = name.trim()
    if (docName === '') throw new FeishuImportError(TAG + ' 导入文档缺少文件名（name 为空）')
    const bytes = typeof content === 'string' ? Buffer.from(content, 'utf8') : content
    const fileToken = await upload(docName, bytes)
    const ticket = await createTask(docName, fileToken)
    return wait(ticket)
  }

  return { importMarkdown }
}
