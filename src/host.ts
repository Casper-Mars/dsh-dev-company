/**
 * 宿主层插件 `dev-domain` 做两件事：
 *
 * 1. **权限切换**：把 dev 角色会话的权限预设切到 `danger-full-access`（persona 与 Skill 全部在
 *    preset 层注册；权限是会话级状态、不是 preset 组合的一部分，所以必须留在宿主层）；
 * 2. **WorkItem 接线（dev09）**：读 `config`（方案 §5.2 的 `rolePreset` / `lease_ttl` /
 *    `max_attempts` / `im` / 文件与 store 路径）、把 runtime / 调度器 / 审核决定器 / 卡片轮询器 /
 *    Typert 服务各装**一个**实例（`src/wiring.ts` 的 `wireDevCompany`）。
 *
 * 配置有可读错误时**不静默跳过、也不让宿主启动失败**：warn 一行、WorkItem 接线不启用，权限切换照常。
 */
import type { Context } from '@deepseek-ai/cordis'
import { createDomainLogger, peekService, readService, type DomainLogger } from './plugin.js'
import { DEV_COMPANY_STACK_KEY, wireDevCompany, type DevCompanyStack } from './wiring.js'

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

/**
 * 把接线栈挂到 ctx 上：提供 `ctx.devCompany` 服务，并在插件卸载时拆卸（停定时器、反注册工具、关库、清守卫）。
 *
 * `ctx.provide` / `ctx.effect` 都是 Cordis `Context` 的正式成员（类型见 `@deepseek-ai/cordis`），
 * 这里直接用，不做鸭子类型探测——替身只留在测试里。
 */
function installStack(ctx: Context, stack: DevCompanyStack, logger: DomainLogger): void {
  ctx.provide(DEV_COMPANY_STACK_KEY, stack)
  ctx.effect(
    () => () => {
      void stack.dispose().catch((error: unknown) => {
        logger.warn('拆卸 WorkItem 接线栈失败', error)
      })
    },
    'dev-domain:workitem-wiring',
  )
}

/**
 * 宿主插件入口。
 *
 * 权限切换那半段**同步**装好（不依赖任何异步服务）；WorkItem 接线那半段是 async 的——要等宿主
 * `workspaceRegistry` 初始化为它才去解析工作区根（见 `src/wiring.ts#resolveWorkspaceRoot`）。
 * 返回的 Promise **不 reject**：配置错 / 等不到工作区 / 装配失败都只 warn，宿主照常启动。
 *
 * @param ctx 宿主 Context。
 * @param config `cordis.patch.yml` 里 `dev-domain` 那一行的 `config`（缺省按全默认；见 `src/config.ts`）。
 * @returns 接线装好（或明确降级）后 resolve 的 Promise。
 */
export function apply(ctx: Context, config?: unknown): Promise<void> {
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

  // WorkItem 接线（配置错误 / 装配失败都只 warn：宿主照常启动，权限切换不受影响）
  return wireDevCompany(ctx, config, logger).then(
    async (stack) => {
      if (stack === undefined) return
      try {
        installStack(ctx, stack, logger)
      } catch (error) {
        // 插件 fiber 在这段等待（最多等 workspaceRegistry 2s）里被卸载时，ctx.provide / ctx.effect 会抛
        // INACTIVE_EFFECT：这时栈还没挂上 ctx，**没有人**会来 dispose 它（库连接、六个工具注册、定时器、
        // 一次性构造守卫都会留着）。这里自己拆干净再 warn——dispose 是幂等的，重复调用无害。
        logger.warn('接线栈挂到 ctx 上失败（插件已卸载？），已自行拆卸', error)
        await stack.dispose().catch((disposeError: unknown) => {
          logger.warn('拆卸 WorkItem 接线栈失败', disposeError)
        })
      }
    },
    (error: unknown) => {
      logger.warn('WorkItem 接线失败，本次未启用', error)
    },
  )
}
