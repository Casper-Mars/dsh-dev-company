/**
 * store 迁移：幂等与老库升级。
 *
 * 对应卡片 AC②：迁移重复执行不报错且已有数据仍在；以「少表少字段的老库」为起点升级后能正常读写。
 *
 * 期望表 / 期望列按方案硬编码，不从实现里读。
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openStore } from '../src/store/connection.js'
import {
  StoreMigrationError,
  addColumnSql,
  migrate,
  openStoreAndMigrate,
  readUserVersion,
} from '../src/store/migrate.js'

const EXPECTED_TABLES = ['gate_decisions', 'im_card', 'products', 'projects', 'workitem_deps', 'workitems']

const EXPECTED_WORKITEM_COLUMNS = [
  'attempt',
  'created_at',
  'finished_at',
  'from',
  'id',
  'input_content',
  'inputs',
  'lease_id',
  'lease_until',
  'max_attempts',
  'output_content',
  'outputs',
  'project_id',
  'reason',
  'requires_review',
  'started_at',
  'state',
  'title',
  'to',
  'updated_at',
]

const NOW = '2026-01-01T00:00:00.000Z'

let dir: string
const opened: DatabaseSync[] = []

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'dev-company-store-migrate-'))
})

afterEach(() => {
  for (const handle of opened.splice(0)) handle.close()
  rmSync(dir, { recursive: true, force: true })
})

function tracked(db: DatabaseSync): DatabaseSync {
  opened.push(db)
  return db
}

/** 用例里提前关掉的句柄：从待关清单里摘掉，免得 afterEach 再关一次。 */
function closeTracked(db: DatabaseSync): void {
  const index = opened.indexOf(db)
  if (index >= 0) opened.splice(index, 1)
  db.close()
}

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

function thrown(run: () => void): Error {
  try {
    run()
  } catch (error) {
    if (error instanceof Error) return error
    throw error
  }
  throw new Error('期望抛错，但没有抛')
}

/** 把六张表都塞上一条数据，用来验「重复迁移不动已有数据」。 */
function seedEveryTable(handle: DatabaseSync): void {
  handle
    .prepare('INSERT INTO products (product_id, name, git_url, create_time, update_time) VALUES (?, ?, ?, ?, ?)')
    .run('prod-1', '研发公司', 'https://example.com/dev-company.git', NOW, NOW)
  handle
    .prepare(
      'INSERT INTO projects (project_id, product_id, seq_no, name, create_time, update_time) VALUES (?, ?, 1, ?, ?, ?)',
    )
    .run('proj-1', 'prod-1', '项目一', NOW, NOW)
  handle
    .prepare(
      'INSERT INTO workitems (id, project_id, title, input_content, inputs, "from", "to", state, requires_review,' +
        ' lease_id, lease_until, attempt, max_attempts, output_content, outputs, created_at, updated_at)' +
        " VALUES ('wi-1', 'proj-1', '先做这一条', '', '[]', 'human:web', 'dev', 'working', 1, 'lease-1', ?," +
        " 1, 3, '', '[]', ?, ?)",
    )
    .run('2026-01-01T00:01:00.000Z', NOW, NOW)
  handle
    .prepare(
      'INSERT INTO workitems (id, project_id, title, input_content, inputs, "from", "to", state, requires_review,' +
        ' attempt, max_attempts, output_content, outputs, created_at, updated_at)' +
        " VALUES ('wi-2', 'proj-1', '等前面那条', '', '[]', 'human:web', 'dev', 'queued', 1, 0, 3, '', '[]', ?, ?)",
    )
    .run(NOW, NOW)
  handle
    .prepare('INSERT INTO workitem_deps (workitem_id, blocked_workitem_id) VALUES (?, ?)')
    .run('wi-2', 'wi-1')
  handle
    .prepare(
      "INSERT INTO gate_decisions (workitem_id, decision, decided_by, reason, create_time)" +
        " VALUES ('wi-1', 'approve', 'human:web', NULL, ?)",
    )
    .run(NOW)
  handle
    .prepare(
      "INSERT INTO im_card (workitem_id, message_id, chat_id, fingerprint, sent_at, rendered_at)" +
        " VALUES ('wi-1', 'om_1', 'oc_1', 'fp-1', ?, ?)",
    )
    .run(NOW, NOW)
}

