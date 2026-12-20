/**
 * 产品 / 项目五个工具（`src/tools/product-project-tools.ts`）：建产品、建项目、关项目三条路径、
 * seq_no 递增、`closed_at`、列表过滤与写入口。
 *
 * 对应卡片行为清单：
 * ① 建产品、建项目、关项目三条路径走通（落库后读回，字段与时间都对）；
 * ② 非法 `product_id`（格式 / 缺必填）被拒，报错可读且含字段名；
 * ③ 同一产品下 `seq_no` 连续递增，关闭后 `status = closed` 且 `closed_at` 有值；
 * ④ WorkItem 引用不存在的项目被拒（与 dev02 的 `workitem_create` 串起来验）；
 * ⑤ 列表能按 `product_id` 与 `status` 过滤，空集返回空数组不报错。
 *
 * 夹具事实（wiki/modules/store.md）：外键真生效，写 `projects` 前要有 `products` 行。
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ProductProjectError, type Product, type Project } from '../src/domain/product-project.js'
import { WorkitemError } from '../src/domain/workitem.js'
import { openStoreAndMigrate } from '../src/store/migrate.js'
import {
  createProductProjectTools,
  writeProduct,
  writeProject,
  type ProductProjectTools,
} from '../src/tools/product-project-tools.js'
import { createWorkitemTools } from '../src/tools/workitem-tools.js'

const NOW = '2026-01-01T00:00:00.000Z'
const GIT_URL = 'https://example.com/dev-company.git'

let dir: string
let db: DatabaseSync
let clockMs: number
let tools: ProductProjectTools

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'dev-company-product-project-'))
  db = openStoreAndMigrate(path.join(dir, 'store.db'))
  clockMs = Date.parse(NOW)
  tools = createProductProjectTools({ db, now: () => new Date(clockMs) })
})

afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

function advance(ms: number): void {
  clockMs += ms
}

/** 断言抛出 `ProductProjectError` 并返回它。 */
function catches(body: () => unknown): ProductProjectError {
  try {
    body()
  } catch (error) {
    if (error instanceof ProductProjectError) return error
    throw error
  }
  throw new Error('期望抛 ProductProjectError，实际没有抛')
}

function createProduct(productId = 'dev-company', overrides: Record<string, unknown> = {}): Product {
  return tools.product_create({
    product_id: productId,
    name: '研发公司',
    git_url: GIT_URL,
    ...overrides,
  } as Parameters<typeof tools.product_create>[0])
}

function createProject(productId: string, name = '一期'): Project {
  return tools.project_create({ product_id: productId, name })
}

function countRows(table: 'products' | 'projects'): number {
  const row = db.prepare('SELECT COUNT(*) AS n FROM ' + table).get() as Record<string, unknown>
  return Number(row.n)
}

describe('product_create / product_list', () => {
  it('① 建产品：回包与库里那行字段一致，时间取注入的时钟', () => {
    const product = createProduct('dev-company', { description: '一句话描述', license: 'Apache-2.0' })
    expect(product).toEqual({
      product_id: 'dev-company',
      name: '研发公司',
      git_url: GIT_URL,
      description: '一句话描述',
      license: 'Apache-2.0',
      create_time: NOW,
      update_time: NOW,
    })

    const row = db.prepare('SELECT * FROM products WHERE product_id = ?').get('dev-company') as Record<
      string,
      unknown
    >
    expect(row.name).toBe('研发公司')
    expect(row.git_url).toBe(GIT_URL)
    expect(row.description).toBe('一句话描述')
    expect(row.license).toBe('Apache-2.0')
    expect(row.create_time).toBe(NOW)
    expect(row.update_time).toBe(NOW)
  })

  it('可选字段没带给的是 NULL，不是空串', () => {
    const product = createProduct('dev-company')
    expect(product.description).toBeNull()
    expect(product.license).toBeNull()
    const row = db.prepare('SELECT description, license FROM products WHERE product_id = ?').get(
      'dev-company',
    ) as Record<string, unknown>
    expect(row.description).toBeNull()
    expect(row.license).toBeNull()
  })

  it('② 非法 product_id 被拒：invalid_argument，报错含字段名与收到的值，库里没有落行', () => {
    for (const productId of ['1abc', 'a b', '_x', 'a'.repeat(33)]) {
      const error = catches(() => createProduct(productId))
      expect(error.code).toBe('invalid_argument')
      expect(error.field).toBe('product_id')
      expect(error.message).toContain('product_id')
    }
    expect(countRows('products')).toBe(0)
  })

  it('② 缺必填被拒：field 指向缺的字段（product_id / name / git_url）', () => {
    const noId = catches(() =>
      tools.product_create({ product_id: undefined, name: '研发公司', git_url: GIT_URL } as never),
    )
    expect(noId.code).toBe('invalid_argument')
    expect(noId.field).toBe('product_id')

    const noName = catches(() =>
      tools.product_create({ product_id: 'dev-company', name: '', git_url: GIT_URL }),
    )
    expect(noName.field).toBe('name')
    expect(noName.message).toContain('name')

    const noGitUrl = catches(() =>
      tools.product_create({ product_id: 'dev-company', name: '研发公司', git_url: undefined as never }),
    )
    expect(noGitUrl.field).toBe('git_url')
    expect(countRows('products')).toBe(0)
  })

  it('同一 product_id 再建一次报 conflict（id 是主键，不是覆盖面）', () => {
    createProduct('dev-company')
    const error = catches(() => createProduct('dev-company'))
    expect(error.code).toBe('conflict')
    expect(error.field).toBe('product_id')
    expect(error.message).toContain('dev-company')
    expect(countRows('products')).toBe(1)
  })

  it('⑤ product_list：新建倒序，空集返回空数组不报错', () => {
    expect(tools.product_list()).toEqual([])

    createProduct('alpha')
    advance(1000)
    createProduct('beta')
    expect(tools.product_list().map((p) => p.product_id)).toEqual(['beta', 'alpha'])

    // 同一时间戳按 product_id 定序（注入的时钟不动时也能复现同一种顺序）
    createProduct('aaa')
    expect(tools.product_list().map((p) => p.product_id)).toEqual(['aaa', 'beta', 'alpha'])
  })
})

