/**
 * 把 Web 数据通道挂到宿主的 Connection 上（`ctx.connection.fetch.register`，见 `src/web/rpc.ts` 的通道选型说明）。
 *
 * **这一层只是注册点，不负责插件的装配**：`src/plugin.ts` / `src/index.ts` 的接线归 dev09，
 * 组装时把已经建好的 `db` / `runtime` / `reviewDecider` / `files` 传进来调一次本函数即可
 * （与工具、调度共用同一份实例，尤其是 `reviewDecider`——Web 收件箱与飞书卡片必须同一个 decide）。
 *
 * 没有 `connection` 服务的宿主（headless / CLI 启动）自动跳过：`ctx.inject(['connection'], ...)`
 * 永远不满足，不建服务、不报错；数据服务本身仍在，工具路径照常可用。
 */
import type { DevCompanyDataService, DevCompanyDataServiceDeps } from './data-service.js'
import { createDevCompanyDataService } from './data-service.js'
import { WEB_RPC_PATH, handleDevCompanyRpcRequest } from './rpc.js'

/** Connection 上精确 Fetch 路由的注册面（`HostConnectionFetch` 的结构子集）。 */
export interface ConnectionFetchRegistryLike {
  register(route: {
    readonly path: string
    readonly methods: readonly string[]
    readonly requestBody: 'buffered' | 'streaming'
    readonly fetch: (request: Request) => Promise<Response>
  }): unknown
}

/** 宿主插件 `apply` 里拿到的 Context 里本模块用到的两面（结构子集，不绑定具体 cordis 版本）。 */
export interface WebChannelHostContextLike {
  /** Cordis 的服务注入：`connection` 就绪后才跑回调；服务离开时回调里的 effect 随之撤销。 */
  inject?(
    names: readonly string[],
    callback: (scope: { effect(fn: () => unknown, label?: string): unknown; connection: { fetch: ConnectionFetchRegistryLike } }) => void,
  ): unknown
  /** 已经就绪的 connection 服务（没有 `inject` 的宿主 / 单测走这条）。 */
  connection?: { fetch: ConnectionFetchRegistryLike }
}

/** 通道的返回：建好的数据服务（接线层可直接复用 / 单测可直接调）。 */
export interface DevCompanyWebChannel {
  service: DevCompanyDataService
  /** 路由路径（`/api/dev-company/rpc`）。 */
  path: string
}

const ROUTE_LABEL = 'dsh-dev-company: ' + WEB_RPC_PATH + ' Fetch route'

/**
 * 建数据服务并把它的 POST 路由注册到宿主 Connection。
 * @param ctx 宿主插件上下文（`apply(ctx)` 拿到的那个）。
 * @param deps 数据服务的依赖（db / runtime / reviewDecider / files / 时钟与 id 生成器）。
 * @returns 建好的服务与路由路径。
 */
export function registerDevCompanyWebChannel(
  ctx: WebChannelHostContextLike,
  deps: DevCompanyDataServiceDeps,
): DevCompanyWebChannel {
  const service = createDevCompanyDataService(deps)
  const route = (): { readonly path: string; readonly methods: readonly string[]; readonly requestBody: 'buffered'; readonly fetch: (request: Request) => Promise<Response> } => ({
    path: WEB_RPC_PATH,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: (request: Request) => handleDevCompanyRpcRequest(service, request),
  })
  if (typeof ctx.inject === 'function') {
    ctx.inject(['connection'], (scope) => {
      scope.effect(() => scope.connection.fetch.register(route()), ROUTE_LABEL)
    })
    return { service, path: WEB_RPC_PATH }
  }
  if (ctx.connection !== undefined) ctx.connection.fetch.register(route())
  return { service, path: WEB_RPC_PATH }
}
