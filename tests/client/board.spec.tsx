// @vitest-environment jsdom
/**
 * 项目看板页 `#/projects/:projectId/board`（方案 §4.4）：6 列固定顺序与 FIFO、done / cancelled 折叠、
 * 卡片字段（to / requires_review / 阻塞标记 / 更新时间）、to / state 筛选写进 URL use、四态、新建 WorkItem 弹窗。
 */
import React from 'react'
import { describe, expect, it, vi } from 'vitest'
import { screen } from '@testing-library/react'
import { BoardPage } from '../../src/client/pages/board.js'
import type { BoardFilters } from '../../src/client/routes.js'
import { FakeApi, makeWorkitem } from './fake-api.js'
import { act, click, fill, flush, renderNode, renderPanel, selectOption, submitForm, toggle } from './harness.js'

function columnStates(): string[] {
  return Array.from(document.querySelectorAll('[data-testid^="column-"]')).map(
    (node) => node.getAttribute('data-state') ?? '',
  )
}

function cardIdsInColumn(state: string): string[] {
  const column = screen.getByTestId('column-' + state)
  return Array.from(column.querySelectorAll('[data-testid^="card-"]'))
    .map((node) => node.getAttribute('data-testid') ?? '')
    .filter(
      (id) =>
        !id.startsWith('card-to-') &&
        !id.startsWith('card-review-') &&
        !id.startsWith('card-blocked-') &&
        !id.startsWith('card-open-'),
    )
    .map((id) => id.replace('card-', ''))
}