describe('迁移幂等', () => {
  it('迁移后 schema 版本号是 1，六张表齐备', () => {
    const db = tracked(openStoreAndMigrate(path.join(dir, 'store.db')))
    expect(tableNames(db)).toEqual(EXPECTED_TABLES)
    expect(readUserVersion(db)).toBe(1)
  })

  it('对已有数据的库再迁移两次：不报错，六张表的数据都还在', () => {
    const db = tracked(openStoreAndMigrate(path.join(dir, 'store.db')))
    seedEveryTable(db)

    expect(() => migrate(db)).not.toThrow()
    expect(() => migrate(db)).not.toThrow()

    expect(tableNames(db)).toEqual(EXPECTED_TABLES)
    expect(columnsOf(db, 'workitems')).toEqual(EXPECTED_WORKITEM_COLUMNS)
    expect(db.prepare('SELECT count(*) AS total FROM products').get()?.total).toBe(1)
    expect(db.prepare('SELECT count(*) AS total FROM projects').get()?.total).toBe(1)
    expect(db.prepare('SELECT count(*) AS total FROM workitems').get()?.total).toBe(2)
    expect(db.prepare('SELECT count(*) AS total FROM workitem_deps').get()?.total).toBe(1)
    expect(db.prepare('SELECT count(*) AS total FROM gate_decisions').get()?.total).toBe(1)
    expect(db.prepare('SELECT count(*) AS total FROM im_card').get()?.total).toBe(1)
    const working = db.prepare('SELECT state, lease_id, attempt FROM workitems WHERE id = ?').get('wi-1')
    expect(working?.state).toBe('working')
    expect(working?.lease_id).toBe('lease-1')
    expect(working?.attempt).toBe(1)
  })

  it('重开连接再迁移：数据仍在，索引与列集合不变', () => {
    const file = path.join(dir, 'store.db')
    const first = tracked(openStoreAndMigrate(file))
    seedEveryTable(first)
    closeTracked(first)

    const second = tracked(openStoreAndMigrate(file))
    expect(() => migrate(second)).not.toThrow()
    expect(columnsOf(second, 'workitems')).toEqual(EXPECTED_WORKITEM_COLUMNS)
    expect(second.prepare('SELECT count(*) AS total FROM workitems').get()?.total).toBe(2)
    const index = second
      .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'ux_workitems_session_working'")
      .get()
    expect(index).toBeDefined()
  })
})

