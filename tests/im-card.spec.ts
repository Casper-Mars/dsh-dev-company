/**
 * 飞书验收卡片（方案 §5.1 / §5.2 / §5.3）：纯渲染、轮询（一工单一卡 / 指纹 / 补丁 / 关单）、
 * 卡片回调（与 Web 收件箱共用同一套审核决定）。
 *
 * 对应卡片行为清单：
 * ③ 卡片回调 mock 能把工单推到 done / queued 并触发会话唤醒（打回走 onReviewRejected、通过走
 *    onDependencyResolved），decided_by 记为飞书 open_id；
 * ④ fingerprint 未变时不重发卡片；内容变了 patch 原卡；工单离开 in_review 后卡片被 patch 成终态
 *    （灰头、去表单、正文给处理结果）；
 * ⑤ requires_review=false 的工单不产生卡片。
 *
 * 飞书客户端是 fake（`ImCardMessenger`），不发任何真实网络请求；配置与时钟都注入。
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { WorkitemError, type WorkItem } from '../src/domain/workitem.js'
import {
  createCardActionHandler,
  FEISHU_ACTOR_PREFIX,
  type CardActionHandler,
} from '../src/im/callback.js'
import {
  humanAge,
  ImCardError,
  renderClosedCard,
  renderReviewCard,
  renderReviewLinks,
  REVIEW_CARD_MAX_BYTES,
  type ReviewCardSubject,
} from '../src/im/card.js'
import {
  createReviewCardPoller,
  reviewCardFingerprint,
  type ReviewCardPoller,
  type ReviewCardPollerDeps,
} from '../src/im/poller.js'
import type { ImCardMessenger } from '../src/im/types.js'
import {
  createReviewDecider,
  type ReviewDecider,
  type ReviewWakeHookName,
} from '../src/runtime/review.js'
import {
  DISPATCH_FAILED_REASON,
  LEASE_EXPIRED_REASON,
  createWorkitemRuntime,
  type WorkitemRuntime,
} from '../src/runtime/workitem-runtime.js'
import { listGateDecisions } from '../src/store/gate-decision-rows.js'
import { listImCards, readImCard } from '../src/store/im-card-rows.js'
import { openStoreAndMigrate } from '../src/store/migrate.js'
import { writeWorkitem, type WorkitemCreateArgs } from '../src/tools/workitem-tools.js'

const NOW = '2026-01-01T00:00:00.000Z'
const CHAT_ID = 'chat-1'

let dir: string
let db: DatabaseSync
let clockMs: number
let idSeq: number
let runtime: WorkitemRuntime
let decider: ReviewDecider
let wakes: Array<{ hook: ReviewWakeHookName; workitem_id: string }>
let warns: string[]
let sentCards: Array<{ chatId: string; card: string }>
let patchedCards: Array<{ messageId: string; card: string }>
let messageSeq: number
let sendBehavior: (chatId: string, card: string) => Promise<string>
let patchBehavior: (messageId: string, card: string) => Promise<void>
let messenger: ImCardMessenger

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'dev-company-im-card-'))
  db = openStoreAndMigrate(path.join(dir, 'store.db'))
  seedProduct(db, 'prod-1', '研发公司')
  seedProject(db, 'proj-1', 'prod-1', '项目 proj-1')
  clockMs = Date.parse(NOW)
  idSeq = 0
  runtime = createWorkitemRuntime({
    db,
    from: 'human:web',
    now: () => new Date(clockMs),
    nextId: () => 'w' + ++idSeq,
  })
  wakes = []
  warns = []
  decider = createReviewDecider({
    runtime,
    db,
    now: () => new Date(clockMs),
    wake: {
      onReviewRejected: (workitemId: string): void => {
        wakes.push({ hook: 'onReviewRejected', workitem_id: workitemId })
      },
      onDependencyResolved: (workitemId: string): void => {
        wakes.push({ hook: 'onDependencyResolved', workitem_id: workitemId })
      },
    },
    warn: (message: string) => warns.push(message),
  })
  sentCards = []
  patchedCards = []
  messageSeq = 0
  sendBehavior = async (): Promise<string> => 'msg-' + ++messageSeq
  patchBehavior = async (): Promise<void> => undefined
  messenger = {
    sendCard: async (chatId: string, card: string): Promise<string> => {
      sentCards.push({ chatId, card })
      return sendBehavior(chatId, card)
    },
    patchCard: async (messageId: string, card: string): Promise<void> => {
      patchedCards.push({ messageId, card })
      await patchBehavior(messageId, card)
    },
  }
})

afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

function seedProduct(handle: DatabaseSync, productId: string, name: string): void {
  handle
    .prepare(
      'INSERT INTO products (product_id, name, git_url, create_time, update_time) VALUES (?, ?, ?, ?, ?)',
    )
    .run(productId, name, 'https://example.com/dev-company.git', NOW, NOW)
}

function seedProject(
  handle: DatabaseSync,
  projectId: string,
  productId: string,
  name: string,
  seqNo = 1,
): void {
  handle
    .prepare(
      'INSERT INTO projects (project_id, product_id, seq_no, name, create_time, update_time) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run(projectId, productId, seqNo, name, NOW, NOW)
}

function makePoller(overrides: Partial<ReviewCardPollerDeps> = {}): ReviewCardPoller {
  return createReviewCardPoller({
    runtime,
    db,
    messenger,
    config: { allowedChatIds: [CHAT_ID], maxCards: 10 },
    now: () => new Date(clockMs),
    resolveProjectName: (projectId: string) =>
      projectId === 'proj-1' ? '项目 proj-1' : undefined,
    warn: (message: string) => warns.push(message),
    ...overrides,
  })
}

function makeHandler(overrides: Partial<Parameters<typeof createCardActionHandler>[0]> = {}): CardActionHandler {
  return createCardActionHandler({
    db,
    decide: decider.decide,
    allowedChatIds: [CHAT_ID],
    warn: (message: string) => warns.push(message),
    ...overrides,
  })
}

async function createQueued(overrides: Partial<WorkitemCreateArgs> = {}): Promise<WorkItem> {
  return runtime.workitem_create({
    project_id: 'proj-1',
    title: '写验收卡片',
    input_content: '背景：方案 §5.1\n验收：通过 / 打回',
    to: 'human:web',
    requires_review: true,
    ...overrides,
  })
}

/** 造一张进 in_review 的工单（人承接：从 queued 提交即可，不带 lease）。 */
async function createInReview(overrides: Partial<WorkitemCreateArgs> = {}): Promise<WorkItem> {
  const created = await createQueued(overrides)
  return runtime.workitem_submit({
    id: created.id,
    output_content: '做完了',
    outputs: [{ id: 'out-1', title: '报告.md', kind: 'report', path: 'outputs/report.md' }],
  })
}

