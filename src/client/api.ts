/**
 * 客户端的 Remote 数据层（方案 §4.1 / §4.8 的方法清单）：走官方 **Typert Remote**。
 *
 * 三件事分开，且都可注入：
 * - `DevCompanyRemoteLike`：宿主 `ctx.remote.devCompany` 命名空间的结构子集（生成物 `lib/typert.remote-client.d.ts`
 *   把 `devCompany` 合并进 `TypertRemoteNamespaceMap`，`entry.tsx` 里 `$mount` 之后就可按类型调用）；
 *   每个方法返回 `{ ok: true, value } | { ok: false, error }`（**不是抛错**，见 `RemoteResult`）；
 * - `DevCompanyApi`：按方案 §4.8 的方法名收成一组「成功给值、失败抛 `DevCompanyError`」的强类型函数
 *   （`createRemoteApi` 把命名空间包成它）。**组件只认这一层**，测试注入 fake（见 `tests/client/fake-api.ts`）；
 * - `DevCompanyError`：把 Remote 失败折成可读错误（界面错误条直接显示 message）。宿主失败码带
 *   `dev-company/` 前缀（如 `dev-company/not_found`），这里去掉前缀还原成领域码（`not_found`），
 *   `details.field` 还原成 `field`；`gateway/cancelled` 折成 `aborted`（`useResource` 静默丢弃），
 *   其它 `gateway/*` 原样保留。
 *
 * 取消：每个方法最后一个可选参数是 `AbortSignal`，原样交给生成的 Remote 方法（Gateway 经 Connection 取消）；
 * `useResource` 切页 / 卸载时 abort 在途请求。被取消的调用折成 `aborted`，不挂错误条。
 *
 * 写操作的 actor 不由客户端决定：宿主把 `from` 与 `decided_by` 固定写成 `human:web`
 * （见 `src/web/data-service.ts`），这里不传、也不该传；`WEB_ACTOR` 只用于界面展示当前身份。
 */
import type {
  CancelWorkitemInput,
  CreateProductInput,
  CreateProjectInput,
  CreateWorkitemInput,
  DecideReviewInput,
  InboxSections,
  ListFilesInput,
  Product,
  Project,
  ProjectListFilter,
  ReadFileInput,
  ReadFileResult,
  SubmitWorkitemInput,
  UpdateWorkitemInput,
  UploadFileInput,
  UploadFilePayload,
  UploadFileResult,
  WorkItem,
  WorkitemFile,
  WorkitemListFilter,
  WorkitemState,
} from '../shared/web-types.js'

export type {
  CancelWorkitemInput,
  CreateProductInput,
  CreateProjectInput,
  CreateWorkitemInput,
  DecideReviewInput,
  InboxSections,
  ListFilesInput,
  Product,
  Project,
  ProjectListFilter,
  ReadFileInput,
  ReadFileResult,
  SubmitWorkitemInput,
  UpdateWorkitemInput,
  UploadFileInput,
  UploadFilePayload,
  UploadFileResult,
  WorkItem,
  WorkitemFile,
  WorkitemListFilter,
  WorkitemState,
}

/** Web 人身份（硬编码、不登录，方案 §4.1 / §5.3）——只用于展示；写操作的 actor 由宿主写死。 */
export const WEB_ACTOR = 'human:web'

/** Typert Remote 的失败对象（`RemoteError` 的结构子集）。 */
export interface RemoteFailureLike {
  readonly code: string
  readonly message: string
  readonly details?: unknown
}

/** Typert Remote 的调用结果（`RemoteResult` 的结构子集）：成功给 value、失败给 error，不抛错。 */
export type RemoteResultLike<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: RemoteFailureLike }

/**
 * 宿主 `ctx.remote.devCompany` 命名空间的结构子集（`@Remote` 方法签名，末尾可选 `AbortSignal`）。
 * 方法名与 `src/web/typert-service.ts` 的 `@Remote` 方法一一对应；测试用 fake 实现它。
 */
