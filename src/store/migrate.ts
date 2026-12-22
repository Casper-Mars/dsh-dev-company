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

/** 迁移没法就地收敛时抛这个：库版本比代码新、老库缺的列 SQLite 加不了、约束漂移、索引建不起来。 */
export class StoreMigrationError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = 'StoreMigrationError'
  }
}

/**
 * 把库迁到当前 schema：先比对现状，再缺表建表、老表补齐缺列、建索引、写 schema 版本号。
 *
 * 幂等：每一步都先看现状再动手（`CREATE TABLE` / `CREATE INDEX` 带 `IF NOT EXISTS`，补列前查
 * `PRAGMA table_info`），重复执行不报错，也不动已有数据。
 *
 * 只做三件事：加表、加列、加索引。其余差异（列类型 / NOT NULL / 默认值 / 列级与表级 CHECK、
 * 主键、唯一约束、外键、多余列、同名索引的定义）`ALTER TABLE` 改不动，`migrate` 比对出来后
 * 抛 `StoreMigrationError`，**不静默放行**——否则新库会拒、老库会放，同一份声明两套行为。
 * 这类库要么重建表，要么单独写一个重建迁移。
 *
 * 比对范围就是 `TABLES` 与 `INDEXES` 里声明的六张表、八个索引：库里多出来的表或索引（别的
 * 模块建的）不在比对范围，既不会报错也不会被动。
 *
 * 整段 DDL 在一个 `BEGIN IMMEDIATE` 事务里：中途失败就整段回滚，库停在迁移前的样子，
 * 不会留下「加了一半」的 schema。因此不要在已经开着的事务里调用它。
 */
