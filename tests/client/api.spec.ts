/**
 * 客户端数据层（`src/client/api.ts`）：走官方 **Typert Remote**——`ctx.remote.devCompany.<method>()` 的
 * 结构子集，返回 `{ ok: true, value } | { ok: false, error }`（不是抛错）；`createRemoteApi` 把它包成
 * 「成功给值、失败抛 `DevCompanyError`」的 `DevCompanyApi`。
 *
 * 重点断言：
 * - 十六个方法逐一委到命名空间方法（参数形状对：`listProjects` / `listWorkitems` 的筛选缺省补 `{}`、
 *   `cancelWorkitem` 收成入参对象），`AbortSignal` 原样透传；
 * - 失败映射：`dev-company/<code>` 去前缀还原领域码 + `details.field`；`gateway/cancelled` → `aborted`；
 *   `gateway/internal` 保留；Remote 方法抛错 → `network`；结果形状不对 → `bad_result`；
 * - 写操作的 payload 里没有 `from` / `decided_by`（actor 由宿主写死 `human:web`）；
 * - 生成产物在 `lib/` 且 `package.json` 的 `./typert` / `./remote` 指向它们；客户端自己不碰私有 channel
 *   （源码里没有 `rpc.call` / `/dev-company`，也不 import `../web/`）。
 */
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  DevCompanyError,
  WEB_ACTOR,
  createRemoteApi,
  devCompanyErrorOf,
  errorMessage,
  type DevCompanyRemoteLike,
  type RemoteFailureLike,
  type RemoteResultLike,
} from '../../src/client/api.js'

interface RemoteCall {
  method: string
  args: unknown[]
}

function okRemote(value: unknown = {}): {
  remote: DevCompanyRemoteLike
  calls: RemoteCall[]
} {
  const calls: RemoteCall[] = []
  const mk = (method: string) => {
    return (...args: unknown[]): Promise<RemoteResultLike<unknown>> => {
      calls.push({ method, args })
      return Promise.resolve({ ok: true, value })
    }
  }
  const remote = {
    listProducts: mk('listProducts'),
    createProduct: mk('createProduct'),
    listProjects: mk('listProjects'),
    createProject: mk('createProject'),
    closeProject: mk('closeProject'),
    listWorkitems: mk('listWorkitems'),
    getWorkitem: mk('getWorkitem'),
    createWorkitem: mk('createWorkitem'),
    updateWorkitem: mk('updateWorkitem'),
    submitWorkitem: mk('submitWorkitem'),
    cancelWorkitem: mk('cancelWorkitem'),
    listInbox: mk('listInbox'),
    decideReview: mk('decideReview'),
    listFiles: mk('listFiles'),
    uploadFile: mk('uploadFile'),
    readFile: mk('readFile'),
  } as unknown as DevCompanyRemoteLike
  return { remote, calls }
}

describe('失败映射（devCompanyErrorOf）', () => {
  it('dev-company/<code> 去前缀还原领域码，details.field 还原成 field，message 原样', () => {
    const error = devCompanyErrorOf({
      code: 'dev-company/not_found',
      message: '工单 w1 不存在',
      details: { field: 'id' },
    })
    expect(error).toBeInstanceOf(DevCompanyError)
    expect(error.code).toBe('not_found')
    expect(error.message).toBe('工单 w1 不存在')
    expect(error.field).toBe('id')
  })

  it('gateway/cancelled → aborted；gateway/internal 保留原码；缺省有兜底文案', () => {
    expect(devCompanyErrorOf({ code: 'gateway/cancelled', message: '已取消', details: {} })).toMatchObject({
      code: 'aborted',
      message: '已取消',
    })
    expect(
      devCompanyErrorOf({ code: 'gateway/internal', message: '内部错误：请求未完成', details: {} }),
    ).toMatchObject({ code: 'gateway/internal', message: '内部错误：请求未完成' })
    const bare = devCompanyErrorOf({ code: '', message: '', details: undefined })
    expect(bare.code).toBe('unknown')
    expect(bare.message).toBe('请求失败（unknown）')
    expect(bare.field).toBeUndefined()
    expect(bare).toBeInstanceOf(DevCompanyError)
  })

  it('errorMessage 给出可显示的一行', () => {
    expect(errorMessage(new Error('炸了'))).toBe('炸了')
    expect(errorMessage('不是 Error')).toBe('不是 Error')
  })
})

