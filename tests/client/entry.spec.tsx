// @vitest-environment jsdom
/**
 * 客户端入口（`src/client/index.tsx`）：slot 注册契约——sidebar.panellist 的「研发公司」入口 +
 * main 的 keyed 面板（同一个 PANEL_ID），数据通道走宿主通用 Connection RPC（`ctx.connection.rpc`）
 * 并经注册项的 `inject` face 注入组件。
 */
import React from 'react'
import { describe, expect, it } from 'vitest'
import { screen } from '@testing-library/react'
import { PANEL_ID, PANEL_LABEL, PanelIcon, apply, inject } from '../../src/client/index.js'
import { DevCompanyPanel } from '../../src/client/panel.js'
import type { DevCompanyApi } from '../../src/client/api.js'
import { FakeApi, makeProduct } from './fake-api.js'
import { flush, renderNode } from './harness.js'

interface Registration {
  options: Record<string, unknown>
  component: unknown
}

interface RpcCall {
  channel: string
  endpoint: string
  payload: unknown
  signal?: AbortSignal
}

function fakeSlots(): {
  ctx: {
    slots: { inject(key: string, cb: () => unknown): unknown; register(options: Record<string, unknown>, component: unknown): unknown }
    connection: {
      rpc: {
        call(
          channel: string,
          endpoint: string,
          payload: unknown,
          signal?: AbortSignal,
        ): Promise<{ ok: true; value: unknown }>
      }
    }
  }
  injected: string[]
  registrations: Registration[]
  rpcCalls: RpcCall[]
} {
  const injected: string[] = []
  const registrations: Registration[] = []
  const rpcCalls: RpcCall[] = []
  return {
    injected,
    registrations,
    rpcCalls,
    ctx: {
      slots: {
        inject(key, callback) {
          injected.push(key)
          callback()
          return () => {}
        },
        register(options, component) {
          registrations.push({ options, component })
          return () => {}
        },
      },
      connection: {
        rpc: {
          async call(channel, endpoint, payload, signal) {
            rpcCalls.push({ channel, endpoint, payload, ...(signal === undefined ? {} : { signal }) })
            return { ok: true, value: [] }
          },
        },
      },
    },
  }
}

describe('客户端入口 apply', () => {
  it('要 slots 与 connection 两个服务（面板注册 + 通用 RPC 数据通道）', () => {
    expect(inject).toEqual(['slots', 'connection'])
  })

  it('注册 sidebar.panellist 入口与 main 的 keyed 面板（同一个 id/key），api 走 Connection RPC', async () => {
    const { ctx, injected, registrations, rpcCalls } = fakeSlots()
    apply(ctx)
    expect(injected).toEqual(['sidebar.panellist', 'main'])
    const sidebar = registrations.find((item) => item.options.name === 'sidebar.panellist')
    expect(sidebar?.options.id).toBe(PANEL_ID)
    expect(PANEL_ID).toBe('dev-company')
    expect((sidebar?.options.label as () => string)()).toBe(PANEL_LABEL)
    expect(PANEL_LABEL).toBe('研发公司')
    expect(typeof sidebar?.options.order).toBe('number')
    expect(sidebar?.component).toBe(PanelIcon)
    const main = registrations.find((item) => item.options.name === 'main')
    expect(main?.options.key).toBe(PANEL_ID)
    expect(main?.component).toBe(DevCompanyPanel)
    const api = (main?.options.inject as () => { api: DevCompanyApi })().api
    expect(typeof api.listProducts).toBe('function')
    // 注入进来的 api 真的打到 ctx.connection.rpc.call(channel='/dev-company', endpoint=方法名)
    const controller = new AbortController()
    await expect(api.listProducts(controller.signal)).resolves.toEqual([])
    expect(rpcCalls).toEqual([
      { channel: '/dev-company', endpoint: 'products.list', payload: {}, signal: controller.signal },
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
