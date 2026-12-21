/**
 * 官方 SDK 适配层（`src/im/lark-sdk.ts`）的对照用例：**真 SDK + 假传输层**——
 * 用 `loadLarkSdk()` 建真实 `@larksuiteoapi/node-sdk` 的 `Client`，只把 `httpInstance` 换成假的
 * （记下每次请求、按 URL 回放响应）。**不连真网络、不用真实 app_secret**。
 *
 * 证明两件事：我们调的 SDK 方法与入参真的是平台要的形状（发消息 / patch / 上传素材 / 建导入任务 / 查导入任务），
 * 以及 `timeoutMs` 确实作为 axios 的 `timeout` 传到了每一次 HTTP 请求上。
 */
import { describe, expect, it } from 'vitest'
import { createFeishuMessenger } from '../src/im/feishu.js'
import { createDocImporter } from '../src/im/importer.js'
import {
  createSdkLogger,
  loadLarkSdk,
  withDeadline,
  type LarkHttpInstanceLike,
  type LarkHttpRequestOptions,
} from '../src/im/lark-sdk.js'

interface RecordedHttp {
  kind: 'request' | 'post'
  url: string
  method?: string
  headers?: Record<string, string>
  params?: Record<string, unknown>
  data?: unknown
  timeout?: number
}

/** 假传输层：记录每次请求（`request(options)` 与 `post(url, data)` 两种形状），按 handler 回放响应体。 */
function fakeHttp(
  handler: (record: RecordedHttp) => unknown,
  records: RecordedHttp[],
): LarkHttpInstanceLike {
  const record = (
    kind: 'request' | 'post',
    url: string,
    extra: { method?: string; headers?: Record<string, string>; params?: Record<string, unknown>; data?: unknown; timeout?: number },
  ): RecordedHttp => {
    const entry: RecordedHttp = { kind, url, ...extra }
    records.push(entry)
    return entry
  }
  return {
    async request<T = unknown>(options: LarkHttpRequestOptions): Promise<T> {
      const entry = record('request', String(options.url ?? ''), {
        method: options.method,
        headers: options.headers,
        params: options.params,
        data: options.data,
        timeout: options.timeout,
      })
      return handler(entry) as T
    },
    async post<T = unknown>(
      url: string,
      data?: unknown,
      options?: LarkHttpRequestOptions,
    ): Promise<T> {
      const entry = record('post', url, {
        method: 'POST',
        data,
        headers: options?.headers,
        timeout: options?.timeout,
      })
      return handler(entry) as T
    },
  }
}

