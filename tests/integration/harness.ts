/**
 * 跨卡集成测试的宿主替身：真的 Cordis `Context` + 假的 `agents` / `sessionPersistence` /
 * `agentPresets` / `agentDefaultModel` / `workspaceRegistry`，装配走真的宿主插件
 * （`src/host.ts` 的 `apply(ctx, config)` → `src/wiring.ts`）。
 *
 * 这里**不发网络请求、不连真实飞书、不读真实工作区**：数据库用 `store_path: ':memory:'` 或
 * 临时目录（重启用例要文件库），文件根目录用临时目录，`fetch` 由用例自己注入假实现。
 * `timers` 一律关掉（`createDevCompanyWiring` 的选项），轮询 / tick 由用例手动打——验证的是
 * 一轮的行为，不是「定时器有没有按时响」。
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { apply as applyHost } from '../../src/host.js'
import { parseDevCompanyConfig, type ResolvedDevCompanyConfig, type ResolvedImConfig } from '../../src/config.js'
import type { LarkSdkLike } from '../../src/im/lark-sdk.js'
import type { ImCardMessenger } from '../../src/im/types.js'
import { DEV_COMPANY_STACK_KEY, createDevCompanyWiring, type DevCompanyStack } from '../../src/wiring.js'

/** 假会话（宿主 Agent 的最小替身：只记录 followup 收到的文本）。 */
export interface FakeAgent {
  readonly id: string
  readonly followups: string[]
  followup(message: unknown): Promise<void>
}

/** 一次 `agents.create` / `resume` 的记录（会话号、cwd、preset、setup 里 mount 的 preset）。 */
export interface SessionRecord {
  readonly kind: 'create' | 'resume'
  readonly sessionId: string
  readonly agentPreset?: string
  readonly cwd?: string
  readonly mountedPresets: string[]
}

/** 假宿主服务集合。 */
export interface FakeHost {
  readonly agents: {
    get(id: string): FakeAgent | undefined
    /** 权限切换那段（`src/host.ts`）会读 `agents.list()`；这里给空数组（没有已存在的 agent）。 */
    list(): FakeAgent[]
    create(options: Record<string, unknown>): Promise<{ agent: FakeAgent; dispose(): Promise<void> }>
    resume(options: Record<string, unknown>): Promise<{ agent: FakeAgent; dispose(): Promise<void> }>
  }
  /** 让某个会话「死了」（`agents.get` 取不到）——续租探针据此判「会话不在」。 */
  dropAgent(id: string): void
  /** 让这些会话的 `create` 挂住（验证唤醒钩子的超时预算）；放行用 `releaseCreate`。 */
  hangCreate: Set<string>
  /** 放行一个被 `hangCreate` 挂住的 `create`。 */
  releaseCreate(id: string): void
  /** 该会话收到的 followup 文本（没有这个会话就是空数组）。 */
  followupsOf(id: string): readonly string[]
  readonly sessionPersistence: { stat(id: string): Promise<unknown> }
  readonly agentPresets: { resolve(id?: string): { id: string }; mount(agentCtx: unknown, id: string): void }
  readonly agentDefaultModel: { currentSelection(): { provider: string; model: string } }
  /** 已建 / 已恢复的会话记录（断言「派发用的 preset 与 sessionId」用）。 */
  readonly records: SessionRecord[]
  /** 让 `stat` 命中（走 resume 分支）的会话号集合。 */
  readonly persisted: Set<string>
  /** 故意让 `create` 失败的会话号集合（验证派发失败分支）。 */
  readonly failCreate: Set<string>
  /** 假工具注册表（`ctx.tools`）：记录注册进来的工具定义，`dispose` 时移除。 */
  readonly tools: {
    register(definition: { name: string }): () => void
  }
  /** 已注册的工具（`name → definition`）——断言「六工具挂上来了」用。 */
  readonly toolDefinitions: Map<string, { name: string; execute(args: unknown, exec: unknown): Promise<unknown> }>
}

