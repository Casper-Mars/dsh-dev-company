import { DatabaseSync } from 'node:sqlite'

/** 等写锁的上限（毫秒）：并发写排队时等这么久再报 SQLITE_BUSY。 */
export const STORE_BUSY_TIMEOUT_MS = 5000

/**
 * 打开 store 的 SQLite 连接并设好连接级参数。
 *
 * - `journal_mode = WAL`：读写互不阻塞，崩溃恢复快；模式写在库文件头，换连接仍然是 WAL；
 * - `busy_timeout`：并发写排队等锁，不立刻抛 SQLITE_BUSY；
 * - `synchronous = NORMAL`：WAL 下的常规取舍（断电可能丢最后一笔提交，不会损坏库）。
 *
 * 外键沿用 node:sqlite 默认值（开启），表里的 REFERENCES 因此真生效：写 workitems 前要有
 * 对应 projects 行，写 projects 前要有 products 行。
 *
 * 传 `:memory:` 时 WAL 不生效（内存库只有 memory 日志模式），验 WAL 请用文件库。
 */
export function openStore(path: string): DatabaseSync {
  const db = new DatabaseSync(path)
  try {
    db.exec('PRAGMA journal_mode = WAL')
    db.exec('PRAGMA busy_timeout = ' + STORE_BUSY_TIMEOUT_MS)
    db.exec('PRAGMA synchronous = NORMAL')
  } catch (error) {
    db.close()
    throw error
  }
  return db
}

/**
 * 在 `BEGIN IMMEDIATE` 事务里执行 `body`：进事务就先拿写锁，而不是等第一条写语句。
 *
 * 这样并发写会在 `busy_timeout` 上排队，不会出现「先读后写」时升级锁失败。
 * `body` 必须是同步的（node:sqlite 是同步 API，连接不能跨 await 持有事务）；需要异步的操作
 * 放到事务外，由调用方在事务提交后再做。不支持嵌套调用（`BEGIN` 在事务里会报错）。
 */
export function withImmediateTransaction<T>(db: DatabaseSync, body: () => T): T {
  db.exec('BEGIN IMMEDIATE')
  let result: T
  try {
    result = body()
    // COMMIT 也可能失败（例如等锁超时）：同样要回滚，不能把连接留在开着的事务里
    db.exec('COMMIT')
  } catch (error) {
    rollbackQuietly(db)
    throw error
  }
  return result
}

/** 回滚；回滚本身失败（例如 SQLite 已经自动回滚）时保留原始错误，不覆盖它。 */
function rollbackQuietly(db: DatabaseSync): void {
  try {
    db.exec('ROLLBACK')
  } catch {
    // 事务可能已经不在了，忽略
  }
}
