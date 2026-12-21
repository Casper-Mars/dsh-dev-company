// @vitest-environment jsdom
/**
 * 面板壳（`src/client/panel.tsx`）：五条路由的切换与 URL 还原、页签、hashchange、
 * 以及 15s 轮询不打断输入焦点 / 不重挂列表（滚动位置靠节点不重挂保住）。
 */
import React from 'react'
import { describe, expect, it, vi } from 'vitest'
import { screen } from '@testing-library/react'
import { DevCompanyPanel } from '../../src/client/panel.js'
import { FakeApi, makeProduct, makeProject, makeWorkitem } from './fake-api.js'
import { act, click, fill, flush, gotoHash, renderNode, renderPanel } from './harness.js'

function seedAll(api: FakeApi): void {
  api.products.push(makeProduct())
  api.projects.push(makeProject())
  api.workitems.push(
    makeWorkitem({ id: 'w1', title: 'dev 的活', to: 'dev', state: 'queued' }),
    makeWorkitem({ id: 'w2', title: 'web 的活', to: 'human:web', state: 'queued' }),
  )
}

describe('面板壳路由', () => {
  it('空 hash 落产品列表，并把地址规范成 #/products', async () => {
    const api = new FakeApi()
    seedAll(api)
    window.location.hash = ''
    renderNode(<DevCompanyPanel api={api} />)
    await flush()
    expect(screen.getByTestId('products-page')).toBeTruthy()
    expect(window.location.hash).toBe('#/products')
  })

  it('深链接进各页；刷新（卸载重挂）后由 URL 还原同一视图', async () => {
    const api = new FakeApi()
    seedAll(api)
    const view = renderPanel(api, '#/inbox')
    await flush()
    expect(screen.getByTestId('inbox-page')).toBeTruthy()
    view.unmount()
    // 重挂：不再动 hash，面板从 location.hash 还原
    renderNode(<DevCompanyPanel api={api} />)
    await flush()
    expect(screen.getByTestId('inbox-page')).toBeTruthy()
  })

  it('hashchange（前进 / 后退 / 外部改地址栏）切页', async () => {
    const api = new FakeApi()
    seedAll(api)
    renderPanel(api, '#/products')
    await flush()
    expect(screen.getByTestId('products-page')).toBeTruthy()
    await gotoHash('#/inbox')
    expect(screen.getByTestId('inbox-page')).toBeTruthy()
    expect(screen.queryByTestId('products-page')).toBeNull()
    await gotoHash('#/products')
    expect(screen.getByTestId('products-page')).toBeTruthy()
  })

  it('页签：产品 / 项目 / 收件箱（不知道产品时「项目」落产品列表，进过项目列表就回到那个产品）', async () => {
    const api = new FakeApi()
    seedAll(api)
    renderPanel(api, '#/products')
    await flush()
    // 不知道是哪个产品的项目：页签可用，点了留在产品列表（不 disabled）
    expect((screen.getByTestId('tab-projects') as HTMLButtonElement).disabled).toBe(false)
    await click(screen.getByTestId('tab-projects'))
    expect(screen.getByTestId('products-page')).toBeTruthy()
    await click(screen.getByTestId('tab-inbox'))
    expect(window.location.hash).toBe('#/inbox')
    expect(screen.getByTestId('inbox-page')).toBeTruthy()
    await click(screen.getByTestId('tab-products'))
    expect(screen.getByTestId('products-page')).toBeTruthy()

    // 点产品行进项目列表 → 项目页签可用，点了留在项目列表
    await click(screen.getByTestId('product-row-prod-1'))
    expect(window.location.hash).toBe('#/products/prod-1/projects')
    expect(screen.getByTestId('projects-page')).toBeTruthy()
    expect((screen.getByTestId('tab-projects') as HTMLButtonElement).disabled).toBe(false)
    await click(screen.getByTestId('tab-projects'))
    expect(screen.getByTestId('projects-page')).toBeTruthy()
  })

  it('深链接直接开看板时「项目」页签不是 disabled：点了落产品列表', async () => {
    const api = new FakeApi()
    seedAll(api)
    renderPanel(api, '#/projects/prod-1-1/board')
    await flush()
    expect(screen.getByTestId('board-page')).toBeTruthy()
    expect((screen.getByTestId('tab-projects') as HTMLButtonElement).disabled).toBe(false)
    await click(screen.getByTestId('tab-projects'))
    expect(screen.getByTestId('products-page')).toBeTruthy()
    expect(window.location.hash).toBe('#/products')
  })

  it('页头显示当前 Web 人身份 human:web', async () => {
    const api = new FakeApi()
    seedAll(api)
    renderPanel(api, '#/products')
    await flush()
    expect(screen.getByTestId('web-actor').textContent).toContain('human:web')
  })

  it('从带筛选的看板点进详情，再点「← 看板」把筛选带回来（复制链接仍是同一视图）', async () => {
    const api = new FakeApi()
    seedAll(api)
    api.workitems.push(
      makeWorkitem({ id: 'w3', title: '审核中', to: 'dev', state: 'in_review', requires_review: true }),
    )
    renderPanel(api, '#/projects/prod-1-1/board?to=dev')
    await flush()
    expect(screen.getByTestId('card-w1')).toBeTruthy()
    await click(screen.getByTestId('card-open-w1'))
    expect(screen.getByTestId('workitem-page')).toBeTruthy()
    expect(window.location.hash).toBe('#/projects/prod-1-1/workitems/w1')
    await click(screen.getByTestId('back-to-board'))
    await flush()
    expect(window.location.hash).toBe('#/projects/prod-1-1/board?to=dev')
    expect(screen.getByTestId('board-page')).toBeTruthy()
    expect((screen.getByLabelText('to-filter') as HTMLSelectElement).value).toBe('dev')
    expect(screen.queryByTestId('card-w2')).toBeNull()
  })

  it('切页时取消在途请求（卸载 / 换路由会把旧请求的 AbortSignal abort 掉）', async () => {
    const api = new FakeApi()
    api.hang.add('products.list')
    renderPanel(api, '#/products')
    await flush()
    const productsCall = api.callsOf('products.list')[0]
    expect(productsCall?.signal).toBeInstanceOf(AbortSignal)
    expect(productsCall?.signal?.aborted).toBe(false)
    await gotoHash('#/inbox')
    expect(productsCall?.signal?.aborted).toBe(true)
    expect(screen.getByTestId('inbox-page')).toBeTruthy()
  })

  it('看板筛选在 hash 里：复制链接（同一 hash 再挂一次）还原同一筛选', async () => {
    const api = new FakeApi()
    seedAll(api)
    const view = renderPanel(api, '#/projects/prod-1-1/board?to=human%3Aweb')
    await flush()
    expect(screen.getByTestId('card-w2')).toBeTruthy()
    expect(screen.queryByTestId('card-w1')).toBeNull()
    expect((screen.getByLabelText('to-filter') as HTMLSelectElement).value).toBe('human:web')
    const copied = window.location.hash
    view.unmount()

    window.location.hash = copied
    renderNode(<DevCompanyPanel api={api} />)
    await flush()
    expect(screen.getByTestId('card-w2')).toBeTruthy()
    expect(screen.queryByTestId('card-w1')).toBeNull()
    expect((screen.getByLabelText('to-filter') as HTMLSelectElement).value).toBe('human:web')
  })
})

