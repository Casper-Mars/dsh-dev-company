/**
 * 跨卡集成用例 ③：飞书**长连接回调**与**文档导入** ——
 *
 * - `im.enabled=true` 时接线层建**一条**长连接（官方 SDK 的 `WSClient` + `EventDispatcher`，只订阅
 *   `card.action.trigger`）并 `start()`；`im.enabled=false` 不建；`dispose` 时 `stop`；启动失败只 warn
 *   （轮询 / 回调 / 宿主照常）；「同一 Host 一条连接」由接线栈守卫保证；
 * - 长连接收到卡片操作事件 → `ImCardAction` → `createCardActionHandler` → 审核决定 → toast：
 *   通过 / 打回（缺 reason） / 重复点击 / 非白名单 chat 各回对应 toast，`decided_by = human:feishu:<open_id>`；
 * - 文档导入走官方 SDK `Client`（`drive.v1.media.uploadAll` → `importTask.create` → `importTask.get` 轮询）：
 *   配了 `doc_folder_token` 时链接进卡片；同一材料最多 2 次（第 3 轮不再请求，卡片回退文件名）；
 *   缺 `doc_folder_token` 只 warn、链接回退文件名。
 *
 * 官方 SDK 用假实现（`createFakeLarkSdk` 的假 Client + 假长连接）、出站用假 messenger：
 * **不连真飞书、不用真实 app_secret、不访问网络**。
 */
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { parseDevCompanyConfig } from '../../src/config.js'
import type { ImCardMessenger } from '../../src/im/types.js'
import { listGateDecisions } from '../../src/store/gate-decision-rows.js'
import { listImCards } from '../../src/store/im-card-rows.js'
import { createDevCompanyWiring } from '../../src/wiring.js'
import { createFakeLarkSdk, type FakeLarkSdk } from '../im-fake-sdk.js'
import { bootHost, makeWorkspace, type BootedHost } from './harness.js'

const workspaces: Array<{ cleanup(): void }> = []
const boots: BootedHost[] = []

afterEach(async () => {
  for (const boot of boots.splice(0).reverse()) await boot.dispose().catch(() => {})
  for (const workspace of workspaces.splice(0)) workspace.cleanup()
})

const CHAT = 'oc_allowed_chat'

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

/** 开了 im 的原始配置（每个用例一份，`doc_folder_token` 可覆盖）。 */
function imConfig(root: string, options: { docFolderToken?: string } = {}): Record<string, unknown> {
  return {
    workspace_root: root,
    store_path: ':memory:',
    max_attempts: 3,
    im: {
      enabled: true,
      app_id: 'cli_fake_app',
      app_secret: 'fake_secret_not_real',
      allowed_chat_ids: [CHAT],
      poll_interval: '30s',
      max_cards: 10,
      doc_folder_token: options.docFolderToken ?? '',
    },
  }
}

interface BootImOptions {
  readonly root: string
  readonly imOptions?: { docFolderToken?: string }
  readonly messenger?: ImCardMessenger
  readonly larkSdk?: FakeLarkSdk
  readonly logs?: { warn: string[]; info: string[] }
}

async function bootWithIm(options: BootImOptions): Promise<BootedHost> {
  const booted = await bootHost({
    root: options.root,
    config: imConfig(options.root, options.imOptions),
    ...(options.messenger === undefined ? {} : { createMessenger: () => options.messenger! }),
    larkSdk: options.larkSdk?.sdk ?? createFakeLarkSdk().sdk,
    ...(options.logs === undefined ? {} : { logs: options.logs }),
  })
  boots.push(booted)
  await booted.settle()
  return booted
}

