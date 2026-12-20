/**
 * 串行队列：把异步操作排成一条 FIFO 链，前一个跑完（含它 await 的异步部分）才轮到下一个。
 *
 * 为什么需要它：node:sqlite 的写事务本身是同步的（`withImmediateTransaction` 一个调用里闭合），
 * 但 runtime 的写操作可能跨 await（认领后建会话 / 发消息等，见方案 §2.2）；两路并发操作如果各跑各的，
 * 事务虽然不会重叠，**操作顺序**却会交叉（后发的先写、前发的基于旧状态再写）。方案 §2.5 要的是
 * 「runtime 内所有 WorkItem 写操作走同一个串行队列，一次只执行一个事务」——队列给的是操作层的顺序
 * 与单写者，事务层的原子性仍由 `withImmediateTransaction` 负责。
 *
 * 约定：
 * - `run` 永远返回一个新的 Promise；任务抛错只让这一个 Promise reject，队列继续跑后面的；
 * - 任务里**不要再调同一个队列的 `run`**（会等自己）：用 AsyncLocalStorage 识别同一异步上下文里的
 *   嵌套调用，直接 reject `SerialQueueReentrancyError`，不留下死锁；
 * - 队列本身不起 timer、不做 I/O，除了任务本身之外不产生副作用。
 */
import { AsyncLocalStorage } from 'node:async_hooks'

/** 在队列任务里又调同一个队列的 `run`：会等自己，直接拒掉而不是死锁。 */
export class SerialQueueReentrancyError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SerialQueueReentrancyError'
  }
}

/** 一条 FIFO 串行队列。一个 runtime 实例共用一条。 */
export class SerialQueue {
  /** 上一个任务的完成信号；链上每一项都已被吞掉 rejection，所以 `tail` 永不 reject。 */
  private tail: Promise<void> = Promise.resolve()
  /** 当前是否在某个队列任务的异步上下文里（识别嵌套调用用）。 */
  private readonly inTask = new AsyncLocalStorage<boolean>()

  /** 排队执行 `task`：等前面所有任务结束后再执行，返回它自己的结果。 */
  run<T>(task: () => T | Promise<T>): Promise<T> {
    if (this.inTask.getStore() === true) {
      return Promise.reject(
        new SerialQueueReentrancyError(
          '串行队列里不能嵌套调用同一个队列：任务还在跑时再 run 会等自己（死锁）；把动作直接写在当前任务里，或拆成两个排队任务',
        ),
      )
    }
    const result = this.tail.then(() => this.inTask.run(true, task))
    // 队尾只关心「这个任务结束了没有」：它的成败由调用方拿 `result` 处理，不能把队列卡死
    this.tail = result.then(
      () => undefined,
      () => undefined,
    )
    return result
  }
}
