/**
 * 飞书文档导入（`src/im/importer.ts`）与产物链接解析（`src/im/doc-links.ts`）：
 * 三步导入走**官方 SDK** 的 `Client`（`drive.v1.media.uploadAll` → `drive.v1.importTask.create` →
 * `drive.v1.importTask.get` 轮询），每次调用自带超时、错误可读，
 * 以及「同一材料最多 2 次（第 3 次不再请求，返回前一次 / 文件名）」与失败回退文件名。
 *
 * SDK 注入假实现（`createFakeLarkSdk` 的假 Client）：**不连真网络、不用真实 app_secret**；
 * 时钟 / 等待也注入（不真等）。
 */
import { describe, expect, it } from 'vitest'
import { DEFAULT_FEISHU_TIMEOUT_MS } from '../src/im/lark-sdk.js'
import {
  DEFAULT_DOC_IMPORT_MAX_BYTES,
  DEFAULT_IMPORT_POLL_INTERVAL_MS,
  DEFAULT_IMPORT_WAIT_TIMEOUT_MS,
  FeishuImportError,
  createDocImporter,
  type DocImporter,
} from '../src/im/importer.js'
import {
  DOC_IMPORT_MAX_ATTEMPTS,
  DOC_LINK_CACHE_MAX_ENTRIES,
  createDocLinkResolver,
  type DocLinkFilesLike,
  type DocLinkResolver,
} from '../src/im/doc-links.js'
import { WorkitemError, type WorkItem } from '../src/domain/workitem.js'
import { createFakeLarkSdk } from './im-fake-sdk.js'

