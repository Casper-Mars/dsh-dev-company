/**
 * 审核决定（方案第三节 / §5.1 / §5.3）：通过 / 打回写 gate_decisions、打回必填 reason、状态门与幂等、
 * 决定后的会话唤醒（注入钩子）以及「走同一条串行队列、唤醒在队列外」两条边界。
 *
 * 对应卡片行为清单：
 * ① 通过、打回两条路径各写一条 gate_decisions，字段齐全（workitem_id / decision / decided_by / reason / create_time）；
 * ② 打回不带 reason 被拒（没带 / 空串 / 纯空白 / 非字符串），库不动、不唤醒；
 * ④b 通过走 onReviewApproved、打回走 onReviewRejected；钩子抛错不回滚已落库的决定；
 * ⑤ 只有 in_review 且 requires_review=true 的工单可以审核（其余状态 / 免审工单拒），重复决定不会多写。
 *
 * 这里只用一张临时 SQLite 库 + runtime，不接调度器（唤醒钩子是 spy）；卡片回调那一半在
 * tests/im-card.spec.ts（同一个 decide）。
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { WorkItem } from '../src/domain/workitem.js'
import {
  createReviewDecider,
  type ReviewDecider,
  type ReviewWakeHookName,
  type ReviewWakeHooks,
} from '../src/runtime/review.js'
import { createWorkitemRuntime, type WorkitemRuntime } from '../src/runtime/workitem-runtime.js'
import { listGateDecisions } from '../src/store/gate-decision-rows.js'
import { openStoreAndMigrate } from '../src/store/migrate.js'
import type { WorkitemCreateArgs } from '../src/tools/workitem-tools.js'

const NOW = '2026-01-01T00:00:00.000Z'

let dir: string
let db: DatabaseSync
let clockMs: number
let idSeq: number
let runtime: WorkitemRuntime
let decider: ReviewDecider
let wakes: Array<{ hook: ReviewWakeHookName; workitem_id: string }>
let wakeBehavior: (hook: ReviewWakeHookName, workitemId: string) => unknown
let warns: string[]

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'dev-company-review-'))
  db = openStoreAndMigrate(path.join(dir, 'store.db'))
  seedProduct(db, 'prod-1')
  seedProject(db, 'proj-1', 'prod-1')
  clockMs = Date.parse(NOW)
  idSeq = 0
  runtime = createWorkitemRuntime({
    db,
    from: 'human:web',
    now: () => new Date(clockMs),
    nextId: () => 'w' + ++idSeq,
  })
  wakes = []
  wakeBehavior = (): unknown => undefined
  warns = []
  decider = makeDecider(defaultWakeHooks())
})

afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

function seedProduct(handle: DatabaseSync, productId: string): void {
  handle
    .prepare(
      'INSERT INTO products (product_id, name, git_url, create_time, update_time) VALUES (?, ?, ?, ?, ?)',
    )
    .run(productId, '研发公司', 'https://example.com/dev-company.git', NOW, NOW)
}

function seedProject(handle: DatabaseSync, projectId: string, productId: string, seqNo = 1): void {
  handle
    .prepare(
      'INSERT INTO projects (project_id, product_id, seq_no, name, create_time, update_time) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run(projectId, productId, seqNo, '项目 ' + projectId, NOW, NOW)
}

function defaultWakeHooks(): ReviewWakeHooks {
  return {
    onReviewRejected: (workitemId: string): unknown => {
      wakes.push({ hook: 'onReviewRejected', workitem_id: workitemId })
      return wakeBehavior('onReviewRejected', workitemId)
    },
    onReviewApproved: (workitemId: string): unknown => {
      wakes.push({ hook: 'onReviewApproved', workitem_id: workitemId })
      return wakeBehavior('onReviewApproved', workitemId)
    },
  }
}

function makeDecider(wake?: ReviewWakeHooks): ReviewDecider {
  return createReviewDecider({
    runtime,
    db,
    now: () => new Date(clockMs),
    wake,
    warn: (message: string) => warns.push(message),
  })
}

/** 造一张进 in_review 的工单（人承接：从 queued 提交即可，不带 lease）。 */
async function createInReview(overrides: Partial<WorkitemCreateArgs> = {}): Promise<WorkItem> {
  const created = await runtime.workitem_create({
    project_id: 'proj-1',
    title: '写审核决定',
    input_content: '背景：方案第三节\n验收：通过 / 打回都写 gate_decisions',
    to: 'human:web',
    requires_review: true,
    ...overrides,
  })
  return runtime.workitem_submit({
    id: created.id,
    output_content: '做完了',
    outputs: [{ id: 'out-1', title: '报告.md', kind: 'report', path: 'outputs/report.md' }],
  })
}

