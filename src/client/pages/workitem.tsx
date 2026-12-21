/**
 * WorkItem 详情页 `#/projects/:projectId/workitems/:workitemId`（方案 §4.5）。
 *
 * - 顶部：title、state 徽标、`from → to`、`requires_review`、创建 / 开始 / 完成时间；有 `reason` 时显示（上次驳回 / 失败原因）；
 * - 输入区：`input_content`（Markdown 渲染）+ `inputs` 文件行；输出区同理（`output_content` + `outputs`）；
 * - 依赖区：`blocked_by` 列表（id / title / state，点击跳转）+ 阻塞 / 已解锁标记；
 * - 操作：取消（queued / working）；通过 / 驳回（`in_review` 且 `requires_review`，驳回 reason 必填）；
 *   提交输出（`to` 是人且未完成：queued / working）；编辑 `blocked_by`（queued / working）；
 * - 错误：写操作失败提示并**留在当前页不丢输入**（表单状态在父级 poll 刷新时不重挂）；文件「打开 / 下载」先
 *   `files.read` 再给一个可点的 data URL 下载链接（不在 jsdom / 沙箱里做程序化跳转）。
 */
import React, { useMemo, useState } from 'react'
import type { FormEvent } from 'react'
import type { WorkItem, WorkitemFile } from '../api.js'
import { errorMessage } from '../api.js'
import { isHumanTarget } from '../../domain/workitem.js'
import {
  ErrorBar,
  Field,
  FileRow,
  Markdown,
  PageHeader,
  STATE_LABELS,
  Skeleton,
  StateBadge,
  Tag,
  formatTime,
  readFilesAsPayload,
  styles,
} from '../components.js'
import type { PageProps } from '../nav.js'
import { useResource } from '../use-resource.js'
import { indexWorkitems, unresolvedBlockers } from '../workitem-helpers.js'