/** 建一套「已提交、在审」的工单（可选带一份交付文件与 outputs）。 */
async function seedInReview(
  booted: BootedHost,
  options: { title?: string; outputPath?: string } = {},
): Promise<{ workitemId: string; leaseId: string; projectId: string }> {
  const remote = booted.ctx.get('devCompanyRemote') as any
  await remote.createProduct({
    product_id: 'prod-ws',
    name: '飞书产品',
    git_url: 'https://example.com/ws.git',
  })
  const project = await remote.createProject({ product_id: 'prod-ws', name: '飞书项目' })
  const created = await remote.createWorkitem({
    project_id: project.project_id,
    title: options.title ?? '待验收的交付',
    input_content: '## 背景\n做完交上来',
    to: 'dev',
    requires_review: true,
  })
  await booted.settle()
  const working = await remote.getWorkitem(created.id)
  const leaseId = working.lease_id as string
  const outputs =
    options.outputPath === undefined
      ? undefined
      : [{ id: 'out-1', title: '交付说明', kind: 'md', path: options.outputPath }]
  if (options.outputPath !== undefined) {
    await booted.stack.files.write(
      created.id,
      options.outputPath,
      Buffer.from('# 交付\n正文', 'utf8'),
    )
  }
  await booted.stack.runtime.workitem_submit({
    id: created.id,
    lease_id: leaseId,
    output_content: '第一版交付',
    ...(outputs === undefined ? {} : { outputs }),
  })
  return { workitemId: created.id as string, leaseId, projectId: project.project_id as string }
}

/** 一份 EventDispatcher 摊平后的 `card.action.trigger` 载荷（与 `tests/im-ws.spec.ts` 核实过的形状一致）。 */
function cardActionEvent(input: {
  messageId: string
  chatId?: string
  openId?: string
  action: string
  form?: Record<string, unknown>
}) {
  return {
    schema: '2.0',
    event_type: 'card.action.trigger',
    event_id: 'evt_1',
    operator: { open_id: input.openId ?? 'ou_reviewer_1' },
    context: { open_message_id: input.messageId, open_chat_id: input.chatId ?? CHAT },
    action: {
      tag: 'button',
      name: input.action,
      ...(input.form === undefined ? {} : { form_value: input.form }),
    },
  }
}

/** 取长连接注册的 `card.action.trigger` handler 并调它（等于 SDK 把一条事件投进来）。 */
async function deliver(
  sdk: FakeLarkSdk,
  input: Parameters<typeof cardActionEvent>[0],
): Promise<unknown> {
  const handler = sdk.handlers.get('card.action.trigger')
  expect(handler, '长连接没有注册 card.action.trigger（dispatcher 没建 / 没 start）').toBeDefined()
  return handler!(cardActionEvent(input))
}

