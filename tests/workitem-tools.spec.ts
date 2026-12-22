/**
 * WorkItem 六个工具（方案第六节）：状态链路、blocked_by 无环、免审提交、入参回包与 lease_id 占位。
 *
 * 对应卡片行为清单：
 * ① queued → working → in_review → done 与 queued → cancelled 两条链路走通（人承接的 queued → in_review / done
 *   按 Leader 裁定另行覆盖）；
 * ② blocked_by 成环被拒绝并给出可读错误，非法状态迁移被拒绝；
 * ③ requires_review=false 提交即 done；
 * ④ 六个工具的入参回包与方案第六节签名一致，报错含字段名；
 * ⑤ lease_id 匹配（方案 §2.5）：非 human 承接的 working 工单缺 lease_id 报 invalid_argument，
 *   值不匹配报 lease_lost（409 语义）且不落库；human 承接不要求租约。
 *
 * 夹具事实（wiki/modules/store.md）：外键真生效，写 workitems 前要有 products / projects 行；
 * 认领（queued → working）、审核（in_review → done）、失败（working → failed）不在六个工具里，
 * 测试用 SQL 直接落库（先过领域状态机），模拟后续 runtime / 审核卡的动作；认领与租约本身的用例在
 * `tests/workitem-runtime.spec.ts`。
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  WorkitemError,
  assertTransition,
  type WorkItem,
  type WorkitemState,
} from '../src/domain/workitem.js'
import { openStoreAndMigrate } from '../src/store/migrate.js'
import {
  createWorkitemTools,
  writeWorkitem,
  type WorkitemCreateArgs,
  type WorkitemTools,
} from '../src/tools/workitem-tools.js'

const NOW = '2026-01-01T00:00:00.000Z'
/** 夹具里的租约到期时间：只做占位，租约是否过期由 runtime 的回收判定（见 workitem-runtime.spec.ts）。 */
const LEASE_UNTIL = '2026-01-01T00:01:00.000Z'

let dir: string
let db: DatabaseSync
let clockMs: number
let idSeq: number
let tools: WorkitemTools

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'dev-company-workitem-tools-'))
  db = openStoreAndMigrate(path.join(dir, 'store.db'))
  seedProduct(db, 'prod-1')
  seedProject(db, 'proj-1', 'prod-1')
  clockMs = Date.parse(NOW)
  idSeq = 0
  tools = createWorkitemTools({
    db,
    from: 'human:web',
    now: () => new Date(clockMs),
    nextId: () => 'w' + ++idSeq,
  })
})

afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

function seedProduct(handle: DatabaseSync, productId: string): void {
  handle
    .prepare('INSERT INTO products (product_id, name, git_url, create_time, update_time) VALUES (?, ?, ?, ?, ?)')
    .run(productId, '研发公司', 'https://example.com/dev-company.git', NOW, NOW)
}

