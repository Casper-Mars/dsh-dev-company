/**
 * Web 数据通道的宿主半（`src/web/data-service.ts` / `channel.ts` / `src/shared/web-rpc.ts`）：
 * 十六个方法名（方案 §4.8）在真实 store / runtime / 审核决定器上的行为，以及它们包成宿主
 * **通用 Connection RPC 通道**的 handler 之后的结果映射（方案 §4.1 的 Leader 裁定，2026-12-21）。
 *
 * 对应卡片行为清单：
 * ① 读写走的是既有公开入口：WorkItem 写排 runtime 的串行队列、落 `writeWorkitem`；产品 / 项目走
 *   `writeProduct` / `writeProject` 的工具实例；审核决定走注入的 `reviewDecider.decide`（同一个实例）；
 * ② 写操作 actor 固定 `human:web`：`workitems.create` 的 `from`、`reviews.decide` 的 `decided_by`
 *   都由宿主写死，客户端传进来的 actor 一律不看（`gate_decisions.decided_by` 与 `workitems.from` 断言）；
 * ③ 带字节的两个写操作：`workitems.create` 的 `input_files`（字节落在 `<filesDir>/<workitem_id>/`、
 *   元数据随工单落库）与 `workitems.submit` 的 `output_files`（经 `files.upload` 处理器）；
 * ④ `reviews.list` 的两个派生区块：待审核（requires_review 且 in_review）、待我处理（to=human:web 且 queued/working）；
 * ⑤ 通道层：handler 的成功 / 领域失败（code + details.field）/ 未知方法 / 取消 / 非领域错误的内部文案；
 *    通道名 `/dev-company` 由 `rpc.handle` 注册（不再有自造 Fetch 信封层）。
 *
 * 返工（评审 minor）另钉三条：`limit` 走领域层 `validateLimit`（正整数）、`files.*` 也过 `argsObject`、
 * `workitems.submit` 先预检再落盘（状态门 / 承接方式门没过时不写输出文件，不留半截）。
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkItem } from '../src/domain/workitem.js'
import { FileError, createLocalFileService } from '../src/files/file-service.js'
import { createReviewDecider, type ReviewDecider } from '../src/runtime/review.js'
import { createWorkitemRuntime, type WorkitemRuntime } from '../src/runtime/workitem-runtime.js'
import { listGateDecisions } from '../src/store/gate-decision-rows.js'
import { openStoreAndMigrate } from '../src/store/migrate.js'
import {
  WEB_RPC_CHANNEL,
  createDevCompanyRpcHandler,
  registerDevCompanyWebChannel,
  toRpcFailure,
} from '../src/web/channel.js'
import * as dataServiceModule from '../src/web/data-service.js'
import {
  WEB_ACTOR,
  WEB_DATA_METHODS,
  createDevCompanyDataService,
  type DevCompanyDataService,
} from '../src/web/data-service.js'

const NOW = '2026-01-01T00:00:00.000Z'

let dir: string
let filesDir: string
let db: DatabaseSync
let clockMs: number
let workitemIdSeq: number
let fileIdSeq: number
let runtime: WorkitemRuntime
let decider: ReviewDecider
let service: DevCompanyDataService

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'dev-company-web-data-'))
  filesDir = path.join(dir, 'files')
  db = openStoreAndMigrate(path.join(dir, 'store.db'))
  clockMs = Date.parse(NOW)
  workitemIdSeq = 0
  fileIdSeq = 0
  runtime = createWorkitemRuntime({
    db,
    from: 'agent:dev',
    now: () => new Date(clockMs),
    nextId: () => 'w' + ++workitemIdSeq,
  })
  decider = createReviewDecider({ db, runtime, now: () => new Date(clockMs) })
  service = createDevCompanyDataService({
    db,
    runtime,
    reviewDecider: decider,
    files: createLocalFileService({ filesDir }),
    now: () => new Date(clockMs),
    nextWorkitemId: () => 'w' + ++workitemIdSeq,
    nextFileId: () => 'f' + ++fileIdSeq,
  })
})

afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

function seedProduct(productId = 'prod-1'): void {
  db.prepare(
    'INSERT INTO products (product_id, name, git_url, create_time, update_time) VALUES (?, ?, ?, ?, ?)',
  ).run(productId, '研发公司', 'https://example.com/dev-company.git', NOW, NOW)
}

function seedProject(projectId = 'prod-1-1', productId = 'prod-1'): void {
  db.prepare(
    'INSERT INTO projects (project_id, product_id, seq_no, name, status, create_time, update_time) VALUES (?, ?, ?, ?, ?, ?, ?)',
  ).run(projectId, productId, 1, '首个项目', 'open', NOW, NOW)
}

function tick(): void {
  clockMs += 1000
}

async function createWorkitem(overrides: Record<string, unknown> = {}): Promise<WorkItem> {
  tick()
  return (await service.call('workitems.create', {
    project_id: 'prod-1-1',
    title: '写文档',
    input_content: '## 背景\n做完就行',
    to: 'dev',
    ...overrides,
  })) as WorkItem
}

/** 把工单推到 `in_review`：人承接的工单直接提交即可（提交后由审核决定器接管）。 */
async function moveToInReview(workitem: WorkItem): Promise<WorkItem> {
  tick()
  return (await service.call('workitems.submit', {
    id: workitem.id,
    output_content: '已交付',
  })) as WorkItem
}

