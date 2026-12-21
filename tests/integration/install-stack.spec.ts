/**
 * 「插件 fiber 在等 workspaceRegistry 的那 ≤2s 窗口里被卸载」这条路径：
 * `installStack` 在 `await` 之后才跑，此时 `ctx.provide` / `ctx.effect` 会抛 `INACTIVE_EFFECT`——
 * 栈还没挂上 ctx，**没有人**会来 dispose 它（库连接、11 个工具注册、定时器、一次性构造守卫都会留着）。
 * 修法：`installStack` 失败时自己 `dispose` 干净（`dispose` 幂等），再 warn 一行。
 *
 * 用**手写的 ctx 替身**（只在测试里）：`provide` 记下栈再抛（正好读出被丢下的那份栈去断言），
 * 其余成员照真 `Context` 的用法给最小实现（`get` / `reflect.get` / `effect` / `on` / `plugin` / `inject`）。
 */
import { afterEach, describe, expect, it } from 'vitest'
import { apply as applyHost } from '../../src/host.js'
import { parseDevCompanyConfig } from '../../src/config.js'
import {
  activeWiring,
  createDevCompanyWiring,
  type DevCompanyStack,
} from '../../src/wiring.js'
import { createFakeHost, makeWorkspace } from './harness.js'

const workspaces: Array<{ cleanup(): void }> = []
const stacks: DevCompanyStack[] = []

afterEach(async () => {
  for (const stack of stacks.splice(0).reverse()) await stack.dispose().catch(() => {})
  for (const workspace of workspaces.splice(0)) workspace.cleanup()
})

/**
 * 手写 ctx 替身：`provide` 记下值再抛（模拟 fiber 已卸载 → `INACTIVE_EFFECT`）。
 * 其余成员按真 `Context` 的用法实现，够 `apply` 走完。
 */
function createUnloadingCtx(services: Record<string, unknown>): {
  ctx: Record<string, unknown>
  provided: Array<{ name: string; value: unknown }>
} {
  const map = new Map<string, unknown>(Object.entries(services))
  const provided: Array<{ name: string; value: unknown }> = []
  const ctx: Record<string, unknown> = {
    get: (name: string) => map.get(name),
    reflect: { get: (name: string) => map.get(name) },
    on: () => () => {},
    effect: (execute: () => unknown) => {
      const disposer = execute()
      return typeof disposer === 'function' ? disposer : () => {}
    },
    plugin: () => undefined,
    inject: () => ({ dispose: async () => {} }),
    provide: (name: string, value: unknown) => {
      provided.push({ name, value })
      // 插件 fiber 已卸载：Cordis 的 ctx.provide 会抛（fiber.effect 的 INACTIVE_EFFECT）
      throw new Error('INACTIVE_EFFECT: 插件 fiber 已卸载，ctx.provide 不生效')
    },
  }
  return { ctx, provided }
}

