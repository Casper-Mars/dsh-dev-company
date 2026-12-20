/**
 * 会话调度器（方案 §2.1 / §2.2 / §2.3）：候选查询、认领、ensureSession、followup 与五种触发时机。
 *
 * 对应卡片行为清单（每条一个小节）：
 * ① 同一会话两条 queued 只派第一条，第一条 done 后才派第二条；
 * ② 两个 preset 各自成会话，sessionId 形如 `<project_id>--<preset>`，已有会话被 resume 而不是重建；
 * ③ followup 内容含 id / lease_id / title / input_content / inputs；
 * ④ `to=human` 不建会话、不派发、工单留在 queued；
 * ⑤ followup 失败后工单回 queued 且租约被清（ensure 失败同口径）；到 attempt 上限则落 failed
 *    （reason=dispatch_failed，与 lease_expired 区分）；
 * ⑥ 五种触发时机各一例：新工单创建 / blocked_by 解锁 / 审核打回 / Host 启动 / 租约回收与重试；
 * ⑦ 并发：pass 单飞——两个角色映射同一个 preset 时并发触发也只能派出一条 working；
 * ⑧ 单飞链的边界：一轮抛错不挡后一轮（只有那一轮 reject）、重入被拒（DispatchReentrancyError）而非挂死、
 *   轮里注册的延后回调再调钩子正常排队（令牌 settle 后置 done，不误报重入）。
 *
 * 宿主服务（agents / sessionPersistence / agentPresets / agentDefaultModel）用最小结构替身，
 * 会话确保用真的 `ensureSession`（依赖注入这些替身），所以这里跑到的是真接线：
 * 会话号、resume 不重建、cwd 与 preset 的落点都验到。
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import type { UserMessage } from '@deepseek-ai/dsh-llm/message'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { WorkItem } from '../src/domain/workitem.js'
import {
  DispatchReentrancyError,
  createSessionDispatcher,
  createSessionLiveProbe,
  presetOfRole,
  type DispatchPass,
  type RolePresetMap,
  type SessionDispatcher,
  type SessionDispatcherDeps,
} from '../src/runtime/dispatch.js'
import {
  ensureSession,
  type EnsureAgent,
  type EnsureAgentsLike,
  type EnsureCreateOptions,
  type EnsureResumeOptions,
  type EnsureSessionDeps,
  type EnsureSessionHeader,
} from '../src/runtime/session-ensure.js'
import {
  DISPATCH_FAILED_REASON,
  createWorkitemRuntime,
  type SessionLiveProbe,
  type WorkitemRuntime,
} from '../src/runtime/workitem-runtime.js'
import { openStoreAndMigrate } from '../src/store/migrate.js'
import { writeWorkitem, type WorkitemCreateArgs } from '../src/tools/workitem-tools.js'

const NOW = '2026-01-01T00:00:00.000Z'
const LEASE_TTL_MS = 60_000
/** 新建会话的 cwd：工作区根（方案 §2.1，不按项目建子目录）。 */
const WORKSPACE_ROOT = '/workspace/root'
/** 方案 §5.2 的 `rolePreset` 配置口径（dev 映射到 dev-leader，其余同名）。 */
const ROLE_PRESET: RolePresetMap = { cto: 'cto', pm: 'pm', uiux: 'uiux', dev: 'dev-leader' }

interface FakeAgent extends EnsureAgent {
  readonly id: string
  followup(message: UserMessage): void
}

let dir: string
let db: DatabaseSync
let clockMs: number
let idSeq: number
let leaseSeq: number
let runtime: WorkitemRuntime
let dispatcher: SessionDispatcher
let live: Map<string, FakeAgent>
let persisted: Map<string, { header?: EnsureSessionHeader }>
let created: EnsureCreateOptions[]
let resumed: EnsureResumeOptions[]
let mountCalls: string[]
let deliveries: Array<{ agentId: string; text: string }>
let followupMessages: Array<{ id: string; message: UserMessage }>
let warns: string[]
let deliverBehavior: (agent: EnsureAgent, text: string) => void | Promise<void>
/** 会话 live 探针的可替换实现（测「回收段探针抛错」时换成会抛的那个）。 */
let probeBehavior: SessionLiveProbe
let healthyProbe: SessionLiveProbe

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'dev-company-dispatch-'))
  db = openStoreAndMigrate(path.join(dir, 'store.db'))
  seedProduct(db, 'prod-1')
  seedProject(db, 'proj-1', 'prod-1')
  clockMs = Date.parse(NOW)
  idSeq = 0
  leaseSeq = 0
  live = new Map()
  persisted = new Map()
  created = []
  resumed = []
  mountCalls = []
  deliveries = []
  followupMessages = []
  warns = []
  deliverBehavior = (agent: EnsureAgent, text: string): void => {
    deliveries.push({ agentId: agent.id, text })
  }
  // 会话 live 探针由本卡提供（agents.get(会话号) 命中即 live）；默认 healthy，用例可换成会抛的那个
  healthyProbe = createSessionLiveProbe({ agents: agentsLike, rolePreset: ROLE_PRESET })
  probeBehavior = healthyProbe
  runtime = createWorkitemRuntime({
    db,
    from: 'human:web',
    now: () => new Date(clockMs),
    nextId: () => 'w' + ++idSeq,
    nextLeaseId: () => 'lease-' + ++leaseSeq,
    leaseTtlMs: LEASE_TTL_MS,
    isSessionLive: (session) => probeBehavior(session),
  })
  dispatcher = makeDispatcher()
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

