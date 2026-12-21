/**
 * 宿主侧接线（方案 §5.2 / §7 M3）：在 `dev-domain` 插件激活处把整条链路装起来，**整个 Host 只有
 * 一个 runtime、一个调度器、一个审核决定器、一个卡片轮询器**。
 *
 * 装配清单（一个实例一件，全部由本文件建并互相串联）：
 *
 * | 组件 | 怎么建 | 谁用 |
 * |------|--------|------|
 * | runtime | `createWorkitemRuntime({ db, from, leaseTtlMs, maxAttempts, isSessionLive })` | 调度器、审核决定器、Web 数据通道、工具层 |
 * | 调度器 | `createSessionDispatcher({ runtime, ensureSession, rolePreset })` | 五个钩子（见下） |
 * | 审核决定器 | `createReviewDecider({ runtime, db, wake })` | Web 收件箱与飞书卡片共用一份 `decide` |
 * | 卡片轮询器 | `createReviewCardPoller({ runtime, db, messenger, config, resolveProjectName })` | 只在 `im.enabled` 时建 |
 * | 审核回调 | `createCardActionHandler({ db, decide, allowedChatIds })` | 只在 `im.enabled` 时建 |
 * | Typert 服务 | `ctx.plugin(DevCompanyRemoteService, deps)` | 浏览器数据通道（十六个 `@Remote` 方法） |
 * | 文件服务 | `createLocalFileService({ filesDir })` | `files.*` 处理器与数据服务 |
 *
 * **五个触发钩子接到哪里**（方案 §2.3）：
 * - `onWorkitemCreated`：工单写操作落库后（`workitem_create` / `runWrite` 返回一条 `queued` 工单）——
 *   按该工单所属项目扫候选；
 * - `onDependencyResolved`：工单落 `done` / `cancelled` 之后，以及审核通过（`review.ts` 的
 *   `wake.onDependencyResolved`）；按项目扫；
 * - `onReviewRejected`：审核打回（`wake.onReviewRejected`）；
 * - `onHostStartup`：接线末尾打一次（回收上一进程遗留的 `working`，再扫全部 `queued`）；
 * - `onTick`：**一个** `setInterval`（`config.tick_interval`，缺省 30s），**不叠加**。
 * 卡片轮询同样**一个** `setInterval`（`config.im.poll_interval`），且 `im.enabled=false` 时不建定时器。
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
import { createFeishuMessenger, DEFAULT_FEISHU_TIMEOUT_MS, type FeishuFetchLike } from './im/feishu.js'
import { createReviewCardPoller, type ReviewCardPoller } from './im/poller.js'
import type { ImCardMessenger } from './im/types.js'
import { peekService, readService, type DomainLogger } from './plugin.js'
import {
  createSessionDispatcher,
  createSessionLiveProbe,
  type DispatchPass,
  type SessionDispatcher,
} from './runtime/dispatch.js'
import { createReviewDecider, type ReviewDecider } from './runtime/review.js'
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
import { readProject } from './tools/product-project-rows.js'
import { WEB_ACTOR } from './web/data-service.js'
import { DevCompanyRemoteService } from './web/typert-service.js'

/** 日志前缀。 */
export const WIRING_TAG = '[dsh-dev-company/wiring]'

/** 审核决定等唤醒钩子的预算（方案：回调要 3 秒内返回），超时只 warn 不报错。 */
export const WAKE_TIMEOUT_MS = 3000

/** 拆卸时等在飞轮次的上界（毫秒）：一轮挂住也不能让拆卸跟着挂住。 */
export const DISPOSE_SETTLE_TIMEOUT_MS = 1000


/** 接线层提供的 Cordis 服务名（`ctx.get('devCompany')` 拿到的就是这份栈）。 */
export const DEV_COMPANY_SERVICE_KEY = 'devCompany'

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
  /** 手动打一轮调度 tick（定时器之外的自测 / 验收入口），跑完等触发轮次结束。 */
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
  /** 飞书客户端的传输实现（单测注入假 `fetch`，不连真网络）。 */
  fetchImpl?: FeishuFetchLike
  /** 是否挂定时器（默认挂；自测传 `false` 走 `tick()` 手动打）。 */
  timers?: boolean
  /** 飞书 messenger 注入（自测用 fake；缺省在 `im.enabled` 时建真实客户端）。 */
  createMessenger?: (im: ResolvedImConfig, warn: (message: string) => void) => ImCardMessenger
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

