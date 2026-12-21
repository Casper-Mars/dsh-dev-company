/**
 * 跨卡集成用例 ②：飞书回调 mock —— 卡片回调 → 按 message_id 找工单 → 决定 → 写 `gate_decisions`
 * （`decided_by = human:feishu:<open_id>`）→ 唤醒。
 *
 * 出站侧（发卡 / patch）用注入的假 messenger（`bootHost({ createMessenger })`），入站侧直接调
 * 接线栈暴露的 `cardActionHandler.handle(action)`；**不发真实网络请求、不使用真实 app_secret**。
 * 卡片的渲染 / 指纹 / 单飞 / 失败分层在 `tests/im-card.spec.ts` 已覆盖，这里只验「接起来之后的整条链」。
 */
import { afterEach, describe, expect, it } from 'vitest'
import { listGateDecisions } from '../../src/store/gate-decision-rows.js'
import { listImCards } from '../../src/store/im-card-rows.js'
import type { ImCardMessenger } from '../../src/im/types.js'
import { createFakeLarkSdk } from '../im-fake-sdk.js'
import { bootHost, makeWorkspace, type BootedHost } from './harness.js'

const workspaces: Array<{ cleanup(): void }> = []
const boots: BootedHost[] = []

afterEach(async () => {
  for (const boot of boots.splice(0).reverse()) await boot.dispose().catch(() => {})
  for (const workspace of workspaces.splice(0)) workspace.cleanup()
})

/** 假 messenger：记录发卡 / patch 的内容，返回可预期的 message id。 */
function fakeMessenger(): ImCardMessenger & {
  sent: Array<{ chatId: string; body: string }>
  patched: Array<{ messageId: string; body: string }>
} {
  const sent: Array<{ chatId: string; body: string }> = []
  const patched: Array<{ messageId: string; body: string }> = []
  let seq = 0
  return {
    sent,
    patched,
    async sendCard(chatId: string, body: string): Promise<string> {
      sent.push({ chatId, body })
      seq += 1
      return 'om_' + seq
    },
    async patchCard(messageId: string, body: string): Promise<void> {
      patched.push({ messageId, body })
    },
  }
}

const CHAT = 'oc_allowed_chat'

async function bootWithIm(options: { root: string; overrides?: Record<string, unknown>; messenger?: ImCardMessenger }) {
  const booted = await bootHost({
    root: options.root,
    config: {
      workspace_root: options.root,
      store_path: ':memory:',
      max_attempts: 3,
      im: {
        enabled: true,
        app_id: 'cli_0123456789abcdef',
        app_secret: 'fake_secret_not_real',
        allowed_chat_ids: [CHAT],
        poll_interval: '30s',
        max_cards: 10,
        doc_folder_token: '',
      },
      ...options.overrides,
    },
    ...(options.messenger === undefined ? {} : { createMessenger: () => options.messenger! }),
    // 长连接入站用假 SDK：不连真飞书（本文件只验「回调处理器 → 审核决定」那条链，长连接另有用例）
    larkSdk: createFakeLarkSdk().sdk,
  })
  boots.push(booted)
  await booted.settle()
  return booted
}