interface CardNode {
  [key: string]: any
}

function parseCard(json: string): CardNode {
  return JSON.parse(json) as CardNode
}

function elementsOf(card: CardNode): CardNode[] {
  return card.body.elements as CardNode[]
}

function findMarkdownContent(card: CardNode): string {
  return elementsOf(card)
    .filter((element) => element.tag === 'markdown')
    .map((element) => String(element.content))
    .join('\n')
}

function findForm(card: CardNode): CardNode | undefined {
  return elementsOf(card).find((element) => element.tag === 'form')
}

function findButtons(card: CardNode): CardNode[] {
  const buttons: CardNode[] = []
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const item of node) walk(item)
      return
    }
    if (node === null || typeof node !== 'object') return
    const record = node as CardNode
    if (record.tag === 'button') buttons.push(record)
    for (const value of Object.values(record)) walk(value)
  }
  walk(card)
  return buttons
}

describe('卡片渲染（纯函数）', () => {
  const subject: ReviewCardSubject = {
    workitem_id: 'w1',
    title: '写验收卡片',
    project_name: '项目 proj-1',
    age_ms: 5 * 60_000,
    reason: null,
  }

  it('未关单卡片：蓝头、标题不带 id、副标题、已等待 · 提交、表单与灰字工单 ID', () => {
    const card = parseCard(
      renderReviewCard(subject, {
        links: [
          { title: '报告.md', url: '' },
          { title: '设计.md', url: 'https://doc.example/design' },
        ],
      }),
    )
    expect(card.schema).toBe('2.0')
    expect(card.config).toEqual({ update_multi: true })
    expect(card.header.template).toBe('blue')
    expect(card.header.title).toEqual({ tag: 'plain_text', content: '写验收卡片' })
    expect(card.header.subtitle).toEqual({ tag: 'plain_text', content: '项目 proj-1 · 交付验收' })

    const markdown = findMarkdownContent(card)
    expect(markdown).toContain('已等待 5 分钟 · 提交')
    expect(markdown).toContain('1. 报告.md')
    expect(markdown).toContain('2. [设计.md](https://doc.example/design)')
    expect(markdown).not.toContain('上次打回')
    expect(markdown).toContain("工单 w1")
    // 标题里没有工单 id：id 只在底部灰字里
    expect(card.header.title.content).not.toContain('w1')

    const form = findForm(card)
    expect(form?.name).toBe('gate_form')
    const input = (form?.elements as CardNode[]).find((element) => element.tag === 'input')
    expect(input?.name).toBe('reason')
    expect(input?.placeholder).toEqual({ tag: 'plain_text', content: '打回理由（通过可留空）' })
    const buttons = findButtons(card)
    expect(buttons.map((button) => button.name)).toEqual(['approve', 'reject'])
    expect(buttons[0]).toMatchObject({ type: 'primary', form_action_type: 'submit' })
    expect(buttons[0].text).toEqual({ tag: 'plain_text', content: '验收通过' })
    expect(buttons[1]).toMatchObject({ type: 'danger', form_action_type: 'submit' })
    expect(buttons[1].text).toEqual({ tag: 'plain_text', content: '打回' })

    const footer = elementsOf(card)[elementsOf(card).length - 1]
    expect(footer.tag).toBe('markdown')
    expect(footer.content).toBe("<font color='grey'>工单 w1</font>")
    expect(footer.text_size).toBe('notation')
  })

  it('有上次打回时正文带「上次打回：…」并截断 80 字', () => {
    const longReason = '理'.repeat(100)
    const card = parseCard(renderReviewCard({ ...subject, reason: longReason }))
    const markdown = findMarkdownContent(card)
    expect(markdown).toContain('上次打回：' + '理'.repeat(80) + '…')
    expect(markdown).not.toContain('理'.repeat(81))
  })

  it('终态卡片：灰头、去表单、正文「处理结果：已处理」+ 链接', () => {
    const card = parseCard(
      renderClosedCard({ ...subject, reason: '上次打回' }, { links: [{ title: '报告.md' }] }),
    )
    expect(card.header.template).toBe('grey')
    expect(card.header.title.content).toBe('写验收卡片')
    expect(findForm(card)).toBeUndefined()
    const markdown = findMarkdownContent(card)
    expect(markdown).toContain('处理结果：已处理')
    expect(markdown).toContain('1. 报告.md')
    expect(markdown).not.toContain('上次打回')
    expect(findButtons(card)).toEqual([])
  })

  it('超过 30KB 抛出 ImCardError（方案 §5.2 的卡片上限）', () => {
    const huge = 'x'.repeat(REVIEW_CARD_MAX_BYTES + 1_000)
    expect(() => renderReviewCard({ ...subject, title: huge })).toThrow(ImCardError)
    expect(() => renderClosedCard({ ...subject, title: huge })).toThrow(ImCardError)
  })

  it('链接标题做 markdown 转义并折叠换行，URL 不转义', () => {
    expect(
      renderReviewLinks([
        { title: 'a[b]*c\n第二行', url: '' },
        { title: '设计.md', url: 'https://doc.example/a?x=1&y=2' },
      ]),
    ).toBe('1. a&#91;b&#93;&#42;c 第二行\n2. [设计.md](https://doc.example/a?x=1&y=2)')
  })

  it('等待时长的人话分档', () => {
    expect(humanAge(59_999)).toBe('不到 1 分钟')
    expect(humanAge(60_000)).toBe('1 分钟')
    expect(humanAge(3_599_999)).toBe('59 分钟')
    expect(humanAge(3_600_000)).toBe('1 小时')
    expect(humanAge(86_400_000)).toBe('1 天')
  })
})

