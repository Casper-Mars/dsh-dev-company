/**
 * Web 管理面板的 **Host Typert Remote 服务**（方案 §4.1 的官方口径：Typert Remote）。
 *
 * 形态对齐官方 DSH Web App 的业务 API：
 * - 继承 `TypertRemoteService`，构造时把 Cordis 服务 key 与 wire namespace 显式绑定
 *   （`super(ctx, 'devCompanyRemote', { namespace: 'devCompany' })`，见 `@deepseek-ai/dsh-typert-protocol`）；
 * - 十六个方法用 `@Remote` 标注（products / projects / workitems / reviews / files，对应方案 §4.8 的方法名）；
 *   生成的 Client 表面是 `ctx.remote.devCompany.<method>()`；
 * - 方法体是薄壳：真业务全在 `src/web/data-service.ts` 的 `DevCompanyDataService.call`（写路径走既有导出，
 *   `from` / `decided_by` 固定 `human:web`），这里只做 **错误折算**；
 * - 领域错误（`WorkitemError` / `ProductProjectError` / `FileError`）折成 `RemoteError`
 *   （码带 `dev-company/` 前缀、`details.field` 带字段定位、message 原样）；**非领域错误一律折
 *   `gateway/internal` + 固定文案**，真实错误只 `console.warn`（不把绝对路径 / 栈 / 内部消息回给浏览器）。
 *
 * 鉴权 / 信任 / 取消 / 信封全部归宿主：Connection 的 `/api` 信任栅栏 + Typert Gateway 的
 * `ctx.remoteAccess` 访问控制（非 owner Peer 由 Gateway 判，本模块不再自开一条无鉴权的路）。
 *
 * 装配（归 dev09，本卡不动 `src/plugin.ts` / `src/index.ts` / `cordis.patch.yml`）：
 * `ctx.plugin(DevCompanyRemoteService, deps)`——`deps` 就是 `DevCompanyDataServiceDeps`
 * （`db` / `runtime` / `reviewDecider` / 可选 `files` / 时钟与 id 生成器；与任务、调度共用同一份实例）；
 * 包 manifest 的 `./typert` 导出 + 宿主组合里的 `@deepseek-ai/dsh-typert-loader` 负责把生成的严格描述符
 * 注册进 `ctx.typert`（loader 不在默认 web 组合里时要显式加一行，见交付说明）。
 */
import type { Context } from '@deepseek-ai/cordis'
import { Remote, RemoteError, TypertRemoteService, type RemoteErrorCode } from '@deepseek-ai/dsh-typert-protocol'
import { createDevCompanyDataService, type DevCompanyDataService, type DevCompanyDataServiceDeps } from './data-service.js'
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
  UploadFileResult,
  WorkItem,
  WorkitemFile,
  WorkitemListFilter,
} from '../shared/web-types.js'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** 本包挂到宿主 Context 上的 Typert Remote 服务（Cordis 服务 key `devCompanyRemote`）。 */
    devCompanyRemote: DevCompanyRemoteService
  }
}

/** 生成的客户端命名空间：`ctx.remote.devCompany.<method>()`。 */
export const DEV_COMPANY_REMOTE_NAMESPACE = 'devCompany'

/**
 * Cordis 服务 key（与 `ctx.devCompanyRemote` 同名；namespace 默认取它，这里显式写成 `devCompany`）。
 *
 * 名字与接线栈的 `DEV_COMPANY_STACK_KEY`（`devCompany`，`src/wiring.ts`）区分开：一个是数据通道的
 * Remote 服务，一个是整条链路的接线栈，别混成同一个服务。
 */
export const DEV_COMPANY_REMOTE_KEY = 'devCompanyRemote'

/** 领域错误码 → Remote 失败码的前缀（避免与宿主别的包的失败码撞）。 */
const REMOTE_ERROR_PREFIX = 'dev-company/'

/** 本服务认识的领域错误码（`WorkitemError` / `ProductProjectError` / `FileError` 的并集）。 */
const DOMAIN_ERROR_CODES: readonly string[] = [
  'invalid_argument',
  'invalid_transition',
  'not_found',
  'conflict',
  'project_closed',
  'blocked_by_cycle',
  'lease_lost',
  'corrupt',
]

