/**
 * 客户端的 Remote 数据层（方案 §4.1「读取全部走 Typert Remote」+ §4.8 的方法清单）。
 *
 * 三件事分开，且都可注入：
 * - `DevCompanyTransport`：只认 `call(method, args)`，本文件给了一份走宿主精确 Fetch 路由的
 *   HTTP 实现（`createHttpTransport`，路径与信封见 `src/web/rpc.ts`）；
 * - `DevCompanyApi`：按方案 §4.8 的方法名收成一组强类型函数（`createDevCompanyApi` 把 transport
 *   包成它）。**组件只认这一层**，测试注入 fake（见 `tests/client/fake-api.ts`），不碰 HTTP；
 * - `DevCompanyError`：把信封里的 `{ code, message, field }` 带成可读错误（界面错误条直接显示 message）。
 *
 * 写操作的 actor 不由客户端决定：宿主把 `from` 与 `decided_by` 固定写成 `human:web`
 * （见 `src/web/data-service.ts`），这里不传、也不该传。
 */
import type { Product, Project } from '../domain/product-project.js'
import type { WorkItem, WorkitemFile, WorkitemState } from '../domain/workitem.js'

export type { Product, Project, WorkItem, WorkitemFile, WorkitemState }

/** 数据通道的路径（相对应用 base）：宿主侧 `src/web/rpc.ts` 的 `WEB_RPC_PATH` 去掉前导 `/`。 */
export const WEB_RPC_ROUTE = 'api/dev-company/rpc'

/** Web 人身份（硬编码、不登录，方案 §4.1 / §5.3）——只用于展示，写操作的 actor 由宿主写死。 */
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

/** `workitems.create` 的入参（方案 §4.7 弹窗字段）。 */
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

/** 方案 §4.8 的 Remote 方法在客户端的强类型形态（组件只依赖这一层）。 */
export interface DevCompanyApi {
  listProducts(): Promise<Product[]>
  createProduct(input: CreateProductInput): Promise<Product>
  listProjects(filter?: ProjectListFilter): Promise<Project[]>
  createProject(input: CreateProjectInput): Promise<Project>
  closeProject(projectId: string): Promise<Project>
  listWorkitems(filter?: WorkitemListFilter): Promise<WorkItem[]>
  getWorkitem(id: string): Promise<WorkItem>
  createWorkitem(input: CreateWorkitemInput): Promise<WorkItem>
  updateWorkitem(input: UpdateWorkitemInput): Promise<WorkItem>
  submitWorkitem(input: SubmitWorkitemInput): Promise<WorkItem>
  cancelWorkitem(id: string, reason?: string): Promise<WorkItem>
  listInbox(): Promise<InboxSections>
  decideReview(input: DecideReviewInput): Promise<WorkItem>
  uploadFile(input: UploadFilePayload & { workitem_id: string }): Promise<WorkitemFile & { size: number }>
  readFile(input: { workitem_id: string; id: string }): Promise<ReadFileResult>
}

/** 低层通道：`method` 是宿主认领的方法名，`args` 是那个方法自己的入参对象。 */
export interface DevCompanyTransport {
  call(method: string, args: unknown): Promise<unknown>
}

/** 数据通道报错：`code` 是宿主透传的领域错误码（`not_found` / `invalid_argument` / …），`field` 指得出字段时才有。 */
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

/** 宿主信封（`src/web/rpc.ts`）：`{ ok: true, value }` 或 `{ ok: false, error }`。 */
interface EnvelopeShape {
  ok?: unknown
  value?: unknown
  error?: { code?: unknown; message?: unknown; field?: unknown }
}

function isEnvelope(value: unknown): value is EnvelopeShape {
  return value !== null && typeof value === 'object' && 'ok' in (value as Record<string, unknown>)
}

/** 把宿主回的信封读成返回值或 `DevCompanyError`（信封坏了按 `bad_envelope` 报）。 */
export function unwrapEnvelope(payload: unknown): unknown {
  if (!isEnvelope(payload)) {
    throw new DevCompanyError('bad_envelope', '数据通道回了无法识别的响应')
  }
  if (payload.ok === true) return payload.value
  const error = payload.error ?? {}
  const code = typeof error.code === 'string' ? error.code : 'unknown'
  const message =
    typeof error.message === 'string' && error.message.length > 0 ? error.message : '请求失败（' + code + '）'
  throw new DevCompanyError(code, message, typeof error.field === 'string' ? error.field : undefined)
}