function advance(ms: number): void {
  clockMs += ms
}

function makeAgent(id: string): FakeAgent {
  return {
    id,
    followup: (message: UserMessage): void => {
      followupMessages.push({ id, message })
    },
  }
}

/** 宿主 agents 服务的最小替身：create / resume 都会拿 agentCtx 调 setup（验 preset 真挂上了）。 */
const agentsLike: EnsureAgentsLike = {
  get: (id: string): EnsureAgent | undefined => live.get(id),
  create: async (options: EnsureCreateOptions) => {
    created.push(options)
    const agent = makeAgent(options.sessionId)
    await options.setup?.({ agentId: agent.id })
    live.set(agent.id, agent)
    persisted.set(agent.id, {
      header: { cwd: options.meta?.cwd, agentPreset: options.meta?.agentPreset },
    })
    return { agent, dispose: async (): Promise<void> => {} }
  },
  resume: async (options: EnsureResumeOptions) => {
    resumed.push(options)
    const agent = makeAgent(options.resumeSessionId)
    await options.setup?.({ agentId: agent.id })
    live.set(agent.id, agent)
    return { agent, dispose: async (): Promise<void> => {} }
  },
}

function ensureDeps(): EnsureSessionDeps {
  return {
    agents: agentsLike,
    sessionPersistence: {
      stat: async (id: string) => persisted.get(id),
    },
    agentPresets: {
      resolve: async (id?: string) => ({ id: id ?? 'cto' }),
      mount: async (_agentCtx: unknown, id: string) => {
        mountCalls.push(id)
      },
    },
    agentDefaultModel: { currentSelection: () => ({ provider: 'deepseek', model: 'deepseek-chat' }) },
    cwd: WORKSPACE_ROOT,
    isDirectory: () => true,
    warn: (message: string) => warns.push(message),
  }
}

function makeDispatcher(overrides: Partial<SessionDispatcherDeps> = {}): SessionDispatcher {
  return createSessionDispatcher({
    runtime,
    ensureSession: (target) => ensureSession(target, ensureDeps()),
    rolePreset: ROLE_PRESET,
    deliver: (agent, text) => deliverBehavior(agent, text),
    warn: (message: string) => warns.push(message),
    ...overrides,
  })
}

async function createWorkitem(overrides: Partial<WorkitemCreateArgs> = {}): Promise<WorkItem> {
  return runtime.workitem_create({
    project_id: 'proj-1',
    title: '写调度器',
    input_content: '背景：方案 §2.2\n约束：不改 store',
    to: 'dev',
    ...overrides,
  })
}

function dispatchedIds(pass: DispatchPass): string[] {
  return pass.dispatched.map((item) => item.workitem_id)
}

/** 审核驳回（in_review → queued + reason）归审核卡；这里用同一个写入入口模拟那一步。 */
async function rejectByReview(id: string, reason: string): Promise<WorkItem> {
  return runtime.runWrite(() =>
    writeWorkitem(db, id, (current) => {
      if (current === null) throw new Error('工单不存在：' + id)
      return {
        record: { ...current, state: 'queued', reason, updated_at: new Date(clockMs).toISOString() },
      }
    }),
  )
}

