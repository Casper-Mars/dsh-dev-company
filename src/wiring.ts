/**
 * 宿主侧接线（方案 §5.2 / §7 M3）：在 `dev-domain` 插件激活处把整条链路装起来，**整个 Host 只有
 * 一个 runtime、一个调度器、一个审核决定器、一个卡片轮询器**。
 *
 * 装配清单（一个实例一件，全部由本文件建并互相串联）：
 *
 * | 组件 | 怎么建 | 谁用 |
 * |------|--------|------|
 * | runtime | `createWorkitemRuntime({ db, from, leaseTtlMs, maxAttempts, isSessionLive })` | 调度器、审核决定器、Web 数据通道、工具层 |
 * | 调度器 | `createSessionDispatcher({ runtime, ensureSession })` | 五个钩子（见下） |
 * | 审核决定器 | `createReviewDecider({ runtime, db, wake })` | Web 收件箱与飞书卡片共用一份 `decide` |
 * | 卡片轮询器 | `createReviewCardPoller({ runtime, db, messenger, config, resolveProjectName, resolveLinks })` | 只在 `im.enabled` 时建 |
 * | 审核回调 | `createCardActionHandler({ db, decide, allowedChatIds })` | 只在 `im.enabled` 时建 |
 * | 长连接回调 | `createCardActionConnection({ appId, appSecret, handler, sdk })` | 只在 `im.enabled` 时建并 `start()`；只订阅 `card.action.trigger` |
 * | 文档导入 | `createDocImporter` + `createDocLinkResolver` | 只在 `im.enabled` 且配了 `doc_folder_token` 时建；注入 poller 的 `resolveLinks`（同步返回、导入在后台跑，完成后下一轮指纹变化 → patch 补链接；栈上留 `imDocLinks` 供对账） |
 * | Typert 服务 | `ctx.plugin(DevCompanyRemoteService, deps)` | 浏览器数据通道（十六个 `@Remote` 方法） |
 * | 文件服务 | `createLocalFileService({ filesDir })` | `files.*` 处理器与数据服务 |
 * | agent 工具面 | `createWorkitemToolDefinitions({ runtime })` + `createProductProjectToolDefinitions({ tools })` → `ctx.tools.register(...)` | **6 个 `workitem_*` + 5 个产品/项目工具**；execute 走同一个 `triggeredRuntime` / 同一套同步写入入口，`ctx.tools` 缺失只 warn 不阻断接线 |
 *
 * **五个触发钩子接到哪里**（方案 §2.3）：
 * - `onWorkitemCreated`：工单写操作落库后（`workitem_create` / `runWrite` 返回一条 `queued` 工单）——
 *   按该工单所属项目扫候选；
 * - `onDependencyResolved`：工单落 `done` / `cancelled` 之后；按项目扫；
 * - `onReviewApproved`：审核通过后先通知处理该工单的 agent，再按项目扫依赖；
 * - `onReviewRejected`：审核打回（`wake.onReviewRejected`）；
 * - `onHostStartup`：接线末尾打一次（回收上一进程遗留的 `working`，再扫全部 `queued`）；
 * - `onTick`：**一个** `setInterval`（`config.tick_interval`，缺省 30s），**不叠加**。
 * 卡片轮询同样**一个** `setInterval`（`config.im.poll_interval`），且 `im.enabled=false` 时不建定时器。
 * 卡片回调走飞书**长连接**（`src/im/ws.ts`）：`im.enabled=true` 时建**一条**连接（整 Host 一条，守卫在一次性
 * 构造层），`dispose` 时 `stop()`；启动失败只 warn（`start()` 永不 reject），不阻断宿主。
 * 文档导入（`doc_folder_token` / 每材料最多 2 次）在接线层装配并注入 poller 的 `resolveLinks`；
 * 缺 `doc_folder_token` 只 warn、卡片产物链接回退文件名（poller 的缺省降级）。**导入不在发卡关键路径上**：
 * `resolveLinks` 同步回退文件名并在后台触发导入（不 await、同一材料 in-flight 去重），导入完成后下一轮
 * 指纹（含链接 url）变化 → patch 原卡补链接；一轮 `tick` 不会被一个卡住的导入拖住。
 * **飞书三处（出站发卡 / 文档导入 / 回调长连接）统一走官方 SDK**（适配层 `src/im/lark-sdk.ts`，按需懒加载）：
 * 接线层用同一份 `larkSdk` 注入面把它们接进 `im` 的三件实例（单测注入假 SDK，不连真飞书）。
 *
 * **触发合并（in-flight 合并，`dispatch.ts` 留给接线层那件事）**：同一时间只跑一轮派发（调度器内部
 * 单飞），接线层再加一层「在飞的一轮没结束时，新的触发只留一条待跑」——`setInterval` 与连续写操作不会
 * 把单飞链堆成长队（堆积的是待跑条数，最多 1 条）。`settle()` 是触发之后的**对账点**（fire-and-forget
 * 的轮次全部跑完才 resolve），自测与验收用它对齐时序。
 *
 * **一次性构造守卫在本层**（`activeWiring`）：`createDevCompanyWiring` 第二次调用只 warn 并返回
 * `undefined`——不建第二个 runtime / 调度器（那两个的「整 Host 一个实例」不变量在各自文件头里，
 * 守卫按 wiki/modules/runtime 的口径留在接线层，**没有**塞进 `createWorkitemRuntime`）。
 *
 * **会话唤醒的 3 秒预算**：`review.ts` 的 `decide` 会 **await** 唤醒钩子。接线层给的钩子是
 * 「等这次派发轮次，最多等 `WAKE_TIMEOUT_MS`（3s）；超时 warn 一行后先返回」，钩子的失败只 warn
 * （决定已经落库，重试只会撞 `invalid_transition`）——飞书回调 / Web 请求都不会被一轮慢派发挂住。
 *
 * **配置错了怎么办**：`parseDevCompanyConfig` 的可读错误由 `host.ts` 接住后 warn 一行并**不启用**本层
 * （宿主照常启动、权限切换照常；不是静默跳过，也不会启动即崩）。
 */
import { mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import type { Context } from '@deepseek-ai/cordis'
import {
  parseDevCompanyConfig,
  type ResolvedDevCompanyConfig,
  type ResolvedImConfig,
} from './config.js'
import { createLocalFileService, type LocalFileService } from './files/file-service.js'
import { createCardActionHandler, type CardActionHandler } from './im/callback.js'
import { createDocLinkResolver, type DocLinkResolver } from './im/doc-links.js'
import { createFeishuMessenger } from './im/feishu.js'
import { createDocImporter } from './im/importer.js'
import { DEFAULT_FEISHU_TIMEOUT_MS, type LarkSdkLike } from './im/lark-sdk.js'
import {
  createReviewCardPoller,
  type ReviewCardPoller,
  type ReviewLinksResolver,
} from './im/poller.js'
import type { ImCardMessenger } from './im/types.js'
import { createCardActionConnection, type CardActionConnection } from './im/ws.js'
import { peekService, readService, type DomainLogger } from './plugin.js'
import {
  createSessionDispatcher,
  createSessionLiveProbe,
  type DispatchPass,
  type SessionDispatcher,
} from './runtime/dispatch.js'
import { createReviewDecider, type ReviewDecider, type ReviewWakeOptions } from './runtime/review.js'
import {
  ensureSession,
  type EnsureAgentDefaultModelLike,
  type EnsureAgentsLike,
  type EnsureAgentPresetsLike,
  type EnsureSessionPersistenceLike,
  type EnsureSessionResult,
  type SessionTarget,
} from './runtime/session-ensure.js'
import {
  createWorkitemRuntime,
  type WorkitemRuntime,
} from './runtime/workitem-runtime.js'
import { openStoreAndMigrate } from './store/migrate.js'
import {
  createProductProjectToolDefinitions,
  createWorkitemToolDefinitions,
  currentToolActor,
  PRODUCT_PROJECT_TOOL_NAMES,
  WORKITEM_TOOL_NAMES,
  type AgentToolDefinition,
} from './tools/agent-tools.js'
import { readProject } from './tools/product-project-rows.js'
import { createProductProjectTools } from './tools/product-project-tools.js'
import { WEB_ACTOR } from './web/data-service.js'
import type { DevCompanyDataServiceDeps } from './web/data-service.js'
import { DevCompanyRemoteService } from './web/typert-service.js'

/** 日志前缀。 */
export const WIRING_TAG = '[dsh-dev-company/wiring]'

/** 审核决定等唤醒钩子的预算（方案：回调要 3 秒内返回），超时只 warn 不报错。 */
export const WAKE_TIMEOUT_MS = 3000

/** 拆卸时等在飞轮次的上界（毫秒）：一轮挂住也不能让拆卸跟着挂住。 */
export const DISPOSE_SETTLE_TIMEOUT_MS = 1000


/**
 * 接线栈的 Cordis 服务名（`ctx.get('devCompany')` 拿到的就是这份栈）。
 *
 * 与 `src/web/typert-service.ts` 的 `DEV_COMPANY_REMOTE_KEY`（`devCompanyRemote`，数据通道那份）
 * 不是一件事：两个常量名区分开，免得把「栈」和「Remote 服务」当成同一个服务。
 */
export const DEV_COMPANY_STACK_KEY = 'devCompany'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** 本包的 WorkItem 接线栈（`src/wiring.ts` 提供）：runtime / 调度器 / 审核决定器 / 轮询器 / 回调。 */
    devCompany: DevCompanyStack
  }
}

/** 触发一次派发轮的请求：五个钩子 + 两种「写操作落库」的对账。 */
type PassRequest =
  | { kind: 'created'; workitemId: string }
  | { kind: 'dependency'; workitemId?: string }
  | { kind: 'rejected'; workitemId: string }
  | { kind: 'startup' }
  | { kind: 'tick' }

/** 接线栈：整条链路的那几份实例 + 自测 / 运维入口。 */
export interface DevCompanyStack {
  /** 解析后的运行期配置（配置唯一的归一化出口）。 */
  readonly config: ResolvedDevCompanyConfig
  /** store 连接（已 migrate；`dispose` 时关闭）。 */
  readonly db: DatabaseSync
  /** 唯一一个 runtime（写操作串行队列 + lease）。 */
  readonly runtime: WorkitemRuntime
  /** 唯一一个调度器。 */
  readonly dispatcher: SessionDispatcher
  /** 唯一一个审核决定器（Web 与飞书共用）。 */
  readonly reviewDecider: ReviewDecider
  /** 文件服务（`filesDir` 已按配置 resolve）。 */
  readonly files: LocalFileService
  /** 卡片轮询器；`im.enabled=false` 时是 `undefined`。 */
  readonly imPoller: ReviewCardPoller | undefined
  /** 卡片回调处理器；`im.enabled=false` 时是 `undefined`。 */
  readonly cardActionHandler: CardActionHandler | undefined
  /** 卡片回调的长连接（`im.enabled=true` 时建，`dispose` 时 stop）；关着 / 装配失败时是 `undefined`。 */
  readonly imConnection: CardActionConnection | undefined
  /**
   * 产物链接解析器（文档导入，`im.enabled=true` 且配了 `doc_folder_token` 时建）；`resolveLinks` 同步返回，
   * 导入在后台跑（`waitForImports()` 是自测 / 验收的对账点）；关着 / 缺 token 时是 `undefined`。
   */
  readonly imDocLinks: DocLinkResolver | undefined
  /** 已注册到 `ctx.tools` 的 agent 工具名（`ctx.tools` 不可用时是空数组，接线会 warn）。 */
  readonly registeredTools: readonly string[]
  /** 手动打一轮调度 tick（定时器之外的验收入口），跑完等触发轮次结束。 */
  tick(): Promise<void>
  /** 手动打一轮卡片轮询；没有轮询器时返回 `undefined`。 */
  pollCards(): Promise<unknown>
  /** 等所有已触发的派发轮次跑完（fire-and-forget 之后的对账点）。 */
  settle(): Promise<void>
  /** 拆卸：停定时器、关库、释放一次性构造守卫（宿主卸载 / 自测的「重启」用）。 */
  dispose(): Promise<void>
}

