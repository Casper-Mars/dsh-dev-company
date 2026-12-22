/**
 * WorkItem 领域模型：类型、状态机与错误模型。
 *
 * 状态图照 `docs/tech-design-workitem-v1.6.md` 第一节逐条写死：
 * queued → working / in_review / done / cancelled；working → in_review / done / queued / failed / cancelled；
 * in_review → done / queued；done / failed / cancelled 是终态。
 *
 * 其中 queued → in_review / done 是「人承接的提交路径」（Leader 裁定 2026-12-20，非人工拍板）：
 * 方案第一节状态图原本漏了这两条边，而 §2.2（人承接留 queued）、§4.5 / §4.6（在收件箱提交）、
 * §6（human 提交可不带 lease_id）都指向它。图上看不出承接方，所以状态表里两条边合法、按 `to`
 * 的拦截在提交操作里（`resolveSubmitTarget`）：agent 承接仍只能从 working 提交。
 *
 * 这一层不碰数据库：只做状态机、实体校验（`validation.ts`）与 blocked_by 无环判定；
 * 落库与事务在 `src/tools/workitem-tools.ts` 的单一写入入口里。
 *
 * 迁移失败的措辞从 `error-text.ts` 取（与项目状态机共用一份，见 `transitionFailure`）。
 */
import { transitionFailure } from './error-text.js'

/** 六个状态（顺序同方案第一节与看板六列）。 */
export const WORKITEM_STATES = [
  'queued',
  'working',
  'in_review',
  'done',
  'failed',
  'cancelled',
] as const

/** 一个状态取值。 */
export type WorkitemState = (typeof WORKITEM_STATES)[number]

/** `max_attempts` 的默认值（默认 300；与 store 的列默认值一致）。 */
export const DEFAULT_MAX_ATTEMPTS = 300

/**
 * 合法状态迁移（方案第一节状态图逐条 + 裁定补的 queued → in_review / done）。终态没有出边。
 *
 * 注意 `queued → in_review` / `queued → done` 这两条边只属于人承接的提交路径：提交前必须先过
 * `resolveSubmitTarget`（它按 `to` 拦 agent 从 `queued` 提交），**别直接 `assertTransition` 走这两条边**。
 * 其余边（claim 的 queued → working、审核的 in_review → done / queued、取消、加 blocked_by）可直接用
 * `assertTransition` 校验。
 */
export const WORKITEM_TRANSITIONS: Readonly<Record<WorkitemState, readonly WorkitemState[]>> = {
  queued: ['working', 'in_review', 'done', 'cancelled'],
  working: ['in_review', 'done', 'queued', 'failed', 'cancelled'],
  in_review: ['done', 'queued'],
  done: [],
  failed: [],
  cancelled: [],
}

/** `inputs` / `outputs` 的元素（方案第一节：`{ id, title, kind, path }`）。 */
export interface WorkitemFile {
  id: string
  title: string
  kind: string
  path: string
}

/** 一张 WorkItem：方案第一节字段（`blocked_by` 来自 `workitem_deps` 表）。 */
export interface WorkItem {
  id: string
  project_id: string
  title: string
  input_content: string
  inputs: WorkitemFile[]
  from: string
  to: string
  state: WorkitemState
  requires_review: boolean
  blocked_by: string[]
  lease_id: string | null
  lease_until: string | null
  attempt: number
  max_attempts: number
  reason: string | null
  output_content: string
  outputs: WorkitemFile[]
  created_at: string
  updated_at: string
  started_at: string | null
  finished_at: string | null
}

/**
 * 错误码：
 * - `invalid_argument`：入参 / 实体校验没过；
 * - `invalid_transition`：非法状态迁移、或当前状态下不允许这个动作；
 * - `not_found`：工单不存在；
 * - `conflict`：写冲突（例如 id 生成器给出重复 id）；
 * - `blocked_by_cycle`：`blocked_by` 成环；
 * - `corrupt`：库里的行读不出来 / 不合法（坏 JSON、非法 state——有人绕过写入入口改了库）；
 * - `project_closed`：所属项目已关闭，不能再新建工单（Leader 追认 2026-12-20，非人工拍板；只拦
 *   `workitem_create`，已有的工单照常 update / submit / cancel，列表照常读）；
 * - `lease_lost`：lease 不匹配（方案 §2.5 的 409 `lease_lost` 语义）：agent 承接的工单在
 *   `working` 上提交 / 更新时带的 `lease_id` 与当前 lease 对不上（已过期被回收、被别人重新认领、或
 *   本来就是错的），判在工具层（`src/tools/workitem-tools.ts`），不是 runtime 的认领冲突。
 *   HTTP / 平台错误码映射由接线卡做，本层只给 code。
 */
