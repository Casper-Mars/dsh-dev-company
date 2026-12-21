/**
 * 客户端数据层（`src/client/api.ts`）：走宿主**通用 Connection RPC 通道**（方案 §4.1 的 Leader 裁定，2026-12-21）
 * ——transport 只调 `rpc.call(channel, endpoint, payload, signal)`，信封解包不再由本包做。
 *
 * 重点断言：
 * - 通道名只有一处正文（`src/shared/web-rpc.ts#WEB_RPC_CHANNEL`），`api.ts` 不再自带路径常量 / 信封解析；客户端不 import 宿主目录（零依赖 `src/shared/` 是两半唯一共用点）；
 * - 失败结果 `{ ok: false, error: { code, message, details.field } }` → `DevCompanyError`；传输抛错 → `network`；
 *   `AbortSignal` 中止 → `aborted`，并原样透传进 `rpc.call`；
 * - 十六个方法名与入参；写操作的 payload 里没有 `from` / `decided_by`（actor 由宿主写死 `human:web`）。
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import {
  DevCompanyError,
  WEB_ACTOR,
  WEB_RPC_CHANNEL,
  createConnectionApi,
  createDevCompanyApi,
  createRpcTransport,
  errorMessage,
  type ClientRpcResultLike,
  type ConnectionRpcLike,
  type DevCompanyTransport,
} from '../../src/client/api.js'
import { WEB_RPC_CHANNEL as HOST_CHANNEL } from '../../src/shared/web-rpc.js'

function recordingRpc(value: unknown = { echo: 'ok' }): {
  rpc: ConnectionRpcLike
  calls: Array<{ channel: string; endpoint: string; payload: unknown; signal?: AbortSignal }>
} {
  const calls: Array<{ channel: string; endpoint: string; payload: unknown; signal?: AbortSignal }> = []
  return {
    calls,
    rpc: {
      async call(channel, endpoint, payload, signal) {
        calls.push({ channel, endpoint, payload, ...(signal === undefined ? {} : { signal }) })
        return { ok: true, value } as ClientRpcResultLike
      },
    },
  }
}

function failingRpc(error: unknown): ConnectionRpcLike {
  return {
    async call() {
      throw error
    },
  }
}

function resultRpc(result: ClientRpcResultLike): ConnectionRpcLike {
  return {
    async call() {
      return result
    },
  }
}

describe('通道名只有一处正文', () => {
  it("WEB_RPC_CHANNEL 是 '/dev-company'，客户端与宿主引同一个常量", () => {
    expect(WEB_RPC_CHANNEL).toBe('/dev-company')
    expect(HOST_CHANNEL).toBe(WEB_RPC_CHANNEL)
  })

  it('api.ts 不再自带路径 / 信封解析；客户端不 import 宿主目录，两半都引零依赖的 src/shared/web-rpc.ts', () => {
    const source = readFileSync(fileURLToPath(new URL('../../src/client/api.ts', import.meta.url)), 'utf8')
    expect(source).not.toContain('api/dev-company/rpc')
    expect(source).not.toContain('unwrapEnvelope')
    expect(source).toContain("from '../shared/web-rpc.js'")
    // 客户端指向宿主的运行时 import 不许有（src/client 下任何文件都不许 from '../web/）
    expect(source).not.toMatch(/from '\.\.\/web\//)
    const hostSource = readFileSync(fileURLToPath(new URL('../../src/web/channel.ts', import.meta.url)), 'utf8')
    expect(hostSource).toContain("from '../shared/web-rpc.js'")
    expect(hostSource).not.toContain('api/dev-company/rpc')
    // shared 模块零依赖：不许有 import / require
    const sharedSource = readFileSync(
      fileURLToPath(new URL('../../src/shared/web-rpc.ts', import.meta.url)),
      'utf8',
    )
    expect(sharedSource).not.toMatch(/^\s*import\s/m)
    expect(sharedSource).not.toContain('require(')
    expect(sharedSource).toContain("WEB_RPC_CHANNEL = '/dev-company'")
  })
})

describe('Connection RPC transport（createRpcTransport）', () => {
  it('成功：调 rpc.call(channel, endpoint, payload, signal) 并取 value', async () => {
    const { rpc, calls } = recordingRpc(['p1'])
    const transport = createRpcTransport(rpc)
    const controller = new AbortController()
    await expect(transport.call('products.list', {}, controller.signal)).resolves.toEqual(['p1'])
    expect(calls).toEqual([
      { channel: '/dev-company', endpoint: 'products.list', payload: {}, signal: controller.signal },
    ])
    // 不带 signal / args 省略时：payload 兜成 {}，signal 位置不传
    await transport.call('products.list', undefined)
    expect(calls[1]).toEqual({ channel: '/dev-company', endpoint: 'products.list', payload: {} })
  })

  it('失败结果：code / message / details.field → DevCompanyError；缺省有兜底文案', async () => {
    const transport = createRpcTransport(
      resultRpc({
        ok: false,
        error: { code: 'not_found', message: '工单不存在', details: { field: 'id' } },
      }),
    )
    await expect(transport.call('workitems.get', { id: 'w1' })).rejects.toMatchObject({
      code: 'not_found',
      message: '工单不存在',
      field: 'id',
    })
    await expect(transport.call('workitems.get', { id: 'w1' })).rejects.toBeInstanceOf(DevCompanyError)

    const bare = createRpcTransport(
      resultRpc({ ok: false, error: { code: '', message: '', details: {} } }),
    )
    try {
      await bare.call('products.list', {})
      expect.unreachable('应该抛错')
    } catch (error) {
      expect(error).toBeInstanceOf(DevCompanyError)
      expect((error as DevCompanyError).code).toBe('unknown')
      expect((error as DevCompanyError).message).toBe('请求失败（unknown）')
      expect((error as DevCompanyError).field).toBeUndefined()
    }
  })

  it('结果不是 { ok, ... } 的形状 → bad_result', async () => {
    const transport = createRpcTransport({
      async call() {
        return { value: 1 } as unknown as ClientRpcResultLike
      },
    })
    await expect(transport.call('products.list', {})).rejects.toMatchObject({ code: 'bad_result' })
  })

  it('传输层抛错 → network（带原因）；signal 已中止 / AbortError → aborted', async () => {
    const transport = createRpcTransport(failingRpc(new Error('transport failure: HTTP 500')))
    try {
      await transport.call('products.list', {})
      expect.unreachable('应该抛错')
    } catch (error) {
      expect(error).toBeInstanceOf(DevCompanyError)
      expect((error as DevCompanyError).code).toBe('network')
      expect((error as DevCompanyError).message).toContain('数据通道不可达')
      expect((error as DevCompanyError).message).toContain('HTTP 500')
    }

    const abortError = new Error('The operation was aborted')
    abortError.name = 'AbortError'
    const aborted = createRpcTransport(failingRpc(abortError))
    await expect(aborted.call('products.list', {})).rejects.toMatchObject({ code: 'aborted' })

    // rpc.call 里 fetch 因 signal 中止抛的普通 Error（不是 AbortError 名字）：看 signal.aborted 也判 aborted
    const controller = new AbortController()
    controller.abort()
    const transportWithSignal = createRpcTransport(failingRpc(new Error('generic failure')))
    await expect(
      transportWithSignal.call('products.list', {}, controller.signal),
    ).rejects.toMatchObject({ code: 'aborted' })
  })

  it('errorMessage 给出可显示的一行', () => {
    expect(errorMessage(new Error('炸了'))).toBe('炸了')
    expect(errorMessage('不是 Error')).toBe('不是 Error')
  })
})

describe('DevCompanyApi 方法映射（方案 §4.8 的十六个方法）', () => {
  it('读方法：endpoint 与 payload，signal 原样透传', async () => {
    const { rpc, calls } = recordingRpc([])
    const api = createDevCompanyApi(createRpcTransport(rpc))
    const signal = new AbortController().signal
    await api.listProducts(signal)
    await api.listProjects({ product_id: 'prod-1', status: 'open' }, signal)
    await api.listProjects()
    await api.listWorkitems({ project_id: 'prod-1-1', state: 'queued', to: 'dev', limit: 10 })
    await api.getWorkitem('w1')
    await api.listInbox()
    await api.readFile({ workitem_id: 'w1', id: 'f1' })
    expect(calls.map((call) => call.endpoint)).toEqual([
      'products.list',
      'projects.list',
      'projects.list',
      'workitems.list',
      'workitems.get',
      'reviews.list',
      'files.read',
    ])
    expect(calls.map((call) => call.channel)).toEqual(Array(7).fill('/dev-company'))
    expect(calls[0]?.payload).toEqual({})
    expect(calls[0]?.signal).toBe(signal)
    expect(calls[1]).toMatchObject({ payload: { product_id: 'prod-1', status: 'open' }, signal })
    expect(calls[2]?.payload).toEqual({})
    expect(calls[2]?.signal).toBeUndefined()
    expect(calls[3]?.payload).toEqual({ project_id: 'prod-1-1', state: 'queued', to: 'dev', limit: 10 })
    expect(calls[4]?.payload).toEqual({ id: 'w1' })
    expect(calls[5]?.payload).toEqual({})
    expect(calls[6]?.payload).toEqual({ workitem_id: 'w1', id: 'f1' })
  })

  it('写方法：endpoint 与入参，且客户端不传 actor（from / decided_by）', async () => {
    const { rpc, calls } = recordingRpc({})
    const api = createDevCompanyApi(createRpcTransport(rpc))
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

    expect(calls.map((call) => call.endpoint)).toEqual([
      'products.create',
      'projects.create',
      'projects.close',
      'workitems.create',
      'workitems.update',
      'workitems.submit',
      'workitems.cancel',
      'workitems.cancel',
      'reviews.decide',
      'files.upload',
    ])
    expect(calls[0]?.payload).toEqual(productInput)
    expect(calls[2]?.payload).toEqual({ project_id: 'prod-1-1' })
    expect(calls[3]?.payload).toEqual(workitemInput)
    expect(calls[6]?.payload).toEqual({ id: 'w1' })
    expect(calls[7]).toMatchObject({ payload: { id: 'w2', reason: '不做了' }, signal })
    expect(calls[8]?.payload).toEqual({ workitem_id: 'w1', decision: 'reject', reason: '再改改' })
    for (const call of calls) {
      const payload = call.payload as Record<string, unknown>
      expect(payload).not.toHaveProperty('from')
      expect(payload).not.toHaveProperty('decided_by')
    }
    expect(WEB_ACTOR).toBe('human:web')
  })

  it('createConnectionApi：把 rpc 包成完整 api（十五个方法都在）', () => {
    const { rpc } = recordingRpc({})
    const api = createConnectionApi(rpc)
    expect(Object.keys(api).sort()).toEqual(
      [
        'listProducts',
        'createProduct',
        'listProjects',
        'createProject',
        'closeProject',
        'listWorkitems',
        'getWorkitem',
        'createWorkitem',
        'updateWorkitem',
        'submitWorkitem',
        'cancelWorkitem',
        'listInbox',
        'decideReview',
        'uploadFile',
        'readFile',
      ].sort(),
    )
    expect(typeof api.listProducts).toBe('function')
  })

  it('记录 transport 的调用签名（DevCompanyTransport.call 带 signal）', async () => {
    const calls: Array<{ method: string; args: unknown; signal?: AbortSignal }> = []
    const transport: DevCompanyTransport = {
      async call(method, args, signal) {
        calls.push({ method, args, ...(signal === undefined ? {} : { signal }) })
        return []
      },
    }
    const api = createDevCompanyApi(transport)
    const signal = new AbortController().signal
    await api.listProducts(signal)
    expect(calls).toEqual([{ method: 'products.list', args: {}, signal }])
  })
})