/** 接线选项。 */
export interface DevCompanyWiringOptions {
  /** 宿主 ctx（真实 Cordis Context：用来探服务、挂 Remote 服务、注册清理）。 */
  ctx: Context
  /** 解析后的配置。 */
  config: ResolvedDevCompanyConfig
  /** warn 日志（缺省 `console.warn`）。 */
  warn?: (message: string) => void
  /** info 日志（缺省不打印）。 */
  info?: (message: string) => void
  /** 时钟（毫秒级 date）；缺省 `() => new Date()`。 */
  now?: () => Date
  /** 是否挂定时器（默认挂；自测传 `false` 走 `tick()` 手动打）。 */
  timers?: boolean
  /** 飞书 messenger 注入（自测用 fake；缺省在 `im.enabled` 时建真实客户端）。 */
  createMessenger?: (im: ResolvedImConfig, warn: (message: string) => void) => ImCardMessenger
  /**
   * 官方飞书 SDK 注入（出站 Client / 文档导入 Client / 长连接 WSClient 走的都是同一份注入面）：
   * 自测用假 SDK，不连真飞书；缺省由各模块按需懒加载 `@larksuiteoapi/node-sdk`。
   */
  larkSdk?: LarkSdkLike
}

/** 当前生效的接线栈（一次性构造守卫；`dispose` 后清空）。 */
let activeStack: DevCompanyStack | null = null

/** 读当前生效的接线栈（守卫的可判定出口；没有就是 `null`）。 */
export function activeWiring(): DevCompanyStack | null {
  return activeStack
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 等 `ms` 毫秒（`unref` 过，不顶住进程退出）。 */
function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    timer.unref?.()
  })
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/** `ctx.workspaceRegistry` 的最小结构替身（`list()` 可能同步也可能异步，两者都等）。 */
interface WorkspaceRegistryLike {
  list(): unknown
}

/** 探测结果：为什么用了这个根（写进 warn / info，排障时看得出是哪条分支）。 */
export interface WorkspaceRootProbe {
  /** 用的根（`resolve` 过的绝对路径）。 */
  readonly root: string
  /** 来源：配置写入 / 宿主工作区表 / 进程目录回落。 */
  readonly source: 'config' | 'registry' | 'fallback'
  /** 回落或异常时的说明（已含「服务在不在 / list 结果 / 异常原文」）；正常时是空串。 */
  readonly detail: string
}

/** 等 host `workspaceRegistry` 就绪的预算（毫秒）：服务可能晚于本插件激活（`dsh-workspace` 的 init 是异步的）。 */
export const WORKSPACE_WAIT_MS = 2000

/** 把探测到的服务读成 `workspaceRegistry` 的最小形状（形状不对就是 `undefined`）。 */
function asWorkspaceRegistry(service: unknown): WorkspaceRegistryLike | undefined {
  if (!isObject(service)) return undefined
  const candidate = service as Partial<WorkspaceRegistryLike>
  return typeof candidate.list === 'function' ? (candidate as WorkspaceRegistryLike) : undefined
}

/** 取「已激活」的 `workspaceRegistry`（strict：未初始化的实例不算，避免拿半成品实例探出错误的根）。 */
function activeWorkspaceRegistry(ctx: Context): WorkspaceRegistryLike | undefined {
  return asWorkspaceRegistry(ctx.get('workspaceRegistry', true))
}

/**
 * 工作区根：**先等 `workspaceRegistry` 就绪**（可选注入，不写进宿主插件的 `inject`——缺这个服务的
 * profile 也要能接线、权限切换照常），再取会话数最多的那个工作区；等不到 / 读不出就回落 `process.cwd()`。
 *
 * 为什么要等：`dsh-workspace` 的初始化是异步的，`dev-domain` 只 inject `agents`。激活时直接
 * `peekService` 会拿到未初始化实例，`list()` 抛错被吞掉就静默回落进程目录——`store_path` /
 * `files_dir` / 新会话 cwd 三处落点就随激活顺序漂移。这里改成：
 * - 已激活 → 直接用；
 * - 未激活 → `ctx.inject(['workspaceRegistry'], ...)` 等它（最多 `WORKSPACE_WAIT_MS`）；
 * - 等不到 / `list()` 抛错 / 列表为空 / 所有工作区都没有会话 → **warn 一行带探测结果**，回落进程目录。
 *
 * @param ctx 宿主 Context（带 `get` / `inject` 的真 Cordis Context）。
 * @param rawConfig `dev-domain` 的 config（`workspace_root` 显式写了就不用探测）。
 * @param options `waitMs` 等服务的预算（单测注入小值）、`warn` 记录回落原因。
 * @returns 探测结果（根 + 来源 + 说明）。
 */
