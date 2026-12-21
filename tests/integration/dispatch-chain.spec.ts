/**
 * 跨卡集成用例 ①：双 preset 完整链路（建工单 → 派发 → 提交 → 审核通过 / 打回 → 唤醒同会话下一条）。
 *
 * 走的是**真的接线**（`src/wiring.ts` 建的唯一 runtime / 调度器 / 审核决定器 / Typert 服务），
 * 宿主服务（agents / sessionPersistence / agentPresets / agentDefaultModel）是 `tests/integration/harness.ts`
 * 的假实现——不连真网络、不起真会话。
 *
 * 断言的是整条链上的**跨卡事实**：认领写 lease、ensureSession 的会话号与 preset、followup 里的工单事实、
 * 提交带 lease、审核决定落 `gate_decisions` 与工单状态、决定后唤醒下一张 queued 工单。
 */
import { afterEach, describe, expect, it } from 'vitest'
import { bootHost, makeWorkspace, type BootedHost } from './harness.js'

const workspaces: Array<{ cleanup(): void }> = []
const boots: BootedHost[] = []

afterEach(async () => {
  for (const boot of boots.splice(0).reverse()) await boot.dispose().catch(() => {})
  for (const workspace of workspaces.splice(0)) workspace.cleanup()
})

async function boot(options: Parameters<typeof bootHost>[0]): Promise<{ booted: BootedHost; remote: any }> {
  const booted = await bootHost(options)
  boots.push(booted)
  await booted.settle()
  const remote = booted.ctx.get('devCompanyRemote') as any
  return { booted, remote }
}

/** 建一个产品 + 一个项目，返回 project_id。 */
async function seedProject(remote: any, projectName = '项目一'): Promise<string> {
  await remote.createProduct({ product_id: 'prod-it', name: '集成产品', git_url: 'https://example.com/p.git' })
  const project = await remote.createProject({ product_id: 'prod-it', name: projectName })
  return project.project_id as string
}

