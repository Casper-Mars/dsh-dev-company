/**
 * store 模块的声明式 schema。
 *
 * 六张表与索引一次写全在这里：建表（CREATE TABLE）与老库补列（ALTER TABLE ADD COLUMN）
 * 都由同一份声明生成，避免两份 DDL 漂移。表结构见 `docs/tech-design-workitem-v1.6.md` 第六节。
 *
 * 约定：
 * - 时间是 RFC3339 毫秒 UTC 字符串，SQL 按字典序比较；
 * - 时间列两套命名沿用平台原表：`products` / `projects` / `gate_decisions` 用
 *   `create_time` / `update_time`，`workitems` 用第一节的 `created_at` / `updated_at` /
 *   `started_at` / `finished_at`。不统一，是为了字段名与方案第一节、原表都能按字面查；
 * - 枚举一律 TEXT，取值写进 CHECK（state / status / decision）；
 * - `inputs` / `outputs` 存 JSON 数组字符串，元素 `{ id, title, kind, path }`；
 * - `from` / `to` 是 SQL 保留字，落 SQL 时一律加引号；
 * - 版本号写在 `PRAGMA user_version`，不额外建记录表（迁移后库里就是这六张表）。版本号只是
 *   「库是第几版 schema」的记号，用来拒绝比本代码更新的库；**要不要收敛、收不了就算漂移**，由
 *   `migrate` 把这份声明与库里的实际结构（`PRAGMA table_info` / `index_list` /
 *   `foreign_key_list` / `sqlite_master.sql`）逐项比对决定，不看版本号；
 * - 加表 / 加列 / 加索引、或改了什么约束时，记得把 `SCHEMA_VERSION` +1。
 */

/** 一列的声明。建表与补列共用它，补列需要的填充默认值单列字段。 */
export interface ColumnSpec {
  /** 列名 */
  name: string
  type: 'TEXT' | 'INTEGER'
  primaryKey?: boolean
  notNull?: boolean
  unique?: boolean
  /** SQL 字面量：空串写 "''"、枚举写 "'queued'"、数字写 "0" */
  default?: string
  /** CHECK 表达式，不含 `CHECK` 关键字 */
  check?: string
  /** REFERENCES 子句，例如 `projects(project_id)` */
  references?: string
  /**
   * 老库补这一列时用的默认值（SQLite 给 NOT NULL 列补列必须带默认值）。
   * 新库建表不用它；不填且这一列是 NOT NULL 时，迁移会直接报错。
   */
  alterDefault?: string
  /**
   * 历史版本里这一列用过的 `DEFAULT` 字面量。SQLite 的 ALTER TABLE 改不动默认值，
   * 迁移比对时接受这些旧值（新库仍按 `default` 建表）。
   */
  legacyDefaults?: readonly string[]
}

/**
 * 一张表的声明。
 *
 * 表级约束写成结构化字段（而不是一坨 SQL 文本）：`migrate` 要拿它与库里实际的主键 / 唯一约束
 * 逐组比对，文本没法比。
 */
export interface TableSpec {
  name: string
  columns: readonly ColumnSpec[]
  /** 复合主键（列名，按序）；单列主键写在 `ColumnSpec.primaryKey` 上 */
  primaryKey?: readonly string[]
  /** 跨列唯一约束（每组列名按序） */
  unique?: readonly (readonly string[])[]
  /** 跨列 CHECK 表达式，不含 `CHECK` 关键字 */
  checks?: readonly string[]
}

/** 一个索引的声明。DDL 自带 `IF NOT EXISTS`，重复执行安全。 */
export interface IndexSpec {
  name: string
  table: string
  sql: string
}

/**
 * 当前 schema 版本号，迁移后写进 `PRAGMA user_version`。
 *
 * 加表 / 加列 / 加索引、或改约束时 +1。它只用来判断「库是不是比本代码新」（是就拒绝启动），
 * 不参与收敛判断——结构对不对由 `migrate` 逐项比对声明与现状决定。
 */
export const SCHEMA_VERSION = 1

/** 表名与列名一律加双引号（`from` / `to` 是保留字，统一引号省得记哪张表要转义）。 */
export function quoteIdent(name: string): string {
  return '"' + name.replaceAll('"', '""') + '"'
}