describe('飞书文档导入客户端（官方 SDK Client）', () => {
  it('三步一次做完：uploadAll → importTask.create（挂 doc_folder_token）→ importTask.get 轮询 → 返回 URL', async () => {
    const lark = createFakeLarkSdk({
      handlers: {
        getImportTask: () => ({
          code: 0,
          msg: 'ok',
          data: { result: { job_status: 0, url: 'https://feishu.example/docx/abc' } },
        }),
      },
    })
    const importer = createDocImporter({
      appId: 'cli_fake',
      appSecret: 'secret_fake',
      folderToken: 'fld_fake',
      sdk: lark.sdk,
    })
    const url = await importer.importMarkdown('交付说明', '# 交付\n正文')
    expect(url).toBe('https://feishu.example/docx/abc')
    expect(lark.clientOptions).toHaveLength(1)
    expect(lark.clientOptions[0]).toMatchObject({
      appId: 'cli_fake',
      appSecret: 'secret_fake',
      timeoutMs: DEFAULT_FEISHU_TIMEOUT_MS,
    })

    // 1) 上传：markdown 文件名加 .md、按导入口径（ccm_import_open + extra）、文件正文是 UTF-8 字节
    const upload = lark.client.calls.uploads[0]!
    expect(upload.data.file_name).toBe('交付说明.md')
    expect(upload.data.parent_type).toBe('ccm_import_open')
    expect(upload.data.size).toBe(Buffer.byteLength('# 交付\n正文', 'utf8'))
    expect(upload.data.extra).toBe('{"obj_type":"docx","file_extension":"md"}')
    expect(Buffer.from(upload.data.file).toString('utf8')).toBe('# 交付\n正文')
    expect(upload.data.parent_node).toBeUndefined()

    // 2) 建导入任务：挂到 doc_folder_token 下
    expect(lark.client.calls.importTasks).toEqual([
      {
        data: {
          file_extension: 'md',
          file_token: 'ft_1',
          type: 'docx',
          file_name: '交付说明',
          point: { mount_type: 1, mount_key: 'fld_fake' },
        },
      },
    ])

    // 3) 等结果：按 ticket 查
    expect(lark.client.calls.importPolls).toEqual([{ path: { ticket: 'tk_1' } }])
  })

  it('处理中（job_status=2）会继续轮询，直到完成', async () => {
    let poll = 0
    const lark = createFakeLarkSdk({
      handlers: {
        getImportTask: () => {
          poll += 1
          if (poll < 3) return { code: 0, msg: 'ok', data: { result: { job_status: 2 } } }
          return {
            code: 0,
            msg: 'ok',
            data: { result: { job_status: 0, url: 'https://feishu.example/docx/done' } },
          }
        },
      },
    })
    const importer = createDocImporter({
      appId: 'cli_fake',
      appSecret: 'secret_fake',
      folderToken: 'fld_fake',
      sleep: async () => {},
      sdk: lark.sdk,
    })
    expect(await importer.importMarkdown('文档', '内容')).toBe('https://feishu.example/docx/done')
    expect(lark.client.calls.importPolls).toHaveLength(3)
  })

  it('SDK Client 复用：连续导入两份文档只建一个 Client（SDK 的 token 缓存挂在它身上）', async () => {
    const lark = createFakeLarkSdk()
    const importer = createDocImporter({
      appId: 'cli_fake',
      appSecret: 'secret_fake',
      folderToken: 'fld_fake',
      sleep: async () => {},
      sdk: lark.sdk,
    })
    await importer.importMarkdown('一', 'A')
    await importer.importMarkdown('二', 'B')
    expect(lark.clientOptions).toHaveLength(1)
    expect(lark.client.calls.uploads).toHaveLength(2)
    expect(lark.client.calls.importTasks).toHaveLength(2)
    expect(lark.client.calls.importPolls).toHaveLength(2)
  })

  it('导入任务失败（job_status=1）立即抛可读错（不再轮询）', async () => {
    const lark = createFakeLarkSdk({
      handlers: {
        getImportTask: () => ({
          code: 0,
          msg: 'ok',
          data: { result: { job_status: 1, job_error_msg: '转存失败' } },
        }),
      },
    })
    const importer = createDocImporter({
      appId: 'cli_fake',
      appSecret: 'secret_fake',
      folderToken: 'fld_fake',
      sleep: async () => {},
      sdk: lark.sdk,
    })
    await expect(importer.importMarkdown('文档', '内容')).rejects.toThrow(FeishuImportError)
    await expect(importer.importMarkdown('文档', '内容')).rejects.toThrow(/导入任务失败：转存失败/)
    expect(lark.client.calls.importPolls).toHaveLength(2)
  })

  it('导入完成却没有 url：抛可读错（不把空链接写进卡片）', async () => {
    const lark = createFakeLarkSdk({
      handlers: {
        getImportTask: () => ({ code: 0, msg: 'ok', data: { result: { job_status: 0 } } }),
      },
    })
    const importer = createDocImporter({
      appId: 'cli_fake',
      appSecret: 'secret_fake',
      folderToken: 'fld_fake',
      sleep: async () => {},
      sdk: lark.sdk,
    })
    await expect(importer.importMarkdown('文档', '内容')).rejects.toThrow(
      /导入任务成功但响应里没有 url/,
    )
  })

  it('等结果有上限：超时抛可读错（时钟与 sleep 注入，不真等）', async () => {
    let clock = 0
    const lark = createFakeLarkSdk({
      handlers: {
        getImportTask: () => ({ code: 0, msg: 'ok', data: { result: { job_status: 2 } } }),
      },
    })
    const importer = createDocImporter({
      appId: 'cli_fake',
      appSecret: 'secret_fake',
      folderToken: 'fld_fake',
      pollIntervalMs: 1000,
      waitTimeoutMs: 3000,
      now: () => clock,
      sleep: async (ms) => {
        clock += ms
      },
      sdk: lark.sdk,
    })
    await expect(importer.importMarkdown('文档', '内容')).rejects.toThrow(/等了 3000ms 仍未完成/)
    expect(lark.client.calls.importPolls).toHaveLength(4)
    expect(DEFAULT_IMPORT_POLL_INTERVAL_MS).toBe(1500)
    expect(DEFAULT_IMPORT_WAIT_TIMEOUT_MS).toBe(45_000)
  })

  it('业务错误（code !== 0）翻成可读错：带动作、路径、code 与 msg', async () => {
    const lark = createFakeLarkSdk({
      handlers: {
        createImportTask: () => ({ code: 1770018, msg: 'permission denied' }),
      },
    })
    const importer = createDocImporter({
      appId: 'cli_fake',
      appSecret: 'secret_fake',
      folderToken: 'fld_fake',
      sdk: lark.sdk,
    })
    await expect(importer.importMarkdown('文档', '内容')).rejects.toSatisfy((error: unknown) => {
      expect(error).toBeInstanceOf(FeishuImportError)
      const message = (error as Error).message
      expect(message).toContain('创建导入任务 失败')
      expect(message).toContain('/open-apis/drive/v1/import_tasks')
      expect(message).toContain('code=1770018')
      expect(message).toContain('permission denied')
      return true
    })
  })

  it('上传响应缺 file_token / 建任务响应缺 ticket：报可读错', async () => {
    const noToken = createDocImporter({
      appId: 'cli_fake',
      appSecret: 'secret_fake',
      folderToken: 'fld_fake',
      sdk: createFakeLarkSdk({ handlers: { uploadAll: () => ({}) } }).sdk,
    })
    await expect(noToken.importMarkdown('文档', '内容')).rejects.toThrow(/响应里没有 file_token/)

    const noTicket = createDocImporter({
      appId: 'cli_fake',
      appSecret: 'secret_fake',
      folderToken: 'fld_fake',
      sdk: createFakeLarkSdk({ handlers: { createImportTask: () => ({ code: 0, data: {} }) } }).sdk,
    })
    await expect(noTicket.importMarkdown('文档', '内容')).rejects.toThrow(/响应里没有 data\.ticket/)
  })

  it('每次调用自带超时：SDK 调用超过 timeoutMs 未返回就报可读错（不把整轮轮询挂住）', async () => {
    const lark = createFakeLarkSdk({
      handlers: { uploadAll: () => new Promise<never>(() => {}) },
    })
    const importer = createDocImporter({
      appId: 'cli_fake',
      appSecret: 'secret_fake',
      folderToken: 'fld_fake',
      timeoutMs: 20,
      sdk: lark.sdk,
    })
    const startedAt = Date.now()
    await expect(importer.importMarkdown('文档', '内容')).rejects.toThrow(/超过 20ms 未返回/)
    expect(Date.now() - startedAt).toBeLessThan(1000)
  })

  it('SDK 调用抛错（传输层失败）：都翻成可读错', async () => {
    const broken = createDocImporter({
      appId: 'cli_fake',
      appSecret: 'secret_fake',
      folderToken: 'fld_fake',
      sdk: createFakeLarkSdk({
        handlers: {
          uploadAll: () => {
            throw new Error('ECONNREFUSED')
          },
        },
      }).sdk,
    })
    await expect(broken.importMarkdown('文档', '内容')).rejects.toThrow(/ECONNREFUSED/)
  })

  it('缺 doc_folder_token：构造期抛可读错（写明卡片链接回退文件名）；缺凭据 / 非法毫秒同样构造期报', () => {
    const base = { appId: 'cli_x', appSecret: 'y', folderToken: 'fld' }
    expect(() => createDocImporter({ ...base, folderToken: ' ' })).toThrowError(FeishuImportError)
    expect(() => createDocImporter({ ...base, folderToken: ' ' })).toThrowError(/doc_folder_token/)
    expect(() => createDocImporter({ ...base, folderToken: ' ' })).toThrowError(/回退文件名/)
    expect(() => createDocImporter({ ...base, appId: '' })).toThrowError(/app_id/)
    expect(() => createDocImporter({ ...base, appSecret: ' ' })).toThrowError(/app_secret/)
    expect(() => createDocImporter({ ...base, timeoutMs: 0 })).toThrowError(/timeoutMs/)
    expect(() => createDocImporter({ ...base, pollIntervalMs: -1 })).toThrowError(/pollIntervalMs/)
    expect(() => createDocImporter({ ...base, waitTimeoutMs: 1.5 })).toThrowError(/waitTimeoutMs/)
  })

  it('文档名为空：抛可读错（不发出 ".md" 这种怪文件名）', async () => {
    const lark = createFakeLarkSdk()
    const importer = createDocImporter({
      appId: 'cli_fake',
      appSecret: 'secret_fake',
      folderToken: 'fld_fake',
      sdk: lark.sdk,
    })
    await expect(importer.importMarkdown('   ', '内容')).rejects.toThrow(/name 为空/)
    expect(lark.client.calls.uploads).toHaveLength(0)
  })
})