/** 工作区根：显式配置 → 宿主 `workspaceRegistry`（同步可读时取会话数最多的那个）→ 进程目录。 */
export function resolveWorkspaceRoot(ctx: unknown, rawConfig: unknown): string {
  const raw = isObject(rawConfig) ? rawConfig : {}
  const declared = typeof raw.workspace_root === 'string' ? raw.workspace_root.trim() : ''
  if (declared !== '') return resolve(declared)
  if (ctx !== null && ctx !== undefined) {
    const registry = peekService(ctx as Context, 'workspaceRegistry') as
      | { list?: () => unknown }
      | undefined
    if (registry !== undefined && registry !== null && typeof registry.list === 'function') {
      try {
        const listed = registry.list()
        // 只有同步给出数组时才用（异步列表不在启动路径上 await）；否则回落进程目录
        if (Array.isArray(listed)) {
          const candidates = listed.filter(
            (item): item is { path: string; sessionIds?: readonly unknown[] } =>
              isObject(item) && typeof item.path === 'string' && item.path.trim() !== '',
          )
          if (candidates.length > 0) {
            const counts = candidates.map((item) =>
              Array.isArray(item.sessionIds) ? item.sessionIds.length : 0,
            )
            const max = Math.max(...counts)
            if (max > 0) return resolve(candidates[counts.indexOf(max)]!.path)
          }
        }
      } catch {
        // 探测失败按没配处理，回落进程目录
      }
    }
  }
  return process.cwd()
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
  const isSessionLive = createSessionLiveProbe({ agents: agentsPort, rolePreset: config.rolePreset })

  // 3) 唯一一个 runtime：lease_ttl / max_attempts / isSessionLive 都从配置与宿主探针注入
  const runtime = createWorkitemRuntime({
    db,
    from: WEB_ACTOR,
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
    rolePreset: config.rolePreset,
    info,
    warn,
  })

  // 7) 唯一一个审核决定器：唤醒钩子等派发轮次，最多等 WAKE_TIMEOUT_MS（决定已落库，失败只 warn）
  const wakeHook = (kind: 'rejected' | 'dependency') => (workitemId: string): Promise<void> =>
    waitAtMost(
      kind === 'rejected'
        ? dispatcher.onReviewRejected(workitemId)
        : dispatcher.onDependencyResolved(workitemId),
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
      onDependencyResolved: wakeHook('dependency'),
    },
    warn,
  })

  // 8) 文件服务（`filesDir` 已按配置 / 工作区根 resolve）
  const files = createLocalFileService({ filesDir: config.filesDir })

  // 9) Typert Remote 服务：数据通道与任务 / 调度共用同一份 db / runtime / 审核决定器
  if (typeof (ctx as unknown as { plugin?: unknown }).plugin === 'function') {
    ctx.plugin(DevCompanyRemoteService, {
      db,
      runtime: triggeredRuntime,
      reviewDecider,
      files,
      maxAttempts: config.maxAttempts,
      now,
    } as never)
  } else {
    warn(WIRING_TAG + ' ctx.plugin 不可用：跳过 Typert Remote 服务注册（Web 数据通道不可达）')
  }

  // 10) 飞书卡片：只在 im.enabled 时建（客户端带超时、poller 单飞、回调共用 decide）
  let imPoller: ReviewCardPoller | undefined
  let cardActionHandler: CardActionHandler | undefined
  if (config.im.enabled) {
    try {
      const messenger =
        options.createMessenger?.(config.im, warn) ??
        createFeishuMessenger({
          appId: config.im.appId,
          appSecret: config.im.appSecret,
          timeoutMs: DEFAULT_FEISHU_TIMEOUT_MS,
          ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
          warn,
        })
      imPoller = createReviewCardPoller({
        runtime: triggeredRuntime,
        db,
        messenger,
        config: { allowedChatIds: config.im.allowedChatIds, maxCards: config.im.maxCards },
        now,
        resolveProjectName: (projectId) => readProject(db, projectId)?.name,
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
    } catch (error) {
      warn(WIRING_TAG + ' 飞书卡片装配失败（im 已配置但客户端建不起来）：' + messageOf(error))
    }
  } else {
    info(WIRING_TAG + ' im.enabled=false：不建卡片轮询器与回调')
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
    tick: async (): Promise<void> => {
      requestPass({ kind: 'tick' })
      await settle()
    },
    pollCards,
    settle,
    dispose,
  }
  activeStack = stack

  // 12) Host 启动：回收上一进程遗留的 working，再扫全部 queued（fire-and-forget，失败只 warn）
  requestPass({ kind: 'startup' })

  return stack
}

/** 读宿主配置 → 解析 → 建栈：`host.ts` 的 `apply` 走这条（配置错误只 warn，不抛给宿主）。 */
export function wireDevCompany(
  ctx: Context,
  rawConfig: unknown,
  logger: DomainLogger,
): DevCompanyStack | undefined {
  const root = resolveWorkspaceRoot(ctx, rawConfig)
  let config: ResolvedDevCompanyConfig
  try {
    config = parseDevCompanyConfig(rawConfig, root)
  } catch (error) {
    logger.warn(
      'dev-domain 配置无效，WorkItem 接线未启用（宿主照常启动，权限切换不受影响）：' +
        messageOf(error),
    )
    return undefined
  }
  const info = hostInfoLogger(ctx)
  try {
    return createDevCompanyWiring({
      ctx,
      config,
      warn: (message) => logger.warn(message),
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
