/**
 * WorkItem 的落库映射：`workitems` 行 ↔ 领域实体，以及 `workitem_deps` 边的读写。
 *
 * 这里不校验业务规则、不开事务——事务在唯一的写入入口（`workitem-tools.ts` 导出的 `writeWorkitem`）里开，
 * 领域校验在那边做；claim / lease sweep 等后续写路径也走那个入口，别在本文件开事务。
 *
 * 口径（同 `src/store/schema.ts` 与 `wiki/modules/store.md`）：
 * - `"from"` / `"to"` 是 SQL 保留字，落 SQL 一律加双引号；
 * - `inputs` / `outputs` 是 JSON 数组字符串，元素 `{ id, title, kind, path }`；
 * - `requires_review` 是 0 / 1；
 * - `blocked_by` 不在 workitems 列里，走 `workitem_deps`；读回来按 JS 默认比较器再排一次，与
 *   `validateBlockedBy` 同口径（SQLite 的 ORDER BY 与 JS 的 sort 不保证同序，别拿它判「集合变没变」）；
 * - 行读不出来（坏 JSON / 非法 state）抛 `WorkitemError('corrupt')`，不当静默兜底。
 */
import type { DatabaseSync } from 'node:sqlite'
import {
  WorkitemError,
  isWorkitemState,
  type WorkItem,
  type WorkitemFile,
  type WorkitemState,
} from '../domain/workitem.js'

/** `workitem_list` 的过滤条件（都已校验过）。 */
export interface WorkitemListFilters {
  project_id?: string
  state?: WorkitemState
  to?: string
  limit?: number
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

function parseFiles(value: unknown, field: string, id: string): WorkitemFile[] {
  const text = textOf(value) === '' ? '[]' : textOf(value)
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new WorkitemError(
      'corrupt',
      'workitems.' + field + '（工单 ' + id + '）不是合法 JSON：库里数据被写坏了',
      field,
    )
  }
  if (!Array.isArray(parsed)) {
    throw new WorkitemError(
      'corrupt',
      'workitems.' + field + '（工单 ' + id + '）不是 JSON 数组：库里数据被写坏了',
      field,
    )
  }
  return parsed as WorkitemFile[]
}

function blockedByOf(db: DatabaseSync, id: string): string[] {
  const rows = db
    .prepare(
      'SELECT blocked_workitem_id FROM workitem_deps WHERE workitem_id = ? ORDER BY blocked_workitem_id',
    )
    .all(id)
  // SQL 的 ORDER BY 只保证取到；与 validateBlockedBy 的 JS sort 同口径，读回后再排一次
  return rows.map((row) => textOf(asRecord(row).blocked_workitem_id)).sort()
}

function rowToWorkitem(db: DatabaseSync, raw: unknown): WorkItem {
  const row = asRecord(raw)
  const id = textOf(row.id)
  const state = textOf(row.state)
  if (!isWorkitemState(state)) {
    throw new WorkitemError(
      'corrupt',
      'workitems.state（工单 ' + id + '）不是合法状态：' + JSON.stringify(state),
      'state',
    )
  }
  return {
    id,
    project_id: textOf(row.project_id),
    title: textOf(row.title),
    input_content: textOf(row.input_content),
    inputs: parseFiles(row.inputs, 'inputs', id),
    from: textOf(row.from),
    to: textOf(row.to),
    state,
    requires_review: Number(row.requires_review) === 1,
    blocked_by: blockedByOf(db, id),
    lease_id: nullableTextOf(row.lease_id),
    lease_until: nullableTextOf(row.lease_until),
    attempt: Number(row.attempt),
    max_attempts: Number(row.max_attempts),
    reason: nullableTextOf(row.reason),
    output_content: textOf(row.output_content),
    outputs: parseFiles(row.outputs, 'outputs', id),
    created_at: textOf(row.created_at),
    updated_at: textOf(row.updated_at),
    started_at: nullableTextOf(row.started_at),
    finished_at: nullableTextOf(row.finished_at),
  }
}

/** 按 id 读一张工单（含 blocked_by）；不存在返回 `null`。 */
export function readWorkitem(db: DatabaseSync, id: string): WorkItem | null {
  const row = db.prepare('SELECT * FROM workitems WHERE id = ?').get(id)
  if (row === undefined) return null
  return rowToWorkitem(db, row)
}

