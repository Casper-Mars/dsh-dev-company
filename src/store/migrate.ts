import type { DatabaseSync } from 'node:sqlite'
import { openStore, withImmediateTransaction } from './connection.js'
import {
  INDEXES,
  SCHEMA_VERSION,
  TABLES,
  createTableSql,
  quoteIdent,
  type ColumnSpec,
  type TableSpec,
} from './schema.js'

/** 迁移没法就地收敛时抛这个：库版本比代码新，或老库缺的列 SQLite 加不了（主键 / 唯一 / 外键）。 */
export class StoreMigrationError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = 'StoreMigrationError'
  }
}

/**
 * 把库迁到当前 schema：缺表建表、老表补齐缺列、建索引、写 schema 版本号。
 *
 * 幂等：每一步都先看现状再动手（CREATE TABLE / CREATE INDEX 带 `IF NOT EXISTS`，补列前查
 * `PRAGMA table_info`），重复执行不报错，也不动已有数据。
 *
 * 只做三件事：加表、加列、加索引。表级约束（复合主键 / 跨列 UNIQUE）与列类型、CHECK 的变更
 * 不做原地收敛——老表缺这些约束时得重建表，本模块直接不碰。
 *
 * 整段 DDL 在一个 `BEGIN IMMEDIATE` 事务里：中途失败就整段回滚，库停在迁移前的样子，
 * 不会留下「加了一半」的 schema。因此不要在已经开着的事务里调用它。
 */
export function migrate(db: DatabaseSync): void {
  const current = readUserVersion(db)
  if (current > SCHEMA_VERSION) {
    throw new StoreMigrationError(
      '库的 schema 版本是 ' + current + '，高于本代码支持的 ' + SCHEMA_VERSION + '：先用新代码，或换一个新库',
    )
  }
  withImmediateTransaction(db, () => {
    for (const table of TABLES) reconcileTable(db, table)
    for (const index of INDEXES) db.exec(index.sql)
    if (current !== SCHEMA_VERSION) db.exec('PRAGMA user_version = ' + SCHEMA_VERSION)
  })
}

/** 打开连接 + 设置连接参数 + 迁移；迁移失败时关掉连接再抛，不留半开的句柄。 */
export function openStoreAndMigrate(path: string): DatabaseSync {
  const db = openStore(path)
  try {
    migrate(db)
  } catch (error) {
    db.close()
    throw error
  }
  return db
}

/** 建表或补列，让表与声明一致。 */
function reconcileTable(db: DatabaseSync, table: TableSpec): void {
  if (!tableExists(db, table.name)) {
    db.exec(createTableSql(table))
    return
  }
  const existing = new Set(columnNames(db, table.name))
  for (const column of table.columns) {
    if (existing.has(column.name)) continue
    db.exec(addColumnSql(table, column))
  }
}

function tableExists(db: DatabaseSync, table: string): boolean {
  const row = db.prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = ?").get(table)
  return row !== undefined
}

function columnNames(db: DatabaseSync, table: string): string[] {
  const rows = db.prepare('PRAGMA table_info(' + quoteIdent(table) + ')').all()
  return rows.map((row) => String(row.name))
}

/** schema 版本号（`PRAGMA user_version`；没写过是 0）。 */
export function readUserVersion(db: DatabaseSync): number {
  const row = db.prepare('PRAGMA user_version').get()
  const value = row === undefined ? undefined : row.user_version
  return typeof value === 'number' ? value : 0
}

/**
 * 给已有的表补一列：`ALTER TABLE ADD COLUMN`。
 *
 * SQLite 的限制决定了几种列补不了，遇到就抛 `StoreMigrationError`，不静默跳过：
 * 主键列、UNIQUE 列、没写填充默认值的 NOT NULL 列、以及 NOT NULL 的外键列。
 */
export function addColumnSql(table: TableSpec, column: ColumnSpec): string {
  const target = table.name + '.' + column.name
  if (column.primaryKey === true) {
    throw new StoreMigrationError('老库缺主键列 ' + target + '：ALTER TABLE 加不了主键，只能重建表')
  }
  if (column.unique === true) {
    throw new StoreMigrationError('老库缺唯一列 ' + target + '：ALTER TABLE 加不了 UNIQUE 列，只能重建表')
  }
  if (column.references !== undefined && column.notNull === true) {
    throw new StoreMigrationError(
      '老库缺外键列 ' + target + '：外键列补列必须允许 NULL，NOT NULL 两者不能同时加，只能重建表',
    )
  }
  const fillDefault = column.default ?? column.alterDefault
  if (column.notNull === true && fillDefault === undefined) {
    throw new StoreMigrationError('老库缺 NOT NULL 列 ' + target + '：没写填充默认值（alterDefault），SQLite 加不了')
  }
  const parts: string[] = [quoteIdent(column.name), column.type]
  if (column.notNull === true) parts.push('NOT NULL')
  if (fillDefault !== undefined) parts.push('DEFAULT ' + fillDefault)
  if (column.check !== undefined) parts.push('CHECK (' + column.check + ')')
  if (column.references !== undefined) parts.push('REFERENCES ' + column.references)
  return 'ALTER TABLE ' + quoteIdent(table.name) + ' ADD COLUMN ' + parts.join(' ')
}
