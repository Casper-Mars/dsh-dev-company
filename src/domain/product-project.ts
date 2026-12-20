/**
 * 产品 / 项目领域模型：实体类型、项目状态机、入参校验与错误模型。
 *
 * 字段与约束照 `docs/tech-design-workitem-v1.6.md` 第六节与 `src/store/schema.ts`：
 * - `products`：`product_id`（主键）、`name`、`git_url`、`description?`、`license?`、`create_time` / `update_time`；
 * - `projects`：`project_id`（主键）、`product_id`（外键 → products）、`seq_no`（同一产品下从 1 起连续）、
 *   `name`、`context_md`、`status`（`open` / `closed`）、`create_time` / `update_time`、`closed_at`。
 *
 * 方案没规定、这一层也不做的事（别替方案收紧）：
 * - 不给 `name` / `git_url` / `description` / `license` / `context_md` 加长度上限（方案 §4.2 只写了 `product_id` 的格式）；
 * - 不校验 `git_url` 的 URL 形态（方案没规定，只要求必填非空——与平台原实现的 `name` / `git_url` 必填一致）；
 * - 关项目不读也不改该项目下的 WorkItem（方案 §4.3 只有「关闭项目（open → closed）」，没有平台原实现那个
 *   `force` 取消活动任务的语义）。
 *
 * 报错一律 `ProductProjectError`：`code` + `field` + 带字段名与收到值的 `message`，形状与 `WorkitemError`
 * 一致；不把两个实体并进 `WorkitemError`，是因为它已随 dev02 合入、测试按 `instanceof WorkitemError`
 * 断言，改父类属于跨卡重构。code 取值同口径，接线层按 `code` + `field` 分支即可。
 *
 * **校验器与报错措辞不在这里重写**：文本校验走 `validation.ts` 的 `requireText` / `optionalText`
 * （传 `invalid` 换成本模块的错误类），`describeValue` 与状态迁移失败的措辞走 `error-text.ts`——
 * 两处都与 WorkItem 共用同一份实现。
 */
import { describeValue, transitionFailure } from './error-text.js'
import { optionalText, requireText, type TextValidationOptions } from './validation.js'

/** `product_id` 的格式（方案 §4.2）：字母开头，字母 / 数字 / 下划线 / 连字符，最长 32 个字符。 */
export const PRODUCT_ID_PATTERN = /^[A-Za-z][A-Za-z0-9_-]{0,31}$/

/** 一条产品（`products` 表一行）。 */
export interface Product {
  product_id: string
  name: string
  git_url: string
  /** 可选：没填就是 `null`（库里可空列）。 */
  description: string | null
  /** 可选：没填就是 `null`。 */
  license: string | null
  create_time: string
  update_time: string
}

/** 项目状态（`projects.status` 的 CHECK 就是这两个值）。 */
export const PROJECT_STATUSES = ['open', 'closed'] as const

/** 一个项目状态取值。 */
export type ProjectStatus = (typeof PROJECT_STATUSES)[number]

/** 一个项目（`projects` 表一行）。 */
export interface Project {
  project_id: string
  product_id: string
  /** 同一产品下从 1 起连续分配（表上有 UNIQUE(product_id, seq_no) 与 CHECK(seq_no >= 1) 兜底）。 */
  seq_no: number
  name: string
  context_md: string
  status: ProjectStatus
  create_time: string
  update_time: string
  /** 关闭时间；`open` 时是 `null`。 */
  closed_at: string | null
}

/**
 * 项目的状态迁移：只有 `open → closed`（方案 §4.3 只列「关闭项目」），`closed` 是终态。
 * 方案没有「重开项目」（平台原实现的重开项目不在本设计里）：别顺手加边。
 */
export const PROJECT_TRANSITIONS: Readonly<Record<ProjectStatus, readonly ProjectStatus[]>> = {
  open: ['closed'],
  closed: [],
}

/** 收到的值是不是两个状态之一。 */
export function isProjectStatus(value: unknown): value is ProjectStatus {
  return typeof value === 'string' && (PROJECT_STATUSES as readonly string[]).includes(value)
}

/** `from` → `to` 有没有合法的迁移边。 */
export function canTransitionProject(from: ProjectStatus, to: ProjectStatus): boolean {
  return PROJECT_TRANSITIONS[from].includes(to)
}

/**
 * 校验一次项目状态迁移：非法时抛 `ProductProjectError('invalid_transition')`，
 * 消息里带当前状态、目标状态与允许的迁移；终态单独说「没有可用的迁移」。
 */
export function assertProjectTransition(from: ProjectStatus, to: ProjectStatus, projectId?: string): void {
  if (canTransitionProject(from, to)) return
  // 措辞与工单状态机共用（`error-text.ts`）：实体名词 + 字段名传进去，文案只有一份
  const failure = transitionFailure({
    noun: '项目',
    id: projectId,
    field: 'status',
    from,
    to,
    allowed: PROJECT_TRANSITIONS[from],
  })
  throw new ProductProjectError('invalid_transition', failure.message, failure.field)
}

/**
 * 项目业务 id 的拼接规则：`<product_id>-<seq_no>`。
 *
 * 照平台原实现（它的 `CreateProject` 用同一个拼法）：方案 §4.3 的弹窗只收
 * `name` / `context_md`，`project_id` 不由用户填，所以由工具按 seq_no 拼出来，读一眼就知是哪个产品的第几个。
 */
export function projectIdOf(productId: string, seqNo: number): string {
  return productId + '-' + seqNo
}

/** 错误码：与 `WorkitemError` 同口径，缺 `blocked_by_cycle`（产品 / 项目没有依赖图）。 */
export type ProductProjectErrorCode =
  | 'invalid_argument'
  | 'invalid_transition'
  | 'not_found'
  | 'conflict'
  | 'corrupt'