/** 建一套假宿主服务。 */
export function createFakeHost(): FakeHost {
  const agentsById = new Map<string, FakeAgent>()
  const records: SessionRecord[] = []
  const persisted = new Set<string>()
  const failCreate = new Set<string>()
  const hangCreate = new Set<string>()
  const pendingCreates = new Map<string, () => void>()

  // followup 记录按会话号聚合（`dropAgent` 之后会话重建，历史仍看得见——同一数组对象会被复用）
  const followupLists = new Map<string, string[]>()
  const followupListOf = (id: string): string[] => {
    let list = followupLists.get(id)
    if (list === undefined) {
      list = []
      followupLists.set(id, list)
    }
    return list
  }

  const makeAgent = (id: string): FakeAgent => ({
    id,
    followups: followupListOf(id),
    async followup(message: unknown): Promise<void> {
      followupListOf(id).push(extractText(message))
    },
  })

  const ensureAgent = (id: string): FakeAgent => {
    let agent = agentsById.get(id)
    if (agent === undefined) {
      agent = makeAgent(id)
      agentsById.set(id, agent)
    }
    return agent
  }

  const agentPresets = {
    resolve(id?: string) {
      return { id: id === undefined || id === '' ? 'cto' : id }
    },
    mount(_agentCtx: unknown, id: string) {
      // setup 回调里 mount 的 preset 由 create / resume 记录（见下）
      lastMounts.push(id)
    },
  }
  const lastMounts: string[] = []

  const toolDefinitions = new Map<
    string,
    { name: string; execute(args: unknown, exec: unknown): Promise<unknown> }
  >()

  return {
    records,
    persisted,
    failCreate,
    hangCreate,
    toolDefinitions,
    tools: {
      register(definition: { name: string }) {
        toolDefinitions.set(definition.name, definition as never)
        return () => {
          toolDefinitions.delete(definition.name)
        }
      },
    },
    dropAgent: (id: string) => {
      agentsById.delete(id)
    },
    releaseCreate: (id: string) => {
      const release = pendingCreates.get(id)
      pendingCreates.delete(id)
      hangCreate.delete(id)
      release?.()
    },
    followupsOf: (id: string) => followupLists.get(id) ?? [],
    agents: {
      get: (id) => agentsById.get(id),
      list: () => [...agentsById.values()],
      async create(options) {
        const sessionId = String(options.sessionId)
        if (failCreate.has(sessionId)) throw new Error('create 失败（测试注入）：' + sessionId)
        if (hangCreate.has(sessionId)) {
          await new Promise<void>((resolve) => {
            pendingCreates.set(sessionId, resolve)
          })
        }
        const mounted: string[] = []
        const before = lastMounts.length
        if (typeof options.setup === 'function') await options.setup({ sessionId })
        mounted.push(...lastMounts.slice(before))
        lastMounts.length = before
        const meta = (options.meta ?? {}) as { cwd?: string; agentPreset?: string }
        records.push({
          kind: 'create',
          sessionId,
          ...(meta.agentPreset === undefined ? {} : { agentPreset: meta.agentPreset }),
          ...(meta.cwd === undefined ? {} : { cwd: meta.cwd }),
          mountedPresets: mounted,
        })
        return { agent: ensureAgent(sessionId), dispose: async () => {} }
      },
      async resume(options) {
        const sessionId = String(options.resumeSessionId)
        const mounted: string[] = []
        const before = lastMounts.length
        if (typeof options.setup === 'function') await options.setup({ sessionId })
        mounted.push(...lastMounts.slice(before))
        lastMounts.length = before
        records.push({ kind: 'resume', sessionId, mountedPresets: mounted })
        return { agent: ensureAgent(sessionId), dispose: async () => {} }
      },
    },
    sessionPersistence: {
      async stat(id: string) {
        return persisted.has(id) ? { header: {} } : undefined
      },
    },
    agentPresets,
    agentDefaultModel: { currentSelection: () => ({ provider: 'fake-provider', model: 'fake-model' }) },
  }
}

/** 从 `createUserMessage` 的产物里取文本（不依赖消息类型细节）。 */
function extractText(message: unknown): string {
  if (typeof message === 'string') return message
  if (message !== null && typeof message === 'object') {
    const content = (message as { content?: unknown }).content
    if (Array.isArray(content)) {
      return content
        .map((part) =>
          part !== null && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string'
            ? (part as { text: string }).text
            : '',
        )
        .join('')
    }
  }
  return ''
}

/** 一个临时目录（文件根目录 / store 文件 / 工作区根都落在它下面）。 */
export function makeWorkspace(): { root: string; cleanup(): void } {
  const root = mkdtempSync(path.join(tmpdir(), 'dev-company-it-'))
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) }
}