/** 建表语句里的一列定义。 */
export function columnDefinition(column: ColumnSpec): string {
  const parts: string[] = [quoteIdent(column.name), column.type]
  if (column.primaryKey === true) parts.push('PRIMARY KEY')
  if (column.notNull === true) parts.push('NOT NULL')
  if (column.unique === true) parts.push('UNIQUE')
  if (column.default !== undefined) parts.push('DEFAULT ' + column.default)
  if (column.check !== undefined) parts.push('CHECK (' + column.check + ')')
  if (column.references !== undefined) parts.push('REFERENCES ' + column.references)
  return parts.join(' ')
}

/** 建表语句（`IF NOT EXISTS`：表已存在时是空操作，迁移的幂等由此保证）。 */
export function createTableSql(table: TableSpec): string {
  const body = table.columns.map(columnDefinition)
  if (table.primaryKey !== undefined) {
    body.push('PRIMARY KEY (' + table.primaryKey.map(quoteIdent).join(', ') + ')')
  }
  for (const group of table.unique ?? []) {
    body.push('UNIQUE (' + group.map(quoteIdent).join(', ') + ')')
  }
  for (const check of table.checks ?? []) {
    body.push('CHECK (' + check + ')')
  }
  return 'CREATE TABLE IF NOT EXISTS ' + quoteIdent(table.name) + ' (\n  ' + body.join(',\n  ') + '\n)'
}

/** 六张表。父子顺序：products → projects → workitems → workitem_deps / gate_decisions / im_card。 */
export const TABLES: readonly TableSpec[] = [
  {
    name: 'products',
    columns: [
      { name: 'product_id', type: 'TEXT', primaryKey: true, notNull: true },
      { name: 'name', type: 'TEXT', notNull: true, alterDefault: "''" },
      { name: 'git_url', type: 'TEXT', notNull: true, alterDefault: "''" },
      { name: 'description', type: 'TEXT' },
      { name: 'license', type: 'TEXT' },
      { name: 'create_time', type: 'TEXT', notNull: true, alterDefault: "''" },
      { name: 'update_time', type: 'TEXT', notNull: true, alterDefault: "''" },
    ],
  },
  {
    name: 'projects',
    columns: [
      { name: 'project_id', type: 'TEXT', primaryKey: true, notNull: true },
      { name: 'product_id', type: 'TEXT', notNull: true, references: 'products(product_id)' },
      { name: 'seq_no', type: 'INTEGER', notNull: true, check: 'seq_no >= 1', alterDefault: '1' },
      { name: 'name', type: 'TEXT', notNull: true, alterDefault: "''" },
      { name: 'context_md', type: 'TEXT', notNull: true, default: "''" },
      {
        name: 'status',
        type: 'TEXT',
        notNull: true,
        default: "'open'",
        check: "status IN ('open', 'closed')",
      },
      { name: 'create_time', type: 'TEXT', notNull: true, alterDefault: "''" },
      { name: 'update_time', type: 'TEXT', notNull: true, alterDefault: "''" },
      { name: 'closed_at', type: 'TEXT' },
    ],
    unique: [['product_id', 'seq_no']],
  },
  {
    name: 'workitems',
    columns: [
      { name: 'id', type: 'TEXT', primaryKey: true, notNull: true },
      { name: 'project_id', type: 'TEXT', notNull: true, references: 'projects(project_id)' },
      { name: 'title', type: 'TEXT', notNull: true, alterDefault: "''" },
      { name: 'input_content', type: 'TEXT', notNull: true, default: "''" },
      { name: 'inputs', type: 'TEXT', notNull: true, default: "'[]'" },
      { name: 'from', type: 'TEXT', notNull: true, alterDefault: "''" },
      { name: 'to', type: 'TEXT', notNull: true, alterDefault: "''" },
      {
        name: 'state',
        type: 'TEXT',
        notNull: true,
        default: "'queued'",
        check: "state IN ('queued', 'working', 'in_review', 'done', 'failed', 'cancelled')",
      },
      {
        name: 'requires_review',
        type: 'INTEGER',
        notNull: true,
        default: '1',
        check: 'requires_review IN (0, 1)',
      },
      { name: 'lease_id', type: 'TEXT' },
      { name: 'lease_until', type: 'TEXT' },
      { name: 'attempt', type: 'INTEGER', notNull: true, default: '0', check: 'attempt >= 0' },
      {
        name: 'max_attempts',
        type: 'INTEGER',
        notNull: true,
        default: '300',
        legacyDefaults: ['3'],
        check: 'max_attempts > 0',
      },
      { name: 'reason', type: 'TEXT' },
      { name: 'output_content', type: 'TEXT', notNull: true, default: "''" },
      { name: 'outputs', type: 'TEXT', notNull: true, default: "'[]'" },
      { name: 'created_at', type: 'TEXT', notNull: true, alterDefault: "''" },
      { name: 'updated_at', type: 'TEXT', notNull: true, alterDefault: "''" },
      { name: 'started_at', type: 'TEXT' },
      { name: 'finished_at', type: 'TEXT' },
    ],
  },
  {
    name: 'workitem_deps',
    columns: [
      { name: 'workitem_id', type: 'TEXT', notNull: true, references: 'workitems(id)' },
      { name: 'blocked_workitem_id', type: 'TEXT', notNull: true, references: 'workitems(id)' },
    ],
    primaryKey: ['workitem_id', 'blocked_workitem_id'],
    checks: ['"workitem_id" <> "blocked_workitem_id"'],
  },
  {
    name: 'gate_decisions',
    columns: [
      { name: 'id', type: 'INTEGER', primaryKey: true },
      { name: 'workitem_id', type: 'TEXT', notNull: true, references: 'workitems(id)' },
      {
        name: 'decision',
        type: 'TEXT',
        notNull: true,
        check: "decision IN ('approve', 'reject')",
        alterDefault: "'reject'",
      },
      { name: 'decided_by', type: 'TEXT', notNull: true, alterDefault: "''" },
      { name: 'reason', type: 'TEXT' },
      { name: 'create_time', type: 'TEXT', notNull: true, alterDefault: "''" },
    ],
  },
  {
    name: 'im_card',
    columns: [
      { name: 'workitem_id', type: 'TEXT', primaryKey: true, notNull: true, references: 'workitems(id)' },
      { name: 'message_id', type: 'TEXT', notNull: true, unique: true },
      { name: 'chat_id', type: 'TEXT', notNull: true, alterDefault: "''" },
      { name: 'fingerprint', type: 'TEXT', notNull: true, alterDefault: "''" },
      { name: 'version', type: 'INTEGER', notNull: true, default: '0' },
      { name: 'sent_at', type: 'TEXT', notNull: true, alterDefault: "''" },
      { name: 'rendered_at', type: 'TEXT', notNull: true, alterDefault: "''" },
      { name: 'closed_at', type: 'TEXT' },
    ],
  },
]

