/**
 * Web 面板的客户端入口（`dsh.client` 插件的浏览器半，方案 §4.1「挂载」）：
 * `scripts/build-client.mjs` 把它打成一个 lazy-CJS factory bundle——`dist-client/client.js`，
 * 由 `package.json` 的 `exports["./client"]` 导出、`dsh.client` 声明（platform: web）。
 *
 * 注册两处：
 * - `sidebar.panellist`（list）：侧栏「研发公司」入口，`id` 同时是 `main` 的 keyed entryKey；
 * - `main`（keyed）：管理面板本体（五页 + hash 路由，见 `panel.tsx`）。
 *
 * 数据通道走宿主**通用逻辑 RPC 通道**（方案 §4.1 的 Leader 裁定，2026-12-21，非人工拍板）：
 * `ctx.connection.rpc.call('/dev-company', <方法名>, <入参>, signal)`。`apply` 把 `ctx.connection.rpc`
 * 包成 `DevCompanyApi` 建一次，通过注册项的 `inject` face 注入组件（slots 文档「开发者提供的 injection」），
 * 所以组件本身不依赖 Cordis，测试可直接传 fake。
 *
 * 这里只声明用到的宿主契约的结构子集（`slots.inject` / `slots.register` / `connection.rpc.call`），不引
 * `@deepseek-ai/dsh-client-*` 的类型：本包不依赖那些包，字段名与宿主 contract 逐字对齐。
 */
import React from 'react'
import { createConnectionApi, type ConnectionRpcLike, type DevCompanyApi } from './api.js'
import { DevCompanyPanel } from './panel.js'

/** 面板 id：侧栏入口的 list id 与 `main` 的 keyed entryKey 用同一个值（宿主按 id 对齐主面板）。 */
export const PANEL_ID = 'dev-company'

/** 侧栏入口的显示名（`sidebar.panellist` 的 `label` 回调）。 */
export const PANEL_LABEL = '研发公司'

/** 本插件要的宿主服务：`slots`（注册侧栏入口与主面板）与 `connection`（通用 RPC 数据通道）。 */
export const inject = ['slots', 'connection']

/** 宿主 `ctx.slots` 用到的两面（结构子集，字段名与宿主 contract 一致）。 */
export interface SlotsServiceLike {
  /** 等某个 slot 被 owner 声明后执行回调（回调里的注册随 owner 生命周期撤销 / 重建）。 */
  inject(key: string, callback: () => unknown): unknown
  /** 注册一个 occupant：options 的 `name` 是目标 slot，其余字段按 cardinality（list 要 `id`、keyed 要 `key`）。 */
  register(options: Record<string, unknown>, component: unknown): unknown
}

/** 宿主客户端的 `apply(ctx)` 拿到的 Context 里本入口用到的面。 */
export interface ClientContextLike {
  slots: SlotsServiceLike
  /** `ctx.connection`：只用到 `rpc.call(channel, endpoint, payload, signal)`。 */
  connection: { rpc: ConnectionRpcLike }
}

/** 侧栏入口图标：装饰性 `<svg>`（`size` 由侧栏按行高传入，`active` 不用）。 */
export function PanelIcon({ size = 16 }: { size?: number }): JSX.Element {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      data-testid="dev-company-icon"
    >
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M3 9h18" />
      <path d="M9 9v11" />
    </svg>
  )
}

/**
 * 插件 `apply`：建数据通道 → 注册侧栏入口与主面板。
 * @param ctx 宿主客户端上下文（只用到 `slots`）。
 */
export function apply(ctx: ClientContextLike): void {
  const api: DevCompanyApi = createConnectionApi(ctx.connection.rpc)
  ctx.slots.inject('sidebar.panellist', () =>
    ctx.slots.register(
      { name: 'sidebar.panellist', id: PANEL_ID, order: 30, label: () => PANEL_LABEL },
      PanelIcon,
    ),
  )
  ctx.slots.inject('main', () =>
    ctx.slots.register(
      { name: 'main', key: PANEL_ID, inject: () => ({ api }) },
      DevCompanyPanel,
    ),
  )
}
