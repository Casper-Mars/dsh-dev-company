/**
 * 客户端数据层（`src/client/api.ts`）：走官方 **Typert Remote**——`ctx.remote.devCompany.<method>()` 的
 * **生成类型**（`TypertRemoteNamespaceMap['devCompany']`）；`createRemoteApi` 把它包成「成功给值、失败抛
 * `DevCompanyError`」的 `DevCompanyApi`。
 *
 * 重点断言：
 * - **参数契约（上一轮 blocker）**：十六个方法**只传业务参数**——不传 `AbortSignal`，也不传 `undefined` 占位。
 *   Gateway 的 client 端按实参个数校验（`values.length === descriptor.parameters.length`，只有 Host 方法声明了
 *   末位 `signal: AbortSignal` 才允许 N+1），本包十六个 `@Remote` 都没有 `signal`。本测试的 fake remote 照
 *   Gateway 一样拒多传（按生成的 `descriptors[i].parameters.length` 对账），把「多传一个就红」钉死；
 * - 取消只做**本地丢弃**：调用前 signal 已 abort 就不发请求；结果回来时已 abort 就丢（折 `aborted`），不把结果
 *   交给页面——signal 永不出现在 remote 的实参里；
 * - 失败映射：`dev-company/<code>` 去前缀还原领域码 + `details.field`；`gateway/cancelled` → `aborted`；
 *   `gateway/internal` 保留；Remote 方法抛错 → `network`；结果形状不对 → `bad_result`；
 * - 写操作的 payload 里没有 `from` / `decided_by`（actor 由宿主写死 `human:web`）；
 * - 生成产物在 `lib/` 且 `package.json` 的 `./typert` / `./remote` 指向它们；客户端不碰私有 channel。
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
  type DevCompanyRemoteNamespace,
  type RemoteFailureLike,
  type RemoteResultLike,
} from '../../src/client/api.js'
import remoteInfo from '../../lib/typert.remote-client.js'

interface RemoteCall {
  method: string
  args: unknown[]
}

interface DescriptorLike {
  namespace: string
  method: string
  parameters: readonly unknown[]
}

const DESCRIPTORS = remoteInfo.descriptors as unknown as readonly DescriptorLike[]

/**
 * 与 Gateway 同口径的 fake remote：按生成 descriptors 的 `parameters.length` 对账实参个数，多传 / 少传都
 * 以 `client api: <ns>/<method> expected N argument(s), got M` 拒绝（Gateway 的 `prepareInvocation` 就是这个行为）。
 */
function gatewayGuardedRemote(value: unknown = {}): {
  remote: DevCompanyRemoteNamespace
  calls: RemoteCall[]
} {
  const calls: RemoteCall[] = []
  const methods: Record<string, unknown> = {}
  for (const descriptor of DESCRIPTORS) {
    methods[descriptor.method] = (...args: unknown[]): Promise<RemoteResultLike<unknown>> => {
      const expected = descriptor.parameters.length
      if (args.length !== expected) {
        return Promise.reject(
          new Error(
            'client api: ' +
              descriptor.namespace +
              '/' +
              descriptor.method +
              ' expected ' +
              String(expected) +
              ' argument(s), got ' +
              String(args.length),
          ),
        )
      }
      calls.push({ method: descriptor.method, args })
      return Promise.resolve({ ok: true, value })
    }
  }
  return { remote: methods as unknown as DevCompanyRemoteNamespace, calls }
}

