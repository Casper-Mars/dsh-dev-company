/**
 * 客户端的 Remote 数据层（方案 §4.1 / §4.8 的方法清单）：走官方 **Typert Remote**。
 *
 * 三件事分开，且都可注入：
 * - `DevCompanyRemoteNamespace`：**生成的命名空间类型**（`lib/typert.remote-client.d.ts` 把 `devCompany` 合并进
 *   `TypertRemoteNamespaceMap`）——不手写结构子集，参数个数 / 类型由 tsc 核；每个方法返回
 *   `{ ok: true, value } | { ok: false, error }`（**不是抛错**，见 `RemoteResult`）；
 * - `DevCompanyApi`：按方案 §4.8 的方法名收成一组「成功给值、失败抛 `DevCompanyError`」的强类型函数
 *   （`createRemoteApi` 把命名空间包成它）。**组件只认这一层**，测试注入 fake（见 `tests/client/fake-api.ts`）；
 * - `DevCompanyError`：把 Remote 失败折成可读错误（界面错误条直接显示 message）。宿主失败码带
 *   `dev-company/` 前缀（如 `dev-company/not_found`），这里去掉前缀还原成领域码（`not_found`），
 *   `details.field` 还原成 `field`；`gateway/cancelled` 折成 `aborted`（`useResource` 静默丢弃），
 *   其它 `gateway/*` 原样保留。
 *
 * 取消：`DevCompanyApi` 每个方法最后一个可选参数是 `AbortSignal`，但**不传给 Remote 方法**——Gateway 的
 * client 端按实参个数校验（`values.length` 必须等于 descriptor 的 `parameters.length`，只有 Host 方法声明了
 * 末位保留的 `signal: AbortSignal` 才允许 N+1 个），本包十六个 `@Remote` 都没有 `signal` 参数，多塞一个实参
 * （哪怕是 `undefined`）会被拒成 `N argument(s)`。所以 signal 只做**本地丢弃判断**：调用前已 abort 就不发请求，
 * 结果回来时已 abort 就丢掉（折 `aborted`）——`useResource` 切页 / 卸载后不进 error 的语义照旧，只是不做跨线取消。
 *
 * 写操作的 actor 不由客户端决定：宿主把 `from` 与 `decided_by` 固定写成 `human:web`
 * （见 `src/web/data-service.ts`），这里不传、也不该传；`WEB_ACTOR` 只用于界面展示当前身份。
 */
import type { TypertRemoteNamespaceMap } from '@deepseek-ai/dsh-typert-protocol'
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
 * 宿主 `ctx.remote.devCompany` 命名空间的**生成类型**（`lib/typert.remote-client.d.ts` 的声明合并
 * `TypertRemoteNamespaceMap['devCompany']`）：十六个方法各按 Host `@Remote` 签名给出业务参数与
 * `RemoteResult<T>` 返回。**不手写结构子集**——参数个数 / 类型错了 tsc 直接红（比如多传一个 `AbortSignal`
 * 就会被编译期拦下，那在 Gateway 那儿也会因实参个数不符被拒）。
 */
export type DevCompanyRemoteNamespace = TypertRemoteNamespaceMap['devCompany']

/**
 * 方案 §4.8 的方法在客户端的强类型形态（组件只依赖这一层）。
 *
 * 每个方法的最后一个可选参数都是 `AbortSignal`：装载类方法由 `useResource` 传入（切页 / 卸载后结果本地丢弃），
 * 写操作一般不带。**signal 只做本地丢弃，不传给 Remote 方法**（见文件头「取消」段：多传实参会被 Gateway 的
 * client 端按个数校验拒掉）。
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

/** 读一次 signal 的中止状态（单独函数：不让 TS 把第一次判断的 `aborted` 窄化成常量——await 期间它可以变 true）。 */
function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true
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

/** 一次 Remote 调用（**只传业务参数**，不传 signal）→ 领域值 / 抛 `DevCompanyError`；取消只做本地丢弃。 */
async function callRemote<T>(
  method: string,
  invoke: () => Promise<RemoteResultLike<T>>,
  signal: AbortSignal | undefined,
): Promise<T> {
  // 取消是**本地丢弃**（不传给 Remote 方法）：调用前已 abort 就不发请求（信号语义提前到最前面）
  if (isAborted(signal)) {
    throw new DevCompanyError('aborted', '请求已取消：' + method)
  }
  let result: RemoteResultLike<T>
  try {
    result = await invoke()
  } catch (error) {
    if (isAborted(signal) || isAbortError(error)) {
      throw new DevCompanyError('aborted', '请求已取消：' + method)
    }
    throw new DevCompanyError('network', '数据通道不可达：' + errorMessage(error))
  }
  if (result === null || typeof result !== 'object' || typeof (result as { ok?: unknown }).ok !== 'boolean') {
    throw new DevCompanyError('bad_result', '数据通道回了无法识别的结果')
  }
  // 结果回来时 signal 已被 abort（切页 / 卸载 / 被新请求顶掉）：本地丢弃，按取消算，不把结果交给页面
  if (isAborted(signal)) {
    throw new DevCompanyError('aborted', '请求已取消：' + method)
  }
  if (result.ok) return result.value
  throw devCompanyErrorOf(result.error)
}