describe('① 一个会话同时只派一条', () => {
  it('同一会话两条 queued 只派第一条，第一条 done 后才派第二条', async () => {
    const first = await createWorkitem({ title: '第一张', requires_review: false })
    const second = await createWorkitem({ title: '第二张', requires_review: false })

    const pass1 = await dispatcher.onWorkitemCreated(first.id)
    expect(pass1.trigger).toBe('new_workitem')
    expect(dispatchedIds(pass1)).toEqual([first.id])
    // 第二条没被派：同一会话已被占（不是「没进候选」——它在候选里，被会话忙拦下）
    expect(pass1.skipped).toEqual([{ workitem_id: second.id, reason: 'session_busy' }])
    expect(pass1.dispatched[0]?.session_id).toBe('proj-1--dev-leader')
    expect(pass1.dispatched[0]?.outcome).toBe('created')

    const claimed = runtime.workitem_get({ id: first.id })
    expect(claimed.state).toBe('working')
    expect(claimed.lease_id).toBe('lease-1')
    expect(claimed.attempt).toBe(1)
    expect(runtime.workitem_get({ id: second.id }).state).toBe('queued')
    expect(deliveries).toHaveLength(1)
    expect(deliveries[0]?.text).toContain(first.id)

    // 会话还占着：再触发也不会派第二条
    const pass2 = await dispatcher.onTick()
    expect(pass2.dispatched).toEqual([])
    expect(pass2.skipped).toEqual([{ workitem_id: second.id, reason: 'session_busy' }])

    // 第一条提交（免审 → done）后空出会话
    await runtime.workitem_submit({
      id: first.id,
      lease_id: claimed.lease_id as string,
      output_content: '做完了',
    })
    expect(runtime.workitem_get({ id: first.id }).state).toBe('done')

    const pass3 = await dispatcher.onTick()
    expect(dispatchedIds(pass3)).toEqual([second.id])
    expect(pass3.dispatched[0]?.outcome).toBe('reuse')
    expect(deliveries).toHaveLength(2)
    expect(deliveries[1]?.text).toContain(second.id)
    expect(runtime.workitem_get({ id: second.id }).state).toBe('working')
    // 只建过一个会话（同一会话串行，不按工单建会话）
    expect(created).toHaveLength(1)
  })

  it('两路触发并发时同会话只派一条（pass 单飞：并发触发排队依次跑）', async () => {
    const first = await createWorkitem({ title: '第一张' })
    const second = await createWorkitem({ title: '第二张' })
    const [a, b] = await Promise.all([
      dispatcher.onWorkitemCreated(first.id),
      dispatcher.onTick(),
    ])
    expect(deliveries).toHaveLength(1)
    expect([...dispatchedIds(a), ...dispatchedIds(b)]).toHaveLength(1)
    const states = [
      runtime.workitem_get({ id: first.id }).state,
      runtime.workitem_get({ id: second.id }).state,
    ]
    expect(states.filter((state) => state === 'working')).toHaveLength(1)
    expect(states.filter((state) => state === 'queued')).toHaveLength(1)
  })
})

