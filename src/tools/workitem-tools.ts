/**
 * WorkItem 六个工具（方案 `docs/tech-design-workitem-v1.6.md` 第六节）。
 *
 * 签名照方案第六节，唯一多出来的东西是构造时的依赖：
 * - `from`：`workitem_create` 的 `from` 自动取调用方（方案第六节的「`from` 自动取调用方」）；
 * - `now` / `nextId`：时钟与工单 id 生成器，注入后单测可钉死时间与 id。
 *
 * **写路径收敛到单一写入入口 `writeWorkitem`（已导出）**：四个写工具（create / update / submit / cancel）
 * 都只经过它——一个 `BEGIN IMMEDIATE` 事务里「读现状 → 领域校验 → 落库 → 读回」。
 * 单写者队列与 lease 在 `src/runtime/workitem-runtime.ts`：所有 WorkItem 写操作（这四个写工具 + 认领 /
 * 续租 / 过期回收 / 重启回收）走同一条串行队列；认领 / 续租 / 回收是按方案 §2.2 / §2.5 的条件 UPDATE
 * （`rowsAffected` 判命中）——口径见 runtime 文件头，不在工具外另开写事务。
 *
 * 状态口径（方案 §2.5 / §3 / §6 + 人承接提交的裁定）：
 * - `workitem_create` 落 `queued`；`requires_review` 缺省 `true`（同 store 列默认值），`max_attempts` 缺省 300；
 * - `workitem_update` 允许 `queued`、`working`（非 human 需带匹配 `lease_id`）或 `in_review`（agent 审核中也可更新）；改 `blocked_by`
 *   且 `working` 时回到 `queued` 并清 lease；
 * - `workitem_submit`：人承接（`to` = `human` / `human:*`）可从 `queued` / `working` 提交，不带 `lease_id`
 *   也行（Leader 裁定 2026-12-20，非人工拍板）；agent 承接允许 `working`（带 `lease_id`）或 `in_review`
 *   （审核中重交，状态保持 in_review、不需 `lease_id`）；
 *   `requires_review=true` 落 `in_review`，`false` 直接 `done`；
 * - `workitem_cancel` 只允许 `queued` / `working`（状态图的边），落 `cancelled` 并写 `finished_at`。
 *
 * **`lease_id` 匹配（方案 §2.5「提交校验」）**：非 human 承接的工单在 `working` 上 submit / update 时，
 * `lease_id` 必填（缺了报 `invalid_argument`），且必须等于当前 lease（`state='working' AND lease_id=?`）；
 * 对不上报 `WorkitemError('lease_lost')`（平台 409 `lease_lost` 语义，`field = 'lease_id'`），整笔回滚、不落库。
 * lease 过期回收 / 重新认领会清掉或换掉 `lease_id`，旧 lease 再来就属于「不匹配」。lease 的认领、续租、
 * 过期 / 重启回收在 runtime 层；本层只判「提交 / 更新的这次带着的 lease 对不对」。
 */
import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import {
  DEFAULT_MAX_ATTEMPTS,
  WorkitemError,
  assertTransition,
  isHumanTarget,
  resolveSubmitTarget,
  type WorkItem,
  type WorkitemFile,
} from '../domain/workitem.js'
import {
  assertBlockedByAcyclic,
  optionalText,
  requireText,
  validateBlockedBy,
  validateFiles,
  validateInputContent,
  validateLimit,
  validateOutputContent,
  validateReason,
  validateRequiresReview,
  validateState,
  validateTitle,
  validateTo,
} from '../domain/validation.js'
import { withImmediateTransaction } from '../store/connection.js'
import { readProject } from './product-project-rows.js'
import {
  listWorkitems,
  persistWorkitem,
  readDependencyEdges,
  readWorkitem,
  workitemProjectId,
} from './workitem-rows.js'

