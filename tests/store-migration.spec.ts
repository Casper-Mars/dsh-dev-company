/**
 * store 迁移：幂等、老库升级、约束漂移不静默放行。
 *
 * 对应卡片 AC②：迁移重复执行不报错且已有数据仍在；以「少表少字段的老库」为起点升级后能正常读写。
 * 以及结构评审的 major：老库约束漂移（少 CHECK / 少外键 / 少表级 UNIQUE / 默认值·NOT NULL 不符 /
 * 多余列 / 同名索引定义不符）不得静默成功——ALTER TABLE 改不动这些，`migrate` 抛
 * `StoreMigrationError` 并把差异逐条列出来。
 *
 * 期望表 / 期望列按方案硬编码，不从实现里读。
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openStore } from '../src/store/connection.js'
import { TABLES, createTableSql } from '../src/store/schema.js'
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

/** workitems.state 的 CHECK 表达式（与声明一致的老库才升得动）。 */
const STATE_CHECK = `CHECK (state IN ('queued', 'working', 'in_review', 'done', 'failed', 'cancelled'))`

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

function seedProduct(handle: DatabaseSync, productId: string): void {
  handle
    .prepare(
      'INSERT INTO products (product_id, name, git_url, create_time, update_time) VALUES (?, ?, ?, ?, ?)',
    )
    .run(productId, '研发公司', 'https://example.com/dev-company.git', NOW, NOW)
}

function seedProject(handle: DatabaseSync, projectId: string, productId: string): void {
  handle
    .prepare(
      'INSERT INTO projects (project_id, product_id, seq_no, name, create_time, update_time) VALUES (?, ?, 1, ?, ?, ?)',
    )
    .run(projectId, productId, '项目一', NOW, NOW)
}

