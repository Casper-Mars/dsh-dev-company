/**
 * 会话确保层（方案 §2.1）：`ensureSession` 的三步判定（agents.get → sessionPersistence.stat →
 * resume / create）、会话号 `<project_id>--<preset>` 与「绝不抛错」的降级口径。
 *
 * 宿主服务全部用最小结构替身（`EnsureAgentsLike` / `EnsureSessionPersistenceLike` /
 * `EnsureAgentPresetsLike` / `EnsureAgentDefaultModelLike`），不接真实 agents / 持久化；
 * 真接线归 dev09。
 */
import { beforeEach, describe, expect, it } from 'vitest'
import {
  SESSION_ID_SEPARATOR,
  composeSessionId,
  ensureSession,
  type EnsureAgent,
  type EnsureAgentsLike,
  type EnsureAgentOptions,
  type EnsureCreateOptions,
  type EnsureResumeOptions,
  type EnsureSessionDeps,
  type EnsureSessionHeader,
  type EnsureSessionPersistenceLike,
  type EnsureSessionResult,
} from '../src/runtime/session-ensure.js'

const CWD = '/workspace/root'

interface FakeAgent extends EnsureAgent {
  readonly id: string
  followup(message: unknown): void
}

let live: Map<string, FakeAgent>
let persisted: Map<string, { header?: EnsureSessionHeader }>
let created: EnsureCreateOptions[]
let resumed: EnsureResumeOptions[]
let statCalls: string[]
let mountCalls: string[]
let resolveCalls: Array<string | undefined>
let infos: string[]
let warns: string[]
let agentSeq: number

beforeEach(() => {
  live = new Map()
  persisted = new Map()
  created = []
  resumed = []
  statCalls = []
  mountCalls = []
  resolveCalls = []
  infos = []
  warns = []
  agentSeq = 0
})

function makeAgent(id: string): FakeAgent {
  agentSeq += 1
  return { id, followup: (): void => {} }
}