/**
 * 把 `ctx.remote.devCompany` 命名空间包成面板用的 `DevCompanyApi`（`apply` 里 `$mount` 之后用它）。
 * 十六个方法一一对应 `@Remote` 方法：`listProjects` / `listWorkitems` 的筛选缺省补成 `{}`（wire 字段必填），
 * `cancelWorkitem` 把 `(id, reason?)` 收成入参对象。
 * @param remote `ctx.remote.devCompany`（或测试 fake）。
 * @returns 成功给值、失败抛 `DevCompanyError` 的 `DevCompanyApi`。
 */
/**
 * 把 `ctx.remote.devCompany` 命名空间（生成类型）包成面板用的 `DevCompanyApi`（`apply` 里 `$mount` 之后用它）。
 * 十六个方法一一对应 `@Remote` 方法，**只传业务参数**（不传 `AbortSignal`，也不传 `undefined` 占位——Gateway 的
 * client 端按实参个数校验，多一个就被拒）：`listProjects` / `listWorkitems` 的筛选缺省补成 `{}`（wire 字段必填），
 * `cancelWorkitem` 把 `(id, reason?)` 收成入参对象；`AbortSignal` 只交给 `callRemote` 做本地丢弃判断。
 * @param remote `ctx.remote.devCompany`（或测试 fake，同样按生成的 descriptors 校验实参个数）。
 * @returns 成功给值、失败抛 `DevCompanyError` 的 `DevCompanyApi`。
 */
export function createRemoteApi(remote: DevCompanyRemoteNamespace): DevCompanyApi {
  return {
    listProducts(signal) {
      return callRemote<Product[]>('listProducts', () => remote.listProducts(), signal)
    },
    createProduct(input, signal) {
      return callRemote<Product>('createProduct', () => remote.createProduct(input), signal)
    },
    listProjects(filter, signal) {
      return callRemote<Project[]>('listProjects', () => remote.listProjects(filter ?? {}), signal)
    },
    createProject(input, signal) {
      return callRemote<Project>('createProject', () => remote.createProject(input), signal)
    },
    closeProject(projectId, signal) {
      return callRemote<Project>('closeProject', () => remote.closeProject(projectId), signal)
    },
    listWorkitems(filter, signal) {
      return callRemote<WorkItem[]>('listWorkitems', () => remote.listWorkitems(filter ?? {}), signal)
    },
    getWorkitem(id, signal) {
      return callRemote<WorkItem>('getWorkitem', () => remote.getWorkitem(id), signal)
    },
    createWorkitem(input, signal) {
      return callRemote<WorkItem>('createWorkitem', () => remote.createWorkitem(input), signal)
    },
    updateWorkitem(input, signal) {
      return callRemote<WorkItem>('updateWorkitem', () => remote.updateWorkitem(input), signal)
    },
    submitWorkitem(input, signal) {
      return callRemote<WorkItem>('submitWorkitem', () => remote.submitWorkitem(input), signal)
    },
    cancelWorkitem(id, reason, signal) {
      const input: CancelWorkitemInput = { id, ...(reason === undefined ? {} : { reason }) }
      return callRemote<WorkItem>('cancelWorkitem', () => remote.cancelWorkitem(input), signal)
    },
    listInbox(signal) {
      return callRemote<InboxSections>('listInbox', () => remote.listInbox(), signal)
    },
    decideReview(input, signal) {
      return callRemote<WorkItem>('decideReview', () => remote.decideReview(input), signal)
    },
    listFiles(input, signal) {
      return callRemote<WorkitemFile[]>('listFiles', () => remote.listFiles(input), signal)
    },
    uploadFile(input, signal) {
      return callRemote<UploadFileResult>('uploadFile', () => remote.uploadFile(input), signal)
    },
    readFile(input, signal) {
      return callRemote<ReadFileResult>('readFile', () => remote.readFile(input), signal)
    },
  }
}
