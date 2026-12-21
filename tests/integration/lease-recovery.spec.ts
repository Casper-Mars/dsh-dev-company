/**
 * 跨卡集成用例 ③：租约回收与重启恢复。
 *
 * - `lease_ttl` 改小 / 时钟推进后，`working` 工单的租约被回收（未到上限回 `queued` 再派）；
 * - `max_attempts` 到上限落 `failed`（`reason = 'lease_expired'`）；
 * - Host 重启（拆掉旧接线、在同一库上重新建栈）回收上一进程遗留的 `working`。
 *
 * 时钟由用例注入（`bootHost({ now })`），不睡真实时间；`tick` 手动打（`timers: false`）。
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

/** 可推进的假时钟（毫秒）。 */
function createClock(startIso = '2026-01-01T00:00:00.000Z'): { now: () => Date; advance(ms: number): void } {
  let current = Date.parse(startIso)
  return {
    now: () => new Date(current),
    advance: (ms: number) => {
      current += ms
    },
  }
}

async function seed(remote: any): Promise<{ productId: string; projectId: string }> {
  const product = await remote.createProduct({
    product_id: 'prod-lease',
    name: '租约产品',
    git_url: 'https://example.com/l.git',
  })
  const project = await remote.createProject({ product_id: product.product_id, name: '租约项目' })
  return { productId: product.product_id, projectId: project.project_id }
}

describe('租约回收与重启恢复', () => {
  it('会话 live → tick 续租；会话没了 → 过期回收回 queued 再派（attempt 累加）', async () => {
    const ws = makeWorkspace()
    workspaces.push(ws)
    const clock = createClock()
    const booted = await bootHost({
      root: ws.root,
      config: {
        workspace_root: ws.root,
        store_path: ':memory:',
        lease_ttl: '30s',
        max_attempts: 3,
      },
      now: clock.now,
    })
    boots.push(booted)
    await booted.settle()
    const remote = booted.ctx.get('devCompanyRemote') as any
    const { projectId } = await seed(remote)
    const created = await remote.createWorkitem({
      project_id: projectId,
      title: '拿租约的活',
      input_content: '做',
      to: 'dev',
      requires_review: false,
    })
    await booted.settle()
    const working = await remote.getWorkitem(created.id)
    expect(working.state).toBe('working')
    expect(working.attempt).toBe(1)
    expect(working.lease_until).toBe(new Date(clock.now().getTime() + 30_000).toISOString())
    expect(working.max_attempts).toBe(3)

    // ① 会话 live：tick 续租（lease_until 往后推），不回收
    clock.advance(20_000)
    await booted.tick()
    const renewed = await remote.getWorkitem(created.id)
    expect(renewed.state).toBe('working')
    expect(renewed.attempt).toBe(1)
    expect(renewed.lease_id).toBe(working.lease_id)
    expect(renewed.lease_until).toBe(new Date(clock.now().getTime() + 30_000).toISOString())

    // ② 会话没了：不再续租 → 过期回收（attempt 1 < 3 回 queued）→ 同一轮再派（attempt 2）
    booted.host.dropAgent(projectId + '--dev-leader')
    clock.advance(40_000)
    await booted.tick()
    const redispatched = await remote.getWorkitem(created.id)
    expect(redispatched.state).toBe('working')
    expect(redispatched.attempt).toBe(2)
    expect(redispatched.lease_id).not.toBe(working.lease_id)
    // 重新派发要建回会话（上一轮只剩第二条 followup 的那次 create）
    expect(booted.host.records.filter((record) => record.kind === 'create')).toHaveLength(2)
    expect(booted.host.followupsOf(projectId + '--dev-leader')).toHaveLength(2)
  })

  it('max_attempts 到上限：租约过期落 failed（reason = lease_expired），不再派发', async () => {
    const ws = makeWorkspace()
    workspaces.push(ws)
    const clock = createClock()
    const booted = await bootHost({
      root: ws.root,
      config: {
        workspace_root: ws.root,
        store_path: ':memory:',
        lease_ttl: '30s',
        max_attempts: 2,
      },
      now: clock.now,
    })
    boots.push(booted)
    await booted.settle()
    const remote = booted.ctx.get('devCompanyRemote') as any
    const { projectId } = await seed(remote)
    const created = await remote.createWorkitem({
      project_id: projectId,
      title: '会失败的活',
      input_content: '做',
      to: 'dev',
      requires_review: false,
    })
    await booted.settle()
    const first = await remote.getWorkitem(created.id)
    // max_attempts 来自配置（2，而不是缺省的 3）
    expect(first.max_attempts).toBe(2)

    // 第一次过期：attempt 1 < 2 → 回 queued 再派（attempt 2）
    booted.host.dropAgent(projectId + '--dev-leader')
    clock.advance(40_000)
    await booted.tick()
    const second = await remote.getWorkitem(created.id)
    expect(second.state).toBe('working')
    expect(second.attempt).toBe(2)

    // 第二次过期：attempt 2 >= 2 → failed + reason lease_expired + finished_at，不再被派发
    booted.host.dropAgent(projectId + '--dev-leader')
    clock.advance(40_000)
    await booted.tick()
    const failed = await remote.getWorkitem(created.id)
    expect(failed.state).toBe('failed')
    expect(failed.reason).toBe('lease_expired')
    expect(failed.lease_id).toBeNull()
    expect(failed.lease_until).toBeNull()
    expect(failed.finished_at).not.toBeNull()
    // 落 failed 的下一轮 tick 不会再把它拎起来
    await booted.tick()
    expect((await remote.getWorkitem(created.id)).state).toBe('failed')
    expect(booted.host.followupsOf(projectId + '--dev-leader')).toHaveLength(2)
  })

  it('Host 重启：上一进程遗留的 working 在启动轮被回收（不看 lease_until），随后重新派发', async () => {
    const ws = makeWorkspace()
    workspaces.push(ws)
    const storePath = path.join(ws.root, 'store.sqlite')
    const clock = createClock()
    const config = {
      workspace_root: ws.root,
      store_path: storePath,
      lease_ttl: '60s',
      max_attempts: 3,
    }
    const first = await bootHost({ root: ws.root, config, now: clock.now })
    boots.push(first)
    await first.settle()
    const remote1 = first.ctx.get('devCompanyRemote') as any
    const { projectId } = await seed(remote1)
    const created = await remote1.createWorkitem({
      project_id: projectId,
      title: '上一进程留下的活',
      input_content: '做',
      to: 'dev',
      requires_review: false,
    })
    await first.settle()
    const beforeRestart = await remote1.getWorkitem(created.id)
    expect(beforeRestart.state).toBe('working')
    expect(beforeRestart.attempt).toBe(1)

    // 关机：不推进时钟（租约远没过期），直接拆掉接线，再用同一份库起一套新的（新进程 = 新宿主服务）
    await first.dispose()
    const second = await bootHost({
      root: ws.root,
      config,
      now: clock.now,
      host: createFakeHost(),
    })
    boots.push(second)
    await second.settle()
    const remote2 = second.ctx.get('devCompanyRemote') as any
    const recovered = await remote2.getWorkitem(created.id)
    // 遗留 working 被启动轮回收 → 未到上限回 queued → 同一轮重新派发（attempt 2、新 lease）
    expect(recovered.state).toBe('working')
    expect(recovered.attempt).toBe(2)
    expect(recovered.lease_id).not.toBe(beforeRestart.lease_id)
    expect(second.host.records.map((record) => record.kind)).toEqual(['create'])
    expect(second.host.followupsOf(projectId + '--dev-leader')).toHaveLength(1)
  })
})