/** 手工把工单的状态写成 `target`（只给「审核决定」「收件箱」等用例造前置状态用）。 */
function setState(workitemId: string, state: string): void {
  db.prepare('UPDATE workitems SET state = ? WHERE id = ?').run(state, workitemId)
}

describe('方法清单', () => {
  it('十六个方法名与方案 §4.8 一致', () => {
    expect(WEB_DATA_METHODS).toHaveLength(16)
    expect([...service.methods].sort()).toEqual([...WEB_DATA_METHODS].sort())
  })

  it('未知方法报可读错误（field = method），不抛 TypeError', async () => {
    await expect(service.call('products.delete', {})).rejects.toThrow(/未知方法/)
  })

  it('入参不是对象也给出可读错误', async () => {
    await expect(service.call('products.create', 'not-an-object')).rejects.toThrow(/必须是对象/)
  })
})

describe('产品 / 项目', () => {
  it('products.create → products.list，projects.create → projects.list → projects.close', async () => {
    const product = (await service.call('products.create', {
      product_id: 'devkit',
      name: '研发套件',
      git_url: 'https://example.com/devkit.git',
      description: '说明',
      license: 'Apache-2.0',
    })) as Record<string, unknown>
    expect(product.product_id).toBe('devkit')
    expect(product.license).toBe('Apache-2.0')

    const listed = (await service.call('products.list', {})) as Array<Record<string, unknown>>
    expect(listed.map((item) => item.product_id)).toEqual(['devkit'])

    const project = (await service.call('projects.create', {
      product_id: 'devkit',
      name: '第一个项目',
      context_md: '# 上下文',
    })) as Record<string, unknown>
    expect(project.project_id).toBe('devkit-1')
    expect(project.seq_no).toBe(1)
    expect(project.status).toBe('open')

    const projects = (await service.call('projects.list', { product_id: 'devkit' })) as Array<
      Record<string, unknown>
    >
    expect(projects.map((item) => item.project_id)).toEqual(['devkit-1'])

    const closed = (await service.call('projects.close', { project_id: 'devkit-1' })) as Record<
      string,
      unknown
    >
    expect(closed.status).toBe('closed')
    expect(closed.closed_at).toBe(new Date(clockMs).toISOString())

    const filtered = (await service.call('projects.list', {
      product_id: 'devkit',
      status: 'open',
    })) as unknown[]
    expect(filtered).toEqual([])
  })

  it('product_id 格式不合法被拒（方案 §4.2 的正则）', async () => {
    await expect(
      service.call('products.create', { product_id: '1bad', name: 'x', git_url: 'https://e.com/x.git' }),
    ).rejects.toThrow(/product_id/)
  })

  it('项目不存在时 projects.list 给空数组（不报错）', async () => {
    seedProduct()
    expect(await service.call('projects.list', { product_id: 'nope' })).toEqual([])
  })
})