describe('project_create', () => {
  it('① 建项目：status=open、closed_at=null、project_id=<product_id>-<seq_no>', () => {
    createProduct('dev-company')
    const project = tools.project_create({
      product_id: 'dev-company',
      name: '一期',
      context_md: ' 背景说明 ',
    })
    expect(project).toEqual({
      project_id: 'dev-company-1',
      product_id: 'dev-company',
      seq_no: 1,
      name: '一期',
      context_md: '背景说明',
      status: 'open',
      create_time: NOW,
      update_time: NOW,
      closed_at: null,
    })

    const row = db.prepare('SELECT * FROM projects WHERE project_id = ?').get('dev-company-1') as Record<
      string,
      unknown
    >
    expect(row.product_id).toBe('dev-company')
    expect(row.seq_no).toBe(1)
    expect(row.status).toBe('open')
    expect(row.context_md).toBe('背景说明')
    expect(row.closed_at).toBeNull()
  })

  it('context_md 不给就是空串（列 NOT NULL，默认空串）', () => {
    createProduct('dev-company')
    expect(tools.project_create({ product_id: 'dev-company', name: '一期' }).context_md).toBe('')
  })

  it('③ 同一产品下 seq_no 连续递增，不同产品各自从 1 开始', () => {
    createProduct('dev-company')
    createProduct('other')
    expect(createProject('dev-company', '一期').seq_no).toBe(1)
    expect(createProject('dev-company', '二期').seq_no).toBe(2)
    expect(createProject('dev-company', '三期').seq_no).toBe(3)
    expect(createProject('other', '一期').seq_no).toBe(1)

    expect(tools.project_list({ product_id: 'dev-company' }).map((p) => p.seq_no).sort()).toEqual([
      1, 2, 3,
    ])
    expect(
      tools.project_list({ product_id: 'dev-company' }).map((p) => p.project_id).sort(),
    ).toEqual(['dev-company-1', 'dev-company-2', 'dev-company-3'])
  })

  it('关掉一个项目后再建，seq_no 继续往下走（不复用已占的号）', () => {
    createProduct('dev-company')
    createProject('dev-company', '一期')
    tools.project_close({ project_id: 'dev-company-1' })
    expect(createProject('dev-company', '二期').seq_no).toBe(2)
  })

  it('引用的产品不存在报 not_found（field=product_id），且不落任何项目行', () => {
    const error = catches(() => createProject('no-such-product', '一期'))
    expect(error.code).toBe('not_found')
    expect(error.field).toBe('product_id')
    expect(error.message).toContain('no-such-product')
    expect(countRows('projects')).toBe(0)
  })

  it('缺必填被拒：product_id / name', () => {
    createProduct('dev-company')
    const noProduct = catches(() =>
      tools.project_create({ product_id: '', name: '一期' }),
    )
    expect(noProduct.code).toBe('invalid_argument')
    expect(noProduct.field).toBe('product_id')

    const noName = catches(() =>
      tools.project_create({ product_id: 'dev-company', name: '   ' }),
    )
    expect(noName.field).toBe('name')
    expect(countRows('projects')).toBe(0)
  })
})

