/**
 * 工作区根解析（`src/wiring.ts#resolveWorkspaceRoot`）：**等 `workspaceRegistry` 就绪再建栈**。
 *
 * 为什么单列一页用例：`dsh-workspace` 的初始化是异步的，而 `dev-domain` 只 inject `agents`。
 * 激活时直接 `peekService` 会拿到未初始化实例，`list()` 抛错被吞掉就静默回落 `process.cwd()`——
 * `store_path` / `files_dir` / 新会话 cwd 三处落点就随激活顺序漂移。所以：
 * - 服务**晚到**（先激活、后可用）也要拿到正确的工作区根；
 * - 服务**缺失** / `list()` 抛错 / 列表为空 / 全是 0 会话 → 回落 `process.cwd()` 并 **warn 一行带探测结果**；
 * - `workspaceRegistry` **不写进** `dev-domain` 的 `inject`（缺它的 profile 也要能接线、权限切换照常）。
 *
 * 用真的 Cordis `Context`（`provide` / `inject` 都是真 API），不连网络。
 */
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { apply as applyHost } from '../../src/host.js'
import {
  DEV_COMPANY_STACK_KEY,
  resolveWorkspaceRoot,
  wireDevCompany,
  type DevCompanyStack,
} from '../../src/wiring.js'
import { bootHost, createFakeHost, makeWorkspace } from './harness.js'

const workspaces: Array<{ cleanup(): void }> = []
const contexts: Context[] = []
const stacks: DevCompanyStack[] = []

afterEach(async () => {
  // 先拆接线栈（清一次性构造守卫 + 关库），再拆 Context
  for (const stack of stacks.splice(0).reverse()) await stack.dispose().catch(() => {})
  for (const ctx of contexts.splice(0)) await ctx.dispose?.()
  for (const workspace of workspaces.splice(0)) workspace.cleanup()
})

/** 等一个宏任务（`ctx.plugin` 挂的 Remote 服务在下一次调度里才可用）。 */
function nextTick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

/** 建一个真 Context（登记进 afterEach 的清理表），按需 provide 假宿主服务。 */
function makeContext(services: Record<string, unknown> = {}): Context {
  const ctx = new Context()
  contexts.push(ctx)
  for (const [name, value] of Object.entries(services)) ctx.provide(name as never, value as never)
  return ctx
}

/** 假 workspaceRegistry：`list()` 可同步可异步，内容由调用方给。 */
function fakeRegistry(list: () => unknown): { list(): unknown } {
  return { list }
}

