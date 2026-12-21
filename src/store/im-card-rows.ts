/**
 * im_card 的落库映射（方案 §5.1 / 第六节）：一工单一张卡片投影。
 *
 * 这里不校验业务规则、不开事务：轮询与回调（`src/im/`）按单条语句读写——每一条 INSERT / UPDATE
 * 自身原子，跨语句没有必须同事务的不变量（卡片先发后记：发送失败下次重试，不会留下脏行）。
 *
 * 口径（同 `src/store/schema.ts`）：
 * - `workitem_id` 是主键（一工单一卡）；重新提交后发新卡时整行 upsert（换掉 message_id、清 closed_at）；
 * - `message_id` 唯一：回调按它找工单；
 * - `closed_at` 非空 = 已关单（工单离开 in_review 后 patch 成终态）；`ix_im_card_open` 按它筛未关的卡；
 * - `fingerprint` 是卡片内容摘要（算口径在 `src/im/poller.ts`），不变就不重发也不 patch；
 * - `version` 保留列，当前写 0（方案没规定卡片版本的语义，见交付说明的未覆盖项）；
 * - 时间是 RFC3339 毫秒 UTC 字符串。
 */
import type { DatabaseSync } from 'node:sqlite'
import { WorkitemError } from '../domain/workitem.js'
import { asRecord, nullableTextOf, textOf } from '../tools/row-values.js'

/** `im_card` 的一行。 */
export interface ImCardRecord {
  workitem_id: string
  message_id: string
  chat_id: string
  fingerprint: string
  version: number
  sent_at: string
  rendered_at: string
  closed_at: string | null
}

function rowToCard(raw: unknown): ImCardRecord {
  const row = asRecord(raw)
  return {
    workitem_id: textOf(row.workitem_id),
    message_id: textOf(row.message_id),
    chat_id: textOf(row.chat_id),
    fingerprint: textOf(row.fingerprint),
    version: Number(row.version),
    sent_at: textOf(row.sent_at),
    rendered_at: textOf(row.rendered_at),
    closed_at: nullableTextOf(row.closed_at),
  }
}

/** 按工单读卡片投影；没有返回 `null`。 */
export function readImCard(db: DatabaseSync, workitemId: string): ImCardRecord | null {
  const row = db.prepare('SELECT * FROM im_card WHERE workitem_id = ?').get(workitemId)
  return row === undefined ? null : rowToCard(row)
}

/** 按 `message_id` 找卡片投影（卡片回调的入口）；没有返回 `null`。 */
export function findImCardByMessageId(db: DatabaseSync, messageId: string): ImCardRecord | null {
  const row = db.prepare('SELECT * FROM im_card WHERE message_id = ?').get(messageId)
  return row === undefined ? null : rowToCard(row)
}

/** 全部卡片投影，按 `workitem_id` 升序（关单顺序确定，不依赖插入顺序）。 */
export function listImCards(db: DatabaseSync): ImCardRecord[] {
  const rows = db.prepare('SELECT * FROM im_card ORDER BY workitem_id ASC').all()
  return rows.map((row) => rowToCard(row))
}

/** 整行 upsert：首次发卡插入，重新发卡替换 message_id / chat_id / fingerprint 并清掉 closed_at。 */
export function upsertImCard(db: DatabaseSync, record: ImCardRecord): ImCardRecord {
  db.prepare(
    'INSERT INTO im_card (workitem_id, message_id, chat_id, fingerprint, version, sent_at, rendered_at, closed_at)' +
      ' VALUES (?, ?, ?, ?, ?, ?, ?, ?)' +
      ' ON CONFLICT(workitem_id) DO UPDATE SET message_id = excluded.message_id, chat_id = excluded.chat_id,' +
      ' fingerprint = excluded.fingerprint, version = excluded.version, sent_at = excluded.sent_at,' +
      ' rendered_at = excluded.rendered_at, closed_at = excluded.closed_at',
  ).run(
    record.workitem_id,
    record.message_id,
    record.chat_id,
    record.fingerprint,
    record.version,
    record.sent_at,
    record.rendered_at,
    record.closed_at,
  )
  const saved = readImCard(db, record.workitem_id)
  if (saved === null) {
    throw new WorkitemError(
      'corrupt',
      'im_card ' + record.workitem_id + ' 写入后读不到',
      'workitem_id',
    )
  }
  return saved
}

/** patch 成功后记下新的指纹与渲染时间（指纹不变就不会走到这里）。 */
export function markImCardRendered(
  db: DatabaseSync,
  workitemId: string,
  fingerprint: string,
  renderedAt: string,
): void {
  db.prepare('UPDATE im_card SET fingerprint = ?, rendered_at = ? WHERE workitem_id = ?').run(
    fingerprint,
    renderedAt,
    workitemId,
  )
}

/** 关单：patch 成终态后写 `closed_at`（只写一次；已有关单时间不覆盖）。 */
export function closeImCard(db: DatabaseSync, workitemId: string, closedAt: string): void {
  db.prepare('UPDATE im_card SET closed_at = ? WHERE workitem_id = ? AND closed_at IS NULL').run(
    closedAt,
    workitemId,
  )
}