/** `createHttpTransport` 的选项：`base` 返回应用 base（缺省 `document.baseURI`），`fetchImpl` 便于测试注入。 */
export interface HttpTransportOptions {
  base?: () => string
  fetchImpl?: typeof fetch
}

/**
 * 走宿主精确 Fetch 路由的 transport：`POST <base>api/dev-company/rpc`，body `{ method, args }`。
 *
 * 认证靠页面的同源 cookie（Connection 的浏览器栅栏），所以 `credentials: 'same-origin'` 必须带；
 * 只用 JSON（带字节的文件按 base64 走 JSON，不发 multipart）。
 */
export function createHttpTransport(options: HttpTransportOptions = {}): DevCompanyTransport {
  const resolveBase =
    options.base ??
    ((): string => (typeof document === 'undefined' ? 'http://localhost/' : document.baseURI))
  return {
    async call(method: string, args: unknown): Promise<unknown> {
      const fetchImpl = options.fetchImpl ?? globalThis.fetch
      if (typeof fetchImpl !== 'function') {
        throw new DevCompanyError('no_fetch', '当前环境没有 fetch，无法访问数据通道')
      }
      const url = new URL(WEB_RPC_ROUTE, resolveBase()).href
      let response: Response
      try {
        response = await fetchImpl(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify({ method, args }),
        })
      } catch (error) {
        throw new DevCompanyError('network', '数据通道不可达：' + errorMessage(error))
      }
      let payload: unknown
      try {
        payload = await response.json()
      } catch {
        throw new DevCompanyError(
          response.ok ? 'bad_envelope' : 'http_' + String(response.status),
          response.ok
            ? '数据通道回了非 JSON 响应'
            : '数据通道不可用（HTTP ' + String(response.status) + '）：插件的数据路由可能没挂载',
        )
      }
      return unwrapEnvelope(payload)
    },
  }
}

/**
 * 把 transport 包成强类型的 `DevCompanyApi`：一个方法名对一次 `call`，回包按领域类型断言
 * （回包形状由宿主 `src/web/data-service.ts` 保证——那就是本仓的领域类型）。
 */
export function createDevCompanyApi(transport: DevCompanyTransport): DevCompanyApi {
  return {
    async listProducts() {
      return (await transport.call('products.list', {})) as Product[]
    },
    async createProduct(input) {
      return (await transport.call('products.create', input)) as Product
    },
    async listProjects(filter) {
      return (await transport.call('projects.list', filter ?? {})) as Project[]
    },
    async createProject(input) {
      return (await transport.call('projects.create', input)) as Project
    },
    async closeProject(projectId) {
      return (await transport.call('projects.close', { project_id: projectId })) as Project
    },
    async listWorkitems(filter) {
      return (await transport.call('workitems.list', filter ?? {})) as WorkItem[]
    },
    async getWorkitem(id) {
      return (await transport.call('workitems.get', { id })) as WorkItem
    },
    async createWorkitem(input) {
      return (await transport.call('workitems.create', input)) as WorkItem
    },
    async updateWorkitem(input) {
      return (await transport.call('workitems.update', input)) as WorkItem
    },
    async submitWorkitem(input) {
      return (await transport.call('workitems.submit', input)) as WorkItem
    },
    async cancelWorkitem(id, reason) {
      return (await transport.call('workitems.cancel', {
        id,
        ...(reason === undefined ? {} : { reason }),
      })) as WorkItem
    },
    async listInbox() {
      return (await transport.call('reviews.list', {})) as InboxSections
    },
    async decideReview(input) {
      return (await transport.call('reviews.decide', input)) as WorkItem
    },
    async uploadFile(input) {
      return (await transport.call('files.upload', input)) as WorkitemFile & { size: number }
    },
    async readFile(input) {
      return (await transport.call('files.read', input)) as ReadFileResult
    },
  }
}

/** 一步到位的工厂：默认走 HTTP transport（插件 `apply` 里用它）。 */
export function createDefaultApi(options: HttpTransportOptions = {}): DevCompanyApi {
  return createDevCompanyApi(createHttpTransport(options))
}