describe('① 通过 / 打回写 gate_decisions', () => {
  it('通过：工单落 done，写一条字段齐全的 gate_decisions，唤醒 onReviewApproved', async () => {
    const item = await createInReview()
    expect(item.state).toBe('in_review')
    clockMs += 5_000

    const result = await decider.decide({
      workitem_id: item.id,
      decision: 'approve',
      decided_by: 'human:web',
    })

    expect(result.workitem.state).toBe('done')
    expect(result.workitem.finished_at).toBe(new Date(clockMs).toISOString())
    expect(result.workitem.updated_at).toBe(new Date(clockMs).toISOString())
    expect(result.workitem.reason).toBeNull()

    // 直接查表核字段：workitem_id / decision / decided_by / reason / create_time 都在
    const rows = db
      .prepare('SELECT id, workitem_id, decision, decided_by, reason, create_time FROM gate_decisions')
      .all()
    expect(rows).toHaveLength(1)
    const row = rows[0] as Record<string, unknown>
    expect(Number(row.id)).toBe(result.gate.id)
    expect(row.workitem_id).toBe(item.id)
    expect(row.decision).toBe('approve')
    expect(row.decided_by).toBe('human:web')
    expect(row.reason).toBeNull()
    expect(row.create_time).toBe(new Date(clockMs).toISOString())

    // 结果里的那一条与表里一致
    expect(result.gate).toEqual({
      id: result.gate.id,
      workitem_id: item.id,
      decision: 'approve',
      decided_by: 'human:web',
      reason: null,
      create_time: new Date(clockMs).toISOString(),
    })
    expect(listGateDecisions(db, item.id)).toEqual([result.gate])

    expect(result.wake).toEqual({ hook: 'onReviewApproved' })
    expect(wakes).toEqual([{ hook: 'onReviewApproved', workitem_id: item.id }])
  })

  it('通过 notify_session=false：钩子收到 notify=false，工单照常落 done；缺省为 notify=true', async () => {
    const seen: Array<{ id: string; notify: boolean }> = []
    const custom = makeDecider({
      onReviewApproved: (workitemId, options) => {
        seen.push({ id: workitemId, notify: options.notify })
      },
    })
    const first = await createInReview()
    const approved = await custom.decide({
      workitem_id: first.id,
      decision: 'approve',
      decided_by: 'human:web',
      notify_session: false,
    })
    expect(approved.workitem.state).toBe('done')
    expect(seen).toEqual([{ id: first.id, notify: false }])

    const second = await createInReview()
    await custom.decide({
      workitem_id: second.id,
      decision: 'approve',
      decided_by: 'human:web',
    })
    expect(seen).toEqual([
      { id: first.id, notify: false },
      { id: second.id, notify: true },
    ])
  })

  it('notify_session 非布尔值被拒（invalid_argument / field=notify_session），库不动、不唤醒', async () => {
    const item = await createInReview()
    await expect(
      decider.decide({
        workitem_id: item.id,
        decision: 'approve',
        decided_by: 'human:web',
        notify_session: 'yes' as unknown as boolean,
      }),
    ).rejects.toMatchObject({ code: 'invalid_argument', field: 'notify_session' })
    expect(runtime.workitem_get({ id: item.id }).state).toBe('in_review')
    expect(wakes).toEqual([])
  })

  it('打回：工单回 queued 带 reason，写一条 gate_decisions（reason 去首尾空白），唤醒 onReviewRejected', async () => {
    const item = await createInReview()
    clockMs += 7_000

    const result = await decider.decide({
      workitem_id: item.id,
      decision: 'reject',
      reason: '  缺验收证据  ',
      decided_by: 'human:web',
    })

    expect(result.workitem.state).toBe('queued')
    expect(result.workitem.reason).toBe('缺验收证据')
    expect(result.workitem.finished_at).toBeNull()
    expect(result.workitem.lease_id).toBeNull()
    expect(result.workitem.updated_at).toBe(new Date(clockMs).toISOString())

    expect(result.gate.decision).toBe('reject')
    expect(result.gate.workitem_id).toBe(item.id)
    expect(result.gate.decided_by).toBe('human:web')
    expect(result.gate.reason).toBe('缺验收证据')
    expect(result.gate.create_time).toBe(new Date(clockMs).toISOString())
    expect(listGateDecisions(db, item.id)).toEqual([result.gate])

    expect(result.wake).toEqual({ hook: 'onReviewRejected' })
    expect(wakes).toEqual([{ hook: 'onReviewRejected', workitem_id: item.id }])
  })

  it('通过时带了 reason 也记进 gate_decisions，但工单 reason 清空', async () => {
    const item = await createInReview()
    const result = await decider.decide({
      workitem_id: item.id,
      decision: 'approve',
      reason: '  备注：可以  ',
      decided_by: 'human:web',
    })
    expect(result.gate.reason).toBe('备注：可以')
    expect(result.workitem.reason).toBeNull()
  })

  it('decided_by 去首尾空白后落库', async () => {
    const item = await createInReview()
    const result = await decider.decide({
      workitem_id: item.id,
      decision: 'approve',
      decided_by: '  human:web  ',
    })
    expect(result.gate.decided_by).toBe('human:web')
  })
})

