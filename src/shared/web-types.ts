/**
 * Web 管理面板的数据通道类型（宿主 Typert 服务与客户端共用一份；**只放类型，零运行时依赖**）。
 *
 * 放在 `src/shared/` 而不是 `src/web/` 或 `src/client/`：
 * - 宿主 Typert 服务的 `@Remote` 签名与返回值引用这里的类型，生成器要求 Remote 边界类型从包的
 *   **非根子路径导出**（`package.json` 的 `./types`），否则生成期就会报
 *   「Remote boundary type X must be exported from a public non-root type subpath」；
 * - 客户端 bundle 也 import 这里的类型（`import type`，擦除后无运行时引用），所以这个文件必须保持零依赖；
 * - 面板 UI 的领域类型（`Product` / `Project` / `WorkItem` …）直接 re-export 自 `src/domain/`，不抄第二份。
 *
 * 失败码（`dev-company/*`）在 `RemoteErrorDetailsMap` 上做声明合并：宿主 `DevCompanyRemoteService` 把这些
 * 领域错误折成 `RemoteError`，Gateway 原样编码上 wire，客户端读 `error.code` / `error.details.field`。
 */
import type { ProjectStatus, Product, Project } from '../domain/product-project.js'
import type { WorkItem, WorkitemFile, WorkitemState } from '../domain/workitem.js'

export type { Product, Project, ProjectStatus, WorkItem, WorkitemFile, WorkitemState }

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
  status?: ProjectStatus
}

/** `workitems.list` 的筛选（方案 §4.4 的 `to` / `state` 由客户端在列表上筛，这里保留服务端过滤能力）。 */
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

/** `files.upload` 的入参：工单 + 带字节的文件。 */
export interface UploadFileInput extends UploadFilePayload {
  workitem_id: string
}

/** `files.upload` 的回包：文件元数据 + 实际字节数。 */
export interface UploadFileResult extends WorkitemFile {
  size: number
}

/** `files.list` 的入参：工单 id。 */
export interface ListFilesInput {
  workitem_id: string
}

/** `files.read` 的入参：工单 + 文件 id。 */
export interface ReadFileInput {
  workitem_id: string
  id: string
}

/** `files.read` 的回包：元数据 + 实际字节数 + base64 内容。 */
export interface ReadFileResult extends WorkitemFile {
  size: number
  content_base64: string
}

/** `workitems.create` 的入参（方案 §4.7 弹窗字段；`from` 由宿主固定 `human:web`，不在入参里）。 */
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

/** `workitems.cancel` 的入参（`reason` 可省）。 */
export interface CancelWorkitemInput {
  id: string
  reason?: string
}

/** `reviews.decide` 的入参（`decided_by` 由宿主写死成 `human:web`，不在入参里）。 */
export interface DecideReviewInput {
  workitem_id: string
  decision: 'approve' | 'reject'
  reason?: string
  /** 通过时是否通知处理该工单的 agent 会话；缺省 true（飞书卡片/旧客户端走缺省），Web 弹窗显式传。 */
  notify_session?: boolean
}

/** 收件箱两个区块（方案 §4.6）：待审核 / 待我处理。 */
export interface InboxSections {
  /** 待审核：`requires_review` 且 `in_review`。 */
  await_review: WorkItem[]
  /** 待我处理：`to = human:web` 且 `state in (queued, working)`。 */
  to_me: WorkItem[]
}

/** 失败结果里的 `details` 形状：领域错误能定位到字段时带 `field`。 */
export interface DevCompanyFailureDetails {
  readonly field?: string
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** 入参 / 实体校验没过（`invalid_argument`）。 */
    'dev-company/invalid_argument': DevCompanyFailureDetails
    /** 非法状态迁移或当前状态下不允许这个动作（`invalid_transition`）。 */
    'dev-company/invalid_transition': DevCompanyFailureDetails
    /** 对象不存在（`not_found`）。 */
    'dev-company/not_found': DevCompanyFailureDetails
    /** 写冲突（`conflict`）。 */
    'dev-company/conflict': DevCompanyFailureDetails
    /** 所属项目已关闭，不能新建 WorkItem（`project_closed`）。 */
    'dev-company/project_closed': DevCompanyFailureDetails
    /** `blocked_by` 成环（`blocked_by_cycle`）。 */
    'dev-company/blocked_by_cycle': DevCompanyFailureDetails
    /** lease 不匹配（`lease_lost`）。 */
    'dev-company/lease_lost': DevCompanyFailureDetails
    /** 库里的行读不出来 / 不合法（`corrupt`）。 */
    'dev-company/corrupt': DevCompanyFailureDetails
  }
}