describe('project_close', () => {
  it('③ 关项目：status=closed 且 closed_at / update_time 有值，create_time 不动', () => {
    createProduct('dev-company')
    const created = createProject('dev-company', '一期')
    advance(60_000)
    const closedAt = new Date(clockMs).toISOString()
    const closed = tools.project_close({ project_id: 'dev-company-1' })
    expect(closed.status).toBe('closed')
    expect(closed.closed_at).toBe(closedAt)
    expect(closed.update_time).toBe(closedAt)
    expect(closed.create_time).toBe(created.create_time)
    expect(closed.name).toBe('一期')
    expect(closed.seq_no).toBe(1)

    const row = db.prepare('SELECT status, closed_at, update_time FROM projects WHERE project_id = ?').get(
      'dev-company-1',
    ) as Record<string, unknown>
    expect(row.status).toBe('closed')
    expect(row.closed_at).toBe(closedAt)
    expect(row.update_time).toBe(closedAt)
  })

  it('已关闭再关一次报 invalid_transition（closed 是终态）', () => {
    createProduct('dev-company')
    createProject('dev-company')
    tools.project_close({ project_id: 'dev-company-1' })
    const error = catches(() => tools.project_close({ project_id: 'dev-company-1' }))
    expect(error.code).toBe('invalid_transition')
    expect(error.field).toBe('status')
    expect(error.message).toContain('dev-company-1')
    expect(error.message).toContain('closed')
  })

  it('关不存在的项目报 not_found，project_id 空 / 非字符串报 invalid_argument', () => {
    const missing = catches(() => tools.project_close({ project_id: 'dev-company-9' }))
    expect(missing.code).toBe('not_found')
    expect(missing.field).toBe('project_id')

    for (const projectId of ['', '   ']) {
      const error = catches(() => tools.project_close({ project_id: projectId }))
      expect(error.code).toBe('invalid_argument')
      expect(error.field).toBe('project_id')
    }
    const notString = catches(() => tools.project_close({ project_id: undefined as never }))
    expect(notString.code).toBe('invalid_argument')
    expect(notString.field).toBe('project_id')
  })
})

describe('project_list 过滤（product_id / status）', () => {
  it('⑤ 按 product_id 与 status 过滤，空集返回空数组不报错', () => {
    expect(tools.project_list()).toEqual([])
    expect(tools.project_list({ product_id: 'no-such-product' })).toEqual([])

    createProduct('dev-company')
    advance(1000)
    createProduct('other')
    advance(1000)
    createProject('dev-company', '一期')
    advance(1000)
    createProject('dev-company', '二期')
    advance(1000)
    createProject('other', '一期')
    tools.project_close({ project_id: 'dev-company-1' })

    // 不过滤 = 全部（新建倒序）
    expect(tools.project_list().map((p) => p.project_id)).toEqual([
      'other-1',
      'dev-company-2',
      'dev-company-1',
    ])
    // 只按产品
    expect(tools.project_list({ product_id: 'dev-company' }).map((p) => p.project_id)).toEqual([
      'dev-company-2',
      'dev-company-1',
    ])
    // 只按状态
    expect(tools.project_list({ status: 'closed' }).map((p) => p.project_id)).toEqual([
      'dev-company-1',
    ])
    expect(tools.project_list({ status: 'open' }).map((p) => p.project_id)).toEqual([
      'other-1',
      'dev-company-2',
    ])
    // 两个一起
    expect(
      tools.project_list({ product_id: 'dev-company', status: 'open' }).map((p) => p.project_id),
    ).toEqual(['dev-company-2'])
    // 过滤到空集
    expect(tools.project_list({ product_id: 'other', status: 'closed' })).toEqual([])
  })

  it('⑤ status 不是 open / closed 就拒（不静默当没过滤）', () => {
    const error = catches(() => tools.project_list({ status: 'done' }))
    expect(error.code).toBe('invalid_argument')
    expect(error.field).toBe('status')
    expect(error.message).toContain('status')
  })

  it('列表顺序：新建倒序（时间不动时按 project_id 定序）', () => {
    createProduct('dev-company')
    createProject('dev-company', '一期')
    advance(1000)
    createProject('dev-company', '二期')
    advance(1000)
    createProject('dev-company', '三期')
    expect(tools.project_list({ product_id: 'dev-company' }).map((p) => p.seq_no)).toEqual([3, 2, 1])
  })
})