/** 构造六个工具的依赖。 */
export interface WorkitemToolDeps {
  /** store 连接（要已 migrate）；工具不自己开 / 关连接。 */
  db: DatabaseSync
  /**
   * 调用方身份，`workitem_create` 的 `from` 取它（方案第六节：`from` 自动取调用方）。
   * 固定值，或按次解析的函数（接线卡按会话 / 请求身份取）。
   */
  from: string | (() => string)
  /** 时钟；缺省 `() => new Date()`，时间一律 `toISOString()`（RFC3339 毫秒 UTC）。 */
  now?: () => Date
  /** 工单 id 生成器；缺省 `w_<uuid>`（方案没规定 id 格式，先占这个）。 */
  nextId?: () => string
  /**
   * 新建工单的 `max_attempts`（方案 §5.2 的 `max_attempts` 配置）；缺省 `DEFAULT_MAX_ATTEMPTS`（300）。
   * 只影响 **新落库** 的工单：已有的行是历史事实，不随配置回改。非正整数抛 `invalid_argument`（`field='max_attempts'`）。
   */
  maxAttempts?: number
}

/** `workitem_create` 入参（方案第六节）。 */
export interface WorkitemCreateArgs {
  project_id: string
  title: string
  input_content: string
  inputs?: readonly WorkitemFile[]
  to: string
  requires_review?: boolean
  blocked_by?: readonly string[]
}

/** `workitem_list` 入参（方案第六节）。 */
export interface WorkitemListArgs {
  project_id?: string
  state?: string
  to?: string
  limit?: number
}

/** `workitem_get` 入参（方案第六节）。 */
export interface WorkitemGetArgs {
  id: string
}

/** `workitem_update` 入参（方案第六节）。 */
export interface WorkitemUpdateArgs {
  id: string
  lease_id?: string
  title?: string
  input_content?: string
  inputs?: readonly WorkitemFile[]
  requires_review?: boolean
  blocked_by?: readonly string[]
}

/** `workitem_submit` 入参（方案第六节；`lease_id` 对 agent 必带、对 human 可不带）。 */
export interface WorkitemSubmitArgs {
  id: string
  lease_id?: string
  output_content: string
  outputs?: readonly WorkitemFile[]
}

/** `workitem_cancel` 入参（方案第六节）。 */
export interface WorkitemCancelArgs {
  id: string
  reason?: string
}

/** 六个工具（方法名就是工具名，接线卡直接按名注册）。 */
export interface WorkitemTools {
  workitem_create(input: WorkitemCreateArgs): WorkItem
  workitem_list(input?: WorkitemListArgs): WorkItem[]
  workitem_get(input: WorkitemGetArgs): WorkItem
  workitem_update(input: WorkitemUpdateArgs): WorkItem
  workitem_submit(input: WorkitemSubmitArgs): WorkItem
  workitem_cancel(input: WorkitemCancelArgs): WorkItem
}

/** 写入入口里「校验 → 下一版记录」的结果：`blockedBy` 给了就整份替换依赖边，不给就不动。 */
export interface WorkitemWritePlan {
  record: WorkItem
  blockedBy?: readonly string[]
}

/**
 * 唯一写入入口（已导出，后续卡复用）：业务写路径——create / update / submit / cancel 与后续的审核决定等——
 * 都只经过它。runtime 的认领 / 续租 / lease 回收是按方案 §2.2 / §2.5 的条件 UPDATE（`rowsAffected` 判命中），
 * 在 `src/runtime/workitem-runtime.ts` 里、同一条串行队列内，见那个文件的文件头。
 *
 * 一个 `BEGIN IMMEDIATE` 事务里：读现状（`current`，新工单是 `null`）→ `plan` 做领域校验并给出
 * 下一版记录 → 落库（整行 + 依赖边）→ 读回；`plan` 抛错就整段回滚，不留半写的行或边。
 *
 * `id` 传字符串就按它读现状（update / submit / cancel）；传生成函数就在事务里取一个 id（create）。
 * 时钟与 id 生成都在事务内（由 `plan` 取），事务外不产生会影响落库的值。
 *
 * `plan` 里可以放心调 `assertTransition` / `resolveSubmitTarget` 等领域校验，并返回改好的整行；
 * 不要在别的模块另开写事务或直接 UPDATE workitems（那样绕开这里的事务与校验）。
 */