describe('⑤ 轮询只处理 in_review 且 requires_review 的工单', () => {
  it('requires_review=false 的工单不产生卡片（提交即 done）', async () => {
    const created = await createQueued({ requires_review: false })
    const submitted = await runtime.workitem_submit({
      id: created.id,
      output_content: '免审交付',
    })
    expect(submitted.state).toBe('done')
    const poller = makePoller()
    const result = await poller.tick()
    expect(result).toEqual({ sent: [], patched: [], closed: [], unchanged: [], skipped: [] })
    expect(sentCards).toEqual([])
    expect(listImCards(db)).toEqual([])
  })

  it('还在 queued 的工单不发卡；只有 in_review 才发', async () => {
    const queued = await createQueued()
    const poller = makePoller()
    const before = await poller.tick()
    expect(before.sent).toEqual([])
    expect(listImCards(db)).toEqual([])
    await runtime.workitem_submit({ id: queued.id, output_content: '做完了' })
    const after = await poller.tick()
    expect(after.sent).toEqual([queued.id])
    expect(sentCards).toHaveLength(1)
  })

  it('没有 allowedChatIds 时不发卡并 warn', async () => {
    await createInReview()
    const poller = makePoller({ config: { allowedChatIds: [], maxCards: 10 } })
    const result = await poller.tick()
    expect(result.sent).toEqual([])
    expect(sentCards).toEqual([])
    expect(warns.some((message) => message.includes('allowedChatIds'))).toBe(true)
  })

  it('每轮最多打 max_cards 条：两条待审核、maxCards=1 时一轮只发第一条', async () => {
    const first = await createInReview({ title: '第一张' })
    const second = await createInReview({ title: '第二张' })
    const poller = makePoller({ config: { allowedChatIds: [CHAT_ID], maxCards: 1 } })
    const result = await poller.tick()
    expect(result.sent).toEqual([first.id])
    expect(readImCard(db, second.id)).toBeNull()
    expect(readImCard(db, first.id)?.message_id).toBe('msg-1')
    expect(sentCards).toHaveLength(1)
  })
})