describe('WorkItem：创建 / 读 / 改 / 提交 / 取消', () => {
  beforeEach(() => {
    seedProduct()
    seedProject()
  })

  it('workitems.create 的 from 固定 human:web（runtime 的 from=agent:dev 不生效）', async () => {
    const created = await createWorkitem({ to: 'dev' })
    expect(created.from).toBe(WEB_ACTOR)
    expect(created.from).not.toBe('agent:dev')
    expect(created.state).toBe('queued')
    expect(created.requires_review).toBe(true)
    expect(created.blocked_by).toEqual([])
  })

  it('workitems.list 按 project 过滤；workitems.get 读回同一张', async () => {
    const created = await createWorkitem()
    await createWorkitem({ title: '第二张' })
    const listed = (await service.call('workitems.list', { project_id: 'prod-1-1' })) as WorkItem[]
    expect(listed.map((item) => item.title)).toEqual(['写文档', '第二张'])
    const fetched = (await service.call('workitems.get', { id: created.id })) as WorkItem
    expect(fetched).toEqual(created)
    await expect(service.call('workitems.get', { id: 'w-nope' })).rejects.toThrow(/不存在/)
  })

  it('workitems.update 改 blocked_by；成环被拒', async () => {
    const first = await createWorkitem({ title: '前置' })
    const second = await createWorkitem({ title: '后继' })
    const updated = (await service.call('workitems.update', {
      id: second.id,
      blocked_by: [first.id],
    })) as WorkItem
    expect(updated.blocked_by).toEqual([first.id])
    await expect(
      service.call('workitems.update', { id: first.id, blocked_by: [second.id] }),
    ).rejects.toThrow(/环|cycle/)
  })

  it('workitems.create 拒绝不存在的 project_id（错误含字段名）', async () => {
    await expect(
      service.call('workitems.create', {
        project_id: 'nope',
        title: 't',
        input_content: 'c',
        to: 'dev',
      }),
    ).rejects.toThrow(/project_id/)
  })

  it('workitems.submit（人承接，免审）→ done；workitems.cancel 只允许 queued / working', async () => {
    const created = await createWorkitem({ to: WEB_ACTOR, requires_review: false })
    tick()
    const submitted = (await service.call('workitems.submit', {
      id: created.id,
      output_content: '交付内容',
    })) as WorkItem
    expect(submitted.state).toBe('done')
    expect(submitted.output_content).toBe('交付内容')
    tick()
    await expect(service.call('workitems.cancel', { id: created.id })).rejects.toThrow(/不能取消|cancelled/)

    const another = await createWorkitem({ title: '要取消的' })
    tick()
    const cancelled = (await service.call('workitems.cancel', {
      id: another.id,
      reason: '不做了',
    })) as WorkItem
    expect(cancelled.state).toBe('cancelled')
    expect(cancelled.reason).toBe('不做了')
  })
})