function seedProject(handle: DatabaseSync, projectId: string, productId: string, seqNo = 1): void {
  handle
    .prepare(
      'INSERT INTO projects (project_id, product_id, seq_no, name, create_time, update_time) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run(projectId, productId, seqNo, '项目 ' + projectId, NOW, NOW)
}

function advance(ms: number): void {
  clockMs += ms
}

function isoNow(): string {
  return new Date(clockMs).toISOString()
}

function stateOf(id: string): WorkitemState {
  const row = db.prepare('SELECT state FROM workitems WHERE id = ?').get(id)
  return String((row as { state?: unknown } | undefined)?.state) as WorkitemState
}

/** 模拟 runtime 的认领（queued → working，写租约、attempt + 1、started_at）；不在六个工具里。 */
function claim(id: string, leaseId = 'lease-' + id): void {
  assertTransition(stateOf(id), 'working', id)
  db.prepare(
    'UPDATE workitems SET state = ?, lease_id = ?, lease_until = ?, attempt = attempt + 1,' +
      ' started_at = ?, updated_at = ? WHERE id = ?',
  ).run('working', leaseId, LEASE_UNTIL, isoNow(), isoNow(), id)
}

/** 模拟审核通过（in_review → done）；审核与 gate_decisions 归后续卡。 */
function approve(id: string): void {
  assertTransition(stateOf(id), 'done', id)
  db.prepare("UPDATE workitems SET state = 'done', finished_at = ?, updated_at = ? WHERE id = ?").run(
    isoNow(),
    isoNow(),
    id,
  )
}

/** 模拟运行失败（working → failed）；租约回收 / 失败重试归后续 runtime 卡。 */
function failFixture(id: string, reason: string): void {
  assertTransition(stateOf(id), 'failed', id)
  db.prepare("UPDATE workitems SET state = 'failed', reason = ?, finished_at = ?, updated_at = ? WHERE id = ?").run(
    reason,
    isoNow(),
    isoNow(),
    id,
  )
}

function thrown(run: () => unknown): Error {
  try {
    run()
  } catch (error) {
    if (error instanceof Error) return error
    throw error
  }
  throw new Error('期望抛错，但没有抛')
}

/** 断言是 WorkitemError 并返回它。 */
function workitemError(run: () => unknown): WorkitemError {
  const error = thrown(run)
  expect(error).toBeInstanceOf(WorkitemError)
  return error as WorkitemError
}

/** 建一张默认工单（proj-1、to=dev、标题「写方案」）；可用 overrides 改字段。 */
function create(overrides: Partial<WorkitemCreateArgs> = {}): WorkItem {
  return tools.workitem_create({
    project_id: 'proj-1',
    title: '写方案',
    input_content: '背景：实现 WorkItem\n约束：不改 store',
    to: 'dev',
    ...overrides,
  })
}

describe('AC④ 六个工具的名字与签名（方案第六节）', () => {
  it('方法名就是六个工具名，不多不少', () => {
    expect(Object.keys(tools).sort()).toEqual([
      'workitem_cancel',
      'workitem_create',
      'workitem_get',
      'workitem_list',
      'workitem_submit',
      'workitem_update',
    ])
  })

  it('workitem_create 的回包字段 = 方案第一节字段，get / list 读到同一张', () => {
    const created = tools.workitem_create({
      project_id: 'proj-1',
      title: '  写方案  ',
      input_content: '背景：实现 WorkItem\n约束：不改 store',
      inputs: [{ id: 'f1', title: '需求说明', kind: 'md', path: 'docs/a.md' }],
      to: 'dev',
      requires_review: false,
      blocked_by: [],
    })
    expect(created).toEqual({
      id: 'w1',
      project_id: 'proj-1',
      title: '写方案',
      input_content: '背景：实现 WorkItem\n约束：不改 store',
      inputs: [{ id: 'f1', title: '需求说明', kind: 'md', path: 'docs/a.md' }],
      from: 'human:web',
      to: 'dev',
      state: 'queued',
      requires_review: false,
      blocked_by: [],
      lease_id: null,
      lease_until: null,
      attempt: 0,
      max_attempts: 300,
      reason: null,
      output_content: '',
      outputs: [],
      created_at: NOW,
      updated_at: NOW,
      started_at: null,
      finished_at: null,
    })
    expect(tools.workitem_get({ id: 'w1' })).toEqual(created)
    expect(tools.workitem_list({ project_id: 'proj-1' })).toEqual([created])
  })

  it('缺省值：requires_review=true、max_attempts=300、state=queued、attempt=0', () => {
    const created = create()
    expect(created.requires_review).toBe(true)
    expect(created.max_attempts).toBe(300)
    expect(created.attempt).toBe(0)
    expect(created.state).toBe('queued')
  })

  it('from 自动取调用方：固定值与按次解析的函数都行', () => {
    const byFunction = createWorkitemTools({
      db,
      from: () => 'cto',
      now: () => new Date(clockMs),
      nextId: () => 'w-fn',
    })
    const created = byFunction.workitem_create({
      project_id: 'proj-1',
      title: '评审',
      input_content: '请评审',
      to: 'pm',
    })
    expect(created.from).toBe('cto')
  })

  it('workitem_list：过滤 project_id / state / to / limit，按 created_at 升序（FIFO）', () => {
    create({ title: '第一', to: 'dev' })
    advance(1000)
    create({ title: '第二', to: 'pm' })
    advance(1000)
    create({ title: '第三', to: 'dev' })

    expect(tools.workitem_list().map((item) => item.id)).toEqual(['w1', 'w2', 'w3'])
    expect(tools.workitem_list({ to: 'dev' }).map((item) => item.id)).toEqual(['w1', 'w3'])
    expect(tools.workitem_list({ limit: 2 }).map((item) => item.id)).toEqual(['w1', 'w2'])
    expect(tools.workitem_list({ state: 'working' })).toEqual([])

    claim('w1')
    expect(tools.workitem_list({ state: 'working' }).map((item) => item.id)).toEqual(['w1'])

    seedProject(db, 'proj-2', 'prod-1', 2)
    const other = tools.workitem_create({
      project_id: 'proj-2',
      title: '别的项目',
      input_content: '内容',
      to: 'dev',
    })
    expect(tools.workitem_list({ project_id: 'proj-2' }).map((item) => item.id)).toEqual([other.id])
    expect(tools.workitem_list({ project_id: 'proj-1' }).map((item) => item.id)).toEqual([
      'w1',
      'w2',
      'w3',
    ])
  })

  it('列表入参错误带字段名（state / limit / project_id / to）', () => {
    const badState = workitemError(() => tools.workitem_list({ state: 'running' }))
    expect(badState.field).toBe('state')
    expect(badState.message).toContain('state')
    expect(badState.message).toContain('running')

    const badLimit = workitemError(() => tools.workitem_list({ limit: 0 }))
    expect(badLimit.field).toBe('limit')
    expect(badLimit.message).toContain('limit')

    const blankProject = workitemError(() => tools.workitem_list({ project_id: '  ' }))
    expect(blankProject.field).toBe('project_id')

    const badTo = workitemError(() => tools.workitem_list({ to: 42 as never }))
    expect(badTo.field).toBe('to')
    expect(badTo.message).toContain('to')
  })
})

describe('AC① 状态链路', () => {
  it('queued → working → in_review → done 走通', () => {
    const created = create({ requires_review: true })
    expect(created.state).toBe('queued')

    assertTransition('queued', 'working', 'w1')
    claim('w1', 'lease-w1')
    advance(1000)
    const submitted = tools.workitem_submit({
      id: 'w1',
      lease_id: 'lease-w1',
      output_content: '做完了，见输出',
    })
    expect(submitted.state).toBe('in_review')
    expect(submitted.output_content).toBe('做完了，见输出')
    expect(submitted.lease_id).toBeNull()
    expect(submitted.lease_until).toBeNull()
    expect(submitted.started_at).toBe(NOW)
    expect(submitted.finished_at).toBeNull()

    advance(1000)
    assertTransition('in_review', 'done', 'w1')
    approve('w1')
    const done = tools.workitem_get({ id: 'w1' })
    expect(done.state).toBe('done')
    expect(done.finished_at).toBe(isoNow())
    expect(tools.workitem_list({ state: 'done' }).map((item) => item.id)).toEqual(['w1'])
  })

  it('queued → cancelled 走通：reason 落库、写 finished_at', () => {
    create()
    advance(1000)
    const cancelled = tools.workitem_cancel({ id: 'w1', reason: ' 需求已撤回 ' })
    expect(cancelled.state).toBe('cancelled')
    expect(cancelled.reason).toBe('需求已撤回')
    expect(cancelled.finished_at).toBe(isoNow())
    expect(cancelled.updated_at).toBe(isoNow())
    expect(tools.workitem_list({ state: 'cancelled' }).map((item) => item.id)).toEqual(['w1'])
  })

  it('working → cancelled 走通并清租约', () => {
    create()
    claim('w1', 'lease-w1')
    advance(1000)
    const cancelled = tools.workitem_cancel({ id: 'w1' })
    expect(cancelled.state).toBe('cancelled')
    expect(cancelled.lease_id).toBeNull()
    expect(cancelled.lease_until).toBeNull()
    expect(cancelled.reason).toBeNull()
    expect(cancelled.finished_at).toBe(isoNow())
  })
})

describe('AC③ requires_review=false 提交即 done', () => {
  it('免审工单 working 提交直接 done，不进 in_review，写 finished_at 与 outputs', () => {
    const created = create({ requires_review: false })
    expect(created.requires_review).toBe(false)
    claim('w1', 'lease-w1')
    advance(1000)
    const submitted = tools.workitem_submit({
      id: 'w1',
      lease_id: 'lease-w1',
      output_content: '完成',
      outputs: [{ id: 'o1', title: '报告', kind: 'md', path: 'out/report.md' }],
    })
    expect(submitted.state).toBe('done')
    expect(submitted.finished_at).toBe(isoNow())
    expect(submitted.outputs).toEqual([{ id: 'o1', title: '报告', kind: 'md', path: 'out/report.md' }])
    expect(submitted.lease_id).toBeNull()
    expect(tools.workitem_list({ state: 'in_review' })).toEqual([])
  })

  it('requires_review=true 提交落 in_review，finished_at 仍为空', () => {
    create({ requires_review: true })
    claim('w1', 'lease-w1')
    const submitted = tools.workitem_submit({ id: 'w1', lease_id: 'lease-w1', output_content: '完成' })
    expect(submitted.state).toBe('in_review')
    expect(submitted.finished_at).toBeNull()
  })
})

describe('AC② 非法状态迁移被拒绝', () => {
  it('agent 从 queued 提交被拒，错误可读（带当前状态与 working 限制）', () => {
    create()
    const failure = workitemError(() =>
      tools.workitem_submit({ id: 'w1', lease_id: 'lease-w1', output_content: '完成' }),
    )
    expect(failure.code).toBe('invalid_transition')
    expect(failure.field).toBe('state')
    expect(failure.message).toContain('queued')
    expect(failure.message).toContain('agent 承接的工单只能从 working 提交')
    expect(failure.message).toContain('in_review')
    expect(tools.workitem_get({ id: 'w1' }).state).toBe('queued')
  })

  it('人承接的工单也不能从 in_review / 终态提交', () => {
    create({ to: 'human:web', requires_review: true })
    tools.workitem_submit({ id: 'w1', output_content: '人处理完了' })
    const inReview = workitemError(() => tools.workitem_submit({ id: 'w1', output_content: '再交一次' }))
    expect(inReview.code).toBe('invalid_transition')
    expect(inReview.message).toContain('in_review')

    create({ to: 'human', requires_review: false })
    tools.workitem_submit({ id: 'w2', output_content: '人处理完了' })
    const done = workitemError(() => tools.workitem_submit({ id: 'w2', output_content: '再交一次' }))
    expect(done.code).toBe('invalid_transition')
    expect(done.message).toContain('done')
  })

  it('update 在 in_review 可以改（agent 审核中也能更新）；done / 终态被拒且字段没被改', () => {
    create()
    claim('w1')
    tools.workitem_submit({ id: 'w1', lease_id: 'lease-w1', output_content: '完成' })

    // in_review：lease 已清空，agent 不带 lease 也能更新标题 / 内容
    const updatedInReview = tools.workitem_update({
      id: 'w1',
      title: '审核中改过的标题',
      input_content: '## 审核中补充',
    })
    expect(updatedInReview.state).toBe('in_review')
    expect(updatedInReview.title).toBe('审核中改过的标题')
    expect(updatedInReview.input_content).toBe('## 审核中补充')
    expect(updatedInReview.lease_id).toBeNull()

    approve('w1')
    const done = workitemError(() => tools.workitem_update({ id: 'w1', title: '再改' }))
    expect(done.code).toBe('invalid_transition')
    expect(done.message).toContain('done')
    expect(tools.workitem_get({ id: 'w1' }).title).toBe('审核中改过的标题')
  })

  it('agent 审核中可再次 submit 更新交付内容（状态保持 in_review、无需 lease）', () => {
    create({ requires_review: true })
    claim('w1', 'lease-w1')
    tools.workitem_submit({ id: 'w1', lease_id: 'lease-w1', output_content: '初版' })

    const resubmitted = tools.workitem_submit({ id: 'w1', output_content: '按审核意见更新' })
    expect(resubmitted.state).toBe('in_review')
    expect(resubmitted.output_content).toBe('按审核意见更新')
    expect(resubmitted.lease_id).toBeNull()
    expect(resubmitted.finished_at).toBeNull()
    expect(tools.workitem_get({ id: 'w1' }).output_content).toBe('按审核意见更新')
  })

  it('cancel 在 in_review / done 上被拒，终态 submit 被拒', () => {
    create()
    claim('w1')
    tools.workitem_submit({ id: 'w1', lease_id: 'lease-w1', output_content: '完成' })

    const inReview = workitemError(() => tools.workitem_cancel({ id: 'w1' }))
    expect(inReview.code).toBe('invalid_transition')
    expect(inReview.message).toContain('不能从 in_review 迁移到 cancelled')
    expect(inReview.message).toContain('允许的迁移：done / queued')

    approve('w1')
    const doneCancel = workitemError(() => tools.workitem_cancel({ id: 'w1' }))
    expect(doneCancel.code).toBe('invalid_transition')
    expect(doneCancel.message).toContain('终态没有可用的迁移')

    const doneSubmit = workitemError(() =>
      tools.workitem_submit({ id: 'w1', lease_id: 'lease-w1', output_content: '重交' }),
    )
    expect(doneSubmit.code).toBe('invalid_transition')
    expect(doneSubmit.message).toContain('done')

    create({ title: '会失败的', to: 'dev' })
    claim('w2')
    failFixture('w2', '测试失败')
    const failedCancel = workitemError(() => tools.workitem_cancel({ id: 'w2' }))
    expect(failedCancel.code).toBe('invalid_transition')
    expect(failedCancel.message).toContain('failed')
  })
})

describe('AC② blocked_by 成环被拒绝并给出可读错误', () => {
  it('update 把两张工单连成环被拒，错误画出环、整笔回滚', () => {
    const a = create({ title: 'A' })
    const b = create({ title: 'B', blocked_by: [a.id] })
    expect(b.blocked_by).toEqual(['w1'])

    const cycle = workitemError(() =>
      tools.workitem_update({ id: 'w1', title: 'A2', blocked_by: ['w2'] }),
    )
    expect(cycle.code).toBe('blocked_by_cycle')
    expect(cycle.field).toBe('blocked_by')
    expect(cycle.message).toContain('blocked_by 成环：w1 → w2 → w1')
    expect(cycle.message).toContain('无环')

    const reloaded = tools.workitem_get({ id: 'w1' })
    expect(reloaded.title).toBe('A')
    expect(reloaded.blocked_by).toEqual([])
  })

  it('三环与自环也被拒', () => {
    create({ title: 'A' })
    create({ title: 'B', blocked_by: ['w1'] })
    create({ title: 'C', blocked_by: ['w2'] })

    const three = workitemError(() => tools.workitem_update({ id: 'w1', blocked_by: ['w3'] }))
    expect(three.code).toBe('blocked_by_cycle')
    expect(three.message).toContain('w1 → w3 → w2 → w1')

    const self = workitemError(() => tools.workitem_update({ id: 'w1', blocked_by: ['w1'] }))
    expect(self.code).toBe('blocked_by_cycle')
    expect(self.message).toContain('w1 → w1')
    expect(tools.workitem_get({ id: 'w1' }).blocked_by).toEqual([])
  })

  it('无环更新能落库：DAG 可以，改依赖是整份替换不是追加', () => {
    create({ title: 'A' })
    create({ title: 'B', blocked_by: ['w1'] })
    create({ title: 'C', blocked_by: ['w1'] })

    const merged = tools.workitem_update({ id: 'w3', blocked_by: ['w1', 'w2'] })
    expect(merged.blocked_by).toEqual(['w1', 'w2'])

    const replaced = tools.workitem_update({ id: 'w3', blocked_by: ['w2'] })
    expect(replaced.blocked_by).toEqual(['w2'])
  })

  it('blocked_by 引用不存在或别项目的工单被拒，错误带字段名', () => {
    create({ title: 'A' })

    const missing = workitemError(() => tools.workitem_update({ id: 'w1', blocked_by: ['w-missing'] }))
    expect(missing.code).toBe('invalid_argument')
    expect(missing.field).toBe('blocked_by')
    expect(missing.message).toContain('w-missing')

    seedProject(db, 'proj-2', 'prod-1', 2)
    tools.workitem_create({
      project_id: 'proj-2',
      title: '别的项目',
      input_content: '内容',
      to: 'dev',
    })
    const cross = workitemError(() => tools.workitem_update({ id: 'w1', blocked_by: ['w2'] }))
    expect(cross.code).toBe('invalid_argument')
    expect(cross.field).toBe('blocked_by')
    expect(cross.message).toContain('不在项目 proj-1')
    expect(tools.workitem_get({ id: 'w1' }).blocked_by).toEqual([])
  })

  it('create 带 blocked_by 同样校验，失败时整笔不落库', () => {
    create({ title: 'A' })
    const failure = workitemError(() =>
      tools.workitem_create({
        project_id: 'proj-1',
        title: 'B',
        input_content: '内容',
        to: 'dev',
        blocked_by: ['w-missing'],
      }),
    )
    expect(failure.field).toBe('blocked_by')
    expect(tools.workitem_list().map((item) => item.id)).toEqual(['w1'])
  })
})

describe('workitem_update 口径（方案 §2.5）', () => {
  it('queued 上改 title / input_content / inputs / requires_review / blocked_by；updated_at 变、created_at 不变', () => {
    create({ inputs: [{ id: 'f1', title: '旧输入', kind: 'md', path: 'in/a.md' }] })
    advance(1000)
    const updated = tools.workitem_update({
      id: 'w1',
      title: '  新标题  ',
      input_content: '新内容',
      inputs: [{ id: 'f2', title: '新输入', kind: 'txt', path: 'in/b.txt' }],
      requires_review: false,
      blocked_by: [],
    })
    expect(updated.title).toBe('新标题')
    expect(updated.input_content).toBe('新内容')
    expect(updated.inputs).toEqual([{ id: 'f2', title: '新输入', kind: 'txt', path: 'in/b.txt' }])
    expect(updated.requires_review).toBe(false)
    expect(updated.blocked_by).toEqual([])
    expect(updated.created_at).toBe(NOW)
    expect(updated.updated_at).toBe(isoNow())
    expect(updated.state).toBe('queued')
  })

  it('working 且非 human：update 必须带匹配的 lease_id，缺了报 invalid_argument、错了报 lease_lost', () => {
    create()
    claim('w1', 'lease-w1')
    advance(1000)

    const missing = workitemError(() => tools.workitem_update({ id: 'w1', title: '改标题' }))
    expect(missing.code).toBe('invalid_argument')
    expect(missing.field).toBe('lease_id')
    expect(missing.message).toContain('lease_id')
    expect(tools.workitem_get({ id: 'w1' }).title).toBe('写方案')

    // 租约对不上（方案 §2.5：working 且带匹配的 lease_id）→ 409 lease_lost 语义、不落库
    const wrongLease = workitemError(() =>
      tools.workitem_update({ id: 'w1', lease_id: 'lease-other', title: '改标题' }),
    )
    expect(wrongLease.code).toBe('lease_lost')
    expect(wrongLease.field).toBe('lease_id')
    expect(wrongLease.message).toContain('lease_lost')
    const untouched = tools.workitem_get({ id: 'w1' })
    expect(untouched.title).toBe('写方案')
    expect(untouched.updated_at).toBe(NOW)

    const updated = tools.workitem_update({ id: 'w1', lease_id: 'lease-w1', title: '改标题' })
    expect(updated.title).toBe('改标题')
    expect(updated.state).toBe('working')
    expect(updated.lease_id).toBe('lease-w1')
  })

  it('working 改 blocked_by 集合变了：回到 queued 并清租约，started_at 保留', () => {
    create({ title: 'A' })
    create({ title: 'B' })
    claim('w1', 'lease-w1')
    advance(1000)

    const requeued = tools.workitem_update({ id: 'w1', lease_id: 'lease-w1', blocked_by: ['w2'] })
    expect(requeued.state).toBe('queued')
    expect(requeued.blocked_by).toEqual(['w2'])
    expect(requeued.lease_id).toBeNull()
    expect(requeued.lease_until).toBeNull()
    expect(requeued.started_at).toBe(NOW)
    expect(requeued.updated_at).toBe(isoNow())
  })

  it('working 改 blocked_by 但集合没变：仍是 working', () => {
    create({ title: 'B' })
    create({ title: 'A', blocked_by: ['w1'] })
    claim('w2', 'lease-w2')

    const updated = tools.workitem_update({
      id: 'w2',
      lease_id: 'lease-w2',
      blocked_by: ['w1'],
      title: 'A2',
    })
    expect(updated.state).toBe('working')
    expect(updated.title).toBe('A2')
    expect(updated.blocked_by).toEqual(['w1'])
    expect(updated.lease_id).toBe('lease-w2')
  })

  it('human 承接的 working 工单可不带 lease_id 更新', () => {
    create({ to: 'human:web' })
    claim('w1', 'lease-w1')
    const updated = tools.workitem_update({ id: 'w1', title: '人改标题' })
    expect(updated.title).toBe('人改标题')
    expect(updated.state).toBe('working')
  })

  it('没有可改的字段被拒；字段校验失败报错带字段名', () => {
    create()
    const empty = workitemError(() => tools.workitem_update({ id: 'w1' }))
    expect(empty.code).toBe('invalid_argument')
    expect(empty.field).toBe('fields')
    expect(empty.message).toContain('至少要改一项')

    const blankTitle = workitemError(() => tools.workitem_update({ id: 'w1', title: '  ' }))
    expect(blankTitle.field).toBe('title')
    expect(blankTitle.message).toContain('title')

    const badLease = workitemError(() => tools.workitem_update({ id: 'w1', lease_id: 42 as never, title: 't' }))
    expect(badLease.field).toBe('lease_id')
  })
})

describe('workitem_submit 与 AC⑤ lease_id 匹配（方案 §2.5）', () => {
  it('agent 承接提交必须带 lease_id，缺了报错带字段名，工单不动', () => {
    create()
    claim('w1', 'lease-w1')
    const missing = workitemError(() => tools.workitem_submit({ id: 'w1', output_content: '完成' }))
    expect(missing.code).toBe('invalid_argument')
    expect(missing.field).toBe('lease_id')
    expect(missing.message).toContain('lease_id')
    expect(tools.workitem_get({ id: 'w1' }).state).toBe('working')
    expect(tools.workitem_get({ id: 'w1' }).output_content).toBe('')
  })

  it('lease_id 对不上（上一轮 / 别的租约）报 lease_lost，整笔不落库；对上了才落库', () => {
    create()
    claim('w1', 'lease-w1')
    advance(1000)
    const before = tools.workitem_get({ id: 'w1' })
    const wrong = workitemError(() =>
      tools.workitem_submit({
        id: 'w1',
        lease_id: 'lease-from-previous-attempt',
        output_content: '完成',
      }),
    )
    expect(wrong.code).toBe('lease_lost')
    expect(wrong.field).toBe('lease_id')
    expect(wrong.message).toContain('lease_lost')
    expect(tools.workitem_get({ id: 'w1' })).toEqual(before)

    const submitted = tools.workitem_submit({
      id: 'w1',
      lease_id: 'lease-w1',
      output_content: '完成',
    })
    expect(submitted.state).toBe('in_review')
    expect(submitted.lease_id).toBeNull()
    expect(submitted.output_content).toBe('完成')
  })

  it('human 承接从 queued 提交，不带 lease_id：免审 → done，写 finished_at', () => {
    create({ to: 'human:web', requires_review: false })
    // 人承接的工单正常留在 queued（方案 §2.2 不派发），不用夹具 claim 就能提交（Leader 裁定）
    expect(tools.workitem_get({ id: 'w1' }).state).toBe('queued')
    advance(1000)
    const submitted = tools.workitem_submit({ id: 'w1', output_content: '人处理完了' })
    expect(submitted.state).toBe('done')
    expect(submitted.output_content).toBe('人处理完了')
    expect(submitted.finished_at).toBe(isoNow())
    expect(submitted.lease_id).toBeNull()
  })

  it('human 承接从 queued 提交：需审 → in_review，不带 lease_id，outputs 照落', () => {
    create({ to: 'human', requires_review: true })
    advance(1000)
    const submitted = tools.workitem_submit({
      id: 'w1',
      output_content: '人处理完了',
      outputs: [{ id: 'o1', title: '交付', kind: 'md', path: 'out/a.md' }],
    })
    expect(submitted.state).toBe('in_review')
    expect(submitted.finished_at).toBeNull()
    expect(submitted.outputs).toEqual([{ id: 'o1', title: '交付', kind: 'md', path: 'out/a.md' }])
  })

  it('human 承接从 working 提交：需审 → in_review，清 lease', () => {
    create({ to: 'human:web', requires_review: true })
    claim('w1', 'lease-w1')
    const submitted = tools.workitem_submit({ id: 'w1', output_content: '人处理完了' })
    expect(submitted.state).toBe('in_review')
    expect(submitted.lease_id).toBeNull()
    expect(submitted.lease_until).toBeNull()
  })

  it('output_content 必填、outputs 项缺字段时报错带字段名（含下标路径）', () => {
    create()
    claim('w1', 'lease-w1')

    const blankOutput = workitemError(() =>
      tools.workitem_submit({ id: 'w1', lease_id: 'lease-w1', output_content: '   ' }),
    )
    expect(blankOutput.field).toBe('output_content')
    expect(blankOutput.message).toContain('output_content')

    const badOutputs = workitemError(() =>
      tools.workitem_submit({
        id: 'w1',
        lease_id: 'lease-w1',
        output_content: '完成',
        outputs: [{ id: 'o1', title: '报告', kind: 'md' } as never],
      }),
    )
    expect(badOutputs.field).toBe('outputs[0].path')
    expect(badOutputs.message).toContain('outputs[0].path')
  })

  it('不存在的工单报 not_found，消息带 id', () => {
    const missing = workitemError(() => tools.workitem_submit({ id: 'w-missing', lease_id: 'l', output_content: '完成' }))
    expect(missing.code).toBe('not_found')
    expect(missing.field).toBe('id')
    expect(missing.message).toContain('w-missing')
  })
})

describe('AC④ 入参校验与错误路径（报错含字段名）', () => {
  it('workitem_create 必填项缺失时逐个点名', () => {
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ project_id: 'proj-1', input_content: '内容', to: 'dev' }, 'title'],
      [{ title: '标题', input_content: '内容', to: 'dev' }, 'project_id'],
      [{ project_id: 'proj-1', title: '标题', to: 'dev' }, 'input_content'],
      [{ project_id: 'proj-1', title: '标题', input_content: '内容' }, 'to'],
    ]
    for (const [args, field] of cases) {
      const failure = workitemError(() => tools.workitem_create(args as never))
      expect(failure.code, field).toBe('invalid_argument')
      expect(failure.field, field).toBe(field)
      expect(failure.message, field).toContain(field)
    }
  })

  it('project_id 不存在时点名字段与项目；失败不落半截行', () => {
    const missingProject = workitemError(() =>
      tools.workitem_create({
        project_id: 'proj-nope',
        title: '标题',
        input_content: '内容',
        to: 'dev',
      }),
    )
    expect(missingProject.code).toBe('invalid_argument')
    expect(missingProject.field).toBe('project_id')
    expect(missingProject.message).toContain('proj-nope')
    const total = db.prepare('SELECT count(*) AS total FROM workitems').get() as { total?: unknown }
    expect(total.total).toBe(0)
  })

  it('requires_review / to / inputs 类型错误报错带字段名', () => {
    const badReview = workitemError(() =>
      tools.workitem_create({
        project_id: 'proj-1',
        title: '标题',
        input_content: '内容',
        to: 'dev',
        requires_review: 'yes' as never,
      }),
    )
    expect(badReview.field).toBe('requires_review')
    expect(badReview.message).toContain('requires_review')

    const badTo = workitemError(() =>
      tools.workitem_create({
        project_id: 'proj-1',
        title: '标题',
        input_content: '内容',
        to: 7 as never,
      }),
    )
    expect(badTo.field).toBe('to')
    expect(badTo.message).toContain('to')

    const badInputs = workitemError(() =>
      tools.workitem_create({
        project_id: 'proj-1',
        title: '标题',
        input_content: '内容',
        to: 'dev',
        inputs: [{ id: 'f1', title: '', kind: 'md', path: 'a.md' }],
      }),
    )
    expect(badInputs.field).toBe('inputs[0].title')
    expect(badInputs.message).toContain('inputs[0].title')
  })

  it('workitem_get / update / cancel 的 id 缺失与不存在', () => {
    const noId = workitemError(() => tools.workitem_get({} as never))
    expect(noId.field).toBe('id')

    const getMissing = workitemError(() => tools.workitem_get({ id: 'w-missing' }))
    expect(getMissing.code).toBe('not_found')
    expect(getMissing.field).toBe('id')
    expect(getMissing.message).toContain('w-missing')

    const updateMissing = workitemError(() => tools.workitem_update({ id: 'w-missing', title: 'x' }))
    expect(updateMissing.code).toBe('not_found')
    expect(updateMissing.message).toContain('w-missing')

    const cancelMissing = workitemError(() => tools.workitem_cancel({ id: 'w-missing' }))
    expect(cancelMissing.code).toBe('not_found')
    expect(cancelMissing.message).toContain('w-missing')

    const cancelNoId = workitemError(() => tools.workitem_cancel({} as never))
    expect(cancelNoId.field).toBe('id')
  })

  it('六张工单都能被同一连接读回（工具不自开连接）', () => {
    create({ title: 'A' })
    create({ title: 'B' })
    expect(tools.workitem_list().length).toBe(2)
  })
})