describe('createRemoteApi：方法映射与参数形状', () => {
  it('读方法：委到命名空间同名方法，参数形状对、signal 透传', async () => {
    const { remote, calls } = okRemote([])
    const api = createRemoteApi(remote)
    const signal = new AbortController().signal
    await api.listProducts(signal)
    await api.listProjects()
    await api.listProjects({ product_id: 'prod-1', status: 'open' }, signal)
    await api.listWorkitems()
    await api.listWorkitems({ project_id: 'prod-1-1', state: 'queued', to: 'dev', limit: 10 })
    await api.getWorkitem('w1')
    await api.listInbox()
    await api.listFiles({ workitem_id: 'w1' })
    await api.readFile({ workitem_id: 'w1', id: 'f1' })
    expect(calls.map((call) => call.method)).toEqual([
      'listProducts',
      'listProjects',
      'listProjects',
      'listWorkitems',
      'listWorkitems',
      'getWorkitem',
      'listInbox',
      'listFiles',
      'readFile',
    ])
    expect(calls[0]).toEqual({ method: 'listProducts', args: [signal] })
    // 筛选缺省补成 {}（wire 字段必填），给了就原样传
    expect(calls[1]).toEqual({ method: 'listProjects', args: [{}, undefined] })
    expect(calls[2]).toEqual({ method: 'listProjects', args: [{ product_id: 'prod-1', status: 'open' }, signal] })
    expect(calls[3]).toEqual({ method: 'listWorkitems', args: [{}, undefined] })
    expect(calls[4]).toEqual({
      method: 'listWorkitems',
      args: [{ project_id: 'prod-1-1', state: 'queued', to: 'dev', limit: 10 }, undefined],
    })
    expect(calls[5]).toEqual({ method: 'getWorkitem', args: ['w1', undefined] })
    expect(calls[6]).toEqual({ method: 'listInbox', args: [undefined] })
    expect(calls[7]).toEqual({ method: 'listFiles', args: [{ workitem_id: 'w1' }, undefined] })
    expect(calls[8]).toEqual({ method: 'readFile', args: [{ workitem_id: 'w1', id: 'f1' }, undefined] })
  })

  it('写方法：委到命名空间同名方法，payload 里没有 from / decided_by', async () => {
    const { remote, calls } = okRemote({})
    const api = createRemoteApi(remote)
    const productInput = { product_id: 'prod-1', name: '研发公司', git_url: 'https://example.com/x.git' }
    await api.createProduct(productInput)
    await api.createProject({ product_id: 'prod-1', name: '首个项目', context_md: 'ctx' })
    await api.closeProject('prod-1-1')
    const workitemInput = {
      project_id: 'prod-1-1',
      title: '写文档',
      input_content: '做完就行',
      to: 'dev',
      requires_review: true,
      blocked_by: ['w0'],
    }
    await api.createWorkitem(workitemInput)
    await api.updateWorkitem({ id: 'w1', blocked_by: ['w2'] })
    await api.submitWorkitem({ id: 'w1', output_content: '已交付' })
    await api.cancelWorkitem('w1')
    const signal = new AbortController().signal
    await api.cancelWorkitem('w2', '不做了', signal)
    await api.decideReview({ workitem_id: 'w1', decision: 'reject', reason: '再改改' })
    await api.uploadFile({ workitem_id: 'w1', path: 'a.md', content_base64: 'YQ==' })
    expect(calls.map((call) => call.method)).toEqual([
      'createProduct',
      'createProject',
      'closeProject',
      'createWorkitem',
      'updateWorkitem',
      'submitWorkitem',
      'cancelWorkitem',
      'cancelWorkitem',
      'decideReview',
      'uploadFile',
    ])
    expect(calls[0]?.args[0]).toEqual(productInput)
    expect(calls[2]?.args[0]).toBe('prod-1-1')
    expect(calls[3]?.args[0]).toEqual(workitemInput)
    expect(calls[6]?.args[0]).toEqual({ id: 'w1' })
    expect(calls[7]?.args).toEqual([{ id: 'w2', reason: '不做了' }, signal])
    expect(calls[8]?.args[0]).toEqual({ workitem_id: 'w1', decision: 'reject', reason: '再改改' })
    expect(calls[9]?.args[0]).toEqual({ workitem_id: 'w1', path: 'a.md', content_base64: 'YQ==' })
    for (const call of calls) {
      const payload = call.args[0] as Record<string, unknown>
      expect(payload).not.toHaveProperty('from')
      expect(payload).not.toHaveProperty('decided_by')
    }
    expect(WEB_ACTOR).toBe('human:web')
  })

  it('成功回包取 value；失败回包抛 DevCompanyError（code / message / field）', async () => {
    const ok = createRemoteApi(
      {
        listProducts: async () => ({ ok: true, value: [{ product_id: 'p1' }] }),
      } as unknown as DevCompanyRemoteLike,
    )
    await expect(ok.listProducts()).resolves.toEqual([{ product_id: 'p1' }])

    const failure: RemoteFailureLike = {
      code: 'dev-company/invalid_argument',
      message: 'title 必填',
      details: { field: 'title' },
    }
    const failing = createRemoteApi(
      {
        createWorkitem: async () => ({ ok: false, error: failure }),
      } as unknown as DevCompanyRemoteLike,
    )
    await expect(
      failing.createWorkitem({ project_id: 'p', title: '', input_content: 'c', to: 'dev' }),
    ).rejects.toMatchObject({ code: 'invalid_argument', message: 'title 必填', field: 'title' })
  })

  it('Remote 方法抛错（装配错）→ network；signal 已中止 → aborted；结果形状不对 → bad_result', async () => {
    const network = createRemoteApi(
      {
        listProducts: async () => {
          throw new Error('method handle revoked')
        },
      } as unknown as DevCompanyRemoteLike,
    )
    try {
      await network.listProducts()
      expect.unreachable('应该抛错')
    } catch (error) {
      expect(error).toBeInstanceOf(DevCompanyError)
      expect((error as DevCompanyError).code).toBe('network')
      expect((error as DevCompanyError).message).toContain('数据通道不可达')
      expect((error as DevCompanyError).message).toContain('method handle revoked')
    }

    const controller = new AbortController()
    controller.abort()
    const aborted = createRemoteApi(
      {
        listProducts: async () => {
          const error = new Error('The operation was aborted')
          error.name = 'AbortError'
          throw error
        },
        listInbox: async () => ({ ok: false, error: { code: 'gateway/cancelled', message: '已取消', details: {} } }),
      } as unknown as DevCompanyRemoteLike,
    )
    await expect(aborted.listProducts(controller.signal)).rejects.toMatchObject({ code: 'aborted' })
    await expect(aborted.listInbox(controller.signal)).rejects.toMatchObject({ code: 'aborted' })

    const bad = createRemoteApi(
      {
        listProducts: async () => ({ value: [] }) as unknown as RemoteResultLike<unknown>,
      } as unknown as DevCompanyRemoteLike,
    )
    await expect(bad.listProducts()).rejects.toMatchObject({ code: 'bad_result' })
  })
})