describe('带字节的写操作', () => {
  beforeEach(() => {
    seedProduct()
    seedProject()
  })

  it('workitems.create 的 input_files：字节落到 <filesDir>/<workitem_id>/，元数据随工单落库', async () => {
    const created = await createWorkitem({
      input_files: [
        { path: 'brief.md', content_base64: Buffer.from('# 需求').toString('base64') },
        { path: 'notes/plan.txt', content_base64: Buffer.from('计划').toString('base64'), title: '计划书' },
      ],
    })
    expect(created.inputs).toEqual([
      { id: 'f1', title: 'brief.md', kind: 'md', path: 'brief.md' },
      { id: 'f2', title: '计划书', kind: 'txt', path: 'notes/plan.txt' },
    ])
    const briefPath = path.join(filesDir, created.id, 'brief.md')
    expect(existsSync(briefPath)).toBe(true)
    expect(readFileSync(briefPath, 'utf8')).toBe('# 需求')
    // 元数据随工单落在库里（读回同一份）
    const fetched = (await service.call('workitems.get', { id: created.id })) as WorkItem
    expect(fetched.inputs).toEqual(created.inputs)
  })

  it('input_files 的 base64 / 路径不合法时整体拒，且不建工单（不留坏行）', async () => {
    const before = (await service.call('workitems.list', { project_id: 'prod-1-1' })) as WorkItem[]
    expect(before).toEqual([])
    await expect(
      createWorkitem({
        title: '坏文件',
        input_files: [{ path: '../escape.md', content_base64: 'eA==' }],
      }),
    ).rejects.toBeInstanceOf(FileError)
    await expect(
      createWorkitem({ title: '坏 base64', input_files: [{ path: 'a.md', content_base64: 'not base64!' }] }),
    ).rejects.toThrow(/base64/)
    const after = (await service.call('workitems.list', { project_id: 'prod-1-1' })) as WorkItem[]
    expect(after).toEqual([])
  })

  it('workitems.submit 的 output_files：字节落盘、元数据随提交落库（input/outputs 都可读）', async () => {
    const created = await createWorkitem({ to: WEB_ACTOR, title: '带输出的交付' })
    tick()
    const submitted = (await service.call('workitems.submit', {
      id: created.id,
      output_content: '交付说明',
      output_files: [
        { path: 'report.md', content_base64: Buffer.from('结论').toString('base64') },
      ],
    })) as WorkItem
    expect(submitted.state).toBe('in_review')
    expect(submitted.outputs).toEqual([
      { id: 'f1', title: 'report.md', kind: 'md', path: 'report.md' },
    ])
    expect(readFileSync(path.join(filesDir, created.id, 'report.md'), 'utf8')).toBe('结论')
    const readBack = (await service.call('files.read', {
      workitem_id: created.id,
      id: 'f1',
    })) as Record<string, unknown>
    expect(readBack.content_base64).toBe(Buffer.from('结论').toString('base64'))
  })

  it('files.list / files.upload / files.read 三个处理器都通', async () => {
    const created = await createWorkitem()
    const uploaded = (await service.call('files.upload', {
      workitem_id: created.id,
      path: 'data.json',
      content_base64: Buffer.from('{"a":1}').toString('base64'),
    })) as Record<string, unknown>
    expect(uploaded.kind).toBe('json')
    expect(uploaded.title).toBe('data.json')
    // files.list / files.read 只认工单 inputs / outputs 元数据里的文件：上传拿到的是元数据，
    // 放进工单之后才列得出来、读得回来
    expect(await service.call('files.list', { workitem_id: created.id })).toEqual([])
    await expect(
      service.call('files.read', { workitem_id: created.id, id: uploaded.id }),
    ).rejects.toThrow(/没有文件/)
    tick()
    const attached = (await service.call('workitems.update', {
      id: created.id,
      inputs: [{ id: uploaded.id, title: 'data.json', kind: 'json', path: 'data.json' }],
    })) as WorkItem
    expect(attached.inputs).toHaveLength(1)
    const listing = (await service.call('files.list', { workitem_id: created.id })) as Array<
      Record<string, unknown>
    >
    expect(listing).toEqual([
      { id: uploaded.id, title: 'data.json', kind: 'json', path: 'data.json', size: 7 },
    ])
    const read = (await service.call('files.read', {
      workitem_id: created.id,
      id: uploaded.id,
    })) as Record<string, unknown>
    expect(Buffer.from(String(read.content_base64), 'base64').toString('utf8')).toBe('{"a":1}')
  })
})