describe('④ 指纹 / 补丁 / 关单', () => {
  it('一轮发一张卡：im_card 投影记下 message_id / chat_id / fingerprint / 时间；重复 tick 不重发', async () => {
    const item = await createInReview()
    const poller = makePoller()
    const first = await poller.tick()
    expect(first.sent).toEqual([item.id])
    expect(first.patched).toEqual([])
    expect(first.unchanged).toEqual([])
    expect(sentCards).toHaveLength(1)
    expect(sentCards[0]?.chatId).toBe(CHAT_ID)

    const card = parseCard(sentCards[0]?.card ?? '')
    expect(card.header.title.content).toBe('写验收卡片')
    expect(card.header.subtitle.content).toBe('项目 proj-1 · 交付验收')
    expect(findMarkdownContent(card)).toContain('1. 报告.md')
    expect(findForm(card)).toBeDefined()

    const row = readImCard(db, item.id)
    expect(row).not.toBeNull()
    expect(row?.message_id).toBe('msg-1')
    expect(row?.chat_id).toBe(CHAT_ID)
    expect(row?.fingerprint).toMatch(/^[0-9a-f]{32}$/)
    expect(row?.version).toBe(0)
    expect(row?.sent_at).toBe(NOW)
    expect(row?.rendered_at).toBe(NOW)
    expect(row?.closed_at).toBeNull()
    expect(row?.fingerprint).toBe(
      reviewCardFingerprint(item, '项目 proj-1', [{ title: '报告.md', url: '' }]),
    )

    // 指纹没变：时钟走了 90 秒（正文里的「已等待」会变），但不重发、不 patch、不碰投影
    clockMs += 90_000
    const second = await poller.tick()
    expect(second).toEqual({
      sent: [],
      patched: [],
      closed: [],
      unchanged: [item.id],
      skipped: [],
    })
    expect(sentCards).toHaveLength(1)
    expect(patchedCards).toEqual([])
    expect(readImCard(db, item.id)?.rendered_at).toBe(NOW)
  })

  it('内容变化（产物链接从文件名变成文档链接）→ 指纹变 → patch 原卡（同 message_id），不重发', async () => {
    const item = await createInReview()
    let url = ''
    const poller = makePoller({
      resolveLinks: () => [{ title: '报告.md', url }],
    })
    await poller.tick()
    const before = readImCard(db, item.id)
    expect(before?.message_id).toBe('msg-1')
    url = 'https://doc.example/report'
    clockMs += 30_000
    const result = await poller.tick()
    expect(result.patched).toEqual([item.id])
    expect(result.sent).toEqual([])
    expect(sentCards).toHaveLength(1)
    expect(patchedCards).toHaveLength(1)
    expect(patchedCards[0]?.messageId).toBe('msg-1')
    expect(findMarkdownContent(parseCard(patchedCards[0]?.card ?? ''))).toContain(
      '1. [报告.md](https://doc.example/report)',
    )
    const after = readImCard(db, item.id)
    expect(after?.fingerprint).not.toBe(before?.fingerprint)
    expect(after?.rendered_at).toBe(new Date(clockMs).toISOString())
    expect(after?.sent_at).toBe(NOW)
  })

  it('工单通过后下一轮把卡片 patch 成终态（灰头、去表单、正文处理结果 + 链接），再一轮不再动', async () => {
    const item = await createInReview()
    const poller = makePoller()
    await poller.tick()
    expect(sentCards).toHaveLength(1)

    await decider.decide({ workitem_id: item.id, decision: 'approve', decided_by: 'human:web' })
    clockMs += 10_000
    const closedTick = await poller.tick()
    expect(closedTick.closed).toEqual([item.id])
    expect(closedTick.sent).toEqual([])
    expect(closedTick.patched).toEqual([])
    expect(patchedCards).toHaveLength(1)
    expect(patchedCards[0]?.messageId).toBe('msg-1')

    const card = parseCard(patchedCards[0]?.card ?? '')
    expect(card.header.template).toBe('grey')
    expect(card.header.title.content).toBe('写验收卡片')
    expect(findForm(card)).toBeUndefined()
    expect(findButtons(card)).toEqual([])
    const markdown = findMarkdownContent(card)
    expect(markdown).toContain('处理结果：已处理')
    expect(markdown).toContain('1. 报告.md')
    expect(markdown).toContain('工单 ' + item.id)

    const row = readImCard(db, item.id)
    expect(row?.closed_at).toBe(new Date(clockMs).toISOString())

    const again = await poller.tick()
    expect(again).toEqual({ sent: [], patched: [], closed: [], unchanged: [], skipped: [] })
    expect(patchedCards).toHaveLength(1)
  })

  it('工单被打回（回 queued）同样关单成终态', async () => {
    const item = await createInReview()
    const poller = makePoller()
    await poller.tick()
    await decider.decide({
      workitem_id: item.id,
      decision: 'reject',
      reason: '还差测试',
      decided_by: 'human:web',
    })
    const closedTick = await poller.tick()
    expect(closedTick.closed).toEqual([item.id])
    const card = parseCard(patchedCards[0]?.card ?? '')
    expect(card.header.template).toBe('grey')
    expect(findForm(card)).toBeUndefined()
    expect(findMarkdownContent(card)).toContain('处理结果：已处理')
    expect(readImCard(db, item.id)?.closed_at).not.toBeNull()
  })

  it('关单 patch 失败：不写 closed_at、记 skipped，下一轮重试成功', async () => {
    const item = await createInReview()
    const poller = makePoller()
    await poller.tick()
    await decider.decide({ workitem_id: item.id, decision: 'approve', decided_by: 'human:web' })
    patchBehavior = async (): Promise<void> => {
      throw new Error('飞书 500')
    }
    const failed = await poller.tick()
    expect(failed.closed).toEqual([])
    expect(failed.skipped).toEqual([{ workitem_id: item.id, reason: 'patch_failed' }])
    expect(readImCard(db, item.id)?.closed_at).toBeNull()
    expect(warns.some((message) => message.includes('飞书 500'))).toBe(true)
    patchBehavior = async (): Promise<void> => undefined
    const retried = await poller.tick()
    expect(retried.closed).toEqual([item.id])
    expect(readImCard(db, item.id)?.closed_at).not.toBeNull()
  })

  it('产物链接解析失败 / 发卡失败：旧卡保持不动、记 skipped，下一轮重试', async () => {
    const item = await createInReview()
    let failLinks = true
    const poller = makePoller({
      resolveLinks: () => {
        if (failLinks) throw new Error('文档服务挂了')
        return [{ title: '报告.md', url: '' }]
      },
    })
    const failed = await poller.tick()
    expect(failed.sent).toEqual([])
    expect(failed.skipped).toEqual([{ workitem_id: item.id, reason: 'links_failed' }])
    expect(readImCard(db, item.id)).toBeNull()
    failLinks = false
    const retried = await poller.tick()
    expect(retried.sent).toEqual([item.id])
    expect(readImCard(db, item.id)?.message_id).toBe('msg-1')
  })
})

