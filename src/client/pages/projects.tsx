/**
 * 项目列表页 `#/products/:productId/projects`（方案 §4.3）。
 *
 * - 列：序号 `seq_no`、名称 `name` + `project_id`、状态徽标（open / closed）、更新时间、操作（打开看板 / 关闭项目）；
 * - 操作：新建项目（弹窗：`name`、`context_md`）；关闭项目（open → closed，弹窗二次确认）；
 * - 筛选：状态（全部 / open / closed）——走 `projects.list` 的 `status` 过滤（宿主支持；不筛在客户端）；
 * - 四态同产品页；写后立即刷新、写失败保留输入并挂错误条。
 */
import React, { useState } from 'react'
import type { FormEvent } from 'react'
import type { Project } from '../api.js'
import { errorMessage } from '../api.js'
import {
  EmptyState,
  ErrorBar,
  Field,
  Modal,
  PageHeader,
  ProjectStatusBadge,
  Skeleton,
  formatTime,
  styles,
} from '../components.js'
import type { PageProps } from '../nav.js'
import { useResource } from '../use-resource.js'

/** 状态筛选：全部 / open / closed。 */
type StatusFilter = 'all' | 'open' | 'closed'

const FILTERS: ReadonlyArray<{ value: StatusFilter; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'open', label: 'open' },
  { value: 'closed', label: 'closed' },
]

