/**
 * 把 Web 数据通道挂到宿主的 Connection 上（**通用逻辑 RPC channel**，方案 §4.1 的 Leader 裁定，2026-12-21，非人工拍板）。
 *
 * 选型（修订了旧版自造 Fetch 信封的做法）：
 * - 宿主已有通用 RPC 通道 `ctx.connection.rpc.handle(channel, handler)`：物理路由、admit() 信任 / 认证、
 *   请求与响应信封（`client-request` / `server-response`）、`signal` 取消、`peer` 参数都是现成的；
 * - 客户端已有 `connection.rpc.call(channel, endpoint, payload, signal)`，correlation / 信封校验都在里面；
 * - 因此本模块不再自己定信封、不再拼 `/api/...` 路径，只做「本包的业务失败 → Connection 失败结果」的映射。
 *
 * 本模块职责：
 * - `toRpcFailure`：领域错误（带字符串 `code` 的对象）原样透传 code / message，`field` 放 `details.field`；
 *   **非领域错误一律折成 `internal` + 固定文案**，真实错误只 `console.warn`（不把绝对路径、栈、内部消息回给浏览器）；
 * - `createDevCompanyRpcHandler`：把 `DevCompanyDataService.call` 包成 Connection 的 handler
 *   （`endpoint` = 方法名，`payload` = 方法的入参对象）。**先判 peer 的 principal 是不是 `owner`**——
 *   非 owner（`principal.kind !== 'owner'`，或 peer 缺失 / 读不到 principal）一律回 `forbidden`、不调数据服务；
 *   旧精确 Fetch 路由那层的「非 owner → 403」换通道后由这一条接上（现宿主给浏览器 / API 的都是 owner peer，
 *   这是 fail-closed 的防御）。然后 `signal` 已中止时直接回 `aborted`、不调数据服务；最后才调服务；
 * - `registerDevCompanyWebChannel`：唯一注册点——**装配归 dev09**，它在组装好的
 *   `db` / `runtime` / `reviewDecider` / `files` 上调一次本函数即可（与工具、调度共用同一份实例，
 *   尤其是 `reviewDecider`：Web 收件箱与飞书卡片必须是同一个 decide）。
 *
 * 没有 `connection` 服务的宿主（headless / CLI 启动）自动跳过：`ctx.inject(['connection'], ...)`
 * 永远不满足，不建服务、不报错；数据服务本身仍在，工具路径照常可用。
 */
import type { DevCompanyDataService, DevCompanyDataServiceDeps } from './data-service.js'
import { createDevCompanyDataService } from './data-service.js'
import { WEB_RPC_CHANNEL, type DevCompanyFailureDetails } from '../shared/web-rpc.js'

export { WEB_RPC_CHANNEL }

/** Connection 失败结果的形状（`ConnectionRpcHandlerResult` 的失败支）。 */
export interface RpcFailureResult {
  readonly ok: false
  readonly error: {
    readonly code: string
    readonly message: string
    readonly details: DevCompanyFailureDetails
  }
}

/** Connection handler 的结果（只用到成功 / 失败两支，不带二进制附件）。 */
export type RpcHandlerResultLike =
  | { readonly ok: true; readonly value: unknown }
  | RpcFailureResult

/** Connection 的 `ConnectionRpcHandler` 的结构子集（用到的三个参数；`peer` 本包不用）。 */
export type RpcHandlerLike = (
  endpoint: string,
  payload: unknown,
  signal: AbortSignal,
  peer: unknown,
) => Promise<RpcHandlerResultLike>

/** Connection host 上 `rpc` 注册面的结构子集（`HostConnectionRpc.handle`）。 */
export interface HostConnectionRpcRegistryLike {
  handle(channel: string, handler: RpcHandlerLike): unknown
}

/** 宿主插件 `apply` 里拿到的 Context 里本模块用到的两面（结构子集，不绑定具体 cordis 版本）。 */
export interface WebChannelHostContextLike {
  /** Cordis 的服务注入：`connection` 就绪后才跑回调；服务离开时回调里的 effect 随之撤销。 */
  inject?(
    names: readonly string[],
    callback: (scope: {
      effect(fn: () => unknown, label?: string): unknown
      connection: { rpc: HostConnectionRpcRegistryLike }
    }) => void,
  ): unknown
  /** 已经就绪的 connection 服务（没有 `inject` 的宿主 / 单测走这条）。 */
  connection?: { rpc: HostConnectionRpcRegistryLike }
}

