/**
 * 客户端的 Remote 数据层（方案 §4.1 / §4.8 的方法清单）。
 *
 * 三件事分开，且都可注入：
 * - `ConnectionRpcLike`：宿主**通用逻辑 RPC 通道**的客户端面（`ctx.connection.rpc.call(channel, endpoint, payload, signal)`，
 *   方案 §4.1 的 Leader 裁定，2026-12-21，非人工拍板）。本文件只声明用到的结构子集，不引
 *   `@deepseek-ai/dsh-client-*` 的类型；信封、相关 id、认证、取消都在 Connection 里，这里**不再自己解析信封**；
 * - `DevCompanyApi`：按方案 §4.8 的方法名收成一组强类型函数（`createDevCompanyApi` 把 transport 包成它）。
 *   **组件只认这一层**，测试注入 fake（见 `tests/client/fake-api.ts`），不碰 Connection；
 * - `DevCompanyError`：把失败结果里的 `{ code, message, details.field }` 带成可读错误（界面错误条直接显示 message）。
 *
 * 取消：每个方法最后一个可选参数是 `AbortSignal`，transport 原样交给 `rpc.call`；`useResource` 切页 / 卸载时
 * 中止在途请求。被中止的调用折成 `DevCompanyError('aborted', …)`（`useResource` 静默丢弃，不挂错误条）。
 *
 * 写操作的 actor 不由客户端决定：宿主把 `from` 与 `decided_by` 固定写成 `human:web`
 * （见 `src/web/data-service.ts`），这里不传、也不该传；`WEB_ACTOR` 只用于界面展示当前身份。
 */
import type { Product, Project } from '../domain/product-project.js'
import type { WorkItem, WorkitemFile, WorkitemState } from '../domain/workitem.js'
import { WEB_RPC_CHANNEL, type DevCompanyFailureDetails } from '../shared/web-rpc.js'

export type { Product, Project, WorkItem, WorkitemFile, WorkitemState }
export { WEB_RPC_CHANNEL }

/** Web 人身份（硬编码、不登录，方案 §4.1 / §5.3）——只用于展示；写操作的 actor 由宿主写死。 */
export const WEB_ACTOR = 'human:web'

/** 新建产品的入参（方案 §4.2 弹窗五个字段）。 */
export interface CreateProductInput {
  product_id: string
  name: string
  git_url: string
  description?: string
  license?: string
}

/** 新建项目的入参（方案 §4.3 弹窗两个字段 + 所属产品）。 */
export interface CreateProjectInput {
  product_id: string
  name: string
  context_md?: string
}

/** `projects.list` 的筛选。 */
export interface ProjectListFilter {
  product_id?: string
  status?: 'open' | 'closed'
}

/** `workitems.list` 的筛选（方案 §4.4 的 `to` / `state` 在客户端筛，服务端过滤这里保留能力）。 */
export interface WorkitemListFilter {
  project_id?: string
  state?: WorkitemState
  to?: string
  limit?: number
}

/** 带字节的文件（浏览器选的文件：工单目录下的相对路径 + base64 内容）。 */
export interface UploadFilePayload {
  path: string
  content_base64: string
  title?: string
  kind?: string
}

/** `workitems.create` 的入参（方案 §4.7 弹窗字段；`from` 由宿主固定 `human:web`）。 */
export interface CreateWorkitemInput {
  project_id: string
  title: string
  input_content: string
  to: string
  requires_review?: boolean
  blocked_by?: string[]
  input_files?: UploadFilePayload[]
}

/** `workitems.update` 的入参（方案 §4.5 的 blocked_by 编辑）。 */
export interface UpdateWorkitemInput {
  id: string
  title?: string
  input_content?: string
  requires_review?: boolean
  blocked_by?: string[]
}

/** `workitems.submit` 的入参（方案 §4.5 的提交输出）。 */
export interface SubmitWorkitemInput {
  id: string
  output_content: string
  output_files?: UploadFilePayload[]
}

/** `reviews.decide` 的入参（`decided_by` 由宿主写死成 `human:web`，不在客户端入参里）。 */
export interface DecideReviewInput {
  workitem_id: string
  decision: 'approve' | 'reject'
  reason?: string
}

/** 收件箱两个区块（方案 §4.6）：待审核 / 待我处理。 */
export interface InboxSections {
  await_review: WorkItem[]
  to_me: WorkItem[]
}