describe('② 会话粒度：一 project × 一角色一个会话', () => {
  it('两个 preset 各自成会话，sessionId 形如 <project_id>--<preset>', async () => {
    await createWorkitem({ to: 'dev', title: 'dev 的活' })
    await createWorkitem({ to: 'cto', title: 'cto 的活' })

    const pass = await dispatcher.onTick()
    expect(dispatchedIds(pass)).toHaveLength(2)
    expect(pass.dispatched.map((item) => item.session_id).sort()).toEqual([
      'proj-1--cto',
      'proj-1--dev-leader',
    ])
    // 两个会话各建一次，meta 带 cwd = 工作区根 + agentPreset，create 带 agentOptions
    expect(created.map((options) => options.sessionId).sort()).toEqual([
      'proj-1--cto',
      'proj-1--dev-leader',
    ])
    expect(created.map((options) => options.meta)).toEqual(
      expect.arrayContaining([
        { cwd: WORKSPACE_ROOT, agentPreset: 'dev-leader' },
        { cwd: WORKSPACE_ROOT, agentPreset: 'cto' },
      ]),
    )
    expect(created.every((options) => options.agentOptions?.model === 'deepseek-chat')).toBe(true)
    expect(mountCalls.sort()).toEqual(['cto', 'dev-leader'])
  })

  it('已有会话被 resume 而不是重建（Host 重启后只剩持久化）', async () => {
    const firstDev = await createWorkitem({ to: 'dev', title: '第一张 dev' })
    const firstCto = await createWorkitem({ to: 'cto', title: '第一张 cto' })
    await dispatcher.onTick()
    expect(created).toHaveLength(2)

    // 两张都完成，会话空出来
    for (const id of [firstDev.id, firstCto.id]) {
      const row = runtime.workitem_get({ id })
      await runtime.workitem_submit({
        id,
        lease_id: row.lease_id as string,
        output_content: '做完了',
      })
    }

    // 模拟 Host 重启：live 会话没了，盘上还有（pickle 到 resume）
    live.clear()

    const secondDev = await createWorkitem({ to: 'dev', title: '第二张 dev' })
    advance(1000)
    const pass = await dispatcher.onTick()
    expect(dispatchedIds(pass)).toEqual([secondDev.id])
    expect(pass.dispatched[0]?.session_id).toBe('proj-1--dev-leader')
    expect(pass.dispatched[0]?.outcome).toBe('resumed')
    // 没有重建会话：dev-leader 会话只 create 过一次，这一次走的是 resume
    expect(created.filter((options) => options.sessionId === 'proj-1--dev-leader')).toHaveLength(1)
    expect(resumed.map((options) => options.resumeSessionId)).toEqual(['proj-1--dev-leader'])
    expect(resumed[0]?.agentOptions?.model).toBe('deepseek-chat')
    expect(mountCalls.filter((preset) => preset === 'dev-leader')).toHaveLength(2)
  })

  it('两个角色映射到同一个 preset + 并发触发：只派一条 working（单飞 pass + busy 快照）', async () => {
    // 会话键是会话号 <project>--<preset>：dev 与 leader 都映射到 dev-leader，共用同一个会话。
    // claim 的占用预检与 DB 唯一索引的键却是 (project_id, to) —— 两条并发 pass 时分别认领 dev / leader
    // 的工单，预检互相看不到，两张就都会投进同一个会话（本轮返工的 major 就是这条）。
    const shared = makeDispatcher({ rolePreset: { dev: 'dev-leader', leader: 'dev-leader' } })
    const devItem = await createWorkitem({ to: 'dev', title: '同会话角色 1' })
    const leaderItem = await createWorkitem({ to: 'leader', title: '同会话角色 2' })

    // 占住 runtime 的串行队列：让两路 pass 的 busy 快照都落在「谁都没认领」的窗口里
    // （真实 Host 里队列被别的写占住就是这个时序；不占住的话先到那路的 claim 先提交，快照就绕过了窗口）
    let releaseGate = (): void => {}
    const gate = new Promise<void>((resolve) => {
      releaseGate = resolve
    })
    const hold = runtime.runWrite(() => gate)
    const passA = shared.onWorkitemCreated(devItem.id)
    const passB = shared.onWorkitemCreated(leaderItem.id)
    // 让两路 pass 都取完快照、把 claim 排上队，再放行
    await new Promise((resolve) => setTimeout(resolve, 0))
    releaseGate()
    const [a, b] = await Promise.all([passA, passB])
    await hold

    expect(deliveries).toHaveLength(1)
    expect([...dispatchedIds(a), ...dispatchedIds(b)]).toEqual([devItem.id])
    // 两角色同 preset → 会话号只有一个
    expect([...a.dispatched, ...b.dispatched].map((item) => item.session_id)).toEqual([
      'proj-1--dev-leader',
    ])
    expect(created.map((options) => options.sessionId)).toEqual(['proj-1--dev-leader'])
    const rows = [runtime.workitem_get({ id: devItem.id }), runtime.workitem_get({ id: leaderItem.id })]
    expect(rows.filter((row) => row.state === 'working')).toHaveLength(1)
    expect(rows.filter((row) => row.state === 'queued')).toHaveLength(1)
    // 第二张被会话占用挡下（不是没进候选）
    const skips = [...a.skipped, ...b.skipped].filter((item) => item.workitem_id === leaderItem.id)
    expect(skips.map((item) => item.reason)).toContain('session_busy')
  })

  it('角色没有 rolePreset 映射时不派发、留 queued 并 warn', async () => {
    const item = await createWorkitem({ to: 'pm', title: '没有映射的角色' })
    // 配置里只映射了 dev：pm 这个角色串不进会话
    const narrow = makeDispatcher({ rolePreset: { dev: 'dev-leader' } })
    const pass = await narrow.onTick()
    expect(pass.dispatched).toEqual([])
    expect(pass.skipped).toEqual([{ workitem_id: item.id, reason: 'no_role_preset' }])
    expect(created).toEqual([])
    expect(runtime.workitem_get({ id: item.id }).state).toBe('queued')
    expect(warns.some((line) => line.includes('rolePreset'))).toBe(true)
    expect(presetOfRole(ROLE_PRESET, 'pm')).toBe('pm')
    expect(presetOfRole({}, 'pm')).toBeUndefined()
    expect(presetOfRole({ pm: '   ' }, 'pm')).toBeUndefined()
  })
})

describe('③ followup 内容自包含（id / lease_id / title / input_content / inputs）', () => {
  it('派发文本带齐方案 §2.2 要求的五项', async () => {
    const item = await createWorkitem({
      title: '实现调度器与会话派发',
      input_content: '背景：方案 §2.1 路由与会话\n约束：不改 src/store',
      inputs: [
        { id: 'f-1', title: '设计稿', kind: 'doc', path: 'docs/design.md' },
        { id: 'f-2', title: '原型', kind: 'image', path: 'docs/proto.png' },
      ],
    })
    const pass = await dispatcher.onTick()
    expect(dispatchedIds(pass)).toEqual([item.id])
    const leaseId = runtime.workitem_get({ id: item.id }).lease_id as string
    expect(deliveries).toHaveLength(1)
    const text = deliveries[0]?.text ?? ''
    expect(deliveries[0]?.agentId).toBe('proj-1--dev-leader')
    expect(text).toContain(item.id)
    expect(text).toContain('lease_id=' + leaseId)
    expect(text).toContain('实现调度器与会话派发')
    expect(text).toContain('背景：方案 §2.1 路由与会话')
    expect(text).toContain('约束：不改 src/store')
    expect(text).toContain('id=f-1')
    expect(text).toContain('title=设计稿')
    expect(text).toContain('kind=doc')
    expect(text).toContain('path=docs/design.md')
    expect(text).toContain('id=f-2')
    expect(text).toContain('path=docs/proto.png')
  })

  it('缺省投递走宿主 agent.followup + createUserMessage（user 消息）', async () => {
    const item = await createWorkitem({ title: '走缺省投递' })
    const defaultDispatcher = makeDispatcher({ deliver: undefined })
    const pass = await defaultDispatcher.onTick()
    expect(dispatchedIds(pass)).toEqual([item.id])
    expect(followupMessages).toHaveLength(1)
    const message = followupMessages[0]?.message
    expect(message?.role).toBe('user')
    expect(message?.source.kind).toBe('user')
    const blocks = (message?.content ?? []) as Array<{ type: string; text?: string }>
    expect(blocks).toHaveLength(1)
    expect(blocks[0]?.type).toBe('text')
    expect(blocks[0]?.text).toContain(item.id)
  })
})