describe('审核决定与收件箱', () => {
  beforeEach(() => {
    seedProduct()
    seedProject()
  })

  it('reviews.list 的两个派生区块：待审核（requires_review 且 in_review）与待我处理（to=human:web 且 queued/working）', async () => {
    const awaiting = await createWorkitem({ to: WEB_ACTOR, title: '等我审' })
    await moveToInReview(awaiting)
    const noReview = await createWorkitem({ to: WEB_ACTOR, requires_review: false, title: '免审的' })
    await moveToInReview(noReview)
    const mine = await createWorkitem({ to: WEB_ACTOR, title: '等我来做' })
    // agent 承接的工单从 queued 不能提交（提交路径只对人承接开），这里直接把状态写成 working
    const agentOwned = await createWorkitem({ to: 'dev', title: '等 agent 做' })
    setState(agentOwned.id, 'working')

    const inbox = (await service.call('reviews.list', {})) as {
      await_review: WorkItem[]
      to_me: WorkItem[]
    }
    expect(inbox.await_review.map((item) => item.id)).toEqual([awaiting.id])
    expect(inbox.to_me.map((item) => item.id)).toEqual([mine.id])
  })

  it('reviews.decide 通过走同一个 decide：工单 done、gate_decisions 记 human:web', async () => {
    const workitem = await createWorkitem({ to: WEB_ACTOR, title: '等审的' })
    await moveToInReview(workitem)
    tick()
    const decided = (await service.call('reviews.decide', {
      workitem_id: workitem.id,
      decision: 'approve',
      decided_by: 'agent:spoofed',
    })) as WorkItem
    expect(decided.state).toBe('done')
    expect(decided.reason).toBeNull()
    const gates = listGateDecisions(db, workitem.id)
    expect(gates).toHaveLength(1)
    expect(gates[0]).toMatchObject({
      workitem_id: workitem.id,
      decision: 'approve',
      decided_by: WEB_ACTOR,
      reason: null,
    })
  })

  it('reviews.decide 驳回写 reason（必填）；缺 reason 被拒且不落库', async () => {
    const workitem = await createWorkitem({ to: WEB_ACTOR, title: '要打回的' })
    await moveToInReview(workitem)
    await expect(
      service.call('reviews.decide', { workitem_id: workitem.id, decision: 'reject' }),
    ).rejects.toThrow(/reason/)
    expect(listGateDecisions(db, workitem.id)).toEqual([])
    tick()
    const rejected = (await service.call('reviews.decide', {
      workitem_id: workitem.id,
      decision: 'reject',
      reason: ' 还差验收标准 ',
    })) as WorkItem
    expect(rejected.state).toBe('queued')
    expect(rejected.reason).toBe('还差验收标准')
    expect(listGateDecisions(db, workitem.id)[0]).toMatchObject({
      workitem_id: workitem.id,
      decision: 'reject',
      decided_by: WEB_ACTOR,
      reason: '还差验收标准',
    })
  })

  it('reviews.decide 的 decision 只接受 approve / reject', async () => {
    await expect(
      service.call('reviews.decide', { workitem_id: 'w1', decision: 'maybe' }),
    ).rejects.toThrow(/decision/)
  })
})

/** 宿主给浏览器 / API 的 peer 都是 owner：`PeerScope.principal.kind === 'owner'`。 */
const OWNER_PEER = { principal: { kind: 'owner' } }

