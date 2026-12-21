/**
 * 产品列表页 `#/products`（方案 §4.2）。
 *
 * - 列：产品名 `name` + `product_id` 副标题、`git_url`（mono）、项目数、更新时间；
 * - 操作：新建产品（弹窗：`product_id` / `name` / `git_url` / `description` / `license`）；点行进入项目列表；
 * - 校验：`product_id` 必填，格式同宿主 `PRODUCT_ID_PATTERN`（`^[A-Za-z][A-Za-z0-9_-]{0,31}$`，直接引领域常量，不抄第二份）；
 * - 四态：default / empty（引导新建）/ loading（骨架）/ error（错误条 + 重试）；
 * - 项目数：`projects.list` 一次取全部项目，按 `product_id` 数（数据通道没有「按产品计数」的方法，方案 §4.8 清单里也没有）；
 * - 写后立即刷新；写失败弹窗不关、已填输入保留，弹窗里挂错误条。
 */
import React, { useMemo, useState } from 'react'
import type { FormEvent } from 'react'
import type { Product } from '../api.js'
import { errorMessage } from '../api.js'
import { PRODUCT_ID_PATTERN } from '../../domain/product-project.js'
import {
  EmptyState,
  ErrorBar,
  Field,
  Modal,
  PageHeader,
  Skeleton,
  formatTime,
  styles,
} from '../components.js'
import type { PageProps } from '../nav.js'
import { useResource } from '../use-resource.js'

interface ProductFormState {
  product_id: string
  name: string
  git_url: string
  description: string
  license: string
}

const EMPTY_FORM: ProductFormState = { product_id: '', name: '', git_url: '', description: '', license: '' }

/** 新建产品弹窗的本地校验（`product_id` 格式照方案 §4.2；另外两个必填与宿主写入入口一致）。 */
export function validateProductForm(form: ProductFormState): Record<string, string> {
  const errors: Record<string, string> = {}
  const productId = form.product_id.trim()
  if (productId.length === 0) errors.product_id = 'product_id 必填'
  else if (!PRODUCT_ID_PATTERN.test(productId)) {
    errors.product_id = 'product_id 必须匹配 ^[A-Za-z][A-Za-z0-9_-]{0,31}$（字母开头，最长 32 个字符）'
  }
  if (form.name.trim().length === 0) errors.name = 'name 必填'
  if (form.git_url.trim().length === 0) errors.git_url = 'git_url 必填'
  return errors
}

