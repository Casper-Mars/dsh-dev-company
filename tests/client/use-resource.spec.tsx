// @vitest-environment jsdom
/**
 * 数据装载 hook（`src/client/use-resource.ts`）：四态开关、写后刷新、刷新失败保留旧数据、
 * 迟到结果丢弃（换依赖后旧请求不写状态）与轮询间隔可关。
 */
import React from 'react'
import { describe, expect, it, vi } from 'vitest'
import { screen } from '@testing-library/react'
import { POLL_INTERVAL_MS, useResource } from '../../src/client/use-resource.js'
import { act, click, flush, renderNode } from './harness.js'

interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (error: unknown) => void
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function Probe({
  load,
  deps = [],
  pollIntervalMs = 0,
}: {
  load: (signal: AbortSignal) => Promise<string>
  deps?: readonly unknown[]
  pollIntervalMs?: number
}): JSX.Element {
  const resource = useResource(load, [load, ...deps], { pollIntervalMs })
  return (
    <div>
      <span data-testid="status">{resource.status}</span>
      <span data-testid="data">{resource.data ?? '-'}</span>
      <span data-testid="error">{resource.error ?? '-'}</span>
      <span data-testid="reloading">{String(resource.reloading)}</span>
      <button type="button" data-testid="reload" onClick={resource.reload}>
        重试
      </button>
    </div>
  )
}