export async function resolveWorkspaceRoot(
  ctx: Context,
  rawConfig: unknown,
  options: { waitMs?: number; warn?: (message: string) => void } = {},
): Promise<WorkspaceRootProbe> {
  const raw = isObject(rawConfig) ? rawConfig : {}
  const declared = typeof raw.workspace_root === 'string' ? raw.workspace_root.trim() : ''
  if (declared !== '') return { root: resolve(declared), source: 'config', detail: '' }

  const warn = options.warn ?? ((): void => {})
  const waitMs = options.waitMs ?? WORKSPACE_WAIT_MS
  const fallback = (detail: string): WorkspaceRootProbe => {
    warn(WIRING_TAG + ' 工作区根回落到进程目录 ' + process.cwd() + '：' + detail)
    return { root: process.cwd(), source: 'fallback', detail }
  }

  let registry = activeWorkspaceRegistry(ctx)
  if (registry === undefined) {
    // 未激活：可选注入等它（调用方没写进 inject，缺这个服务的 profile 不会因此不激活）
    let resolveArrived: (value: WorkspaceRegistryLike | undefined) => void = () => {}
    const arrived = new Promise<WorkspaceRegistryLike | undefined>((resolvePromise) => {
      resolveArrived = resolvePromise
    })
    const injectFiber = ctx.inject(['workspaceRegistry'], () => {
      // 回调里先读「已激活」的（strict）；读不到再退一步读服务本身（注入刚触发时的竞态）
      resolveArrived(activeWorkspaceRegistry(ctx) ?? asWorkspaceRegistry(peekService(ctx, 'workspaceRegistry')))
    })
    const TIMEOUT = Symbol('workspaceRegistry-timeout')
    const raced = await Promise.race([arrived, delay(waitMs).then(() => TIMEOUT)])
    // 不管等没等到，这个注入 fiber 都只为一件事存在（等服务就绪）：用完就撤销，不留常驻的注入监听
    // （超时分支尤其要撤——否则每个缺 workspaceRegistry 的 profile 都会永远挂着一个等不到的 fiber）
    try {
      await injectFiber.dispose()
    } catch (error) {
      warn(WIRING_TAG + ' 撤销 workspaceRegistry 注入 fiber 失败（不影响结论）：' + messageOf(error))
    }
    if (raced === TIMEOUT) {
      const pending = peekService(ctx, 'workspaceRegistry')
      return fallback(
        'ctx.workspaceRegistry 在 ' + waitMs + 'ms 内没有就绪（服务' +
          (pending === undefined || pending === null ? '始终不存在（profile 里没有 dsh-workspace？）' : '已注册但初始化未完成') +
          '）',
      )
    }
    registry = raced as WorkspaceRegistryLike | undefined
  }
  if (registry === undefined) return fallback('ctx.workspaceRegistry 不可用（inject 回调里读不到服务）')

  let listed: unknown
  try {
    listed = await registry.list()
  } catch (error) {
    return fallback('workspaceRegistry.list() 抛错：' + messageOf(error))
  }
  const candidates = (Array.isArray(listed) ? listed : []).filter(
    (item): item is { path: string; sessionIds?: readonly unknown[] } =>
      isObject(item) && typeof item.path === 'string' && item.path.trim() !== '',
  )
  if (candidates.length === 0) {
    return fallback('workspaceRegistry 里没有可用工作区（list() 返回 ' + (Array.isArray(listed) ? '空数组' : typeof listed) + '）')
  }
  const counts = candidates.map((item) => (Array.isArray(item.sessionIds) ? item.sessionIds.length : 0))
  const max = Math.max(...counts)
  if (max === 0) {
    return fallback('workspaceRegistry 里的工作区都没有会话记录（' + candidates.length + ' 个工作区，全是 0 会话）')
  }
  return { root: resolve(candidates[counts.indexOf(max)]!.path), source: 'registry', detail: '' }
}

/** 宿主服务的形状探测（缺失 / 形状不对就返回 `undefined`，调用方降级）。 */
function hostAgents(ctx: Context): EnsureAgentsLike | undefined {
  const service = peekService(ctx, 'agents')
  if (!isObject(service)) return undefined
  const candidate = service as Partial<EnsureAgentsLike>
  return typeof candidate.get === 'function' && typeof candidate.create === 'function' &&
    typeof candidate.resume === 'function'
    ? (candidate as EnsureAgentsLike)
    : undefined
}

function hostSessionPersistence(ctx: Context): EnsureSessionPersistenceLike | undefined {
  const service = peekService(ctx, 'sessionPersistence')
  if (!isObject(service)) return undefined
  const candidate = service as Partial<EnsureSessionPersistenceLike>
  return typeof candidate.stat === 'function' ? (candidate as EnsureSessionPersistenceLike) : undefined
}

function hostAgentPresets(ctx: Context): EnsureAgentPresetsLike | undefined {
  const service = peekService(ctx, 'agentPresets')
  if (!isObject(service)) return undefined
  const candidate = service as Partial<EnsureAgentPresetsLike>
  return typeof candidate.resolve === 'function' && typeof candidate.mount === 'function'
    ? (candidate as EnsureAgentPresetsLike)
    : undefined
}

function hostAgentDefaultModel(ctx: Context): EnsureAgentDefaultModelLike | undefined {
  const service = peekService(ctx, 'agentDefaultModel')
  if (!isObject(service)) return undefined
  const candidate = service as Partial<EnsureAgentDefaultModelLike>
  return typeof candidate.currentSelection === 'function'
    ? (candidate as EnsureAgentDefaultModelLike)
    : undefined
}

/** `ctx.tools` 的最小形状（`@deepseek-ai/dsh-tools` 的 `ToolsService` 在宿主里提供；这里只用到 register）。 */
interface HostToolsLike {
  register(definition: AgentToolDefinition): () => void
}