/** 产品列表页。 */
export function ProductsPage({ api, navigate }: PageProps): JSX.Element {
  const [creating, setCreating] = useState(false)
  const resource = useResource(
    async (signal) => {
      const [products, projects] = await Promise.all([
        api.listProducts(signal),
        api.listProjects(undefined, signal),
      ])
      return { products, projects }
    },
    [api],
  )
  const projectCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const project of resource.data?.projects ?? []) {
      counts.set(project.product_id, (counts.get(project.product_id) ?? 0) + 1)
    }
    return counts
  }, [resource.data])
  const products: Product[] = resource.data?.products ?? []
  const openCreate = (): void => setCreating(true)
  const createButton = (
    <button type="button" style={styles.buttonPrimary} data-testid="new-product-button" onClick={openCreate}>
      新建产品
    </button>
  )

  return (
    <section style={styles.page} data-testid="products-page">
      <PageHeader
        title="产品"
        subtitle={resource.status === 'ready' ? '共 ' + String(products.length) + ' 个产品' : undefined}
        actions={createButton}
      />
      {resource.status === 'loading' ? <Skeleton rows={4} /> : null}
      {resource.error !== null ? (
        <ErrorBar message={'加载产品失败：' + resource.error} onRetry={resource.reload} />
      ) : null}
      {resource.status === 'ready' && products.length === 0 && resource.error === null ? (
        <EmptyState
          title="还没有产品"
          hint="新建一个产品，再在它下面建项目与 WorkItem。"
          action={
            <button type="button" style={styles.buttonPrimary} data-testid="empty-new-product-button" onClick={openCreate}>
              新建产品
            </button>
          }
        />
      ) : null}
      {products.length > 0 ? (
        <table style={styles.table} data-testid="products-table">
          <thead>
            <tr>
              <th style={styles.th}>产品</th>
              <th style={styles.th}>git_url</th>
              <th style={styles.th}>项目数</th>
              <th style={styles.th}>更新时间</th>
            </tr>
          </thead>
          <tbody>
            {products.map((product) => (
              <tr
                key={product.product_id}
                data-testid={'product-row-' + product.product_id}
                style={{ cursor: 'pointer' }}
                onClick={() => navigate({ name: 'projects', productId: product.product_id })}
              >
                <td style={styles.td}>
                  <div style={{ fontWeight: 600 }}>{product.name}</div>
                  <div style={{ ...styles.muted, ...styles.mono }}>{product.product_id}</div>
                </td>
                <td style={styles.td}>
                  <span style={styles.mono}>{product.git_url}</span>
                </td>
                <td style={styles.td} data-testid={'product-projects-' + product.product_id}>
                  {String(projectCounts.get(product.product_id) ?? 0)}
                </td>
                <td style={styles.td}>{formatTime(product.update_time)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      {creating ? (
        <CreateProductModal
          api={api}
          onClose={() => setCreating(false)}
          onCreated={() => {
            setCreating(false)
            resource.reload()
          }}
        />
      ) : null}
    </section>
  )
}

/** 新建产品弹窗（五个字段；校验 / 提交失败都留在弹窗里，不丢输入）。 */
export function CreateProductModal({
  api,
  onClose,
  onCreated,
}: {
  api: PageProps['api']
  onClose: () => void
  onCreated: () => void
}): JSX.Element {
  const [form, setForm] = useState<ProductFormState>(EMPTY_FORM)
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const update = (patch: Partial<ProductFormState>): void => setForm((previous) => ({ ...previous, ...patch }))

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    const errors = validateProductForm(form)
    setFieldErrors(errors)
    if (Object.keys(errors).length > 0) return
    setBusy(true)
    setSubmitError(null)
    try {
      const description = form.description.trim()
      const license = form.license.trim()
      await api.createProduct({
        product_id: form.product_id.trim(),
        name: form.name.trim(),
        git_url: form.git_url.trim(),
        ...(description.length === 0 ? {} : { description }),
        ...(license.length === 0 ? {} : { license }),
      })
      onCreated()
    } catch (error) {
      setSubmitError(errorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal title="新建产品" onClose={onClose}>
      <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
        <Field label="product_id" hint="字母开头，字母 / 数字 / 下划线 / 连字符，最长 32 个字符" error={fieldErrors.product_id}>
          <input
            aria-label="product_id"
            style={styles.input}
            value={form.product_id}
            onChange={(event) => update({ product_id: event.target.value })}
          />
        </Field>
        <Field label="name" error={fieldErrors.name}>
          <input
            aria-label="name"
            style={styles.input}
            value={form.name}
            onChange={(event) => update({ name: event.target.value })}
          />
        </Field>
        <Field label="git_url" error={fieldErrors.git_url}>
          <input
            aria-label="git_url"
            style={styles.input}
            value={form.git_url}
            onChange={(event) => update({ git_url: event.target.value })}
          />
        </Field>
        <Field label="description">
          <textarea
            aria-label="description"
            style={styles.textarea}
            value={form.description}
            onChange={(event) => update({ description: event.target.value })}
          />
        </Field>
        <Field label="license">
          <input
            aria-label="license"
            style={styles.input}
            value={form.license}
            onChange={(event) => update({ license: event.target.value })}
          />
        </Field>
        {submitError === null ? null : <ErrorBar message={'新建产品失败：' + submitError} />}
        <div style={styles.row}>
          <button type="submit" style={styles.buttonPrimary} data-testid="submit-product-button" disabled={busy}>
            {busy ? '提交中…' : '创建'}
          </button>
          <button type="button" style={styles.button} onClick={onClose}>
            取消
          </button>
        </div>
      </form>
    </Modal>
  )
}