describe('单飞 / 配置校验 / 读层失败 / 原因标签', () => {
  it('并发 tick 单飞：上一轮没结束时并发的 tick 返回空结果并 warn，只发一张卡，该卡回调仍可找到工单', async () => {
    const item = await createInReview()
    let releaseSend: (() => void) | undefined
    let sendStarted: (() => void) | undefined
    const sendStartedPromise = new Promise<void>((resolve) => {
      sendStarted = resolve
    })
    sendBehavior = (): Promise<string> =>
      new Promise<string>((resolve) => {
        sendStarted?.()
        releaseSend = (): void => resolve('msg-concurrent')
      })
    const poller = makePoller()
    const firstTick = poller.tick()
    await sendStartedPromise
    const concurrent = await poller.tick()
    expect(concurrent).toEqual({ sent: [], patched: [], closed: [], unchanged: [], skipped: [] })
    expect(warns.some((message) => message.includes('上一轮轮询还没结束'))).toBe(true)
    expect(sentCards).toHaveLength(1)
    releaseSend?.()
    const firstResult = await firstTick
    expect(firstResult.sent).toEqual([item.id])
    expect(sentCards).toHaveLength(1)
    const row = readImCard(db, item.id)
    expect(row?.message_id).toBe('msg-concurrent')
    // 只留一张、message_id 唯一：这张卡的回调能按 message_id 找到工单（不会变「已失效」）
    expect(listImCards(db)).toHaveLength(1)
    const toast = await makeHandler().handle({
      messageId: 'msg-concurrent',
      chatId: CHAT_ID,
      openId: 'ou_abc123',
      action: 'approve',
    })
    expect(toast).toEqual({ type: 'success', content: '已通过' })
    expect(runtime.workitem_get({ id: item.id }).state).toBe('done')
  })

  it('maxCards 非正整数：构造期报 WorkitemError invalid_argument / field=max_cards（不是裸 RangeError）', () => {
    for (const maxCards of [0, -1, 1.5, Number.NaN]) {
      let caught: unknown
      try {
        makePoller({ config: { allowedChatIds: [CHAT_ID], maxCards } })
      } catch (error) {
        caught = error
      }
      expect(caught).toBeInstanceOf(WorkitemError)
      expect(caught).toMatchObject({ code: 'invalid_argument', field: 'max_cards' })
    }
  })

  it('读层坏了整轮放弃（tick reject，由接线层告警），轮内抛错不把单飞锁挂死', async () => {
    const item = await createInReview()
    let broken = true
    const poller = makePoller({
      resolveProjectName: () => {
        if (broken) throw new Error('项目表读不出来')
        return '项目 proj-1'
      },
    })
    await expect(poller.tick()).rejects.toThrow('项目表读不出来')
    expect(sentCards).toEqual([])
    expect(listImCards(db)).toEqual([])
    broken = false
    const retried = await poller.tick()
    expect(retried.sent).toEqual([item.id])
    expect(readImCard(db, item.id)?.message_id).toBe('msg-1')
  })

  it('工单 reason 是系统失败原因时正文说「上次失败：…」，不把失败原因说成打回', async () => {
    const item = await createInReview()
    await runtime.runWrite(() =>
      writeWorkitem(db, item.id, (current) => {
        if (current === null) throw new Error('工单不存在：' + item.id)
        return {
          record: {
            ...current,
            reason: LEASE_EXPIRED_REASON,
            updated_at: new Date(clockMs).toISOString(),
          },
        }
      }),
    )
    const poller = makePoller()
    await poller.tick()
    const markdown = findMarkdownContent(parseCard(sentCards[0]?.card ?? ''))
    expect(markdown).toContain('上次失败：' + LEASE_EXPIRED_REASON)
    expect(markdown).not.toContain('上次打回：' + LEASE_EXPIRED_REASON)

    const second = await createInReview({ title: '失败过的工单' })
    await runtime.runWrite(() =>
      writeWorkitem(db, second.id, (current) => {
        if (current === null) throw new Error('工单不存在：' + second.id)
        return {
          record: {
            ...current,
            reason: DISPATCH_FAILED_REASON,
            updated_at: new Date(clockMs).toISOString(),
          },
        }
      }),
    )
    await poller.tick()
    expect(findMarkdownContent(parseCard(sentCards[1]?.card ?? ''))).toContain(
      '上次失败：' + DISPATCH_FAILED_REASON,
    )
  })
})

