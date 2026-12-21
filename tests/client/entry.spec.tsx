// @vitest-environment jsdom
/**
 * 客户端入口（`src/client/index.tsx`）：官方 Typert Remote 的挂载与槽位注册——
 * `apply(ctx)` 先 `ctx.remote.$mount` 本包的 `/remote` 贡献，再等 `remote.devCompany` 就绪，
 * 然后注册 `sidebar.panellist` 的「研发公司」入口与 `main` 的 keyed 面板（同一个 PANEL_ID）；
 * 数据通道经注册项的 `inject` face 注入组件。
 */
import React from 'react'
import { describe, expect, it } from 'vitest'
import { screen } from '@testing-library/react'
import { PANEL_ID, PANEL_LABEL, PanelIcon, apply, inject } from '../../src/client/index.js'
import type { ClientContextLike, ClientScopeLike } from '../../src/client/index.js'
import { DevCompanyPanel } from '../../src/client/panel.js'
import type { DevCompanyApi } from '../../src/client/api.js'
import remoteContribution from '../../lib/typert.remote-client.js'
import { FakeApi, makeProduct } from './fake-api.js'
import { flush, renderNode } from './harness.js'

interface Registration {
  options: Record<string, unknown>
  component: unknown
}

interface FakeClient {
  ctx: ClientContextLike
  injected: string[]
  registrations: Registration[]
  mounted: unknown[]
  unmounts: number
  disposals: number
  waited: string[][]
  remoteCalls: Array<{ method: string; args: unknown[] }>
  /** fake 的 `ctx.remote.devCompany`（照 Gateway 校验实参个数）。 */
  devCompany: Record<string, unknown>
}

interface DescriptorLike {
  namespace: string
  method: string
  parameters: readonly unknown[]
}

const DESCRIPTORS = remoteContribution.descriptors as unknown as readonly DescriptorLike[]

function fakeClient(options: { failMount?: boolean; devCompanyReady?: boolean } = {}): FakeClient {
  const injected: string[] = []
  const registrations: Registration[] = []
  const mounted: unknown[] = []
  const remoteCalls: Array<{ method: string; args: unknown[] }> = []
  const waited: string[][] = []
  const state = { unmounts: 0, disposals: 0 }
  const slots = {
    inject(key: string, callback: () => unknown): unknown {
      injected.push(key)
      callback()
      return () => {}
    },
    register(opts: Record<string, unknown>, component: unknown): unknown {
      registrations.push({ options: opts, component })
      return () => {}
    },
  }
  // fake remote 照 Gateway 的 client 端口径：实参个数必须等于生成的 `parameters.length`，多传 / 少传都拒
  const devCompany: Record<string, unknown> = {}
  for (const descriptor of DESCRIPTORS) {
    devCompany[descriptor.method] = (...args: unknown[]) => {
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
      remoteCalls.push({ method: descriptor.method, args })
      return Promise.resolve({ ok: true, value: descriptor.method === 'listProducts' ? [] : {} })
    }
  }
  const ctx = {
    slots,
    remote: {
      async $mount(contribution: unknown): Promise<() => Promise<void>> {
        if (options.failMount === true) throw new Error('mount failed')
        mounted.push(contribution)
        return async () => {
          state.unmounts += 1
        }
      },
    },
    inject(names: readonly string[], callback: (scope: ClientScopeLike) => void) {
      waited.push([...names])
      const ready = options.devCompanyReady ?? true
      return {
        dispose: async () => {
          state.disposals += 1
        },
        then(onFulfilled?: (value: unknown) => unknown, onRejected?: (reason: unknown) => unknown) {
          if (!ready) return Promise.reject(new Error('remote.devCompany 不就绪')).then(onFulfilled, onRejected)
          callback({
            slots,
            remote: { devCompany: devCompany as unknown as ClientScopeLike['remote']['devCompany'] },
          })
          return Promise.resolve(undefined).then(onFulfilled, onRejected)
        },
      }
    },
  }
  return {
    ctx: ctx as unknown as ClientContextLike,
    injected,
    registrations,
    mounted,
    waited,
    remoteCalls,
    devCompany,
    get unmounts() {
      return state.unmounts
    },
    get disposals() {
      return state.disposals
    },
  } as FakeClient
}

