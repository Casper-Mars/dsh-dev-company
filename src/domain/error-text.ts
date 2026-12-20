/**
 * 跨实体共用的报错文案：收到的值怎么回显、状态迁移失败怎么写。
 *
 * 工单（`workitem.ts`）、产品 / 项目（`product-project.ts`）、入参校验（`validation.ts`）都从这一份取，
 * 措辞只有一处。这里**不 import 任何模块**（纯函数）：`workitem.ts` 要用 `transitionFailure`、`validation.ts`
 * 要用 `describeValue`，而 `validation.ts` 已 import `workitem.ts`，放在这两个文件里就会成环。
 */

/** 值的可读描述：错误里回显收到的值，方便模型自纠（长字符串截断）。 */
export function describeValue(value: unknown): string {
  if (value === undefined) return 'undefined'
  if (value === null) return 'null'
  if (typeof value === 'string') {
    return JSON.stringify(value.length > 40 ? value.slice(0, 40) + '…' : value)
  }
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (Array.isArray(value)) return 'array'
  return typeof value
}

/** 一次非法状态迁移的报错要素。 */
export interface TransitionFailureInput {
  /** 实体名词：`工单` / `项目`（拼进消息主语）。 */
  noun: string
  /** 实体 id；给了就拼在名词后面（`工单 w1 `）。 */
  id?: string
  /** 报错里的 `field`：工单是 `state`，项目是 `status`。 */
  field: string
  /** 当前状态。 */
  from: string
  /** 目标状态。 */
  to: string
  /** 当前状态允许的迁移；空数组按「终态没有可用的迁移」措辞。 */
  allowed: readonly string[]
}

/** 状态迁移失败的 `message` 与 `field`（同态再迁单独一句；其余带允许的迁移 / 终态提示）。 */
export function transitionFailure(input: TransitionFailureInput): { message: string; field: string } {
  const subject = input.id === undefined ? '' : input.noun + ' ' + input.id + ' '
  if (input.from === input.to) {
    return {
      message: subject + '已经在 ' + input.from + ' 状态，不能再次迁移到 ' + input.to,
      field: input.field,
    }
  }
  const hint =
    input.allowed.length === 0 ? '终态没有可用的迁移' : '允许的迁移：' + input.allowed.join(' / ')
  return {
    message: subject + '不能从 ' + input.from + ' 迁移到 ' + input.to + '（' + hint + '）',
    field: input.field,
  }
}
