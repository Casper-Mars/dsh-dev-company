// @vitest-environment jsdom
/**
 * 产品列表页 `#/products`（方案 §4.2）：四态（default / empty / loading / error）、新建弹窗校验与失败保留输入、
 * 点行进项目列表。
 */
import React from 'react'
import { describe, expect, it, vi } from 'vitest'
import { screen } from '@testing-library/react'
import { ProductsPage, validateProductForm } from '../../src/client/pages/products.js'
import { FakeApi, makeProduct, makeProject } from './fake-api.js'
import { click, fill, flush, renderNode, renderPanel, submitForm } from './harness.js'

describe('产品列表页', () => {
  it('default：名称 + product_id、git_url、项目数、更新时间', async () => {
    const api = new FakeApi()
    api.products.push(
      makeProduct({ product_id: 'prod-1', name: '研发公司', git_url: 'https://example.com/a.git', update_time: '2026-02-03T04:05:06.000Z' }),
    )
    api.projects.push(
      makeProject({ project_id: 'prod-1-1', product_id: 'prod-1', seq_no: 1 }),
      makeProject({ project_id: 'prod-1-2', product_id: 'prod-1', seq_no: 2 }),
      makeProject({ project_id: 'prod-2-1', product_id: 'prod-2', seq_no: 1 }),
    )
    renderPanel(api, '#/products')
    await flush()
    const row = screen.getByTestId('product-row-prod-1')
    expect(row.textContent).toContain('研发公司')
    expect(row.textContent).toContain('prod-1')
    expect(row.textContent).toContain('https://example.com/a.git')
    expect(row.textContent).toContain('2026-02-03 04:05:06')
    expect(screen.getByTestId('product-projects-prod-1').textContent).toBe('2')
    expect(screen.getByTestId('products-page').textContent).toContain('共 1 个产品')
  })

  it('empty：引导新建（空态里也有新建按钮）', async () => {
    const api = new FakeApi()
    renderPanel(api, '#/products')
    await flush()
    expect(screen.getByTestId('empty-state').textContent).toContain('还没有产品')
    expect(screen.queryByTestId('products-table')).toBeNull()
    expect(screen.getByTestId('new-product-button')).toBeTruthy()
  })

  it('loading：首屏画骨架（方法挂起时）', async () => {
    const api = new FakeApi()
    api.hang.add('products.list')
    renderPanel(api, '#/products')
    await flush()
    expect(screen.getByTestId('skeleton')).toBeTruthy()
    expect(screen.queryByTestId('products-table')).toBeNull()
    expect(screen.queryByTestId('empty-state')).toBeNull()
  })

  it('error：错误条 + 重试，重试成功换成列表', async () => {
    const api = new FakeApi()
    api.products.push(makeProduct())
    api.failAlways.set('products.list', '数据通道不可达')
    renderPanel(api, '#/products')
    await flush()
    const bar = screen.getByTestId('error-bar')
    expect(bar.textContent).toContain('数据通道不可达')
    expect(screen.queryByTestId('products-table')).toBeNull()
    // 第二次换成能答的通道：点重试 → 列表出来、错误条消失
    api.failAlways.delete('products.list')
    await click(screen.getByTestId('retry-button'))
    expect(screen.queryByTestId('error-bar')).toBeNull()
    expect(screen.getByTestId('products-table').textContent).toContain('研发公司')
  })

  it('刷新失败保留上次数据并挂错误条（不切回骨架 / 空态）', async () => {
    const api = new FakeApi()
    api.products.push(makeProduct())
    renderPanel(api, '#/products')
    await flush()
    expect(screen.getByTestId('products-table')).toBeTruthy()
    // 写操作触发 reload：这次列表装载失败
    api.failNext.set('products.list', '刷新失败')
    await click(screen.getByTestId('new-product-button'))
    await fill(screen.getByLabelText('product_id'), 'prod-2')
    await fill(screen.getByLabelText('name'), '第二个产品')
    await fill(screen.getByLabelText('git_url'), 'https://example.com/b.git')
    await submitForm(screen.getByTestId('submit-product-button').closest('form'))
    // 弹窗关了（创建成功），列表刷新失败 → 旧数据保留 + 错误条
    expect(screen.queryByTestId('modal')).toBeNull()
    expect(screen.getByTestId('products-table').textContent).toContain('研发公司')
    expect(screen.getByTestId('error-bar').textContent).toContain('刷新失败')
  })

  it('新建弹窗：product_id 格式校验（本地拦，不发请求）', async () => {
    const api = new FakeApi()
    renderPanel(api, '#/products')
    await flush()
    await click(screen.getByTestId('new-product-button'))
    expect(screen.getByTestId('modal').textContent).toContain('新建产品')
    // 空提交：三个必填各自报错
    await submitForm(screen.getByTestId('submit-product-button').closest('form'))
    expect(screen.getByTestId('modal').textContent).toContain('product_id 必填')
    expect(screen.getByTestId('modal').textContent).toContain('name 必填')
    expect(screen.getByTestId('modal').textContent).toContain('git_url 必填')
    expect(api.callsOf('products.create')).toHaveLength(0)
    // 非法格式
    await fill(screen.getByLabelText('product_id'), '1bad')
    await fill(screen.getByLabelText('name'), '坏产品')
    await fill(screen.getByLabelText('git_url'), 'https://example.com/x.git')
    await submitForm(screen.getByTestId('submit-product-button').closest('form'))
    expect(screen.getByTestId('modal').textContent).toContain('product_id 必须匹配')
    expect(api.callsOf('products.create')).toHaveLength(0)
    // 合法：创建成功 → 弹窗关闭、列表刷新出新行
    await fill(screen.getByLabelText('product_id'), 'prod-9')
    await submitForm(screen.getByTestId('submit-product-button').closest('form'))
    expect(screen.queryByTestId('modal')).toBeNull()
    expect(api.callsOf('products.create')).toHaveLength(1)
    expect((api.callsOf('products.create')[0]?.args as Record<string, unknown>).product_id).toBe('prod-9')
    expect(screen.getByTestId('product-row-prod-9').textContent).toContain('坏产品')
  })

  it('新建失败：弹窗不关、已填输入保留、弹窗里挂错误条；再提交能成功', async () => {
    const api = new FakeApi()
    api.failNext.set('products.create', '产品已存在')
    renderPanel(api, '#/products')
    await flush()
    await click(screen.getByTestId('new-product-button'))
    await fill(screen.getByLabelText('product_id'), 'prod-1')
    await fill(screen.getByLabelText('name'), '研发公司')
    await fill(screen.getByLabelText('git_url'), 'https://example.com/a.git')
    await submitForm(screen.getByTestId('submit-product-button').closest('form'))
    expect(screen.getByTestId('modal').textContent).toContain('新建产品失败：产品已存在')
    expect((screen.getByLabelText('product_id') as HTMLInputElement).value).toBe('prod-1')
    expect((screen.getByLabelText('name') as HTMLInputElement).value).toBe('研发公司')
    await submitForm(screen.getByTestId('submit-product-button').closest('form'))
    expect(screen.queryByTestId('modal')).toBeNull()
    expect(screen.getByTestId('product-row-prod-1')).toBeTruthy()
  })

  it('validateProductForm：可选字段不拦，product_id 上限 32 字符', () => {
    expect(
      validateProductForm({ product_id: 'a'.repeat(32), name: 'n', git_url: 'u', description: '', license: '' }),
    ).toEqual({})
    expect(validateProductForm({ product_id: 'a'.repeat(33), name: 'n', git_url: 'u', description: '', license: '' }).product_id).toContain(
      '必须匹配',
    )
    expect(validateProductForm({ product_id: 'a', name: '', git_url: 'u', description: '', license: '' }).name).toBe('name 必填')
  })

  it('点行进项目列表（navigate 收到 projects 路由）', async () => {
    const api = new FakeApi()
    api.products.push(makeProduct())
    const navigate = vi.fn()
    renderNode(<ProductsPage api={api} navigate={navigate} />)
    await flush()
    await click(screen.getByTestId('product-row-prod-1'))
    expect(navigate).toHaveBeenCalledWith({ name: 'projects', productId: 'prod-1' })
  })
})