describe('客户端入口 apply', () => {
  it('要 slots 与 remote 两个服务（面板注册 + Typert Remote 装配）', () => {
    expect(inject).toEqual(['slots', 'remote'])
  })

  it('先 $mount 本包的 /remote 贡献，再等 remote.devCompany 就绪并注册 sidebar.panellist 与 main', async () => {
    const client = fakeClient()
    const dispose = await apply(client.ctx)
    // 挂的是本包生成的 /remote 产物（package 名 + 严格描述符）
    expect(client.mounted).toHaveLength(1)
    expect(client.mounted[0]).toBe(remoteContribution)
    expect((client.mounted[0] as { package: string }).package).toBe('@casper-mars/dsh-dev-company')
    expect((client.mounted[0] as { descriptors: unknown[] }).descriptors.length).toBe(16)
    expect(client.waited).toEqual([['remote.devCompany']])
    expect(client.injected).toEqual(['sidebar.panellist', 'main'])

    const sidebar = client.registrations.find((item) => item.options.name === 'sidebar.panellist')
    expect(sidebar?.options.id).toBe(PANEL_ID)
    expect(PANEL_ID).toBe('dev-company')
    expect((sidebar?.options.label as () => string)()).toBe(PANEL_LABEL)
    expect(PANEL_LABEL).toBe('研发公司')
    expect(typeof sidebar?.options.order).toBe('number')
    expect(sidebar?.component).toBe(PanelIcon)

    const main = client.registrations.find((item) => item.options.name === 'main')
    expect(main?.options.key).toBe(PANEL_ID)
    expect(main?.component).toBe(DevCompanyPanel)
    const api = (main?.options.inject as () => { api: DevCompanyApi })().api
    expect(typeof api.listProducts).toBe('function')
    // 注入进来的 api 真的打到 ctx.remote.devCompany.<method>()——**只传业务参数**（0 个参数的方法传 0 个实参）
    const controller = new AbortController()
    await expect(api.listProducts(controller.signal)).resolves.toEqual([])
    expect(client.remoteCalls).toEqual([{ method: 'listProducts', args: [] }])
    await expect(api.listProjects(undefined, controller.signal)).resolves.toEqual({})
    await expect(api.getWorkitem('w1', controller.signal)).resolves.toEqual({})
    expect(client.remoteCalls.slice(1)).toEqual([
      { method: 'listProjects', args: [{}] },
      { method: 'getWorkitem', args: ['w1'] },
    ])
    expect(Object.keys(api).sort()).toEqual(
      [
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
      ].sort(),
    )

    // 撤销：先撤面板注册（dispose fork），再撤 Remote 贡献
    await dispose()
    expect(client.disposals).toBe(1)
    expect(client.unmounts).toBe(1)
  })

  it('$mount 失败：apply 抛错、不注册任何 slot、不撤回不存在的挂载', async () => {
    const client = fakeClient({ failMount: true })
    await expect(apply(client.ctx)).rejects.toThrow('mount failed')
    expect(client.registrations).toEqual([])
    expect(client.waited).toEqual([])
    expect(client.unmounts).toBe(0)
  })

  it('remote.devCompany 没就绪：dispose fork 并把挂好的 Remote 贡献撤掉，再抛出', async () => {
    const client = fakeClient({ devCompanyReady: false })
    await expect(apply(client.ctx)).rejects.toThrow('remote.devCompany 不就绪')
    expect(client.registrations).toEqual([])
    expect(client.disposals).toBe(1)
    expect(client.unmounts).toBe(1)
  })

  it('fake remote 照 Gateway 拒多传实参（多传一个 signal 就红）', async () => {
    const client = fakeClient()
    await apply(client.ctx)
    const controller = new AbortController()
    const listProducts = client.devCompany.listProducts as (signal: AbortSignal) => Promise<unknown>
    await expect(listProducts(controller.signal)).rejects.toThrow(/expected 0 argument\(s\), got 1/)
    const listProjects = client.devCompany.listProjects as (
      filter: unknown,
      signal: AbortSignal,
    ) => Promise<unknown>
    await expect(listProjects({}, controller.signal)).rejects.toThrow(/expected 1 argument\(s\), got 2/)
    // 被拒的调用没有留下调用记录（fake 在记 calls 之前就拒了）
    await expect(client.remoteCalls).toEqual([])
  })

  it('侧栏图标渲染成 svg（size 由侧栏传入）', () => {
    const view = renderNode(<PanelIcon size={18} />)
    const svg = view.container.querySelector('svg')
    expect(svg).not.toBeNull()
    expect(svg?.getAttribute('width')).toBe('18')
  })

  it('主面板组件拿到注入的 api 就能渲染（产品页 default 态）', async () => {
    const api = new FakeApi()
    api.products.push(makeProduct())
    renderNode(<DevCompanyPanel api={api} />)
    await flush()
    expect(screen.getByTestId('dev-company-panel')).toBeTruthy()
    expect(screen.getByTestId('products-page')).toBeTruthy()
    expect(screen.getByTestId('products-table').textContent).toContain('研发公司')
  })
})