export function migrate(db: DatabaseSync): void {
  withImmediateTransaction(db, () => {
    const current = readUserVersion(db)
    if (current > SCHEMA_VERSION) {
      throw new StoreMigrationError(
        '库的 schema 版本是 ' + current + '，高于本代码支持的 ' + SCHEMA_VERSION + '：先用新代码，或换一个新库',
      )
    }
    const drifts: string[] = []
    for (const table of TABLES) drifts.push(...detectTableDrift(db, table))
    drifts.push(...detectIndexDrift(db))
    if (drifts.length > 0) {
      throw new StoreMigrationError(
        '库里现有结构与声明不一致，这些差异 ALTER TABLE 改不动（不静默放行，需要重建表或补一个重建迁移）：\n  - ' +
          drifts.join('\n  - '),
      )
    }
    for (const table of TABLES) reconcileTable(db, table)
    for (const index of INDEXES) {
      try {
        db.exec(index.sql)
      } catch (error) {
        throw new StoreMigrationError(
          '建索引 ' + index.name + '（' + index.table + ' 表）失败：' + describeError(error) + '；先清掉冲突数据或换一个新库',
          { cause: error },
        )
      }
    }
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

/** 建表或补列，让表与声明一致（约束差异在这之前已被 detectTableDrift 拦住）。 */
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

/** 库里一列的实际情况（`PRAGMA table_info` 的字段整理成好比较的形状）。 */
interface ColumnFact {
  name: string
  type: string
  notNull: boolean
  /** `DEFAULT` 的字面量文本；没写默认值是 null */
  defaultValue: string | null
  /** 主键里的序号，0 表示不是主键列 */
  pk: number
}

function columnFacts(db: DatabaseSync, table: string): ColumnFact[] {
  const rows = db.prepare('PRAGMA table_info(' + quoteIdent(table) + ')').all()
  return rows.map((row) => ({
    name: String(row.name),
    type: String(row.type).toUpperCase(),
    notNull: Number(row.notnull) === 1,
    defaultValue: row.dflt_value === null || row.dflt_value === undefined ? null : String(row.dflt_value),
    pk: Number(row.pk),
  }))
}

/**
 * 比对一张表的声明与现状，返回差异描述（空数组 = 一致）。
 *
 * 表还不存在时返回空数组（`reconcileTable` 会建表）；缺列不算漂移（那由补列处理），只比
 * 「库里已经有的列 / 约束」与「声明」。
 */
function detectTableDrift(db: DatabaseSync, table: TableSpec): string[] {
  if (!tableExists(db, table.name)) return []
  const facts = columnFacts(db, table.name)
  const byName = new Map(facts.map((fact) => [fact.name, fact]))
  const declared = new Set(table.columns.map((column) => column.name))
  const drifts: string[] = []

  for (const fact of facts) {
    if (!declared.has(fact.name)) {
      drifts.push(table.name + '.' + fact.name + '：库里多出未声明的列（本模块不删列，需要重建表）')
    }
  }

  for (const column of table.columns) {
    const fact = byName.get(column.name)
    if (fact === undefined) continue
    const target = table.name + '.' + column.name
    if (fact.type !== column.type) {
      drifts.push(target + ' 类型不一致：声明 ' + column.type + '，库里 ' + fact.type)
    }
    const declaredNotNull = column.notNull === true
    if (fact.notNull !== declaredNotNull) {
      drifts.push(target + ' NOT NULL 不一致：声明 ' + declaredNotNull + '，库里 ' + fact.notNull)
    }
    const acceptedDefaults = acceptableDefaults(column).map((value) => (value === null ? null : normalizeSql(value)))
    const actualDefault = fact.defaultValue === null ? null : normalizeSql(fact.defaultValue)
    if (!acceptedDefaults.includes(actualDefault)) {
      drifts.push(
        target +
          ' 默认值不一致：声明 ' +
          formatDefault(column.default ?? null) +
          '（迁移补列时允许 ' +
          formatDefault(column.alterDefault ?? column.default ?? null) +
          '），库里 ' +
          formatDefault(fact.defaultValue),
      )
    }
  }

  drifts.push(...driftOfPrimaryKey(table, facts))
  drifts.push(...driftOfUnique(db, table, byName))
  drifts.push(...driftOfForeignKey(db, table, byName))
  drifts.push(...driftOfCheck(db, table, byName))
  return drifts
}

/**
 * 这一列能接受哪些 `DEFAULT`：
 * - 声明了 `default`：只有它（新库建表与补列都用它）；
 * - 只有 `alterDefault`（补列用的填充值）：null（新库没默认值）或该填充值（补过列的库）；
 * - 都没写：只有 null。
 */
function acceptableDefaults(column: ColumnSpec): (string | null)[] {
  if (column.default !== undefined) return [column.default, ...(column.legacyDefaults ?? [])]
  if (column.alterDefault !== undefined) return [null, column.alterDefault]
  return [null]
}

function driftOfPrimaryKey(table: TableSpec, facts: ColumnFact[]): string[] {
  const declared =
    table.primaryKey !== undefined
      ? [...table.primaryKey]
      : table.columns.filter((column) => column.primaryKey === true).map((column) => column.name)
  const known = new Set(facts.map((fact) => fact.name))
  const missing = declared.filter((name) => !known.has(name))
  if (missing.length > 0) {
    return [table.name + ' 主键缺列 ' + missing.join(', ') + '：ALTER TABLE 加不了主键列，只能重建表']
  }
  const actual = facts
    .filter((fact) => fact.pk > 0)
    .sort((a, b) => a.pk - b.pk)
    .map((fact) => fact.name)
  if (sameTuple(declared, actual)) return []
  return [table.name + ' 主键不一致：声明 [' + declared.join(', ') + ']，库里 [' + actual.join(', ') + ']']
}

function driftOfUnique(db: DatabaseSync, table: TableSpec, byName: Map<string, ColumnFact>): string[] {
  const drifts: string[] = []
  const declared: string[][] = []
  for (const column of table.columns) {
    if (column.unique === true && byName.has(column.name)) declared.push([column.name])
  }
  for (const group of table.unique ?? []) {
    const missing = group.filter((name) => !byName.has(name))
    if (missing.length > 0) {
      drifts.push(
        table.name +
          ' 的唯一约束（' +
          group.join(', ') +
          '）缺列 ' +
          missing.join(', ') +
          '：ALTER TABLE 补不了表级 UNIQUE，只能重建表',
      )
      continue
    }
    declared.push([...group])
  }
  const actual = uniqueGroups(db, table.name)
  if (!sameGroups(declared, actual)) {
    drifts.push(
      table.name +
        ' 的唯一约束不一致：声明 [' +
        formatGroups(declared) +
        ']，库里 [' +
        formatGroups(actual) +
        ']',
    )
  }
  return drifts
}

/** 库里由 `UNIQUE` 约束生成的唯一索引（`origin = 'u'`），每组返回按序号排好的列名。 */
function uniqueGroups(db: DatabaseSync, table: string): string[][] {
  const groups: string[][] = []
  const indexes = db.prepare('PRAGMA index_list(' + quoteIdent(table) + ')').all()
  for (const index of indexes) {
    if (String(index.origin) !== 'u') continue
    const infos = db.prepare('PRAGMA index_info(' + quoteIdent(String(index.name)) + ')').all()
    groups.push(
      infos
        .sort((a, b) => Number(a.seqno) - Number(b.seqno))
        .map((row) => String(row.name)),
    )
  }
  return groups
}

function driftOfForeignKey(db: DatabaseSync, table: TableSpec, byName: Map<string, ColumnFact>): string[] {
  const declared = table.columns
    .filter((column) => column.references !== undefined && byName.has(column.name))
    .map((column) => column.name + '->' + column.references)
  const actual = db
    .prepare('PRAGMA foreign_key_list(' + quoteIdent(table.name) + ')')
    .all()
    .map((row) => String(row.from) + '->' + String(row.table) + '(' + String(row.to) + ')')
  if (sameSet(declared, actual)) return []
  return [
    table.name + ' 的外键不一致：声明 [' + declared.join(', ') + ']，库里 [' + actual.join(', ') + ']',
  ]
}

function driftOfCheck(db: DatabaseSync, table: TableSpec, byName: Map<string, ColumnFact>): string[] {
  const declared: string[] = []
  for (const column of table.columns) {
    if (column.check !== undefined && byName.has(column.name)) declared.push(normalizeSql(column.check))
  }
  for (const check of table.checks ?? []) declared.push(normalizeSql(check))
  const actual = extractChecks(tableSql(db, table.name)).map(normalizeSql)
  if (sameSet(declared, actual)) return []
  return [
    table.name + ' 的 CHECK 不一致：声明 [' + declared.join(' / ') + ']，库里 [' + actual.join(' / ') + ']',
  ]
}

/** 同名索引的现有定义与声明不符时返回差异（索引不存在不算，`migrate` 会建；`IF NOT EXISTS` 会跳过建）。 */
function detectIndexDrift(db: DatabaseSync): string[] {
  const drifts: string[] = []
  for (const index of INDEXES) {
    const row = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = ?").get(index.name)
    if (row === undefined) continue
    const actual = row.sql === null || row.sql === undefined ? '' : String(row.sql)
    if (normalizeSql(actual) === normalizeSql(index.sql)) continue
    drifts.push('索引 ' + index.name + ' 定义不一致：声明 ' + index.sql + '，库里 ' + actual)
  }
  return drifts
}

function tableSql(db: DatabaseSync, table: string): string {
  const row = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table)
  const sql = row === undefined ? undefined : row.sql
  return sql === null || sql === undefined ? '' : String(sql)
}

/**
 * 从建表 SQL 里抠出所有 `CHECK (...)` 的表达式。
 *
 * 轻量扫描：按括号配对取内容，认 `CHECK` 整词。假设 CHECK 的括号里没有再套字符串字面量里的
 * 括号（本模块的 CHECK 都是列比较与 IN 列表，满足这个前提）；不满足时会扫歪，那就落到
 * 「CHECK 不一致」这一步报出来，不会静默放过。
 */
function extractChecks(sql: string): string[] {
  const checks: string[] = []
  const lower = sql.toLowerCase()
  let index = 0
  while (index < lower.length) {
    const found = lower.indexOf('check', index)
    if (found < 0) break
    index = found + 'check'.length
    const before = found === 0 ? ' ' : (lower[found - 1] ?? ' ')
    const after = lower[index] ?? ' '
    if (/[a-z0-9_]/i.test(before) || /[a-z0-9_]/i.test(after)) continue
    let cursor = index
    while (cursor < lower.length && /\s/.test(lower[cursor] ?? '')) cursor++
    if (sql[cursor] !== '(') continue
    let depth = 0
    let end = cursor
    for (; end < sql.length; end++) {
      const char = sql[end]
      if (char === '(') depth++
      else if (char === ')') {
        depth--
        if (depth === 0) break
      }
    }
    if (depth !== 0) break
    checks.push(sql.slice(cursor + 1, end))
    index = end + 1
  }
  return checks
}

/** 比较用的归一化：去掉 `IF NOT EXISTS`、双引号与全部空白，转小写。 */
function normalizeSql(text: string): string {
  return text.replace(/if\s+not\s+exists/gi, '').replaceAll('"', '').replace(/\s+/g, '').toLowerCase()
}

function sameTuple(left: string[], right: string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index])
}

function sameSet(left: string[], right: string[]): boolean {
  return sameTuple([...left].sort(), [...right].sort())
}

function sameGroups(left: string[][], right: string[][]): boolean {
  return sameSet(
    left.map((group) => group.join('+')),
    right.map((group) => group.join('+')),
  )
}

function formatGroups(groups: string[][]): string {
  return groups.map((group) => group.join(', ')).join(' / ')
}

function formatDefault(value: string | null): string {
  return value === null ? '无' : value
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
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