/** 索引。`ux_workitems_session_working` 是读工单时最依赖的一条：同一 (project_id, to) 只允许一条 working。 */
export const INDEXES: readonly IndexSpec[] = [
  {
    name: 'ix_projects_product',
    table: 'projects',
    sql: 'CREATE INDEX IF NOT EXISTS "ix_projects_product" ON "projects" ("product_id", "seq_no")',
  },
  {
    name: 'ix_projects_status',
    table: 'projects',
    sql: 'CREATE INDEX IF NOT EXISTS "ix_projects_status" ON "projects" ("status", "update_time")',
  },
  {
    name: 'ix_workitems_board',
    table: 'workitems',
    sql: 'CREATE INDEX IF NOT EXISTS "ix_workitems_board" ON "workitems" ("project_id", "state", "created_at")',
  },
  {
    name: 'ix_workitems_lease',
    table: 'workitems',
    sql: 'CREATE INDEX IF NOT EXISTS "ix_workitems_lease" ON "workitems" ("state", "lease_until")',
  },
  {
    name: 'ux_workitems_session_working',
    table: 'workitems',
    sql:
      'CREATE UNIQUE INDEX IF NOT EXISTS "ux_workitems_session_working" ON "workitems" ("project_id", "to")' +
      " WHERE \"state\" = 'working'",
  },
  {
    name: 'ix_workitem_deps_upstream',
    table: 'workitem_deps',
    sql: 'CREATE INDEX IF NOT EXISTS "ix_workitem_deps_upstream" ON "workitem_deps" ("blocked_workitem_id")',
  },
  {
    name: 'ix_gate_decisions_workitem',
    table: 'gate_decisions',
    sql: 'CREATE INDEX IF NOT EXISTS "ix_gate_decisions_workitem" ON "gate_decisions" ("workitem_id", "id")',
  },
  {
    name: 'ix_im_card_open',
    table: 'im_card',
    sql: 'CREATE INDEX IF NOT EXISTS "ix_im_card_open" ON "im_card" ("closed_at")',
  },
]