describe('④ to=human 不建会话、不派发、留在 queued', () => {
  it('human 与 human:web 都被跳过，会话一条没建', async () => {
    const human = await createWorkitem({ to: 'human', title: '等人做的活' })
    const humanWeb = await createWorkitem({ to: 'human:web', title: 'Web 收件箱的活' })

    const pass = await dispatcher.onTick()
    expect(pass.dispatched).toEqual([])
    expect(pass.skipped).toEqual([
      { workitem_id: human.id, reason: 'human_target' },
      { workitem_id: humanWeb.id, reason: 'human_target' },
    ])
    expect(created).toEqual([])
    expect(resumed).toEqual([])
    expect(live.size).toBe(0)
    expect(deliveries).toEqual([])
    for (const id of [human.id, humanWeb.id]) {
      const row = runtime.workitem_get({ id })
      expect(row.state).toBe('queued')
      expect(row.lease_id).toBeNull()
      expect(row.lease_until).toBeNull()
      expect(row.attempt).toBe(0)
    }
  })
})

describe('⑤ ensure / followup 失败：未到上限回 queued，到上限落 failed', () => {
  it('followup 失败 → 工单回 queued、租约被清、attempt 保留', async () => {
    deliverBehavior = (): void => {
      throw new Error('followup 被拒')
    }
    const item = await createWorkitem({ title: '投递失败的一张' })

    const pass = await dispatcher.onTick()
    expect(pass.dispatched).toEqual([])
    expect(pass.skipped).toEqual([{ workitem_id: item.id, reason: 'followup_failed' }])
    const after = runtime.workitem_get({ id: item.id })
    expect(after.state).toBe('queued')
    expect(after.lease_id).toBeNull()
    expect(after.lease_until).toBeNull()
    // attempt 不回退（claim 已经 +1；要不要回退方案没写死，见交付说明的待裁定项）
    expect(after.attempt).toBe(1)
    // 会话已经建好了（ensure 成功、followup 才失败）
    expect(created).toHaveLength(1)
    expect(warns.some((line) => line.includes('followup 失败'))).toBe(true)

    // 失败后可重试：修好投递再触发一次，能正常派出去（attempt 2）
    deliverBehavior = (agent: EnsureAgent, text: string): void => {
      deliveries.push({ agentId: agent.id, text })
    }
    const retry = await dispatcher.onTick()
    expect(dispatchedIds(retry)).toEqual([item.id])
    expect(runtime.workitem_get({ id: item.id }).attempt).toBe(2)
    expect(runtime.workitem_get({ id: item.id }).state).toBe('working')
  })

  it('派发失败到 attempt 上限 → 落 failed（reason=dispatch_failed），不再回 queued', async () => {
    deliverBehavior = (): void => {
      throw new Error('followup 被拒')
    }
    const item = await createWorkitem({ title: '三次都投不出去' })

    // 第 1、2 次：attempt 1 / 2 < max_attempts(3) → 回 queued
    for (const expectedAttempt of [1, 2]) {
      const pass = await dispatcher.onTick()
      expect(pass.skipped).toEqual([{ workitem_id: item.id, reason: 'followup_failed' }])
      const row = runtime.workitem_get({ id: item.id })
      expect(row.state).toBe('queued')
      expect(row.attempt).toBe(expectedAttempt)
      expect(row.lease_id).toBeNull()
    }

    // 第 3 次：attempt 3 >= max_attempts → 落 failed（与 lease_expired 区分）；
    // skipped 的 reason 也从「回 queued 等重试」的 followup_failed 拆成 dispatch_failed
    const third = await dispatcher.onTick()
    expect(third.skipped).toEqual([{ workitem_id: item.id, reason: 'dispatch_failed' }])
    const exhausted = runtime.workitem_get({ id: item.id })
    expect(exhausted.state).toBe('failed')
    expect(exhausted.reason).toBe(DISPATCH_FAILED_REASON)
    expect(exhausted.reason).not.toBe('lease_expired')
    expect(exhausted.finished_at).not.toBeNull()
    expect(exhausted.lease_id).toBeNull()
    expect(exhausted.lease_until).toBeNull()
    expect(exhausted.attempt).toBe(3)
    expect(warns.some((line) => line.includes('dispatch_failed'))).toBe(true)

    // 落 failed 之后不再是候选：下一轮既不派也不记 skipped
    const fourth = await dispatcher.onTick()
    expect(fourth.dispatched).toEqual([])
    expect(fourth.skipped).toEqual([])
    expect(runtime.workitem_get({ id: item.id }).state).toBe('failed')
  })

  it('ensureSession 失败（返回 undefined）→ 工单回 queued、租约被清；到上限同样记 dispatch_failed', async () => {
    const noSession = makeDispatcher({ ensureSession: async () => undefined })
    const item = await createWorkitem({ title: '会话建不起来的一张' })

    const pass = await noSession.onTick()
    expect(pass.dispatched).toEqual([])
    expect(pass.skipped).toEqual([{ workitem_id: item.id, reason: 'ensure_failed' }])
    const after = runtime.workitem_get({ id: item.id })
    expect(after.state).toBe('queued')
    expect(after.lease_id).toBeNull()
    expect(after.lease_until).toBeNull()
    expect(created).toEqual([])

    // 再失败两次：第 3 次 attempt 到上限 → 落 failed，skipped 的 reason 换成 dispatch_failed
    const reasons: string[] = []
    reasons.push((await noSession.onTick()).skipped[0]?.reason ?? '')
    const exhausted = await noSession.onTick()
    reasons.push(exhausted.skipped[0]?.reason ?? '')
    expect(reasons).toEqual(['ensure_failed', 'dispatch_failed'])
    const terminal = runtime.workitem_get({ id: item.id })
    expect(terminal.state).toBe('failed')
    expect(terminal.reason).toBe(DISPATCH_FAILED_REASON)
    expect(terminal.finished_at).not.toBeNull()
  })

  it('ensureSession 抛错也按失败处理（不把整轮触发带崩）', async () => {
    const throwing = makeDispatcher({
      ensureSession: async () => {
        throw new Error('agents 服务挂了')
      },
    })
    const item = await createWorkitem({ title: 'ensure 抛错的一张' })
    const pass = await throwing.onTick()
    expect(pass.skipped).toEqual([{ workitem_id: item.id, reason: 'ensure_failed' }])
    expect(runtime.workitem_get({ id: item.id }).state).toBe('queued')
    expect(runtime.workitem_get({ id: item.id }).lease_id).toBeNull()
  })
})

