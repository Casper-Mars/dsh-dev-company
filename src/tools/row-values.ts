/**
 * 读库里一行时的取值三件套：`asRecord` / `textOf` / `nullableTextOf`。
 *
 * `workitem-rows.ts` 与 `product-project-rows.ts` 都要把 `db.prepare(...).get() / .all()` 拿到的
 * `unknown` 行当记录读、把 NOT NULL 列读成字符串、把可空列读成 `string | null`：同一份实现放这里，
 * 两处只 import。只读值——不校验业务规则、不开事务、不拼 SQL。
 */

/** 把驱动返回的行当记录读（node:sqlite 的行是对象；这里只做类型收敛，不改值）。 */
export function asRecord(row: unknown): Record<string, unknown> {
  return row as Record<string, unknown>
}

/** NOT NULL 文本列：`null` / `undefined` 读成空串（与库里的 NOT NULL 约定一致）。 */
export function textOf(value: unknown): string {
  return value === null || value === undefined ? '' : String(value)
}

/** 可空文本列：`null` / `undefined` 读成 `null`。 */
export function nullableTextOf(value: unknown): string | null {
  return value === null || value === undefined ? null : String(value)
}