const agents: EnsureAgentsLike = {
  get: (id: string): EnsureAgent | undefined => live.get(id),
  create: async (options: EnsureCreateOptions) => {
    created.push(options)
    const agent = makeAgent(options.sessionId)
    // 宿主的 create 会拿 agentCtx 调 setup：这里照样调，验 mount 真挂上了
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

function deps(overrides: Partial<EnsureSessionDeps> = {}): EnsureSessionDeps {
  return {
    agents,
    sessionPersistence: {
      stat: async (id: string) => {
        statCalls.push(id)
        return persisted.get(id)
      },
    } satisfies EnsureSessionPersistenceLike,
    agentPresets: {
      resolve: async (id?: string) => {
        resolveCalls.push(id)
        return { id: id ?? 'cto' }
      },
      mount: async (_agentCtx: unknown, id: string) => {
        mountCalls.push(id)
      },
    },
    agentDefaultModel: { currentSelection: () => ({ provider: 'deepseek', model: 'deepseek-chat' }) },
    cwd: CWD,
    isDirectory: () => true,
    info: (message: string) => infos.push(message),
    warn: (message: string) => warns.push(message),
    ...overrides,
  }
}

describe('会话号 composeSessionId', () => {
  it('按 <project_id>--<preset_id> 拼（方案 §2.1 的分隔符）', () => {
    expect(SESSION_ID_SEPARATOR).toBe('--')
    expect(composeSessionId('proj-1', 'dev-leader')).toBe('proj-1--dev-leader')
    expect(composeSessionId(' proj-1 ', ' cto ')).toBe('proj-1--cto')
  })

  it('任一段为空抛 TypeError（拿不到会话号就别往下走）', () => {
    expect(() => composeSessionId('', 'cto')).toThrow(TypeError)
    expect(() => composeSessionId('   ', 'cto')).toThrow(TypeError)
    expect(() => composeSessionId('proj-1', '')).toThrow(TypeError)
  })
})

describe('ensureSession 三步', () => {
  it('第 1 步：会话 live → 直接复用，不 stat / resume / create', async () => {
    live.set('proj-1--dev-leader', makeAgent('proj-1--dev-leader'))
    const result = await ensureSession({ project_id: 'proj-1', preset: 'dev-leader' }, deps())
    expect(result?.outcome).toBe('reuse')
    expect(result?.sessionId).toBe('proj-1--dev-leader')
    expect(result?.agent.id).toBe('proj-1--dev-leader')
    expect(result?.handle).toBeUndefined()
    expect(statCalls).toEqual([])
    expect(created).toEqual([])
    expect(resumed).toEqual([])
  })

  it('第 2 步：已持久化 → resume（不 create），cwd / meta 一律以 header 为准', async () => {
    persisted.set('proj-1--dev-leader', {
      header: { cwd: '/old/workspace', agentPreset: 'dev-leader' },
    })
    const result = await ensureSession({ project_id: 'proj-1', preset: 'dev-leader' }, deps())
    expect(result?.outcome).toBe('resumed')
    expect(created).toEqual([])
    expect(resumed).toHaveLength(1)
    expect(resumed[0]?.resumeSessionId).toBe('proj-1--dev-leader')
    // resume 也带 agentOptions（缺了模型会话回合空转）与 preset 的 setup
    expect(resumed[0]?.agentOptions).toEqual({ provider: 'deepseek', model: 'deepseek-chat' })
    expect(mountCalls).toEqual(['dev-leader'])
    // 只传 resumeSessionId + agentOptions + setup，不重写 meta（cwd 不覆盖）
    expect(Object.keys(resumed[0] ?? {}).sort()).toEqual(['agentOptions', 'resumeSessionId', 'setup'])
  })

  it('第 2 步：resume 的 preset 以 header 的 agentPreset 为准（不是本次请求的那个）', async () => {
    persisted.set('proj-1--cto', { header: { cwd: CWD, agentPreset: 'dev-leader' } })
    const result = await ensureSession({ project_id: 'proj-1', preset: 'cto' }, deps())
    expect(result?.outcome).toBe('resumed')
    expect(mountCalls).toEqual(['dev-leader'])
  })

  // 方案 §2.1 字面写「header 缺 agentPreset → 不挂 preset 继续 resume」；本卡按 kit 的口径实现
  // （header 缺失时退回本次请求的 preset 并挂上），差异见交付说明的待裁定项。
  it('第 2 步：header 没记 agentPreset → 退回本次请求的 preset 并挂上（kit 口径）', async () => {
    persisted.set('proj-1--cto', { header: { cwd: CWD } })
    const result = await ensureSession({ project_id: 'proj-1', preset: 'cto' }, deps())
    expect(result?.outcome).toBe('resumed')
    expect(mountCalls).toEqual(['cto'])
  })

  it('第 2 步：preset 解析失败只 warn，不挂 preset 继续 resume（不把已有会话拉黑）', async () => {
    persisted.set('proj-1--cto', { header: { cwd: CWD, agentPreset: 'gone-preset' } })
    const warnDeps = deps({
      agentPresets: {
        resolve: async () => {
          throw new Error('preset 已删除')
        },
        mount: async (_agentCtx: unknown, id: string) => {
          mountCalls.push(id)
        },
      },
    })
    const result = await ensureSession({ project_id: 'proj-1', preset: 'cto' }, warnDeps)
    expect(result?.outcome).toBe('resumed')
    expect(mountCalls).toEqual([])
    expect(resumed[0]?.setup).toBeUndefined()
    // agentOptions 仍然带（resume 不带模型照样空转）
    expect(resumed[0]?.agentOptions).toEqual({ provider: 'deepseek', model: 'deepseek-chat' })
    expect(warns.some((line) => line.includes('gone-preset'))).toBe(true)
  })

  it('第 3 步：都没有 → create（sessionId / meta / agentOptions / setup 挂 preset）', async () => {
    const result = await ensureSession({ project_id: 'proj-1', preset: 'dev-leader' }, deps())
    expect(result?.outcome).toBe('created')
    expect(result?.sessionId).toBe('proj-1--dev-leader')
    expect(resumed).toEqual([])
    expect(created).toHaveLength(1)
    expect(created[0]?.sessionId).toBe('proj-1--dev-leader')
    expect(created[0]?.meta).toEqual({ cwd: CWD, agentPreset: 'dev-leader' })
    expect(created[0]?.agentOptions).toEqual({ provider: 'deepseek', model: 'deepseek-chat' })
    expect(mountCalls).toEqual(['dev-leader'])
    expect(result?.handle).toBeDefined()
  })

  it('第 3 步：cwd 是工作区根，不按项目建子目录', async () => {
    await ensureSession({ project_id: 'proj-1', preset: 'cto' }, deps({ cwd: CWD }))
    expect(created[0]?.meta?.cwd).toBe(CWD)
    expect(created[0]?.meta?.cwd).not.toBe(CWD + '/proj-1')
  })
})

describe('ensureSession 降级（绝不抛错，失败给 undefined + warn）', () => {
  it('agents.get 抛错 → undefined，不继续 stat', async () => {
    const broken = deps({
      agents: {
        get: () => {
          throw new Error('注册表挂了')
        },
        create: agents.create,
        resume: agents.resume,
      },
    })
    await expect(ensureSession({ project_id: 'proj-1', preset: 'cto' }, broken)).resolves.toBeUndefined()
    expect(statCalls).toEqual([])
    expect(warns.some((line) => line.includes('agents.get'))).toBe(true)
  })

  it('sessionPersistence 缺失 / stat 抛错 → 放弃（判不了要不要 resume）', async () => {
    const withoutPersistence = deps({ sessionPersistence: undefined })
    await expect(
      ensureSession({ project_id: 'proj-1', preset: 'cto' }, withoutPersistence),
    ).resolves.toBeUndefined()
    expect(created).toEqual([])

    const brokenStat = deps({
      sessionPersistence: {
        stat: async () => {
          throw new Error('读不到 header')
        },
      },
    })
    await expect(
      ensureSession({ project_id: 'proj-1', preset: 'cto' }, brokenStat),
    ).resolves.toBeUndefined()
    expect(created).toEqual([])
  })

  it('resume 抛错 → undefined（不退回 create 另建一个）', async () => {
    persisted.set('proj-1--cto', { header: { cwd: CWD, agentPreset: 'cto' } })
    const broken = deps({
      agents: {
        get: agents.get,
        create: agents.create,
        resume: async () => {
          throw new Error('resume 失败')
        },
      },
    })
    await expect(ensureSession({ project_id: 'proj-1', preset: 'cto' }, broken)).resolves.toBeUndefined()
    expect(created).toEqual([])
    expect(warns.some((line) => line.includes('resume 失败'))).toBe(true)
  })

  it('agentPresets 缺失 → create 放弃（没有 preset 的新会话是空壳）', async () => {
    await expect(
      ensureSession({ project_id: 'proj-1', preset: 'cto' }, deps({ agentPresets: undefined })),
    ).resolves.toBeUndefined()
    expect(created).toEqual([])
    expect(warns.some((line) => line.includes('agentPresets 服务缺失'))).toBe(true)
  })

  it('preset 解析不出有效结果 → create 放弃', async () => {
    const emptyResolve = deps({
      agentPresets: {
        resolve: async () => ({ id: '  ' }),
        mount: async (_agentCtx: unknown, id: string) => {
          mountCalls.push(id)
        },
      },
    })
    await expect(
      ensureSession({ project_id: 'proj-1', preset: 'cto' }, emptyResolve),
    ).resolves.toBeUndefined()
    expect(created).toEqual([])
  })

  it('工作区根不存在 / 不是目录 → 放弃 create（本层不建目录）', async () => {
    const missingRoot = deps({ isDirectory: () => false })
    await expect(
      ensureSession({ project_id: 'proj-1', preset: 'cto' }, missingRoot),
    ).resolves.toBeUndefined()
    expect(created).toEqual([])
    expect(warns.some((line) => line.includes('不存在或不是目录'))).toBe(true)
  })

  it('isDirectory 抛错 → 放弃 create', async () => {
    const broken = deps({
      isDirectory: () => {
        throw new Error('stat 失败')
      },
    })
    await expect(ensureSession({ project_id: 'proj-1', preset: 'cto' }, broken)).resolves.toBeUndefined()
    expect(created).toEqual([])
  })

  it('create 抛错 → undefined', async () => {
    const broken = deps({
      agents: {
        get: agents.get,
        create: async () => {
          throw new Error('建会话失败')
        },
        resume: agents.resume,
      },
    })
    await expect(ensureSession({ project_id: 'proj-1', preset: 'cto' }, broken)).resolves.toBeUndefined()
    expect(warns.some((line) => line.includes('建会话失败'))).toBe(true)
  })

  it('agentDefaultModel 缺失 → 不带 agentOptions，其余照常', async () => {
    const withoutModel = deps({ agentDefaultModel: undefined })
    const result: EnsureSessionResult | undefined = await ensureSession(
      { project_id: 'proj-1', preset: 'cto' },
      withoutModel,
    )
    expect(result?.outcome).toBe('created')
    expect(created[0]?.agentOptions).toBeUndefined()
  })

  it('agentDefaultModel 读失败 → 不带 agentOptions + warn，会话照建', async () => {
    const brokenModel = deps({
      agentDefaultModel: {
        currentSelection: (): EnsureAgentOptions => {
          throw new Error('模型服务没就绪')
        },
      },
    })
    const result = await ensureSession({ project_id: 'proj-1', preset: 'cto' }, brokenModel)
    expect(result?.outcome).toBe('created')
    expect(created[0]?.agentOptions).toBeUndefined()
    expect(warns.some((line) => line.includes('读取默认模型失败'))).toBe(true)
  })

  it('project_id 为空 → undefined + warn（不抛 TypeError）', async () => {
    await expect(ensureSession({ project_id: '  ', preset: 'cto' }, deps())).resolves.toBeUndefined()
    expect(warns.some((line) => line.includes('会话号拼不出来'))).toBe(true)
    expect(live.size).toBe(0)
  })
})
