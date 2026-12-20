/**
 * gate_decisions 的落库映射（方案第三节 / 第六节）：审核决定一条一行。
 *
 * 这里不校验业务规则、不开事务——写事务在审核决定的唯一入口（`src/runtime/review.ts` 经
 * `writeWorkitem` 的同一个 `BEGIN IMMEDIATE`）里开，审核字段校验在那边做。
 * 别在本文件开事务：`insertGateDecision` 必须和工单状态迁移同事务提交，否则会出现
 * 「工单动了但没有决定」或「有决定但工单没动」。
 *
 * 口径（同 `src/store/schema.ts`）：
 * - `id` 是 INTEGER 主键（rowid 别名），插入后按 `lastInsertRowid` 读回；
 * - `decision` 只有 `approve` / `reject`（CHECK 兜底），读回不合法抛 `WorkitemError('corrupt')`；
 * - `reason` 可空：通过时没有理由就是 NULL；
 * - 时间是 RFC3339 毫秒 UTC 字符串，按字典序比较。
 */
import type { DatabaseSync } from 'node:sqlite'
import { WorkitemError } from '../domain/workitem.js'
import { asRecord, nullableTextOf, textOf } from '../tools/row-values.js'

/** 审核决定取值，与 `gate_decisions.decision` 的 CHECK 同一份口径。 */
export type GateDecisionValue = 'approve' | 'reject'

/** `gate_decisions` 的一行。 */
export interface GateDecision {
  id: number
  workitem_id: string
  decision: GateDecisionValue
  decided_by: string
  reason: string | null
  create_time: string
}

/** 插入一条审核决定需要的字段（`id` 由库分配）。 */
export interface GateDecisionInput {
  workitem_id: string
  decision: GateDecisionValue
  decided_by: string
  reason: string | null
  create_time: string
}

function rowToGateDecision(raw: unknown): GateDecision {
  const row = asRecord(raw)
  const id = Number(row.id)
  const decision = textOf(row.decision)
  if (decision !== 'approve' && decision !== 'reject') {
    throw new WorkitemError(
      'corrupt',
      'gate_decisions.decision（决定 ' + id + '）不是合法取值：' + JSON.stringify(decision),
      'decision',
    )
  }
  return {
    id,
    workitem_id: textOf(row.workitem_id),
    decision,
    decided_by: textOf(row.decided_by),
    reason: nullableTextOf(row.reason),
    create_time: textOf(row.create_time),
  }
}

/**
 * 写一条审核决定并读回整行。
 *
 * **必须在审核决定的写事务里调用**（工单状态迁移与这一行同事务）：`src/runtime/review.ts` 把它放在
 * `writeWorkitem` 的 plan 回调里——plan 在事务内执行，落库失败（含外键 / CHECK）整笔回滚。
 */
export function insertGateDecision(db: DatabaseSync, input: GateDecisionInput): GateDecision {
  const result = db
    .prepare(
      'INSERT INTO gate_decisions (workitem_id, decision, decided_by, reason, create_time)' +
        ' VALUES (?, ?, ?, ?, ?)',
    )
    .run(input.workitem_id, input.decision, input.decided_by, input.reason, input.create_time)
  const id = Number(result.lastInsertRowid)
  const saved = readGateDecision(db, id)
  if (saved === null) {
    throw new WorkitemError(
      'corrupt',
      'gate_decisions 决定 ' + id + ' 写入后读不到',
      'id',
    )
  }
  return saved
}

/** 按 id 读一条审核决定；不存在返回 `null`。 */
export function readGateDecision(db: DatabaseSync, id: number): GateDecision | null {
  const row = db.prepare('SELECT * FROM gate_decisions WHERE id = ?').get(id)
  return row === undefined ? null : rowToGateDecision(row)
}

/** 一张工单的全部审核决定，按 id 升序（决定发生的先后）。 */
export function listGateDecisions(db: DatabaseSync, workitemId: string): GateDecision[] {
  const rows = db
    .prepare('SELECT * FROM gate_decisions WHERE workitem_id = ? ORDER BY id ASC')
    .all(workitemId)
  return rows.map((row) => rowToGateDecision(row))
}