/**
 * 把任意抛错折成 `RemoteError`：带领域 `code` 的对象原样透传（码加 `dev-company/` 前缀、
 * `field` 放 `details.field`）；其余折 `gateway/internal` + 固定文案，细节只落 `console.warn`。
 * @param error 数据服务 / 工具层抛出的值。
 * @returns 可交给 Gateway 编码上 wire 的 `RemoteError`。
 */
export function toRemoteError(error: unknown): RemoteError {
  if (error !== null && typeof error === 'object') {
    const record = error as { code?: unknown; field?: unknown; message?: unknown }
    if (typeof record.code === 'string' && DOMAIN_ERROR_CODES.includes(record.code)) {
      const code = (REMOTE_ERROR_PREFIX + record.code) as RemoteErrorCode
      const message =
        typeof record.message === 'string' && record.message.length > 0
          ? record.message
          : '请求失败（' + record.code + '）'
      const details = typeof record.field === 'string' ? { field: record.field } : {}
      return new RemoteError(code, message, details as never, { cause: error })
    }
  }
  console.warn('[dsh-dev-company] remote 方法内部错误：', error)
  return new RemoteError('gateway/internal', '内部错误：请求未完成', {})
}

/**
 * 数据通道的 Typert Remote 服务：十六个 `@Remote` 方法薄壳套在 `DevCompanyDataService` 上。
 *
 * 方法按方案 §4.8 分组排列；每个方法只做「调数据服务 → 把抛错折成 RemoteError」，
 * 参数与返回值类型在 `src/shared/web-types.ts`（同时是生成器要求的 Remote 边界类型出口 `./types`）。
 */
export class DevCompanyRemoteService extends TypertRemoteService {
  private readonly data: DevCompanyDataService

  /**
   * 建数据服务并注册 Remote 服务。
   * @param ctx 宿主 Context（Cordis 服务挂到它上面）。
   * @param deps 数据服务依赖（`db` / `runtime` / `reviewDecider` / 可选 `files` / 时钟与 id 生成器）。
   */
  constructor(ctx: Context, deps: DevCompanyDataServiceDeps) {
    // 生成器要求 super() 的第二、三个参数是**字面量**（service key 与 namespace 都要能静态读出），
    // 所以这里写死字符串，下面的常量只给别处（装配 / 测试）引用，别拿常量替换这两个字面量。
    super(ctx, 'devCompanyRemote', { namespace: 'devCompany' })
    this.data = createDevCompanyDataService(deps)
  }

  /**
   * 产品列表（新建倒序）。
   * @returns 全部产品。
   */
  @Remote
  listProducts(): Promise<Product[]> {
    return this.invoke<Product[]>('products.list', {})
  }

  /**
   * 新建产品。
   * @param input product_id / name / git_url / 可选 description、license。
   * @returns 落库后的产品。
   */
  @Remote
  createProduct(input: CreateProductInput): Promise<Product> {
    return this.invoke<Product>('products.create', input)
  }

  /**
   * 项目列表（新建倒序；可按产品与状态过滤）。
   * @param filter product_id / status 可省。
   * @returns 命中的项目。
   */
  @Remote
  listProjects(filter: ProjectListFilter): Promise<Project[]> {
    return this.invoke<Project[]>('projects.list', filter)
  }

  /**
   * 新建项目（project_id 与 seq_no 由写入入口分配）。
   * @param input product_id / name / 可选 context_md。
   * @returns 落库后的项目。
   */
  @Remote
  createProject(input: CreateProjectInput): Promise<Project> {
    return this.invoke<Project>('projects.create', input)
  }

  /**
   * 关闭项目（open → closed，终态，无重开）。
   * @param projectId 要关的项目 id。
   * @returns 关闭后的项目。
   */
  @Remote
  closeProject(projectId: string): Promise<Project> {
    return this.invoke<Project>('projects.close', { project_id: projectId })
  }