export interface DevCompanyRemoteLike {
  listProducts(signal?: AbortSignal): Promise<RemoteResultLike<Product[]>>
  createProduct(input: CreateProductInput, signal?: AbortSignal): Promise<RemoteResultLike<Product>>
  listProjects(filter: ProjectListFilter, signal?: AbortSignal): Promise<RemoteResultLike<Project[]>>
  createProject(input: CreateProjectInput, signal?: AbortSignal): Promise<RemoteResultLike<Project>>
  closeProject(projectId: string, signal?: AbortSignal): Promise<RemoteResultLike<Project>>
  listWorkitems(filter: WorkitemListFilter, signal?: AbortSignal): Promise<RemoteResultLike<WorkItem[]>>
  getWorkitem(id: string, signal?: AbortSignal): Promise<RemoteResultLike<WorkItem>>
  createWorkitem(input: CreateWorkitemInput, signal?: AbortSignal): Promise<RemoteResultLike<WorkItem>>
  updateWorkitem(input: UpdateWorkitemInput, signal?: AbortSignal): Promise<RemoteResultLike<WorkItem>>
  submitWorkitem(input: SubmitWorkitemInput, signal?: AbortSignal): Promise<RemoteResultLike<WorkItem>>
  cancelWorkitem(input: CancelWorkitemInput, signal?: AbortSignal): Promise<RemoteResultLike<WorkItem>>
  listInbox(signal?: AbortSignal): Promise<RemoteResultLike<InboxSections>>
  decideReview(input: DecideReviewInput, signal?: AbortSignal): Promise<RemoteResultLike<WorkItem>>
  listFiles(input: ListFilesInput, signal?: AbortSignal): Promise<RemoteResultLike<WorkitemFile[]>>
  uploadFile(input: UploadFileInput, signal?: AbortSignal): Promise<RemoteResultLike<UploadFileResult>>
  readFile(input: ReadFileInput, signal?: AbortSignal): Promise<RemoteResultLike<ReadFileResult>>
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
  listFiles(input: ListFilesInput, signal?: AbortSignal): Promise<WorkitemFile[]>
  uploadFile(input: UploadFileInput, signal?: AbortSignal): Promise<UploadFileResult>
  readFile(input: ReadFileInput, signal?: AbortSignal): Promise<ReadFileResult>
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

/** 宿主 `RemoteError` 失败码的包前缀（`src/web/typert-service.ts` 的 `toRemoteError` 用同一前缀）。 */
const REMOTE_ERROR_PREFIX = 'dev-company/'

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError'
}

/**
 * 把 Typert Remote 的失败对象折成 `DevCompanyError`：去掉 `dev-company/` 前缀还原领域码、
 * `details.field` 还原成 `field`；`gateway/cancelled` 折成 `aborted`；其它 `gateway/*` 原样保留。
 * @param failure Remote 结果里的 `error`。
 * @returns 可显示、可分支的 `DevCompanyError`。
 */
export function devCompanyErrorOf(failure: RemoteFailureLike): DevCompanyError {
  const rawCode = typeof failure.code === 'string' && failure.code.length > 0 ? failure.code : 'unknown'
  const message =
    typeof failure.message === 'string' && failure.message.length > 0
      ? failure.message
      : '请求失败（' + rawCode + '）'
  if (rawCode === 'gateway/cancelled') return new DevCompanyError('aborted', message)
  const code = rawCode.startsWith(REMOTE_ERROR_PREFIX) ? rawCode.slice(REMOTE_ERROR_PREFIX.length) : rawCode
  const details = failure.details
  const field =
    details !== null && typeof details === 'object'
      ? (details as { field?: unknown }).field
      : undefined
  return new DevCompanyError(code, message, typeof field === 'string' ? field : undefined)
}