describe('双 preset 完整链路', () => {
  it('建工单 → 派发（claim + ensureSession + followup）→ 提交 → 通过 → 唤醒同会话下一条', async () => {
    const ws = makeWorkspace()
    workspaces.push(ws)
    const { booted, remote } = await boot({ root: ws.root })
    const projectId = await seedProject(remote)

    // 两张 dev 工单：第一张派出去，第二张在同一个会话排队（一 session 一条 working）
    const first = await remote.createWorkitem({
      project_id: projectId,
      title: '写接口文档',
      input_content: '## 背景\n把接口写清楚',
      to: 'dev',
      requires_review: true,
    })
    await booted.settle()
    const second = await remote.createWorkitem({
      project_id: projectId,
      title: '补单元测试',
      input_content: '## 背景\n给解析层补测试',
      to: 'dev',
      requires_review: true,
    })
    await booted.settle()

    // ① 派发：认领写 lease + attempt 1，会话号 = <project_id>--<to>，preset 直接取角色名
    const dispatched = await remote.getWorkitem(first.id)
    expect(dispatched.state).toBe('working')
    expect(dispatched.attempt).toBe(1)
    expect(dispatched.lease_id).toMatch(/^lease_/)
    expect(booted.host.records).toHaveLength(1)
    expect(booted.host.records[0]).toMatchObject({
      kind: 'create',
      sessionId: projectId + '--dev',
      agentPreset: 'dev',
      cwd: ws.root,
      mountedPresets: ['dev'],
    })
    // followup 里只有工单事实（编号 / lease / 标题 / 交接内容）
    const prompt = booted.host.followupsOf(projectId + '--dev')[0] ?? ''
    expect(prompt).toContain('【工单派发】')
    expect(prompt).toContain('工单：' + first.id)
    expect(prompt).toContain('lease_id=' + dispatched.lease_id)
    expect(prompt).toContain('把接口写清楚')
    expect(prompt).toContain('承接方：dev（交办方 human:web）')
    // 同会话的第二张还在 queued（一 session 同时一条 working）
    expect((await remote.getWorkitem(second.id)).state).toBe('queued')

    // ② 提交：agent 必须带 lease_id；requires_review=true → in_review
    const inReview = await booted.stack.runtime.workitem_submit({
      id: first.id,
      lease_id: dispatched.lease_id as string,
      output_content: '## 交付\n文档已写好',
    })
    expect(inReview.state).toBe('in_review')
    await booted.settle()

    // ③ 审核通过（Web 收件箱走同一份 decide）：done + gate_decisions + 唤醒下一张
    const approved = await booted.stack.reviewDecider.decide({
      workitem_id: first.id,
      decision: 'approve',
      decided_by: 'human:web',
    })
    expect(approved.workitem.state).toBe('done')
    expect(approved.gate).toMatchObject({
      workitem_id: first.id,
      decision: 'approve',
      decided_by: 'human:web',
    })
    expect(approved.wake.hook).toBe('onReviewApproved')
    expect(approved.wake.error).toBeUndefined()
    await booted.settle()

    // ④ 唤醒：先通知处理该工单的 agent 审核通过，再派发同会话下一条（second），复用同一个会话（不新建）
    const secondNow = await remote.getWorkitem(second.id)
    expect(secondNow.state).toBe('working')
    expect(secondNow.attempt).toBe(1)
    expect(secondNow.lease_id).not.toBe(dispatched.lease_id)
    expect(booted.host.records).toHaveLength(1) // 会话复用，没有新建会话
    const prompts = booted.host.followupsOf(projectId + '--dev')
    expect(prompts).toHaveLength(3)
    expect(prompts[1]).toContain('【审核通过】')
    expect(prompts[1]).toContain('工单：' + first.id)
    expect(prompts[1]).toContain('状态：done')
    expect(prompts[2]).toContain('工单：' + second.id)
    expect(prompts[2]).toContain('lease_id=' + secondNow.lease_id)
  })

  it('打回（reason 必填）→ queued + reason → 唤醒重新派发，attempt 累加', async () => {
    const ws = makeWorkspace()
    workspaces.push(ws)
    const { booted, remote } = await boot({ root: ws.root })
    const projectId = await seedProject(remote)
    const created = await remote.createWorkitem({
      project_id: projectId,
      title: '要返工的',
      input_content: '## 背景\n第一版交上来',
      to: 'dev',
      requires_review: true,
    })
    await booted.settle()
    const working = await remote.getWorkitem(created.id)
    expect(working.state).toBe('working')

    await booted.stack.runtime.workitem_submit({
      id: created.id,
      lease_id: working.lease_id as string,
      output_content: '第一版输出',
    })
    // 打回缺 reason 被拒，且不落库（与 Web / 飞书同一份校验）
    await expect(
      booted.stack.reviewDecider.decide({
        workitem_id: created.id,
        decision: 'reject',
        decided_by: 'human:web',
      }),
    ).rejects.toThrow(/reason/)
    expect((await remote.getWorkitem(created.id)).state).toBe('in_review')

    const rejected = await booted.stack.reviewDecider.decide({
      workitem_id: created.id,
      decision: 'reject',
      reason: '  还差验收标准  ',
      decided_by: 'human:web',
    })
    expect(rejected.workitem.state).toBe('queued')
    expect(rejected.workitem.reason).toBe('还差验收标准')
    expect(rejected.wake.hook).toBe('onReviewRejected')
    await booted.settle()

    // 唤醒后重新派发：attempt 2、新的 lease，followup 里带上次打回原因
    const redispatched = await remote.getWorkitem(created.id)
    expect(redispatched.state).toBe('working')
    expect(redispatched.attempt).toBe(2)
    expect(redispatched.lease_id).not.toBe(working.lease_id)
    const prompts = booted.host.followupsOf(projectId + '--dev')
    expect(prompts).toHaveLength(2)
    expect(prompts[1]).toContain('上次驳回 / 失败原因：还差验收标准')
  })

  it('双 preset 并存：dev 工单落到 --dev 会话，pm 工单落到 --pm 会话', async () => {
    const ws = makeWorkspace()
    workspaces.push(ws)
    const { booted, remote } = await boot({ root: ws.root })
    const projectId = await seedProject(remote)
    const devItem = await remote.createWorkitem({
      project_id: projectId,
      title: 'dev 的活',
      input_content: '做开发',
      to: 'dev',
      requires_review: false,
    })
    const pmItem = await remote.createWorkitem({
      project_id: projectId,
      title: 'pm 的活',
      input_content: '做需求',
      to: 'pm',
      requires_review: false,
    })
    await booted.settle()

    const sessions = booted.host.records.map((record) => record.sessionId).sort()
    expect(sessions).toEqual([projectId + '--dev', projectId + '--pm'].sort())
    // 各自的会话各收到一条 followup（两个角色互不阻塞）
    expect(booted.host.followupsOf(projectId + '--dev')).toHaveLength(1)
    expect(booted.host.followupsOf(projectId + '--pm')).toHaveLength(1)
    expect((await remote.getWorkitem(devItem.id)).state).toBe('working')
    expect((await remote.getWorkitem(pmItem.id)).state).toBe('working')
    // 免审工单提交即 done（同 echuan skipReview），且不产生审核决定
    const devWorking = await remote.getWorkitem(devItem.id)
    const done = await booted.stack.runtime.workitem_submit({
      id: devItem.id,
      lease_id: devWorking.lease_id as string,
      output_content: '交付即完成',
    })
    expect(done.state).toBe('done')
    await booted.settle()
    const inbox = await remote.listInbox()
    expect(inbox.await_review).toEqual([])
  })

  it('依赖链：blocked_by 未完成的工单不派发；前置变 done 后自动解锁', async () => {
    const ws = makeWorkspace()
    workspaces.push(ws)
    const { booted, remote } = await boot({ root: ws.root })
    const projectId = await seedProject(remote)
    const upstream = await remote.createWorkitem({
      project_id: projectId,
      title: '前置',
      input_content: '先做这个',
      to: 'dev',
      requires_review: false,
    })
    await booted.settle()
    const downstream = await remote.createWorkitem({
      project_id: projectId,
      title: '下游',
      input_content: '前置完成再做',
      to: 'cto',
      requires_review: false,
      blocked_by: [upstream.id],
    })
    await booted.settle()
    expect((await remote.getWorkitem(downstream.id)).state).toBe('queued')
    // 前置提交即 done → 唤醒 → 下游按项目扫候选被派出去（不同会话：--cto）
    const working = await remote.getWorkitem(upstream.id)
    await booted.stack.runtime.workitem_submit({
      id: upstream.id,
      lease_id: working.lease_id as string,
      output_content: '前置完成',
    })
    await booted.settle()
    expect((await remote.getWorkitem(downstream.id)).state).toBe('working')
    expect(booted.host.records.map((record) => record.sessionId).sort()).toEqual(
      [projectId + '--cto', projectId + '--dev'].sort(),
    )
  })
})