/** 一份带 outputs 的工单（链接解析只读 id / outputs / state / requires_review）；可覆盖字段。 */
function workitem(outputs: WorkItem['outputs'], overrides: Partial<WorkItem> = {}): WorkItem {
  return {
    id: 'wi-1',
    project_id: 'p-1',
    title: '工单',
    input_content: '做',
    inputs: [],
    from: 'human:web',
    to: 'dev',
    state: 'in_review',
    requires_review: true,
    blocked_by: [],
    lease_id: null,
    lease_until: null,
    attempt: 1,
    max_attempts: 3,
    reason: null,
    output_content: '交付',
    outputs,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    started_at: null,
    finished_at: null,
    ...overrides,
  }
}

/** 假的文件服务：读得到就给内容，读不到抛错；记录读过的 (workitem, path)。 */
function fakeFiles(options: { content?: string; fail?: boolean } = {}): DocLinkFilesLike & {
  readonly reads: Array<{ workitemId: string; path: string }>
} {
  const reads: Array<{ workitemId: string; path: string }> = []
  return {
    reads,
    async read(workitemId: string, path: string) {
      reads.push({ workitemId, path })
      if (options.fail === true) throw new Error('文件不存在（测试注入）')
      return { content: Buffer.from(options.content ?? '# 交付\n正文', 'utf8') }
    },
  }
}