describe('少表少字段的老库升级', () => {
  /** 老库：只有三张表，且列也不全（products 2 列 / projects 3 列 / workitems 5 列）。 */
  function buildLegacyDatabase(file: string): void {
    const legacy = tracked(new DatabaseSync(file))
    legacy.exec(
      'CREATE TABLE products (product_id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL);' +
        'CREATE TABLE projects (project_id TEXT PRIMARY KEY NOT NULL, product_id TEXT NOT NULL, name TEXT NOT NULL);' +
        'CREATE TABLE workitems (id TEXT PRIMARY KEY NOT NULL, project_id TEXT NOT NULL, title TEXT NOT NULL,' +
        ' state TEXT NOT NULL, created_at TEXT NOT NULL);',
    )
    legacy
      .prepare('INSERT INTO products (product_id, name) VALUES (?, ?)')
      .run('prod-legacy', '老产品')
    legacy
      .prepare('INSERT INTO projects (project_id, product_id, name) VALUES (?, ?, ?)')
      .run('proj-legacy', 'prod-legacy', '老项目')
    legacy
      .prepare('INSERT INTO workitems (id, project_id, title, state, created_at) VALUES (?, ?, ?, ?, ?)')
      .run('wi-legacy', 'proj-legacy', '老工单', 'queued', '2025-06-01T00:00:00.000Z')
    closeTracked(legacy)
  }

  it('升级后六张表与 workitems 全部列齐备，老数据仍在', () => {
    const file = path.join(dir, 'legacy.db')
    buildLegacyDatabase(file)

    const db = tracked(openStoreAndMigrate(file))
    expect(tableNames(db)).toEqual(EXPECTED_TABLES)
    expect(columnsOf(db, 'workitems')).toEqual(EXPECTED_WORKITEM_COLUMNS)
    expect(readUserVersion(db)).toBe(1)

    const legacyRow = db.prepare('SELECT * FROM workitems WHERE id = ?').get('wi-legacy')
    expect(legacyRow?.title).toBe('老工单')
    expect(legacyRow?.state).toBe('queued')
    expect(legacyRow?.created_at).toBe('2025-06-01T00:00:00.000Z')
    // 补出来的列拿到填充默认值
    expect(legacyRow?.inputs).toBe('[]')
    expect(legacyRow?.outputs).toBe('[]')
    expect(legacyRow?.attempt).toBe(0)
    expect(legacyRow?.max_attempts).toBe(3)
    expect(legacyRow?.requires_review).toBe(1)
    expect(legacyRow?.lease_id).toBeNull()
    const legacyProject = db.prepare('SELECT * FROM projects WHERE project_id = ?').get('proj-legacy')
    expect(legacyProject?.status).toBe('open')
    expect(legacyProject?.seq_no).toBe(1)
  })

  it('升级后能正常读写：改老行、插新行、读回', () => {
    const file = path.join(dir, 'legacy.db')
    buildLegacyDatabase(file)

    const db = tracked(openStoreAndMigrate(file))
    db.prepare('UPDATE workitems SET "from" = ?, "to" = ?, updated_at = ?, lease_id = ? WHERE id = ?').run(
      'human:web',
      'dev',
      NOW,
      'lease-legacy',
      'wi-legacy',
    )
    db.prepare(
      'INSERT INTO workitems (id, project_id, title, input_content, inputs, "from", "to", state, requires_review,' +
        ' attempt, max_attempts, output_content, outputs, created_at, updated_at)' +
        " VALUES ('wi-new', 'proj-legacy', '升级后新写的', '背景与验收标准', '[]', 'human:web', 'dev', 'queued', 1," +
        " 0, 3, '', '[]', ?, ?)",
    ).run(NOW, NOW)
    db.prepare(
      "INSERT INTO gate_decisions (workitem_id, decision, decided_by, reason, create_time)" +
        " VALUES ('wi-new', 'reject', 'human:web', '要补验收标准', ?)",
    ).run(NOW)

    const legacy = db.prepare('SELECT "to", lease_id FROM workitems WHERE id = ?').get('wi-legacy')
    expect(legacy?.to).toBe('dev')
    expect(legacy?.lease_id).toBe('lease-legacy')
    const created = db.prepare('SELECT title, input_content, state FROM workitems WHERE id = ?').get('wi-new')
    expect(created?.title).toBe('升级后新写的')
    expect(created?.input_content).toBe('背景与验收标准')
    expect(created?.state).toBe('queued')
    expect(db.prepare('SELECT count(*) AS total FROM workitems').get()?.total).toBe(2)

    // 升级过的库再迁移一次，还是清的
    expect(() => migrate(db)).not.toThrow()
    expect(db.prepare('SELECT count(*) AS total FROM workitems').get()?.total).toBe(2)
  })
})