describe('通道结果映射（channel.ts）', () => {
  function channelHandler(target: DevCompanyDataService) {
    return createDevCompanyRpcHandler(target)
  }
  function liveSignal(): AbortSignal {
    return new AbortController().signal
  }

  it('成功回 { ok: true, value }；领域失败回 { ok: false, error: { code, message, details.field } }', async () => {
    seedProduct()
    seedProject()
    const handler = channelHandler(service)
    const ok = await handler('products.list', {}, liveSignal(), OWNER_PEER)
    expect(ok.ok).toBe(true)
    if (!ok.ok) throw new Error('应当成功')
    expect((ok.value as Array<{ product_id: string }>).map((item) => item.product_id)).toEqual(['prod-1'])

    const failed = await handler('workitems.get', { id: 'w-nope' }, liveSignal(), OWNER_PEER)
    expect(failed.ok).toBe(false)
    if (failed.ok) throw new Error('应当失败')
    expect(failed.error.code).toBe('not_found')
    expect(failed.error.message).toContain('w-nope')
    expect(failed.error.details).toEqual({ field: 'id' })
  })

  it('args 可省略；未知方法回 invalid_argument（details.field = method）', async () => {
    const handler = channelHandler(service)
    const result = await handler('nope', undefined, liveSignal(), OWNER_PEER)
    expect(result.ok).toBe(false)
    if (result.ok) throw new Error('应当失败')
    expect(result.error.code).toBe('invalid_argument')
    expect(result.error.details).toEqual({ field: 'method' })
    expect(result.error.message).toContain('未知方法')
  })

  it('peer 不是 owner（含缺 peer / peer 形状不对）：回 forbidden、不调用数据服务', async () => {
    const callSpy = vi.fn(async () => [])
    const stub = { methods: ['products.list'], call: callSpy } as unknown as DevCompanyDataService
    const handler = createDevCompanyRpcHandler(stub)
    for (const peer of [
      { principal: { kind: 'api-client' } },
      { principal: { kind: 'guest' } },
      { principal: 'owner' },
      {},
      null,
      undefined,
    ]) {
      const result = await handler('products.list', {}, liveSignal(), peer)
      expect(result.ok).toBe(false)
      if (result.ok) throw new Error('应当拒绝')
      expect(result.error.code).toBe('forbidden')
      expect(result.error.message).toContain('owner')
      expect(result.error.details).toEqual({})
    }
    expect(callSpy).not.toHaveBeenCalled()
    // 对照：owner peer 才放行
    const allowed = await handler('products.list', {}, liveSignal(), OWNER_PEER)
    expect(allowed).toEqual({ ok: true, value: [] })
    expect(callSpy).toHaveBeenCalledTimes(1)
  })

  it('signal 已中止：回 aborted，不调用数据服务', async () => {
    const callSpy = vi.fn(async () => [])
    const stub = { methods: ['products.list'], call: callSpy } as unknown as DevCompanyDataService
    const controller = new AbortController()
    controller.abort()
    const result = await createDevCompanyRpcHandler(stub)('products.list', {}, controller.signal, OWNER_PEER)
    expect(result.ok).toBe(false)
    expect(result).toEqual({
      ok: false,
      error: { code: 'aborted', message: '请求已取消（products.list）', details: {} },
    })
    expect(callSpy).not.toHaveBeenCalled()
  })

  it('非领域错误折 internal + 固定文案（细节只落 warn，不把绝对路径 / 内部消息回给浏览器）', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      const broken = {
        methods: ['products.list'],
        call: async () => {
          throw new Error('ENOENT: no such file /home/secret/store.db')
        },
      } as unknown as DevCompanyDataService
      const result = await createDevCompanyRpcHandler(broken)('products.list', {}, liveSignal(), OWNER_PEER)
      expect(result).toEqual({
        ok: false,
        error: { code: 'internal', message: '内部错误：请求未完成', details: {} },
      })
      expect(JSON.stringify(result)).not.toContain('/home/secret')
      expect(warn).toHaveBeenCalledTimes(1)
      // toRpcFailure 本身：null / 字符串这类非对象也折 internal，不透传原值
      expect(toRpcFailure(null)).toEqual({
        ok: false,
        error: { code: 'internal', message: '内部错误：请求未完成', details: {} },
      })
    } finally {
      warn.mockRestore()
    }
  })
})

