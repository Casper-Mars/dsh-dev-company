/**
 * Web 面板的客户端入口（`dsh.client` 插件的浏览器半，方案 §4.1「挂载」）：
 * `scripts/build-client.mjs` 把它打成一个 lazy-CJS factory bundle——`dist-client/client.js`，
 * 由 `package.json` 的 `exports["./client"]` 导出、`dsh.client` 声明（platform: web）。
 *
 * 数据通道走官方 **Typert Remote**（方案 §4.1）：本文件运行时 import 本包的 `/remote` 产物
 * （`lib/typert.remote-client.js`，由 `pnpm generate:typert` 从 Host `@Remote` 方法生成），
 * 在 `apply` 里 `ctx.remote.$mount(contribution)` 挂上 `devCompany` 命名空间，随后
 * `ctx.inject(['remote.devCompany'], …)` 里把 `ctx.remote.devCompany` 包成面板用的 `DevCompanyApi`
 * （`createRemoteApi`）并经注册项的 `inject` face 注入组件（slots 文档「开发者提供的 injection」）。
 * 业务代码只认 `ctx.remote.devCompany.<method>()` 的生成表面，不自造 channel / 信封。
 *
 * 注册两处（方案 §4.1）：
 * - `sidebar.panellist`（list）：侧栏「研发公司」入口，`id` 同时是 `main` 的 keyed entryKey；
 * - `main`（keyed）：管理面板本体（五页 + hash 路由，见 `panel.tsx`）。
 *
 * 这里只声明用到的宿主契约的结构子集（`slots.inject` / `slots.register` / `remote.$mount` / `ctx.inject`），
 * 不引 `@deepseek-ai/dsh-client-*` 的类型：本包不依赖那些包，字段名与宿主 contract 逐字对齐。
 */
import React from 'react'
import remoteContribution from '../../lib/typert.remote-client.js'
import { createRemoteApi, type DevCompanyRemoteNamespace } from './api.js'
import { DevCompanyPanel } from './panel.js'

/** 面板 id：侧栏入口的 list id 与 `main` 的 keyed entryKey 用同一个值（宿主按 id 对齐主面板）。 */
export const PANEL_ID = 'dev-company'

/** 侧栏入口的显示名（`sidebar.panellist` 的 `label` 回调）。 */
export const PANEL_LABEL = '研发公司'

/** 本插件要的宿主服务：`slots`（注册侧栏入口与主面板）与 `remote`（`$mount` 贡献、读 `remote.devCompany`）。 */
export const inject = ['slots', 'remote']

/** 宿主 `ctx.slots` 用到的两面（结构子集，字段名与宿主 contract 一致）。 */
export interface SlotsServiceLike {
  /** 等某个 slot 被 owner 声明后执行回调（回调里的注册随 owner 生命周期撤销 / 重建）。 */
  inject(key: string, callback: () => unknown): unknown
  /** 注册一个 occupant：options 的 `name` 是目标 slot，其余字段按 cardinality（list 要 `id`、keyed 要 `key`）。 */
  register(options: Record<string, unknown>, component: unknown): unknown
}

/** `ctx.inject(['remote.devCompany'], cb)` 回调里拿到的 scope：`slots` + 已就绪的 `remote.devCompany`（生成命名空间类型）。 */
export interface ClientScopeLike {
  slots: SlotsServiceLike
  remote: { devCompany: DevCompanyRemoteNamespace }
}

/** `ctx.inject(...)` 的返回值：Cordis 的 fork 既 awaitable 又能 `dispose()`。 */
export interface ClientInjectHandle extends PromiseLike<unknown> {
  dispose(): Promise<void>
}

/** 宿主客户端的 `apply(ctx)` 拿到的 Context 里本入口用到的面。 */
export interface ClientContextLike {
  slots: SlotsServiceLike
  remote: {
    /** 挂载一份生成的 Host-for-Client 贡献（`/remote` 产物）；返回撤销函数。 */
    $mount(contribution: unknown): Promise<() => Promise<void>>
  }
  /** 等某个服务就绪后跑回调，返回可 await / 可 dispose 的 fork。 */
  inject(names: readonly string[], callback: (scope: ClientScopeLike) => void): ClientInjectHandle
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
 * 插件 `apply`：挂载本包的 `/remote` 贡献 → 等 `remote.devCompany` 就绪 → 注册侧栏入口与主面板。
 * @param ctx 宿主客户端上下文（只用到 `slots` 与 `remote`）。
 * @returns 撤销函数（卸载先撤面板注册，再撤 Remote 贡献）。
 */
export async function apply(ctx: ClientContextLike): Promise<() => Promise<void>> {
  const unmount = await ctx.remote.$mount(remoteContribution)
  const mounted = ctx.inject(['remote.devCompany'], (scope) => {
    const api = createRemoteApi(scope.remote.devCompany)
    scope.slots.inject('sidebar.panellist', () =>
      scope.slots.register(
        { name: 'sidebar.panellist', id: PANEL_ID, order: 30, label: () => PANEL_LABEL },
        PanelIcon,
      ),
    )
    scope.slots.inject('main', () =>
      scope.slots.register(
        { name: 'main', key: PANEL_ID, inject: () => ({ api }) },
        DevCompanyPanel,
      ),
    )
  })
  try {
    await mounted
  } catch (error) {
    await mounted.dispose()
    await unmount()
    throw error
  }
  return async () => {
    await mounted.dispose()
    await unmount()
  }
}
