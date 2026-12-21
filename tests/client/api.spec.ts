/**
 * 客户端数据层（`src/client/api.ts`）：信封解包、HTTP transport、十六个方法名与入参。
 *
 * 重点断言两条卡片口径：
 * - 写操作的 actor 不由客户端传（`from` / `decided_by` 不出现在 payload 里，宿主写死成 `human:web`）；
 * - transport 只打 `<base>api/dev-company/rpc`，body 是 `{ method, args }`，同源 cookie 必须带。
 */
import { describe, expect, it, vi } from 'vitest'
import {
  DevCompanyError,
  WEB_ACTOR,
  WEB_RPC_ROUTE,
  createDevCompanyApi,
  createDefaultApi,
  createHttpTransport,
  errorMessage,
  unwrapEnvelope,
  type DevCompanyTransport,
} from '../../src/client/api.js'

function recordingTransport(): { transport: DevCompanyTransport; calls: Array<{ method: string; args: unknown }> } {
  const calls: Array<{ method: string; args: unknown }> = []
  return {
    calls,
    transport: {
      async call(method, args) {
        calls.push({ method, args })
        return { echo: method }
      },
    },
  }
}

describe('信封解包', () => {
  it('ok:true 取 value', () => {
    expect(unwrapEnvelope({ ok: true, value: [1, 2] })).toEqual([1, 2])
  })

  it('ok:false 抛 DevCompanyError，带 code / message / field', () => {
    try {
      unwrapEnvelope({ ok: false, error: { code: 'not_found', message: '工单不存在', field: 'id' } })
      expect.unreachable('应该抛错')
    } catch (error) {
      expect(error).toBeInstanceOf(DevCompanyError)
      expect((error as DevCompanyError).code).toBe('not_found')
      expect((error as DevCompanyError).message).toBe('工单不存在')
      expect((error as DevCompanyError).field).toBe('id')
    }
  })

  it('错误字段缺失时给缺省文案；不是信封按 bad_envelope 报', () => {
    try {
      unwrapEnvelope({ ok: false })
      expect.unreachable('应该抛错')
    } catch (error) {
      expect((error as DevCompanyError).code).toBe('unknown')
      expect((error as DevCompanyError).message).toContain('请求失败')
    }
    expect(() => unwrapEnvelope({ nope: 1 })).toThrow(DevCompanyError)
    try {
      unwrapEnvelope({ nope: 1 })
    } catch (error) {
      expect((error as DevCompanyError).code).toBe('bad_envelope')
    }
  })

  it('errorMessage 给出可显示的一行', () => {
    expect(errorMessage(new Error('炸了'))).toBe('炸了')
    expect(errorMessage('不是 Error')).toBe('不是 Error')
  })
})

