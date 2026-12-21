/**
 * 项目看板页 `#/projects/:projectId/board`（方案 §4.4）。
 *
 * - 固定 6 列（`queued / working / in_review / done / failed / cancelled`，顺序即 `WORKITEM_STATES`）；
 * - 列内按 `created_at` 升序（FIFO，同刻按 id）；`done` / `cancelled` 默认折叠，列头按钮展开 / 折叠；
 * - 卡片：title、`to`、`requires_review` 徽标、`blocked_by` 未满足时的阻塞标记（「被 W-n 阻塞」）、更新时间；点卡片进详情；
 *   `in_review` 且 `requires_review` 的卡片上直接挂行内「通过 / 驳回」（与详情页、收件箱同一套表单与校验，
 *   驳回 reason 必填；成功后立即刷新，失败保留输入）——AC③「in_review 工单在看板与收件箱都能通过 / 打回并立即刷新」；
 * - 筛选：`to` / `state` 不筛在客户端列表上，而是写进 URL query（`filters` 由 `panel.tsx` 从 hash 解析、变化时写回 hash），
 *   所以复制链接能还原同一筛选；`to` 的选项来自当前项目出现过的 `to` 值（宿主没有「列 to」的方法）；
 * - 刷新：`useResource` 的 15s 轮询（静默刷新，不切骨架、不重挂列表，滚动与输入焦点保住）+ 写后立即刷新；
 * - 新建 WorkItem 弹窗字段：title / input_content / inputs / to / requires_review / blocked_by（方案 §4.7）；
 *   `from` 由宿主固定写 `human:web`，客户端不传。
 */
import React, { useMemo, useState } from 'react'
import type { FormEvent } from 'react'
import type { WorkItem } from '../api.js'
import { errorMessage } from '../api.js'
import { WORKITEM_STATES, type WorkitemState } from '../../domain/workitem.js'
import {
  EmptyState,
  ErrorBar,
  Field,
  Modal,
  PageHeader,
  STATE_LABELS,
  Skeleton,
  formatTime,
  readFilesAsPayload,
  styles,
} from '../components.js'
import type { PageProps } from '../nav.js'
import { ApproveRejectForm, reviewTestIds } from '../review-actions.js'
import { BOARD_COLUMNS, type BoardFilters } from '../routes.js'
import { useResource } from '../use-resource.js'
import { distinctTargets, indexWorkitems, sortByCreatedAsc, unresolvedBlockers } from '../workitem-helpers.js'

/** 看板的折叠列（只有这两个默认折叠）。 */
const COLLAPSIBLE: readonly WorkitemState[] = ['done', 'cancelled']