export function writeWorkitem(
  db: DatabaseSync,
  id: string | (() => string),
  plan: (current: WorkItem | null, workitemId: string) => WorkitemWritePlan,
): WorkItem {
  return withImmediateTransaction(db, () => {
    const workitemId = typeof id === 'function' ? id() : id
    const current = readWorkitem(db, workitemId)
    const outcome = plan(current, workitemId)
    persistWorkitem(db, outcome.record, current !== null, outcome.blockedBy)
    const saved = readWorkitem(db, workitemId)
    if (saved === null) {
      throw new WorkitemError('not_found', '工单 ' + workitemId + ' 写入后读不到', 'id')
    }
    return saved
  })
}

function notFound(id: string): WorkitemError {
  return new WorkitemError('not_found', '工单 ' + id + ' 不存在', 'id')
}

function sameIdList(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index])
}

/** `blocked_by` 里每个 id 都要存在，且属于同一项目（方案 §4.7：只能选本项目 WorkItem）。 */
function assertBlockedByTargets(
  db: DatabaseSync,
  projectId: string,
  blockedBy: readonly string[],
): void {
  for (const dep of blockedBy) {
    const depProject = workitemProjectId(db, dep)
    if (depProject === undefined) {
      throw new WorkitemError(
        'invalid_argument',
        'blocked_by 引用了不存在的工单：' + dep,
        'blocked_by',
      )
    }
    if (depProject !== projectId) {
      throw new WorkitemError(
        'invalid_argument',
        'blocked_by 引用的工单 ' + dep + ' 不在项目 ' + projectId + ' 里（前置依赖只能选本项目的工单）',
        'blocked_by',
      )
    }
  }
}

/** lease 不匹配（409 `lease_lost` 语义）：非 human 承接的 working 工单带了错的 / 过期的 `lease_id`。 */
function leaseLost(current: WorkItem, action: 'workitem_update' | 'workitem_submit'): WorkitemError {
  return new WorkitemError(
    'lease_lost',
    '工单 ' +
      current.id +
      ' 的 lease 已失效（lease_lost）：' +
      action +
      ' 携带的 lease_id 与当前 lease 不匹配（当前状态 ' +
      current.state +
      '），本次操作未落库；重新认领后带新的 lease_id 再试',
    'lease_id',
  )
}

/** `workitem_update` 的状态门：允许 queued、working（非 human 需带匹配 lease_id）或 in_review。 */
function assertUpdateAllowed(current: WorkItem, leaseId: string | undefined): void {
  if (current.state === 'queued') return
  // 审核中的工单也允许更新：提交时 lease 已清空，agent 不带 lease 也可改
  if (current.state === 'in_review') return
  if (current.state === 'working') {
    if (isHumanTarget(current.to)) return
    if (leaseId === undefined) {
      throw new WorkitemError(
        'invalid_argument',
        'workitem_update 需要 lease_id：working 且非 human 承接的工单（' +
          current.id +
          '）更新必须带当前 lease_id',
        'lease_id',
      )
    }
    if (current.lease_id !== leaseId) throw leaseLost(current, 'workitem_update')
    return
  }
  throw new WorkitemError(
    'invalid_transition',
    '工单 ' +
      current.id +
      ' 当前状态是 ' +
      current.state +
      '，不能更新字段（workitem_update 只允许 queued、working 且带匹配 lease_id，或 in_review）',
    'state',
  )
}

/**
 * 创建六个工具。同一份 deps 建出来的工具实例都走同一个 `db` 与同一个写入入口 `writeWorkitem`。
 */