describe('通道注册（channel.ts）', () => {
  interface HandledChannel {
    channel: string
    handler: (endpoint: string, payload: unknown, signal: AbortSignal, peer: unknown) => Promise<unknown>
  }

  function fakeHost(withInject: boolean): {
    ctx: {
      connection: { rpc: { handle: (channel: string, handler: HandledChannel['handler']) => () => void } }
      inject?: unknown
    }
    handled: HandledChannel[]
  } {
    const handled: HandledChannel[] = []
    const connection = {
      rpc: {
        handle: (channel: string, handler: HandledChannel['handler']): (() => void) => {
          handled.push({ channel, handler })
          return () => undefined
        },
      },
    }
    const ctx: {
      connection: { rpc: { handle: (channel: string, handler: HandledChannel['handler']) => () => void } }
      inject?: unknown
    } = { connection }
    if (withInject) {
      ctx.inject = (
        names: readonly string[],
        callback: (scope: {
          effect: (fn: () => unknown, label?: string) => unknown
          connection: typeof connection
        }) => void,
      ): void => {
        expect(names).toEqual(['connection'])
        callback({ effect: (fn: () => unknown) => fn(), connection })
      }
    }
    return { ctx, handled }
  }

  it('走 ctx.inject([connection])：注册 /dev-company 一个 channel，handler 能查到数据', async () => {
    seedProduct()
    seedProject()
    const { ctx, handled } = fakeHost(true)
    const channel = registerDevCompanyWebChannel(ctx as never, {
      db,
      runtime,
      reviewDecider: decider,
      files: createLocalFileService({ filesDir }),
      now: () => new Date(clockMs),
    })
    expect(channel.channel).toBe(WEB_RPC_CHANNEL)
    expect(WEB_RPC_CHANNEL).toBe('/dev-company')
    expect(handled).toHaveLength(1)
    expect(handled[0]?.channel).toBe('/dev-company')
    const result = (await handled[0]?.handler('products.list', {}, new AbortController().signal, OWNER_PEER)) as {
      ok: boolean
      value: Array<{ product_id: string }>
    }
    expect(result.ok).toBe(true)
    expect(result.value.map((item) => item.product_id)).toEqual(['prod-1'])
  })

  it('没有 inject 的宿主（已就绪的 connection）也注册；两者都没有时静默跳过', () => {
    const withConnection = fakeHost(false)
    registerDevCompanyWebChannel(withConnection.ctx as never, {
      db,
      runtime,
      reviewDecider: decider,
      files: createLocalFileService({ filesDir }),
    })
    expect(withConnection.handled).toHaveLength(1)

    const bare: { inject?: unknown } = {}
    expect(() =>
      registerDevCompanyWebChannel(bare as never, {
        db,
        runtime,
        reviewDecider: decider,
        files: createLocalFileService({ filesDir }),
      }),
    ).not.toThrow()
  })

  it('spy：注册只发生一次（同一次 apply 不重复注册 channel）', () => {
    const spy = vi.fn()
    const handled: HandledChannel[] = []
    const connection = {
      rpc: {
        handle: (channel: string, handler: HandledChannel['handler']): (() => void) => {
          spy(channel)
          handled.push({ channel, handler })
          return () => undefined
        },
      },
    }
    const ctx2 = {
      inject: (
        names: readonly string[],
        callback: (scope: { effect: (fn: () => unknown) => unknown; connection: typeof connection }) => void,
      ): void => {
        expect(names).toEqual(['connection'])
        callback({ effect: (fn: () => unknown) => fn(), connection })
      },
    }
    registerDevCompanyWebChannel(ctx2 as never, {
      db,
      runtime,
      reviewDecider: decider,
      files: createLocalFileService({ filesDir }),
    })
    expect(spy).toHaveBeenCalledTimes(1)
    expect(spy).toHaveBeenCalledWith('/dev-company')
    expect(handled).toHaveLength(1)
  })
})