describe('飞书长连接回调的装配与启停', () => {
  it('im.enabled=true：接线层建一条长连接并 start；注册的只有 card.action.trigger', async () => {
    const ws = makeWorkspace()
    workspaces.push(ws)
    const larkSdk = createFakeLarkSdk()
    const logs = { warn: [] as string[], info: [] as string[] }
    const booted = await bootWithIm({ root: ws.root, larkSdk, logs })
    expect(booted.stack.imConnection, 'im.enabled=true 却没建长连接').toBeDefined()
    expect(larkSdk.clients).toHaveLength(1)
    expect(larkSdk.clients[0]).toMatchObject({
      appId: 'cli_fake_app',
      appSecret: 'fake_secret_not_real',
      autoReconnect: true,
    })
    expect(larkSdk.starts).toHaveLength(1)
    expect([...larkSdk.handlers.keys()]).toEqual(['card.action.trigger'])
    expect(logs.info.join('\n')).toContain('飞书长连接已启动')
  })

  it('im.enabled=false：不建长连接（SDK 不被碰）、不建回调与轮询器', async () => {
    const ws = makeWorkspace()
    workspaces.push(ws)
    const larkSdk = createFakeLarkSdk()
    const logs = { warn: [] as string[], info: [] as string[] }
    const booted = await bootHost({
      root: ws.root,
      config: { workspace_root: ws.root, store_path: ':memory:', im: { enabled: false } },
      larkSdk: larkSdk.sdk,
      logs,
    })
    boots.push(booted)
    await booted.settle()
    expect(booted.stack.imConnection).toBeUndefined()
    expect(booted.stack.cardActionHandler).toBeUndefined()
    expect(booted.stack.imPoller).toBeUndefined()
    expect(larkSdk.clients).toHaveLength(0)
    expect(larkSdk.starts).toHaveLength(0)
    expect(larkSdk.handlers.size).toBe(0)
    expect(larkSdk.clientOptions).toHaveLength(0)
    expect(logs.info.join('\n')).toContain('im.enabled=false')
  })

  it('dispose 时 stop 长连接（幂等：重复 dispose 只 close 一次）', async () => {
    const ws = makeWorkspace()
    workspaces.push(ws)
    const larkSdk = createFakeLarkSdk()
    const booted = await bootWithIm({ root: ws.root, larkSdk })
    expect(larkSdk.closes()).toBe(0)
    await booted.dispose()
    expect(larkSdk.closes()).toBe(1)
    await booted.dispose()
    expect(larkSdk.closes()).toBe(1)
  })

  it('启动失败只 warn 不阻断宿主：栈 / 轮询 / 回调照常（发卡与审核决定都能走）', async () => {
    const ws = makeWorkspace()
    workspaces.push(ws)
    const larkSdk = createFakeLarkSdk({
      start: async () => {
        throw new Error('pullConnectConfig failed: code=10003')
      },
    })
    const logs = { warn: [] as string[], info: [] as string[] }
    const messenger = fakeMessenger()
    const booted = await bootWithIm({ root: ws.root, larkSdk, messenger, logs })
    // 启动是 fire-and-forget：等微任务队列把 catch 跑完
    await new Promise((resolve) => setImmediate(resolve))
    expect(logs.warn.join('\n')).toContain('飞书长连接启动失败')
    expect(logs.warn.join('\n')).toContain('code=10003')
    expect(booted.stack.imConnection).toBeDefined()
    expect(booted.stack.imPoller).toBeDefined()
    expect(booted.stack.cardActionHandler).toBeDefined()

    // 轮询发卡照常
    const { workitemId } = await seedInReview(booted)
    await booted.stack.pollCards()
    expect(messenger.sent).toHaveLength(1)
    const messageId = listImCards(booted.stack.db)[0]!.message_id
    // 回调处理器照常（直接调栈上的 cardActionHandler：长连接起不来时 Web / 别的入口还能用）
    const result = await booted.stack.cardActionHandler!.handle({
      messageId,
      chatId: CHAT,
      openId: 'ou_reviewer_1',
      action: 'approve',
    })
    expect(result).toEqual({ type: 'success', content: '已通过' })
    expect(listGateDecisions(booted.stack.db, workitemId)).toHaveLength(1)
  })

  it('同一 Host 只建一条长连接：第二次建栈被一次性构造守卫拦住，连接计数不变', async () => {
    const ws = makeWorkspace()
    workspaces.push(ws)
    const larkSdk = createFakeLarkSdk()
    const booted = await bootWithIm({ root: ws.root, larkSdk })
    expect(larkSdk.clients).toHaveLength(1)

    const warnings: string[] = []
    const second = createDevCompanyWiring({
      ctx: new Context(),
      config: parseDevCompanyConfig(imConfig(ws.root), ws.root),
      timers: false,
      warn: (message: string) => warnings.push(message),
      larkSdk: larkSdk.sdk,
    })
    expect(second, '守卫没拦住第二个接线实例').toBeUndefined()
    expect(warnings.join('\n')).toContain('整个 Host 只建一个')
    expect(larkSdk.clients).toHaveLength(1)
    expect(larkSdk.starts).toHaveLength(1)
    expect(booted.stack.imConnection).toBeDefined()
  })
})