describe('官方 SDK 适配层（真 Client + 假传输层）', () => {
  it('出站：sendCard / patchCard 经真 Client 打到 im/v1/messages（POST / PATCH），带 receive_id_type=chat_id 与 axios timeout', async () => {
    const real = await loadLarkSdk()
    const records: RecordedHttp[] = []
    const handler = (request: RecordedHttp): unknown => {
      if (request.url.includes('tenant_access_token')) {
        return { code: 0, msg: 'ok', tenant_access_token: 't-fake', expire: 7200 }
      }
      if (request.url.endsWith('/open-apis/im/v1/messages') && request.method === 'POST') {
        return { code: 0, msg: 'ok', data: { message_id: 'om_real' } }
      }
      return { code: 0, msg: 'ok', data: {} }
    }
    const sdk = {
      ...real,
      createClient: (options: Parameters<typeof real.createClient>[0]) =>
        real.createClient({ ...options, httpInstance: fakeHttp(handler, records) }),
    }
    const messenger = createFeishuMessenger({
      appId: 'cli_test_outbound',
      appSecret: 'secret_fake',
      timeoutMs: 15000,
      sdk,
    })
    expect(await messenger.sendCard('oc_chat', '{"header":{}}')).toBe('om_real')

    const token = records.find((request) => request.url.includes('tenant_access_token'))
    expect(token).toBeDefined()
    expect(token!.kind).toBe('post')
    expect(token!.url).toBe('https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal')
    expect(token!.data).toEqual({ app_id: 'cli_test_outbound', app_secret: 'secret_fake' })
    expect(token!.timeout).toBe(15000)

    const send = records.find((request) => request.url.endsWith('/open-apis/im/v1/messages'))
    expect(send).toBeDefined()
    expect(send!.kind).toBe('request')
    expect(send!.method).toBe('POST')
    expect(send!.params).toEqual({ receive_id_type: 'chat_id' })
    expect(send!.data).toEqual({
      receive_id: 'oc_chat',
      msg_type: 'interactive',
      content: '{"header":{}}',
    })
    expect(send!.headers?.Authorization).toBe('Bearer t-fake')
    expect(send!.timeout).toBe(15000)

    await messenger.patchCard('om_real', '{"header":{"template":"grey"}}')
    const patch = records.find((request) => request.method === 'PATCH')
    expect(patch).toBeDefined()
    expect(patch!.url).toBe('https://open.feishu.cn/open-apis/im/v1/messages/om_real')
    expect(patch!.data).toEqual({ content: '{"header":{"template":"grey"}}' })
    expect(patch!.timeout).toBe(15000)
    // SDK 的 token 缓存：两个动作只取了一次 tenant_access_token
    expect(records.filter((request) => request.url.includes('tenant_access_token'))).toHaveLength(1)
  })

  it('文档导入：上传素材（multipart + ccm_import_open）→ 建导入任务（mount_key=doc_folder_token）→ 查结果，返回 URL', async () => {
    const real = await loadLarkSdk()
    const records: RecordedHttp[] = []
    const handler = (request: RecordedHttp): unknown => {
      if (request.url.includes('tenant_access_token')) {
        return { code: 0, msg: 'ok', tenant_access_token: 't-fake', expire: 7200 }
      }
      if (request.url.endsWith('/open-apis/drive/v1/medias/upload_all')) {
        return { code: 0, msg: 'ok', data: { file_token: 'ft_http' } }
      }
      if (request.url.endsWith('/open-apis/drive/v1/import_tasks') && request.method === 'POST') {
        return { code: 0, msg: 'ok', data: { ticket: 'tk_http' } }
      }
      if (request.url.endsWith('/open-apis/drive/v1/import_tasks/tk_http')) {
        return {
          code: 0,
          msg: 'ok',
          data: { result: { job_status: 0, url: 'https://feishu.example/docx/real' } },
        }
      }
      return { code: 0, msg: 'ok', data: {} }
    }
    const sdk = {
      ...real,
      createClient: (options: Parameters<typeof real.createClient>[0]) =>
        real.createClient({ ...options, httpInstance: fakeHttp(handler, records) }),
    }
    const importer = createDocImporter({
      appId: 'cli_test_import',
      appSecret: 'secret_fake',
      folderToken: 'fld_real',
      timeoutMs: 12000,
      sdk,
    })
    expect(await importer.importMarkdown('文档', '# 正文')).toBe('https://feishu.example/docx/real')

    const upload = records.find((request) =>
      request.url.endsWith('/open-apis/drive/v1/medias/upload_all'),
    )
    expect(upload).toBeDefined()
    expect(upload!.method).toBe('POST')
    expect(upload!.headers?.['Content-Type']).toBe('multipart/form-data')
    const uploadData = upload!.data as Record<string, unknown>
    expect(uploadData.file_name).toBe('文档.md')
    expect(uploadData.parent_type).toBe('ccm_import_open')
    expect(uploadData.size).toBe(Buffer.byteLength('# 正文', 'utf8'))
    expect(uploadData.extra).toBe('{"obj_type":"docx","file_extension":"md"}')
    expect(Buffer.from(uploadData.file as Buffer).toString('utf8')).toBe('# 正文')
    // parent_type=ccm_import_open 不需要 parent_node（平台原实现同样不带）
    expect(uploadData.parent_node).toBeUndefined()
    expect(upload!.timeout).toBe(12000)

    const create = records.find(
      (request) =>
        request.url.endsWith('/open-apis/drive/v1/import_tasks') && request.method === 'POST',
    )
    expect(create).toBeDefined()
    expect(create!.data).toEqual({
      file_extension: 'md',
      file_token: 'ft_http',
      type: 'docx',
      file_name: '文档',
      point: { mount_type: 1, mount_key: 'fld_real' },
    })

    const poll = records.find((request) =>
      request.url.endsWith('/open-apis/drive/v1/import_tasks/tk_http'),
    )
    expect(poll).toBeDefined()
    expect(poll!.method).toBe('GET')
    expect(poll!.timeout).toBe(12000)
  })

  it('适配层的 EventDispatcher / WSClient 能构造（长连接构造不碰网络）', async () => {
    const real = await loadLarkSdk()
    const logger = createSdkLogger(() => {})
    const dispatcher = real.createEventDispatcher({
      verificationToken: '',
      encryptKey: '',
      logger,
    })
    expect(typeof dispatcher.register).toBe('function')
    // 带 timeoutMs：适配层把 httpInstance（axios timeout）与 handshakeTimeoutMs 一起塞给 WSClient
    const ws = real.createWsClient({
      appId: 'cli_0123456789abcdef',
      appSecret: 'fake_secret_not_real',
      autoReconnect: true,
      timeoutMs: 5000,
      logger,
    })
    expect(typeof ws.start).toBe('function')
    expect(typeof ws.close).toBe('function')
  })

  it('withDeadline：按时完成原样返回；超时翻可读错（不把调用方挂住）', async () => {
    expect(await withDeadline(Promise.resolve('ok'), 50, () => new Error('不该超时'))).toBe('ok')
    const startedAt = Date.now()
    await expect(
      withDeadline(new Promise<string>(() => {}), 10, () => new Error('超过 10ms 未返回')),
    ).rejects.toThrow(/超过 10ms 未返回/)
    expect(Date.now() - startedAt).toBeLessThan(1000)
  })
})
