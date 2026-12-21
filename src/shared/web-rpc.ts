/**
 * Web 数据通道的协议常量（宿主半 `src/web/` 与客户端半 `src/client/` 共用一份正文，避免两处抄路径）。
 *
 * 放在 `src/shared/` 而不是 `src/web/`：客户端 bundle 会 import 这个文件，若它住在宿主目录里就形成
 * 「客户端指向宿主的运行时 import」的隐式耦合（读起来像客户端能碰宿主模块）。`src/shared/` 的约定是
 * **零依赖、宿主与客户端都认**——加东西前先确认它不 import 任何宿主模块（数据库、node:* 等）。
 *
 * 通道是宿主的**通用逻辑 RPC channel**（方案 §4.1 的 Leader 裁定，2026-12-21，非人工拍板）：
 * - 宿主：`ctx.connection.rpc.handle(WEB_RPC_CHANNEL, handler)`（`src/web/channel.ts`）；
 * - 客户端：`ctx.connection.rpc.call(WEB_RPC_CHANNEL, endpoint, payload, signal)`（`src/client/api.ts`）；
 * - `endpoint` 就是方案 §4.8 的方法名（`products.list` / `workitems.create` / `reviews.decide` …），
 *   endpoint 的允许字符见宿主 Connection 的 endpoint 段规则（字母数字与 `_$.- `，方法名里的 `.` 合法）；
 * - 信封 / 请求体解析 / 认证信任 / 取消 / 相关 id 全由 Connection 管，本包不再自己定信封或路由。
 */

/** 数据通道的 channel（绝对前缀）：宿主 `rpc.handle` 与客户端 `rpc.call` 的唯一来源。 */
export const WEB_RPC_CHANNEL = '/dev-company'

/**
 * 失败结果里的 `details` 形状（Connection 的 `ConnectionRpcFailure.details`）：
 * 领域错误能定位到字段时带 `field`，客户端把它读成 `DevCompanyError.field`。
 */
export interface DevCompanyFailureDetails {
  readonly field?: string
}