describe('返工（评审 minor）', () => {
  it('workitems.list 的 limit 走领域层 validateLimit：非正整数（0 / 负数 / 小数 / 字符串）都按 invalid_argument 拒', async () => {
    seedProduct()
    seedProject()
    await createWorkitem({ title: '第一条' })
    await createWorkitem({ title: '第二条' })
    for (const bad of [0, -1, 1.5, '3']) {
      await expect(service.call('workitems.list', { limit: bad })).rejects.toMatchObject({
        code: 'invalid_argument',
        field: 'limit',
      })
    }
    const limited = (await service.call('workitems.list', { limit: 1 })) as WorkItem[]
    expect(limited).toHaveLength(1)
  })

  it('files.list / files.read / files.upload 的入参也过 argsObject（数组 / 标量按 invalid_argument 拒）', async () => {
    for (const method of ['files.list', 'files.read', 'files.upload']) {
      await expect(service.call(method, ['not', 'an', 'object'])).rejects.toMatchObject({
        code: 'invalid_argument',
      })
      await expect(service.call(method, 'scalar')).rejects.toMatchObject({ code: 'invalid_argument' })
    }
    seedProduct()
    seedProject()
    const workitem = await createWorkitem({ title: '带一次 files.list' })
    await expect(service.call('files.list', { workitem_id: workitem.id })).resolves.toEqual([])
  })

  it('workitems.submit 先预检：承接方式门没过（agent 工单没带 lease_id）时**不写**输出文件，不留半截', async () => {
    seedProduct()
    seedProject()
    const workitem = await createWorkitem({ to: 'dev', title: 'agent 承接' })
    setState(workitem.id, 'working')
    await expect(
      service.call('workitems.submit', {
        id: workitem.id,
        output_content: '不该写进去',
        output_files: [{ path: 'out/a.txt', content_base64: 'aGk=' }],
      }),
    ).rejects.toMatchObject({ code: 'invalid_argument', field: 'lease_id' })
    expect(existsSync(path.join(filesDir, workitem.id))).toBe(false)
    expect(await service.call('files.list', { workitem_id: workitem.id })).toEqual([])
  })

  it('workitems.submit 先预检：状态门没过（终态）时也不写输出文件，工单保持原样', async () => {
    seedProduct()
    seedProject()
    const workitem = await createWorkitem({ to: WEB_ACTOR, title: '人承接' })
    setState(workitem.id, 'done')
    await expect(
      service.call('workitems.submit', {
        id: workitem.id,
        output_content: '不该写进去',
        output_files: [{ path: 'out/b.txt', content_base64: 'aGk=' }],
      }),
    ).rejects.toMatchObject({ code: 'invalid_transition' })
    expect(existsSync(path.join(filesDir, workitem.id))).toBe(false)
    const reread = (await service.call('workitems.get', { id: workitem.id })) as WorkItem
    expect(reread.state).toBe('done')
    expect(reread.output_content).toBe('')
    // 正常路径（人承接 queued + 带输出文件）照常提交并落文件
    const okItem = await createWorkitem({ to: WEB_ACTOR, title: '人承接可提交' })
    const submitted = (await service.call('workitems.submit', {
      id: okItem.id,
      output_content: '已交付',
      output_files: [{ path: 'out/c.txt', content_base64: 'aGk=' }],
    })) as WorkItem
    expect(submitted.state).toBe('in_review')
    expect(submitted.outputs.map((file) => file.path)).toEqual(['out/c.txt'])
    expect(existsSync(path.join(filesDir, okItem.id, 'out', 'c.txt'))).toBe(true)
  })

  it('状态清单只有领域层一处：isWorkitemStateLiteral 已从 data-service 删掉', () => {
    expect('isWorkitemStateLiteral' in dataServiceModule).toBe(false)
  })
})