function castRemote(methods: Record<string, unknown>): DevCompanyRemoteNamespace {
  return methods as unknown as DevCompanyRemoteNamespace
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

describe('createRemoteApi：只传业务参数（参数契约）', () => {
  it('读方法：只传业务参数，AbortSignal 不进 remote 实参（个数 = descriptor.parameters.length）', async () => {
    const { remote, calls } = gatewayGuardedRemote([])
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
    // 只传业务参数：listProducts 0 个、listInbox 0 个、listProjects 缺省补 {}、带筛选就原样传
    expect(calls[0]).toEqual({ method: 'listProducts', args: [] })
    expect(calls[1]).toEqual({ method: 'listProjects', args: [{}] })
    expect(calls[2]).toEqual({ method: 'listProjects', args: [{ product_id: 'prod-1', status: 'open' }] })
    expect(calls[3]).toEqual({ method: 'listWorkitems', args: [{}] })
    expect(calls[4]).toEqual({
      method: 'listWorkitems',
      args: [{ project_id: 'prod-1-1', state: 'queued', to: 'dev', limit: 10 }],
    })
    expect(calls[5]).toEqual({ method: 'getWorkitem', args: ['w1'] })
    expect(calls[6]).toEqual({ method: 'listInbox', args: [] })
    expect(calls[7]).toEqual({ method: 'listFiles', args: [{ workitem_id: 'w1' }] })
    expect(calls[8]).toEqual({ method: 'readFile', args: [{ workitem_id: 'w1', id: 'f1' }] })
    for (const call of calls) {
      expect(call.args.some((arg) => arg instanceof AbortSignal)).toBe(false)
      const descriptor = DESCRIPTORS.find((item) => item.method === call.method)
      expect(call.args.length).toBe(descriptor?.parameters.length)
    }
  })

  it('写方法：只传业务参数，payload 里没有 from / decided_by，也没有 signal 占位', async () => {
    const { remote, calls } = gatewayGuardedRemote({})
    const api = createRemoteApi(remote)
    const signal = new AbortController().signal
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
    expect(calls[0]?.args).toEqual([productInput])
    expect(calls[2]?.args).toEqual(['prod-1-1'])
    expect(calls[3]?.args).toEqual([workitemInput])
    expect(calls[6]?.args).toEqual([{ id: 'w1' }])
    expect(calls[7]?.args).toEqual([{ id: 'w2', reason: '不做了' }])
    expect(calls[8]?.args).toEqual([{ workitem_id: 'w1', decision: 'reject', reason: '再改改' }])
    expect(calls[9]?.args).toEqual([{ workitem_id: 'w1', path: 'a.md', content_base64: 'YQ==' }])
    for (const call of calls) {
      expect(call.args.some((arg) => arg instanceof AbortSignal)).toBe(false)
      const payload = call.args[0] as Record<string, unknown>
      expect(payload).not.toHaveProperty('from')
      expect(payload).not.toHaveProperty('decided_by')
    }
    expect(WEB_ACTOR).toBe('human:web')
  })

  it('十六个方法逐一对账：实参个数都等于生成的 descriptor 参数个数（多传一个就被 fake 拒）', async () => {
    const { remote, calls } = gatewayGuardedRemote([])
    const api = createRemoteApi(remote)
    const signal = new AbortController().signal
    await api.listProducts(signal)
    await api.createProduct({ product_id: 'p', name: 'n', git_url: 'u' })
    await api.listProjects(undefined, signal)
    await api.createProject({ product_id: 'p', name: 'n' })
    await api.closeProject('p-1')
    await api.listWorkitems(undefined, signal)
    await api.getWorkitem('w1', signal)
    await api.createWorkitem({ project_id: 'p-1', title: 't', input_content: 'c', to: 'dev' })
    await api.updateWorkitem({ id: 'w1', title: 't2' })
    await api.submitWorkitem({ id: 'w1', output_content: 'o' })
    await api.cancelWorkitem('w1', undefined, signal)
    await api.listInbox(signal)
    await api.decideReview({ workitem_id: 'w1', decision: 'approve' })
    await api.listFiles({ workitem_id: 'w1' })
    await api.uploadFile({ workitem_id: 'w1', path: 'a.md', content_base64: 'YQ==' })
    await api.readFile({ workitem_id: 'w1', id: 'f1' })
    expect(calls).toHaveLength(16)
    for (const call of calls) {
      const descriptor = DESCRIPTORS.find((item) => item.method === call.method)
      expect(descriptor).toBeDefined()
      expect(call.args).toHaveLength(descriptor?.parameters.length ?? -1)
    }
    // 反向：直接照旧把 signal 当位置参数传会被 Gateway 同口径的 fake 拒（上一轮 blocker 的样子）
    await expect(
      (remote.listProducts as unknown as (signal: AbortSignal) => Promise<unknown>)(signal),
    ).rejects.toThrow(/expected 0 argument\(s\), got 1/)
    await expect(
      (remote.listProjects as unknown as (filter: unknown, signal: AbortSignal) => Promise<unknown>)(
        {},
        signal,
      ),
    ).rejects.toThrow(/expected 1 argument\(s\), got 2/)
  })

  it('取消只做本地丢弃：调用前已 abort 不发请求；结果回来时已 abort 就丢（aborted），不进页面', async () => {
    // 调用前已 abort：remote 一次都不被调
    const { remote, calls } = gatewayGuardedRemote([])
    const api = createRemoteApi(remote)
    const preAborted = new AbortController()
    preAborted.abort()
    await expect(api.listProducts(preAborted.signal)).rejects.toMatchObject({ code: 'aborted' })
    expect(calls).toHaveLength(0)

    // 结果回来前 abort：结果丢弃、折 aborted（useResource 会静默丢）
    let resolveResult: ((value: RemoteResultLike<unknown>) => void) | undefined
    const deferredRemote = castRemote({
      listInbox: () =>
        new Promise<RemoteResultLike<unknown>>((resolve) => {
          resolveResult = resolve
        }),
    })
    const controller = new AbortController()
    const pending = createRemoteApi(deferredRemote).listInbox(controller.signal)
    controller.abort()
    resolveResult?.({ ok: true, value: { await_review: [], to_me: [] } })
    await expect(pending).rejects.toMatchObject({ code: 'aborted' })
  })

  it('成功回包取 value；失败回包抛 DevCompanyError（code / message / field）', async () => {
    const ok = createRemoteApi(
      castRemote({
        listProducts: async () => ({ ok: true, value: [{ product_id: 'p1' }] }),
      }),
    )
    await expect(ok.listProducts()).resolves.toEqual([{ product_id: 'p1' }])

    const failure: RemoteFailureLike = {
      code: 'dev-company/invalid_argument',
      message: 'title 必填',
      details: { field: 'title' },
    }
    const failing = createRemoteApi(
      castRemote({
        createWorkitem: async () => ({ ok: false, error: failure }),
      }),
    )
    await expect(
      failing.createWorkitem({ project_id: 'p', title: '', input_content: 'c', to: 'dev' }),
    ).rejects.toMatchObject({ code: 'invalid_argument', message: 'title 必填', field: 'title' })
  })

  it('Remote 方法抛错（装配错 / 被撤）→ network；AbortError → aborted；结果形状不对 → bad_result', async () => {
    const network = createRemoteApi(
      castRemote({
        listProducts: async () => {
          throw new Error('method handle revoked')
        },
      }),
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

    const abortError = new Error('The operation was aborted')
    abortError.name = 'AbortError'
    const aborted = createRemoteApi(
      castRemote({
        listProducts: async () => {
          throw abortError
        },
      }),
    )
    await expect(aborted.listProducts()).rejects.toMatchObject({ code: 'aborted' })

    const bad = createRemoteApi(
      castRemote({
        listProducts: async () => ({ value: [] }) as unknown as RemoteResultLike<unknown>,
      }),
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
      engines: Record<string, string>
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
    // engines 下限与 typert-protocol peer 的硬要求一致（>=0.2.2-rc.5）
    expect(manifest.engines.dsh).toBe('>=0.2.2-rc.5 <0.3.0')
    // 生成物带官方生成器抬头（不是手写 / 伪造）
    const generated = readFileSync(root + 'lib/typert.remote-client.js', 'utf8')
    expect(generated).toContain('Generated by @deepseek-ai/dsh-typert-generator')
    expect(generated).toContain('TYPERT_REMOTE')
  })

  it('生成的 remote-client 声明合并了 devCompany 命名空间的十六个方法', () => {
    const dts = readFileSync(root + 'lib/typert.remote-client.d.ts', 'utf8')
    expect(dts).toContain('interface TypertRemoteNamespaceMap')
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

  it('客户端用生成命名空间类型、不碰私有 channel：源码里没有 rpc.call / /dev-company，也不 import 宿主目录', () => {
    const source = readFileSync(root + 'src/client/api.ts', 'utf8')
    expect(source).not.toContain('rpc.call')
    expect(source).not.toContain('/dev-company')
    expect(source).not.toContain("from '../web/")
    expect(source).toContain("from '../shared/web-types.js'")
    // 类型来自生成的声明合并，不是手写结构子集
    expect(source).toContain("TypertRemoteNamespaceMap['devCompany']")
    expect(source).toContain('export type DevCompanyRemoteNamespace')
    expect(source).not.toContain('DevCompanyRemoteLike')
    const entry = readFileSync(root + 'src/client/index.tsx', 'utf8')
    expect(entry).toContain("from '../../lib/typert.remote-client.js'")
    expect(entry).toContain('$mount')
    expect(entry).toContain('remote.devCompany')
    expect(entry).not.toContain('/dev-company')
  })
})