/** 取宿主的工具注册表（缺失 → 调用方 warn 并降级，不阻断接线）。 */
function hostTools(ctx: Context): HostToolsLike | undefined {
  const service = peekService(ctx, 'tools')
  if (!isObject(service)) return undefined
  const candidate = service as Partial<HostToolsLike>
  return typeof candidate.register === 'function' ? (candidate as HostToolsLike) : undefined
}

/** 把任意值读成工单行（只认顶层带 id / state / project_id 的形状；审核决定结果不是这种）。 */
function asWorkitemRecord(value: unknown): { id: string; state: string } | null {
  if (!isObject(value)) return null
  const { id, state, project_id: projectId } = value
  if (typeof id !== 'string' || typeof state !== 'string' || typeof projectId !== 'string') return null
  return { id, state }
}

/** 等一次异步动作，最多等 `ms` 毫秒；超时只返回（不抛），并把「还在跑」的尾巴接成 warn。 */
async function waitAtMost(
  pending: Promise<unknown>,
  ms: number,
  label: string,
  warn: (message: string) => void,
): Promise<void> {
  let settled = false
  const tail = pending.then(
    () => {
      settled = true
    },
    (error) => {
      settled = true
      warn(WIRING_TAG + ' ' + label + ' 失败：' + messageOf(error))
    },
  )
  let timer: NodeJS.Timeout | undefined
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(() => resolve(), ms)
    timer.unref?.()
  })
  await Promise.race([tail, timeout])
  if (timer !== undefined) clearTimeout(timer)
  if (!settled) {
    warn(WIRING_TAG + ' ' + label + ' 超过 ' + ms + 'ms 未结束：先返回调用方，这一轮仍在后台继续')
  }
}

/**
 * 建接线栈：读配置之外的一切都在这里装起来（一次一份实例）。
 *
 * @param options 见 {@link DevCompanyWiringOptions}。
 * @returns 接线栈；**已有接线在跑时返回 `undefined`**（一次性构造守卫只 warn 一次）。
 */