/** 详情页。 */
export function WorkitemPage({
  api,
  navigate,
  projectId,
  workitemId,
}: PageProps & { projectId: string; workitemId: string }): JSX.Element {
  const resource = useResource(
    async () => {
      const [workitem, siblings] = await Promise.all([
        api.getWorkitem(workitemId),
        api.listWorkitems({ project_id: projectId }),
      ])
      return { workitem, siblings }
    },
    [api, projectId, workitemId],
  )
  const [actionError, setActionError] = useState<string | null>(null)
  const [cancelBusy, setCancelBusy] = useState(false)
  const [fileBusyId, setFileBusyId] = useState<string | null>(null)
  const [openedFile, setOpenedFile] = useState<{ file: WorkitemFile; content_base64: string; size: number } | null>(null)

  const data = resource.data
  const index = useMemo(() => indexWorkitems(data?.siblings ?? []), [data])
  const reload = resource.reload

  if (resource.status === 'loading') {
    return (
      <section style={styles.page} data-testid="workitem-page">
        <Skeleton rows={6} />
      </section>
    )
  }
  if (resource.status === 'error' || data === undefined) {
    return (
      <section style={styles.page} data-testid="workitem-page">
        <PageHeader
          title="WorkItem 详情"
          subtitle={workitemId}
          actions={
            <button type="button" style={styles.button} onClick={() => navigate({ name: 'board', projectId })}>
              ← 看板
            </button>
          }
        />
        <ErrorBar message={'加载 WorkItem 失败：' + (resource.error ?? '没有数据')} onRetry={reload} />
      </section>
    )
  }

  const { workitem, siblings } = data
  const blockers = unresolvedBlockers(workitem, index)
  const canCancel = workitem.state === 'queued' || workitem.state === 'working'
  const canReview = workitem.state === 'in_review' && workitem.requires_review
  const canSubmit = isHumanTarget(workitem.to) && (workitem.state === 'queued' || workitem.state === 'working')
  const canEditDeps = canCancel
  const candidates = siblings.filter((item) => item.id !== workitem.id)

  const cancel = async (): Promise<void> => {
    setCancelBusy(true)
    setActionError(null)
    try {
      await api.cancelWorkitem(workitem.id)
      reload()
    } catch (error) {
      setActionError('取消失败：' + errorMessage(error))
    } finally {
      setCancelBusy(false)
    }
  }

  const openFile = async (file: WorkitemFile): Promise<void> => {
    setFileBusyId(file.id)
    setActionError(null)
    try {
      const result = await api.readFile({ workitem_id: workitem.id, id: file.id })
      setOpenedFile({ file, content_base64: result.content_base64, size: result.size })
    } catch (error) {
      setActionError('读取文件失败：' + errorMessage(error))
    } finally {
      setFileBusyId(null)
    }
  }

  return (
    <section style={styles.page} data-testid="workitem-page">
      <PageHeader
        title="WorkItem 详情"
        subtitle={workitem.id}
        actions={
          <button
            type="button"
            style={styles.button}
            data-testid="back-to-board"
            onClick={() => navigate({ name: 'board', projectId })}
          >
            ← 看板
          </button>
        }
      />
      {resource.error !== null ? (
        <ErrorBar message={'刷新 WorkItem 失败：' + resource.error} onRetry={reload} />
      ) : null}
      {actionError !== null ? <ErrorBar message={actionError} /> : null}

      <section style={styles.section} data-testid="workitem-header">
        <div style={styles.row}>
          <h2 style={{ ...styles.pageTitle, fontSize: '16px' }}>{workitem.title}</h2>
          <StateBadge state={workitem.state} />
          <Tag testId="requires-review-tag">{workitem.requires_review ? 'requires_review' : '免审'}</Tag>
        </div>
        <div style={styles.mono} data-testid="workitem-route">
          {workitem.from} → {workitem.to}
        </div>
        <div style={styles.row}>
          <span style={styles.muted}>创建 {formatTime(workitem.created_at)}</span>
          <span style={styles.muted}>开始 {formatTime(workitem.started_at)}</span>
          <span style={styles.muted}>完成 {formatTime(workitem.finished_at)}</span>
        </div>
        {workitem.reason === null || workitem.reason.length === 0 ? null : (
          <div style={styles.muted} data-testid="workitem-reason">
            原因：{workitem.reason}
          </div>
        )}
      </section>

      <section style={styles.section} data-testid="workitem-input">
        <h3 style={styles.sectionTitle}>输入</h3>
        <Markdown text={workitem.input_content} />
        {workitem.inputs.length === 0 ? (
          <div style={styles.muted}>没有输入文件</div>
        ) : (
          workitem.inputs.map((file) => (
            <FileRow
              key={file.id}
              file={file}
              busy={fileBusyId === file.id}
              onOpen={(target) => {
                void openFile(target)
              }}
            />
          ))
        )}
      </section>

      <section style={styles.section} data-testid="workitem-output">
        <h3 style={styles.sectionTitle}>输出</h3>
        {workitem.output_content.length === 0 ? (
          <div style={styles.muted} data-testid="output-empty">
            （还没有输出）
          </div>
        ) : (
          <Markdown text={workitem.output_content} />
        )}
        {workitem.outputs.length === 0 ? null : (
          workitem.outputs.map((file) => (
            <FileRow
              key={file.id}
              file={file}
              busy={fileBusyId === file.id}
              onOpen={(target) => {
                void openFile(target)
              }}
            />
          ))
        )}
      </section>

      {openedFile === null ? null : (
        <section style={styles.section} data-testid="opened-file">
          <div style={styles.row}>
            <span style={{ fontWeight: 600 }}>{openedFile.file.title}</span>
            <span style={styles.muted}>{String(openedFile.size)} 字节</span>
            <a
              href={'data:application/octet-stream;base64,' + openedFile.content_base64}
              download={openedFile.file.path}
              data-testid="opened-file-save"
            >
              保存文件
            </a>
            <button type="button" style={styles.button} onClick={() => setOpenedFile(null)}>
              关闭
            </button>
          </div>
        </section>
      )}

      <section style={styles.section} data-testid="workitem-deps">
        <h3 style={styles.sectionTitle}>依赖</h3>
        {workitem.blocked_by.length === 0 ? (
          <div style={styles.muted} data-testid="deps-none">
            无依赖
          </div>
        ) : (
          <>
            {blockers.length === 0 ? (
              <div style={{ fontSize: '12px' }} data-testid="deps-unlocked">
                已解锁（依赖都已完成）
              </div>
            ) : (
              <div style={{ fontSize: '12px' }} data-testid="deps-blocked">
                被 {blockers.join('、')} 阻塞
              </div>
            )}
            <ul style={{ margin: 0, paddingLeft: '18px' }}>
              {workitem.blocked_by.map((id) => {
                const dependency = index.get(id)
                return (
                  <li key={id} style={styles.row}>
                    <button
                      type="button"
                      style={{ ...styles.button, border: 'none', background: 'transparent', padding: 0 }}
                      data-testid={'dep-link-' + id}
                      onClick={() =>
                        navigate({
                          name: 'workitem',
                          projectId: dependency?.project_id ?? projectId,
                          workitemId: id,
                        })
                      }
                    >
                      <span style={styles.mono}>{id}</span>
                      {dependency === undefined ? ' · 读取不到该 WorkItem' : ' · ' + dependency.title}
                    </button>
                    {dependency === undefined ? null : <StateBadge state={dependency.state} />}
                  </li>
                )
              })}
            </ul>
          </>
        )}
      </section>

      <section style={styles.section} data-testid="workitem-actions">
        <h3 style={styles.sectionTitle}>操作</h3>
        {canCancel ? (
          <div style={styles.row}>
            <button
              type="button"
              style={styles.buttonDanger}
              data-testid="cancel-workitem-button"
              disabled={cancelBusy}
              onClick={() => {
                void cancel()
              }}
            >
              {cancelBusy ? '取消中…' : '取消 WorkItem'}
            </button>
          </div>
        ) : null}
        {canReview ? <ApproveRejectForm api={api} workitem={workitem} onDone={reload} /> : null}
        {canSubmit ? <SubmitOutputForm api={api} workitem={workitem} onDone={reload} /> : null}
        {canEditDeps ? (
          <BlockedByEditor api={api} workitem={workitem} candidates={candidates} onDone={reload} />
        ) : null}
        {!canCancel && !canReview && !canSubmit ? (
          <div style={styles.muted} data-testid="actions-none">
            当前状态（{workitem.state} · {STATE_LABELS[workitem.state]}）没有可执行的操作。
          </div>
        ) : null}
      </section>
    </section>
  )
}

