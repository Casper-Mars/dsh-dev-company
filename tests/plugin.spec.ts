/**
 * 装配契约：preset 层资产插件（Skill + persona）与宿主层 dev-domain 权限切换。
 */
import { describe, expect, it } from 'vitest'
import { apply as applyCtoAssets, name as ctoName } from '../src/roles/cto/assets.js'
import { apply as applyPmAssets } from '../src/roles/pm/assets.js'
import { apply as applyUiuxAssets } from '../src/roles/uiux/assets.js'
import { apply as applyLeaderAssets } from '../src/roles/dev/assets-leader.js'
import { apply as applyDeveloperAssets } from '../src/roles/dev/assets-developer.js'
import { apply as applyTesterAssets } from '../src/roles/dev/assets-tester.js'
import { apply as applyReviewerAssets } from '../src/roles/dev/assets-reviewer.js'
import {
  DEVELOPER_SKILLS,
  LEADER_SKILLS,
  REVIEWER_SKILLS,
  TESTER_SKILLS,
} from '../src/roles/dev/skills.js'
import { CTO_DOMAIN } from '../src/roles/cto/domain.js'
import { PM_DOMAIN } from '../src/roles/pm/domain.js'
import { UIUX_DOMAIN } from '../src/roles/uiux/domain.js'
import { apply as applyHost, delegationDepthOf } from '../src/host.js'
import { sharedWorkflowSkill } from '../src/shared-skills.js'
import {
  DEVELOPER_PERSONA,
  LEADER_PERSONA,
  REVIEWER_PERSONA,
  TESTER_PERSONA,
} from '../src/roles/dev/persona.js'

type Listener = (payload: unknown) => unknown

class FakeCtx {
  readonly services = new Map<string, unknown>()
  readonly effects: Array<{ label: string; dispose: () => void }> = []
  private readonly listeners = new Map<string, Set<Listener>>()
  readonly reflect = { get: (name: string): unknown => this.services.get(name) }

  constructor(services: Record<string, unknown> = {}) {
    for (const [key, value] of Object.entries(services)) this.services.set(key, value)
  }

  get(name: string): unknown {
    return this.services.get(name)
  }

  /** 宿主插件 `apply` 会把接线栈挂成 `ctx.devCompany`（`src/host.ts` 的 `installStack`）。 */
  provide(name: string, value: unknown): () => void {
    this.services.set(name, value)
    return () => this.services.delete(name)
  }

  /**
   * `ctx.plugin` 替身：**不真的挂 Typert Remote 服务**（那件事在 `tests/integration/wiring.spec.ts`
   * 用真 Cordis Context 验），这里只保证接线不因为「ctx 没有 plugin」而多打一条 warn。
   */
  plugin(): void {}

  effect(fn: () => unknown, label = 'effect'): () => void {
    const result = fn()
    const dispose = typeof result === 'function' ? (result as () => void) : () => {}
    this.effects.push({ label, dispose })
    return dispose
  }

  on(event: string, listener: Listener): () => void {
    let set = this.listeners.get(event)
    if (set === undefined) {
      set = new Set()
      this.listeners.set(event, set)
    }
    set.add(listener)
    return () => set.delete(listener)
  }

  emit(event: string, payload: unknown): void {
    for (const listener of this.listeners.get(event) ?? []) listener(payload)
  }
}

function createSkillRegistry() {
  const entries = new Map<string, unknown>()
  return {
    entries,
    register(skill: { name: string }) {
      entries.set(skill.name, skill)
      return () => entries.delete(skill.name)
    },
  }
}

function createPrompt() {
  const sections = new Map<string, { name: string; order: number; text: string }>()
  return {
    sections,
    section(section: { name: string; order: number; text: string }) {
      sections.set(section.name, section)
      return () => sections.delete(section.name)
    },
    getSectionOrder() {
      return 1
    },
  }
}