describe('看板页', () => {
  it('6 列固定顺序（queued → cancelled）', async () => {
    const api = new FakeApi()
    api.workitems.push(makeWorkitem())
    renderPanel(api, '#/projects/prod-1-1/board')
    await flush()
    expect(columnStates()).toEqual(['queued', 'working', 'in_review', 'done', 'failed', 'cancelled'])
  })

  it('列内按 created_at 升序（FIFO，同刻按 id）', async () => {
    const api = new FakeApi()
    api.workitems.push(
      makeWorkitem({ id: 'w2', title: '后建', created_at: '2026-01-01T00:00:02.000Z' }),
      makeWorkitem({ id: 'w1', title: '先建', created_at: '2026-01-01T00:00:01.000Z' }),
      makeWorkitem({ id: 'w3', title: '同刻', created_at: '2026-01-01T00:00:01.000Z' }),
    )
    renderPanel(api, '#/projects/prod-1-1/board')
    await flush()
    expect(cardIdsInColumn('queued')).toEqual(['w1', 'w3', 'w2'])
  })

  it('done / cancelled 默认折叠，列头可展开 / 折叠', async () => {
    const api = new FakeApi()
    api.workitems.push(
      makeWorkitem({ id: 'w1', title: '已完成', state: 'done' }),
      makeWorkitem({ id: 'w2', title: '已取消', state: 'cancelled' }),
      makeWorkitem({ id: 'w3', title: '进行中', state: 'working' }),
    )
    renderPanel(api, '#/projects/prod-1-1/board')
    await flush()
    expect(screen.getByTestId('toggle-done').getAttribute('aria-expanded')).toBe('false')
    expect(screen.getByTestId('toggle-cancelled').getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByTestId('card-w1')).toBeNull()
    expect(screen.queryByTestId('card-w2')).toBeNull()
    expect(screen.getByTestId('card-w3')).toBeTruthy()
    expect(screen.getByTestId('column-done').textContent).toContain('done · 已完成（1）')

    await click(screen.getByTestId('toggle-done'))
    expect(screen.getByTestId('toggle-done').getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByTestId('card-w1')).toBeTruthy()
    expect(screen.queryByTestId('card-w2')).toBeNull()

    await click(screen.getByTestId('toggle-cancelled'))
    expect(screen.getByTestId('card-w2')).toBeTruthy()

    await click(screen.getByTestId('toggle-done'))
    expect(screen.queryByTestId('card-w1')).toBeNull()
  })

  it('卡片字段：to、requires_review、未满足依赖的阻塞标记、更新时间；依赖已完成不标阻塞', async () => {
    const api = new FakeApi()
    api.workitems.push(
      makeWorkitem({ id: 'w0', title: '前置', state: 'done', updated_at: '2026-02-03T04:05:06.000Z' }),
      makeWorkitem({
        id: 'w1',
        title: '被阻塞的',
        to: 'human:web',
        requires_review: true,
        blocked_by: ['w0'],
        updated_at: '2026-02-03T04:05:06.000Z',
      }),
      makeWorkitem({ id: 'w2', title: '被未知依赖阻塞', blocked_by: ['w0', 'w-missing'] }),
      makeWorkitem({ id: 'w3', title: '依赖已满足', blocked_by: ['w0'] }),
    )
    api.workitems.push(makeWorkitem({ id: 'w-done', title: '前置完成', state: 'done' }))
    renderPanel(api, '#/projects/prod-1-1/board')
    await flush()
    expect(screen.getByTestId('card-to-w1').textContent).toBe('to: human:web')
    expect(screen.getByTestId('card-review-w1').textContent).toBe('需审核')
    expect(screen.getByTestId('card-w1').textContent).toContain('更新 2026-02-03 04:05:06')
    // w1 的依赖 w0 是 done → 已满足，不显示阻塞标记；w2 的 w0 满足、w-missing 读不到 → 未满足
    expect(screen.queryByTestId('card-blocked-w1')).toBeNull()
    expect(screen.getByTestId('card-blocked-w2').textContent).toBe('被 w-missing 阻塞')
    expect(screen.queryByTestId('card-blocked-w3')).toBeNull()
    expect(screen.queryByTestId('card-review-w3')).toBeNull()
  })

  it('to / state 筛选：当前列表按筛选过滤，改筛选时把新条件交给 onFiltersChange（写 URL）', async () => {
    const api = new FakeApi()
    api.workitems.push(
      makeWorkitem({ id: 'w1', title: 'dev 的', to: 'dev', state: 'queued' }),
      makeWorkitem({ id: 'w2', title: 'web 的', to: 'human:web', state: 'queued' }),
      makeWorkitem({ id: 'w3', title: 'dev 审核中', to: 'dev', state: 'in_review' }),
    )
    const changes: BoardFilters[] = []
    function Harness(): JSX.Element {
      const [filters, setFilters] = React.useState<BoardFilters>({ to: 'dev' })
      return (
        <BoardPage
          api={api}
          navigate={() => {}}
          projectId="prod-1-1"
          filters={filters}
          onFiltersChange={(next) => {
            changes.push(next)
            setFilters(next)
          }}
        />
      )
    }
    renderNode(<Harness />)
    await flush()
    expect(screen.getByTestId('card-w1')).toBeTruthy()
    expect(screen.getByTestId('card-w3')).toBeTruthy()
    expect(screen.queryByTestId('card-w2')).toBeNull()
    expect((screen.getByLabelText('to-filter') as HTMLSelectElement).value).toBe('dev')

    await selectOption(screen.getByLabelText('to-filter'), 'human:web')
    expect(changes.at(-1)).toEqual({ to: 'human:web' })
    expect(screen.getByTestId('card-w2')).toBeTruthy()
    expect(screen.queryByTestId('card-w1')).toBeNull()

    await selectOption(screen.getByLabelText('state-filter'), 'in_review')
    expect(changes.at(-1)).toEqual({ to: 'human:web', state: 'in_review' })
    expect(screen.getByTestId('board-filter-empty')).toBeTruthy()

    await click(screen.getByTestId('clear-board-filters'))
    expect(changes.at(-1)).toEqual({})
    expect(screen.getByTestId('card-w1')).toBeTruthy()
    expect(screen.getByTestId('card-w2')).toBeTruthy()
    expect(screen.getByTestId('card-w3')).toBeTruthy()

    // state 筛选单独生效：只剩 in_review 的卡片，其它列显示（空）
    await selectOption(screen.getByLabelText('state-filter'), 'in_review')
    expect(changes.at(-1)).toEqual({ state: 'in_review' })
    expect(screen.getByTestId('card-w3')).toBeTruthy()
    expect(screen.queryByTestId('card-w1')).toBeNull()
    expect(screen.getByTestId('column-queued').textContent).toContain('（空）')
  })

  it('URL query 带筛选进来时由 hash 还原（面板层）：只显示匹配的卡片', async () => {
    const api = new FakeApi()
    api.workitems.push(
      makeWorkitem({ id: 'w1', to: 'dev', state: 'queued' }),
      makeWorkitem({ id: 'w2', to: 'human:web', state: 'queued' }),
    )
    renderPanel(api, '#/projects/prod-1-1/board?to=dev&state=queued')
    await flush()
    expect(screen.getByTestId('card-w1')).toBeTruthy()
    expect(screen.queryByTestId('card-w2')).toBeNull()
    expect((screen.getByLabelText('to-filter') as HTMLSelectElement).value).toBe('dev')
    expect((screen.getByLabelText('state-filter') as HTMLSelectElement).value).toBe('queued')

    // 改筛选 → 写回 hash（可复制）
    await selectOption(screen.getByLabelText('to-filter'), 'human:web')
    await flush()
    expect(window.location.hash).toBe('#/projects/prod-1-1/board?to=human%3Aweb&state=queued')
    expect(screen.getByTestId('card-w2')).toBeTruthy()
  })

  it('empty：还没有 WorkItem + 新建按钮', async () => {
    const api = new FakeApi()
    renderPanel(api, '#/projects/prod-1-1/board')
    await flush()
    expect(screen.getByTestId('empty-state').textContent).toContain('还没有 WorkItem')
    expect(screen.queryByTestId('board-columns')).toBeNull()
  })

  it('loading / error：骨架与错误条 + 重试', async () => {
    const api = new FakeApi()
    api.hang.add('workitems.list')
    const view = renderPanel(api, '#/projects/prod-1-1/board')
    await flush()
    expect(screen.getByTestId('skeleton')).toBeTruthy()
    view.unmount()

    const failing = new FakeApi()
    failing.workitems.push(makeWorkitem())
    failing.failAlways.set('workitems.list', '列表挂了')
    renderPanel(failing, '#/projects/prod-1-1/board')
    await flush()
    expect(screen.getByTestId('error-bar').textContent).toContain('列表挂了')
    failing.failAlways.delete('workitems.list')
    await click(screen.getByTestId('retry-button'))
    expect(screen.getByTestId('card-w1')).toBeTruthy()
  })

  it('in_review + requires_review 的卡片有行内通过 / 驳回：通过 → decideReview(approve) → 立即刷新', async () => {
    const api = new FakeApi()
    api.workitems.push(
      makeWorkitem({ id: 'w1', title: '待审的', state: 'in_review', requires_review: true, to: 'dev' }),
      makeWorkitem({ id: 'w2', title: '免审的 in_review', state: 'in_review', requires_review: false, to: 'dev' }),
      makeWorkitem({ id: 'w3', title: '排队中', state: 'queued', requires_review: true }),
    )
    const navigate = vi.fn()
    renderNode(
      <BoardPage api={api} navigate={navigate} projectId="prod-1-1" filters={{}} onFiltersChange={() => {}} />,
    )
    await flush()
    await click(screen.getByTestId('toggle-done'))
    await click(screen.getByTestId('toggle-done'))
    // 只有 in_review 且 requires_review 的卡片有行内审核按钮
    expect(screen.getByTestId('board-approve-w1')).toBeTruthy()
    expect(screen.queryByTestId('board-approve-w2')).toBeNull()
    expect(screen.queryByTestId('board-approve-w3')).toBeNull()

    await click(screen.getByTestId('board-approve-w1'))
    expect(api.callsOf('reviews.decide')).toHaveLength(0)
    await click(screen.getByTestId('board-confirm-approve-w1'))
    expect(api.callsOf('reviews.decide')[0]?.args).toEqual({
      workitem_id: 'w1',
      decision: 'approve',
      notify_session: false,
    })
    const decideArgs = api.callsOf('reviews.decide')[0]?.args as Record<string, unknown>
    expect(decideArgs).not.toHaveProperty('decided_by')
    // 通过后写后立即刷新：工单变 done，重新出现在折叠的 done 列里（先展开才看得到）
    expect(screen.queryByTestId('card-w1')).toBeNull()
    expect(screen.getByTestId('column-done').textContent).toContain('done · 已完成（1）')
    await click(screen.getByTestId('toggle-done'))
    expect(screen.getByTestId('card-w1').textContent).toContain('待审的')
    // 点审核按钮不该顺带跳进详情
    expect(navigate).not.toHaveBeenCalled()
  })

  it('看板卡片行内驳回：reason 必填（本地拦），填了才发 decideReview(reject) → 立即刷新；点审核控件不跳详情', async () => {
    const api = new FakeApi()
    api.workitems.push(
      makeWorkitem({ id: 'w1', title: '待审的', state: 'in_review', requires_review: true, to: 'dev' }),
    )
    const navigate = vi.fn()
    renderNode(
      <BoardPage api={api} navigate={navigate} projectId="prod-1-1" filters={{}} onFiltersChange={() => {}} />,
    )
    await flush()
    await click(screen.getByTestId('board-reject-w1'))
    await click(screen.getByTestId('board-confirm-reject-w1'))
    expect(navigate).not.toHaveBeenCalled()
    expect(screen.getByTestId('board-review-error-w1').textContent).toContain('驳回必须填写原因')
    expect(api.callsOf('reviews.decide')).toHaveLength(0)
    await fill(screen.getByLabelText('board-reject-reason-w1'), '补测试')
    await click(screen.getByTestId('board-confirm-reject-w1'))
    expect(navigate).not.toHaveBeenCalled()
    expect(api.callsOf('reviews.decide')[0]?.args).toEqual({
      workitem_id: 'w1',
      decision: 'reject',
      reason: '补测试',
    })
    // 打回后回到 queued：卡片出现在 queued 列，不再是 in_review（行内审核按钮消失）
    expect(screen.getByTestId('column-queued').textContent).toContain('待审的')
    expect(screen.queryByTestId('board-approve-w1')).toBeNull()
  })

  it('看板卡片行内审核失败：错误留在卡片里、reason 输入不丢，工单状态不变', async () => {
    const api = new FakeApi()
    api.workitems.push(
      makeWorkitem({ id: 'w1', title: '待审的', state: 'in_review', requires_review: true, to: 'dev' }),
    )
    api.failNext.set('reviews.decide', '工单已不在 in_review')
    renderNode(
      <BoardPage api={api} navigate={() => {}} projectId="prod-1-1" filters={{}} onFiltersChange={() => {}} />,
    )
    await flush()
    await click(screen.getByTestId('board-reject-w1'))
    await fill(screen.getByLabelText('board-reject-reason-w1'), '再改改')
    await click(screen.getByTestId('board-confirm-reject-w1'))
    expect(screen.getByTestId('board-review-error-w1').textContent).toContain('工单已不在 in_review')
    expect((screen.getByLabelText('board-reject-reason-w1') as HTMLTextAreaElement).value).toBe('再改改')
    expect(screen.getByTestId('board-approve-w1')).toBeTruthy()
    expect(screen.getByTestId('column-in_review').textContent).toContain('待审的')
  })

  it('点卡片标题（<button>）进详情；卡片容器是普通 div（没有 role=button）', async () => {
    const api = new FakeApi()
    api.workitems.push(makeWorkitem({ id: 'w1' }))
    const navigate = vi.fn()
    renderNode(
      <BoardPage api={api} navigate={navigate} projectId="prod-1-1" filters={{}} onFiltersChange={() => {}} />,
    )
    await flush()
    const card = screen.getByTestId('card-w1')
    expect(card.getAttribute('role')).toBeNull()
    expect(card.tagName).toBe('DIV')
    const title = screen.getByTestId('card-open-w1')
    expect(title.tagName).toBe('BUTTON')
    expect(title.getAttribute('type')).toBe('button')
    expect(title.textContent).toBe('写文档')
    // 点卡片空白处不跳详情（只有标题按钮打开详情）
    await click(card)
    expect(navigate).not.toHaveBeenCalled()
    await click(title)
    expect(navigate).toHaveBeenCalledWith({ name: 'workitem', projectId: 'prod-1-1', workitemId: 'w1' })
  })

  it('新建 WorkItem：校验必填，成功提交字段（不传 from），然后刷新列表', async () => {
    const api = new FakeApi()
    api.workitems.push(makeWorkitem({ id: 'w0', title: '前置工单' }))
    renderPanel(api, '#/projects/prod-1-1/board')
    await flush()
    await click(screen.getByTestId('new-workitem-button'))
    await submitForm(screen.getByTestId('submit-workitem-button').closest('form'))
    const modalText = screen.getByTestId('modal').textContent ?? ''
    expect(modalText).toContain('title 必填')
    expect(modalText).toContain('input_content 必填')
    expect(modalText).toContain('to 必填')
    expect(api.callsOf('workitems.create')).toHaveLength(0)

    await fill(screen.getByLabelText('title'), '新工单')
    await fill(screen.getByLabelText('input_content'), '## 背景\n做完就行')
    await fill(screen.getByLabelText('to'), 'human:web')
    await toggle(screen.getByLabelText('requires_review'), true)
    await toggle(screen.getByLabelText('blocked_by-w0'), true)
    await submitForm(screen.getByTestId('submit-workitem-button').closest('form'))
    expect(screen.queryByTestId('modal')).toBeNull()
    const args = api.callsOf('workitems.create')[0]?.args as Record<string, unknown>
    expect(args).toEqual({
      project_id: 'prod-1-1',
      title: '新工单',
      input_content: '## 背景\n做完就行',
      to: 'human:web',
      requires_review: true,
      blocked_by: ['w0'],
    })
    expect(args).not.toHaveProperty('from')
    expect(screen.getByTestId('card-w-new-1').textContent).toContain('新工单')
  })

  it('新建 WorkItem 的 inputs：选中的文件读成 base64 随 input_files 提交', async () => {
    const api = new FakeApi()
    renderPanel(api, '#/projects/prod-1-1/board')
    await flush()
    await click(screen.getByTestId('new-workitem-button'))
    await fill(screen.getByLabelText('title'), '带附件的工单')
    await fill(screen.getByLabelText('input_content'), '看附件')
    await fill(screen.getByLabelText('to'), 'dev')
    const fileInput = screen.getByLabelText('inputs') as HTMLInputElement
    const file = new File(['hi'], 'note.txt', { type: 'text/plain' })
    Object.defineProperty(fileInput, 'files', { value: [file], configurable: true })
    await act(async () => {
      fileInput.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(screen.getByTestId('inputs-selected').textContent).toContain('note.txt')
    await submitForm(screen.getByTestId('submit-workitem-button').closest('form'))
    const args = api.callsOf('workitems.create')[0]?.args as Record<string, unknown>
    expect(args.input_files).toEqual([{ path: 'note.txt', content_base64: 'aGk=' }])
    // 落库后工单带上输入文件元数据（看板卡片点进详情能看到文件行）
    expect(screen.getByTestId('card-w-new-1').textContent).toContain('带附件的工单')
  })

  it('新建失败：弹窗不关、输入保留、挂错误条', async () => {
    const api = new FakeApi()
    api.failNext.set('workitems.create', 'blocked_by 成环')
    renderPanel(api, '#/projects/prod-1-1/board')
    await flush()
    await click(screen.getByTestId('new-workitem-button'))
    await fill(screen.getByLabelText('title'), '新工单')
    await fill(screen.getByLabelText('input_content'), '内容')
    await fill(screen.getByLabelText('to'), 'dev')
    await submitForm(screen.getByTestId('submit-workitem-button').closest('form'))
    expect(screen.getByTestId('modal').textContent).toContain('新建 WorkItem 失败：blocked_by 成环')
    expect((screen.getByLabelText('title') as HTMLInputElement).value).toBe('新工单')
    expect((screen.getByLabelText('input_content') as HTMLTextAreaElement).value).toBe('内容')
    api.failNext.delete('workitems.create')
    await submitForm(screen.getByTestId('submit-workitem-button').closest('form'))
    expect(screen.queryByTestId('modal')).toBeNull()
    expect(screen.getByTestId('card-w-new-1')).toBeTruthy()
  })
})