  /**
   * WorkItem 列表（created_at 升序 FIFO；可按项目 / 状态 / to / limit 过滤）。
   * @param filter 过滤条件，字段都可省。
   * @returns 命中的 WorkItem。
   */
  @Remote
  listWorkitems(filter: WorkitemListFilter): Promise<WorkItem[]> {
    return this.invoke<WorkItem[]>('workitems.list', filter)
  }

  /**
   * 读一颗 WorkItem。
   * @param id WorkItem id。
   * @returns WorkItem；不存在报 `dev-company/not_found`。
   */
  @Remote
  getWorkitem(id: string): Promise<WorkItem> {
    return this.invoke<WorkItem>('workitems.get', { id })
  }

  /**
   * 新建 WorkItem（`from` 由宿主固定 `human:web`；可带输入文件字节）。
   * @param input 弹窗字段 + 可选 input_files。
   * @returns 落库后的 WorkItem。
   */
  @Remote
  createWorkitem(input: CreateWorkitemInput): Promise<WorkItem> {
    return this.invoke<WorkItem>('workitems.create', input)
  }

  /**
   * 改 WorkItem 的可改字段（含 blocked_by 整份替换）。
   * @param input id + 要改的字段。
   * @returns 改后的 WorkItem。
   */
  @Remote
  updateWorkitem(input: UpdateWorkitemInput): Promise<WorkItem> {
    return this.invoke<WorkItem>('workitems.update', input)
  }

  /**
   * 提交输出（人承接可从 queued / working 提交；可带输出文件字节）。
   * @param input id / output_content / 可选 output_files。
   * @returns 提交后的 WorkItem。
   */
  @Remote
  submitWorkitem(input: SubmitWorkitemInput): Promise<WorkItem> {
    return this.invoke<WorkItem>('workitems.submit', input)
  }

  /**
   * 取消 WorkItem（queued / working）。
   * @param input id + 可选 reason。
   * @returns 取消后的 WorkItem。
   */
  @Remote
  cancelWorkitem(input: CancelWorkitemInput): Promise<WorkItem> {
    return this.invoke<WorkItem>('workitems.cancel', input)
  }

  /**
   * 收件箱两个派生区块（待审核 / 待我处理）。
   * @returns 两个区块的 WorkItem 列表。
   */
  @Remote
  listInbox(): Promise<InboxSections> {
    return this.invoke<InboxSections>('reviews.list', {})
  }

  /**
   * 审核决定（通过 / 驳回；`decided_by` 由宿主固定 `human:web`，驳回 reason 必填）。
   * @param input workitem_id / decision / 可选 reason。
   * @returns 决定后的 WorkItem。
   */
  @Remote
  decideReview(input: DecideReviewInput): Promise<WorkItem> {
    return this.invoke<WorkItem>('reviews.decide', input)
  }

  /**
   * 列一颗 WorkItem 的文件元数据。
   * @param input workitem_id。
   * @returns 文件元数据列表。
   */
  @Remote
  listFiles(input: ListFilesInput): Promise<WorkitemFile[]> {
    return this.invoke<WorkitemFile[]>('files.list', input)
  }

  /**
   * 上传一个文件（字节落盘 + 元数据入库）。
   * @param input 工单 + 路径 + base64 内容（title / kind 可省）。
   * @returns 文件元数据 + 字节数。
   */
  @Remote
  uploadFile(input: UploadFileInput): Promise<UploadFileResult> {
    return this.invoke<UploadFileResult>('files.upload', input)
  }

  /**
   * 读一个文件（元数据 + base64 内容）。
   * @param input 工单 + 文件 id。
   * @returns 文件元数据、字节数与 base64 内容。
   */
  @Remote
  readFile(input: ReadFileInput): Promise<ReadFileResult> {
    return this.invoke<ReadFileResult>('files.read', input)
  }

  /**
   * 统一的「调数据服务 + 错误折算」。
   * @param method 数据服务认领的方法名（`products.list` 等）。
   * @param args 该方法的入参对象。
   * @returns 数据服务的返回值。
   */
  private async invoke<T>(method: string, args: unknown): Promise<T> {
    try {
      return (await this.data.call(method, args)) as T
    } catch (error) {
      throw toRemoteError(error)
    }
  }
}