describe('长连接回调 → 审核决定 → toast（mock 全链路）', () => {
  it('通过 / 缺 reason 打回 / 重复点击 / 非白名单 chat 各回对应 toast，decided_by = human:feishu:<open_id>', async () => {
    const ws = makeWorkspace()
    workspaces.push(ws)
    const larkSdk = createFakeLarkSdk()
    const messenger = fakeMessenger()
    const booted = await bootWithIm({ root: ws.root, larkSdk, messenger })
    const { workitemId } = await seedInReview(booted)
    await booted.stack.pollCards()
    const messageId = listImCards(booted.stack.db)[0]!.message_id

    // 打回缺 reason → warning toast，不落决定
    const noReason = await deliver(larkSdk, {
      messageId,
      action: 'reject',
      form: { reason: '   ' },
    })
    expect(noReason).toEqual({ toast: { type: 'warning', content: '打回必须填写理由' } })
    expect(listGateDecisions(booted.stack.db, workitemId)).toEqual([])

    // 非白名单群 → warning toast，不落决定
    const wrongChat = await deliver(larkSdk, {
      messageId,
      chatId: 'oc_other_chat',
      action: 'approve',
    })
    expect(wrongChat).toEqual({ toast: { type: 'warning', content: '无权操作这张卡片' } })
    expect(listGateDecisions(booted.stack.db, workitemId)).toEqual([])

    // 通过 → success toast；decided_by 记长连接事件里的 open_id
    const approved = await deliver(larkSdk, {
      messageId,
      openId: 'ou_reviewer_2',
      action: 'approve',
    })
    expect(approved).toEqual({ toast: { type: 'success', content: '已通过' } })
    const gates = listGateDecisions(booted.stack.db, workitemId)
    expect(gates).toHaveLength(1)
    expect(gates[0]).toMatchObject({
      workitem_id: workitemId,
      decision: 'approve',
      decided_by: 'human:feishu:ou_reviewer_2',
    })
    const remote = booted.ctx.get('devCompanyRemote') as any
    expect((await remote.getWorkitem(workitemId)).state).toBe('done')

    // 重复点击 → 状态门兜底：info toast，不多写 gate_decisions、不重复唤醒
    const again = await deliver(larkSdk, { messageId, openId: 'ou_reviewer_2', action: 'approve' })
    expect(again).toEqual({ toast: { type: 'info', content: '该事项已处理，无需重复操作' } })
    expect(listGateDecisions(booted.stack.db, workitemId)).toHaveLength(1)
  })

  it('打回带 reason：success toast「已打回」→ gate_decisions 记 open_id → 工单重新派发', async () => {
    const ws = makeWorkspace()
    workspaces.push(ws)
    const larkSdk = createFakeLarkSdk()
    const messenger = fakeMessenger()
    const booted = await bootWithIm({ root: ws.root, larkSdk, messenger })
    const { workitemId, projectId } = await seedInReview(booted)
    await booted.stack.pollCards()
    const messageId = listImCards(booted.stack.db)[0]!.message_id

    const rejected = await deliver(larkSdk, {
      messageId,
      openId: 'ou_reviewer_1',
      action: 'reject',
      form: { reason: '  还差验收标准  ' },
    })
    expect(rejected).toEqual({ toast: { type: 'success', content: '已打回' } })
    const gates = listGateDecisions(booted.stack.db, workitemId)
    expect(gates).toHaveLength(1)
    expect(gates[0]).toMatchObject({
      decision: 'reject',
      decided_by: 'human:feishu:ou_reviewer_1',
      reason: '还差验收标准',
    })
    await booted.settle()
    const remote = booted.ctx.get('devCompanyRemote') as any
    const after = await remote.getWorkitem(workitemId)
    expect(after.state).toBe('working')
    expect(after.attempt).toBe(2)
    expect(booted.host.followupsOf(projectId + '--dev-leader').at(-1)).toContain(
      '上次驳回 / 失败原因：还差验收标准',
    )
  })
})

