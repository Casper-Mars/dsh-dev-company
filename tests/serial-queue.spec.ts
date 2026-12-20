/**
 * SerialQueue（`src/runtime/serial-queue.ts`）：FIFO、单并发、失败不卡队列、禁止嵌套调用、任务结束后的延后回调不误报。
 *
 * 队列是 runtime 单写者门面的底座（方案 §2.5）：所有 WorkItem 写操作排同一条队列，
 * 异步操作的顺序不交叉；事务原子性由 `withImmediateTransaction` 负责（见 workitem-runtime.spec.ts）。
 */
import { describe, expect, it } from 'vitest'
import { SerialQueue, SerialQueueReentrancyError } from '../src/runtime/serial-queue.js'

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve: () => void = () => {}
  const promise = new Promise<void>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

describe('SerialQueue 串行队列', () => {
  it('FIFO 且单并发：前一个任务的异步部分没结束，后一个任务不开始', async () => {
    const queue = new SerialQueue()
    const order: string[] = []
    let active = 0
    let maxActive = 0
    const gate = deferred()
    const first = queue.run(async () => {
      active += 1
      maxActive = Math.max(maxActive, active)
      order.push('a-start')
      await gate.promise
      order.push('a-end')
      active -= 1
      return 'a'
    })
    const second = queue.run(() => {
      active += 1
      maxActive = Math.max(maxActive, active)
      order.push('b')
      active -= 1
      return 'b'
    })
    const third = queue.run(() => {
      order.push('c')
      return 'c'
    })
    // 让事件循环转两圈：a 已经跑到 await，b / c 必须还在排队
    await Promise.resolve()
    await Promise.resolve()
    expect(order).toEqual(['a-start'])
    gate.resolve()
    await expect(first).resolves.toBe('a')
    await expect(second).resolves.toBe('b')
    await expect(third).resolves.toBe('c')
    expect(order).toEqual(['a-start', 'a-end', 'b', 'c'])
    expect(maxActive).toBe(1)
  })

  it('任务抛错只让那一个 Promise reject，后面的任务照跑', async () => {
    const queue = new SerialQueue()
    const first = queue.run(() => {
      throw new Error('boom')
    })
    const second = queue.run(() => 'ok')
    await expect(first).rejects.toThrow('boom')
    await expect(second).resolves.toBe('ok')
  })

  it('队列任务里再 run 同一个队列：直接拒 SerialQueueReentrancyError，不死锁', async () => {
    const queue = new SerialQueue()
    let inner: unknown
    const outer = await queue.run(async () => {
      try {
        await queue.run(() => 'nested')
      } catch (error) {
        inner = error
      }
      return 'outer-done'
    })
    expect(outer).toBe('outer-done')
    expect(inner).toBeInstanceOf(SerialQueueReentrancyError)
  })

  it('任务结束后，任务里注册的延后回调再 run：正常排队，不误报嵌套', async () => {
    const queue = new SerialQueue()
    let schedule: () => void = () => {}
    const delayed = new Promise<string>((resolve, reject) => {
      schedule = (): void => {
        void queue.run(() => 'late').then(resolve, reject)
      }
    })
    await queue.run(() => {
      // 延后回调继承了任务的异步上下文，但任务已经结束（令牌 done），不该再被当成嵌套
      setTimeout(schedule, 0)
      return 'task-done'
    })
    await expect(delayed).resolves.toBe('late')
  })
})