/** 按过滤条件列出工单：`created_at` 升序（FIFO），同时间按 id 定序；`limit` 只给正整数。 */
export function listWorkitems(db: DatabaseSync, filters: WorkitemListFilters): WorkItem[] {
  const where: string[] = []
  const params: Array<string | number> = []
  if (filters.project_id !== undefined) {
    where.push('project_id = ?')
    params.push(filters.project_id)
  }
  if (filters.state !== undefined) {
    where.push('state = ?')
    params.push(filters.state)
  }
  if (filters.to !== undefined) {
    where.push('"to" = ?')
    params.push(filters.to)
  }
  let sql = 'SELECT * FROM workitems'
  if (where.length > 0) sql += ' WHERE ' + where.join(' AND ')
  sql += ' ORDER BY created_at ASC, id ASC'
  if (filters.limit !== undefined) {
    sql += ' LIMIT ?'
    params.push(filters.limit)
  }
  const rows = db.prepare(sql).all(...params)
  return rows.map((row) => rowToWorkitem(db, row))
}

/**
 * 写一行 `workitems`（整行覆盖；`exists` 决定 INSERT 还是 UPDATE）与它的 blocked_by 边。
 *
 * `blockedBy` 为 `undefined` 时不动依赖（例如 submit / cancel）；给了就整份替换
 * （先删该工单的行，再插入新边）。必须在写入入口的事务里调用——外键与 CHECK 由 store 兜底。
 */
export function persistWorkitem(
  db: DatabaseSync,
  record: WorkItem,
  exists: boolean,
  blockedBy: readonly string[] | undefined,
): void {
  const inputs = JSON.stringify(record.inputs)
  const outputs = JSON.stringify(record.outputs)
  const requiresReview = record.requires_review ? 1 : 0
  if (exists) {
    db.prepare(
      'UPDATE workitems SET project_id = ?, title = ?, input_content = ?, inputs = ?, "from" = ?, "to" = ?,' +
        ' state = ?, requires_review = ?, lease_id = ?, lease_until = ?, attempt = ?, max_attempts = ?,' +
        ' reason = ?, output_content = ?, outputs = ?, created_at = ?, updated_at = ?, started_at = ?,' +
        ' finished_at = ? WHERE id = ?',
    ).run(
      record.project_id,
      record.title,
      record.input_content,
      inputs,
      record.from,
      record.to,
      record.state,
      requiresReview,
      record.lease_id,
      record.lease_until,
      record.attempt,
      record.max_attempts,
      record.reason,
      record.output_content,
      outputs,
      record.created_at,
      record.updated_at,
      record.started_at,
      record.finished_at,
      record.id,
    )
  } else {
    db.prepare(
      'INSERT INTO workitems (id, project_id, title, input_content, inputs, "from", "to", state,' +
        ' requires_review, lease_id, lease_until, attempt, max_attempts, reason, output_content,' +
        ' outputs, created_at, updated_at, started_at, finished_at)' +
        ' VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).run(
      record.id,
      record.project_id,
      record.title,
      record.input_content,
      inputs,
      record.from,
      record.to,
      record.state,
      requiresReview,
      record.lease_id,
      record.lease_until,
      record.attempt,
      record.max_attempts,
      record.reason,
      record.output_content,
      outputs,
      record.created_at,
      record.updated_at,
      record.started_at,
      record.finished_at,
    )
  }
  if (blockedBy !== undefined) {
    db.prepare('DELETE FROM workitem_deps WHERE workitem_id = ?').run(record.id)
    const insert = db.prepare(
      'INSERT INTO workitem_deps (workitem_id, blocked_workitem_id) VALUES (?, ?)',
    )
    for (const dep of blockedBy) insert.run(record.id, dep)
  }
}

/** 全图的 blocked_by 边（`workitem_id` → `blocked_workitem_id[]`），给无环校验用。 */
export function readDependencyEdges(db: DatabaseSync): Map<string, string[]> {
  const rows = db
    .prepare('SELECT workitem_id, blocked_workitem_id FROM workitem_deps')
    .all()
  const edges = new Map<string, string[]>()
  for (const raw of rows) {
    const row = asRecord(raw)
    const owner = textOf(row.workitem_id)
    const dep = textOf(row.blocked_workitem_id)
    const list = edges.get(owner)
    if (list === undefined) edges.set(owner, [dep])
    else list.push(dep)
  }
  return edges
}

/** 项目在不在（`projects` 有这一行）；外键会拦，但错误信息不如自己查的清楚。 */
export function projectExists(db: DatabaseSync, projectId: string): boolean {
  const row = db.prepare('SELECT 1 AS found FROM projects WHERE project_id = ?').get(projectId)
  return row !== undefined
}

/** 某张工单属于哪个项目；不存在返回 `undefined`（`blocked_by` 校验用）。 */
export function workitemProjectId(db: DatabaseSync, id: string): string | undefined {
  const row = db.prepare('SELECT project_id FROM workitems WHERE id = ?').get(id)
  return row === undefined ? undefined : textOf(asRecord(row).project_id)
}