describe('② 打回必须填 reason', () => {
  it('没带 / null / 空串 / 纯空白都拒：不落库、不改状态、不唤醒', async () => {
    const item = await createInReview()
    for (const reason of [undefined, null, '', '   ']) {
      await expect(
        decider.decide({
          workitem_id: item.id,
          decision: 'reject',
          reason,
          decided_by: 'human:web',
        }),
      ).rejects.toMatchObject({ code: 'invalid_argument', field: 'reason' })
      expect(runtime.workitem_get({ id: item.id }).state).toBe('in_review')
    }
    expect(listGateDecisions(db, item.id)).toEqual([])
    expect(wakes).toEqual([])
  })

  it('reason 不是字符串也被拒', async () => {
    const item = await createInReview()
    await expect(
      decider.decide({
        workitem_id: item.id,
        decision: 'reject',
        reason: 42 as unknown as string,
        decided_by: 'human:web',
      }),
    ).rejects.toMatchObject({ code: 'invalid_argument', field: 'reason' })
    expect(listGateDecisions(db, item.id)).toEqual([])
    expect(wakes).toEqual([])
  })

  it('decided_by / decision / workitem_id 的入参校验', async () => {
    const item = await createInReview()
    await expect(
      decider.decide({ workitem_id: item.id, decision: 'approve', decided_by: '  ' }),
    ).rejects.toMatchObject({ code: 'invalid_argument', field: 'decided_by' })
    await expect(
      decider.decide({
        workitem_id: item.id,
        decision: 'pass' as unknown as 'approve',
        decided_by: 'human:web',
      }),
    ).rejects.toMatchObject({ code: 'invalid_argument', field: 'decision' })
    await expect(
      decider.decide({ workitem_id: 'w_missing', decision: 'approve', decided_by: 'human:web' }),
    ).rejects.toMatchObject({ code: 'not_found', field: 'id' })
    expect(db.prepare('SELECT COUNT(*) AS n FROM gate_decisions').get()).toEqual({ n: 0 })
    expect(wakes).toEqual([])
  })
})

describe('④b 唤醒钩子', () => {
  it('钩子抛错不回滚已落库的决定：warn 一行、结果带 error、wake 不再重试', async () => {
    const item = await createInReview()
    wakeBehavior = (): unknown => {
      throw new Error('调度器坏了')
    }
    const result = await decider.decide({
      workitem_id: item.id,
      decision: 'reject',
      reason: '再改一版',
      decided_by: 'human:web',
    })
    expect(result.workitem.state).toBe('queued')
    expect(listGateDecisions(db, item.id)).toHaveLength(1)
    expect(result.wake).toEqual({ hook: 'onReviewRejected', error: '调度器坏了' })
    expect(warns.some((message) => message.includes('调度器坏了'))).toBe(true)
  })

  it('没注入唤醒钩子时只落库，不报错', async () => {
    const bare = makeDecider(undefined)
    const item = await createInReview()
    const result = await bare.decide({
      workitem_id: item.id,
      decision: 'approve',
      decided_by: 'human:web',
    })
    expect(result.workitem.state).toBe('done')
    expect(result.wake).toEqual({ hook: null })
    expect(listGateDecisions(db, item.id)).toHaveLength(1)
    expect(wakes).toEqual([])
  })

  it('唤醒在队列外触发：钩子里再调 runtime.runWrite 不会撞队列重入', async () => {
    const item = await createInReview()
    let reentered: string | undefined
    wakeBehavior = (): unknown => {
      const pending = runtime.runWrite(() => {
        reentered = 'ok'
        return reentered
      })
      return pending
    }
    const result = await decider.decide({
      workitem_id: item.id,
      decision: 'approve',
      decided_by: 'human:web',
    })
    expect(reentered).toBe('ok')
    expect(result.wake).toEqual({ hook: 'onReviewApproved' })
  })
})

