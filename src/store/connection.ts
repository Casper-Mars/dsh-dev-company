import { DatabaseSync } from 'node:sqlite'

/** 等写锁的上限（毫秒）：并发写排队时等这么久再报 SQLITE_BUSY。 */
export const STORE_BUSY_TIMEOUT_MS = 5000

/**
 * 打开 store 的 SQLite 连接并设好连接级参数。
 *
 * - `journal_mode = WAL`：读写互不阻塞，崩溃恢复快；模式写在库文件头，换连接仍然是 WAL；
 * - `busy_timeout`：并发写排队等锁，不立刻抛 SQLITE_BUSY；
 * - `synchronous = NORMAL`：WAL 下的常规取舍（断电可能丢最后一笔提交，不会损坏库）；
 * - `foreign_keys = ON`：显式打开（不依赖驱动的默认值），表里的 REFERENCES 真生效——写
 *   workitems 前要有对应 projects 行，写 projects 前要有 products 行。
 *
 * 传 `:memory:` 时 WAL 不生效（内存库只有 memory 日志模式），验 WAL 请用文件库。
 */
export function openStore(path: string): DatabaseSync {
  const db = new DatabaseSync(path)
  try {
    db.exec('PRAGMA journal_mode = WAL')
    db.exec('PRAGMA busy_timeout = ' + STORE_BUSY_TIMEOUT_MS)
    db.exec('PRAGMA synchronous = NORMAL')
    db.exec('PRAGMA foreign_keys = ON')
  } catch (error) {
    db.close()
    throw error
  }
  return db
}

/** body 返回了 Promise（async 函数）时抛这个：写事务必须同步，事务才能在同一个调用里闭合。 */
export class AsyncTransactionError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'AsyncTransactionError'
  }
}

/** 只让同步返回值通过：`() => Promise<T>` 与 `() => T & never` 不相容，类型检查直接红。 */
type SyncOnly<T> = T extends PromiseLike<unknown> ? never : T

/**
 * 在 `BEGIN IMMEDIATE` 事务里执行 `body`：进事务就先拿写锁，而不是等第一条写语句。
 *
 * 这样并发写会在 `busy_timeout` 上排队，不会出现「先读后写」时升级锁失败。
 *
 * `body` 必须同步：node:sqlite 是同步 API，连接不能跨 await 持有事务——COMMIT 会跑在 body 的
 * await 之前，后续语句落到事务外、rejection 也没人接。所以这里两道拦：
 * 类型上 `async` 函数过不了（`SyncOnly`），运行时拿到 Promise 就回滚并抛 `AsyncTransactionError`。
 *
 * 注意 `AsyncTransactionError` 之后的后果：回滚只撤销已经落库的那部分；那个 async body 在
 * await 之后**还会继续跑**，它后面的语句会在事务外（连接还活着）写库，本函数管不到。
 * 拿到 `AsyncTransactionError` 的调用方应当丢弃这个连接（关掉后重新 `openStore`），
 * 不要继续在上面读写。
 *
 * 不支持嵌套调用（`BEGIN` 在事务里会报错）。
 */
export function withImmediateTransaction<T>(db: DatabaseSync, body: () => T & SyncOnly<T>): T {
  db.exec('BEGIN IMMEDIATE')
  let result: T
  try {
    const returned: unknown = body()
    if (isThenable(returned)) {
      // 回滚之后把 rejection 摘掉，免得它变成未处理的 promise 拒绝；事务已经不在了
      void returned.then(undefined, () => undefined)
      throw new AsyncTransactionError(
        'withImmediateTransaction 的 body 不能是 async：写事务必须同步闭合（提交或回滚都在 body 返回后）',
      )
    }
    result = returned as T
    // COMMIT 也可能失败（例如等锁超时）：同样要回滚，不能把连接留在开着的事务里
    db.exec('COMMIT')
  } catch (error) {
    rollbackQuietly(db)
    throw error
  }
  return result
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  if (typeof value !== 'object' && typeof value !== 'function') return false
  if (value === null) return false
  return typeof (value as { then?: unknown }).then === 'function'
}

/** 回滚；回滚本身失败（例如 SQLite 已经自动回滚）时保留原始错误，不覆盖它。 */
function rollbackQuietly(db: DatabaseSync): void {
  try {
    db.exec('ROLLBACK')
  } catch {
    // 事务可能已经不在了，忽略
  }
}
