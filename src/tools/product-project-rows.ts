/**
 * 产品 / 项目的落库映射：`products` / `projects` 行 ↔ 领域实体。
 *
 * 这里不校验业务规则、不开事务——事务在唯一的写入入口（`product-project-tools.ts` 导出的
 * `writeProduct` / `writeProject`）里开，校验在那边与 `src/domain/product-project.ts` 做；
 * 后续的写路径（改产品、重开项目等）也走那两个入口，别在本文件开事务或绕过它们直接写表。
 *
 * 口径（同 `src/store/schema.ts` 与 `wiki/modules/store.md`）：
 * - 时间是 RFC3339 毫秒 UTC 字符串（`create_time` / `update_time` / `closed_at`），SQL 按字典序比较；
 * - `description` / `license` / `closed_at` 是可空列，读回来是 `string | null`；
 * - `projects.status` 读出来不是 open / closed 抛 `ProductProjectError('corrupt')`，不当静默兜底
 *   （有人绕过写入入口改了库）；
 * - 列表顺序一律**新建倒序**（`create_time DESC`，同时间按业务 id 定序）：页面要的是「最新在前」；
 *   与 `workitem_list` 的 FIFO（`created_at ASC`）不同——那份顺序是派发队列的顺序，不是页面的顺序。
 */
import type { DatabaseSync } from 'node:sqlite'
import {
  ProductProjectError,
  isProjectStatus,
  type Product,
  type Project,
  type ProjectStatus,
} from '../domain/product-project.js'

/** `project_list` 的过滤条件（都已校验过；两项都可省）。 */
export interface ProjectListFilters {
  product_id?: string
  status?: ProjectStatus
}

function asRecord(row: unknown): Record<string, unknown> {
  return row as Record<string, unknown>
}

function textOf(value: unknown): string {
  return value === null || value === undefined ? '' : String(value)
}

function nullableTextOf(value: unknown): string | null {
  return value === null || value === undefined ? null : String(value)
}

function rowToProduct(raw: unknown): Product {
  const row = asRecord(raw)
  return {
    product_id: textOf(row.product_id),
    name: textOf(row.name),
    git_url: textOf(row.git_url),
    description: nullableTextOf(row.description),
    license: nullableTextOf(row.license),
    create_time: textOf(row.create_time),
    update_time: textOf(row.update_time),
  }
}

function rowToProject(raw: unknown): Project {
  const row = asRecord(raw)
  const projectId = textOf(row.project_id)
  const status = textOf(row.status)
  if (!isProjectStatus(status)) {
    throw new ProductProjectError(
      'corrupt',
      'projects.status（项目 ' + projectId + '）不是合法状态：' + JSON.stringify(status),
      'status',
    )
  }
  return {
    project_id: projectId,
    product_id: textOf(row.product_id),
    seq_no: Number(row.seq_no),
    name: textOf(row.name),
    context_md: textOf(row.context_md),
    status,
    create_time: textOf(row.create_time),
    update_time: textOf(row.update_time),
    closed_at: nullableTextOf(row.closed_at),
  }
}

/** 按 `product_id` 读一条产品；不存在返回 `null`。 */
export function readProduct(db: DatabaseSync, productId: string): Product | null {
  const row = db.prepare('SELECT * FROM products WHERE product_id = ?').get(productId)
  return row === undefined ? null : rowToProduct(row)
}

/** 列出全部产品：新建倒序（`create_time DESC`），同时间按 `product_id` 定序。 */
export function listProducts(db: DatabaseSync): Product[] {
  const rows = db
    .prepare('SELECT * FROM products ORDER BY create_time DESC, product_id ASC')
    .all()
  return rows.map((row) => rowToProduct(row))
}