/** 通过 / 驳回（`in_review` 且 `requires_review`；驳回 reason 必填）。 */
export function ApproveRejectForm({
  api,
  workitem,
  onDone,
}: {
  api: PageProps['api']
  workitem: WorkItem
  onDone: () => void
}): JSX.Element {
  const [showReject, setShowReject] = useState(false)
  const [reason, setReason] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const decide = async (decision: 'approve' | 'reject'): Promise<void> => {
    if (decision === 'reject' && reason.trim().length === 0) {
      setError('驳回必须填写原因（reason）')
      return
    }
    setBusy(true)
    setError(null)
    try {
      await api.decideReview({
        workitem_id: workitem.id,
        decision,
        ...(decision === 'reject' ? { reason: reason.trim() } : {}),
      })
      setReason('')
      setShowReject(false)
      onDone()
    } catch (caught) {
      setError('审核失败：' + errorMessage(caught))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }} data-testid="review-actions">
      <div style={styles.row}>
        <button
          type="button"
          style={styles.buttonPrimary}
          data-testid="approve-button"
          disabled={busy}
          onClick={() => {
            void decide('approve')
          }}
        >
          通过
        </button>
        <button
          type="button"
          style={styles.buttonDanger}
          data-testid="reject-button"
          disabled={busy}
          onClick={() => {
            setError(null)
            setShowReject(true)
          }}
        >
          驳回
        </button>
      </div>
      {showReject ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
          <Field label="驳回原因" hint="必填">
            <textarea
              aria-label="reject-reason"
              style={styles.textarea}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
            />
          </Field>
          <div style={styles.row}>
            <button
              type="button"
              style={styles.buttonDanger}
              data-testid="confirm-reject-button"
              disabled={busy}
              onClick={() => {
                void decide('reject')
              }}
            >
              确认驳回
            </button>
            <button type="button" style={styles.button} onClick={() => setShowReject(false)}>
              取消
            </button>
          </div>
        </div>
      ) : null}
      {error === null ? null : (
        <div role="alert" data-testid="review-error" style={{ color: '#b91c1c', fontSize: '12px' }}>
          {error}
        </div>
      )}
    </div>
  )
}