describe('导出写入入口 writeWorkitem（dev03 复用）与持久化边界', () => {
  it('直接调 writeWorkitem 做 claim 这类状态迁移：queued → working 写 lease / attempt / started_at', () => {
    create()
    advance(1000)
    const claimed = writeWorkitem(db, 'w1', (current, workitemId) => {
      expect(current).not.toBeNull()
      expect(workitemId).toBe('w1')
      const item = current as WorkItem
      // 与 tools 同一套领域校验：claim 还是走状态图的 queued → working 边
      assertTransition(item.state, 'working', item.id)
      const claimedAt = isoNow()
      return {
        record: {
          ...item,
          state: 'working',
          lease_id: 'lease-claimed',
          lease_until: LEASE_UNTIL,
          attempt: item.attempt + 1,
          started_at: claimedAt,
          updated_at: claimedAt,
        },
      }
    })
    expect(claimed.state).toBe('working')
    expect(claimed.lease_id).toBe('lease-claimed')
    expect(claimed.lease_until).toBe(LEASE_UNTIL)
    expect(claimed.attempt).toBe(1)
    expect(claimed.started_at).toBe(isoNow())
    expect(tools.workitem_get({ id: 'w1' })).toEqual(claimed)
    // 六个工具在同一个入口写的库上接着往下走：claim 后 submit 能通
    const submitted = tools.workitem_submit({
      id: 'w1',
      lease_id: 'lease-claimed',
      output_content: '完成',
    })
    expect(submitted.state).toBe('in_review')
  })

  it('直接调 writeWorkitem 也能新建（传入生成函数），id 在事务里取', () => {
    const created = writeWorkitem(db, () => 'w-exported', (current, id) => {
      expect(current).toBeNull()
      const at = isoNow()
      return {
        record: {
          id,
          project_id: 'proj-1',
          title: '导出入口新建',
          input_content: '内容',
          inputs: [],
          from: 'human:web',
          to: 'dev',
          state: 'queued',
          requires_review: true,
          blocked_by: [],
          lease_id: null,
          lease_until: null,
          attempt: 0,
          max_attempts: 300,
          reason: null,
          output_content: '',
          outputs: [],
          created_at: at,
          updated_at: at,
          started_at: null,
          finished_at: null,
        },
      }
    })
    expect(created.id).toBe('w-exported')
    expect(tools.workitem_get({ id: 'w-exported' }).title).toBe('导出入口新建')
  })

  it('plan 抛错 / 落库到一半失败都整笔回滚：写入口不留半截行', () => {
    const created = create({ title: '原样' })

    // plan 里的领域校验抛错：行与边都不动
    const planFailure = workitemError(() =>
      writeWorkitem(db, 'w1', () => {
        throw new WorkitemError('invalid_transition', '模拟领域校验不过', 'state')
      }),
    )
    expect(planFailure.code).toBe('invalid_transition')
    expect(tools.workitem_get({ id: 'w1' })).toEqual(created)

    // 行已经 UPDATE、插依赖边时撞外键：整笔回滚，标题也回到原样
    const persistFailure = thrown(() =>
      writeWorkitem(db, 'w1', (current) => {
        const item = current as WorkItem
        return {
          record: { ...item, title: '改了一半', updated_at: isoNow() },
          blockedBy: ['missing-dep'],
        }
      }),
    )
    expect(persistFailure.message).toContain('FOREIGN KEY constraint failed')
    expect(tools.workitem_get({ id: 'w1' })).toEqual(created)
  })

  it('id 生成器给出重复 id 时报 conflict，不覆盖已有工单', () => {
    const fixedIdTools = createWorkitemTools({
      db,
      from: 'human:web',
      now: () => new Date(clockMs),
      nextId: () => 'w-dup',
    })
    const first = fixedIdTools.workitem_create({
      project_id: 'proj-1',
      title: '第一张',
      input_content: '内容',
      to: 'dev',
    })
    expect(first.id).toBe('w-dup')

    const conflict = workitemError(() =>
      fixedIdTools.workitem_create({
        project_id: 'proj-1',
        title: '第二张',
        input_content: '内容',
        to: 'dev',
      }),
    )
    expect(conflict.code).toBe('conflict')
    expect(conflict.field).toBe('id')
    expect(conflict.message).toContain('w-dup')
    expect(tools.workitem_get({ id: 'w-dup' }).title).toBe('第一张')
    expect(tools.workitem_list().map((item) => item.id)).toEqual(['w-dup'])
  })

  it('库里被写坏（坏 JSON / 非法 state）统一抛 WorkitemError(corrupt)', () => {
    create()
    db.prepare("UPDATE workitems SET inputs = 'not-json' WHERE id = 'w1'").run()
    const badJson = workitemError(() => tools.workitem_get({ id: 'w1' }))
    expect(badJson).toBeInstanceOf(WorkitemError)
    expect(badJson.code).toBe('corrupt')
    expect(badJson.field).toBe('inputs')
    expect(badJson.message).toContain('w1')
    expect(badJson.message).toContain('inputs')

    db.prepare("UPDATE workitems SET inputs = '[]', outputs = '{\"a\":1}' WHERE id = 'w1'").run()
    const notArray = workitemError(() => tools.workitem_get({ id: 'w1' }))
    expect(notArray.code).toBe('corrupt')
    expect(notArray.field).toBe('outputs')

    // state 有 CHECK 挡着；关掉 CHECK 造一个非法 state，证明读路径自己也校验枚举
    db.prepare("UPDATE workitems SET outputs = '[]' WHERE id = 'w1'").run()
    db.exec('PRAGMA ignore_check_constraints = ON')
    db.prepare("UPDATE workitems SET state = 'running' WHERE id = 'w1'").run()
    db.exec('PRAGMA ignore_check_constraints = OFF')
    const badState = workitemError(() => tools.workitem_get({ id: 'w1' }))
    expect(badState.code).toBe('corrupt')
    expect(badState.field).toBe('state')
    expect(badState.message).toContain('running')
  })

  it('blocked_by 读回按 JS 比较器再排一次，与 validateBlockedBy 同口径（集合没变不误判成变了）', () => {
    // 这两个 id 的 JS 排序（UTF-16）与 SQLite ORDER BY（UTF-8 字节序）相反：
    // JS: '😀'（0xD83D…）< '\uFF21'；SQLite BINARY: '\uFF21'（EF BC A1）< '😀'（F0 9F 98 80）
    const weirdIds: string[] = ['\uFF21', '😀']
    const weirdTools = createWorkitemTools({
      db,
      from: 'human:web',
      now: () => new Date(clockMs),
      nextId: () => weirdIds.shift() as string,
    })
    const first = weirdTools.workitem_create({
      project_id: 'proj-1',
      title: '甲',
      input_content: '内容',
      to: 'dev',
    })
    const second = weirdTools.workitem_create({
      project_id: 'proj-1',
      title: '乙',
      input_content: '内容',
      to: 'dev',
    })
    const expectedOrder = [second.id, first.id]
    expect(expectedOrder).toEqual([first.id, second.id].sort())

    const blocked = create({ blocked_by: [first.id, second.id] })
    expect(blocked.blocked_by).toEqual(expectedOrder)

    claim(blocked.id, 'lease-' + blocked.id)
    const updated = tools.workitem_update({
      id: blocked.id,
      lease_id: 'lease-' + blocked.id,
      blocked_by: [second.id, first.id],
      title: '改标题',
    })
    // 集合没变（只是入参顺序不同）：仍是 working，不会被误判成「改了 blocked_by」踢回 queued
    expect(updated.state).toBe('working')
    expect(updated.title).toBe('改标题')
    expect(updated.blocked_by).toEqual(expectedOrder)
  })
})
