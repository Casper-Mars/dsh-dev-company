// @vitest-environment jsdom
/**
 * 收件箱页 `#/inbox`（方案 §4.6）：两个派生区块（待审核 / 待我处理）、行内通过 / 驳回（reason 必填）、
 * 空态（区块空行 / 整块空态）、四态、点进详情。
 */
import React from 'react'
import { describe, expect, it, vi } from 'vitest'
import { screen } from '@testing-library/react'
import { InboxPage } from '../../src/client/pages/inbox.js'
import { FakeApi, makeWorkitem } from './fake-api.js'
import { click, fill, flush, renderNode, renderPanel } from './harness.js'

function seedInbox(api: FakeApi): void {
  api.workitems.push(
    makeWorkitem({ id: 'w1', title: '待审的', to: 'dev', state: 'in_review', requires_review: true }),
    makeWorkitem({ id: 'w2', title: '要我做的', to: 'human:web', state: 'queued', from: 'human:web' }),
  )
}

describe('收件箱页', () => {
  it('default：两个区块各自列出（待审核 = requires_review 且 in_review；待我处理 = to human:web 且 queued / working）', async () => {
    const api = new FakeApi()
    seedInbox(api)
    api.workitems.push(
      makeWorkitem({ id: 'w3', title: '免审的 in_review', to: 'dev', state: 'in_review', requires_review: false }),
      makeWorkitem({ id: 'w4', title: '别人的待办', to: 'dev', state: 'queued' }),
      makeWorkitem({ id: 'w5', title: '我在做的', to: 'human:web', state: 'working', from: 'human:web' }),
      makeWorkitem({ id: 'w6', title: '我已完成', to: 'human:web', state: 'done', from: 'human:web' }),
    )
    renderPanel(api, '#/inbox')
    await flush()
    expect(screen.getByTestId('inbox-page').textContent).toContain('待审核 1 · 待我处理 2')
    expect(screen.getByTestId('inbox-await-review-row-w1').textContent).toContain('待审的')
    expect(screen.getByTestId('inbox-to-me-row-w2').textContent).toContain('要我做的')
    expect(screen.getByTestId('inbox-to-me-row-w5').textContent).toContain('我在做的')
    expect(screen.queryByTestId('inbox-await-review-row-w3')).toBeNull()
    expect(screen.queryByTestId('inbox-await-review-row-w4')).toBeNull()
    expect(screen.queryByTestId('inbox-to-me-row-w4')).toBeNull()
    expect(screen.queryByTestId('inbox-to-me-row-w6')).toBeNull()
  })

  it('行内通过：decideReview(approve) → 工单离开待审核区块', async () => {
    const api = new FakeApi()
    seedInbox(api)
    renderPanel(api, '#/inbox')
    await flush()
    await click(screen.getByTestId('inbox-approve-w1'))
    expect(api.callsOf('reviews.decide')).toHaveLength(0)
    await click(screen.getByTestId('inbox-confirm-approve-w1'))
    expect(api.callsOf('reviews.decide')[0]?.args).toEqual({
      workitem_id: 'w1',
      decision: 'approve',
      notify_session: false,
    })
    expect(screen.queryByTestId('inbox-await-review-row-w1')).toBeNull()
    expect(screen.getByTestId('inbox-await-review-empty').textContent).toBe('没有待审核的 WorkItem')
    expect(screen.getByTestId('inbox-to-me-row-w2')).toBeTruthy()
  })

  it('行内驳回：reason 必填，填了才发 decideReview(reject)', async () => {
    const api = new FakeApi()
    seedInbox(api)
    renderPanel(api, '#/inbox')
    await flush()
    await click(screen.getByTestId('inbox-reject-w1'))
    await click(screen.getByTestId('inbox-confirm-reject-w1'))
    expect(screen.getByTestId('inbox-review-error-w1').textContent).toContain('驳回必须填写原因')
    expect(api.callsOf('reviews.decide')).toHaveLength(0)
    await fill(screen.getByLabelText('inbox-reject-reason-w1'), '不够详细')
    await click(screen.getByTestId('inbox-confirm-reject-w1'))
    expect(api.callsOf('reviews.decide')[0]?.args).toEqual({
      workitem_id: 'w1',
      decision: 'reject',
      reason: '不够详细',
    })
    expect(screen.queryByTestId('inbox-await-review-row-w1')).toBeNull()
  })

  it('驳回失败：页面错误条 + 行内错误，reason 输入不丢', async () => {
    const api = new FakeApi()
    seedInbox(api)
    api.failNext.set('reviews.decide', '工单已不在 in_review')
    renderPanel(api, '#/inbox')
    await flush()
    await click(screen.getByTestId('inbox-reject-w1'))
    await fill(screen.getByLabelText('inbox-reject-reason-w1'), '重写吧')
    await click(screen.getByTestId('inbox-confirm-reject-w1'))
    expect(screen.getByTestId('error-bar').textContent).toContain('审核失败：工单已不在 in_review')
    expect(screen.getByTestId('inbox-review-error-w1').textContent).toContain('工单已不在 in_review')
    expect((screen.getByLabelText('inbox-reject-reason-w1') as HTMLTextAreaElement).value).toBe('重写吧')
    expect(screen.getByTestId('inbox-await-review-row-w1')).toBeTruthy()
  })

  it('空态：单区块空给一行文案；两个区块都空给整块空态', async () => {
    const onlyTodo = new FakeApi()
    onlyTodo.workitems.push(makeWorkitem({ id: 'w2', to: 'human:web', state: 'queued', from: 'human:web' }))
    const view = renderPanel(onlyTodo, '#/inbox')
    await flush()
    expect(screen.getByTestId('inbox-await-review-empty').textContent).toBe('没有待审核的 WorkItem')
    expect(screen.getByTestId('inbox-to-me-row-w2')).toBeTruthy()
    expect(screen.queryByTestId('empty-state')).toBeNull()
    view.unmount()

    const onlyReview = new FakeApi()
    onlyReview.workitems.push(
      makeWorkitem({ id: 'w1', to: 'dev', state: 'in_review', requires_review: true }),
    )
    const second = renderPanel(onlyReview, '#/inbox')
    await flush()
    expect(screen.getByTestId('inbox-to-me-empty').textContent).toBe('没有待我处理的 WorkItem')
    second.unmount()

    const empty = new FakeApi()
    renderPanel(empty, '#/inbox')
    await flush()
    expect(screen.getByTestId('empty-state').textContent).toContain('收件箱是空的')
    expect(screen.queryByTestId('inbox-await-review')).toBeNull()
  })

  it('loading / error：骨架与错误条 + 重试', async () => {
    const hanging = new FakeApi()
    hanging.hang.add('reviews.list')
    const view = renderPanel(hanging, '#/inbox')
    await flush()
    expect(screen.getByTestId('skeleton')).toBeTruthy()
    view.unmount()

    const api = new FakeApi()
    seedInbox(api)
    api.failAlways.set('reviews.list', '收件箱不可用')
    renderPanel(api, '#/inbox')
    await flush()
    expect(screen.getByTestId('error-bar').textContent).toContain('收件箱不可用')
    api.failAlways.delete('reviews.list')
    await click(screen.getByTestId('retry-button'))
    expect(screen.getByTestId('inbox-await-review-row-w1')).toBeTruthy()
  })

  it('点标题进详情（带工单自己的 project_id）', async () => {
    const api = new FakeApi()
    seedInbox(api)
    const navigate = vi.fn()
    renderNode(<InboxPage api={api} navigate={navigate} />)
    await flush()
    await click(screen.getByTestId('inbox-to-me-open-w2'))
    expect(navigate).toHaveBeenCalledWith({ name: 'workitem', projectId: 'prod-1-1', workitemId: 'w2' })
    await click(screen.getByTestId('inbox-await-review-open-w1'))
    expect(navigate).toHaveBeenCalledWith({ name: 'workitem', projectId: 'prod-1-1', workitemId: 'w1' })
  })
})
