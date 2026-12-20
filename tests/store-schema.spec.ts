/**
 * store schema：表、列、索引与列约束。
 *
 * 对应卡片 AC① 与 AC③：
 * ① 空库迁移后 6 张表与 ux_workitems_session_working 齐备，workitems 列集合 = 方案第一节字段
 *    + lease_id / lease_until / attempt / max_attempts / reason；
 * ③ 同一 (project_id, to) 再插一条 state='working' 被唯一索引拒绝（SQLite UNIQUE 约束报错）。
 *
 * 期望清单按方案（docs/tech-design-workitem-v1.6.md 第一节、第六节）硬编码，不从实现里读：
 * 从实现读等于拿实现证明实现，实现写错了断言照样绿。
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openStoreAndMigrate } from '../src/store/migrate.js'

/** 第六节列的六张表。 */
const EXPECTED_TABLES = ['gate_decisions', 'im_card', 'products', 'projects', 'workitem_deps', 'workitems']

/** 第一节字段（blocked_by 走 workitem_deps 表，不是列）+ lease_id / lease_until / attempt / max_attempts / reason。 */
const EXPECTED_WORKITEM_COLUMNS = [
  'id',
  'project_id',
  'title',
  'input_content',
  'inputs',
  'from',
  'to',
  'state',
  'requires_review',
  'lease_id',
  'lease_until',
  'attempt',
  'max_attempts',
  'reason',
  'output_content',
  'outputs',
  'created_at',
  'updated_at',
  'started_at',
  'finished_at',
]

const NOW = '2026-01-01T00:00:00.000Z'

let dir: string
let db: DatabaseSync

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'dev-company-store-schema-'))
  db = openStoreAndMigrate(path.join(dir, 'store.db'))
})

afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

function tableNames(handle: DatabaseSync): string[] {
  const rows = handle
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all()
  return rows.map((row) => String(row.name))
}

function columnsOf(handle: DatabaseSync, table: string): string[] {
  const rows = handle.prepare('PRAGMA table_info("' + table + '")').all()
  return rows.map((row) => String(row.name)).sort()
}

function seedProduct(handle: DatabaseSync, productId: string): void {
  handle
    .prepare('INSERT INTO products (product_id, name, git_url, create_time, update_time) VALUES (?, ?, ?, ?, ?)')
    .run(productId, '研发公司', 'https://example.com/dev-company.git', NOW, NOW)
}

