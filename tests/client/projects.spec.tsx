// @vitest-environment jsdom
/**
 * 项目列表页 `#/products/:productId/projects`（方案 §4.3）：四态、状态筛选、新建 / 关闭项目、打开看板。
 */
import React from 'react'
import { describe, expect, it, vi } from 'vitest'
import { screen } from '@testing-library/react'
import { ProjectsPage } from '../../src/client/pages/projects.js'
import { FakeApi, makeProject } from './fake-api.js'
import { click, fill, flush, renderNode, renderPanel, submitForm } from './harness.js'

describe('项目列表页', () => {
  it('default：seq_no、名称 + project_id、状态徽标、更新时间、打开看板', async () => {
    const api = new FakeApi()
    api.projects.push(
      makeProject({ project_id: 'prod-1-1', product_id: 'prod-1', seq_no: 1, name: '首个项目', update_time: '2026-02-03T04:05:06.000Z' }),
      makeProject({ project_id: 'prod-1-2', product_id: 'prod-1', seq_no: 2, name: '第二个项目', status: 'closed', closed_at: '2026-02-04T00:00:00.000Z' }),
      makeProject({ project_id: 'prod-2-1', product_id: 'prod-2', seq_no: 1, name: '别的产品' }),
    )
    renderPanel(api, '#/products/prod-1/projects')
    await flush()
    const row = screen.getByTestId('project-row-prod-1-1')
    expect(row.textContent).toContain('1')
    expect(row.textContent).toContain('首个项目')
    expect(row.textContent).toContain('prod-1-1')
    expect(row.textContent).toContain('2026-02-03 04:05:06')
    expect(screen.getByTestId('project-status-open').textContent).toContain('open')
    expect(screen.getByTestId('project-status-closed').textContent).toContain('closed')
    expect(screen.getByTestId('open-board-prod-1-1')).toBeTruthy()
    expect(screen.queryByTestId('project-row-prod-2-1')).toBeNull()
    // 已关闭的项目不再有关闭按钮
    expect(screen.queryByTestId('close-project-prod-1-2')).toBeNull()
    expect(screen.getByTestId('close-project-prod-1-1')).toBeTruthy()
  })

  it('empty：该产品下没有项目', async () => {
    const api = new FakeApi()
    renderPanel(api, '#/products/prod-1/projects')
    await flush()
    expect(screen.getByTestId('empty-state').textContent).toContain('这个产品下还没有项目')
    expect(screen.queryByTestId('projects-table')).toBeNull()
  })

  it('loading：画骨架', async () => {
    const api = new FakeApi()
    api.hang.add('projects.list')
    renderPanel(api, '#/products/prod-1/projects')
    await flush()
    expect(screen.getByTestId('skeleton')).toBeTruthy()
  })

  it('error：错误条 + 重试', async () => {
    const api = new FakeApi()
    api.projects.push(makeProject())
    api.failAlways.set('projects.list', '通道断了')
    renderPanel(api, '#/products/prod-1/projects')
    await flush()
    expect(screen.getByTestId('error-bar').textContent).toContain('通道断了')
    api.failAlways.delete('projects.list')
    await click(screen.getByTestId('retry-button'))
    expect(screen.queryByTestId('error-bar')).toBeNull()
    expect(screen.getByTestId('project-row-prod-1-1')).toBeTruthy()
  })

  it('状态筛选走 projects.list 的 status 过滤', async () => {
    const api = new FakeApi()
    api.projects.push(
      makeProject({ project_id: 'prod-1-1', product_id: 'prod-1', seq_no: 1, name: '开着的' }),
      makeProject({ project_id: 'prod-1-2', product_id: 'prod-1', seq_no: 2, name: '关掉的', status: 'closed' }),
    )
    renderPanel(api, '#/products/prod-1/projects')
    await flush()
    expect(screen.getByTestId('project-row-prod-1-1')).toBeTruthy()
    expect(screen.getByTestId('project-row-prod-1-2')).toBeTruthy()

    await click(screen.getByTestId('project-filter-closed'))
    expect(api.callsOf('projects.list').at(-1)?.args).toEqual({ product_id: 'prod-1', status: 'closed' })
    expect(screen.queryByTestId('project-row-prod-1-1')).toBeNull()
    expect(screen.getByTestId('project-row-prod-1-2')).toBeTruthy()

    await click(screen.getByTestId('project-filter-open'))
    expect(api.callsOf('projects.list').at(-1)?.args).toEqual({ product_id: 'prod-1', status: 'open' })
    expect(screen.getByTestId('project-row-prod-1-1')).toBeTruthy()
    expect(screen.queryByTestId('project-row-prod-1-2')).toBeNull()

    await click(screen.getByTestId('project-filter-all'))
    expect(api.callsOf('projects.list').at(-1)?.args).toEqual({ product_id: 'prod-1' })
  })

  it('新建项目：name 必填，成功创建后刷新列表（project_id 由宿主分配）', async () => {
    const api = new FakeApi()
    api.projects.push(makeProject())
    renderPanel(api, '#/products/prod-1/projects')
    await flush()
    await click(screen.getByTestId('new-project-button'))
    await submitForm(screen.getByTestId('submit-project-button').closest('form'))
    expect(screen.getByTestId('modal').textContent).toContain('name 必填')
    expect(api.callsOf('projects.create')).toHaveLength(0)
    await fill(screen.getByLabelText('name'), '第二个项目')
    await fill(screen.getByLabelText('context_md'), '# 上下文')
    await submitForm(screen.getByTestId('submit-project-button').closest('form'))
    expect(screen.queryByTestId('modal')).toBeNull()
    expect(api.callsOf('projects.create')[0]?.args).toEqual({
      product_id: 'prod-1',
      name: '第二个项目',
      context_md: '# 上下文',
    })
    expect(screen.getByTestId('project-row-prod-1-2').textContent).toContain('第二个项目')
  })

  it('关闭项目：二次确认后 open → closed，刷新后只剩终态徽标', async () => {
    const api = new FakeApi()
    api.projects.push(makeProject())
    renderPanel(api, '#/products/prod-1/projects')
    await flush()
    await click(screen.getByTestId('close-project-prod-1-1'))
    expect(screen.getByTestId('modal').textContent).toContain('关闭后不能再新建 WorkItem')
    await click(screen.getByTestId('confirm-close-project'))
    expect(api.callsOf('projects.close')[0]?.args).toEqual({ project_id: 'prod-1-1' })
    expect(screen.queryByTestId('modal')).toBeNull()
    expect(screen.getByTestId('project-status-closed')).toBeTruthy()
    expect(screen.queryByTestId('close-project-prod-1-1')).toBeNull()
  })

  it('关闭失败：弹窗不关、挂错误条', async () => {
    const api = new FakeApi()
    api.projects.push(makeProject())
    api.failNext.set('projects.close', '项目不存在')
    renderPanel(api, '#/products/prod-1/projects')
    await flush()
    await click(screen.getByTestId('close-project-prod-1-1'))
    await click(screen.getByTestId('confirm-close-project'))
    expect(screen.getByTestId('modal').textContent).toContain('关闭项目失败：项目不存在')
    api.failNext.delete('projects.close')
    await click(screen.getByTestId('confirm-close-project'))
    expect(screen.queryByTestId('modal')).toBeNull()
    expect(screen.getByTestId('project-status-closed')).toBeTruthy()
  })

  it('打开看板 / 返回产品列表走 navigate', async () => {
    const api = new FakeApi()
    api.projects.push(makeProject())
    const navigate = vi.fn()
    renderNode(<ProjectsPage api={api} navigate={navigate} productId="prod-1" />)
    await flush()
    await click(screen.getByTestId('open-board-prod-1-1'))
    expect(navigate).toHaveBeenCalledWith({ name: 'board', projectId: 'prod-1-1' })
    await click(screen.getByTestId('back-to-products'))
    expect(navigate).toHaveBeenCalledWith({ name: 'products' })
  })
})