/** 启动结果：接线栈 + 假宿主 + 落盘路径 + 拆卸。 */
export interface BootedHost {
  readonly stack: DevCompanyStack
  readonly config: ResolvedDevCompanyConfig
  readonly host: FakeHost
  readonly root: string
  /** 宿主 Context（`ctx.get('devCompanyRemote')` 拿 Web 数据通道的 Typert 服务）。 */
  readonly ctx: Context
  /** 已在 `ctx.tools` 上注册的工单工具（`toolDefinitions` 的便捷读法）。 */
  toolDefinitions: Map<string, { name: string; execute(args: unknown, exec: unknown): Promise<unknown> }>
  /** 手动打一轮调度 tick + 等触发轮次结束。 */
  tick(): Promise<void>
  /** 只等触发轮次结束（写操作后的 fire-and-forget 轮次）。 */
  settle(): Promise<void>
  /** 拆卸（关库、清一次性构造守卫）；同一 `root` 上再 boot 一次就是「Host 重启」。 */
  dispose(): Promise<void>
}

/** 默认配置（测试用：`:memory:` 库、临时文件目录、`im` 关、`timers` 关）。 */
export function defaultTestConfig(root: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    workspace_root: root,
    store_path: ':memory:',
    lease_ttl: '1s',
    max_attempts: 3,
    tick_interval: '30s',
    im: { enabled: false },
    ...overrides,
  }
}

/**
 * 走**真的** `host.ts` 的 `apply(ctx, config)` 起一套接线：假宿主服务注册在真 Cordis `Context` 上。
 *
 * `timers` 固定 `false`：接口上没有关定时器的配置键（生产要挂定时器），所以直接调
 * `applyHost` 之外，用例也可以走 `bootWiring`（见下）——两者共用 `createDevCompanyWiring`。
 */
export async function bootHost(options: {
  root: string
  config?: Record<string, unknown>
  host?: FakeHost
  /** 走插件 `apply` 还是直接建栈（默认直接建栈，便于关定时器与注入时钟）；`plugin` 只验 `apply` 的配置路径。 */
  mode?: 'wiring' | 'plugin'
  now?: () => Date
  /** 飞书 messenger 注入（`im.enabled=true` 的用例用 fake，不连真网络）。 */
  createMessenger?: (im: ResolvedImConfig, warn: (message: string) => void) => ImCardMessenger
  /** 官方飞书 SDK 注入（出站 Client / 文档导入 / 长连接同一份注入面；不连真飞书）。 */
  larkSdk?: LarkSdkLike
  /** 收集接线层的 warn / info（断言「配置错了会报警」用）。 */
  logs?: { warn: string[]; info: string[] }
  /** 不提供 `ctx.tools`（模拟没有 dsh-tools 的 profile：六个工具注册不上，只 warn）。 */
  withoutToolsService?: boolean
}): Promise<BootedHost> {
  const host = options.host ?? createFakeHost()
  const config = parseDevCompanyConfig(options.config ?? defaultTestConfig(options.root), options.root)
  const ctx = new Context()
  ctx.provide('agents', host.agents as never)
  ctx.provide('sessionPersistence', host.sessionPersistence as never)
  ctx.provide('agentPresets', host.agentPresets as never)
  ctx.provide('agentDefaultModel', host.agentDefaultModel as never)
  if (options.withoutToolsService !== true) ctx.provide('tools', host.tools as never)

  let stack: DevCompanyStack | undefined
  if (options.mode === 'plugin') {
    // apply 现在返回 Promise（要等 workspaceRegistry 才解析工作区根，见 src/wiring.ts）
    await applyHost(ctx as never, options.config ?? defaultTestConfig(options.root))
    stack = ctx.get(DEV_COMPANY_STACK_KEY) as DevCompanyStack | undefined
  } else {
    stack = createDevCompanyWiring({
      ctx,
      config,
      timers: false,
      warn: (message: string) => options.logs?.warn.push(message),
      info: (message: string) => options.logs?.info.push(message),
      ...(options.now === undefined ? {} : { now: options.now }),
      ...(options.createMessenger === undefined ? {} : { createMessenger: options.createMessenger }),
      ...(options.larkSdk === undefined ? {} : { larkSdk: options.larkSdk }),
    })
  }
  if (stack === undefined) throw new Error('接线没建起来（测试脚手架问题）')
  return {
    stack,
    config,
    host,
    root: options.root,
    ctx,
    toolDefinitions: host.toolDefinitions,
    tick: () => stack.tick(),
    settle: () => stack.settle(),
    dispose: async () => {
      await stack.dispose()
      if (options.mode === 'plugin') await ctx.dispose?.()
    },
  }
}
