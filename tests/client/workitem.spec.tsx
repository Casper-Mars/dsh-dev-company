// @vitest-environment jsdom
/**
 * WorkItem 详情页 `#/projects/:projectId/workitems/:workitemId`（方案 §4.5）：
 * 头部 / 输入区 / 输出区 / 依赖区、四种操作（取消、通过 / 驳回、提交输出、编辑 blocked_by）、
 * 写失败保留输入、四态与文件打开。
 */
import React from 'react'
import { describe, expect, it, vi } from 'vitest'
import { screen } from '@testing-library/react'
import { WorkitemPage } from '../../src/client/pages/workitem.js'
import { FakeApi, makeWorkitem } from './fake-api.js'
import { click, fill, flush, renderNode, renderPanel, submitForm, toggle } from './harness.js'

const FILE_INPUT = { id: 'fi1', title: '笔记.md', kind: 'md', path: 'notes/笔记.md' }
const FILE_OUTPUT = { id: 'fo1', title: '交付.md', kind: 'md', path: 'out/交付.md' }

describe('WorkItem 详情页', () => {
  it('default：头部字段（title / state / from → to / requires_review / 时间 / reason）+ 输入 / 输出 / 依赖', async () => {
    const api = new FakeApi()
    api.workitems.push(
      makeWorkitem({ id: 'w0', title: '前置工单', state: 'done' }),
      makeWorkitem({
        id: 'w1',
        title: '审核中的单',
        from: 'human:web',
        to: 'dev',
        state: 'in_review',
        requires_review: true,
        reason: '上次驳回的原因',
        input_content: '## 背景\n做完就行',
        output_content: '已经交付',
        inputs: [FILE_INPUT],
        outputs: [FILE_OUTPUT],
        blocked_by: ['w0'],
        created_at: '2026-01-01T00:00:01.000Z',
        started_at: '2026-01-01T00:00:02.000Z',
        finished_at: null,
      }),
    )
    renderPanel(api, '#/projects/prod-1-1/workitems/w1')
    await flush()
    expect(screen.getByTestId('workitem-header').textContent).toContain('审核中的单')
    expect(screen.getByTestId('state-badge-in_review').textContent).toContain('in_review')
    expect(screen.getByTestId('workitem-route').textContent).toBe('human:web → dev')
    expect(screen.getByTestId('requires-review-tag').textContent).toBe('requires_review')
    expect(screen.getByTestId('workitem-header').textContent).toContain('创建 2026-01-01 00:00:01')
    expect(screen.getByTestId('workitem-header').textContent).toContain('开始 2026-01-01 00:00:02')
    expect(screen.getByTestId('workitem-header').textContent).toContain('完成 —')
    expect(screen.getByTestId('workitem-reason').textContent).toContain('上次驳回的原因')
    expect(screen.getByTestId('workitem-input').textContent).toContain('背景')
    expect(screen.getByTestId('workitem-input').textContent).toContain('做完就行')
    expect(screen.getByTestId('file-row-fi1').textContent).toContain('笔记.md')
    expect(screen.getByTestId('workitem-output').textContent).toContain('已经交付')
    expect(screen.getByTestId('file-row-fo1').textContent).toContain('交付.md')
    const deps = screen.getByTestId('workitem-deps')
    expect(deps.textContent).toContain('w0')
    expect(deps.textContent).toContain('前置工单')
    expect(screen.getByTestId('deps-unlocked').textContent).toContain('已解锁')
  })

  it('依赖未满足显示阻塞标记；点依赖跳到那颗 WorkItem', async () => {
    const api = new FakeApi()
    api.workitems.push(
      makeWorkitem({ id: 'w0', title: '还没做完', state: 'working' }),
      makeWorkitem({ id: 'w1', title: '被阻塞', blocked_by: ['w0'] }),
    )
    const navigate = vi.fn()
    renderNode(<WorkitemPage api={api} navigate={navigate} projectId="prod-1-1" workitemId="w1" />)
    await flush()
    expect(screen.getByTestId('deps-blocked').textContent).toBe('被 w0 阻塞')
    await click(screen.getByTestId('dep-link-w0'))
    expect(navigate).toHaveBeenCalledWith({ name: 'workitem', projectId: 'prod-1-1', workitemId: 'w0' })
  })

  it('没有依赖时显示「无依赖」', async () => {
    const api = new FakeApi()
    api.workitems.push(makeWorkitem({ id: 'w1' }))
    renderPanel(api, '#/projects/prod-1-1/workitems/w1')
    await flush()
    expect(screen.getByTestId('deps-none').textContent).toBe('无依赖')
  })

  it('in_review + requires_review：通过先弹确认框（默认不通知 session），确认后 decideReview(approve) → 刷新成 done', async () => {
    const api = new FakeApi()
    api.workitems.push(makeWorkitem({ id: 'w1', state: 'in_review', requires_review: true, to: 'dev' }))
    renderPanel(api, '#/projects/prod-1-1/workitems/w1')
    await flush()
    await click(screen.getByTestId('approve-button'))
    // 弹窗打开但还没决定
    expect(screen.getByTestId('modal')).toBeTruthy()
    expect(api.callsOf('reviews.decide')).toHaveLength(0)
    expect((screen.getByTestId('notify-session-checkbox') as HTMLInputElement).checked).toBe(false)
    await click(screen.getByTestId('confirm-approve-button'))
    expect(api.callsOf('reviews.decide')[0]?.args).toEqual({
      workitem_id: 'w1',
      decision: 'approve',
      notify_session: false,
    })
    const args = api.callsOf('reviews.decide')[0]?.args as Record<string, unknown>
    expect(args).not.toHaveProperty('decided_by')
    expect(screen.getByTestId('state-badge-done').textContent).toContain('done')
    expect(screen.queryByTestId('approve-button')).toBeNull()
  })

  it('通过确认框勾选通知 session → decideReview(approve, notify_session=true)', async () => {
    const api = new FakeApi()
    api.workitems.push(makeWorkitem({ id: 'w1', state: 'in_review', requires_review: true, to: 'dev' }))
    renderPanel(api, '#/projects/prod-1-1/workitems/w1')
    await flush()
    await click(screen.getByTestId('approve-button'))
    await toggle(screen.getByTestId('notify-session-checkbox'), true)
    await click(screen.getByTestId('confirm-approve-button'))
    expect(api.callsOf('reviews.decide')[0]?.args).toEqual({
      workitem_id: 'w1',
      decision: 'approve',
      notify_session: true,
    })
  })

  it('驳回：reason 必填（本地拦），填了才发 decideReview(reject) → 状态回 queued 且显示 reason', async () => {
    const api = new FakeApi()
    api.workitems.push(makeWorkitem({ id: 'w1', state: 'in_review', requires_review: true, to: 'dev' }))
    renderPanel(api, '#/projects/prod-1-1/workitems/w1')
    await flush()
    await click(screen.getByTestId('reject-button'))
    expect(screen.getByLabelText('reject-reason')).toBeTruthy()
    await click(screen.getByTestId('confirm-reject-button'))
    expect(screen.getByTestId('review-error').textContent).toContain('驳回必须填写原因')
    expect(api.callsOf('reviews.decide')).toHaveLength(0)
    await fill(screen.getByLabelText('reject-reason'), '再改改')
    await click(screen.getByTestId('confirm-reject-button'))
    expect(api.callsOf('reviews.decide')[0]?.args).toEqual({
      workitem_id: 'w1',
      decision: 'reject',
      reason: '再改改',
    })
    expect(screen.getByTestId('state-badge-queued').textContent).toContain('queued')
    expect(screen.getByTestId('workitem-reason').textContent).toContain('再改改')
  })

  it('in_review 但 requires_review=false 不给通过 / 驳回', async () => {
    const api = new FakeApi()
    api.workitems.push(makeWorkitem({ id: 'w1', state: 'in_review', requires_review: false, to: 'dev' }))
    renderPanel(api, '#/projects/prod-1-1/workitems/w1')
    await flush()
    expect(screen.queryByTestId('approve-button')).toBeNull()
    expect(screen.queryByTestId('submit-output-form')).toBeNull()
  })

  it('to=human 且未完成：提交输出（output_content 必填）→ submitWorkitem → 刷新出输出', async () => {
    const api = new FakeApi()
    api.workitems.push(
      makeWorkitem({ id: 'w1', to: 'human:web', state: 'queued', requires_review: false, from: 'human:web' }),
    )
    renderPanel(api, '#/projects/prod-1-1/workitems/w1')
    await flush()
    expect(screen.getByTestId('submit-output-form')).toBeTruthy()
    await submitForm(screen.getByTestId('submit-output-form'))
    expect(screen.getByTestId('submit-error').textContent).toContain('output_content 必填')
    expect(api.callsOf('workitems.submit')).toHaveLength(0)
    await fill(screen.getByLabelText('output_content'), '做完啦')
    await submitForm(screen.getByTestId('submit-output-form'))
    expect(api.callsOf('workitems.submit')[0]?.args).toEqual({ id: 'w1', output_content: '做完啦' })
    expect(screen.getByTestId('workitem-output').textContent).toContain('做完啦')
    expect(screen.getByTestId('state-badge-done').textContent).toContain('done')
    expect(screen.queryByTestId('submit-output-form')).toBeNull()
  })

  it('提交输出失败：错误提示留在表单里、已填内容不丢', async () => {
    const api = new FakeApi()
    api.workitems.push(makeWorkitem({ id: 'w1', to: 'human:web', state: 'queued', from: 'human:web' }))
    api.failNext.set('workitems.submit', 'lease 冲突')
    renderPanel(api, '#/projects/prod-1-1/workitems/w1')
    await flush()
    await fill(screen.getByLabelText('output_content'), '半成品')
    await submitForm(screen.getByTestId('submit-output-form'))
    expect(screen.getByTestId('submit-error').textContent).toContain('lease 冲突')
    expect((screen.getByLabelText('output_content') as HTMLTextAreaElement).value).toBe('半成品')
    api.failNext.delete('workitems.submit')
    await submitForm(screen.getByTestId('submit-output-form'))
    expect(screen.queryByTestId('submit-error')).toBeNull()
    expect(screen.getByTestId('state-badge-done')).toBeTruthy()
  })

  it('取消（queued / working）：cancelWorkitem → 刷新成 cancelled，操作区清空', async () => {
    const api = new FakeApi()
    api.workitems.push(makeWorkitem({ id: 'w1', state: 'working', to: 'dev' }))
    renderPanel(api, '#/projects/prod-1-1/workitems/w1')
    await flush()
    await click(screen.getByTestId('cancel-workitem-button'))
    expect(api.callsOf('workitems.cancel')[0]?.args).toEqual({ id: 'w1' })
    expect(screen.getByTestId('state-badge-cancelled').textContent).toContain('cancelled')
    expect(screen.queryByTestId('cancel-workitem-button')).toBeNull()
    expect(screen.getByTestId('actions-none')).toBeTruthy()
  })

  it('编辑 blocked_by：勾选同项目工单保存 → updateWorkitem(blocked_by) → 依赖区更新', async () => {
    const api = new FakeApi()
    api.workitems.push(
      makeWorkitem({ id: 'w0', title: '前置' }),
      makeWorkitem({ id: 'w2', title: '另一个前置' }),
      makeWorkitem({ id: 'w1', title: '被测', blocked_by: ['w0'] }),
    )
    renderPanel(api, '#/projects/prod-1-1/workitems/w1')
    await flush()
    await click(screen.getByTestId('edit-blocked-by-button'))
    // 候选里不含自己
    expect(screen.queryByLabelText('blocked-by-w1')).toBeNull()
    expect((screen.getByLabelText('blocked-by-w0') as HTMLInputElement).checked).toBe(true)
    await toggle(screen.getByLabelText('blocked-by-w2'), true)
    await toggle(screen.getByLabelText('blocked-by-w0'), false)
    await submitForm(screen.getByTestId('blocked-by-form'))
    expect(api.callsOf('workitems.update')[0]?.args).toEqual({ id: 'w1', blocked_by: ['w2'] })
    expect(screen.getByTestId('dep-link-w2')).toBeTruthy()
    expect(screen.queryByTestId('dep-link-w0')).toBeNull()
  })

  it('编辑 blocked_by 失败：错误留在编辑器里、选择不丢', async () => {
    const api = new FakeApi()
    api.workitems.push(makeWorkitem({ id: 'w2', title: '另一个前置' }), makeWorkitem({ id: 'w1', title: '被测' }))
    api.failNext.set('workitems.update', 'blocked_by 成环')
    renderPanel(api, '#/projects/prod-1-1/workitems/w1')
    await flush()
    await click(screen.getByTestId('edit-blocked-by-button'))
    await toggle(screen.getByLabelText('blocked-by-w2'), true)
    await submitForm(screen.getByTestId('blocked-by-form'))
    expect(screen.getByTestId('blocked-by-error').textContent).toContain('blocked_by 成环')
    expect((screen.getByLabelText('blocked-by-w2') as HTMLInputElement).checked).toBe(true)
    expect(screen.getByTestId('blocked-by-form')).toBeTruthy()
    api.failNext.delete('workitems.update')
    await submitForm(screen.getByTestId('blocked-by-form'))
    expect(screen.getByTestId('dep-link-w2')).toBeTruthy()
  })

  it('文件行「打开 / 下载」：files.read 后给可点的下载链接', async () => {
    const api = new FakeApi()
    api.workitems.push(makeWorkitem({ id: 'w1', inputs: [FILE_INPUT] }))
    api.files.set('w1/fi1', { ...FILE_INPUT, size: 1, content_base64: 'YQ==' })
    renderPanel(api, '#/projects/prod-1-1/workitems/w1')
    await flush()
    const button = screen.getByTestId('file-row-fi1').querySelector('button')
    await click(button)
    expect(api.callsOf('files.read')[0]?.args).toEqual({ workitem_id: 'w1', id: 'fi1' })
    expect(screen.getByTestId('opened-file').textContent).toContain('笔记.md')
    expect(screen.getByTestId('opened-file').textContent).toContain('1 字节')
    const link = screen.getByTestId('opened-file-save')
    expect(link.getAttribute('href')).toBe('data:application/octet-stream;base64,YQ==')
    expect(link.getAttribute('download')).toBe('notes/笔记.md')
  })

  it('加载中画骨架；读不到工单（not_found）给错误条 + 重试', async () => {
    const hanging = new FakeApi()
    hanging.hang.add('workitems.get')
    const view = renderPanel(hanging, '#/projects/prod-1-1/workitems/w1')
    await flush()
    expect(screen.getByTestId('skeleton')).toBeTruthy()
    view.unmount()

    const api = new FakeApi()
    renderPanel(api, '#/projects/prod-1-1/workitems/w-missing')
    await flush()
    expect(screen.getByTestId('error-bar').textContent).toContain('加载 WorkItem 失败')
    expect(screen.getByTestId('error-bar').textContent).toContain('不存在')
    // 建上这颗工单后点重试 → 渲染详情
    api.workitems.push(makeWorkitem({ id: 'w-missing', title: '补上的工单' }))
    await click(screen.getByTestId('retry-button'))
    expect(screen.getByTestId('workitem-header').textContent).toContain('补上的工单')
  })

  it('返回看板走 navigate（没有看板筛选时带空筛选）', async () => {
    const api = new FakeApi()
    api.workitems.push(makeWorkitem({ id: 'w1' }))
    const navigate = vi.fn()
    renderNode(<WorkitemPage api={api} navigate={navigate} projectId="prod-1-1" workitemId="w1" />)
    await flush()
    await click(screen.getByTestId('back-to-board'))
    expect(navigate).toHaveBeenCalledWith({ name: 'board', projectId: 'prod-1-1' }, {})
  })

  it('从带筛选的看板点进来：回看板把进入时的 to / state 筛选带回去', async () => {
    const api = new FakeApi()
    api.workitems.push(makeWorkitem({ id: 'w1' }))
    const navigate = vi.fn()
    renderNode(
      <WorkitemPage
        api={api}
        navigate={navigate}
        projectId="prod-1-1"
        workitemId="w1"
        boardFilters={{ to: 'dev', state: 'in_review' }}
      />,
    )
    await flush()
    await click(screen.getByTestId('back-to-board'))
    expect(navigate).toHaveBeenCalledWith({ name: 'board', projectId: 'prod-1-1' }, { to: 'dev', state: 'in_review' })
  })
})