/** `files.read` 的回包：元数据 + 实际字节数 + base64 内容。 */
export interface ReadFileResult extends WorkitemFile {
  size: number
  content_base64: string
}

/**
 * 方案 §4.8 的方法在客户端的强类型形态（组件只依赖这一层）。
 *
 * 每个方法的最后一个可选参数都是 `AbortSignal`：装载类方法由 `useResource` 传入（切页 / 卸载即中止在途请求），
 * 写操作一般不带（用户点下去就让它跑完，别因为组件卸载把服务端半边也取消掉）。
 */
export interface DevCompanyApi {
  listProducts(signal?: AbortSignal): Promise<Product[]>
  createProduct(input: CreateProductInput, signal?: AbortSignal): Promise<Product>
  listProjects(filter?: ProjectListFilter, signal?: AbortSignal): Promise<Project[]>
  createProject(input: CreateProjectInput, signal?: AbortSignal): Promise<Project>
  closeProject(projectId: string, signal?: AbortSignal): Promise<Project>
  listWorkitems(filter?: WorkitemListFilter, signal?: AbortSignal): Promise<WorkItem[]>
  getWorkitem(id: string, signal?: AbortSignal): Promise<WorkItem>
  createWorkitem(input: CreateWorkitemInput, signal?: AbortSignal): Promise<WorkItem>
  updateWorkitem(input: UpdateWorkitemInput, signal?: AbortSignal): Promise<WorkItem>
  submitWorkitem(input: SubmitWorkitemInput, signal?: AbortSignal): Promise<WorkItem>
  cancelWorkitem(id: string, reason?: string, signal?: AbortSignal): Promise<WorkItem>
  listInbox(signal?: AbortSignal): Promise<InboxSections>
  decideReview(input: DecideReviewInput, signal?: AbortSignal): Promise<WorkItem>
  uploadFile(
    input: UploadFilePayload & { workitem_id: string },
    signal?: AbortSignal,
  ): Promise<WorkitemFile & { size: number }>
  readFile(input: { workitem_id: string; id: string }, signal?: AbortSignal): Promise<ReadFileResult>
}

/** Connection 失败结果里的错误形状（`ConnectionRpcFailure` 的结构子集）。 */
export interface ClientRpcFailureLike {
  readonly code: string
  readonly message: string
  readonly details?: DevCompanyFailureDetails | object
}

/** Connection unary RPC 的结果（`ConnectionRpcResult` 的结构子集）。 */
export type ClientRpcResultLike =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly error: ClientRpcFailureLike }

/** 宿主客户端 `ctx.connection` 里本层用到的面（结构子集，字段名与宿主 contract 一致）。 */
export interface ConnectionRpcLike {
  /**
   * 调一个已注册逻辑 channel 的 endpoint。
   * @param channel 绝对逻辑 channel（本包是 `/dev-company`，见 `WEB_RPC_CHANNEL`）
   * @param endpoint channel 相对的 endpoint（本包就是方法名，如 `products.list`）
   * @param payload channel 自有的请求负载（本包就是那个方法的入参对象）
   * @param signal 可选的调用方取消
   * @returns endpoint 自有的成功 / 失败结果；相关 id 留在 Connection 里
   */
  call(
    channel: string,
    endpoint: string,
    payload: unknown,
    signal?: AbortSignal,
  ): Promise<ClientRpcResultLike>
}

/** 低层通道：`method` 是数据服务认领的方法名，`args` 是那个方法自己的入参对象，`signal` 透传给 Connection。 */
export interface DevCompanyTransport {
  call(method: string, args: unknown, signal?: AbortSignal): Promise<unknown>
}

/** 数据通道报错：`code` 是领域错误码（`not_found` / `invalid_argument` / `aborted` / `network` / …），`field` 指得出字段时才有。 */
export class DevCompanyError extends Error {
  readonly code: string
  readonly field: string | undefined

  constructor(code: string, message: string, field?: string) {
    super(message)
    this.name = 'DevCompanyError'
    this.code = code
    this.field = field
  }
}

/** 任意抛错 → 界面可直接显示的一行消息（错误条用）。 */
export function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message.length > 0) return error.message
  return String(error)
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError'
}