describe('15s 轮询', () => {
  it('轮询刷新列表不动输入焦点与已填内容（不重挂列表 / 弹窗），并把新数据画出来', async () => {
    vi.useFakeTimers()
    try {
      const api = new FakeApi()
      seedAll(api)
      renderPanel(api, '#/projects/prod-1-1/board')
      await flush()
      expect(api.callsOf('workitems.list')).toHaveLength(1)
      const firstCard = screen.getByTestId('card-w1')

      // 打开新建弹窗，填一半并聚焦
      await click(screen.getByTestId('new-workitem-button'))
      const titleInput = screen.getByLabelText('title') as HTMLInputElement
      await fill(titleInput, '正在写的草稿')
      await act(async () => {
        titleInput.focus()
      })
      const modalBefore = screen.getByTestId('modal')
      expect(document.activeElement).toBe(titleInput)

      // 轮询时刻到了：静默刷新
      api.workitems.push(makeWorkitem({ id: 'w3', title: '别处新建的', to: 'dev', state: 'queued' }))
      await act(async () => {
        vi.advanceTimersByTime(15000)
      })
      await flush()

      expect(api.callsOf('workitems.list')).toHaveLength(2)
      // 新数据画出来了
      expect(screen.getByTestId('card-w3').textContent).toContain('别处新建的')
      // 老卡片节点没被重挂（滚动与 DOM 状态保住）
      expect(screen.getByTestId('card-w1')).toBe(firstCard)
      // 弹窗没被重挂、输入焦点与草稿都在
      expect(screen.getByTestId('modal')).toBe(modalBefore)
      expect((screen.getByLabelText('title') as HTMLInputElement).value).toBe('正在写的草稿')
      expect(document.activeElement).toBe(screen.getByLabelText('title'))
    } finally {
      vi.useRealTimers()
    }
  })

  it('卸载后轮询停掉（不再有新的列表请求）', async () => {
    vi.useFakeTimers()
    try {
      const api = new FakeApi()
      seedAll(api)
      const view = renderPanel(api, '#/projects/prod-1-1/board')
      await flush()
      expect(api.callsOf('workitems.list')).toHaveLength(1)
      view.unmount()
      await act(async () => {
        vi.advanceTimersByTime(60000)
      })
      await flush()
      expect(api.callsOf('workitems.list')).toHaveLength(1)
    } finally {
      vi.useRealTimers()
    }
  })
})
