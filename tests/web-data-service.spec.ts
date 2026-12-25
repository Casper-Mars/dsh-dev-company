/**
 * Web 数据通道的宿主半（`src/web/data-service.ts` / `src/web/typert-service.ts`）：
 * 十六个方法名（方案 §4.8）在真实 store / runtime / 审核决定器上的行为，以及它们包成
 * **Typert Remote 服务**（官方 `@Remote` / `TypertRemoteService`，方案 §4.1）之后的绑定、委派与错误映射。
 *
 * 对应卡片行为清单：
 * ① 读写走的是既有公开入口：WorkItem 写排 runtime 的串行队列、落 `writeWorkitem`；产品 / 项目走
 *   `writeProduct` / `writeProject` 的工具实例；审核决定走注入的 `reviewDecider.decide`（同一个实例）；
 * ② 写操作 actor 固定 `human:web`：`workitems.create` 的 `from`、`reviews.decide` 的 `decided_by`
 *   都由宿主写死，客户端传进来的 actor 一律不看（`gate_decisions.decided_by` 与 `workitems.from` 断言）；
 * ③ 带字节的两个写操作：`workitems.create` 的 `input_files`（字节落在 `<filesDir>/<workitem_id>/`、
 *   元数据随工单落库）与 `workitems.submit` 的 `output_files`（经 `files.upload` 处理器）；
 * ④ `reviews.list` 的两个派生区块：待审核（requires_review 且 in_review）、待我处理（to=human:web 且 queued/working）；
 * ⑤ 通道层：`DevCompanyRemoteService` 按 `ctx.plugin(Class, deps)` 挂上 Cordis（服务 key `devCompanyRemote`、
 *    namespace `devCompany`）、十六个方法都有 `@Remote`；领域错误折成 `RemoteError`（`dev-company/<code>` +
 *    `details.field`）、非领域错误折 `gateway/internal` 固定文案；私有 channel / 手写信封已删。
 *
 * 返工（评审 minor）另钉三条：`limit` 走领域层 `validateLimit`（正整数）、`files.*` 也过 `argsObject`、
 * `workitems.submit` 先预检再落盘（状态门 / 承接方式门没过时不写输出文件，不留半截）。
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { RemoteError, remoteErrorOf, remoteMethods } from '@deepseek-ai/dsh-typert-protocol'
import type { WorkItem } from '../src/domain/workitem.js'
import { FileError, createLocalFileService } from '../src/files/file-service.js'
import { createReviewDecider, type ReviewDecider } from '../src/runtime/review.js'
import { createWorkitemRuntime, type WorkitemRuntime } from '../src/runtime/workitem-runtime.js'
import { listGateDecisions } from '../src/store/gate-decision-rows.js'
import { openStoreAndMigrate } from '../src/store/migrate.js'
import * as dataServiceModule from '../src/web/data-service.js'
import {
  WEB_ACTOR,
  WEB_DATA_METHODS,
  createDevCompanyDataService,
  type DevCompanyDataService,
  type DevCompanyDataServiceDeps,
} from '../src/web/data-service.js'
import {
  DEV_COMPANY_REMOTE_NAMESPACE,
  DEV_COMPANY_REMOTE_KEY,
  DevCompanyRemoteService,
} from '../src/web/typert-service.js'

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
/** 用例里挂过的 Cordis Context（Remote 服务挂载用），收尾统一 dispose。 */
let mountedContexts: Context[]