describe('工作区根：等 workspaceRegistry 就绪再解析', () => {
  it('显式 workspace_root 优先：不去探 workspaceRegistry（没有该服务也照用）', async () => {
    const ws = makeWorkspace()
    workspaces.push(ws)
    const ctx = makeContext()
    const probe = await resolveWorkspaceRoot(ctx, { workspace_root: ws.root }, { waitMs: 30 })
    expect(probe.source).toBe('config')
    expect(probe.root).toBe(ws.root)
    expect(probe.detail).toBe('')
  })

  it('workspaceRegistry 晚到：等服务可用后再解析出正确的工作区根（取会话数最多的那个）', async () => {
    const ws = makeWorkspace()
    workspaces.push(ws)
    const quietRoot = ws.root + '/quiet'
    const busyRoot = ws.root + '/busy'
    const ctx = makeContext()
    const warnings: string[] = []
    const pending = resolveWorkspaceRoot(
      ctx,
      {},
      { waitMs: 1000, warn: (message) => warnings.push(message) },
    )
    // 晚到：先激活解析，20ms 后才提供（模拟 dsh-workspace 的异步 init）
    setTimeout(() => {
      ctx.provide(
        'workspaceRegistry' as never,
        fakeRegistry(() => [
          { path: quietRoot, sessionIds: [] },
          { path: busyRoot, sessionIds: ['s1', 's2'] },
        ]) as never,
      )
    }, 20)
    const probe = await pending
    expect(probe.source).toBe('registry')
    expect(probe.root).toBe(busyRoot)
    expect(warnings).toEqual([])
  })

  it('workspaceRegistry 已就绪：直接用（list 异步也给结果）', async () => {
    const ws = makeWorkspace()
    workspaces.push(ws)
    const ctx = makeContext()
    ctx.provide(
      'workspaceRegistry' as never,
      fakeRegistry(async () => [{ path: ws.root, sessionIds: ['s1'] }]) as never,
    )
    const probe = await resolveWorkspaceRoot(ctx, {}, { waitMs: 30 })
    expect(probe.source).toBe('registry')
    expect(probe.root).toBe(ws.root)
  })

  it('服务一直不到：等满预算后回落 process.cwd()，warn 一行带探测结果', async () => {
    const ws = makeWorkspace()
    workspaces.push(ws)
    const ctx = makeContext()
    const warnings: string[] = []
    const probe = await resolveWorkspaceRoot(ctx, {}, { waitMs: 30, warn: (m) => warnings.push(m) })
    expect(probe.source).toBe('fallback')
    expect(probe.root).toBe(process.cwd())
    const text = warnings.join('\n')
    expect(text).toContain('工作区根回落到进程目录')
    expect(text).toContain('ctx.workspaceRegistry 在 30ms 内没有就绪')
    expect(text).toContain('服务始终不存在')
    expect(probe.detail).toContain('始终不存在')
  })

  it('等满预算后撤销注入 fiber：不留常驻监听（ctx.registry 上不多出插件）', async () => {
    const ctx = makeContext()
    const before = ctx.registry.size
    const probe = await resolveWorkspaceRoot(ctx, {}, { waitMs: 20, warn: () => {} })
    expect(probe.source).toBe('fallback')
    // 注入 fiber 用完就撤（超时分支尤其要撤）：registry 回到调用前的样子
    expect(ctx.registry.size, '注入 fiber 没被撤销，留了个永远等不到的监听').toBe(before)
    // 撤销之后补 provide 也不会再触发任何注入回调
    ctx.provide(
      'workspaceRegistry' as never,
      fakeRegistry(() => [{ path: '/tmp/late-workspace', sessionIds: ['s1'] }]) as never,
    )
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(ctx.registry.size).toBe(before)
  })

  it('注册表晚到并解析成功：注入 fiber 同样用完即撤', async () => {
    const ws = makeWorkspace()
    workspaces.push(ws)
    const ctx = makeContext()
    const before = ctx.registry.size
    const pending = resolveWorkspaceRoot(ctx, {}, { waitMs: 500, warn: () => {} })
    setTimeout(() => {
      ctx.provide(
        'workspaceRegistry' as never,
        fakeRegistry(() => [{ path: ws.root, sessionIds: ['s1'] }]) as never,
      )
    }, 20)
    const probe = await pending
    expect(probe.source).toBe('registry')
    expect(probe.root).toBe(ws.root)
    expect(ctx.registry.size, '解析完了注入 fiber 还挂着').toBe(before)
  })

  it('list() 抛错：回落 + warn 带异常原文（不再静默吞掉）', async () => {
    const ws = makeWorkspace()
    workspaces.push(ws)
    const ctx = makeContext()
    ctx.provide(
      'workspaceRegistry' as never,
      fakeRegistry(() => {
        throw new Error('workspace state not ready')
      }) as never,
    )
    const warnings: string[] = []
    const probe = await resolveWorkspaceRoot(ctx, {}, { waitMs: 30, warn: (m) => warnings.push(m) })
    expect(probe.source).toBe('fallback')
    expect(probe.root).toBe(process.cwd())
    expect(warnings.join('\n')).toContain('workspaceRegistry.list() 抛错：workspace state not ready')
  })

  it('list() 空数组 / 全 0 会话：回落 + warn 说明是哪一种', async () => {
    const ws = makeWorkspace()
    workspaces.push(ws)

    const emptyCtx = makeContext()
    emptyCtx.provide('workspaceRegistry' as never, fakeRegistry(() => []) as never)
    const emptyWarnings: string[] = []
    const empty = await resolveWorkspaceRoot(emptyCtx, {}, {
      waitMs: 30,
      warn: (m) => emptyWarnings.push(m),
    })
    expect(empty.source).toBe('fallback')
    expect(emptyWarnings.join('\n')).toContain('没有可用工作区')

    const idleCtx = makeContext()
    idleCtx.provide(
      'workspaceRegistry' as never,
      fakeRegistry(() => [{ path: ws.root, sessionIds: [] }]) as never,
    )
    const idleWarnings: string[] = []
    const idle = await resolveWorkspaceRoot(idleCtx, {}, {
      waitMs: 30,
      warn: (m) => idleWarnings.push(m),
    })
    expect(idle.source).toBe('fallback')
    expect(idleWarnings.join('\n')).toContain('都没有会话记录')
  })
})

