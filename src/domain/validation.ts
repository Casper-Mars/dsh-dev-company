/**
 * 入参校验：必填 / 可选文本、枚举与 WorkItem 专属的 `blocked_by` 无环。
 *
 * 报错一律 `WorkitemError('invalid_argument')`（环是 `blocked_by_cycle`）：
 * `field` 指出是哪一项（含 `inputs[0].title` 这种下标路径），`message` 里也带字段名。
 *
 * **文本 helper（`requireText` / `optionalText`）与 `describeValue` 也是别的实体的公共件**：产品 / 项目
 * （`product-project.ts`）只 import，传 `options.invalid` 换成自己的错误类，缺省仍抛 `WorkitemError`；
 * 报错措辞只有这一份，别在别的文件再抄一遍。
 *
 * 不做的事（避免替方案做主）：
 * - 不给 `title` / `input_content` / `output_content` 加长度上限（方案没规定）；
 * - 不校验 `to` 的取值形态（方案只说承接方是 role / agent / human，没给枚举），只要求必填非空。
 */
import { describeValue } from './error-text.js'
import {
  WORKITEM_STATES,
  WorkitemError,
  isWorkitemState,
  type WorkitemFile,
  type WorkitemState,
} from './workitem.js'

/** 缺省的报错工厂：WorkItem 的 `invalid_argument`。 */
function invalid(field: string, message: string): WorkitemError {
  return new WorkitemError('invalid_argument', message, field)
}

/**
 * 报错工厂：拿 `(field, message)` 就抛。缺省是 `WorkitemError('invalid_argument')`；
 * 产品 / 项目传自己的错误类（文案由本文件的 helper 生成，它只决定错误类型）。
 */
export type InvalidFactory = (field: string, message: string) => Error

/** 文本校验的可选项：`trim`（返回去首尾空白）与报错工厂。 */
export interface TextValidationOptions {
  trim?: boolean
  invalid?: InvalidFactory
}

/** 必填文本：必须是字符串，且 `trim()` 后非空；`trim: true` 时返回值去首尾空白。 */
export function requireText(value: unknown, field: string, options: TextValidationOptions = {}): string {
  const fail = options.invalid ?? invalid
  if (typeof value !== 'string') {
    throw fail(field, field + ' 必填，且必须是字符串（收到 ' + describeValue(value) + '）')
  }
  const text = options.trim === true ? value.trim() : value
  if (text.trim() === '') throw fail(field, field + ' 不能为空')
  return text
}

/** 可选文本：`undefined` / `null` / 去空白后为空串都按「没带」；非字符串报错。 */
export function optionalText(
  value: unknown,
  field: string,
  options: { invalid?: InvalidFactory } = {},
): string | undefined {
  const fail = options.invalid ?? invalid
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') {
    throw fail(field, field + ' 必须是字符串（收到 ' + describeValue(value) + '）')
  }
  const text = value.trim()
  return text === '' ? undefined : text
}

/** `title`：必填，去首尾空白后非空。 */
export function validateTitle(value: unknown): string {
  return requireText(value, 'title', { trim: true })
}

/** `input_content`：必填（方案 §4.7），保留原文（Markdown 不删空白）。 */
export function validateInputContent(value: unknown): string {
  return requireText(value, 'input_content')
}

/** `output_content`：提交必填（方案 §6 签名），保留原文。 */
export function validateOutputContent(value: unknown): string {
  return requireText(value, 'output_content')
}

/** `to`：必填，去首尾空白后非空。 */
export function validateTo(value: unknown): string {
  return requireText(value, 'to', { trim: true })
}

/** `reason`（驳回 / 失败 / 取消原因）：可选；纯空白按没带。 */
export function validateReason(value: unknown): string | undefined {
  return optionalText(value, 'reason')
}

/** `requires_review`：可选布尔；没传返回 `undefined`（create 的调用方取默认 `true`）。 */
export function validateRequiresReview(value: unknown): boolean | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'boolean') {
    throw invalid('requires_review', 'requires_review 必须是布尔值（收到 ' + describeValue(value) + '）')
  }
  return value
}

/**
 * `inputs` / `outputs`：`{ id, title, kind, path }` 数组（方案第一节），四项都必填且非空。
 * 传了就整份替换（不用增量追加：文件本体可被覆盖，列表以最后一次提交为准）。
 */