describe('HTTP transport', () => {
  it('POST 到 <base>api/dev-company/rpc，body 是 { method, args }，带同源 cookie', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ ok: true, value: ['p1'] }), { status: 200 }))
    const transport = createHttpTransport({ base: () => 'https://app.example/', fetchImpl: fetchImpl as unknown as typeof fetch })
    const result = await transport.call('products.list', {})
    expect(result).toEqual(['p1'])
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://app.example/' + WEB_RPC_ROUTE)
    expect(WEB_RPC_ROUTE).toBe('api/dev-company/rpc')
    expect(url).toBe('https://app.example/api/dev-company/rpc')
    expect(init.method).toBe('POST')
    expect(init.credentials).toBe('same-origin')
    expect((init.headers as Record<string, string>)['content-type']).toBe('application/json')
    expect(JSON.parse(String(init.body))).toEqual({ method: 'products.list', args: {} })
  })

  it('信封 ok:false → DevCompanyError（HTTP 仍是 200）', async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify({ ok: false, error: { code: 'invalid_argument', message: 'title 必填', field: 'title' } }), { status: 200 }),
    )
    const transport = createHttpTransport({ base: () => 'https://app.example/', fetchImpl: fetchImpl as unknown as typeof fetch })
    await expect(transport.call('workitems.create', {})).rejects.toMatchObject({
      code: 'invalid_argument',
      field: 'title',
    })
  })

  it('非 JSON 回包：HTTP 200 → bad_envelope；HTTP 500 → http_500（带状态码提示）', async () => {
    const notJson = vi.fn(async () => new Response('<html>oops</html>', { status: 200 }))
    const okStatus = createHttpTransport({ base: () => 'https://app.example/', fetchImpl: notJson as unknown as typeof fetch })
    await expect(okStatus.call('products.list', {})).rejects.toMatchObject({ code: 'bad_envelope' })

    const html500 = vi.fn(async () => new Response('<html>down</html>', { status: 500 }))
    const badStatus = createHttpTransport({ base: () => 'https://app.example/', fetchImpl: html500 as unknown as typeof fetch })
    await expect(badStatus.call('products.list', {})).rejects.toMatchObject({ code: 'http_500' })
    try {
      await badStatus.call('products.list', {})
    } catch (error) {
      expect((error as Error).message).toContain('HTTP 500')
    }
  })

  it('fetch 抛错 → network 错误；环境没有 fetch → no_fetch', async () => {
    const failing = vi.fn(async () => {
      throw new Error('ECONNREFUSED')
    })
    const transport = createHttpTransport({ base: () => 'https://app.example/', fetchImpl: failing as unknown as typeof fetch })
    await expect(transport.call('products.list', {})).rejects.toMatchObject({ code: 'network' })

    vi.stubGlobal('fetch', undefined)
    try {
      const noFetch = createHttpTransport({ base: () => 'https://app.example/' })
      await expect(noFetch.call('products.list', {})).rejects.toMatchObject({ code: 'no_fetch' })
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('DevCompanyApi 方法映射（方案 §4.8 的十六个方法）', () => {
  it('读方法：方法名与入参', async () => {
    const { transport, calls } = recordingTransport()
    const api = createDevCompanyApi(transport)
    await api.listProducts()
    await api.listProjects({ product_id: 'prod-1', status: 'open' })
    await api.listProjects()
    await api.listWorkitems({ project_id: 'prod-1-1', state: 'queued', to: 'dev', limit: 10 })
    await api.getWorkitem('w1')
    await api.listInbox()
    await api.readFile({ workitem_id: 'w1', id: 'f1' })
    expect(calls).toEqual([
      { method: 'products.list', args: {} },
      { method: 'projects.list', args: { product_id: 'prod-1', status: 'open' } },
      { method: 'projects.list', args: {} },
      { method: 'workitems.list', args: { project_id: 'prod-1-1', state: 'queued', to: 'dev', limit: 10 } },
      { method: 'workitems.get', args: { id: 'w1' } },
      { method: 'reviews.list', args: {} },
      { method: 'files.read', args: { workitem_id: 'w1', id: 'f1' } },
    ])
  })

  it('写方法：方法名与入参，且客户端不传 actor（from / decided_by）', async () => {
    const { transport, calls } = recordingTransport()
    const api = createDevCompanyApi(transport)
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
    await api.cancelWorkitem('w2', '不做了')
    await api.decideReview({ workitem_id: 'w1', decision: 'reject', reason: '再改改' })
    await api.uploadFile({ workitem_id: 'w1', path: 'a.md', content_base64: 'YQ==' })

    expect(calls.map((call) => call.method)).toEqual([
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
    expect(calls[2]?.args).toEqual({ project_id: 'prod-1-1' })
    expect(calls[3]?.args).toEqual(workitemInput)
    expect(calls[6]?.args).toEqual({ id: 'w1' })
    expect(calls[7]?.args).toEqual({ id: 'w2', reason: '不做了' })
    expect(calls[8]?.args).toEqual({ workitem_id: 'w1', decision: 'reject', reason: '再改改' })
    // actor 由宿主写死：任何写 payload 里都不该出现 from / decided_by
    for (const call of calls) {
      const args = call.args as Record<string, unknown>
      expect(args).not.toHaveProperty('from')
      expect(args).not.toHaveProperty('decided_by')
    }
    expect(WEB_ACTOR).toBe('human:web')
    expect(calls[0]?.args).toEqual(productInput)
  })

  it('createDefaultApi 走 HTTP transport（默认 document.baseURI 由 createHttpTransport 决定）', () => {
    const api = createDefaultApi({ base: () => 'https://app.example/', fetchImpl: (async () => new Response('{}')) as unknown as typeof fetch })
    expect(typeof api.listProducts).toBe('function')
    expect(Object.keys(api).sort()).toContain('decideReview')
  })
})
