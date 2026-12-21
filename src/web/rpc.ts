/**
 * Web 面板数据通道的信封层：一个 POST 路由 + 一个 JSON 信封，不碰业务。
 *
 * 通道选型（方案 §4.1 只写「读取全部走 Typert Remote」，没定第三方包怎么接）：
 * 用的是**插件自有的精确 Fetch 路由**（`ctx.connection.fetch.register`，见 `src/web/channel.ts`），
 * 不是 Typert 生成的 `@Remote` 贡献。依据：Typert 的 Client 侧贡献来自仓库内生成器产出的
 * `lib/typert.remote-client.js`，由宿主 `@deepseek-ai/dsh-api-remotes` 显式装配；生成器与装配都不随
 * 包发布，仓库外的包无法产出可被 Client 接受的严格描述符（SRC 回退的描述符 Client 明确拒绝）。
 * Connection 的精确 Fetch 路由是官方文档给功能包的口子（「功能包注册 Session 日志下载、原始文件上传等
 * 非 JSON 响应」），走同一套认证 / 信任栅栏（`/api` 前缀 + owner Peer），因此选它。
 *
 * 信封（与方案 §4.8 的方法清单同名，方法名就是 `method` 字段）：
 * - 请求：`POST /api/dev-company/rpc`，body `{ "method": "products.list", "args": {...} }`（`args` 可省）；
 * - 响应：HTTP 200 + `{ "ok": true, "value": ... }` 或 `{ "ok": false, "error": { "code", "message", "field?" } }`。
 *
 * 为什么业务错误也回 200：客户端把「通道通不通」与「这次操作成不成」分开判——信封里的 `ok` 才是结果，
 * HTTP 状态只表示信封本身是否收到了（400 / 405 是调用方把请求写坏了）。领域错误的 `code` 原样透传
 * （`WorkitemError` / `ProductProjectError` / `FileError` 的 code 同一口径，见各领域文件）。
 */
import type { DevCompanyDataService } from './data-service.js'

/** 精确 Fetch 路由路径：`/api` 前缀归 Connection，路径自身再带插件名，避免与别的功能包撞。 */
export const WEB_RPC_PATH = '/api/dev-company/rpc'

/** 信封里的错误形状：`code` 是领域错误码（未知错误统一 `internal`），`field` 指得出字段时才有。 */
export interface WebRpcErrorPayload {
  code: string
  message: string
  field?: string
}

/** 信封本体（`ok` 判别）。 */
export type WebRpcEnvelope =
  | { ok: true; value: unknown }
  | { ok: false; error: WebRpcErrorPayload }

/**
 * 把任意抛错折成信封里的错误：带字符串 `code` 的对象（本仓三种领域错误）原样透传 code / field，
 * 其余一律 `internal`（不把栈或内部细节回给浏览器）。
 */
export function toErrorPayload(error: unknown): WebRpcErrorPayload {
  if (error !== null && typeof error === 'object') {
    const record = error as { code?: unknown; field?: unknown; message?: unknown }
    const message = typeof record.message === 'string' ? record.message : String(error)
    if (typeof record.code === 'string' && record.code.length > 0) {
      return {
        code: record.code,
        message,
        ...(typeof record.field === 'string' ? { field: record.field } : {}),
      }
    }
    return { code: 'internal', message }
  }
  return { code: 'internal', message: String(error) }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  })
}

/** 解析请求体：非 JSON / 非对象一律按 `invalid_request` 拒（400）。 */
async function readRequest(request: Request): Promise<{ method: string; args: unknown }> {
  let parsed: unknown
  try {
    parsed = await request.json()
  } catch {
    throw new WebRpcRequestError('请求体不是合法 JSON')
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new WebRpcRequestError('请求体必须是对象：{ method, args? }')
  }
  const record = parsed as Record<string, unknown>
  if (typeof record.method !== 'string' || record.method.length === 0) {
    throw new WebRpcRequestError('method 必填，且必须是字符串')
  }
  return { method: record.method, args: record.args }
}

/** 信封自身被写坏（400）：与领域错误分开，调用方不该把它当成业务失败重试。 */
class WebRpcRequestError extends Error {
  constructor(message: string) {
  super(message)
  this.name = 'WebRpcRequestError'
  }
}

/**
 * 处理一次 `POST /api/dev-company/rpc`：读信封 → 调服务 → 回信封。
 *
 * 只在方法不存在时由服务层抛（报 `invalid_argument` + `field='method'`）；这里不另设
 * 「未知方法」错误码，客户端拿到的都是同一个错误形状。
 */
export async function handleDevCompanyRpcRequest(
  service: DevCompanyDataService,
  request: Request,
): Promise<Response> {
  if (request.method !== 'POST') {
    return jsonResponse({ ok: false, error: { code: 'method_not_allowed', message: '只接受 POST' } }, 405)
  }
  let call: { method: string; args: unknown }
  try {
    call = await readRequest(request)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return jsonResponse({ ok: false, error: { code: 'invalid_request', message } }, 400)
  }
  try {
    const value = await service.call(call.method, call.args)
    const envelope: WebRpcEnvelope = { ok: true, value }
    return jsonResponse(envelope)
  } catch (error) {
    const envelope: WebRpcEnvelope = { ok: false, error: toErrorPayload(error) }
    return jsonResponse(envelope)
  }
}
