/**
 * store 连接：WAL 与写事务走 BEGIN IMMEDIATE。
 *
 * 对应卡片 AC④：连接 PRAGMA journal_mode 为 wal，写事务走 BEGIN IMMEDIATE。
 *
 * BEGIN IMMEDIATE 的取证分两路：记录发出去的语句（字面证据），以及另一连接在事务体内写入被锁挡住、
 * 而只 `BEGIN`（deferred）未写时不挡（语义证据——deferred 事务在第一条写语句之前不拿写锁）。
 *
 * 另含结构评审的 major：`withImmediateTransaction` 必须封死 async body——类型上过不了、运行时拿到
 * Promise 就回滚并抛 `AsyncTransactionError`，且连接不留下开着的事务。
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  AsyncTransactionError,
  STORE_BUSY_TIMEOUT_MS,
  openStore,
  withImmediateTransaction,
} from '../src/store/connection.js'
import { openStoreAndMigrate } from '../src/store/migrate.js'

let dir: string
const opened: DatabaseSync[] = []

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'dev-company-store-connection-'))
})

afterEach(() => {
  for (const handle of opened.splice(0)) handle.close()
  rmSync(dir, { recursive: true, force: true })
})

function tracked(db: DatabaseSync): DatabaseSync {
  opened.push(db)
  return db
}

function journalModeOf(db: DatabaseSync): string {
  const row = db.prepare('PRAGMA journal_mode').get()
  return String(row?.journal_mode)
}

function thrown(run: () => void): Error {
  try {
    run()
  } catch (error) {
    if (error instanceof Error) return error
    throw error
  }
  throw new Error('期望抛错，但没有抛')
}

/** 记下连接发出去的每条语句（exec），用来验事务语句的字面形态。 */
function recordStatements(db: DatabaseSync): string[] {
  const statements: string[] = []
  const exec = db.exec.bind(db)
  db.exec = (sql: string): void => {
    statements.push(sql)
    exec(sql)
  }
  return statements
}

describe('连接参数', () => {
  it('openStore 之后 journal_mode 是 wal，另开一个连接也是 wal', () => {
    const file = path.join(dir, 'store.db')
    const first = tracked(openStore(file))
    expect(journalModeOf(first)).toBe('wal')

    const second = tracked(openStore(file))
    expect(journalModeOf(second)).toBe('wal')
  })

  it('busy_timeout 设为 5000ms（写锁排队等锁，不立刻报 busy）', () => {
    const db = tracked(openStore(path.join(dir, 'store.db')))
    expect(STORE_BUSY_TIMEOUT_MS).toBe(5000)
    const row = db.prepare('PRAGMA busy_timeout').get()
    expect(row?.timeout).toBe(5000)
  })

  it('foreign_keys 显式打开（不依赖驱动默认值）', () => {
    const db = tracked(openStore(path.join(dir, 'store.db')))
    const row = db.prepare('PRAGMA foreign_keys').get()
    expect(row?.foreign_keys).toBe(1)
  })
})