/** 提交输出（`to` 是人且未完成）：`output_content` 必填 + 可选 `outputs` 文件。 */
export function SubmitOutputForm({
  api,
  workitem,
  onDone,
}: {
  api: PageProps['api']
  workitem: WorkItem
  onDone: () => void
}): JSX.Element {
  const [outputContent, setOutputContent] = useState('')
  const [files, setFiles] = useState<File[]>([])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    if (outputContent.trim().length === 0) {
      setError('output_content 必填')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const outputFiles = files.length === 0 ? undefined : await readFilesAsPayload(files)
      await api.submitWorkitem({
        id: workitem.id,
        output_content: outputContent,
        ...(outputFiles === undefined ? {} : { output_files: outputFiles }),
      })
      setOutputContent('')
      setFiles([])
      onDone()
    } catch (caught) {
      setError('提交输出失败：' + errorMessage(caught))
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: '8px' }} data-testid="submit-output-form">
      <Field label="提交输出" hint="output_content（Markdown）">
        <textarea
          aria-label="output_content"
          style={styles.textarea}
          value={outputContent}
          onChange={(event) => setOutputContent(event.target.value)}
        />
      </Field>
      <Field label="outputs" hint="可选：多选文件">
        <input
          type="file"
          multiple
          aria-label="outputs"
          onChange={(event) => setFiles(Array.from(event.target.files ?? []))}
        />
      </Field>
      {error === null ? null : (
        <div role="alert" data-testid="submit-error" style={{ color: '#b91c1c', fontSize: '12px' }}>
          {error}
        </div>
      )}
      <div style={styles.row}>
        <button type="submit" style={styles.buttonPrimary} data-testid="submit-output-button" disabled={busy}>
          {busy ? '提交中…' : '提交输出'}
        </button>
      </div>
    </form>
  )
}

/** 编辑 `blocked_by`（queued / working 可改；候选 = 同项目其它 WorkItem）。 */
export function BlockedByEditor({
  api,
  workitem,
  candidates,
  onDone,
}: {
  api: PageProps['api']
  workitem: WorkItem
  candidates: readonly WorkItem[]
  onDone: () => void
}): JSX.Element {
  const [editing, setEditing] = useState(false)
  const [selected, setSelected] = useState<string[]>(() => [...workitem.blocked_by])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const toggle = (id: string, checked: boolean): void => {
    setSelected((previous) => (checked ? [...previous, id] : previous.filter((item) => item !== id)))
  }

  const save = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await api.updateWorkitem({ id: workitem.id, blocked_by: [...selected].sort((a, b) => a.localeCompare(b)) })
      setEditing(false)
      onDone()
    } catch (caught) {
      setError('保存依赖失败：' + errorMessage(caught))
    } finally {
      setBusy(false)
    }
  }

  if (!editing) {
    return (
      <div style={styles.row}>
        <button
          type="button"
          style={styles.button}
          data-testid="edit-blocked-by-button"
          onClick={() => {
            setSelected([...workitem.blocked_by])
            setError(null)
            setEditing(true)
          }}
        >
          编辑 blocked_by
        </button>
      </div>
    )
  }

  return (
    <form onSubmit={save} style={{ display: 'flex', flexDirection: 'column', gap: '8px' }} data-testid="blocked-by-form">
      {candidates.length === 0 ? (
        <div style={styles.muted}>（本项目没有别的 WorkItem 可选）</div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', maxHeight: '160px', overflow: 'auto' }}>
          {candidates.map((candidate) => (
            <label key={candidate.id} style={{ ...styles.row, fontSize: '12px' }}>
              <input
                type="checkbox"
                aria-label={'blocked-by-' + candidate.id}
                checked={selected.includes(candidate.id)}
                onChange={(event) => toggle(candidate.id, event.target.checked)}
              />
              <span style={styles.mono}>{candidate.id}</span>
              <span>{candidate.title}</span>
              <span style={styles.muted}>{candidate.state}</span>
            </label>
          ))}
        </div>
      )}
      {error === null ? null : (
        <div role="alert" data-testid="blocked-by-error" style={{ color: '#b91c1c', fontSize: '12px' }}>
          {error}
        </div>
      )}
      <div style={styles.row}>
        <button type="submit" style={styles.buttonPrimary} data-testid="save-blocked-by-button" disabled={busy}>
          {busy ? '保存中…' : '保存依赖'}
        </button>
        <button type="button" style={styles.button} onClick={() => setEditing(false)}>
          取消
        </button>
      </div>
    </form>
  )
}