describe('⑤ 状态门与幂等', () => {
  it('只有 in_review 的工单可以审核：queued 工单被拒，不落库不唤醒', async () => {
    const queued = await runtime.workitem_create({
      project_id: 'proj-1',
      title: '还没提交',
      input_content: '还在 queued',
      to: 'human:web',
      requires_review: true,
    })
    await expect(
      decider.decide({ workitem_id: queued.id, decision: 'approve', decided_by: 'human:web' }),
    ).rejects.toMatchObject({ code: 'invalid_transition', field: 'state' })
    await expect(
      decider.decide({
        workitem_id: queued.id,
        decision: 'reject',
        reason: '为什么',
        decided_by: 'human:web',
      }),
    ).rejects.toMatchObject({ code: 'invalid_transition', field: 'state' })
    expect(listGateDecisions(db, queued.id)).toEqual([])
    expect(wakes).toEqual([])
  })

  it('重复决定被状态门拒：同一张工单只有第一次落库、只唤醒一次', async () => {
    const item = await createInReview()
    await decider.decide({ workitem_id: item.id, decision: 'approve', decided_by: 'human:web' })
    await expect(
      decider.decide({ workitem_id: item.id, decision: 'approve', decided_by: 'human:web' }),
    ).rejects.toMatchObject({ code: 'invalid_transition', field: 'state' })
    await expect(
      decider.decide({
        workitem_id: item.id,
        decision: 'reject',
        reason: '晚了',
        decided_by: 'human:web',
      }),
    ).rejects.toMatchObject({ code: 'invalid_transition', field: 'state' })
    expect(listGateDecisions(db, item.id)).toHaveLength(1)
    expect(wakes).toEqual([{ hook: 'onReviewApproved', workitem_id: item.id }])
  })

  it('打回后重新提交可以再审核：两次决定按序落库，唤醒各走各的钩子', async () => {
    const item = await createInReview()
    await decider.decide({
      workitem_id: item.id,
      decision: 'reject',
      reason: '补测试',
      decided_by: 'human:web',
    })
    await expect(
      decider.decide({ workitem_id: item.id, decision: 'approve', decided_by: 'human:web' }),
    ).rejects.toMatchObject({ code: 'invalid_transition' })
    clockMs += 1_000
    await runtime.workitem_submit({
      id: item.id,
      output_content: '补了测试',
      outputs: [{ id: 'out-2', title: '报告.md', kind: 'report', path: 'outputs/report.md' }],
    })
    const result = await decider.decide({
      workitem_id: item.id,
      decision: 'approve',
      decided_by: 'human:web',
    })
    expect(result.workitem.state).toBe('done')
    expect(listGateDecisions(db, item.id).map((row) => row.decision)).toEqual([
      'reject',
      'approve',
    ])
    expect(wakes.map((wake) => wake.hook)).toEqual(['onReviewRejected', 'onReviewApproved'])
  })

  it('requires_review=false 的工单不走审核（提交即 done，审核被拒）', async () => {
    const created = await runtime.workitem_create({
      project_id: 'proj-1',
      title: '免审工单',
      input_content: '不需要人审',
      to: 'human:web',
      requires_review: false,
    })
    const submitted = await runtime.workitem_submit({
      id: created.id,
      output_content: '直接交付',
    })
    expect(submitted.state).toBe('done')
    await expect(
      decider.decide({ workitem_id: created.id, decision: 'approve', decided_by: 'human:web' }),
    ).rejects.toMatchObject({ code: 'invalid_transition', field: 'requires_review' })
    expect(listGateDecisions(db, created.id)).toEqual([])
    expect(wakes).toEqual([])
  })
})

describe('决定走 runtime 的同一条串行队列（不绕队列）', () => {
  it('队列被占用时决定等待，期间库不变；放行后才落库', async () => {
    const item = await createInReview()
    let release: (() => void) | undefined
    let started: (() => void) | undefined
    const startedPromise = new Promise<void>((resolve) => {
      started = resolve
    })
    const hold = runtime.runWrite(
      () =>
        new Promise<void>((resolve) => {
          release = resolve
          started?.()
        }),
    )
    await startedPromise
    let settled = false
    const pending = decider
      .decide({ workitem_id: item.id, decision: 'approve', decided_by: 'human:web' })
      .then((result) => {
        settled = true
        return result
      })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(settled).toBe(false)
    expect(runtime.workitem_get({ id: item.id }).state).toBe('in_review')
    expect(listGateDecisions(db, item.id)).toEqual([])
    release?.()
    await hold
    const result = await pending
    expect(result.workitem.state).toBe('done')
    expect(listGateDecisions(db, item.id)).toHaveLength(1)
  })
})