describe('文档导入（doc_folder_token / 每材料最多 2 次 / 失败回退文件名）', () => {
  it('配了 doc_folder_token：上传 markdown → 建导入任务 → 等结果，链接进卡片；第二轮不再导入', async () => {
    const ws = makeWorkspace()
    workspaces.push(ws)
    const larkSdk = createFakeLarkSdk({
      handlers: {
        uploadAll: () => ({ file_token: 'ft_1' }),
        createImportTask: () => ({ code: 0, msg: 'ok', data: { ticket: 'tk_1' } }),
        getImportTask: () => ({
          code: 0,
          msg: 'ok',
          data: { result: { job_status: 0, url: 'https://feishu.example/docx/doc-1' } },
        }),
      },
    })
    const messenger = fakeMessenger()
    const booted = await bootWithIm({
      root: ws.root,
      imOptions: { docFolderToken: 'fld_fake' },
      messenger,
      larkSdk,
    })
    await seedInReview(booted, { outputPath: 'outputs/report.md' })

    const tick = await booted.stack.pollCards()
    expect(tick).toMatchObject({ sent: [expect.any(String)] })
    expect(messenger.sent).toHaveLength(1)
    const body = messenger.sent[0]!.body
    expect(body).toContain('1. [交付说明](https://feishu.example/docx/doc-1)')
    // 导入走官方 SDK 三步：上传 → 建任务（挂 doc_folder_token）→ 等结果
    expect(larkSdk.client.calls.uploads).toHaveLength(1)
    expect(larkSdk.client.calls.uploads[0]!.data.file_name).toBe('交付说明.md')
    expect(Buffer.from(larkSdk.client.calls.uploads[0]!.data.file).toString('utf8')).toBe(
      '# 交付\n正文',
    )
    expect(larkSdk.client.calls.importTasks).toHaveLength(1)
    expect(larkSdk.client.calls.importTasks[0]!.data).toMatchObject({
      file_extension: 'md',
      file_token: 'ft_1',
      type: 'docx',
      file_name: '交付说明',
      point: { mount_type: 1, mount_key: 'fld_fake' },
    })
    expect(larkSdk.client.calls.importPolls).toEqual([{ path: { ticket: 'tk_1' } }])
    expect(larkSdk.clientOptions[0]).toMatchObject({
      appId: 'cli_fake_app',
      appSecret: 'fake_secret_not_real',
    })

    // 第二轮：缓存命中（不再导入），链接不变 → 指纹不变 → 既不重发也不 patch
    await booted.stack.pollCards()
    expect(larkSdk.client.calls.uploads).toHaveLength(1)
    expect(larkSdk.client.calls.importTasks).toHaveLength(1)
    expect(larkSdk.client.calls.importPolls).toHaveLength(1)
    expect(messenger.sent).toHaveLength(1)
    expect(messenger.patched).toHaveLength(0)
  })

  it('同一材料最多 2 次：导入失败两次后第 3 轮不再请求，卡片回退文件名', async () => {
    const ws = makeWorkspace()
    workspaces.push(ws)
    const larkSdk = createFakeLarkSdk({
      handlers: {
        uploadAll: () => ({ file_token: 'ft_1' }),
        createImportTask: () => ({ code: 1770018, msg: 'permission denied' }),
      },
    })
    const messenger = fakeMessenger()
    const logs = { warn: [] as string[], info: [] as string[] }
    const booted = await bootWithIm({
      root: ws.root,
      imOptions: { docFolderToken: 'fld_fake' },
      messenger,
      larkSdk,
      logs,
    })
    await seedInReview(booted, { outputPath: 'outputs/report.md' })

    await booted.stack.pollCards()
    expect(messenger.sent).toHaveLength(1)
    // 卡片回退文件名（没有 markdown 链接语法）
    expect(messenger.sent[0]!.body).toContain('1. 交付说明')
    expect(messenger.sent[0]!.body).not.toContain('](')
    expect(logs.warn.join('\n')).toContain('第 1/2 次')
    expect(larkSdk.client.calls.uploads).toHaveLength(1)
    expect(larkSdk.client.calls.importTasks).toHaveLength(1)

    await booted.stack.pollCards()
    expect(logs.warn.join('\n')).toContain('第 2/2 次')
    expect(logs.warn.join('\n')).toContain('不再重试')
    expect(larkSdk.client.calls.uploads).toHaveLength(2)
    expect(larkSdk.client.calls.importTasks).toHaveLength(2)

    // 第 3 轮：不再请求（导入次数上限），仍然回退文件名、指纹不变 → 不 patch
    await booted.stack.pollCards()
    expect(larkSdk.client.calls.uploads).toHaveLength(2)
    expect(larkSdk.client.calls.importTasks).toHaveLength(2)
    expect(larkSdk.client.calls.importPolls).toHaveLength(0)
    expect(messenger.sent).toHaveLength(1)
    expect(messenger.patched).toHaveLength(0)
  })

  it('缺 doc_folder_token：可读 warn + 卡片链接回退文件名（不建 SDK Client）', async () => {
    const ws = makeWorkspace()
    workspaces.push(ws)
    const larkSdk = createFakeLarkSdk()
    const messenger = fakeMessenger()
    const logs = { warn: [] as string[], info: [] as string[] }
    const booted = await bootWithIm({ root: ws.root, messenger, larkSdk, logs })
    await seedInReview(booted, { outputPath: 'outputs/report.md' })

    await booted.stack.pollCards()
    expect(logs.warn.join('\n')).toContain('缺少 im.doc_folder_token')
    expect(logs.warn.join('\n')).toContain('回退文件名')
    expect(messenger.sent).toHaveLength(1)
    expect(messenger.sent[0]!.body).toContain('1. 交付说明')
    expect(messenger.sent[0]!.body).not.toContain('](')
    // 没有文档导入（也没发卡经 SDK：messenger 是注入的假实现）
    expect(larkSdk.clientOptions).toHaveLength(0)
    expect(larkSdk.client.calls.uploads).toHaveLength(0)
  })
})