describe('与 WorkItem 工具的衔接', () => {
  it('④ WorkItem 引用不存在的项目被拒；引用刚建的项目能建成功', () => {
    const workitems = createWorkitemTools({
      db,
      from: 'human:web',
      now: () => new Date(clockMs),
      nextId: () => 'w1',
    })

    let rejected: unknown
    try {
      workitems.workitem_create({
        project_id: 'dev-company-1',
        title: '做一件事',
        input_content: '正文',
        to: 'dev',
      })
    } catch (error) {
      rejected = error
    }
    expect(rejected).toBeInstanceOf(WorkitemError)
    expect((rejected as WorkitemError).code).toBe('invalid_argument')
    expect((rejected as WorkitemError).field).toBe('project_id')

    // 用产品 / 项目工具建出来的项目，WorkItem 才能挂上去
    createProduct('dev-company')
    createProject('dev-company', '一期')
    const workitem = workitems.workitem_create({
      project_id: 'dev-company-1',
      title: '做一件事',
      input_content: '正文',
      to: 'dev',
    })
    expect(workitem.project_id).toBe('dev-company-1')
    expect(workitem.state).toBe('queued')
  })

  it('已关闭的项目不能再新建 WorkItem：project_closed，错误指明 project_id（Leader 追认 2026-12-20）', () => {
    const workitems = createWorkitemTools({
      db,
      from: 'human:web',
      now: () => new Date(clockMs),
      nextId: () => 'w1',
    })
    createProduct('dev-company')
    createProject('dev-company', '一期')
    tools.project_close({ project_id: 'dev-company-1' })

    let rejected: unknown
    try {
      workitems.workitem_create({
        project_id: 'dev-company-1',
        title: '做一件事',
        input_content: '正文',
        to: 'dev',
      })
    } catch (error) {
      rejected = error
    }
    expect(rejected).toBeInstanceOf(WorkitemError)
    expect((rejected as WorkitemError).code).toBe('project_closed')
    expect((rejected as WorkitemError).field).toBe('project_id')
    expect((rejected as WorkitemError).message).toContain('project_id')
    expect((rejected as WorkitemError).message).toContain('dev-company-1')
    expect((rejected as WorkitemError).message).toContain('已关闭')
    // 拒了就是拒了，库里不留半条工单
    expect(db.prepare('SELECT COUNT(*) AS n FROM workitems').get()).toEqual({ n: 0 })
  })

  it('关项目只拦新建：已有工单的列表 / update / cancel 照常可用', () => {
    let idSeq = 0
    const workitems = createWorkitemTools({
      db,
      from: 'human:web',
      now: () => new Date(clockMs),
      nextId: () => 'w' + ++idSeq,
    })
    createProduct('dev-company')
    createProject('dev-company', '一期')
    const first = workitems.workitem_create({
      project_id: 'dev-company-1',
      title: '做一件事',
      input_content: '正文',
      to: 'dev',
    })
    advance(60_000)
    tools.project_close({ project_id: 'dev-company-1' })

    // 列表照常读
    expect(workitems.workitem_list({ project_id: 'dev-company-1' }).map((w) => w.id)).toEqual([
      first.id,
    ])
    // update / cancel 照常（queued 允许）
    const updated = workitems.workitem_update({ id: first.id, title: '改个名' })
    expect(updated.title).toBe('改个名')
    const cancelled = workitems.workitem_cancel({ id: first.id, reason: '项目已关闭' })
    expect(cancelled.state).toBe('cancelled')
  })
})

describe('导出的写入口（给 dev03 的串行队列包装复用）', () => {
  it('writeProduct / writeProject 能直接调，事务口径与工具一致', () => {
    const product = writeProduct(db, 'dev-company', () => ({
      product_id: 'dev-company',
      name: '研发公司',
      git_url: GIT_URL,
      description: null,
      license: null,
      create_time: NOW,
      update_time: NOW,
    }))
    expect(product.product_id).toBe('dev-company')

    const project = writeProject(
      db,
      () => 'dev-company-1',
      (current) => {
        expect(current).toBeNull()
        return {
          project_id: 'dev-company-1',
          product_id: 'dev-company',
          seq_no: 1,
          name: '一期',
          context_md: '',
          status: 'open',
          create_time: NOW,
          update_time: NOW,
          closed_at: null,
        }
      },
    )
    expect(project.status).toBe('open')
    expect(tools.project_list({ product_id: 'dev-company' })).toHaveLength(1)

    // plan 抛错 → 整笔回滚，库里不留半写的行
    expect(() =>
      writeProject(db, 'dev-company-1', () => {
        throw new Error('boom')
      }),
    ).toThrow('boom')
    expect(tools.project_list({ product_id: 'dev-company' })[0]?.status).toBe('open')
  })
})