describe('插件卸载与接线挂载的竞态', () => {
  it('installStack 抛错时自己 dispose：库关掉、工具注册回滚、守卫清空、warn 一行', async () => {
    const ws = makeWorkspace()
    workspaces.push(ws)
    const host = createFakeHost()
    const registered: string[] = []
    const tools = {
      register: (definition: { name: string }) => {
        registered.push(definition.name)
        return () => {
          const index = registered.indexOf(definition.name)
          if (index >= 0) registered.splice(index, 1)
        }
      },
    }
    const warnings: string[] = []
    const { ctx, provided } = createUnloadingCtx({
      agents: host.agents,
      sessionPersistence: host.sessionPersistence,
      agentPresets: host.agentPresets,
      agentDefaultModel: host.agentDefaultModel,
      tools,
      logger: { warn: (...args: unknown[]) => warnings.push(args.map(String).join(' ')), info: () => {} },
    })

    // workspace_root 显式给：不走 workspaceRegistry 等待分支（这条用例只验「挂不上 ctx 时怎么收尾」）
    await applyHost(ctx as never, {
      workspace_root: ws.root,
      store_path: ':memory:',
      files_dir: '.dev-company/files',
      im: { enabled: false },
    })

    const text = warnings.join('\n')
    expect(text).toContain('接线栈挂到 ctx 上失败')
    expect(text).toContain('已自行拆卸')

    // 被丢下的那份栈：确实进过 build（11 个工具已注册），现在必须已经 dispose
    expect(provided).toHaveLength(1)
    const stack = provided[0]!.value as DevCompanyStack
    stacks.push(stack)
    expect(stack).toBeDefined()
    // 库连接已关（dispose 关的；没有 dispose 的话这里还能查到 1）
    expect(() => stack.db.prepare('SELECT 1 AS one').get()).toThrow()
    // 11 个工具注册已回滚（dispose 里的 rollbackTools）
    expect(registered).toEqual([])
    expect(stack.registeredTools).toHaveLength(11)
  })

  it('dispose 后守卫清空：下一次接线不被「已经有一个实例在跑」拦住', async () => {
    const ws = makeWorkspace()
    workspaces.push(ws)
    const host = createFakeHost()
    const warnings: string[] = []
    const { ctx } = createUnloadingCtx({
      agents: host.agents,
      sessionPersistence: host.sessionPersistence,
      agentPresets: host.agentPresets,
      agentDefaultModel: host.agentDefaultModel,
      tools: { register: () => () => {} },
      logger: { warn: (...args: unknown[]) => warnings.push(args.map(String).join(' ')), info: () => {} },
    })
    await applyHost(ctx as never, {
      workspace_root: ws.root,
      store_path: ':memory:',
      im: { enabled: false },
    })
    expect(activeWiring(), '守卫没被清（说明 dispose 没跑到）').toBeNull()

    // 再建一套：命中「已经有一个实例在跑」才算守卫还在
    const warnAfter: string[] = []
    const stack = createDevCompanyWiring({
      ctx: ctx as never,
      config: parseDevCompanyConfig({ workspace_root: ws.root, store_path: ':memory:' }, ws.root),
      timers: false,
      warn: (message: string) => warnAfter.push(message),
    })
    expect(stack, '守卫没清，第二次建栈被拦住了').toBeDefined()
    stacks.push(stack as DevCompanyStack)
    expect(warnAfter.join('\n')).not.toContain('已经有一个 dev-company 接线实例在跑')
    await stack!.dispose()
  })
})

describe('建栈中途抛错的回滚', () => {
  it('工具注册之后的步骤抛错：已注册的11 个工具被回滚、库关掉、守卫不留假状态', async () => {
    const ws = makeWorkspace()
    workspaces.push(ws)
    const host = createFakeHost()
    const registered: string[] = []
    const tools = {
      register: (definition: { name: string }) => {
        registered.push(definition.name)
        return () => {
          const index = registered.indexOf(definition.name)
          if (index >= 0) registered.splice(index, 1)
        }
      },
    }
    const { ctx } = createUnloadingCtx({
      agents: host.agents,
      sessionPersistence: host.sessionPersistence,
      agentPresets: host.agentPresets,
      agentDefaultModel: host.agentDefaultModel,
      tools,
    })
    // 把定时器那一步弄坏（工具注册在它之前）：throw 点正好落在「已注册工具之后」
    const originalSetInterval = globalThis.setInterval
    globalThis.setInterval = (() => {
      throw new Error('setInterval 失败（测试注入）')
    }) as never
    try {
      expect(() =>
        createDevCompanyWiring({
          ctx: ctx as never,
          config: parseDevCompanyConfig({ workspace_root: ws.root, store_path: ':memory:' }, ws.root),
          warn: () => {},
        }),
      ).toThrow(/setInterval 失败/)
    } finally {
      globalThis.setInterval = originalSetInterval
    }
    // 回滚：11 个工具的注册都撤了（不留孤儿注册）
    expect(registered).toEqual([])
    // 守卫没被置位：下一次建栈不被拦住
    expect(activeWiring(), '建栈失败却留下了守卫').toBeNull()
    const stack = createDevCompanyWiring({
      ctx: ctx as never,
      config: parseDevCompanyConfig({ workspace_root: ws.root, store_path: ':memory:' }, ws.root),
      timers: false,
      warn: () => {},
    })
    expect(stack).toBeDefined()
    stacks.push(stack as DevCompanyStack)
    await stack!.dispose()
    // 收尾：dispose 也会回滚工具注册
    expect(registered).toEqual([])
  })
})