/** 写一行 `products`（整行覆盖；`exists` 决定 INSERT 还是 UPDATE）。必须在写入入口的事务里调用。 */
export function persistProduct(db: DatabaseSync, record: Product, exists: boolean): void {
  if (exists) {
    db.prepare(
      'UPDATE products SET name = ?, git_url = ?, description = ?, license = ?,' +
        ' create_time = ?, update_time = ? WHERE product_id = ?',
    ).run(
      record.name,
      record.git_url,
      record.description,
      record.license,
      record.create_time,
      record.update_time,
      record.product_id,
    )
    return
  }
  db.prepare(
    'INSERT INTO products (product_id, name, git_url, description, license, create_time, update_time)' +
      ' VALUES (?, ?, ?, ?, ?, ?, ?)',
  ).run(
    record.product_id,
    record.name,
    record.git_url,
    record.description,
    record.license,
    record.create_time,
    record.update_time,
  )
}

/** 按 `project_id` 读一条项目；不存在返回 `null`。 */
export function readProject(db: DatabaseSync, projectId: string): Project | null {
  const row = db.prepare('SELECT * FROM projects WHERE project_id = ?').get(projectId)
  return row === undefined ? null : rowToProject(row)
}

/**
 * 按过滤条件列出项目：新建倒序（`create_time DESC`），同时间按 `project_id` 定序。
 * 过滤条件都不给就是全部；查不到就是空数组（不报错）。
 */
export function listProjects(db: DatabaseSync, filters: ProjectListFilters = {}): Project[] {
  const where: string[] = []
  const params: string[] = []
  if (filters.product_id !== undefined) {
    where.push('product_id = ?')
    params.push(filters.product_id)
  }
  if (filters.status !== undefined) {
    where.push('status = ?')
    params.push(filters.status)
  }
  let sql = 'SELECT * FROM projects'
  if (where.length > 0) sql += ' WHERE ' + where.join(' AND ')
  sql += ' ORDER BY create_time DESC, project_id ASC'
  const rows = db.prepare(sql).all(...params)
  return rows.map((row) => rowToProject(row))
}

/** 写一行 `projects`（整行覆盖；`exists` 决定 INSERT 还是 UPDATE）。必须在写入入口的事务里调用。 */
export function persistProject(db: DatabaseSync, record: Project, exists: boolean): void {
  if (exists) {
    db.prepare(
      'UPDATE projects SET product_id = ?, seq_no = ?, name = ?, context_md = ?, status = ?,' +
        ' create_time = ?, update_time = ?, closed_at = ? WHERE project_id = ?',
    ).run(
      record.product_id,
      record.seq_no,
      record.name,
      record.context_md,
      record.status,
      record.create_time,
      record.update_time,
      record.closed_at,
      record.project_id,
    )
    return
  }
  db.prepare(
    'INSERT INTO projects (project_id, product_id, seq_no, name, context_md, status,' +
      ' create_time, update_time, closed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(
    record.project_id,
    record.product_id,
    record.seq_no,
    record.name,
    record.context_md,
    record.status,
    record.create_time,
    record.update_time,
    record.closed_at,
  )
}

/** 产品在不在（`products` 有这一行）；外键会拦，但错误信息不如自己查的清楚。 */
export function productExists(db: DatabaseSync, productId: string): boolean {
  const row = db.prepare('SELECT 1 AS found FROM products WHERE product_id = ?').get(productId)
  return row !== undefined
}

/**
 * 该产品下一个可用的 `seq_no`：`COALESCE(MAX(seq_no), 0) + 1`。
 *
 * **必须在写事务里调用**：这个 SELECT 只在持写锁时才稳定（`BEGIN IMMEDIATE` 一进来就拿锁），
 * 否则两个并发建项目可能取到同一个号，撞 `UNIQUE(product_id, seq_no)`。口径同平台原实现的 `NextSeqNo`。
 */
export function nextProjectSeqNo(db: DatabaseSync, productId: string): number {
  const row = db
    .prepare('SELECT COALESCE(MAX(seq_no), 0) + 1 AS next FROM projects WHERE product_id = ?')
    .get(productId)
  return Number(asRecord(row).next)
}
