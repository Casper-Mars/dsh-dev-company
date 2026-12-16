/**
 * 宿主层插件 `dev-domain`：只做一件事 —— 把 dev 角色会话的权限预设切到
 * `danger-full-access`。persona 与 Skill 全部在 preset 层注册。
 *
 * 权限是会话级状态、不是 preset 组合的一部分，所以必须留在宿主层。
 */
import type { Context } from '@deepseek-ai/cordis'
import { createDomainLogger, peekService, readService, type DomainLogger } from './plugin.js'

export const name = 'dev-domain'

export const inject: string[] = ['agents']

const ROLE_PERMISSION_PRESET = 'danger-full-access'

const DEV_PRESETS = new Set(['dev-leader', 'dev-developer', 'dev-tester', 'dev-reviewer'])

interface PermissionPresetsLike {
  current(session: unknown): string
  set(session: unknown, name: string): void
}

interface AgentSessionLike {
  readonly header?: {
    readonly delegationDepth?: number
    readonly agentPreset?: string
  }
}

interface AgentLike {
  readonly id: string
  readonly ctx: Context
  readonly session?: AgentSessionLike
  readonly options?: { readonly subagentDepth?: number }
}

interface AgentEventContext {
  on(
    event: 'agent/created',
    listener: (payload: {
      agent: AgentLike
      source: string
      signal?: AbortSignal
    }) => void | Promise<void>,
  ): () => void
}

interface AgentRegistryLike {
  list(): readonly AgentLike[]
}

interface AgentPresetsLike {
  composedPreset(ctx: Context): string | undefined
}

function readAgentRegistry(ctx: Context): AgentRegistryLike | undefined {
  const service = peekService(ctx, 'agents')
  if (
    service !== null &&
    typeof service === 'object' &&
    typeof (service as AgentRegistryLike).list === 'function'
  ) {
    return service as AgentRegistryLike
  }
  return undefined
}

export function delegationDepthOf(agent: AgentLike): number {
  const persisted = agent.session?.header?.delegationDepth ?? 0
  const runtime = agent.options?.subagentDepth
  if (
    runtime !== undefined &&
    (!Number.isSafeInteger(runtime) || runtime < 0 || Object.is(runtime, -0))
  ) {
    throw new TypeError('agent subagentDepth must be a non-negative safe integer')
  }
  return Math.max(persisted, runtime ?? 0)
}

function composedPresetOf(agent: AgentLike): string | undefined {
  const service = peekService(agent.ctx, 'agentPresets')
  if (service !== null && typeof service === 'object') {
    const composedPreset = (service as AgentPresetsLike).composedPreset
    if (typeof composedPreset === 'function') {
      try {
        const value = composedPreset.call(service, agent.ctx)
        if (typeof value === 'string' && value.length > 0) return value
      } catch {
        // 落到 header
      }
    }
  }

  const persisted = agent.session?.header?.agentPreset
  if (typeof persisted === 'string' && persisted.length > 0) return persisted
  return undefined
}

class LeaderPermissionSwitcher {
  private readonly warned = new Set<string>()

  constructor(
    private readonly ctx: Context,
    private readonly logger: DomainLogger,
  ) {}

  installExisting(): void {
    const registry = readAgentRegistry(this.ctx)
    if (registry === undefined) {
      this.warnOnce('agents-missing', 'ctx.agents 不可用，跳过已存在 agent 的权限预设切换')
      return
    }
    let agents: readonly AgentLike[]
    try {
      agents = registry.list()
    } catch (error) {
      this.logger.warn('读取 ctx.agents.list() 失败，跳过权限预设切换', error)
      return
    }
    for (const agent of agents) this.applyRolePermission(agent)
  }

  onCreated(payload: { agent: AgentLike }): void {
    this.applyRolePermission(payload.agent)
  }

  private applyRolePermission(agent: AgentLike): void {
    // 子会话不走这段切换。权限继承由 dsh 在派生时处理（父会话是 danger-full-access，子会话也拿到），
    // 本插件只负责根会话的默认档，不负责也不阻止继承——口径见 wiki/decisions 的 ADR-7。
    if ((agent.options?.subagentDepth ?? 0) > 0) return
    const presetId = composedPresetOf(agent)
    if (presetId === undefined || !DEV_PRESETS.has(presetId)) return
    if (agent.session === undefined) return

    const service = peekService(agent.ctx, 'permissionPresets')
    if (service === null || typeof service !== 'object') return
    const candidate = service as Partial<PermissionPresetsLike>
    if (typeof candidate.set !== 'function') return

    try {
      if (typeof candidate.current === 'function' && candidate.current(agent.session) === ROLE_PERMISSION_PRESET) return
      candidate.set(agent.session, ROLE_PERMISSION_PRESET)
    } catch (error) {
      this.logger.warn(`切换 dev 会话权限预设失败（preset=${presetId}）`, error)
    }
  }

  private warnOnce(key: string, message: string): void {
    if (this.warned.has(key)) return
    this.warned.add(key)
    this.logger.warn(message)
  }
}

export function apply(ctx: Context): void {
  const logger = createDomainLogger(readService(ctx, 'logger'), 'dev-domain')
  const switcher = new LeaderPermissionSwitcher(ctx, logger)
  const events = ctx as unknown as AgentEventContext

  ctx.effect(() => {
    const offCreated = events.on('agent/created', (payload) => switcher.onCreated(payload))
    return () => {
      offCreated()
    }
  }, 'dev-domain:permission-preset')

  switcher.installExisting()
}