/**
 * 产品 / 项目的领域错误：`code` 给程序分支，`field` 指出是哪个入参 / 字段，`message` 里也带字段名与收到的值。
 */
export class ProductProjectError extends Error {
  readonly code: ProductProjectErrorCode
  readonly field: string | undefined

  constructor(code: ProductProjectErrorCode, message: string, field?: string) {
    super(message)
    this.name = 'ProductProjectError'
    this.code = code
    this.field = field
  }
}

/**
 * 本模块的报错工厂：`invalid_argument` + `ProductProjectError`。
 * 文案由共享 helper 生成（`validation.ts` 的 `requireText` / `optionalText`），这里只决定错误类型。
 */
function invalidArgument(field: string, message: string): ProductProjectError {
  return new ProductProjectError('invalid_argument', message, field)
}

/** 共享 helper 的两个选项：文本一律去首尾空白，报错换成 `ProductProjectError`。 */
const REQUIRED_TEXT: TextValidationOptions = { trim: true, invalid: invalidArgument }
const OPTIONAL_TEXT: TextValidationOptions = { invalid: invalidArgument }

/**
 * `product_id`：必填 + 格式（方案 §4.2：字母开头，`[A-Za-z][A-Za-z0-9_-]{0,31}`）。
 * 去首尾空白后校验，返回去空白后的值。
 */
export function validateProductId(value: unknown): string {
  const productId = requireText(value, 'product_id', REQUIRED_TEXT)
  if (!PRODUCT_ID_PATTERN.test(productId)) {
    throw invalidArgument(
      'product_id',
      'product_id 必须匹配 ^[A-Za-z][A-Za-z0-9_-]{0,31}$（字母开头，字母 / 数字 / 下划线 / 连字符，最长 32 个字符；' +
        '收到 ' +
        describeValue(productId) +
        '）',
    )
  }
  return productId
}

/** `product_create` 入参（未校验）。 */
export interface ProductCreateInput {
  product_id?: unknown
  name?: unknown
  git_url?: unknown
  description?: unknown
  license?: unknown
}

/** 校验过的 `product_create` 入参：`description` / `license` 没带是 `undefined`（落库为 NULL）。 */
export interface ProductCreateValues {
  product_id: string
  name: string
  git_url: string
  description: string | undefined
  license: string | undefined
}

/** 产品创建的校验：`product_id` / `name` / `git_url` 必填（后两个与 store 的 NOT NULL 及平台原实现一致），另两个可选。 */
export function validateProductCreate(input: ProductCreateInput): ProductCreateValues {
  return {
    product_id: validateProductId(input.product_id),
    name: requireText(input.name, 'name', REQUIRED_TEXT),
    git_url: requireText(input.git_url, 'git_url', REQUIRED_TEXT),
    description: optionalText(input.description, 'description', OPTIONAL_TEXT),
    license: optionalText(input.license, 'license', OPTIONAL_TEXT),
  }
}

/** `project_create` 入参（未校验）。 */
export interface ProjectCreateInput {
  product_id?: unknown
  name?: unknown
  context_md?: unknown
}

/** 校验过的 `project_create` 入参。 */
export interface ProjectCreateValues {
  product_id: string
  name: string
  /** 没带就是空串（`projects.context_md` NOT NULL default ''）。 */
  context_md: string
}

/**
 * 项目创建的校验：`product_id`（所属产品）与 `name` 必填，`context_md` 可选。
 * `project_id` 与 `seq_no` 不由入参给——它们由写入入口在事务里分配（见 `product-project-tools.ts`）。
 * `product_id` 这里只查必填非空（不套 `PRODUCT_ID_PATTERN`：产品存在性由写入入口在事务里查，
 * 格式不合规的 id 本来就查不到，报 `not_found` 比 `invalid_argument` 更贴近事实）。
 */
export function validateProjectCreate(input: ProjectCreateInput): ProjectCreateValues {
  return {
    product_id: requireText(input.product_id, 'product_id', REQUIRED_TEXT),
    name: requireText(input.name, 'name', REQUIRED_TEXT),
    context_md: optionalText(input.context_md, 'context_md', OPTIONAL_TEXT) ?? '',
  }
}

/** `project_list` 入参（未校验）。 */
export interface ProjectListInput {
  product_id?: unknown
  status?: unknown
}

/** 校验过的 `project_list` 过滤条件（两项都可省）。 */
export interface ProjectListValues {
  product_id: string | undefined
  status: ProjectStatus | undefined
}

/** `project_list` 过滤条件的校验：`product_id` 必填非空（给了的话），`status` 必须是 open / closed。 */
export function validateProjectList(input: ProjectListInput): ProjectListValues {
  const productId =
    input.product_id === undefined || input.product_id === null
      ? undefined
      : requireText(input.product_id, 'product_id', REQUIRED_TEXT)
  let status: ProjectStatus | undefined
  if (input.status !== undefined && input.status !== null) {
    if (!isProjectStatus(input.status)) {
      throw invalidArgument(
        'status',
        'status 必须是 ' + PROJECT_STATUSES.join(' / ') + ' 之一（收到 ' + describeValue(input.status) + '）',
      )
    }
    status = input.status
  }
  return { product_id: productId, status }
}

/**
 * `project_id`（`project_close` 的键）：必填文本，去首尾空白后非空。
 * 不校验格式——`project_id` 由 `projectIdOf` 按 `<product_id>-<seq_no>` 拼出，不是用户填的；
 * 存不存在由写入入口在事务里查（`not_found`）。
 */
export function validateProjectId(value: unknown): string {
  return requireText(value, 'project_id', REQUIRED_TEXT)
}