beforeEach(() => {
  mountedContexts = []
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

afterEach(async () => {
  for (const ctx of mountedContexts) await ctx.fiber.dispose()
  mountedContexts = []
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

/** 挂一个标准 Cordis Context，把 Remote 服务按 dev09 的接法挂上去（`ctx.plugin(Class, deps)`）。 */
async function mountRemoteService(
  overrides: Partial<DevCompanyDataServiceDeps> = {},
): Promise<{ ctx: Context; service: DevCompanyRemoteService }> {
  const ctx = new Context()
  mountedContexts.push(ctx)
  ctx.plugin(DevCompanyRemoteService, {
    db,
    runtime,
    reviewDecider: decider,
    files: createLocalFileService({ filesDir }),
    now: () => new Date(clockMs),
    nextWorkitemId: () => 'w' + ++workitemIdSeq,
    nextFileId: () => 'f' + ++fileIdSeq,
    ...overrides,
  } as never)
  await ctx.start?.()
  return { ctx, service: ctx.devCompanyRemote }
}

describe('Typert Remote 服务（typert-service.ts）', () => {
  it('构造绑定：服务 key devCompanyRemote、namespace devCompany；十六个 @Remote 方法标注齐全', async () => {
    const { service } = await mountRemoteService()
    expect(service.typertRemote.serviceKey).toBe(DEV_COMPANY_REMOTE_KEY)
    expect(service.typertRemote.serviceKey).toBe('devCompanyRemote')
    expect(service.typertRemote.namespace).toBe(DEV_COMPANY_REMOTE_NAMESPACE)
    expect(service.typertRemote.namespace).toBe('devCompany')
    const markers = remoteMethods(service)
      .map((marker) => marker.method)
      .sort()
    expect(markers).toEqual([
      'cancelWorkitem',
      'closeProject',
      'createProduct',
      'createProject',
      'createWorkitem',
      'decideReview',
      'getWorkitem',
      'listFiles',
      'listInbox',
      'listProducts',
      'listProjects',
      'listWorkitems',
      'readFile',
      'submitWorkitem',
      'updateWorkitem',
      'uploadFile',
    ])
    expect(markers).toHaveLength(16)
    // 源码里就是十六个 @Remote 标注（生成器按它们生成描述符）
    const source = readFileSync(fileURLToPath(new URL('../src/web/typert-service.ts', import.meta.url)), 'utf8')
    expect(source.match(/^\s*@Remote$/gm) ?? []).toHaveLength(16)
  })

  it('产品 / 项目：createProduct / listProducts / createProject / listProjects(过滤) / closeProject', async () => {
    const { service } = await mountRemoteService()
    const product = await service.createProduct({
      product_id: 'prod-9',
      name: '产品九',
      git_url: 'https://example.com/p9.git',
    })
    expect(product.product_id).toBe('prod-9')
    expect((await service.listProducts()).map((item) => item.product_id)).toEqual(['prod-9'])
    const project = await service.createProject({ product_id: 'prod-9', name: '项目一' })
    expect(project.project_id).toBe('prod-9-1')
    expect((await service.listProjects({ product_id: 'prod-9' })).map((item) => item.project_id)).toEqual([
      'prod-9-1',
    ])
    expect(await service.listProjects({ product_id: 'prod-9', status: 'closed' })).toEqual([])
    const closed = await service.closeProject('prod-9-1')
    expect(closed.status).toBe('closed')
    expect((await service.listProjects({ product_id: 'prod-9', status: 'closed' })).length).toBe(1)
  })

  it('WorkItem：create / list / get / update / submit / cancel 各自委到数据服务（from 仍固定 human:web）', async () => {
    seedProduct()
    seedProject()
    const { service } = await mountRemoteService()
    const created = await service.createWorkitem({
      project_id: 'prod-1-1',
      title: '写文档',
      input_content: '## 背景\n做完就行',
      to: WEB_ACTOR,
      requires_review: false,
    })
    expect(created.from).toBe(WEB_ACTOR)
    expect(created.state).toBe('queued')
    expect((await service.listWorkitems({ project_id: 'prod-1-1' })).map((item) => item.id)).toEqual([
      created.id,
    ])
    expect((await service.getWorkitem(created.id)).title).toBe('写文档')
    expect((await service.updateWorkitem({ id: created.id, title: '改标题' })).title).toBe('改标题')
    const done = await service.submitWorkitem({ id: created.id, output_content: '已交付' })
    expect(done.state).toBe('done')
    expect(done.output_content).toBe('已交付')
    const second = await service.createWorkitem({
      project_id: 'prod-1-1',
      title: '要取消的',
      input_content: '不做了',
      to: 'dev',
    })
    const cancelled = await service.cancelWorkitem({ id: second.id, reason: '不做了' })
    expect(cancelled.state).toBe('cancelled')
    expect(cancelled.reason).toBe('不做了')
  })

  it('收件箱与审核：listInbox 两个区块、decideReview 走同一个 decide（decided_by 固定 human:web）', async () => {
    seedProduct()
    seedProject()
    const { service } = await mountRemoteService()
    const awaiting = await service.createWorkitem({
      project_id: 'prod-1-1',
      title: '等我审的',
      input_content: '内容',
      to: WEB_ACTOR,
      requires_review: true,
    })
    await service.submitWorkitem({ id: awaiting.id, output_content: '交付了' })
    const mine = await service.createWorkitem({
      project_id: 'prod-1-1',
      title: '等我来做的',
      input_content: '内容',
      to: WEB_ACTOR,
    })
    const inbox = await service.listInbox()
    expect(inbox.await_review.map((item) => item.id)).toEqual([awaiting.id])
    expect(inbox.to_me.map((item) => item.id)).toEqual([mine.id])
    const approved = await service.decideReview({ workitem_id: awaiting.id, decision: 'approve' })
    expect(approved.state).toBe('done')
    const decisions = listGateDecisions(db, awaiting.id)
    expect(decisions.at(-1)?.decided_by).toBe(WEB_ACTOR)
    // 驳回 reason 必填（领域校验，折成 dev-company/invalid_argument）
    await expect(
      service.decideReview({ workitem_id: awaiting.id, decision: 'reject' }),
    ).rejects.toMatchObject({ code: 'dev-company/invalid_argument' })
  })

  it('reviews.decide 把 notify_session 透传给 decide（false 跳过通知；非布尔被拒）', async () => {
    seedProduct()
    seedProject()
    const seen: boolean[] = []
    const spyDecider = createReviewDecider({
      db,
      runtime,
      now: () => new Date(clockMs),
      wake: {
        onReviewApproved: (_workitemId, options) => {
          seen.push(options.notify)
        },
      },
    })
    const { service } = await mountRemoteService({ reviewDecider: spyDecider })
    const a = await service.createWorkitem({
      project_id: 'prod-1-1',
      title: '通知参数 false',
      input_content: '内容',
      to: WEB_ACTOR,
      requires_review: true,
    })
    await service.submitWorkitem({ id: a.id, output_content: '交付了' })
    const approved = await service.decideReview({
      workitem_id: a.id,
      decision: 'approve',
      notify_session: false,
    })
    expect(approved.state).toBe('done')
    expect(seen).toEqual([false])

    const b = await service.createWorkitem({
      project_id: 'prod-1-1',
      title: '通知参数非法',
      input_content: '内容',
      to: WEB_ACTOR,
      requires_review: true,
    })
    await service.submitWorkitem({ id: b.id, output_content: '交付了' })
    await expect(
      service.decideReview({
        workitem_id: b.id,
        decision: 'approve',
        notify_session: 'yes' as unknown as boolean,
      }),
    ).rejects.toMatchObject({ code: 'dev-company/invalid_argument' })
  })

  it('文件三方法：uploadFile / listFiles / readFile', async () => {
    seedProduct()
    seedProject()
    const { service } = await mountRemoteService()
    const workitem = await service.createWorkitem({
      project_id: 'prod-1-1',
      title: '带文件的',
      input_content: '内容',
      to: 'dev',
      input_files: [{ path: 'notes/a.txt', content_base64: 'aGk=' }],
    })
    // listFiles 读的是工单元数据（input/outputs），created 时随 input_files 落库
    const listed = await service.listFiles({ workitem_id: workitem.id })
    expect(listed.map((file) => file.title)).toEqual(['a.txt'])
    const read = await service.readFile({ workitem_id: workitem.id, id: listed[0]!.id })
    expect(read.content_base64).toBe('aGk=')
    expect(read.size).toBe(2)
    // uploadFile 写字节 + 元数据（返回 id / title / kind / size），随后可按 id 读回
    const uploaded = await service.uploadFile({
      workitem_id: workitem.id,
      path: 'notes/b.txt',
      content_base64: 'aGk=',
    })
    expect(uploaded.title).toBe('b.txt')
    expect(uploaded.kind).toBe('txt')
    expect(uploaded.size).toBe(2)
    expect(uploaded.path).toBe('notes/b.txt')
  })

  it('领域错误折成 RemoteError：dev-company/<code> + details.field（message 原样）', async () => {
    seedProduct()
    seedProject()
    const { service } = await mountRemoteService()
    const missing = await service.getWorkitem('w-nope').then(
      () => undefined,
      (error: unknown) => error,
    )
    expect(missing).toBeInstanceOf(RemoteError)
    expect(missing).toMatchObject({
      code: 'dev-company/not_found',
      details: { field: 'id' },
    })
    expect((missing as Error).message).toContain('w-nope')
    expect(remoteErrorOf(missing)).toBeDefined()

    await expect(
      service.createProduct({ product_id: '1bad', name: '坏产品', git_url: 'https://e.com/x.git' }),
    ).rejects.toMatchObject({ code: 'dev-company/invalid_argument', details: { field: 'product_id' } })
    await expect(service.closeProject('prod-1-404')).rejects.toMatchObject({
      code: 'dev-company/not_found',
    })
  })

  it('非领域错误折 gateway/internal + 固定文案，细节只落 console.warn（不把绝对路径 / 内部消息回给浏览器）', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      const broken = await mountRemoteService({
        runtime: {
          runWrite: async () => {
            throw new Error('ENOENT: no such file /home/secret/store.db')
          },
        } as never,
      })
      const failed = await broken.service
        .createWorkitem({ project_id: 'prod-1-1', title: 't', input_content: 'c', to: 'dev' })
        .then(
          () => undefined,
          (error: unknown) => error,
        )
      expect(failed).toBeInstanceOf(RemoteError)
      expect(failed).toMatchObject({
        code: 'gateway/internal',
        message: '内部错误：请求未完成',
        details: {},
      })
      expect(JSON.stringify(failed)).not.toContain('/home/secret')
      expect(warn).toHaveBeenCalled()
    } finally {
      warn.mockRestore()
    }
  })

  it('私有 channel 与手写信封已不存在（channel.ts / shared/web-rpc.ts 删除）', () => {
    expect(existsSync(fileURLToPath(new URL('../src/web/channel.ts', import.meta.url)))).toBe(false)
    expect(existsSync(fileURLToPath(new URL('../src/shared/web-rpc.ts', import.meta.url)))).toBe(false)
    expect(existsSync(fileURLToPath(new URL('../src/web/rpc.ts', import.meta.url)))).toBe(false)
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
