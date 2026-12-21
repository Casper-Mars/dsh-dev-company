/**
 * jsdom 组件测试的公共脚手架：打开 act 环境、渲染管理面板、冲微任务、重置 hash。
 *
 * 用法：用例文件头部写 `// @vitest-environment jsdom`，从本文件导入 `renderPanel` / `flush` 等。
 * 不引 jest-dom（不依赖额外断言库），断言统一用 vitest 的 `expect` + 原生 DOM API。
 */
import React from 'react'
import { act, cleanup, render, type RenderResult } from '@testing-library/react'
import { afterEach } from 'vitest'
import type { DevCompanyApi } from '../../src/client/api.js'
import { DevCompanyPanel } from '../../src/client/panel.js'

// React 18 的 act 环境标记：不开会在每次 render/交互后打 console.error 警告。
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/** 渲染管理面板到指定 hash（先设 hash 再挂载，模拟刷新 / 新开页）。 */
export function renderPanel(api: DevCompanyApi, hash = '#/products'): RenderResult {
  window.location.hash = hash
  return render(<DevCompanyPanel api={api} />)
}

/** 裸渲染任意节点（页面级单测用）。 */
export function renderNode(node: React.ReactElement): RenderResult {
  return render(node)
}

/** 冲微任务：等初始装载 / 写后刷新 / 轮询这一批 Promise 链跑完并应用状态。 */
export async function flush(): Promise<void> {
  await act(async () => {
    for (let index = 0; index < 8; index += 1) await Promise.resolve()
  })
}

/** 改 hash 并派发 hashchange（模拟浏览器前进后退 / 外部改地址栏）。 */
export async function gotoHash(hash: string): Promise<void> {
  const change = (): void => {
    window.location.hash = hash
    window.dispatchEvent(new Event('hashchange'))
  }
  await act(async () => {
    change()
  })
  await flush()
}

/** 点一个元素并在同批冲完微任务。 */
export async function click(element: Element | null): Promise<void> {
  if (element === null) throw new Error('要点的元素不存在')
  await act(async () => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
  })
  await flush()
}

/** 给 input / textarea 填值（走原生 setter + input 事件，React 受控组件能收到）。 */
export async function fill(element: Element | null, value: string): Promise<void> {
  if (element === null) throw new Error('要填的元素不存在')
  const target = element as HTMLInputElement | HTMLTextAreaElement
  const prototype = target instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set
  await act(async () => {
    setter?.call(target, value)
    target.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

/** 勾选 / 取消勾选 checkbox（已经是目标状态就不点——jsdom 的 click 会自己翻转 checked 再触发 React onChange）。 */
export async function toggle(element: Element | null, checked: boolean): Promise<void> {
  if (element === null) throw new Error('要勾的元素不存在')
  const target = element as HTMLInputElement
  if (target.checked === checked) return
  await click(target)
}

/** 选 select 的某一项。 */
export async function selectOption(element: Element | null, value: string): Promise<void> {
  if (element === null) throw new Error('要选的下拉不存在')
  const target = element as HTMLSelectElement
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set
    setter?.call(target, value)
    target.dispatchEvent(new Event('change', { bubbles: true }))
  })
}

/** 提交一个 form（派发 submit 事件，不触发浏览器跳转）。 */
export async function submitForm(element: Element | null): Promise<void> {
  if (element === null) throw new Error('要提交的表单不存在')
  await act(async () => {
    element.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  })
  await flush()
}

/** 每个用例后清 DOM + 把 hash 复位（不污染下一个用例）。 */
afterEach(() => {
  cleanup()
  window.history.replaceState(null, '', '#/products')
})

export { act, cleanup }
