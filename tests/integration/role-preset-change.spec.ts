/**
 * 跨卡集成用例 ④：改 patch 的 `rolePreset` 后，派发用的 preset 与 sessionId 跟着变。
 *
 * `rolePreset` 是接线时注入调度器 / 会话 live 探针的唯一来源：换掉配置再起一套接线（= 改 patch 重启），
 * 同一角色派出去的是新 preset、会话号变成 `<project_id>--<新 preset>`；没配的角色**不派发**（留在 queued，
 * 跳过原因是 `no_role_preset`，不猜默认 preset）。
 */
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { bootHost, createFakeHost, makeWorkspace, type BootedHost } from './harness.js'

const workspaces: Array<{ cleanup(): void }> = []
const boots: BootedHost[] = []

afterEach(async () => {
  for (const boot of boots.splice(0).reverse()) await boot.dispose().catch(() => {})
  for (const workspace of workspaces.splice(0)) workspace.cleanup()
})

describe('改 rolePreset 后派发跟着变', () => {
  it('dev: dev-leader → dev: dev-developer：preset 与会话号都换，旧会话不再被投', async () => {
    const ws = makeWorkspace()
    workspaces.push(ws)
    const storePath = path.join(ws.root, 'store.sqlite')
    const base = {
      workspace_root: ws.root,
      store_path: storePath,
      lease_ttl: '60s',
      max_attempts: 3,
    }

    // 第一套接线：rolePreset.dev = dev-leader
    const first = await bootHost({
      root: ws.root,
      config: { ...base, rolePreset: { dev: 'dev-leader' } },
      host: createFakeHost(),
    })
    boots.push(first)
    await first.settle()
    const remote1 = first.ctx.get('devCompanyRemote') as any
    await remote1.createProduct({ product_id: 'prod-role', name: '角色产品', git_url: 'https://example.com/r.git' })
    const project = await remote1.createProject({ product_id: 'prod-role', name: '角色项目' })
    const firstItem = await remote1.createWorkitem({
      project_id: project.project_id,
      title: '改配置前',
      input_content: '做',
      to: 'dev',
      requires_review: false,
    })
    await first.settle()
    expect((await remote1.getWorkitem(firstItem.id)).state).toBe('working')
    expect(first.host.records).toHaveLength(1)
    expect(first.host.records[0]).toMatchObject({
      sessionId: project.project_id + '--dev-leader',
      agentPreset: 'dev-leader',
      mountedPresets: ['dev-leader'],
    })
    // 提交掉第一张，避免它占着会话
    const working = await remote1.getWorkitem(firstItem.id)
    await first.stack.runtime.workitem_submit({
      id: firstItem.id,
      lease_id: working.lease_id as string,
      output_content: '完成',
    })
    await first.dispose()

    // 第二套接线：改 patch 的 rolePreset → dev: dev-developer
    const second = await bootHost({
      root: ws.root,
      config: { ...base, rolePreset: { dev: 'dev-developer' } },
      host: createFakeHost(),
    })
    boots.push(second)
    await second.settle()
    const remote2 = second.ctx.get('devCompanyRemote') as any
    const secondItem = await remote2.createWorkitem({
      project_id: project.project_id,
      title: '改配置后',
      input_content: '做',
      to: 'dev',
      requires_review: false,
    })
    await second.settle()
    const dispatched = await remote2.getWorkitem(secondItem.id)
    expect(dispatched.state).toBe('working')
    expect(dispatched.attempt).toBe(1)
    expect(second.host.records).toHaveLength(1)
    expect(second.host.records[0]).toMatchObject({
      sessionId: project.project_id + '--dev-developer',
      agentPreset: 'dev-developer',
      mountedPresets: ['dev-developer'],
    })
    // 会话号换了 → 新的会话实例；旧会话（--dev-leader）在新进程里没有收到任何投递
    expect(second.host.followupsOf(project.project_id + '--dev-leader')).toEqual([])
    expect(second.host.followupsOf(project.project_id + '--dev-developer')).toHaveLength(1)
  })

  it('rolePreset 里没有这个角色：不派发、留在 queued（跳过原因 no_role_preset）', async () => {
    const ws = makeWorkspace()
    workspaces.push(ws)
    const logs = { warn: [] as string[], info: [] as string[] }
    const booted = await bootHost({
      root: ws.root,
      config: {
        workspace_root: ws.root,
        store_path: ':memory:',
        rolePreset: { cto: 'cto' },
      },
      logs,
    })
    boots.push(booted)
    await booted.settle()
    const remote = booted.ctx.get('devCompanyRemote') as any
    await remote.createProduct({ product_id: 'prod-role', name: '角色产品', git_url: 'https://example.com/r.git' })
    const project = await remote.createProject({ product_id: 'prod-role', name: '角色项目' })
    const created = await remote.createWorkitem({
      project_id: project.project_id,
      title: '没人接的活',
      input_content: '做',
      to: 'dev',
      requires_review: false,
    })
    await booted.settle()
    const left = await remote.getWorkitem(created.id)
    expect(left.state).toBe('queued')
    expect(left.attempt).toBe(0)
    expect(booted.host.records).toEqual([])
    // 不是静默跳过：warn 里点出角色与缺的配置键
    expect(logs.warn.join('\n')).toMatch(/角色 dev 没有 rolePreset 映射/)
    expect(logs.warn.join('\n')).toMatch(/rolePreset\.dev/)
  })
})