describe('官方 Typert 产物与导出', () => {
  const root = fileURLToPath(new URL('../..', import.meta.url))

  it('./typert 与 ./remote 导出指向真实存在的官方生成产物（lib/typert.host.* / lib/typert.remote-client.*）', () => {
    const manifest = JSON.parse(readFileSync(root + 'package.json', 'utf8')) as {
      exports: Record<string, { types?: string; default?: string }>
      files: string[]
      peerDependencies: Record<string, string>
      dependencies: Record<string, string>
      devDependencies: Record<string, string>
    }
    expect(manifest.exports['./typert']).toEqual({
      types: './lib/typert.host.d.ts',
      default: './lib/typert.host.js',
    })
    expect(manifest.exports['./remote']).toEqual({
      types: './lib/typert.remote-client.d.ts',
      default: './lib/typert.remote-client.js',
    })
    expect(manifest.exports['./types']?.types).toBe('./dist-server/types/shared/web-types.d.ts')
    for (const file of [
      'lib/typert.host.js',
      'lib/typert.host.d.ts',
      'lib/typert.remote-client.js',
      'lib/typert.remote-client.d.ts',
    ]) {
      expect(existsSync(root + file)).toBe(true)
      expect(manifest.files).toContain(file)
    }
    expect(manifest.dependencies.zod).toBe('4.6.6')
    expect(manifest.peerDependencies['@deepseek-ai/dsh-typert-protocol']).toBeDefined()
    expect(manifest.devDependencies['@deepseek-ai/dsh-typert-generator']).toBeDefined()
    // 生成物带官方生成器抬头（不是手写 / 伪造）
    const generated = readFileSync(root + 'lib/typert.remote-client.js', 'utf8')
    expect(generated).toContain('Generated by @deepseek-ai/dsh-typert-generator')
    expect(generated).toContain('TYPERT_REMOTE')
  })

  it('生成的 remote-client 声明合并了 devCompany 命名空间的十六个方法', () => {
    const dts = readFileSync(root + 'lib/typert.remote-client.d.ts', 'utf8')
    expect(dts).toContain("interface TypertRemoteNamespaceMap")
    expect(dts).toContain("'devCompany': TypertRemoteNamespace")
    for (const method of [
      'cancelWorkitem',
      'closeProject',
      'createProduct',
      'createProject',
      'createWorkitem',
      'decideReview',
      'getWorkitem',
      'listFiles',
      'listInbox',
      'listProducts',
      'listProjects',
      'listWorkitems',
      'readFile',
      'submitWorkitem',
      'updateWorkitem',
      'uploadFile',
    ]) {
      expect(dts).toContain(method + ':')
    }
    for (const key of ['export declare const TYPERT_REMOTE', 'export default TYPERT_REMOTE']) {
      expect(dts).toContain(key)
    }
  })

  it('客户端不碰私有 channel / 手写信封：源码里没有 rpc.call / /dev-company，也不 import 宿主目录', () => {
    const source = readFileSync(root + 'src/client/api.ts', 'utf8')
    expect(source).not.toContain('rpc.call')
    expect(source).not.toContain('/dev-company')
    expect(source).not.toContain("from '../web/")
    expect(source).toContain("from '../shared/web-types.js'")
    const entry = readFileSync(root + 'src/client/index.tsx', 'utf8')
    expect(entry).toContain("from '../../lib/typert.remote-client.js'")
    expect(entry).toContain('$mount')
    expect(entry).toContain('remote.devCompany')
    expect(entry).not.toContain('/dev-company')
  })
})