export function createWorkitemTools(deps: WorkitemToolDeps): WorkitemTools {
  const { db } = deps
  const now = deps.now ?? ((): Date => new Date())
  const nextId = deps.nextId ?? ((): string => 'w_' + randomUUID())
  const maxAttempts = deps.maxAttempts ?? DEFAULT_MAX_ATTEMPTS
  if (!Number.isSafeInteger(maxAttempts) || maxAttempts < 1) {
    throw new WorkitemError(
      'invalid_argument',
      'maxAttempts 必须是正整数（每张工单的尝试上限），收到 ' + JSON.stringify(maxAttempts),
      'max_attempts',
    )
  }

  const resolveFrom = (): string => {
    const raw = typeof deps.from === 'function' ? deps.from() : deps.from
    return requireText(raw, 'from')
  }

  const workitem_create = (input: WorkitemCreateArgs): WorkItem => {
    const projectId = requireText(input.project_id, 'project_id', { trim: true })
    const title = validateTitle(input.title)
    const inputContent = validateInputContent(input.input_content)
    const to = validateTo(input.to)
    const requiresReview = validateRequiresReview(input.requires_review) ?? true
    const inputs = input.inputs === undefined ? [] : validateFiles(input.inputs, 'inputs')
    const blockedBy = input.blocked_by === undefined ? [] : validateBlockedBy(input.blocked_by)
    const from = resolveFrom()
    // id 与时间都在事务里取：nextId 走 writeWorkitem 的生成函数形态，createdAt 在 plan 里取
    return writeWorkitem(db, nextId, (current, id) => {
      if (current !== null) {
        throw new WorkitemError('conflict', '工单 ' + id + ' 已存在：id 生成器给出了重复的 id', 'id')
      }
      // 项目要存在、且没关闭（Leader 追认 2026-12-20，非人工拍板：已关闭的项目不能再新建工单，
      // 与平台原实现一致）。只拦 create——已有的工单照常 update / submit / cancel，列表照常读。
      const project = readProject(db, projectId)
      if (project === null) {
        throw new WorkitemError(
          'invalid_argument',
          'project_id: 项目 ' + projectId + ' 不存在',
          'project_id',
        )
      }
      if (project.status === 'closed') {
        throw new WorkitemError(
          'project_closed',
          'project_id: 项目 ' + projectId + ' 已关闭，不能再新建工单',
          'project_id',
        )
      }
      assertBlockedByTargets(db, projectId, blockedBy)
      assertBlockedByAcyclic(readDependencyEdges(db), id, blockedBy)
      const createdAt = now().toISOString()
      const record: WorkItem = {
        id,
        project_id: projectId,
        title,
        input_content: inputContent,
        inputs: [...inputs],
        from,
        to,
        state: 'queued',
        requires_review: requiresReview,
        blocked_by: [...blockedBy],
        lease_id: null,
        lease_until: null,
        attempt: 0,
        max_attempts: maxAttempts,
        reason: null,
        output_content: '',
        outputs: [],
        created_at: createdAt,
        updated_at: createdAt,
        started_at: null,
        finished_at: null,
      }
      return { record, blockedBy }
    })
  }

  const workitem_list = (input: WorkitemListArgs = {}): WorkItem[] => {
    const projectId =
      input.project_id === undefined
        ? undefined
        : requireText(input.project_id, 'project_id', { trim: true })
    const state = input.state === undefined ? undefined : validateState(input.state)
    const to = input.to === undefined ? undefined : requireText(input.to, 'to', { trim: true })
    const limit = input.limit === undefined ? undefined : validateLimit(input.limit)
    return listWorkitems(db, { project_id: projectId, state, to, limit })
  }

  const workitem_get = (input: WorkitemGetArgs): WorkItem => {
    const id = requireText(input.id, 'id', { trim: true })
    const found = readWorkitem(db, id)
    if (found === null) throw notFound(id)
    return found
  }

  const workitem_update = (input: WorkitemUpdateArgs): WorkItem => {
    const id = requireText(input.id, 'id', { trim: true })
    const leaseId = optionalText(input.lease_id, 'lease_id')
    const title = input.title === undefined ? undefined : validateTitle(input.title)
    const inputContent =
      input.input_content === undefined ? undefined : validateInputContent(input.input_content)
    const inputs =
      input.inputs === undefined ? undefined : validateFiles(input.inputs, 'inputs')
    const requiresReview = validateRequiresReview(input.requires_review)
    const blockedBy =
      input.blocked_by === undefined ? undefined : validateBlockedBy(input.blocked_by)
    if (
      title === undefined &&
      inputContent === undefined &&
      inputs === undefined &&
      requiresReview === undefined &&
      blockedBy === undefined
    ) {
      throw new WorkitemError(
        'invalid_argument',
        'workitem_update 至少要改一项：title / input_content / inputs / requires_review / blocked_by',
        'fields',
      )
    }
    return writeWorkitem(db, id, (current) => {
      if (current === null) throw notFound(id)
      assertUpdateAllowed(current, leaseId)
      const updatedAt = now().toISOString()
      const next: WorkItem = { ...current }
      if (title !== undefined) next.title = title
      if (inputContent !== undefined) next.input_content = inputContent
      if (inputs !== undefined) next.inputs = [...inputs]
      if (requiresReview !== undefined) next.requires_review = requiresReview
      if (blockedBy !== undefined) {
        assertBlockedByTargets(db, current.project_id, blockedBy)
        assertBlockedByAcyclic(readDependencyEdges(db), id, blockedBy)
        if (current.state === 'working' && !sameIdList(current.blocked_by, blockedBy)) {
          // 方案 §2.5：改 blocked_by 时 working → queued（被阻塞，等依赖满足再派发），顺带清 lease
          assertTransition(current.state, 'queued', id)
          next.state = 'queued'
          next.lease_id = null
          next.lease_until = null
        }
        next.blocked_by = [...blockedBy]
      }
      next.updated_at = updatedAt
      return { record: next, blockedBy }
    })
  }

  const workitem_submit = (input: WorkitemSubmitArgs): WorkItem => {
    const id = requireText(input.id, 'id', { trim: true })
    const leaseId = optionalText(input.lease_id, 'lease_id')
    const outputContent = validateOutputContent(input.output_content)
    const outputs =
      input.outputs === undefined ? undefined : validateFiles(input.outputs, 'outputs')
    return writeWorkitem(db, id, (current) => {
      if (current === null) throw notFound(id)
      // 状态门：人承接可从 queued / working 提交；agent 承接允许 working 与 in_review（审核中重交，
      // 状态保持 in_review、无需 lease，裁定见 domain 的 resolveSubmitTarget）
      const target = resolveSubmitTarget(current)
      if (!isHumanTarget(current.to) && current.state !== 'in_review') {
        // agent 承接必须带 lease_id 且与当前 lease 匹配（方案 §2.5：state='working' AND lease_id=? 才落库；
        // 不匹配按 409 lease_lost 语义拒、不落库）。状态门已保证走到这里的 agent 工单是 working 或 in_review。
        if (leaseId === undefined) {
          throw new WorkitemError(
            'invalid_argument',
            'workitem_submit 需要 lease_id：agent 承接的工单（' + id + '）提交必须带当前 lease_id',
            'lease_id',
          )
        }
        if (current.lease_id !== leaseId) throw leaseLost(current, 'workitem_submit')
      }
      const submittedAt = now().toISOString()
      const next: WorkItem = {
        ...current,
        state: target,
        output_content: outputContent,
        outputs: outputs === undefined ? [...current.outputs] : [...outputs],
        lease_id: null,
        lease_until: null,
        updated_at: submittedAt,
      }
      if (target === 'done') next.finished_at = submittedAt
      return { record: next }
    })
  }

  const workitem_cancel = (input: WorkitemCancelArgs): WorkItem => {
    const id = requireText(input.id, 'id', { trim: true })
    const reason = input.reason === undefined ? undefined : validateReason(input.reason)
    return writeWorkitem(db, id, (current) => {
      if (current === null) throw notFound(id)
      assertTransition(current.state, 'cancelled', id)
      const cancelledAt = now().toISOString()
      const next: WorkItem = {
        ...current,
        state: 'cancelled',
        lease_id: null,
        lease_until: null,
        finished_at: cancelledAt,
        updated_at: cancelledAt,
      }
      if (reason !== undefined) next.reason = reason
      return { record: next }
    })
  }

  return {
    workitem_create,
    workitem_list,
    workitem_get,
    workitem_update,
    workitem_submit,
    workitem_cancel,
  }
}