/** 看板页。 */
export function BoardPage({
  api,
  navigate,
  projectId,
  filters,
  onFiltersChange,
}: PageProps & {
  projectId: string
  filters: BoardFilters
  onFiltersChange: (filters: BoardFilters) => void
}): JSX.Element {
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({ done: true, cancelled: true })
  const [creating, setCreating] = useState(false)
  const resource = useResource(
    (signal) => api.listWorkitems({ project_id: projectId }, signal),
    [api, projectId],
  )
  const all: WorkItem[] = resource.data ?? []
  const index = useMemo(() => indexWorkitems(all), [all])
  const toChoices = useMemo(() => {
    const values = distinctTargets(all)
    if (filters.to !== undefined && !values.includes(filters.to)) {
      return [...values, filters.to].sort((left, right) => left.localeCompare(right))
    }
    return values
  }, [all, filters.to])
  const visible = all.filter(
    (workitem) =>
      (filters.to === undefined || workitem.to === filters.to) &&
      (filters.state === undefined || workitem.state === filters.state),
  )
  const hasFilter = filters.to !== undefined || filters.state !== undefined

  const changeTo = (value: string): void => {
    const next: BoardFilters = { ...filters }
    if (value.length === 0) delete next.to
    else next.to = value
    onFiltersChange(next)
  }
  const changeState = (value: string): void => {
    const next: BoardFilters = { ...filters }
    if (value.length === 0) delete next.state
    else next.state = value as WorkitemState
    onFiltersChange(next)
  }

  return (
    <section style={styles.page} data-testid="board-page">
      <PageHeader
        title="项目看板"
        subtitle={projectId}
        actions={
          <>
            <button
              type="button"
              style={styles.button}
              data-testid="back-to-products-board"
              onClick={() => navigate({ name: 'products' })}
            >
              返回产品列表
            </button>
            <button
              type="button"
              style={styles.buttonPrimary}
              data-testid="new-workitem-button"
              onClick={() => setCreating(true)}
            >
              新建 WorkItem
            </button>
          </>
        }
      />
      <div style={styles.toolbar} role="group" aria-label="看板筛选">
        <label style={{ ...styles.row, fontSize: '12px' }}>
          <span>to：</span>
          <select aria-label="to-filter" style={styles.input} value={filters.to ?? ''} onChange={(event) => changeTo(event.target.value)}>
            <option value="">全部</option>
            {toChoices.map((target) => (
              <option key={target} value={target}>
                {target}
              </option>
            ))}
          </select>
        </label>
        <label style={{ ...styles.row, fontSize: '12px' }}>
          <span>state：</span>
          <select
            aria-label="state-filter"
            style={styles.input}
            value={filters.state ?? ''}
            onChange={(event) => changeState(event.target.value)}
          >
            <option value="">全部</option>
            {WORKITEM_STATES.map((state) => (
              <option key={state} value={state}>
                {state} · {STATE_LABELS[state]}
              </option>
            ))}
          </select>
        </label>
        {hasFilter ? (
          <button type="button" style={styles.button} data-testid="clear-board-filters" onClick={() => onFiltersChange({})}>
            清空筛选
          </button>
        ) : null}
      </div>
      {resource.status === 'loading' ? <Skeleton rows={6} /> : null}
      {resource.error !== null ? (
        <ErrorBar message={'加载 WorkItem 失败：' + resource.error} onRetry={resource.reload} />
      ) : null}
      {resource.status === 'ready' && all.length === 0 && resource.error === null ? (
        <EmptyState
          title="还没有 WorkItem"
          hint="新建一个 WorkItem，把它派给某个角色或人。"
          action={
            <button type="button" style={styles.buttonPrimary} data-testid="empty-new-workitem-button" onClick={() => setCreating(true)}>
              新建 WorkItem
            </button>
          }
        />
      ) : null}
      {resource.status === 'ready' && all.length > 0 ? (
        <>
          {visible.length === 0 ? (
            <div style={styles.muted} data-testid="board-filter-empty">
              当前筛选下没有 WorkItem。
            </div>
          ) : null}
          <div style={styles.board} data-testid="board-columns">
            {BOARD_COLUMNS.map((state) => {
              const cards = sortByCreatedAsc(visible.filter((workitem) => workitem.state === state))
              const collapsible = COLLAPSIBLE.includes(state)
              const isCollapsed = collapsible && collapsed[state] === true
              return (
                <div key={state} style={styles.column} data-testid={'column-' + state} data-state={state}>
                  <div style={styles.pageHeader}>
                    <h3 style={{ margin: 0, fontSize: '13px', fontWeight: 600 }}>
                      {state} · {STATE_LABELS[state]}（{cards.length}）
                    </h3>
                    {collapsible ? (
                      <button
                        type="button"
                        style={styles.button}
                        data-testid={'toggle-' + state}
                        aria-expanded={!isCollapsed}
                        onClick={() => setCollapsed((previous) => ({ ...previous, [state]: !isCollapsed }))}
                      >
                        {isCollapsed ? '展开' : '折叠'}
                      </button>
                    ) : null}
                  </div>
                  {isCollapsed ? null : cards.length === 0 ? (
                    <div style={{ ...styles.muted, fontSize: '12px' }}>（空）</div>
                  ) : (
                    cards.map((workitem) => (
                      <BoardCard
                        key={workitem.id}
                        api={api}
                        workitem={workitem}
                        index={index}
                        onDone={resource.reload}
                        onOpen={() => navigate({ name: 'workitem', projectId, workitemId: workitem.id })}
                      />
                    ))
                  )}
                </div>
              )
            })}
          </div>
        </>
      ) : null}
      {creating ? (
        <CreateWorkitemModal
          api={api}
          projectId={projectId}
          candidates={all}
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

/**
 * 看板卡片（方案 §4.4 的字段）。
 *
 * 可访问性（评审 minor）：卡片容器是**普通 `div`**（不要 `role="button"`——按 WAI-ARIA，`role="button"` 的
 * 子节点是 presentational，卡里嵌的「通过 / 驳回」按钮与 reason textarea 会从可访问性树里消失 / 不再可操作）；
 * 打开详情的是**标题那颗 `<button type="button">`**（键盘 Tab / Enter / Space 都能到，名字就是工单标题）。
 * 行内审核表单保持原样（自己 `stopPropagation`）；点卡片空白处不跳转。
 */
export function BoardCard({
  api,
  workitem,
  index,
  onOpen,
  onDone,
}: {
  api: PageProps['api']
  workitem: WorkItem
  index: ReadonlyMap<string, WorkItem>
  onOpen: () => void
  onDone: () => void
}): JSX.Element {
  const blockers = unresolvedBlockers(workitem, index)
  const canReview = workitem.state === 'in_review' && workitem.requires_review
  return (
    <div style={{ ...styles.card, cursor: 'default', textAlign: 'left' }} data-testid={'card-' + workitem.id}>
      <button
        type="button"
        style={{
          ...styles.button,
          border: 'none',
          background: 'transparent',
          padding: 0,
          textAlign: 'left',
          fontWeight: 600,
          fontSize: '13px',
        }}
        data-testid={'card-open-' + workitem.id}
        onClick={onOpen}
      >
        {workitem.title}
      </button>
      <span style={styles.row}>
        <span style={styles.badge} data-testid={'card-to-' + workitem.id}>
          to: {workitem.to}
        </span>
        {workitem.requires_review ? (
          <span style={styles.badge} data-testid={'card-review-' + workitem.id}>
            需审核
          </span>
        ) : null}
        {blockers.length > 0 ? (
          <span style={styles.badge} data-testid={'card-blocked-' + workitem.id}>
            被 {blockers.join('、')} 阻塞
          </span>
        ) : null}
      </span>
      <span style={{ ...styles.muted, fontSize: '11px' }}>更新 {formatTime(workitem.updated_at)}</span>
      {canReview ? (
        <ApproveRejectForm
          api={api}
          workitem={workitem}
          testIds={reviewTestIds('board-', workitem.id)}
          onDone={onDone}
        />
      ) : null}
    </div>
  )
}

interface WorkitemFormState {
  title: string
  input_content: string
  to: string
  requires_review: boolean
  blocked_by: string[]
}

const EMPTY_WORKITEM_FORM: WorkitemFormState = {
  title: '',
  input_content: '',
  to: '',
  requires_review: false,
  blocked_by: [],
}

/** 新建 WorkItem 弹窗（title / input_content / inputs / to / requires_review / blocked_by）。 */
export function CreateWorkitemModal({
  api,
  projectId,
  candidates,
  onClose,
  onCreated,
}: {
  api: PageProps['api']
  projectId: string
  candidates: readonly WorkItem[]
  onClose: () => void
  onCreated: () => void
}): JSX.Element {
  const [form, setForm] = useState<WorkitemFormState>(EMPTY_WORKITEM_FORM)
  const [files, setFiles] = useState<File[]>([])
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const update = (patch: Partial<WorkitemFormState>): void => setForm((previous) => ({ ...previous, ...patch }))

  const toggleBlocker = (id: string, checked: boolean): void => {
    setForm((previous) => ({
      ...previous,
      blocked_by: checked ? [...previous.blocked_by, id] : previous.blocked_by.filter((item) => item !== id),
    }))
  }

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    const errors: Record<string, string> = {}
    if (form.title.trim().length === 0) errors.title = 'title 必填'
    if (form.input_content.trim().length === 0) errors.input_content = 'input_content 必填'
    if (form.to.trim().length === 0) errors.to = 'to 必填（角色名或 human）'
    setFieldErrors(errors)
    if (Object.keys(errors).length > 0) return
    setBusy(true)
    setSubmitError(null)
    try {
      const inputFiles = files.length === 0 ? undefined : await readFilesAsPayload(files)
      await api.createWorkitem({
        project_id: projectId,
        title: form.title.trim(),
        input_content: form.input_content,
        to: form.to.trim(),
        requires_review: form.requires_review,
        blocked_by: [...form.blocked_by].sort((left, right) => left.localeCompare(right)),
        ...(inputFiles === undefined ? {} : { input_files: inputFiles }),
      })
      onCreated()
    } catch (error) {
      setSubmitError(errorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal title="新建 WorkItem" onClose={onClose}>
      <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
        <div style={{ ...styles.muted, ...styles.mono }}>项目：{projectId}（from 固定 human:web）</div>
        <Field label="title" error={fieldErrors.title}>
          <input aria-label="title" style={styles.input} value={form.title} onChange={(event) => update({ title: event.target.value })} />
        </Field>
        <Field label="input_content" hint="Markdown" error={fieldErrors.input_content}>
          <textarea
            aria-label="input_content"
            style={styles.textarea}
            value={form.input_content}
            onChange={(event) => update({ input_content: event.target.value })}
          />
        </Field>
        <Field label="inputs" hint="可多选；提交时读成 base64 随工单一起落盘">
          <input
            type="file"
            multiple
            aria-label="inputs"
            onChange={(event) => setFiles(Array.from(event.target.files ?? []))}
          />
          {files.length === 0 ? null : (
            <span style={{ ...styles.muted, fontSize: '11px' }} data-testid="inputs-selected">
              已选：{files.map((file) => file.name).join('、')}
            </span>
          )}
        </Field>
        <Field label="to" hint="角色名（如 dev）或 human / human:web" error={fieldErrors.to}>
          <input aria-label="to" style={styles.input} value={form.to} onChange={(event) => update({ to: event.target.value })} />
        </Field>
        <Field label="requires_review" hint="提交后是否要人审（in_review）">
          <input
            type="checkbox"
            aria-label="requires_review"
            checked={form.requires_review}
            onChange={(event) => update({ requires_review: event.target.checked })}
          />
        </Field>
        <Field label="blocked_by" hint="多选本项目已有 WorkItem（服务端校验无环）">
          {candidates.length === 0 ? (
            <span style={styles.muted}>（本项目还没有别的 WorkItem）</span>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', maxHeight: '140px', overflow: 'auto' }}>
              {candidates.map((candidate) => (
                <label key={candidate.id} style={{ ...styles.row, fontSize: '12px' }}>
                  <input
                    type="checkbox"
                    aria-label={'blocked_by-' + candidate.id}
                    checked={form.blocked_by.includes(candidate.id)}
                    onChange={(event) => toggleBlocker(candidate.id, event.target.checked)}
                  />
                  <span style={styles.mono}>{candidate.id}</span>
                  <span>{candidate.title}</span>
                  <span style={styles.muted}>{candidate.state}</span>
                </label>
              ))}
            </div>
          )}
        </Field>
        {submitError === null ? null : <ErrorBar message={'新建 WorkItem 失败：' + submitError} />}
        <div style={styles.row}>
          <button type="submit" style={styles.buttonPrimary} data-testid="submit-workitem-button" disabled={busy}>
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
