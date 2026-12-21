/**
 * 面板的数据装载 hook：四态（loading 骨架 / empty / default / error 错误条）与 15s 轮询都收在这里。
 *
 * 口径（卡片行为清单 + 方案 §4.1「写操作成功后立即刷新（列表失败保留上次数据 + 错误条）」）：
 * - 第一次装载与依赖变化（换页面 / 换筛选）→ `loading`（页面画骨架）；
 * - 装载成功 → `ready`（数据为空由页面自己画空态）；
 * - 装载失败：**还没有数据** → `error`（页面画错误条 + 重试）；**已有数据** → 保持 `ready` 旧数据、只挂一条
 *   `error`（页面画错误条，数据不动）；
 * - 轮询与写操作后的刷新都**不动**已显示的数据（轮询失败不清空列表，也不切回骨架），因此不重挂载
 *   列表 / 表单节点——滚动位置与输入焦点自然保住（轮询不碰任何表单状态）；
 * - 迟到结果按「代数」丢弃：依赖变了或卸载之后，旧的 Promise 结算不再写状态。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { errorMessage } from './api.js'

/** 四态里的三种（`empty` 是 `ready` + 空数据，由页面判）。 */
export type ResourceStatus = 'loading' | 'ready' | 'error'

/** 一次资源装载的状态。 */
export interface ResourceState<T> {
  status: ResourceStatus
  data: T | undefined
  /** 最近一次装载 / 刷新的错误消息（成功一次就清掉）。 */
  error: string | null
}

/** `useResource` 的返回：状态 + 重试 + 写操作后的立即刷新。 */
export interface Resource<T> extends ResourceState<T> {
  /** 立即重新装载（重试按钮 / 写操作成功后调）：成功换数据，失败保留旧数据并挂错误条。 */
  reload(): void
  /** 脚手架标记：最近一次 reload 是否还在路上（按钮禁用用，不影响骨架态）。 */
  reloading: boolean
}

/** 自动轮询的间隔（方案 §4.4 / §4.6：15s 刷新）。 */
export const POLL_INTERVAL_MS = 15_000

type LoadMode = 'initial' | 'refresh'

/** `useResource` 的选项：`pollIntervalMs` 给 0 关掉轮询（测试 / 特殊页面）。 */
export interface UseResourceOptions {
  pollIntervalMs?: number
}

/**
 * 装载一份数据并在需要时轮询。
 * @param load 装载函数（每次调用拿一次新数据；闭包里的筛选等由 `deps` 表达）。
 * @param deps 依赖（换值 = 换一份数据：回到骨架态重新装载）。
 * @param options 轮询间隔等。
 * @returns 状态、错误、重试与刷新回调。
 */
export function useResource<T>(
  load: () => Promise<T>,
  deps: readonly unknown[],
  options: UseResourceOptions = {},
): Resource<T> {
  const pollIntervalMs = options.pollIntervalMs ?? POLL_INTERVAL_MS
  const [state, setState] = useState<ResourceState<T>>({
    status: 'loading',
    data: undefined,
    error: null,
  })
  const [reloading, setReloading] = useState(false)
  const loadRef = useRef(load)
  loadRef.current = load
  const generation = useRef(0)
  const mounted = useRef(true)

  const run = useCallback(async (mode: LoadMode): Promise<void> => {
    const generationNow = ++generation.current
    if (mode === 'initial') setState({ status: 'loading', data: undefined, error: null })
    try {
      const data = await loadRef.current()
      if (!mounted.current || generationNow !== generation.current) return
      setState({ status: 'ready', data, error: null })
    } catch (error) {
      if (!mounted.current || generationNow !== generation.current) return
      const message = errorMessage(error)
      setState((previous) =>
        previous.data === undefined
          ? { status: 'error', data: undefined, error: message }
          : { status: 'ready', data: previous.data, error: message },
      )
    }
  }, [])

  // 依赖变化 → 回到骨架态重新装载
  useEffect(() => {
    void run('initial')
    // eslint-disable-next-line react-hooks/exhaustive-deps -- deps 是调用方给的依赖清单
  }, deps)

  // 轮询：静默刷新（不动数据、不切骨架）
  useEffect(() => {
    if (pollIntervalMs <= 0) return undefined
    const timer = setInterval(() => {
      void run('refresh')
    }, pollIntervalMs)
    return () => clearInterval(timer)
  }, [pollIntervalMs, run])

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const reload = useCallback((): void => {
    setReloading(true)
    void run('refresh').finally(() => {
      if (mounted.current) setReloading(false)
    })
  }, [run])

  return { ...state, reload, reloading }
}