function seedProject(handle: DatabaseSync, projectId: string, productId: string, seqNo = 1): void {
  handle
    .prepare(
      'INSERT INTO projects (project_id, product_id, seq_no, name, create_time, update_time) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run(projectId, productId, seqNo, '项目 ' + projectId, NOW, NOW)
}

function insertWorkitem(
  handle: DatabaseSync,
  workitem: { id: string; projectId: string; to: string; state: string },
): void {
  const working = workitem.state === 'working'
  handle
    .prepare(
      'INSERT INTO workitems (id, project_id, title, input_content, inputs, "from", "to", state,' +
        ' requires_review, lease_id, lease_until, attempt, max_attempts, output_content, outputs,' +
        ' created_at, updated_at) VALUES (?, ?, ?, \'\', \'[]\', \'human:web\', ?, ?, 1, ?, ?, 0, 3, \'\', \'[]\', ?, ?)',
    )
    .run(
      workitem.id,
      workitem.projectId,
      '工单 ' + workitem.id,
      workitem.to,
      workitem.state,
      working ? 'lease-' + workitem.id : null,
      working ? '2026-01-01T00:01:00.000Z' : null,
      NOW,
      NOW,
    )
}

/** 跑一段期望抛错的代码，把错误取出来断言（不靠 try/catch 吞掉）。 */
function thrown(run: () => void): Error {
  try {
    run()
  } catch (error) {
    if (error instanceof Error) return error
    throw error
  }
  throw new Error('期望抛错，但没有抛')
}

describe('空库迁移后的 schema', () => {
  it('六张表齐备，且没有多出来的记录表', () => {
    expect(tableNames(db)).toEqual(EXPECTED_TABLES)
  })

  it('workitems 的列集合等于方案第一节字段 + lease_id / lease_until / attempt / max_attempts / reason', () => {
    expect(columnsOf(db, 'workitems')).toEqual([...EXPECTED_WORKITEM_COLUMNS].sort())
  })

  it('ux_workitems_session_working 是 workitems 上 (project_id, to) 的部分唯一索引', () => {
    const rows = db
      .prepare("SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'workitems'")
      .all()
    const unique = rows.find((row) => String(row.name) === 'ux_workitems_session_working')
    expect(unique, '缺唯一索引 ux_workitems_session_working').toBeDefined()
    const sql = String(unique?.sql)
    expect(sql).toMatch(/CREATE UNIQUE INDEX/i)
    expect(sql).toMatch(/"project_id",\s*"to"/)
    expect(sql).toMatch(/WHERE\s+"state"\s*=\s*'working'/)
  })

  it('workitem_deps / gate_decisions / im_card 的列齐备', () => {
    expect(columnsOf(db, 'workitem_deps')).toEqual(['blocked_workitem_id', 'workitem_id'])
    expect(columnsOf(db, 'gate_decisions')).toEqual([
      'create_time',
      'decided_by',
      'decision',
      'id',
      'reason',
      'workitem_id',
    ])
    expect(columnsOf(db, 'im_card')).toEqual([
      'chat_id',
      'closed_at',
      'fingerprint',
      'message_id',
      'rendered_at',
      'sent_at',
      'version',
      'workitem_id',
    ])
  })
})

describe('一个 (project_id, to) 同时只允许一条 working', () => {
  beforeEach(() => {
    seedProduct(db, 'prod-1')
    seedProject(db, 'proj-1', 'prod-1')
    seedProject(db, 'proj-2', 'prod-1', 2)
  })

  it('同一 (project_id, to) 再插一条 working 被唯一索引拒绝', () => {
    insertWorkitem(db, { id: 'wi-1', projectId: 'proj-1', to: 'dev', state: 'working' })
    const error = thrown(() => {
      insertWorkitem(db, { id: 'wi-2', projectId: 'proj-1', to: 'dev', state: 'working' })
    })
    expect((error as { code?: string }).code).toBe('ERR_SQLITE_ERROR')
    expect(error.message).toContain('UNIQUE constraint failed: workitems.project_id, workitems.to')
    const count = db.prepare("SELECT count(*) AS total FROM workitems WHERE state = 'working'").get()
    expect(count?.total).toBe(1)
  })

  it('同 session 的 queued 与另一个 to 的 working 都不受限（索引只盖 state=working）', () => {
    insertWorkitem(db, { id: 'wi-1', projectId: 'proj-1', to: 'dev', state: 'working' })
    insertWorkitem(db, { id: 'wi-2', projectId: 'proj-1', to: 'dev', state: 'queued' })
    insertWorkitem(db, { id: 'wi-3', projectId: 'proj-1', to: 'pm', state: 'working' })
    insertWorkitem(db, { id: 'wi-4', projectId: 'proj-2', to: 'dev', state: 'working' })
    const total = db.prepare('SELECT count(*) AS total FROM workitems').get()
    expect(total?.total).toBe(4)
  })

  it('前一条 working 让出后，同 session 可以再取一条 working', () => {
    insertWorkitem(db, { id: 'wi-1', projectId: 'proj-1', to: 'dev', state: 'working' })
    db.prepare("UPDATE workitems SET state = 'queued', lease_id = NULL, lease_until = NULL WHERE id = ?").run('wi-1')
    expect(() => {
      insertWorkitem(db, { id: 'wi-2', projectId: 'proj-1', to: 'dev', state: 'working' })
    }).not.toThrow()
  })
})

describe('列约束挡住越界值', () => {
  beforeEach(() => {
    seedProduct(db, 'prod-1')
    seedProject(db, 'proj-1', 'prod-1')
  })

  it('state 不在六个取值里被 CHECK 拒绝', () => {
    const error = thrown(() => {
      insertWorkitem(db, { id: 'wi-1', projectId: 'proj-1', to: 'dev', state: 'running' })
    })
    expect(error.message).toContain('CHECK constraint failed: state IN')
  })

  it('requires_review 不是 0 / 1 被 CHECK 拒绝', () => {
    const error = thrown(() => {
      db.prepare(
        'INSERT INTO workitems (id, project_id, title, "from", "to", state, requires_review, created_at, updated_at)' +
          " VALUES ('wi-1', 'proj-1', '标题', 'human:web', 'dev', 'queued', 2, ?, ?)",
      ).run(NOW, NOW)
    })
    expect(error.message).toContain('CHECK constraint failed: requires_review IN (0, 1)')
  })

  it('project_id 没有对应 projects 行时被外键拒绝', () => {
    const error = thrown(() => {
      insertWorkitem(db, { id: 'wi-1', projectId: 'proj-missing', to: 'dev', state: 'queued' })
    })
    expect(error.message).toContain('FOREIGN KEY constraint failed')
  })

  it('workitem_deps 的自环被 CHECK 拒绝', () => {
    insertWorkitem(db, { id: 'wi-1', projectId: 'proj-1', to: 'dev', state: 'queued' })
    const error = thrown(() => {
      db.prepare('INSERT INTO workitem_deps (workitem_id, blocked_workitem_id) VALUES (?, ?)').run('wi-1', 'wi-1')
    })
    expect(error.message).toContain('CHECK constraint failed')
  })

  it('im_card.message_id 重复被唯一约束拒绝', () => {
    insertWorkitem(db, { id: 'wi-1', projectId: 'proj-1', to: 'dev', state: 'in_review' })
    insertWorkitem(db, { id: 'wi-2', projectId: 'proj-1', to: 'dev', state: 'in_review' })
    db.prepare(
      "INSERT INTO im_card (workitem_id, message_id, chat_id, fingerprint, sent_at, rendered_at)" +
        " VALUES ('wi-1', 'om_1', 'oc_1', 'fp-1', ?, ?)",
    ).run(NOW, NOW)
    const error = thrown(() => {
      db.prepare(
        "INSERT INTO im_card (workitem_id, message_id, chat_id, fingerprint, sent_at, rendered_at)" +
          " VALUES ('wi-2', 'om_1', 'oc_1', 'fp-1', ?, ?)",
      ).run(NOW, NOW)
    })
    expect(error.message).toContain('UNIQUE constraint failed: im_card.message_id')
  })
})