describe('preset 层资产插件', () => {
  it('cto-assets 注册 12 个角色 Skill + 1 个共享流程 Skill 与 CTO persona', () => {
    const skills = createSkillRegistry()
    const prompt = createPrompt()
    const ctx = new FakeCtx({ skills, systemPrompt: prompt })
    expect(ctoName).toBe('cto-assets')
    applyCtoAssets(ctx as never)
    expect([...skills.entries.keys()].sort()).toEqual([...CTO_DOMAIN.skills.map((s) => s.name), sharedWorkflowSkill().name].sort())
    expect(prompt.sections.get('deployment:persona-prefix')?.text).toBe(CTO_DOMAIN.personaMarkdown)
  })

  it('pm-assets / uiux-assets 注册各自 Skill 与 persona', () => {
    for (const [apply, domain] of [
      [applyPmAssets, PM_DOMAIN],
      [applyUiuxAssets, UIUX_DOMAIN],
    ] as const) {
      const skills = createSkillRegistry()
      const prompt = createPrompt()
      apply(new FakeCtx({ skills, systemPrompt: prompt }) as never)
      expect([...skills.entries.keys()].sort()).toEqual([...domain.skills.map((s) => s.name), sharedWorkflowSkill().name].sort())
      expect(prompt.sections.get('deployment:persona-prefix')?.text).toBe(domain.personaMarkdown)
    }
  })

  it('dev 四个 preset 都注册自己的 persona（Leader / Developer / Tester / Reviewer）', () => {
    const cases = [
      [applyLeaderAssets, LEADER_SKILLS, LEADER_PERSONA],
      [applyDeveloperAssets, DEVELOPER_SKILLS, DEVELOPER_PERSONA],
      [applyTesterAssets, TESTER_SKILLS, TESTER_PERSONA],
      [applyReviewerAssets, REVIEWER_SKILLS, REVIEWER_PERSONA],
    ] as const
    for (const [apply, names, persona] of cases) {
      const skills = createSkillRegistry()
      const prompt = createPrompt()
      apply(new FakeCtx({ skills, systemPrompt: prompt }) as never)
      expect([...skills.entries.keys()].sort()).toEqual([...names].sort())
      expect(prompt.sections.get('deployment:persona-prefix')?.text).toBe(persona)
    }
  })

  it('卸载后 Skill 与 persona 都反注册', () => {
    const skills = createSkillRegistry()
    const prompt = createPrompt()
    const ctx = new FakeCtx({ skills, systemPrompt: prompt })
    applyCtoAssets(ctx as never)
    expect(skills.entries.size).toBe(13)
    for (const effect of ctx.effects) effect.dispose()
    expect(skills.entries.size).toBe(0)
    expect(prompt.sections.size).toBe(0)
  })

  it('缺少 systemPrompt 时不阻断 Skill 注册', () => {
    const skills = createSkillRegistry()
    applyPmAssets(new FakeCtx({ skills }) as never)
    expect(skills.entries.size).toBe(11)
  })
})

describe('宿主插件 dev-domain 权限切换', () => {
  /**
   * 起宿主插件（带一份**最小** config：内存库，不开定时器 / 不落文件）并在用例结束时拆掉接线栈。
   * 不传 config 会走默认的 store 路径（工作区下的 `.dev-company/`），单测不该在仓里落文件。
   */
  async function applyHostInTest(ctx: FakeCtx): Promise<() => Promise<void>> {
    // `workspace_root` 显式给（不去等宿主 workspaceRegistry——这组用例的 ctx 是替身，没有那个服务）；
    // apply 返回 Promise（要等 workspaceRegistry 才解析工作区根），这里 await 到栈装好为止
    await applyHost(ctx as never, {
      workspace_root: process.cwd(),
      store_path: ':memory:',
      files_dir: '.dev-company/files',
      im: { enabled: false },
    })
    const stack = ctx.get('devCompany') as { dispose(): Promise<void> } | undefined
    return async () => {
      await stack?.dispose()
    }
  }

  function setup() {
    const switched: Array<{ session: unknown; name: string }> = []
    const agent = {
      id: 'a1',
      ctx: new FakeCtx(),
      session: { header: {} },
      options: {},
    }
    const agents = { list: () => [agent] }
    const permissionPresets = {
      current: () => 'workspace-write',
      set: (session: unknown, name: string) => switched.push({ session, name }),
    }
    // 工具注册表也给上（接线会往 ctx.tools 注册六个工单工具；缺了只 warn，这里不想多一条噪音）
    const registered: string[] = []
    const tools = {
      register: (definition: { name: string }) => {
        registered.push(definition.name)
        return () => {}
      },
    }
    const ctx = new FakeCtx({ agents, permissionPresets, tools })
    return { ctx, agent, switched, permissionPresets, registered }
  }

  it('dev preset 根会话切到 danger-full-access', async () => {
    const { ctx, agent, switched, permissionPresets } = setup()
    const dispose = await applyHostInTest(ctx)
    try {
      agent.session.header = { agentPreset: 'dev-leader' }
      agent.ctx = new FakeCtx({ agentPresets: { composedPreset: () => 'dev-leader' }, permissionPresets })
      ctx.emit('agent/created', { agent, source: 'test' })
      expect(switched).toHaveLength(1)
      expect(switched[0]?.name).toBe('danger-full-access')
    } finally {
      await dispose()
    }
  })

  it('非 dev preset（cto）不切权限', async () => {
    const { ctx, agent, switched, permissionPresets } = setup()
    const dispose = await applyHostInTest(ctx)
    try {
      agent.session.header = { agentPreset: 'cto' }
      agent.ctx = new FakeCtx({ agentPresets: { composedPreset: () => 'cto' }, permissionPresets })
      ctx.emit('agent/created', { agent, source: 'test' })
      expect(switched).toHaveLength(0)
    } finally {
      await dispose()
    }
  })

  it('子 agent（subagentDepth > 0）不由本插件切权限（继承由平台处理）', async () => {
    const { ctx, agent, switched } = setup()
    const dispose = await applyHostInTest(ctx)
    try {
      agent.session.header = { agentPreset: 'dev-leader' }
      agent.options = { subagentDepth: 1 }
      agent.ctx = new FakeCtx({ agentPresets: { composedPreset: () => 'dev-leader' } })
      ctx.emit('agent/created', { agent, source: 'test' })
      expect(switched).toHaveLength(0)
    } finally {
      await dispose()
    }
  })

  it('delegationDepthOf 取 persisted 与 runtime 的最大值', () => {
    expect(
      delegationDepthOf({
        id: 'x',
        ctx: new FakeCtx() as never,
        session: { header: { delegationDepth: 1 } },
        options: { subagentDepth: 2 },
      } as never),
    ).toBe(2)
  })
})