describe('迁移补不了的库直接报错，不静默跳过', () => {
  it('库版本高于代码支持的版本时抛 StoreMigrationError', () => {
    const db = tracked(openStore(path.join(dir, 'future.db')))
    db.exec('PRAGMA user_version = 99')
    const error = thrown(() => {
      migrate(db)
    })
    expect(error).toBeInstanceOf(StoreMigrationError)
    expect(error.message).toContain('99')
  })

  it('老表缺 UNIQUE 列时 ALTER 加不了，addColumnSql 直接报错', () => {
    const table = { name: 'im_card', columns: [] }
    expect(() => addColumnSql(table, { name: 'message_id', type: 'TEXT', notNull: true, unique: true })).toThrow(
      StoreMigrationError,
    )
    expect(() => addColumnSql(table, { name: 'id', type: 'TEXT', primaryKey: true, notNull: true })).toThrow(
      /主键/,
    )
    expect(() =>
      addColumnSql(table, { name: 'workitem_id', type: 'TEXT', notNull: true, references: 'workitems(id)' }),
    ).toThrow(/外键/)
    expect(() => addColumnSql(table, { name: 'chat_id', type: 'TEXT', notNull: true })).toThrow(/填充默认值/)
  })

  it('老库缺的是唯一列时，整个迁移抛 StoreMigrationError 而不是装作成功', () => {
    const file = path.join(dir, 'legacy-card.db')
    const legacy = tracked(new DatabaseSync(file))
    legacy.exec(
      'CREATE TABLE products (product_id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL, git_url TEXT NOT NULL,' +
        ' description TEXT, license TEXT, create_time TEXT NOT NULL, update_time TEXT NOT NULL);' +
        'CREATE TABLE projects (project_id TEXT PRIMARY KEY NOT NULL, product_id TEXT NOT NULL, seq_no INTEGER NOT NULL,' +
        ' name TEXT NOT NULL, context_md TEXT NOT NULL, status TEXT NOT NULL, create_time TEXT NOT NULL,' +
        ' update_time TEXT NOT NULL, closed_at TEXT);' +
        'CREATE TABLE workitems (id TEXT PRIMARY KEY NOT NULL, project_id TEXT NOT NULL, title TEXT NOT NULL,' +
        ' input_content TEXT NOT NULL, inputs TEXT NOT NULL, "from" TEXT NOT NULL, "to" TEXT NOT NULL,' +
        ' state TEXT NOT NULL, requires_review INTEGER NOT NULL, lease_id TEXT, lease_until TEXT,' +
        ' attempt INTEGER NOT NULL, max_attempts INTEGER NOT NULL, reason TEXT, output_content TEXT NOT NULL,' +
        ' outputs TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, started_at TEXT,' +
        ' finished_at TEXT);' +
        'CREATE TABLE workitem_deps (workitem_id TEXT NOT NULL, blocked_workitem_id TEXT NOT NULL,' +
        ' PRIMARY KEY (workitem_id, blocked_workitem_id));' +
        'CREATE TABLE gate_decisions (id INTEGER PRIMARY KEY, workitem_id TEXT NOT NULL, decision TEXT NOT NULL,' +
        ' decided_by TEXT NOT NULL, reason TEXT, create_time TEXT NOT NULL);' +
        'CREATE TABLE im_card (workitem_id TEXT PRIMARY KEY NOT NULL, chat_id TEXT NOT NULL,' +
        ' fingerprint TEXT NOT NULL, version INTEGER NOT NULL, sent_at TEXT NOT NULL, rendered_at TEXT NOT NULL,' +
        ' closed_at TEXT);',
    )
    const error = thrown(() => {
      migrate(legacy)
    })
    expect(error).toBeInstanceOf(StoreMigrationError)
    expect(error.message).toContain('im_card.message_id')
    // 失败的迁移整段回滚：版本号没涨，缺的列也没补，连接还能继续用
    expect(readUserVersion(legacy)).toBe(0)
    const columns = columnsOf(legacy, 'im_card')
    expect(columns).not.toContain('message_id')
    expect(legacy.prepare('SELECT count(*) AS total FROM products').get()?.total).toBe(0)
  })
})