export function validateFiles(value: unknown, field: string): WorkitemFile[] {
  if (!Array.isArray(value)) {
    throw invalid(
      field,
      field + ' 必须是 { id, title, kind, path } 的数组（收到 ' + describeValue(value) + '）',
    )
  }
  return value.map((item, index) => validateFile(item, field + '[' + index + ']'))
}

function validateFile(value: unknown, field: string): WorkitemFile {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw invalid(field, field + ' 必须是 { id, title, kind, path } 对象（收到 ' + describeValue(value) + '）')
  }
  const record = value as Record<string, unknown>
  return {
    id: requireText(record.id, field + '.id', { trim: true }),
    title: requireText(record.title, field + '.title', { trim: true }),
    kind: requireText(record.kind, field + '.kind', { trim: true }),
    path: requireText(record.path, field + '.path', { trim: true }),
  }
}

/**
 * `blocked_by`：前置工单 id 数组。去重 + 排序——`workitem_deps` 没有顺序列，读回来也按 id 排序，
 * 两边口径一致，`workitem_update` 才能按「集合变没变」判断要不要 `working → queued`。
 */
export function validateBlockedBy(value: unknown): string[] {
  if (!Array.isArray(value)) {
    throw invalid('blocked_by', 'blocked_by 必须是工单 id 数组（收到 ' + describeValue(value) + '）')
  }
  const ids = new Set<string>()
  value.forEach((item, index) => {
    ids.add(requireText(item, 'blocked_by[' + index + ']', { trim: true }))
  })
  return [...ids].sort()
}

/** `state` 过滤值：必须是六个状态之一。 */
export function validateState(value: unknown): WorkitemState {
  if (!isWorkitemState(value)) {
    throw invalid(
      'state',
      'state 必须是 ' + WORKITEM_STATES.join(' / ') + ' 之一（收到 ' + describeValue(value) + '）',
    )
  }
  return value
}

/** `limit`：可选，正整数。 */
export function validateLimit(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw invalid('limit', 'limit 必须是正整数（收到 ' + describeValue(value) + '）')
  }
  return value
}

/**
 * 在依赖图上找环：把 `id` 的 blocked_by 换成 `blockedBy` 之后，图里有没有一条走回 `id` 的路。
 *
 * 边 `a → b` 表示 a 被 b 阻塞（a 依赖 b）；从 `blockedBy` 里的节点沿各自 blocked_by 往下走，
 * 走回 `id` 就成环。返回环上的 id 序列（首尾都是 `id`）；无环返回 `undefined`。
 * 自环（`id` 把自己列进 blocked_by）返回 `[id, id]`。
 *
 * 只看与 `id` 有关的环：图上别处已有的环与本函数无关（本模块只保证自己写进去的边不成环）。
 */
export function findBlockedByCycle(
  edges: ReadonlyMap<string, readonly string[]>,
  id: string,
  blockedBy: readonly string[],
): string[] | undefined {
  const path: string[] = [id]
  const seen = new Set<string>([id])
  const walk = (): string[] | undefined => {
    const node = path[path.length - 1] as string
    // id 的出边就是这次要写入的 blockedBy（update 是整份替换，不是追加）
    const deps = node === id ? blockedBy : (edges.get(node) ?? [])
    for (const dep of deps) {
      if (dep === id) return [...path, id]
      if (seen.has(dep)) continue
      seen.add(dep)
      path.push(dep)
      const cycle = walk()
      if (cycle !== undefined) return cycle
      path.pop()
    }
    return undefined
  }
  return walk()
}

/** `findBlockedByCycle` 的抛错版本：成环时抛 `WorkitemError('blocked_by_cycle')`，消息里画出环。 */
export function assertBlockedByAcyclic(
  edges: ReadonlyMap<string, readonly string[]>,
  id: string,
  blockedBy: readonly string[],
): void {
  const cycle = findBlockedByCycle(edges, id, blockedBy)
  if (cycle === undefined) return
  throw new WorkitemError(
    'blocked_by_cycle',
    'blocked_by 成环：' + cycle.join(' → ') + '（前置依赖必须无环，否则这些工单互相等待）',
    'blocked_by',
  )
}