export type WorkitemErrorCode =
  | 'invalid_argument'
  | 'invalid_transition'
  | 'not_found'
  | 'conflict'
  | 'project_closed'
  | 'blocked_by_cycle'
  | 'lease_lost'
  | 'corrupt'

/**
 * 领域层统一错误。
 *
 * `code` 给程序分支；`field` 指出是哪个入参 / 字段（含 `inputs[0].title` 这种下标路径），
 * 能定位到时才填；`message` 里也带字段名与收到的值，工具回包给模型时靠它自纠。
 */
export class WorkitemError extends Error {
  readonly code: WorkitemErrorCode
  readonly field: string | undefined

  constructor(code: WorkitemErrorCode, message: string, field?: string) {
    super(message)
    this.name = 'WorkitemError'
    this.code = code
    this.field = field
  }
}

/** 收到的值是不是六个状态之一。 */
export function isWorkitemState(value: unknown): value is WorkitemState {
  return typeof value === 'string' && (WORKITEM_STATES as readonly string[]).includes(value)
}

/** `from` → `to` 有没有合法的迁移边。 */
export function canTransition(from: WorkitemState, to: WorkitemState): boolean {
  return WORKITEM_TRANSITIONS[from].includes(to)
}

/**
 * 校验一次状态迁移：非法时抛 `WorkitemError('invalid_transition')`，消息里带当前状态、目标状态
 * 与允许的迁移；终态单独说「没有可用的迁移」。
 */
export function assertTransition(from: WorkitemState, to: WorkitemState, id?: string): void {
  if (canTransition(from, to)) return
  // 措辞与项目状态机共用（`error-text.ts`）：实体名词 + 字段名传进去，文案只有一份
  const failure = transitionFailure({
    noun: '工单',
    id,
    field: 'state',
    from,
    to,
    allowed: WORKITEM_TRANSITIONS[from],
  })
  throw new WorkitemError('invalid_transition', failure.message, failure.field)
}

/** 提交后的状态：要人审落 `in_review`，免审直接 `done`（方案第三节：同 skipReview 口径）。 */
export function nextStateOnSubmit(requiresReview: boolean): 'in_review' | 'done' {
  return requiresReview ? 'in_review' : 'done'
}

/**
 * 提交路径的状态门：返回提交后的目标状态（Leader 裁定 2026-12-20，非人工拍板）。
 *
 * - 人承接（`to` = `human` / `human:*`）：从 `queued` 或 `working` 都能提交——方案 §2.2 让人承接的
 *   工单留在 `queued`、§4.5 / §4.6 让人在收件箱提交；`requires_review=true` 落 `in_review`、
 *   `false` 落 `done`。其余状态（终态、`in_review`）按状态图拒，错误来自 `assertTransition`。
 * - agent 承接：`working` 提交按状态图走 working → in_review / done；`in_review` 也允许再次提交
 *   （审核中修改交付内容：状态保持 in_review，不需要 lease_id）；从 `queued` 等其它状态提交一律
 *   `invalid_transition`——图上的 queued → in_review / done 只属于人承接的路径。
 */
export function resolveSubmitTarget(current: {
  id: string
  state: WorkitemState
  to: string
  requires_review: boolean
}): 'in_review' | 'done' {
  const target = nextStateOnSubmit(current.requires_review)
  if (!isHumanTarget(current.to)) {
    // 审核中允许再次提交（更新交付内容）：状态保持 in_review，lease 已清空，无需 lease_id。
    if (current.state === 'in_review') return 'in_review'
    if (current.state !== 'working') {
      throw new WorkitemError(
        'invalid_transition',
        '工单 ' +
          current.id +
          ' 当前状态是 ' +
          current.state +
          '：agent 承接的工单只能从 working 提交（提交 → ' +
          target +
          '）',
        'state',
      )
    }
    assertTransition(current.state, target, current.id)
    return target
  }
  assertTransition(current.state, target, current.id)
  return target
}

/**
 * `to` 是不是人：`human` 或 `human:<actor>`（actor 非空，例如 Web 人身份 `human:web`）。
 * `human:`（空 actor）不算人。人承接的工单不派发、提交可不带 lease_id（方案 §2.2 / §6）。
 */
export function isHumanTarget(to: string): boolean {
  return to === 'human' || /^human:.+$/.test(to)
}