describe('晚到的工作区根会决定整条接线的落点', () => {
  it('wireDevCompany 拿到晚到的根：store_path / files_dir / 新会话 cwd 全落在它下面', async () => {
    const ws = makeWorkspace()
    workspaces.push(ws)
    const host = createFakeHost()
    const ctx = makeContext({
      agents: host.agents,
      sessionPersistence: host.sessionPersistence,
      agentPresets: host.agentPresets,
      agentDefaultModel: host.agentDefaultModel,
      tools: host.tools,
    })
    const warnings: string[] = []
    const logger = { warn: (message: string) => warnings.push(message) }

    // 起接线时 workspaceRegistry 还没就绪（与宿主真实激活顺序一致）
    const pending = wireDevCompany(
      ctx,
      { store_path: '.dev-company/dev-company.sqlite', im: { enabled: false } },
      logger,
      { workspaceWaitMs: 1000 },
    )
    setTimeout(() => {
      ctx.provide(
        'workspaceRegistry' as never,
        fakeRegistry(() => [{ path: ws.root, sessionIds: ['s1'] }]) as never,
      )
    }, 20)
    const stack = (await pending) as DevCompanyStack | undefined
    expect(stack, '接线没建起来').toBeDefined()
    stacks.push(stack as DevCompanyStack)
    // 三处落点都跟着晚到的工作区根
    expect(stack!.config.workspaceRoot).toBe(ws.root)
    expect(stack!.config.storePath).toBe(ws.root + '/.dev-company/dev-company.sqlite')
    expect(stack!.config.filesDir).toBe(ws.root + '/.dev-company/files')
    expect(warnings).toEqual([])
    // 库真的落在了那里（连接打开成功）
    expect(stack!.db).toBeDefined()
    // 新会话的 cwd 也是它：建产品 / 项目 / 工单一气跑通（Remote 服务由 ctx.plugin 挂，等一次调度）
    await nextTick()
    const remote = ctx.get('devCompanyRemote') as any
    await remote.createProduct({ product_id: 'prod-w', name: '工作区产品', git_url: 'https://example.com/w.git' })
    const project = await remote.createProject({ product_id: 'prod-w', name: '工作区项目' })
    await remote.createWorkitem({
      project_id: project.project_id,
      title: '看 cwd',
      input_content: '做',
      to: 'dev',
      requires_review: false,
    })
    await stack!.settle()
    expect(host.records[0]).toMatchObject({ kind: 'create', cwd: ws.root })
  })

  it('apply(ctx, config) 全链路：workspaceRegistry 晚到也能起栈，服务缺失才回落并 warn', async () => {
    const ws = makeWorkspace()
    workspaces.push(ws)
    const host = createFakeHost()
    const ctx = makeContext({
      agents: host.agents,
      sessionPersistence: host.sessionPersistence,
      agentPresets: host.agentPresets,
      agentDefaultModel: host.agentDefaultModel,
      tools: host.tools,
    })
    const pending = applyHost(ctx as never, { store_path: ':memory:', im: { enabled: false } })
    setTimeout(() => {
      ctx.provide(
        'workspaceRegistry' as never,
        fakeRegistry(() => [{ path: ws.root, sessionIds: ['s1'] }]) as never,
      )
    }, 20)
    await pending
    const stack = ctx.get(DEV_COMPANY_STACK_KEY) as DevCompanyStack | undefined
    expect(stack).toBeDefined()
    stacks.push(stack as DevCompanyStack)
    expect(stack!.config.workspaceRoot).toBe(ws.root)
  })

  it('缺 workspaceRegistry 的 profile：仍能接线（权限切换也不受影响），回落进程目录 + warn', async () => {
    const ws = makeWorkspace()
    workspaces.push(ws)
    const host = createFakeHost()
    const ctx = makeContext({
      agents: host.agents,
      sessionPersistence: host.sessionPersistence,
      agentPresets: host.agentPresets,
      agentDefaultModel: host.agentDefaultModel,
      tools: host.tools,
    })
    const warnings: string[] = []
    const stack = (await wireDevCompany(ctx, { store_path: ':memory:', im: { enabled: false } }, {
      warn: (message: string) => warnings.push(message),
    }, { workspaceWaitMs: 30 })) as DevCompanyStack | undefined
    expect(stack).toBeDefined()
    stacks.push(stack as DevCompanyStack)
    expect(stack!.config.workspaceRoot).toBe(process.cwd())
    expect(warnings.join('\n')).toContain('工作区根回落到进程目录')
  })
})