describe('useResource', () => {
  it('首次装载 loading → ready；轮询间隔常量是 15s', async () => {
    expect(POLL_INTERVAL_MS).toBe(15_000)
    const pending = deferred<string>()
    const load = vi.fn(() => pending.promise)
    renderNode(<Probe load={load} />)
    expect(screen.getByTestId('status').textContent).toBe('loading')
    pending.resolve('数据')
    await flush()
    expect(screen.getByTestId('status').textContent).toBe('ready')
    expect(screen.getByTestId('data').textContent).toBe('数据')
    expect(screen.getByTestId('error').textContent).toBe('-')
  })

  it('还没有数据时失败 → error（页面画错误条 + 重试）；重试成功清掉错误', async () => {
    const load = vi
      .fn<(signal: AbortSignal) => Promise<string>>()
      .mockRejectedValueOnce(new Error('第一次坏了'))
      .mockResolvedValueOnce('好了')
    renderNode(<Probe load={load} />)
    await flush()
    expect(screen.getByTestId('status').textContent).toBe('error')
    expect(screen.getByTestId('error').textContent).toBe('第一次坏了')
    await click(screen.getByTestId('reload'))
    expect(screen.getByTestId('status').textContent).toBe('ready')
    expect(screen.getByTestId('data').textContent).toBe('好了')
    expect(screen.getByTestId('error').textContent).toBe('-')
    expect(screen.getByTestId('reloading').textContent).toBe('false')
  })

  it('已有数据时刷新失败：保留旧数据 + 挂错误条（不退回骨架 / error）', async () => {
    const load = vi
      .fn<(signal: AbortSignal) => Promise<string>>()
      .mockResolvedValueOnce('旧数据')
      .mockRejectedValueOnce(new Error('刷新坏了'))
    renderNode(<Probe load={load} />)
    await flush()
    await click(screen.getByTestId('reload'))
    expect(screen.getByTestId('status').textContent).toBe('ready')
    expect(screen.getByTestId('data').textContent).toBe('旧数据')
    expect(screen.getByTestId('error').textContent).toBe('刷新坏了')
  })

  it('换依赖后迟到的旧结果不写状态（代数丢弃）', async () => {
    const first = deferred<string>()
    const second = deferred<string>()
    let call = 0
    const load = vi.fn(() => {
      call += 1
      return call === 1 ? first.promise : second.promise
    })
    const view = renderNode(<Probe load={load} deps={['a']} />)
    expect(screen.getByTestId('status').textContent).toBe('loading')
    // 换依赖：重新装载（load 引用变了 → 重启）
    const loadB = vi.fn(() => second.promise)
    view.rerender(<Probe load={loadB} deps={['b']} />)
    await flush()
    second.resolve('B 的数据')
    await flush()
    expect(screen.getByTestId('data').textContent).toBe('B 的数据')
    // 旧请求现在才回来：不许覆盖 B
    first.resolve('A 的旧数据')
    await flush()
    expect(screen.getByTestId('data').textContent).toBe('B 的数据')
    expect(screen.getByTestId('status').textContent).toBe('ready')
  })

  it('每次装载都拿一个新的 AbortSignal；换依赖（换页 / 换筛选）时把上一个在途请求 abort 掉', async () => {
    const signals: AbortSignal[] = []
    const pending = deferred<string>()
    const load = vi.fn((signal: AbortSignal) => {
      signals.push(signal)
      return pending.promise
    })
    const view = renderNode(<Probe load={load} deps={['a']} />)
    expect(signals).toHaveLength(1)
    expect(signals[0]?.aborted).toBe(false)
    // 换依赖：上一个在途请求被取消，发新请求
    const loadB = vi.fn((signal: AbortSignal) => {
      signals.push(signal)
      return Promise.resolve('新页数据')
    })
    view.rerender(<Probe load={loadB} deps={['b']} />)
    await flush()
    expect(signals).toHaveLength(2)
    expect(signals[0]?.aborted).toBe(true)
    expect(signals[1]?.aborted).toBe(false)
    expect(screen.getByTestId('data').textContent).toBe('新页数据')
  })

  it('被取消的请求（aborted / code=aborted）不算错误：不挂错误条、不切 error 态', async () => {
    let capturedSignal: AbortSignal | undefined
    const load = vi.fn((signal: AbortSignal) => {
      capturedSignal = signal
      return new Promise<string>((_, reject) => {
        signal.addEventListener('abort', () => {
          const error = new Error('请求已取消')
          error.name = 'AbortError'
          reject(error)
        })
      })
    })
    const view = renderNode(<Probe load={load} deps={['a']} />)
    await flush()
    expect(screen.getByTestId('status').textContent).toBe('loading')
    view.unmount()
    // 卸载时 abort 掉在途请求：不会写状态（也就不会有错误条 / error 态）
    expect(capturedSignal?.aborted).toBe(true)
    await flush()
    expect(screen.queryByTestId('error')).toBeNull()
  })

  it('卸载时取消在途请求（signal.aborted 变 true）', async () => {
    const signals: AbortSignal[] = []
    const hang = (signal: AbortSignal): Promise<string> => {
      signals.push(signal)
      return new Promise<string>(() => {})
    }
    const view = renderNode(<Probe load={hang} deps={['a']} />)
    await flush()
    expect(signals).toHaveLength(1)
    expect(signals[0]?.aborted).toBe(false)
    view.unmount()
    expect(signals[0]?.aborted).toBe(true)
  })

  it('pollIntervalMs > 0 时按间隔静默刷新（不切骨架、不清数据）；卸载后停掉', async () => {
    vi.useFakeTimers()
    try {
      let value = 0
      const load = vi.fn(async () => {
        value += 1
        return '第' + String(value) + '次'
      })
      const view = renderNode(<Probe load={load} pollIntervalMs={1000} />)
      await flush()
      expect(load).toHaveBeenCalledTimes(1)
      expect(screen.getByTestId('data').textContent).toBe('第1次')
      await act(async () => {
        vi.advanceTimersByTime(1000)
      })
      await flush()
      expect(load).toHaveBeenCalledTimes(2)
      expect(screen.getByTestId('data').textContent).toBe('第2次')
      expect(screen.getByTestId('status').textContent).toBe('ready')
      view.unmount()
      await act(async () => {
        vi.advanceTimersByTime(5000)
      })
      await flush()
      expect(load).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })
})
