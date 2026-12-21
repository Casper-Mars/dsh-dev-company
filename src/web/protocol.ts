/**
 * Web 数据通道的协议常量（宿主半与客户端半共用一份正文，避免两处抄路径）。
 *
 * 通道是宿主的**通用逻辑 RPC channel**（方案 §4.1 的 Leader 裁定，2026-12-21，非人工拍板）：
 * - 宿主：`ctx.connection.rpc.handle(WEB_RPC_CHANNEL, handler)`（`src/web/channel.ts`）；
 * - 客户端：`ctx.connection.rpc.call(WEB_RPC_CHANNEL, endpoint, payload, signal)`（`src/client/api.ts`）；
 * - `endpoint` 就是方案 §4.8 的方法名（`products.list` / `workitems.create` / `reviews.decide` …），
 *   `endpoint` 的允许字符见宿主 Connection 的 endpoint 段规则（字母数字与 `_$.- `，方法名里的 `.` 合法）；
 * - 信封 / 请求体解析 / 认证信任 / 取消 / 相关 id 全由 Connection 管，本包不再自己定信封或路由。
 *
 * 这个文件**必须保持零依赖**：客户端 bundle 会把它打进去，别在这里引宿主模块（数据库、node:crypto 等）。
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