export function createDevCompanyWiring(options: DevCompanyWiringOptions): DevCompanyStack | undefined {
  const warn = options.warn ?? ((message: string): void => console.warn(message))
  const info = options.info ?? ((): void => {})
  const now = options.now ?? ((): Date => new Date())
  const { ctx, config } = options

  if (activeStack !== null) {
    warn(
      WIRING_TAG +
        ' 已经有一个 dev-company 接线实例在跑（整个 Host 只建一个 runtime / 调度器）：本次不再建，' +
        '要重建先 dispose 现存实例',
    )
    return undefined
  }

  // 1) store：自管连接 + 迁移（`store_path` 已按配置 resolve；库文件的父目录不存在就建）
  if (config.storePath !== ':memory:') mkdirSync(dirname(config.storePath), { recursive: true })
  const db = openStoreAndMigrate(config.storePath)

  // 已注册工具的 disposer 要提到 build 外层：`ctx.plugin` 与工具注册之后的步骤（`setInterval` 等）仍可能抛，
  // 那时 build 里那份局部数组已经随栈一起丢了——失败路径得把它们一并回滚（连同库连接）。
  const toolDisposers: Array<() => void> = []
  const rollbackTools = (): void => {
    for (let index = toolDisposers.length - 1; index >= 0; index -= 1) {
      try {
        toolDisposers[index]?.()
      } catch (error) {
        warn(WIRING_TAG + ' 回滚 agent 工具注册失败：' + messageOf(error))
      }
    }
    toolDisposers.length = 0
  }

  // 从第 2 步起整段包一层 try：中途抛错先把工具注册回滚、库关掉再抛（不留半开连接与孤儿注册）
  const build = (): DevCompanyStack => {
    // 2) 会话 live 探针：`agents.get(<project>--<preset>)` 命中即 live（与 ensureSession 同一出口）
    const agentsPort: EnsureAgentsLike = {
      get: (id) => hostAgents(ctx)?.get(id) ?? undefined,
      create: (createOptions) => {
        const service = hostAgents(ctx)
        if (service === undefined) {
          return Promise.reject(new Error('ctx.agents 不可用：无法新建会话'))
        }
        return service.create(createOptions)
      },
      resume: (resumeOptions) => {
        const service = hostAgents(ctx)
        if (service === undefined) {
          return Promise.reject(new Error('ctx.agents 不可用：无法恢复会话'))
        }
        return service.resume(resumeOptions)
      },
    }
    const isSessionLive = createSessionLiveProbe({ agents: agentsPort })

    // 3) 唯一一个 runtime：lease_ttl / max_attempts / isSessionLive 都从配置与宿主探针注入；
    //    from 按次解析——agent 经工具面建工单时是 agent:<会话 id>，其余（Web / 无身份）是 human:web
    const runtime = createWorkitemRuntime({
      db,
      from: (): string => currentToolActor() ?? WEB_ACTOR,
      now,
      leaseTtlMs: config.leaseTtlMs,
      maxAttempts: config.maxAttempts,
      isSessionLive,
    })

    // 4) 触发合并 + 五个钩子的统一入口（fire-and-forget；在飞的一轮之后最多再补一条）
    let running: Promise<void> | null = null
    let pending: PassRequest | null = null
    let dispatcher: SessionDispatcher | undefined

    const runPass = (request: PassRequest): Promise<DispatchPass> => {
      const current = dispatcher
      if (current === undefined) {
        return Promise.reject(new Error('调度器还没建好（接线顺序错）'))
      }
      switch (request.kind) {
        case 'created':
          return current.onWorkitemCreated(request.workitemId)
        case 'rejected':
          return current.onReviewRejected(request.workitemId)
        case 'startup':
          return current.onHostStartup()
        case 'tick':
          return current.onTick()
        case 'dependency':
          return request.workitemId === undefined
            ? current.onDependencyResolved()
            : current.onDependencyResolved(request.workitemId)
      }
    }

    let disposed = false
    const requestPass = (request: PassRequest): void => {
      // 拆卸之后（库已关）不再起新一轮：迟到的回调（唤醒钩子 / 定时器尾巴）只跳过，不制造噪音
      if (disposed) return
      if (running !== null) {
        // 在飞的一轮没结束：只留一条待跑（触发合并），不排长队
        pending = pending ?? request
        return
      }
      const started = runPass(request)
      const tracked: Promise<void> = started.then(
        (pass) => {
          if (pass.skipped.length > 0) {
            info(
              WIRING_TAG +
                ' 派发轮（' +
                pass.trigger +
                '）派发 ' +
                pass.dispatched.length +
                ' 条，跳过 ' +
                pass.skipped.length +
                ' 条',
            )
          }
        },
        (error) => {
          warn(WIRING_TAG + ' 派发轮（' + request.kind + '）失败：' + messageOf(error))
        },
      )
      tracked.finally(() => {
        if (running === tracked) running = null
        if (pending !== null) {
          const next = pending
          pending = null
          requestPass(next)
        }
      })
      running = tracked
    }

    const settle = async (): Promise<void> => {
      // 链上可能有「刚补的那一条」，所以循环等：`running` 换人了就继续等
      for (;;) {
        const current = running
        if (current === null) {
          if (pending === null) return
          const next = pending
          pending = null
          requestPass(next)
          continue
        }
        await current.catch(() => undefined)
        if (running === current && pending === null) return
      }
    }

    // 5) 写操作落库后的触发（Web 数据通道用自己的工具实例，所以拦在 runtime 的门面上）
    const afterWrite = (result: unknown): void => {
      const record = asWorkitemRecord(result)
      if (record === null) return
      if (record.state === 'queued') requestPass({ kind: 'created', workitemId: record.id })
      else if (record.state === 'done' || record.state === 'cancelled') {
        requestPass({ kind: 'dependency', workitemId: record.id })
      }
    }
    const triggeredRuntime: WorkitemRuntime = {
      workitem_create: async (input) => {
        const out = await runtime.workitem_create(input)
        afterWrite(out)
        return out
      },
      workitem_list: (input) => runtime.workitem_list(input),
      workitem_get: (input) => runtime.workitem_get(input),
      workitem_update: async (input) => {
        const out = await runtime.workitem_update(input)
        afterWrite(out)
        return out
      },
      workitem_submit: async (input) => {
        const out = await runtime.workitem_submit(input)
        afterWrite(out)
        return out
      },
      workitem_cancel: async (input) => {
        const out = await runtime.workitem_cancel(input)
        afterWrite(out)
        return out
      },
      claim: (id) => runtime.claim(id),
      renewLeases: () => runtime.renewLeases(),
      releaseLease: (id, leaseId) => runtime.releaseLease(id, leaseId),
      sweepExpiredLeases: () => runtime.sweepExpiredLeases(),
      recoverOnStartup: () => runtime.recoverOnStartup(),
      runWrite: async (operation) => {
        const out = await runtime.runWrite(operation)
        afterWrite(out)
        return out
      },
    }

    // 6) 唯一一个调度器：ensureSession 每次按当前 ctx 探服务（服务可能晚于本插件就绪）
    const ensure = (target: SessionTarget): Promise<EnsureSessionResult | undefined> => {
      const agents = hostAgents(ctx)
      if (agents === undefined) {
        warn(WIRING_TAG + ' ctx.agents 不可用：本次不能确保会话（project=' + target.project_id + '）')
        return Promise.resolve(undefined)
      }
      const sessionPersistence = hostSessionPersistence(ctx)
      const agentPresets = hostAgentPresets(ctx)
      const agentDefaultModel = hostAgentDefaultModel(ctx)
      return ensureSession(target, {
        agents,
        ...(sessionPersistence === undefined ? {} : { sessionPersistence }),
        ...(agentPresets === undefined ? {} : { agentPresets }),
        ...(agentDefaultModel === undefined ? {} : { agentDefaultModel }),
        cwd: config.workspaceRoot,
        info,
        warn,
      })
    }

    dispatcher = createSessionDispatcher({
      runtime: triggeredRuntime,
      ensureSession: ensure,
      info,
      warn,
    })

    // 7) 唯一一个审核决定器：唤醒钩子等派发轮次，最多等 WAKE_TIMEOUT_MS（决定已落库，失败只 warn）
    const wakeHook =
      (kind: 'rejected' | 'approved') =>
      (workitemId: string, options?: ReviewWakeOptions): Promise<void> =>
      waitAtMost(
        kind === 'rejected'
          ? dispatcher.onReviewRejected(workitemId)
          : dispatcher.onReviewApproved(workitemId, options?.notify ?? true),
        WAKE_TIMEOUT_MS,
        '审核' + (kind === 'rejected' ? '打回' : '通过') + '后的唤醒（workitem=' + workitemId + '）',
        warn,
      )

    const reviewDecider = createReviewDecider({
      runtime: triggeredRuntime,
      db,
      now,
      wake: {
        onReviewRejected: wakeHook('rejected'),
        onReviewApproved: wakeHook('approved'),
      },
      warn,
    })

    // 8) 文件服务（`filesDir` 已按配置 / 工作区根 resolve）
    const files = createLocalFileService({ filesDir: config.filesDir })

    // 9) Typert Remote 服务：数据通道与任务 / 调度共用同一份 db / runtime / 审核决定器
    const remoteDeps: DevCompanyDataServiceDeps = {
      db,
      runtime: triggeredRuntime,
      reviewDecider,
      files,
      maxAttempts: config.maxAttempts,
      now,
    }
    ctx.plugin(DevCompanyRemoteService, remoteDeps)

    // 9.5) 六个工单工具 + 五个产品/项目工具挂到 agent 工具面：工单走同一个 runtime，产品/项目走同步写入入口
    const tools = hostTools(ctx)
    if (tools === undefined) {
      warn(
        WIRING_TAG +
          ' ctx.tools 不可用：11 个工具没注册，agent 拿不到工具（工单会被派发但无法提交，' +
          '会一直续租留在 working）——检查 profile 里有没有 dsh-tools',
      )
    } else {
      for (const definition of createWorkitemToolDefinitions({ runtime: triggeredRuntime })) {
        toolDisposers.push(tools.register(definition))
      }
      const productProjectTools = createProductProjectTools({ db, now })
      for (const definition of createProductProjectToolDefinitions({ tools: productProjectTools })) {
        toolDisposers.push(tools.register(definition))
      }
    }

    // 10) 飞书卡片：只在 im.enabled 时建（客户端带超时、poller 单飞、回调共用 decide、回调入站走长连接）
    let imPoller: ReviewCardPoller | undefined
    let cardActionHandler: CardActionHandler | undefined
    let imConnection: CardActionConnection | undefined
    let imDocLinks: DocLinkResolver | undefined
    if (config.im.enabled) {
      try {
        const messenger =
          options.createMessenger?.(config.im, warn) ??
          createFeishuMessenger({
            appId: config.im.appId,
            appSecret: config.im.appSecret,
            timeoutMs: DEFAULT_FEISHU_TIMEOUT_MS,
            ...(options.larkSdk === undefined ? {} : { sdk: options.larkSdk }),
            warn,
          })
        // 文档导入：配了 doc_folder_token 才建（缺了只 warn，卡片产物链接回退文件名，发卡照常）
        let resolveLinks: ReviewLinksResolver | undefined
        if (config.im.docFolderToken === '') {
          warn(
            WIRING_TAG +
              ' 缺少 im.doc_folder_token：文档导入未启用，卡片产物链接回退文件名（要链接请配云文档目录 token）',
          )
        } else {
          try {
            const importer = createDocImporter({
              appId: config.im.appId,
              appSecret: config.im.appSecret,
              folderToken: config.im.docFolderToken,
              timeoutMs: DEFAULT_FEISHU_TIMEOUT_MS,
              ...(options.larkSdk === undefined ? {} : { sdk: options.larkSdk }),
              warn,
            })
            imDocLinks = createDocLinkResolver({ importer, files, info, warn })
            resolveLinks = imDocLinks
          } catch (error) {
            warn(WIRING_TAG + ' 文档导入装配失败（卡片产物链接回退文件名）：' + messageOf(error))
          }
        }
        imPoller = createReviewCardPoller({
          runtime: triggeredRuntime,
          db,
          messenger,
          config: { allowedChatIds: config.im.allowedChatIds, maxCards: config.im.maxCards },
          now,
          resolveProjectName: (projectId) => readProject(db, projectId)?.name,
          ...(resolveLinks === undefined ? {} : { resolveLinks }),
          info,
          warn,
        })
        cardActionHandler = createCardActionHandler({
          db,
          decide: reviewDecider.decide,
          allowedChatIds: config.im.allowedChatIds,
          info,
          warn,
        })
        // 回调入站：长连接（WSClient + EventDispatcher）；整 Host 只建一条（守卫在上面），启动失败只 warn
        try {
          imConnection = createCardActionConnection({
            appId: config.im.appId,
            appSecret: config.im.appSecret,
            handler: cardActionHandler,
            ...(options.larkSdk === undefined ? {} : { sdk: options.larkSdk }),
            info,
            warn,
          })
        } catch (error) {
          warn(
            WIRING_TAG +
              ' 飞书长连接装配失败（卡片回调暂时不可用；轮询发卡 / Web 收件箱照常）：' +
              messageOf(error),
          )
        }
      } catch (error) {
        warn(WIRING_TAG + ' 飞书卡片装配失败（im 已配置但客户端建不起来）：' + messageOf(error))
      }
    } else {
      info(WIRING_TAG + ' im.enabled=false：不建卡片轮询器、回调与长连接')
    }

    const pollCards = async (): Promise<unknown> => {
      if (imPoller === undefined) return undefined
      try {
        const result = await imPoller.tick()
        if (result.skipped.length > 0) {
          warn(
            WIRING_TAG +
              ' 卡片轮询有 ' +
              result.skipped.length +
              ' 张单张失败（下一轮重试）：' +
              result.skipped.map((item) => item.workitem_id + ':' + item.reason).join('、'),
          )
        }
        return result
      } catch (error) {
        // 读层失败整轮放弃（方案 §5.1）：由接线层告警，下一轮再试
        warn(WIRING_TAG + ' 卡片轮询读层失败，整轮放弃（下一轮重试）：' + messageOf(error))
        return undefined
      }
    }

    // 11) 定时器：调度 tick 只挂一个，卡片轮询只挂一个（`timers=false` 时一个都不挂）
    const timers: NodeJS.Timeout[] = []
    if (options.timers !== false) {
      const tickTimer = setInterval(() => requestPass({ kind: 'tick' }), config.tickIntervalMs)
      tickTimer.unref?.()
      timers.push(tickTimer)
      if (imPoller !== undefined) {
        const imTimer = setInterval(() => {
          void pollCards()
        }, config.im.pollIntervalMs)
        imTimer.unref?.()
        timers.push(imTimer)
      }
    }

    const dispose = async (): Promise<void> => {
      if (disposed) return
      disposed = true
      for (const timer of timers) clearInterval(timer)
      timers.length = 0
      // 长连接先停：停完不会再有卡片回调落进来（库马上要关）
      imConnection?.stop()
      // 工具反注册（逆序；停掉之后 agent 再调就是 UNKNOWN_TOOL，不会打到已关的库上）
      rollbackTools()
      // 等在飞的轮次收尾，但**有上界**：一轮挂住时不能让拆卸跟着挂住（关库后剩下的轮次会自己失败并 warn）
      await Promise.race([settle().catch(() => undefined), delay(DISPOSE_SETTLE_TIMEOUT_MS)])
      if (activeStack === stack) activeStack = null
      try {
        db.close()
      } catch (error) {
        warn(WIRING_TAG + ' 关闭 store 连接失败：' + messageOf(error))
      }
    }

    const stack: DevCompanyStack = {
      config,
      db,
      runtime: triggeredRuntime,
      dispatcher,
      reviewDecider,
      files,
      imPoller,
      cardActionHandler,
      imConnection,
      imDocLinks,
      registeredTools: toolDisposers.length === 0 ? [] : [...WORKITEM_TOOL_NAMES, ...PRODUCT_PROJECT_TOOL_NAMES],
      tick: async (): Promise<void> => {
        requestPass({ kind: 'tick' })
        await settle()
      },
      pollCards,
      settle,
      dispose,
    }
    // 12) 长连接启动（fire-and-forget；`start()` 永不 reject，失败只 warn，不阻断宿主）
    if (imConnection !== undefined) void imConnection.start()
    // 13) Host 启动：回收上一进程遗留的 working，再扫全部 queued（fire-and-forget，失败只 warn）
    requestPass({ kind: 'startup' })

    return stack
  }
  try {
    // 守卫在整段建完之后才置位：建栈中途抛错时不留「已经有一个实例」的假状态
    const stack = build()
    activeStack = stack
    return stack
  } catch (error) {
    // 失败路径：已注册的工具先回滚，再关库（两件都不能把原始错误盖掉）
    rollbackTools()
    try {
      db.close()
    } catch {
      // 关不掉也要把原始错误带出去
    }
    throw error
  }
}