function insertWorkitem(
  handle: DatabaseSync,
  workitem: { id: string; projectId: string; to: string; state: string },
): void {
  const working = workitem.state === 'working'
  handle
    .prepare(
      'INSERT INTO workitems (id, project_id, title, input_content, inputs, "from", "to", state, requires_review,' +
        ' lease_id, lease_until, attempt, max_attempts, output_content, outputs, created_at, updated_at)' +
        " VALUES (?, ?, ?, '', '[]', 'human:web', ?, ?, 1, ?, ?, 0, 3, '', '[]', ?, ?)",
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

/** 把六张表都塞上一条数据，用来验「重复迁移不动已有数据」。 */
function seedEveryTable(handle: DatabaseSync): void {
  seedProduct(handle, 'prod-1')
  seedProject(handle, 'proj-1', 'prod-1')
  insertWorkitem(handle, { id: 'wi-1', projectId: 'proj-1', to: 'dev', state: 'working' })
  insertWorkitem(handle, { id: 'wi-2', projectId: 'proj-1', to: 'dev', state: 'queued' })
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

/**
 * 前一版 schema 的老库：表更少（缺 workitem_deps / gate_decisions / im_card）、列更少，
 * 但已有的列与约束跟今天的声明一致——这才是「能升级的老库」。
 */
function buildLegacyDatabase(file: string): void {
  const legacy = tracked(new DatabaseSync(file))
  const legacyDdl = [
    [
      'CREATE TABLE "products" (',
      '  "product_id" TEXT PRIMARY KEY NOT NULL,',
      '  "name" TEXT NOT NULL,',
      '  "git_url" TEXT NOT NULL,',
      '  "create_time" TEXT NOT NULL,',
      '  "update_time" TEXT NOT NULL',
      ')',
    ].join('\n'),
    [
      'CREATE TABLE "projects" (',
      '  "project_id" TEXT PRIMARY KEY NOT NULL,',
      '  "product_id" TEXT NOT NULL REFERENCES products(product_id),',
      '  "seq_no" INTEGER NOT NULL CHECK (seq_no >= 1),',
      '  "name" TEXT NOT NULL,',
      '  "create_time" TEXT NOT NULL,',
      '  "update_time" TEXT NOT NULL,',
      '  UNIQUE ("product_id", "seq_no")',
      ')',
    ].join('\n'),
    [
      'CREATE TABLE "workitems" (',
      '  "id" TEXT PRIMARY KEY NOT NULL,',
      '  "project_id" TEXT NOT NULL REFERENCES projects(project_id),',
      '  "title" TEXT NOT NULL,',
      "  \"state\" TEXT NOT NULL DEFAULT 'queued' " + STATE_CHECK + ',',
      '  "created_at" TEXT NOT NULL,',
      '  "updated_at" TEXT NOT NULL',
      ')',
    ].join('\n'),
  ].join(';\n')
  legacy.exec(legacyDdl)
  legacy
    .prepare('INSERT INTO products (product_id, name, git_url, create_time, update_time) VALUES (?, ?, ?, ?, ?)')
    .run('prod-legacy', '老产品', 'https://example.com/legacy.git', '2025-06-01T00:00:00.000Z', '2025-06-01T00:00:00.000Z')
  legacy
    .prepare(
      'INSERT INTO projects (project_id, product_id, seq_no, name, create_time, update_time) VALUES (?, ?, 1, ?, ?, ?)',
    )
    .run('proj-legacy', 'prod-legacy', '老项目', '2025-06-01T00:00:00.000Z', '2025-06-01T00:00:00.000Z')
  legacy
    .prepare(
      'INSERT INTO workitems (id, project_id, title, state, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run('wi-legacy', 'proj-legacy', '老工单', 'queued', '2025-06-01T00:00:00.000Z', '2025-06-01T00:00:00.000Z')
  closeTracked(legacy)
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
    expect(working?.lease_id).toBe('lease-wi-1')
    expect(working?.attempt).toBe(0)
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
    expect(legacyRow?.max_attempts).toBe(300)
    expect(legacyRow?.requires_review).toBe(1)
    expect(legacyRow?.lease_id).toBeNull()
    const legacyProject = db.prepare('SELECT * FROM projects WHERE project_id = ?').get('proj-legacy')
    expect(legacyProject?.status).toBe('open')
    expect(legacyProject?.seq_no).toBe(1)
  })

  it('升级后能正常读写，再迁移一次还是清的', () => {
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

    // 补过列的库再迁移一次：补列默认值与声明不打架（不会被当成漂移）
    expect(() => migrate(db)).not.toThrow()
    expect(db.prepare('SELECT count(*) AS total FROM workitems').get()?.total).toBe(2)
  })
})

describe('约束漂移的老库不静默成功', () => {
  /** 只建一张表的老库：其它表缺着（`migrate` 会建），把漂移限制在这个表上。 */
  function legacyWith(fileName: string, ddl: string): DatabaseSync {
    const legacy = tracked(new DatabaseSync(path.join(dir, fileName)))
    legacy.exec(ddl)
    return legacy
  }

  it('老库的 state 列少了 CHECK：迁移报错并点名，不写版本号也不补列', () => {
    const db = legacyWith(
      'drift-check.db',
      [
        'CREATE TABLE "workitems" (',
        '  "id" TEXT PRIMARY KEY NOT NULL,',
        '  "project_id" TEXT NOT NULL REFERENCES projects(project_id),',
        '  "title" TEXT NOT NULL,',
        "  \"state\" TEXT NOT NULL DEFAULT 'queued',",
        '  "created_at" TEXT NOT NULL,',
        '  "updated_at" TEXT NOT NULL',
        ')',
      ].join('\n'),
    )
    const error = thrown(() => {
      migrate(db)
    })
    expect(error).toBeInstanceOf(StoreMigrationError)
    expect(error.message).toContain('CHECK 不一致')
    expect(error.message).toContain('workitems')
    expect(error.message).toContain("statein('queued','working','in_review','done','failed','cancelled')")
    // 失败的迁移整段回滚：版本号没涨，缺的列也没补
    expect(readUserVersion(db)).toBe(0)
    expect(columnsOf(db, 'workitems')).not.toContain('lease_id')
  })

  it('老库的 project_id 少了外键：迁移报错并点名缺的 REFERENCES', () => {
    const db = legacyWith(
      'drift-fk.db',
      [
        'CREATE TABLE "workitems" (',
        '  "id" TEXT PRIMARY KEY NOT NULL,',
        '  "project_id" TEXT NOT NULL,',
        '  "title" TEXT NOT NULL,',
        "  \"state\" TEXT NOT NULL DEFAULT 'queued' " + STATE_CHECK + ',',
        '  "created_at" TEXT NOT NULL,',
        '  "updated_at" TEXT NOT NULL',
        ')',
      ].join('\n'),
    )
    const error = thrown(() => {
      migrate(db)
    })
    expect(error).toBeInstanceOf(StoreMigrationError)
    expect(error.message).toContain('外键不一致')
    expect(error.message).toContain('projects(project_id)')
    expect(readUserVersion(db)).toBe(0)
  })

  it('老库的 projects 少了表级 UNIQUE (product_id, seq_no)：迁移报错', () => {
    const db = legacyWith(
      'drift-unique.db',
      [
        'CREATE TABLE "projects" (',
        '  "project_id" TEXT PRIMARY KEY NOT NULL,',
        '  "product_id" TEXT NOT NULL REFERENCES products(product_id),',
        '  "seq_no" INTEGER NOT NULL CHECK (seq_no >= 1),',
        '  "name" TEXT NOT NULL,',
        '  "create_time" TEXT NOT NULL,',
        '  "update_time" TEXT NOT NULL',
        ')',
      ].join('\n'),
    )
    const error = thrown(() => {
      migrate(db)
    })
    expect(error).toBeInstanceOf(StoreMigrationError)
    expect(error.message).toContain('projects 的唯一约束不一致')
    expect(error.message).toContain('product_id, seq_no')
  })

  it('老库的 NOT NULL 与默认值不符：迁移报错并逐列点名', () => {
    const db = legacyWith(
      'drift-column.db',
      [
        'CREATE TABLE "workitems" (',
        '  "id" TEXT PRIMARY KEY NOT NULL,',
        '  "project_id" TEXT NOT NULL REFERENCES projects(project_id),',
        '  "title" TEXT,',
        '  "state" TEXT NOT NULL ' + STATE_CHECK + ',',
        '  "created_at" TEXT NOT NULL,',
        '  "updated_at" TEXT NOT NULL',
        ')',
      ].join('\n'),
    )
    const error = thrown(() => {
      migrate(db)
    })
    expect(error).toBeInstanceOf(StoreMigrationError)
    expect(error.message).toContain('workitems.title NOT NULL 不一致')
    expect(error.message).toContain('workitems.state 默认值不一致')
  })

  it('workitems.max_attempts 的旧默认值 3 兼容升级（不当作结构漂移）', () => {
    const db = tracked(openStore(path.join(dir, 'legacy-default.db')))
    for (const table of TABLES) {
      db.exec(
        createTableSql(table).replace('"max_attempts" INTEGER NOT NULL DEFAULT 300', '"max_attempts" INTEGER NOT NULL DEFAULT 3'),
      )
    }
    expect(() => migrate(db)).not.toThrow()
    const row = db.prepare("SELECT dflt_value FROM pragma_table_info('workitems') WHERE name = 'max_attempts'").get()
    expect(row?.dflt_value).toBe('3')
    expect(readUserVersion(db)).toBe(1)
  })

  it('老库多出未声明的列：迁移报错（本模块不删列）', () => {
    const db = legacyWith(
      'drift-extra.db',
      [
        'CREATE TABLE "workitems" (',
        '  "id" TEXT PRIMARY KEY NOT NULL,',
        '  "project_id" TEXT NOT NULL REFERENCES projects(project_id),',
        '  "title" TEXT NOT NULL,',
        "  \"state\" TEXT NOT NULL DEFAULT 'queued' " + STATE_CHECK + ',',
        '  "created_at" TEXT NOT NULL,',
        '  "updated_at" TEXT NOT NULL,',
        '  "legacy_note" TEXT',
        ')',
      ].join('\n'),
    )
    const error = thrown(() => {
      migrate(db)
    })
    expect(error).toBeInstanceOf(StoreMigrationError)
    expect(error.message).toContain('workitems.legacy_note')
    expect(error.message).toContain('库里多出未声明的列')
  })

  it('同名索引的定义与声明不符（少了 UNIQUE / WHERE）：迁移报错并点名索引', () => {
    const db = tracked(openStoreAndMigrate(path.join(dir, 'drift-index.db')))
    db.exec('DROP INDEX "ux_workitems_session_working"')
    db.exec('CREATE INDEX "ux_workitems_session_working" ON "workitems" ("project_id", "to")')
    const error = thrown(() => {
      migrate(db)
    })
    expect(error).toBeInstanceOf(StoreMigrationError)
    expect(error.message).toContain('索引 ux_workitems_session_working 定义不一致')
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
    expect(() => addColumnSql(table, { name: 'id', type: 'TEXT', primaryKey: true, notNull: true })).toThrow(/主键/)
    expect(() =>
      addColumnSql(table, { name: 'workitem_id', type: 'TEXT', notNull: true, references: 'workitems(id)' }),
    ).toThrow(/外键/)
    expect(() => addColumnSql(table, { name: 'chat_id', type: 'TEXT', notNull: true })).toThrow(/填充默认值/)
  })

  it('老库缺的是唯一列时，整个迁移抛 StoreMigrationError 而不是装作成功', () => {
    const file = path.join(dir, 'legacy-card.db')
    const legacy = tracked(new DatabaseSync(file))
    legacy.exec(
      [
        'CREATE TABLE "im_card" (',
        '  "workitem_id" TEXT PRIMARY KEY NOT NULL REFERENCES workitems(id),',
        '  "chat_id" TEXT NOT NULL,',
        '  "fingerprint" TEXT NOT NULL,',
        '  "version" INTEGER NOT NULL DEFAULT 0,',
        '  "sent_at" TEXT NOT NULL,',
        '  "rendered_at" TEXT NOT NULL,',
        '  "closed_at" TEXT',
        ')',
      ].join('\n'),
    )
    const error = thrown(() => {
      migrate(legacy)
    })
    expect(error).toBeInstanceOf(StoreMigrationError)
    expect(error.message).toContain('im_card.message_id')
    // 失败的迁移整段回滚：版本号没涨，缺的列也没补
    expect(readUserVersion(legacy)).toBe(0)
    expect(columnsOf(legacy, 'im_card')).not.toContain('message_id')
  })

  it('唯一索引建不起来时抛 StoreMigrationError 并点名索引与冲突', () => {
    const db = tracked(openStoreAndMigrate(path.join(dir, 'index-conflict.db')))
    db.exec('DROP INDEX "ux_workitems_session_working"')
    seedProduct(db, 'prod-1')
    seedProject(db, 'proj-1', 'prod-1')
    // 索引被删之后，同 session 可以塞进两条 working；重建唯一索引时才会撞
    insertWorkitem(db, { id: 'wi-1', projectId: 'proj-1', to: 'dev', state: 'working' })
    insertWorkitem(db, { id: 'wi-2', projectId: 'proj-1', to: 'dev', state: 'working' })

    const error = thrown(() => {
      migrate(db)
    })
    expect(error).toBeInstanceOf(StoreMigrationError)
    expect(error.message).toContain('建索引 ux_workitems_session_working')
    expect(error.message).toContain('UNIQUE constraint failed')
    const index = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'ux_workitems_session_working'")
      .get()
    expect(index).toBeUndefined()
  })
})