describe('飞书卡片回调（mock）', () => {
  it('发卡 → 回调打回（open_id 记 decided_by）→ 写 gate_decisions → 唤醒重新派发', async () => {
    const ws = makeWorkspace()
    workspaces.push(ws)
    const messenger = fakeMessenger()
    const booted = await bootWithIm({ root: ws.root, messenger })
    const remote = booted.ctx.get('devCompanyRemote') as any
    expect(booted.stack.imPoller, 'im.enabled=true 却没建轮询器').toBeDefined()
    expect(booted.stack.cardActionHandler, 'im.enabled=true 却没建回调处理器').toBeDefined()

    await remote.createProduct({ product_id: 'prod-im', name: '飞书产品', git_url: 'https://example.com/i.git' })
    const project = await remote.createProject({ product_id: 'prod-im', name: '飞书项目' })
    const created = await remote.createWorkitem({
      project_id: project.project_id,
      title: '待验收的交付',
      input_content: '## 背景\n做完交上来',
      to: 'dev',
      requires_review: true,
    })
    await booted.settle()
    const working = await remote.getWorkitem(created.id)
    await booted.stack.runtime.workitem_submit({
      id: created.id,
      lease_id: working.lease_id as string,
      output_content: '第一版交付',
    })

    // 轮询：一张 in_review 卡发出去，message_id 记进 im_card
    await booted.stack.pollCards()
    expect(messenger.sent).toHaveLength(1)
    expect(messenger.sent[0]?.chatId).toBe(CHAT)
    expect(messenger.sent[0]?.body).toContain('待验收的交付')
    expect(messenger.sent[0]?.body).toContain('飞书项目')
    const cards = listImCards(booted.stack.db)
    expect(cards).toHaveLength(1)
    const messageId = cards[0]!.message_id
    expect(cards[0]!.closed_at).toBeNull()

    // 指纹没变：再轮一轮不重发也不 patch
    const secondTick = await booted.stack.pollCards()
    expect(secondTick).toMatchObject({ sent: [], patched: [], unchanged: [created.id] })

    // 回调打回：decided_by = human:feishu:<open_id>，reason 去首尾空白后同时写工单与决定行
    const rejected = await booted.stack.cardActionHandler!.handle({
      messageId,
      chatId: CHAT,
      openId: 'ou_reviewer_1',
      action: 'reject',
      form: { reason: '  还差验收标准  ' },
    })
    expect(rejected).toEqual({ type: 'success', content: '已打回' })
    // 回调返回时唤醒已经跑完（decide 会 await 唤醒钩子）：工单已重新派发（打回 → queued → 再派 working）
    const afterReject = await remote.getWorkitem(created.id)
    expect(afterReject.state).toBe('working')
    expect(afterReject.attempt).toBe(2)
    expect(afterReject.reason).toBe('还差验收标准')
    const gates = listGateDecisions(booted.stack.db, created.id)
    expect(gates).toHaveLength(1)
    expect(gates[0]).toMatchObject({
      workitem_id: created.id,
      decision: 'reject',
      decided_by: 'human:feishu:ou_reviewer_1',
      reason: '还差验收标准',
    })
    // 决定时间落在 gate_decisions.create_time（RFC3339）
    expect(gates[0]!.create_time).toMatch(/^\d{4}-\d{2}-\d{2}T/)

    // 唤醒：打回后重新派发（新 lease，不再是最初那条），followup 里带上次打回原因
    await booted.settle()
    const redispatched = await remote.getWorkitem(created.id)
    expect(redispatched.lease_id).not.toBe(working.lease_id)
    const prompts = booted.host.followupsOf(project.project_id + '--dev-leader')
    expect(prompts.at(-1)).toContain('上次驳回 / 失败原因：还差验收标准')
  })

  it('通过路径：patch 原卡 → 回调通过 → done + 关单；重复点击只回 info toast、不多写决定', async () => {
    const ws = makeWorkspace()
    workspaces.push(ws)
    const messenger = fakeMessenger()
    const booted = await bootWithIm({ root: ws.root, messenger })
    const remote = booted.ctx.get('devCompanyRemote') as any
    await remote.createProduct({ product_id: 'prod-im', name: '飞书产品', git_url: 'https://example.com/i.git' })
    const project = await remote.createProject({ product_id: 'prod-im', name: '飞书项目' })
    const created = await remote.createWorkitem({
      project_id: project.project_id,
      title: '要通过的',
      input_content: '## 背景\n一遍过',
      to: 'dev',
      requires_review: true,
    })
    await booted.settle()
    const firstLease = (await remote.getWorkitem(created.id)).lease_id as string
    await booted.stack.runtime.workitem_submit({
      id: created.id,
      lease_id: firstLease,
      output_content: '第一版',
    })
    await booted.stack.pollCards()
    const messageId = listImCards(booted.stack.db)[0]!.message_id

    // 打回后重交：指纹变了 → patch 同一张卡（不新发）
    await booted.stack.cardActionHandler!.handle({
      messageId,
      chatId: CHAT,
      openId: 'ou_reviewer_1',
      action: 'reject',
      form: { reason: '重做' },
    })
    await booted.settle()
    const secondLease = (await remote.getWorkitem(created.id)).lease_id as string
    await booted.stack.runtime.workitem_submit({
      id: created.id,
      lease_id: secondLease,
      output_content: '第二版',
    })
    const patchedTick = await booted.stack.pollCards()
    expect(patchedTick).toMatchObject({ sent: [], patched: [created.id] })
    expect(messenger.sent).toHaveLength(1)
    expect(messenger.patched.length).toBeGreaterThanOrEqual(1)
    expect(messenger.patched.at(-1)?.messageId).toBe(messageId)

    // 通过：done、清 reason、决定行 decided_by 记 open_id；卡片随后关单
    const approved = await booted.stack.cardActionHandler!.handle({
      messageId,
      chatId: CHAT,
      openId: 'ou_reviewer_2',
      action: 'approve',
    })
    expect(approved).toEqual({ type: 'success', content: '已通过' })
    const done = await remote.getWorkitem(created.id)
    expect(done.state).toBe('done')
    expect(done.reason).toBeNull()
    const gates = listGateDecisions(booted.stack.db, created.id)
    expect(gates.map((gate) => gate.decision)).toEqual(['reject', 'approve'])
    expect(gates[1]!.decided_by).toBe('human:feishu:ou_reviewer_2')
    expect(gates[1]!.reason).toBeNull()
    await booted.settle()

    const closedTick = await booted.stack.pollCards()
    expect(closedTick).toMatchObject({ closed: [created.id] })
    expect(listImCards(booted.stack.db)[0]!.closed_at).not.toBeNull()

    // 重复点击：状态门兜底 → info toast，不多写 gate_decisions
    const again = await booted.stack.cardActionHandler!.handle({
      messageId,
      chatId: CHAT,
      openId: 'ou_reviewer_2',
      action: 'approve',
    })
    expect(again).toEqual({ type: 'info', content: '该事项已处理，无需重复操作' })
    expect(listGateDecisions(booted.stack.db, created.id)).toHaveLength(2)
  })

  it('打回缺 reason → warning toast「打回必须填写理由」；未授权的群 → warning toast「无权操作这张卡片」', async () => {
    const ws = makeWorkspace()
    workspaces.push(ws)
    const messenger = fakeMessenger()
    const booted = await bootWithIm({ root: ws.root, messenger })
    const remote = booted.ctx.get('devCompanyRemote') as any
    await remote.createProduct({ product_id: 'prod-im', name: '飞书产品', git_url: 'https://example.com/i.git' })
    const project = await remote.createProject({ product_id: 'prod-im', name: '飞书项目' })
    const created = await remote.createWorkitem({
      project_id: project.project_id,
      title: '要打回的',
      input_content: '## 背景\nx',
      to: 'dev',
      requires_review: true,
    })
    await booted.settle()
    const lease = (await remote.getWorkitem(created.id)).lease_id as string
    await booted.stack.runtime.workitem_submit({ id: created.id, lease_id: lease, output_content: '输出' })
    await booted.stack.pollCards()
    const messageId = listImCards(booted.stack.db)[0]!.message_id

    const noReason = await booted.stack.cardActionHandler!.handle({
      messageId,
      chatId: CHAT,
      openId: 'ou_reviewer_1',
      action: 'reject',
      form: { reason: '   ' },
    })
    expect(noReason).toEqual({ type: 'warning', content: '打回必须填写理由' })
    // 没落决定、工单还在 in_review
    expect(listGateDecisions(booted.stack.db, created.id)).toEqual([])
    expect((await remote.getWorkitem(created.id)).state).toBe('in_review')

    const wrongChat = await booted.stack.cardActionHandler!.handle({
      messageId,
      chatId: 'oc_other_chat',
      openId: 'ou_reviewer_1',
      action: 'approve',
    })
    expect(wrongChat).toEqual({ type: 'warning', content: '无权操作这张卡片' })
    expect(listGateDecisions(booted.stack.db, created.id)).toEqual([])
  })
})