/** 项目列表页。 */
export function ProjectsPage({ api, navigate, productId }: PageProps & { productId: string }): JSX.Element {
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all')
  const [creating, setCreating] = useState(false)
  const [closing, setClosing] = useState<Project | null>(null)
  const [closeError, setCloseError] = useState<string | null>(null)
  const [closeBusy, setCloseBusy] = useState(false)
  const resource = useResource(
    (signal) =>
      api.listProjects(
        {
          product_id: productId,
          ...(statusFilter === 'all' ? {} : { status: statusFilter }),
        },
        signal,
      ),
    [api, productId, statusFilter],
  )
  const projects: Project[] = resource.data ?? []

  const confirmClose = async (): Promise<void> => {
    if (closing === null) return
    setCloseBusy(true)
    setCloseError(null)
    try {
      await api.closeProject(closing.project_id)
      setClosing(null)
      resource.reload()
    } catch (error) {
      setCloseError(errorMessage(error))
    } finally {
      setCloseBusy(false)
    }
  }

  return (
    <section style={styles.page} data-testid="projects-page">
      <PageHeader
        title="项目列表"
        subtitle={productId}
        actions={
          <>
            <button
              type="button"
              style={styles.button}
              data-testid="back-to-products"
              onClick={() => navigate({ name: 'products' })}
            >
              返回产品列表
            </button>
            <button
              type="button"
              style={styles.buttonPrimary}
              data-testid="new-project-button"
              onClick={() => setCreating(true)}
            >
              新建项目
            </button>
          </>
        }
      />
      <div style={styles.toolbar} role="group" aria-label="状态筛选">
        {FILTERS.map((filter) => (
          <button
            key={filter.value}
            type="button"
            data-testid={'project-filter-' + filter.value}
            style={statusFilter === filter.value ? styles.buttonPrimary : styles.button}
            aria-pressed={statusFilter === filter.value}
            onClick={() => setStatusFilter(filter.value)}
          >
            {filter.label}
          </button>
        ))}
      </div>
      {resource.status === 'loading' ? <Skeleton rows={4} /> : null}
      {resource.error !== null ? (
        <ErrorBar message={'加载项目失败：' + resource.error} onRetry={resource.reload} />
      ) : null}
      {resource.status === 'ready' && projects.length === 0 && resource.error === null ? (
        <EmptyState
          title={statusFilter === 'all' ? '这个产品下还没有项目' : '没有 ' + statusFilter + ' 状态的项目'}
          hint="新建一个项目，再进看板建 WorkItem。"
          action={
            <button type="button" style={styles.buttonPrimary} data-testid="empty-new-project-button" onClick={() => setCreating(true)}>
              新建项目
            </button>
          }
        />
      ) : null}
      {projects.length > 0 ? (
        <table style={styles.table} data-testid="projects-table">
          <thead>
            <tr>
              <th style={styles.th}>序号</th>
              <th style={styles.th}>项目</th>
              <th style={styles.th}>状态</th>
              <th style={styles.th}>更新时间</th>
              <th style={styles.th}>操作</th>
            </tr>
          </thead>
          <tbody>
            {projects.map((project) => (
              <tr key={project.project_id} data-testid={'project-row-' + project.project_id}>
                <td style={styles.td}>{String(project.seq_no)}</td>
                <td style={styles.td}>
                  <button
                    type="button"
                    style={{ ...styles.button, border: 'none', background: 'transparent', padding: 0, fontWeight: 600 }}
                    data-testid={'project-open-board-' + project.project_id}
                    onClick={() => navigate({ name: 'board', projectId: project.project_id })}
                  >
                    {project.name}
                  </button>
                  <div style={{ ...styles.muted, ...styles.mono }}>{project.project_id}</div>
                </td>
                <td style={styles.td}>
                  <ProjectStatusBadge status={project.status} />
                </td>
                <td style={styles.td}>{formatTime(project.update_time)}</td>
                <td style={styles.td}>
                  <div style={styles.row}>
                    <button
                      type="button"
                      style={styles.button}
                      data-testid={'open-board-' + project.project_id}
                      onClick={() => navigate({ name: 'board', projectId: project.project_id })}
                    >
                      打开看板
                    </button>
                    {project.status === 'open' ? (
                      <button
                        type="button"
                        style={styles.buttonDanger}
                        data-testid={'close-project-' + project.project_id}
                        onClick={() => {
                          setCloseError(null)
                          setClosing(project)
                        }}
                      >
                        关闭项目
                      </button>
                    ) : null}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      {creating ? (
        <CreateProjectModal
          api={api}
          productId={productId}
          onClose={() => setCreating(false)}
          onCreated={() => {
            setCreating(false)
            resource.reload()
          }}
        />
      ) : null}
      {closing === null ? null : (
        <Modal title="关闭项目" onClose={() => setClosing(null)}>
          <p style={{ margin: 0, fontSize: '13px' }}>
            关闭「{closing.name}」（{closing.project_id}）？关闭后不能再新建 WorkItem，已有 WorkItem 照常读写，且不能重开。
          </p>
          {closeError === null ? null : <ErrorBar message={'关闭项目失败：' + closeError} />}
          <div style={styles.row}>
            <button
              type="button"
              style={styles.buttonDanger}
              data-testid="confirm-close-project"
              disabled={closeBusy}
              onClick={() => {
                void confirmClose()
              }}
            >
              {closeBusy ? '关闭中…' : '确认关闭'}
            </button>
            <button type="button" style={styles.button} onClick={() => setClosing(null)}>
              取消
            </button>
          </div>
        </Modal>
      )}
    </section>
  )
}

/** 新建项目弹窗（`name` 必填，`context_md` 可选；`product_id` 由上页带入、不给改）。 */
export function CreateProjectModal({
  api,
  productId,
  onClose,
  onCreated,
}: {
  api: PageProps['api']
  productId: string
  onClose: () => void
  onCreated: () => void
}): JSX.Element {
  const [name, setName] = useState('')
  const [contextMd, setContextMd] = useState('')
  const [nameError, setNameError] = useState<string | undefined>(undefined)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    if (name.trim().length === 0) {
      setNameError('name 必填')
      return
    }
    setNameError(undefined)
    setBusy(true)
    setSubmitError(null)
    try {
      await api.createProject({
        product_id: productId,
        name: name.trim(),
        ...(contextMd.trim().length === 0 ? {} : { context_md: contextMd }),
      })
      onCreated()
    } catch (error) {
      setSubmitError(errorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal title="新建项目" onClose={onClose}>
      <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
        <div style={{ ...styles.muted, ...styles.mono }}>产品：{productId}</div>
        <Field label="name" error={nameError}>
          <input
            aria-label="name"
            style={styles.input}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </Field>
        <Field label="context_md" hint="项目上下文（Markdown，可空）">
          <textarea
            aria-label="context_md"
            style={styles.textarea}
            value={contextMd}
            onChange={(event) => setContextMd(event.target.value)}
          />
        </Field>
        {submitError === null ? null : <ErrorBar message={'新建项目失败：' + submitError} />}
        <div style={styles.row}>
          <button type="submit" style={styles.buttonPrimary} data-testid="submit-project-button" disabled={busy}>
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