describe('③ 卡片回调（与 Web 收件箱共用 decide）', () => {
  it('通过：工单落 done，gate_decisions 的 decided_by 记飞书 open_id，唤醒 onDependencyResolved，下一轮关单', async () => {
    const item = await createInReview()
    const poller = makePoller()
    await poller.tick()
    const handler = makeHandler()

    const toast = await handler.handle({
      messageId: 'msg-1',
      chatId: CHAT_ID,
      openId: 'ou_abc123',
      action: 'approve',
      form: {},
    })
    expect(toast).toEqual({ type: 'success', content: '已通过' })

    expect(runtime.workitem_get({ id: item.id }).state).toBe('done')
    const decisions = listGateDecisions(db, item.id)
    expect(decisions).toHaveLength(1)
    expect(decisions[0]).toMatchObject({
      workitem_id: item.id,
      decision: 'approve',
      decided_by: FEISHU_ACTOR_PREFIX + 'ou_abc123',
      reason: null,
    })
    expect(decisions[0]?.decided_by).toContain('ou_abc123')
    expect(wakes).toEqual([{ hook: 'onDependencyResolved', workitem_id: item.id }])

    const closedTick = await poller.tick()
    expect(closedTick.closed).toEqual([item.id])
    const card = parseCard(patchedCards[0]?.card ?? '')
    expect(card.header.template).toBe('grey')
    expect(findForm(card)).toBeUndefined()
    expect(findMarkdownContent(card)).toContain('处理结果：已处理')
  })

  it('打回：工单回 queued 带 reason，decided_by 记 open_id，唤醒 onReviewRejected，下一轮关单', async () => {
    const item = await createInReview()
    const poller = makePoller()
    await poller.tick()
    const handler = makeHandler()

    const toast = await handler.handle({
      messageId: 'msg-1',
      chatId: CHAT_ID,
      openId: 'ou_xyz789',
      action: 'reject',
      form: { reason: '  还差测试  ' },
    })
    expect(toast).toEqual({ type: 'success', content: '已打回' })

    const after = runtime.workitem_get({ id: item.id })
    expect(after.state).toBe('queued')
    expect(after.reason).toBe('还差测试')
    const decisions = listGateDecisions(db, item.id)
    expect(decisions).toHaveLength(1)
    expect(decisions[0]).toMatchObject({
      workitem_id: item.id,
      decision: 'reject',
      decided_by: FEISHU_ACTOR_PREFIX + 'ou_xyz789',
      reason: '还差测试',
    })
    expect(wakes).toEqual([{ hook: 'onReviewRejected', workitem_id: item.id }])

    const closedTick = await poller.tick()
    expect(closedTick.closed).toEqual([item.id])
    expect(patchedCards[0]?.messageId).toBe('msg-1')
    expect(findMarkdownContent(parseCard(patchedCards[0]?.card ?? ''))).toContain(
      '处理结果：已处理',
    )
  })

  it('打回没填 reason：warning toast「打回必须填写理由」，工单仍在 in_review、不落库、不唤醒', async () => {
    const item = await createInReview()
    const poller = makePoller()
    await poller.tick()
    const handler = makeHandler()
    for (const form of [
      undefined,
      {},
      { reason: '' },
      { reason: '   ' },
      { reason: 42 as unknown as string },
    ]) {
      const toast = await handler.handle({
        messageId: 'msg-1',
        chatId: CHAT_ID,
        openId: 'ou_abc123',
        action: 'reject',
        form,
      })
      expect(toast).toEqual({ type: 'warning', content: '打回必须填写理由' })
      expect(runtime.workitem_get({ id: item.id }).state).toBe('in_review')
    }
    expect(listGateDecisions(db, item.id)).toEqual([])
    expect(wakes).toEqual([])
  })

  it('通过路径带了非字符串 reason：按参数错误提示，不说「打回必须填写理由」，工单不动', async () => {
    const item = await createInReview()
    const poller = makePoller()
    await poller.tick()
    const handler = makeHandler()
    const toast = await handler.handle({
      messageId: 'msg-1',
      chatId: CHAT_ID,
      openId: 'ou_abc123',
      action: 'approve',
      form: { reason: 42 },
    })
    expect(toast).toEqual({ type: 'warning', content: 'reason 必须是字符串（收到 42）' })
    expect(runtime.workitem_get({ id: item.id }).state).toBe('in_review')
    expect(listGateDecisions(db, item.id)).toEqual([])
    expect(wakes).toEqual([])
  })

  it('重复点击幂等：同一张卡再点一次 → info「该事项已处理，无需重复操作」，不重复落库 / 唤醒', async () => {
    const item = await createInReview()
    const poller = makePoller()
    await poller.tick()
    const handler = makeHandler()
    const action = {
      messageId: 'msg-1',
      chatId: CHAT_ID,
      openId: 'ou_abc123',
      action: 'approve',
      form: {},
    } as const
    expect((await handler.handle(action)).type).toBe('success')
    const second = await handler.handle(action)
    expect(second).toEqual({ type: 'info', content: '该事项已处理，无需重复操作' })
    expect(listGateDecisions(db, item.id)).toHaveLength(1)
    expect(wakes).toHaveLength(1)
  })

  it('Web 收件箱先打回的工单，卡片再点通过也被同一个状态门拒（同一套逻辑）', async () => {
    const item = await createInReview()
    const poller = makePoller()
    await poller.tick()
    await decider.decide({
      workitem_id: item.id,
      decision: 'reject',
      reason: 'Web 那边打回',
      decided_by: 'human:web',
    })
    const handler = makeHandler()
    const toast = await handler.handle({
      messageId: 'msg-1',
      chatId: CHAT_ID,
      openId: 'ou_abc123',
      action: 'approve',
      form: {},
    })
    expect(toast).toEqual({ type: 'info', content: '该事项已处理，无需重复操作' })
    const decisions = listGateDecisions(db, item.id)
    expect(decisions).toHaveLength(1)
    expect(decisions[0]?.decided_by).toBe('human:web')
    expect(wakes).toEqual([{ hook: 'onReviewRejected', workitem_id: item.id }])
  })

  it('未授权群 / 未知按钮 / 找不到卡片 / 缺 open_id：warning toast，不落库、不改状态', async () => {
    const item = await createInReview()
    const poller = makePoller()
    await poller.tick()
    const handler = makeHandler()
    const cases: Array<{ action: Parameters<CardActionHandler['handle']>[0]; expected: string }> = [
      {
        action: { messageId: 'msg-1', chatId: 'chat-other', openId: 'ou_abc', action: 'approve' },
        expected: '无权操作这张卡片',
      },
      {
        action: { messageId: 'msg-1', chatId: CHAT_ID, openId: 'ou_abc', action: 'delete' },
        expected: '未知的操作',
      },
      {
        action: { messageId: 'msg-missing', chatId: CHAT_ID, openId: 'ou_abc', action: 'approve' },
        expected: '该卡片已失效，请回 Web 查看',
      },
      {
        action: { messageId: 'msg-1', chatId: CHAT_ID, openId: '  ', action: 'approve' },
        expected: '无法识别操作人，请回 Web 查看',
      },
    ]
    for (const entry of cases) {
      const toast = await handler.handle(entry.action)
      expect(toast.type).toBe('warning')
      expect(toast.content).toBe(entry.expected)
    }
    expect(runtime.workitem_get({ id: item.id }).state).toBe('in_review')
    expect(listGateDecisions(db, item.id)).toEqual([])
    expect(wakes).toEqual([])
  })

  it('打回后重新提交：发新卡（换 message_id、清 closed_at），旧 message_id 的回调失效', async () => {
    const item = await createInReview()
    const poller = makePoller()
    await poller.tick()
    const handler = makeHandler()
    await handler.handle({
      messageId: 'msg-1',
      chatId: CHAT_ID,
      openId: 'ou_abc123',
      action: 'reject',
      form: { reason: '补测试' },
    })
    await poller.tick()
    expect(readImCard(db, item.id)?.closed_at).not.toBeNull()

    clockMs += 5_000
    await runtime.workitem_submit({
      id: item.id,
      output_content: '补了测试',
      outputs: [{ id: 'out-2', title: '报告.md', kind: 'report', path: 'outputs/report.md' }],
    })
    const reopened = await poller.tick()
    expect(reopened.sent).toEqual([item.id])
    expect(sentCards).toHaveLength(2)
    const row = readImCard(db, item.id)
    expect(row?.message_id).toBe('msg-2')
    expect(row?.closed_at).toBeNull()
    // 新卡正文带上次打回原因
    expect(findMarkdownContent(parseCard(sentCards[1]?.card ?? ''))).toContain('上次打回：补测试')

    // 旧卡片（message_id 已被替换）再来回调：找不到卡片
    const stale = await handler.handle({
      messageId: 'msg-1',
      chatId: CHAT_ID,
      openId: 'ou_abc123',
      action: 'approve',
    })
    expect(stale).toEqual({ type: 'warning', content: '该卡片已失效，请回 Web 查看' })
    expect(runtime.workitem_get({ id: item.id }).state).toBe('in_review')
  })
})