describe('⑥ 五种触发时机', () => {
  it('触发 1：新工单创建（onWorkitemCreated 按该工单所属项目扫）', async () => {
    const item = await createWorkitem({ title: '新建即派' })
    const pass = await dispatcher.onWorkitemCreated(item.id)
    expect(pass.trigger).toBe('new_workitem')
    expect(dispatchedIds(pass)).toEqual([item.id])
    expect(runtime.workitem_get({ id: item.id }).state).toBe('working')
  })

  it('触发 1：工单不存在时只 warn，不派发', async () => {
    const pass = await dispatcher.onWorkitemCreated('w-不存在')
    expect(pass.trigger).toBe('new_workitem')
    expect(pass.dispatched).toEqual([])
    expect(pass.skipped).toEqual([])
    expect(warns.some((line) => line.includes('w-不存在'))).toBe(true)
  })

  it('触发 2：blocked_by 解锁（依赖工单 done 后才派下游）', async () => {
    const upstream = await createWorkitem({ title: '上游', requires_review: false })
    const downstream = await createWorkitem({
      title: '下游',
      requires_review: false,
      blocked_by: [upstream.id],
    })

    // 上游先派；下游 blocked_by 没满足，连候选都不是（既不在 dispatched 也不在 skipped）
    const pass1 = await dispatcher.onTick()
    expect(dispatchedIds(pass1)).toEqual([upstream.id])
    expect(pass1.skipped.some((item) => item.workitem_id === downstream.id)).toBe(false)
    expect(runtime.workitem_get({ id: downstream.id }).state).toBe('queued')

    // 上游提交成 done → 解锁
    const row = runtime.workitem_get({ id: upstream.id })
    await runtime.workitem_submit({
      id: upstream.id,
      lease_id: row.lease_id as string,
      output_content: '上游做完了',
    })
    expect(runtime.workitem_get({ id: upstream.id }).state).toBe('done')

    const pass2 = await dispatcher.onDependencyResolved(upstream.id)
    expect(pass2.trigger).toBe('dependency_resolved')
    expect(dispatchedIds(pass2)).toEqual([downstream.id])
    expect(runtime.workitem_get({ id: downstream.id }).state).toBe('working')
  })

  it('触发 2：不给工单号时全量扫', async () => {
    const upstream = await createWorkitem({ title: '上游', requires_review: false })
    await runtime.workitem_cancel({ id: upstream.id, reason: '不做了' })
    const downstream = await createWorkitem({
      title: '下游',
      requires_review: false,
      blocked_by: [upstream.id],
    })
    const pass = await dispatcher.onDependencyResolved()
    expect(pass.trigger).toBe('dependency_resolved')
    expect(dispatchedIds(pass)).toEqual([downstream.id])
  })

  it('触发 3：审核打回（in_review → queued 后重新派发）', async () => {
    const item = await createWorkitem({ title: '要人审的一张', requires_review: true })
    const pass1 = await dispatcher.onTick()
    expect(dispatchedIds(pass1)).toEqual([item.id])

    const claimed = runtime.workitem_get({ id: item.id })
    await runtime.workitem_submit({
      id: item.id,
      lease_id: claimed.lease_id as string,
      output_content: '第一版输出',
    })
    expect(runtime.workitem_get({ id: item.id }).state).toBe('in_review')

    // 驳回（in_review → queued + reason）
    await rejectByReview(item.id, '输出缺验收证据')
    expect(runtime.workitem_get({ id: item.id }).state).toBe('queued')

    const pass2 = await dispatcher.onReviewRejected(item.id)
    expect(pass2.trigger).toBe('review_rejected')
    expect(dispatchedIds(pass2)).toEqual([item.id])
    const again = runtime.workitem_get({ id: item.id })
    expect(again.state).toBe('working')
    expect(again.attempt).toBe(2)
    expect(again.lease_id).not.toBe(claimed.lease_id)
    // 打回原因随派发一起带上
    expect(deliveries).toHaveLength(2)
    expect(deliveries[1]?.text).toContain('输出缺验收证据')
  })

  it('触发 4：Host 启动回收遗留 working 后重新派发', async () => {
    const item = await createWorkitem({ title: '上一进程没做完的一张' })
    // 上一进程认领过（working + lease），进程没了：live 会话表是空的
    const orphan = await runtime.claim(item.id)
    expect(orphan.claimed).toBe(true)
    const oldLeaseId = runtime.workitem_get({ id: item.id }).lease_id as string

    const pass = await dispatcher.onHostStartup()
    expect(pass.trigger).toBe('host_startup')
    expect(pass.requeued).toEqual([item.id])
    expect(pass.failed).toEqual([])
    expect(dispatchedIds(pass)).toEqual([item.id])
    const again = runtime.workitem_get({ id: item.id })
    expect(again.state).toBe('working')
    expect(again.attempt).toBe(2)
    expect(again.lease_id).not.toBe(oldLeaseId)
  })

  it('触发 5：租约过期回收后重试（会话不在 → 不续租 → 回收 → 再派）', async () => {
    const item = await createWorkitem({ title: '租约过期的一张' })
    await runtime.claim(item.id)
    const oldLeaseId = runtime.workitem_get({ id: item.id }).lease_id as string
    advance(LEASE_TTL_MS + 1000)

    const pass = await dispatcher.onTick()
    expect(pass.trigger).toBe('tick')
    expect(pass.renewed).toEqual([])
    expect(pass.requeued).toEqual([item.id])
    expect(dispatchedIds(pass)).toEqual([item.id])
    const again = runtime.workitem_get({ id: item.id })
    expect(again.state).toBe('working')
    expect(again.attempt).toBe(2)
    expect(again.lease_id).not.toBe(oldLeaseId)
  })

  it('触发 5：会话 live 时 tick 续租而不是回收', async () => {
    const item = await createWorkitem({ title: '会话还在的一张' })
    await dispatcher.onTick()
    const before = runtime.workitem_get({ id: item.id })
    expect(before.state).toBe('working')

    advance(LEASE_TTL_MS + 1000)
    const pass = await dispatcher.onTick()
    expect(pass.trigger).toBe('tick')
    expect(pass.renewed).toEqual([item.id])
    expect(pass.requeued).toEqual([])
    expect(pass.dispatched).toEqual([])
    const after = runtime.workitem_get({ id: item.id })
    expect(after.state).toBe('working')
    expect(after.lease_id).toBe(before.lease_id)
    expect(Date.parse(after.lease_until as string)).toBeGreaterThan(
      Date.parse(before.lease_until as string),
    )
  })
})