/** 一次 Remote 调用 → 领域值 / 抛 `DevCompanyError`（取消 / 传输失败 / 结果形状不对都各自折码）。 */
async function callRemote<T>(
  method: string,
  invoke: () => Promise<RemoteResultLike<T>>,
  signal: AbortSignal | undefined,
): Promise<T> {
  let result: RemoteResultLike<T>
  try {
    result = await invoke()
  } catch (error) {
    if (signal?.aborted === true || isAbortError(error)) {
      throw new DevCompanyError('aborted', '请求已取消：' + method)
    }
    throw new DevCompanyError('network', '数据通道不可达：' + errorMessage(error))
  }
  if (result === null || typeof result !== 'object' || typeof (result as { ok?: unknown }).ok !== 'boolean') {
    throw new DevCompanyError('bad_result', '数据通道回了无法识别的结果')
  }
  if (result.ok) return result.value
  if (signal?.aborted === true) {
    throw new DevCompanyError('aborted', '请求已取消：' + method)
  }
  throw devCompanyErrorOf(result.error)
}

/**
 * 把 `ctx.remote.devCompany` 命名空间包成面板用的 `DevCompanyApi`（`apply` 里 `$mount` 之后用它）。
 * 十六个方法一一对应 `@Remote` 方法：`listProjects` / `listWorkitems` 的筛选缺省补成 `{}`（wire 字段必填），
 * `cancelWorkitem` 把 `(id, reason?)` 收成入参对象。
 * @param remote `ctx.remote.devCompany`（或测试 fake）。
 * @returns 成功给值、失败抛 `DevCompanyError` 的 `DevCompanyApi`。
 */
export function createRemoteApi(remote: DevCompanyRemoteLike): DevCompanyApi {
  return {
    listProducts(signal) {
      return callRemote('listProducts', () => remote.listProducts(signal), signal)
    },
    createProduct(input, signal) {
      return callRemote('createProduct', () => remote.createProduct(input, signal), signal)
    },
    listProjects(filter, signal) {
      return callRemote('listProjects', () => remote.listProjects(filter ?? {}, signal), signal)
    },
    createProject(input, signal) {
      return callRemote('createProject', () => remote.createProject(input, signal), signal)
    },
    closeProject(projectId, signal) {
      return callRemote('closeProject', () => remote.closeProject(projectId, signal), signal)
    },
    listWorkitems(filter, signal) {
      return callRemote('listWorkitems', () => remote.listWorkitems(filter ?? {}, signal), signal)
    },
    getWorkitem(id, signal) {
      return callRemote('getWorkitem', () => remote.getWorkitem(id, signal), signal)
    },
    createWorkitem(input, signal) {
      return callRemote('createWorkitem', () => remote.createWorkitem(input, signal), signal)
    },
    updateWorkitem(input, signal) {
      return callRemote('updateWorkitem', () => remote.updateWorkitem(input, signal), signal)
    },
    submitWorkitem(input, signal) {
      return callRemote('submitWorkitem', () => remote.submitWorkitem(input, signal), signal)
    },
    cancelWorkitem(id, reason, signal) {
      const input: CancelWorkitemInput = { id, ...(reason === undefined ? {} : { reason }) }
      return callRemote('cancelWorkitem', () => remote.cancelWorkitem(input, signal), signal)
    },
    listInbox(signal) {
      return callRemote('listInbox', () => remote.listInbox(signal), signal)
    },
    decideReview(input, signal) {
      return callRemote('decideReview', () => remote.decideReview(input, signal), signal)
    },
    listFiles(input, signal) {
      return callRemote('listFiles', () => remote.listFiles(input, signal), signal)
    },
    uploadFile(input, signal) {
      return callRemote('uploadFile', () => remote.uploadFile(input, signal), signal)
    },
    readFile(input, signal) {
      return callRemote('readFile', () => remote.readFile(input, signal), signal)
    },
  }
}