describe('写事务走 BEGIN IMMEDIATE', () => {
  it('事务发出的语句是 BEGIN IMMEDIATE ... COMMIT，提交后数据可读', () => {
    const db = tracked(openStoreAndMigrate(path.join(dir, 'store.db')))
    const statements = recordStatements(db)

    withImmediateTransaction(db, () => {
      db.prepare(
        'INSERT INTO products (product_id, name, git_url, create_time, update_time) VALUES (?, ?, ?, ?, ?)',
      ).run('prod-1', '研发公司', 'https://example.com/dev-company.git', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')
    })

    expect(statements[0]).toBe('BEGIN IMMEDIATE')
    expect(statements[statements.length - 1]).toBe('COMMIT')
    expect(db.prepare('SELECT count(*) AS total FROM products').get()?.total).toBe(1)
  })

  it('事务体一开始就拿到写锁：另一连接此时写入被挡（deferred 不写则不挡）', () => {
    const file = path.join(dir, 'store.db')
    const writer = tracked(openStoreAndMigrate(file))
    const other = tracked(openStore(file))
    other.exec('PRAGMA busy_timeout = 0')

    withImmediateTransaction(writer, () => {
      const blocked = thrown(() => {
        other.exec(
          "INSERT INTO products (product_id, name, git_url, create_time, update_time)" +
            " VALUES ('prod-other', '别的连接', 'https://example.com/other.git', '2026-01-01T00:00:00.000Z'," +
            " '2026-01-01T00:00:00.000Z')",
        )
      })
      expect(blocked.message).toContain('database is locked')
    })

    // 对照：只发 BEGIN（deferred）且还没写任何语句时不持有写锁，另一连接照写
    writer.exec('BEGIN')
    try {
      expect(() => {
        other.exec(
          "INSERT INTO products (product_id, name, git_url, create_time, update_time)" +
            " VALUES ('prod-other', '别的连接', 'https://example.com/other.git', '2026-01-01T00:00:00.000Z'," +
            " '2026-01-01T00:00:00.000Z')",
        )
      }).not.toThrow()
    } finally {
      writer.exec('COMMIT')
    }
  })

  it('事务体抛错时回滚，写入不落库，原始错误照原样抛出', () => {
    const db = tracked(openStoreAndMigrate(path.join(dir, 'store.db')))
    const statements = recordStatements(db)
    const failure = new Error('业务校验没过')

    const caught = thrown(() => {
      withImmediateTransaction(db, () => {
        db.prepare(
          'INSERT INTO products (product_id, name, git_url, create_time, update_time) VALUES (?, ?, ?, ?, ?)',
        ).run('prod-1', '研发公司', 'https://example.com/dev-company.git', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')
        throw failure
      })
    })

    expect(caught).toBe(failure)
    expect(statements).toEqual(['BEGIN IMMEDIATE', 'ROLLBACK'])
    expect(db.prepare('SELECT count(*) AS total FROM products').get()?.total).toBe(0)

    // 回滚后连接还能继续开事务
    withImmediateTransaction(db, () => {
      db.prepare(
        'INSERT INTO products (product_id, name, git_url, create_time, update_time) VALUES (?, ?, ?, ?, ?)',
      ).run('prod-2', '研发公司', 'https://example.com/dev-company.git', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')
    })
    expect(db.prepare('SELECT count(*) AS total FROM products').get()?.total).toBe(1)
  })

  it('同步 body 的返回值原样返回（类型也没被 unknown 冲掉）', () => {
    const db = tracked(openStoreAndMigrate(path.join(dir, 'store.db')))
    const total: number = withImmediateTransaction(db, () => {
      db.prepare(
        'INSERT INTO products (product_id, name, git_url, create_time, update_time) VALUES (?, ?, ?, ?, ?)',
      ).run('prod-3', '研发公司', 'https://example.com/dev-company.git', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')
      return Number(db.prepare('SELECT count(*) AS total FROM products').get()?.total)
    })
    expect(total).toBe(1)
  })
})

describe('async body 进不了写事务', () => {
  it('类型上封死 async body（@ts-expect-error 必须命中，否则 typecheck 报未使用的指令）', () => {
    const db = tracked(openStoreAndMigrate(path.join(dir, 'store.db')))
    // @ts-expect-error 写事务必须同步，async body 不该通过类型检查
    expect(() => withImmediateTransaction(db, async () => 'done')).toThrow(AsyncTransactionError)
  })

  it('运行时拿到 Promise：回滚已写的语句、抛 AsyncTransactionError、连接不残留事务', () => {
    const db = tracked(openStoreAndMigrate(path.join(dir, 'store.db')))

    const failure = thrown(() => {
      withImmediateTransaction(db, (() => {
        db.prepare(
          'INSERT INTO products (product_id, name, git_url, create_time, update_time) VALUES (?, ?, ?, ?, ?)',
        ).run('prod-1', '研发公司', 'https://example.com/dev-company.git', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')
        return Promise.resolve('too late')
      }) as never)
    })

    expect(failure).toBeInstanceOf(AsyncTransactionError)
    expect(failure.message).toContain('async')
    // 已写的那条被回滚了：没落库
    expect(db.prepare('SELECT count(*) AS total FROM products').get()?.total).toBe(0)

    // 连接上没有开着的事务：再开一个写事务不会报 "cannot start a transaction within a transaction"
    expect(() => {
      withImmediateTransaction(db, () => {
        db.prepare(
          'INSERT INTO products (product_id, name, git_url, create_time, update_time) VALUES (?, ?, ?, ?, ?)',
        ).run('prod-2', '研发公司', 'https://example.com/dev-company.git', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')
      })
    }).not.toThrow()
    expect(db.prepare('SELECT count(*) AS total FROM products').get()?.total).toBe(1)
  })
})
