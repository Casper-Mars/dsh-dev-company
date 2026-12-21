/**
 * 装配的机检落点：**整 Host 只有一个 runtime / 一个调度器 / 一份 `decide`**、一次性构造守卫在接线层、
 * 配置错了不静默跳过也不启动即崩、`im` 关着时不建轮询器、`filesDir` 按配置落盘，
 * 以及「唤醒钩子最多等 3 秒」这条接线预算。
 *
 * 走真的宿主插件 `src/host.ts` 的 `apply(ctx, config)`（`bootHost({ mode: 'plugin' })`）与真 Cordis `Context`；
 * 宿主服务是假实现（见 `tests/integration/harness.ts`）。
 */
import { existsSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { apply as applyHost } from '../../src/host.js'
import { activeWiring, createDevCompanyWiring, WAKE_TIMEOUT_MS, type DevCompanyStack } from '../../src/wiring.js'
import { parseDevCompanyConfig } from '../../src/config.js'
import { bootHost, createFakeHost, defaultTestConfig, makeWorkspace, type BootedHost } from './harness.js'

const workspaces: Array<{ cleanup(): void }> = []
const boots: BootedHost[] = []

afterEach(async () => {
  for (const boot of boots.splice(0).reverse()) await boot.dispose().catch(() => {})
  for (const workspace of workspaces.splice(0)) workspace.cleanup()
})

describe('宿主装配（单个实例 + 配置接线）', () => {
  it('apply(ctx, config) 建出唯一一套栈：runtime / 调度器 / 审核决定器 / Typert 服务都在，im 关着就没有轮询器', async () => {
    const ws = makeWorkspace()
    workspaces.push(ws)
    // 只给 workspace_root：其余字段全走默认值（就是 patch 里那套默认值的同一份来源）
    const booted = await bootHost({ root: ws.root, mode: 'plugin', config: { workspace_root: ws.root } })
    boots.push(booted)
    await booted.settle()
    expect(activeWiring(), '守卫记录的实例不是这一套').toBe(booted.stack)
    expect(booted.stack.runtime).toBeDefined()
    expect(booted.stack.dispatcher).toBeDefined()
    expect(typeof booted.stack.reviewDecider.decide).toBe('function')
    expect(booted.stack.imPoller, 'im.enabled=false 时不该建轮询器').toBeUndefined()
    expect(booted.stack.cardActionHandler, 'im.enabled=false 时不该建回调').toBeUndefined()
    expect(await booted.stack.pollCards()).toBeUndefined()
    // Typert 服务挂上去了（Web 数据通道）：十六个 @Remote 方法可用
    const remote = booted.ctx.get('devCompanyRemote') as Record<string, unknown>
    expect(remote).toBeDefined()
    expect(typeof remote.createWorkitem).toBe('function')
    expect(typeof remote.decideReview).toBe('function')
    expect(await (remote.listProducts as () => Promise<unknown[]>)()).toEqual([])
    // 文件根目录按配置落盘（默认 <工作区>/.dev-company/files/<workitem_id>/）
    expect(booted.config.filesDir).toBe(path.join(ws.root, '.dev-company', 'files'))
    expect(booted.config.storePath).toBe(path.join(ws.root, '.dev-company', 'dev-company.sqlite'))
  })

  it('一次性构造守卫在接线层：同一进程第二次建栈只 warn、返回 undefined（不建第二个 runtime / 调度器）', async () => {
    const ws = makeWorkspace()
    workspaces.push(ws)
    const warnings: string[] = []
    const first = await bootHost({ root: ws.root, mode: 'plugin' })
    boots.push(first)
    await first.settle()

    const second = createDevCompanyWiring({
      ctx: new Context(),
      config: parseDevCompanyConfig(defaultTestConfig(ws.root), ws.root),
      timers: false,
      warn: (message: string) => warnings.push(message),
    })
    expect(second, '守卫没拦住第二个实例').toBeUndefined()
    expect(warnings.join('\n')).toMatch(/整个 Host 只建一个 runtime \/ 调度器/)
    expect(activeWiring()).toBe(first.stack)
  })

  it('配置有可读错误：apply 不抛、warn 一行、WorkItem 接线不启用（权限切换照旧装）', async () => {
    const ws = makeWorkspace()
    workspaces.push(ws)
    const ctx = new Context()
    const host = createFakeHost()
    ctx.provide('agents', host.agents as never)
    const warnings: string[] = []
    ctx.provide('logger', { warn: (...args: unknown[]) => warnings.push(args.map(String).join(' ')) } as never)

    // 配置错：lease_ttl 单位不对 + im.enabled=true 却没凭据
    const badConfig = {
      workspace_root: ws.root,
      store_path: ':memory:',
      lease_ttl: '1 minute',
      im: { enabled: true, app_id: '', app_secret: '', allowed_chat_ids: [] },
    }
    expect(() => applyHost(ctx as never, badConfig)).not.toThrow()
    expect(ctx.get('devCompany'), '配置错却建起了接线').toBeUndefined()
    expect(activeWiring()).toBeNull()
    const text = warnings.join('\n')
    expect(text).toContain('[dsh-dev-company/config]')
    expect(text).toMatch(/lease_ttl：必须带单位/)
    expect(text).toMatch(/im\.app_id：im\.enabled=true 时必填/)
    expect(text).toMatch(/配置无效，WorkItem 接线未启用/)
    await ctx.dispose?.()
  })

  it('filesDir 可配：files.upload 落到配置的目录下', async () => {
    const ws = makeWorkspace()
    workspaces.push(ws)
    const filesDir = path.join(ws.root, 'custom-files')
    const booted = await bootHost({
      root: ws.root,
      config: { ...defaultTestConfig(ws.root), files_dir: 'custom-files' },
    })
    boots.push(booted)
    await booted.settle()
    expect(booted.config.filesDir).toBe(filesDir)
    const remote = booted.ctx.get('devCompanyRemote') as any
    await remote.createProduct({ product_id: 'prod-f', name: '文件产品', git_url: 'https://example.com/f.git' })
    const project = await remote.createProject({ product_id: 'prod-f', name: '文件项目' })
    const created = await remote.createWorkitem({
      project_id: project.project_id,
      title: '带附件的工单',
      input_content: '做',
      to: 'human:web',
      requires_review: false,
    })
    const uploaded = await remote.uploadFile({
      workitem_id: created.id,
      path: 'docs/note.md',
      content_base64: Buffer.from('hello').toString('base64'),
    })
    expect(uploaded.path).toBe('docs/note.md')
    expect(existsSync(path.join(filesDir, created.id!, 'docs', 'note.md'))).toBe(true)
  })
})

describe('唤醒钩子的 3 秒预算', () => {
  it('派发卡住时 decide 仍按时返回（决定已落库），慢的那一轮不顶住调用方', async () => {
    vi.useFakeTimers()
    try {
      const ws = makeWorkspace()
      workspaces.push(ws)
      const host = createFakeHost()
      const booted = await bootHost({
        root: ws.root,
        config: { ...defaultTestConfig(ws.root), max_attempts: 3 },
        host,
      })
      boots.push(booted)
      await booted.settle()
      const remote = booted.ctx.get('devCompanyRemote') as any
      await remote.createProduct({ product_id: 'prod-w', name: '唤醒产品', git_url: 'https://example.com/w.git' })
      const project = await remote.createProject({ product_id: 'prod-w', name: '唤醒项目' })
      const projectId = project.project_id as string

      // 让 `<project>--dev-leader` 的 create 挂住：这一轮派发会卡在 ensureSession
      host.hangCreate.add(projectId + '--dev-leader')
      const created = await remote.createWorkitem({
        project_id: projectId,
        title: '会卡住的派发',
        input_content: '做',
        to: 'dev',
        requires_review: true,
      })
      // 认领在 ensureSession 之前落库：工单已经是 working
      const working = await remote.getWorkitem(created.id)
      expect(working.state).toBe('working')
      await booted.stack.runtime.workitem_submit({
        id: created.id,
        lease_id: working.lease_id as string,
        output_content: '交付',
      })

      // 打回：唤醒钩子排在挂住的那轮后面 → 只能在 3 秒预算到点后返回
      let resolved = false
      const pending = booted.stack.reviewDecider
        .decide({ workitem_id: created.id, decision: 'reject', reason: '重做', decided_by: 'human:web' })
        .then((result: unknown) => {
          resolved = true
          return result
        })
      await vi.advanceTimersByTimeAsync(WAKE_TIMEOUT_MS + 50)
      expect(resolved, 'decide 没有在唤醒超时后返回').toBe(true)
      const result = (await pending) as { workitem: { state: string }; gate: { decision: string } }
      // 决定已经落库（工单回 queued + gate_decisions 有行），只是唤醒还在后台排着
      expect(result.workitem.state).toBe('queued')
      expect(result.gate.decision).toBe('reject')

      // 放行挂住的 create，收尾（换回真定时器，避免拆卸的等待被假定时器卡住）
      host.releaseCreate(projectId + '--dev-leader')
      vi.useRealTimers()
      await booted.settle()
    } finally {
      vi.useRealTimers()
    }
  })
})