/** 假导入器：记下每次 (name, content)，按序列返回结果（Error 就抛、Promise 原样交回、字符串当 url）。 */
function fakeImporter(results: Array<string | Error | Promise<string>>): DocImporter & {
  readonly calls: Array<{ name: string; content: Uint8Array | string }>
} {
  const calls: Array<{ name: string; content: Uint8Array | string }> = []
  return {
    calls,
    async importMarkdown(name: string, content: string | Uint8Array): Promise<string> {
      calls.push({ name, content })
      const next = results[Math.min(calls.length - 1, results.length - 1)]
      if (next instanceof Error) throw next
      if (next instanceof Promise) return next
      return next ?? 'https://feishu.example/docx/default'
    },
  }
}

/** 一个可由测试控制何时完成的 promise（模拟卡住的导入）。 */
function deferred<T = string>(): {
  promise: Promise<T>
  resolve(value: T): void
  reject(error: unknown): void
} {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('文档导入大小上限（maxUploadBytes）', () => {
  it('超上限：构造后导入前就抛可读错（不发上传请求）；等于上限放行；缺省 20MB；非法上限构造期报', async () => {
    const lark = createFakeLarkSdk()
    const importer = createDocImporter({
      appId: 'cli_fake',
      appSecret: 'secret_fake',
      folderToken: 'fld_fake',
      maxUploadBytes: 8,
      sdk: lark.sdk,
    })
    await expect(importer.importMarkdown('大文档', '# 超过八个字节的正文')).rejects.toThrow(
      FeishuImportError,
    )
    await expect(importer.importMarkdown('大文档', '# 超过八个字节的正文')).rejects.toThrow(
      /文档太大.*超过上传上限 8 字节/,
    )
    expect(lark.client.calls.uploads, '超上限不该发上传请求').toHaveLength(0)

    // 边界：正好等于上限放行
    expect(await importer.importMarkdown('小文档', '12345678')).toBe('https://feishu.example/docx/abc')
    expect(lark.client.calls.uploads).toHaveLength(1)
    expect(lark.client.calls.uploads[0]!.data.size).toBe(8)

    expect(DEFAULT_DOC_IMPORT_MAX_BYTES).toBe(20 * 1024 * 1024)
    expect(() =>
      createDocImporter({
        appId: 'cli_fake',
        appSecret: 'secret_fake',
        folderToken: 'fld_fake',
        maxUploadBytes: 0,
      }),
    ).toThrowError(/maxUploadBytes/)
  })
})

describe('产物链接解析（createDocLinkResolver）：导入不阻塞发卡，后台完成后下一轮补链接', () => {
  it('无缓存：同步回退文件名并触发后台导入（不 await）；完成后返回缓存链接，不再读文件 / 不再导入', async () => {
    const importer = fakeImporter(['https://feishu.example/docx/a'])
    const files = fakeFiles()
    const info: string[] = []
    const warn: string[] = []
    const resolver = createDocLinkResolver({
      importer,
      files,
      info: (message) => info.push(message),
      warn: (message) => warn.push(message),
    })
    const subject = workitem([{ id: 'out-1', title: '交付说明', kind: 'md', path: 'outputs/report.md' }])

    const first = resolver(subject)
    // 同步返回（不是 Promise）：这一轮不等导入，先回退文件名
    expect(first instanceof Promise).toBe(false)
    expect(first).toEqual([{ title: '交付说明', url: '' }])
    // 后台导入已经触发（同步挂进在飞集合；本轮回退文件名、不等它）
    expect(resolver.pendingImports()).toBe(1)
    await resolver.waitForImports()
    expect(resolver.pendingImports()).toBe(0)
    expect(importer.calls).toHaveLength(1)

    const second = resolver(subject)
    expect(second).toEqual([{ title: '交付说明', url: 'https://feishu.example/docx/a' }])
    // 缓存命中：不再读文件、不再导入
    expect(importer.calls).toHaveLength(1)
    expect(files.reads).toHaveLength(1)
    expect(info.join('\n')).toContain('文档已导入')
    expect(info.join('\n')).toContain('下一轮卡片补链接')
    expect(warn).toEqual([])
    // shape 检查：每项只有 title / url 两个键（resolveLinks 注入的形状不变）
    expect(Object.keys((second as Array<Record<string, string>>)[0]!).sort()).toEqual(['title', 'url'])
  })

  it('in-flight 去重：同一材料连调两次只导一次；完成后返回链接', async () => {
    const gate = deferred<string>()
    const importer = fakeImporter([gate.promise])
    const resolver = createDocLinkResolver({ importer, files: fakeFiles() })
    const subject = workitem([{ id: 'out-1', title: '交付说明', kind: 'md', path: 'outputs/report.md' }])

    expect(resolver(subject)).toEqual([{ title: '交付说明', url: '' }])
    expect(resolver(subject)).toEqual([{ title: '交付说明', url: '' }])
    // 在飞期间重复调用不重复起导入（在飞集合只挂了一个）
    expect(resolver.pendingImports()).toBe(1)

    gate.resolve('https://feishu.example/docx/late')
    await resolver.waitForImports()
    expect(resolver.pendingImports()).toBe(0)
    expect(resolver(subject)).toEqual([{ title: '交付说明', url: 'https://feishu.example/docx/late' }])
    // 只导过一次（去重）
    expect(importer.calls).toHaveLength(1)
  })

  it('同一材料最多 2 次：失败计次、下一轮再试一次；2 次后不再请求（第 3 轮起仍回退文件名）', async () => {
    const importer = fakeImporter([new Error('导入失败（测试注入）')])
    const warn: string[] = []
    const resolver = createDocLinkResolver({
      importer,
      files: fakeFiles(),
      warn: (message) => warn.push(message),
    })
    const subject = workitem([{ id: 'out-1', title: '交付说明', kind: 'md', path: 'outputs/report.md' }])

    // 第 1 轮：触发第 1 次导入（后台），本轮回退文件名
    expect(resolver(subject)).toEqual([{ title: '交付说明', url: '' }])
    expect(resolver.pendingImports()).toBe(1)
    await resolver.waitForImports()
    expect(importer.calls).toHaveLength(1)
    expect(warn.join('\n')).toContain('第 1/2 次')
    expect(warn.join('\n')).toContain('下一轮重试')

    // 第 2 轮：触发第 2 次导入（最后一次机会）
    expect(resolver(subject)).toEqual([{ title: '交付说明', url: '' }])
    expect(resolver.pendingImports()).toBe(1)
    await resolver.waitForImports()
    expect(importer.calls).toHaveLength(2)
    expect(warn.join('\n')).toContain('第 2/2 次')
    expect(warn.join('\n')).toContain('不再重试')
    const warnsAfterTwo = warn.length

    // 第 3 轮起：不再请求（导入器 / 文件服务都不被再调），仍回退文件名、也不再 warn
    for (let round = 0; round < 3; round += 1) {
      expect(resolver(subject)).toEqual([{ title: '交付说明', url: '' }])
    }
    await resolver.waitForImports()
    expect(importer.calls).toHaveLength(DOC_IMPORT_MAX_ATTEMPTS)
    expect(warn).toHaveLength(warnsAfterTwo)
    expect(DOC_IMPORT_MAX_ATTEMPTS).toBe(2)
  })

  it('读文件失败也算一次尝试（不无限重试）：回退文件名并 warn 原因', async () => {
    const importer = fakeImporter(['https://feishu.example/docx/a'])
    const files = fakeFiles({ fail: true })
    const warn: string[] = []
    const resolver = createDocLinkResolver({
      importer,
      files,
      warn: (message) => warn.push(message),
    })
    const subject = workitem([{ id: 'out-1', title: '交付说明', kind: 'md', path: 'outputs/report.md' }])
    for (let round = 0; round < 4; round += 1) {
      expect(resolver(subject)).toEqual([{ title: '交付说明', url: '' }])
      await resolver.waitForImports()
    }
    expect(importer.calls).toHaveLength(0)
    expect(files.reads).toHaveLength(2)
    expect(warn.join('\n')).toContain('文件不存在（测试注入）')
    expect(warn.join('\n')).toContain('不再重试')
  })

  it('第一次失败、第二次成功：两次后返回链接（用满 2 次里的一次重试）', async () => {
    const importer = fakeImporter([
      new Error('第一次失败（测试注入）'),
      'https://feishu.example/docx/retry',
    ])
    const warn: string[] = []
    const resolver = createDocLinkResolver({
      importer,
      files: fakeFiles(),
      warn: (message) => warn.push(message),
    })
    const subject = workitem([{ id: 'out-1', title: '交付说明', kind: 'md', path: 'outputs/report.md' }])
    expect(resolver(subject)).toEqual([{ title: '交付说明', url: '' }])
    await resolver.waitForImports()
    expect(warn.join('\n')).toContain('第 1/2 次')
    expect(resolver(subject)).toEqual([{ title: '交付说明', url: '' }])
    await resolver.waitForImports()
    expect(resolver(subject)).toEqual([
      { title: '交付说明', url: 'https://feishu.example/docx/retry' },
    ])
    // 成功后再解析：复用缓存 url，不再请求
    expect(resolver(subject)).toEqual([
      { title: '交付说明', url: 'https://feishu.example/docx/retry' },
    ])
    expect(importer.calls).toHaveLength(2)
    expect(warn).toHaveLength(1)
  })

  it('工单离开 in_review / 关单后不再触发新导入（成功缓存仍给链接，供终态卡带上）；空 outputs 给空数组；空标题退回文件名', async () => {
    const importer = fakeImporter(['https://feishu.example/docx/a'])
    const files = fakeFiles()
    const resolver = createDocLinkResolver({ importer, files })

    // 已离审（关单循环里的调用）：没有缓存 → 回退文件名，且不触发导入
    const closed = workitem([{ id: 'out-1', title: '交付说明', kind: 'md', path: 'outputs/report.md' }], {
      state: 'done',
    })
    expect(resolver(closed)).toEqual([{ title: '交付说明', url: '' }])
    expect(importer.calls).toHaveLength(0)
    expect(files.reads).toHaveLength(0)
    await resolver.waitForImports()

    expect(resolver(workitem([]))).toEqual([])

    // 在审 + 空标题：导入用 path 的文件名；成功后再离审仍给缓存链接
    const emptyTitle = workitem([{ id: 'out-1', title: '  ', kind: 'md', path: 'outputs/report.md' }])
    expect(resolver(emptyTitle)).toEqual([{ title: '  ', url: '' }])
    await resolver.waitForImports()
    expect(importer.calls[0]!.name).toBe('report.md')
    expect(resolver(emptyTitle)).toEqual([{ title: '  ', url: 'https://feishu.example/docx/a' }])
    expect(resolver({ ...emptyTitle, state: 'done' })).toEqual([
      { title: '  ', url: 'https://feishu.example/docx/a' },
    ])
  })

  it('LRU 容量：超过上限淘汰最久未用（被淘汰的材料重新计次）；非法 maxEntries 构造期报 invalid_argument', async () => {
    const importer = fakeImporter(['https://feishu.example/docx/x'])
    const resolver = createDocLinkResolver({ importer, files: fakeFiles(), maxEntries: 2 })
    const subjectOf = (id: string): WorkItem =>
      workitem([{ id: 'out-1', title: '交付说明', kind: 'md', path: 'outputs/report.md' }], { id })
    const url = 'https://feishu.example/docx/x'

    // wi-1 / wi-2 依次导入成功；wi-3 入表时淘汰最久未用的 wi-1
    for (const id of ['wi-1', 'wi-2', 'wi-3']) {
      resolver(subjectOf(id))
      await resolver.waitForImports()
    }
    expect(importer.calls).toHaveLength(3)
    // wi-2 仍命中（成功缓存直接给链接，不触发导入）
    expect(resolver(subjectOf('wi-2'))).toEqual([{ title: '交付说明', url }])
    expect(importer.calls).toHaveLength(3)
    // wi-1 已被淘汰：重新触发一次导入（后台）
    expect(resolver(subjectOf('wi-1'))).toEqual([{ title: '交付说明', url: '' }])
    expect(resolver.pendingImports()).toBe(1)
    await resolver.waitForImports()
    expect(importer.calls).toHaveLength(4)
    expect(resolver(subjectOf('wi-1'))).toEqual([{ title: '交付说明', url }])

    expect(DOC_LINK_CACHE_MAX_ENTRIES).toBe(500)
    expect(() =>
      createDocLinkResolver({ importer, files: fakeFiles(), maxEntries: 0 }),
    ).toThrowError(WorkitemError)
  })
})