/** `wireDevCompany` 的可注入选项（单测调小等 workspaceRegistry 的预算）。 */
export interface WireDevCompanyOptions {
  /** 等 `workspaceRegistry` 就绪的预算（毫秒）；缺省 {@link WORKSPACE_WAIT_MS}。 */
  workspaceWaitMs?: number
}

/**
 * 读宿主配置 → 等工作区根 → 解析 → 建栈：`host.ts` 的 `apply` 走这条。
 *
 * **顺序有意**：先按 `workspace_root`（或进程目录）**验一遍配置**——配置错要立刻报出来，不该先去等
 * `workspaceRegistry`（那会把「配置写错」推迟两秒还变成另一条 warn）；验过之后才去等工作区根，
 * 再按真实的根解析相对路径。
 *
 * **绝不 reject**：配置错 / 等不到工作区 / 建栈抛错都只 warn 并返回 `undefined`（宿主照常启动）。
 *
 * @param ctx 宿主 Context。
 * @param rawConfig `dev-domain` 的 config。
 * @param logger 宿主日志（warn）。
 * @param options 见 {@link WireDevCompanyOptions}。
 * @returns 接线栈；没启用时 `undefined`。
 */
export async function wireDevCompany(
  ctx: Context,
  rawConfig: unknown,
  logger: DomainLogger,
  options: WireDevCompanyOptions = {},
): Promise<DevCompanyStack | undefined> {
  const warn = (message: string): void => logger.warn(message)
  try {
    // 1) 先验配置（不依赖工作区根：相对路径先按进程目录解析，只为把配置错当场报出来）
    try {
      parseDevCompanyConfig(rawConfig, process.cwd())
    } catch (error) {
      logger.warn(
        'dev-domain 配置无效，WorkItem 接线未启用（宿主照常启动，权限切换不受影响）：' +
          messageOf(error),
      )
      return undefined
    }
    // 2) 再等工作区根（workspaceRegistry 可能还没初始化完；等不到会 warn 一句并回落进程目录）
    const probe = await resolveWorkspaceRoot(ctx, rawConfig, {
      ...(options.workspaceWaitMs === undefined ? {} : { waitMs: options.workspaceWaitMs }),
      warn,
    })
    const config = parseDevCompanyConfig(rawConfig, probe.root)
    const info = hostInfoLogger(ctx)
    return createDevCompanyWiring({
      ctx,
      config,
      warn,
      ...(info === undefined ? {} : { info }),
    })
  } catch (error) {
    logger.warn('WorkItem 接线失败，本次未启用：' + messageOf(error))
    return undefined
  }
}

/**
 * 宿主 logger 的 info 出口（成功路径日志：派发了几条、跳过几条、im 关着）。
 *
 * `createDomainLogger` 只给 warn；这里探 `ctx.logger` / `ctx.log` 的 `info`，没有就**不打印**
 * （不往 stdout 乱写，也绝不因为缺 logger 阻断接线）。
 */
function hostInfoLogger(ctx: Context): ((message: string) => void) | undefined {
  const raw = readService(ctx, 'logger')
  if (raw === null || typeof raw !== 'object') return undefined
  const candidate = raw as { info?: unknown }
  if (typeof candidate.info !== 'function') return undefined
  const info = candidate.info as (...args: unknown[]) => void
  return (message: string) => {
    try {
      info.call(raw, message)
    } catch {
      // 日志失败不影响接线
    }
  }
}