/**
 * 把 Connection 的客户端 RPC 面（`ctx.connection.rpc`）包成 `DevCompanyTransport`。
 *
 * 只做三件事：把 `(method, args, signal)` 交给 `rpc.call(WEB_RPC_CHANNEL, …)`；把 `ok: false` 折成
 * `DevCompanyError`（`field` 从 `error.details.field` 来）；把传输层抛错 / 取消折成 `network` / `aborted`。
 * 信封的构造与校验是 Connection 的事，这里不再有第二份。
 */
export function createRpcTransport(rpc: ConnectionRpcLike): DevCompanyTransport {
  return {
    async call(method, args, signal) {
      let result: ClientRpcResultLike
      try {
        result = await rpc.call(WEB_RPC_CHANNEL, method, args ?? {}, signal)
      } catch (error) {
        if (signal?.aborted === true || isAbortError(error)) {
          throw new DevCompanyError('aborted', '请求已取消：' + method)
        }
        throw new DevCompanyError('network', '数据通道不可达：' + errorMessage(error))
      }
      if (result === null || typeof result !== 'object' || typeof result.ok !== 'boolean') {
        throw new DevCompanyError('bad_result', '数据通道回了无法识别的结果')
      }
      if (result.ok) return result.value
      const failure: ClientRpcFailureLike =
        result.error !== null && typeof result.error === 'object'
          ? result.error
          : { code: 'unknown', message: '' }
      const code = typeof failure.code === 'string' && failure.code.length > 0 ? failure.code : 'unknown'
      const message =
        typeof failure.message === 'string' && failure.message.length > 0
          ? failure.message
          : '请求失败（' + code + '）'
      const details = failure.details
      const field =
        details !== null && typeof details === 'object'
          ? (details as { field?: unknown }).field
          : undefined
      throw new DevCompanyError(code, message, typeof field === 'string' ? field : undefined)
    },
  }
}

/**
 * 把 transport 包成强类型的 `DevCompanyApi`：一个方法名对一次 `call`，回包按领域类型断言
 * （回包形状由宿主 `src/web/data-service.ts` 保证——那就是本仓的领域类型）。
 */
export function createDevCompanyApi(transport: DevCompanyTransport): DevCompanyApi {
  return {
    async listProducts(signal) {
      return (await transport.call('products.list', {}, signal)) as Product[]
    },
    async createProduct(input, signal) {
      return (await transport.call('products.create', input, signal)) as Product
    },
    async listProjects(filter, signal) {
      return (await transport.call('projects.list', filter ?? {}, signal)) as Project[]
    },
    async createProject(input, signal) {
      return (await transport.call('projects.create', input, signal)) as Project
    },
    async closeProject(projectId, signal) {
      return (await transport.call('projects.close', { project_id: projectId }, signal)) as Project
    },
    async listWorkitems(filter, signal) {
      return (await transport.call('workitems.list', filter ?? {}, signal)) as WorkItem[]
    },
    async getWorkitem(id, signal) {
      return (await transport.call('workitems.get', { id }, signal)) as WorkItem
    },
    async createWorkitem(input, signal) {
      return (await transport.call('workitems.create', input, signal)) as WorkItem
    },
    async updateWorkitem(input, signal) {
      return (await transport.call('workitems.update', input, signal)) as WorkItem
    },
    async submitWorkitem(input, signal) {
      return (await transport.call('workitems.submit', input, signal)) as WorkItem
    },
    async cancelWorkitem(id, reason, signal) {
      return (await transport.call(
        'workitems.cancel',
        { id, ...(reason === undefined ? {} : { reason }) },
        signal,
      )) as WorkItem
    },
    async listInbox(signal) {
      return (await transport.call('reviews.list', {}, signal)) as InboxSections
    },
    async decideReview(input, signal) {
      return (await transport.call('reviews.decide', input, signal)) as WorkItem
    },
    async uploadFile(input, signal) {
      return (await transport.call('files.upload', input, signal)) as WorkitemFile & { size: number }
    },
    async readFile(input, signal) {
      return (await transport.call('files.read', input, signal)) as ReadFileResult
    },
  }
}

/** 一步到位的工厂：把宿主 `ctx.connection.rpc` 包成面板用的 api（`apply` 里用它）。 */
export function createConnectionApi(rpc: ConnectionRpcLike): DevCompanyApi {
  return createDevCompanyApi(createRpcTransport(rpc))
}