describe('单飞链的边界（一轮抛错不挡后一轮、重入被拒而非挂死）', () => {
  it('一轮 pass 抛错（isSessionLive 探针抛错走 onTick 回收段）→ 后一轮照跑，只有那一轮的调用方收到 reject', async () => {
    // 先有一张 working + lease 的工单：onTick 的续租段才会去问 isSessionLive 探针
    const running = await createWorkitem({ title: '探针挂掉时还在跑的一张' })
    const claimed = await runtime.claim(running.id)
    expect(claimed.claimed).toBe(true)
    // 随后新建一张别的角色的工单（不碰探针，第二轮能自己派出）
    const queued = await createWorkitem({ to: 'cto', title: '随后新建的一张' })

    probeBehavior = (): boolean => {
      throw new Error('isSessionLive 探针挂了')
    }
    const failing = dispatcher.onTick()
    const next = dispatcher.onWorkitemCreated(queued.id)

    // 失败那一轮：只有它的调用方收到 reject
    await expect(failing).rejects.toThrow('isSessionLive 探针挂了')
    // 后一轮照跑（回到探针健康时的行为，且它自己不碰探针）
    probeBehavior = healthyProbe
    const pass = await next
    expect(pass.trigger).toBe('new_workitem')
    expect(dispatchedIds(pass)).toEqual([queued.id])
    // 失败那一轮没把库改坏：running 还在 working（回收段抛在续租，sweep 没跑）
    const afterRunning = runtime.workitem_get({ id: running.id })
    expect(afterRunning.state).toBe('working')
    expect(afterRunning.lease_id).toBe(claimed.claimed ? claimed.workitem.lease_id : null)
    // 链也没卡住：再来一轮正常返回
    advance(1000)
    const again = await dispatcher.onTick()
    expect(again.trigger).toBe('tick')
    expect(again.dispatched).toEqual([])
  })

  it('链上重入被拒而不是挂死：deliver 回调里再调钩子拿到 DispatchReentrancyError', async () => {
    let reentrant: Promise<unknown> | undefined
    let caught: unknown
    let tried = false
    deliverBehavior = (agent: EnsureAgent, text: string): void => {
      deliveries.push({ agentId: agent.id, text })
      if (!tried) {
        tried = true
        // 不 await：只发起调用，验证它被立刻拒掉，不是排队等自己
        reentrant = dispatcher.onTick().then(
          (): void => {
            throw new Error('重入调用不该成功')
          },
          (error: unknown): void => {
            caught = error
          },
        )
      }
    }
    const item = await createWorkitem({ title: '重入调用的一张' })

    const pass = await dispatcher.onTick()
    expect(dispatchedIds(pass)).toEqual([item.id])
    await reentrant
    expect(caught).toBeInstanceOf(DispatchReentrancyError)
    expect((caught as Error).message).toContain('单飞链上等自己')

    // 链没被卡死：下一轮照常跑
    advance(1000)
    const after = await dispatcher.onTick()
    expect(after.trigger).toBe('tick')
    expect(after.dispatched).toEqual([])
  })

  it('一轮里注册的延后回调（setTimeout）再调钩子：正常排队，不误报 DispatchReentrancyError', async () => {
    let delayed: Promise<DispatchPass> | undefined
    let scheduled = false
    deliverBehavior = (agent: EnsureAgent, text: string): void => {
      deliveries.push({ agentId: agent.id, text })
      if (scheduled) return
      scheduled = true
      // 延后回调继承了这一轮的异步上下文，但那时这一轮已经结束（令牌置 done）→ 不算重入
      // （口径同 tests/serial-queue.spec.ts 的「任务结束后，任务里注册的延后回调再 run」）
      setTimeout(() => {
        delayed = dispatcher.onTick()
      }, 0)
    }
    const item = await createWorkitem({ title: '延后回调再触发的一张' })

    const pass = await dispatcher.onTick()
    expect(dispatchedIds(pass)).toEqual([item.id])

    // 等延后回调排上：它要么正常跑完，要么被误判成重入（那是 bug，await 会把 DispatchReentrancyError 抛出来）
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(delayed).toBeDefined()
    const late = await (delayed as Promise<DispatchPass>)
    expect(late.trigger).toBe('tick')
    // 这一轮是干净的一轮：工单还在 working（会话 live → 续租），没有候选可派
    expect(late.dispatched).toEqual([])
    expect(late.skipped).toEqual([])
    expect(late.renewed).toEqual([item.id])
    expect(runtime.workitem_get({ id: item.id }).state).toBe('working')
  })
})

describe('会话 live 探针（createSessionLiveProbe）', () => {
  it('agents.get(会话号) 命中才算 live；没配 preset 的角色判不了会话号，按不 live', () => {
    const probe = createSessionLiveProbe({ agents: agentsLike, rolePreset: ROLE_PRESET })
    expect(probe({ project_id: 'proj-1', to: 'dev' })).toBe(false)
    live.set('proj-1--dev-leader', makeAgent('proj-1--dev-leader'))
    expect(probe({ project_id: 'proj-1', to: 'dev' })).toBe(true)
    expect(probe({ project_id: 'proj-1', to: 'cto' })).toBe(false)
    live.set('proj-1--cto', makeAgent('proj-1--cto'))
    expect(probe({ project_id: 'proj-1', to: 'cto' })).toBe(true)

    const narrow = createSessionLiveProbe({ agents: agentsLike, rolePreset: { dev: 'dev-leader' } })
    expect(narrow({ project_id: 'proj-1', to: 'cto' })).toBe(false)
  })
})