/** 通道的返回：建好的数据服务（接线层可直接复用 / 单测可直接调）+ channel 名。 */
export interface DevCompanyWebChannel {
  service: DevCompanyDataService
  /** Connection RPC 的 channel（`/dev-company`），与客户端 `rpc.call` 用的同一个值。 */
  channel: string
}

const REGISTER_LABEL = 'dsh-dev-company: ' + WEB_RPC_CHANNEL + ' RPC channel'

/**
 * 领域错误 / 任意抛错折成 Connection 的失败结果。
 * - 带字符串 `code` 的对象（本仓的 WorkitemError / ProductProjectError / FileError）原样透传，
 *   `field`（有的话）放 `details.field`；
 * - 其余一律 `internal` + 固定文案 `内部错误：请求未完成`，真实错误只落 warn（不把细节回给浏览器）。
 */
export function toRpcFailure(error: unknown): RpcFailureResult {
  if (error !== null && typeof error === 'object') {
    const record = error as { code?: unknown; field?: unknown; message?: unknown }
    if (typeof record.code === 'string' && record.code.length > 0) {
      const message =
        typeof record.message === 'string' && record.message.length > 0
          ? record.message
          : '请求失败（' + record.code + '）'
      return {
        ok: false,
        error: {
          code: record.code,
          message,
          details: typeof record.field === 'string' ? { field: record.field } : {},
        },
      }
    }
  }
  console.warn('[dsh-dev-company] rpc handler 内部错误：', error)
  return { ok: false, error: { code: 'internal', message: '内部错误：请求未完成', details: {} } }
}

/**
 * peer 是不是 owner：只认 `peer.principal.kind === 'owner'`（`PeerScope.principal` 是宿主固定、线上无法改的身份）。
 * peer 缺失 / 形状不对 / 别的 principal 一律按**非 owner** 拒（fail closed）。
 */
function isOwnerPeer(peer: unknown): boolean {
  if (peer === null || typeof peer !== 'object') return false
  const principal = (peer as { principal?: unknown }).principal
  if (principal === null || typeof principal !== 'object') return false
  return (principal as { kind?: unknown }).kind === 'owner'
}

/**
 * 把数据服务包成 Connection RPC handler。
 * @param service 数据服务（`createDevCompanyDataService` 建的实例）
 * @returns `(endpoint, payload, signal, peer) => { ok, value } | { ok: false, error }`
 */
export function createDevCompanyRpcHandler(service: DevCompanyDataService): RpcHandlerLike {
  return async (endpoint, payload, signal, peer) => {
    // owner 判定在最前：非 owner 的调用方连「这个 endpoint 有没有」都不问出来
    if (!isOwnerPeer(peer)) {
      return {
        ok: false,
        error: {
          code: 'forbidden',
          message: '该通道只接受 owner 身份的调用方（peer 的 principal 不是 owner）',
          details: {},
        },
      }
    }
    if (signal.aborted) {
      return { ok: false, error: { code: 'aborted', message: '请求已取消（' + endpoint + '）', details: {} } }
    }
    try {
      const value = await service.call(endpoint, payload)
      return { ok: true, value }
    } catch (error) {
      return toRpcFailure(error)
    }
  }
}

/**
 * 建数据服务并把它的 RPC channel 注册到宿主 Connection。
 * @param ctx 宿主插件上下文（`apply(ctx)` 拿到的那个）
 * @param deps 数据服务的依赖（db / runtime / reviewDecider / files / 时钟与 id 生成器）
 * @returns 建好的服务与 channel 名
 */
export function registerDevCompanyWebChannel(
  ctx: WebChannelHostContextLike,
  deps: DevCompanyDataServiceDeps,
): DevCompanyWebChannel {
  const service = createDevCompanyDataService(deps)
  const handler = createDevCompanyRpcHandler(service)
  const register = (connection: { rpc: HostConnectionRpcRegistryLike }): unknown =>
    connection.rpc.handle(WEB_RPC_CHANNEL, handler)
  if (typeof ctx.inject === 'function') {
    ctx.inject(['connection'], (scope) => {
      scope.effect(() => register(scope.connection), REGISTER_LABEL)
    })
    return { service, channel: WEB_RPC_CHANNEL }
  }
  if (ctx.connection !== undefined) register(ctx.connection)
  return { service, channel: WEB_RPC_CHANNEL }
}
