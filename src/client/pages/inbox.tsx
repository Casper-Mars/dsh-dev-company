/**
 * 收件箱页 `#/inbox`（方案 §4.6）：派生视图，不建消息表。
 *
 * 两个区块：
 * - 待审核：`requires_review` 且 `in_review` 的 WorkItem —— 行内通过 / 驳回（驳回 reason 必填）；
 * - 待我处理：`to = human:web` 且 `state in (queued, working)` 的 WorkItem —— 点进详情提交输出。
 *
 * 点行 / 点标题进详情（详情路由要 projectId，取工单自己的 `project_id`）。
 * 空态：单个区块空显示一行文案；两个区块都空显示整块空态。写失败挂页面顶部错误条，不丢驳回输入。
 */
import React, { useState } from 'react'
import type { WorkItem } from '../api.js'
import { errorMessage } from '../api.js'
import { ErrorBar, EmptyState, PageHeader, Skeleton, StateBadge, formatTime, styles } from '../components.js'
import type { PageProps } from '../nav.js'
import { useResource } from '../use-resource.js'
import { sortByCreatedAsc } from '../workitem-helpers.js'

/** 收件箱页。 */
export function InboxPage({ api, navigate }: PageProps): JSX.Element {
  const resource = useResource(() => api.listInbox(), [api])
  const [actionError, setActionError] = useState<string | null>(null)
  const data = resource.data
  const openDetail = (workitem: WorkItem): void =>
    navigate({ name: 'workitem', projectId: workitem.project_id, workitemId: workitem.id })

  return (
    <section style={styles.page} data-testid="inbox-page">
      <PageHeader
        title="收件箱"
        subtitle={
          data === undefined
            ? undefined
            : '待审核 ' + String(data.await_review.length) + ' · 待我处理 ' + String(data.to_me.length)
        }
      />
      {resource.status === 'loading' ? <Skeleton rows={5} /> : null}
      {resource.error !== null ? (
        <ErrorBar message={'加载收件箱失败：' + resource.error} onRetry={resource.reload} />
      ) : null}
      {actionError === null ? null : <ErrorBar message={actionError} />}
      {resource.status === 'ready' && data !== undefined ? (
        data.await_review.length === 0 && data.to_me.length === 0 ? (
          <EmptyState title="收件箱是空的" hint="有待审核或待你处理的 WorkItem 时会出现在这里。" />
        ) : (
          <>
            <InboxSection
              testId="inbox-await-review"
              title="待审核"
              emptyText="没有待审核的 WorkItem"
              items={sortByCreatedAsc(data.await_review)}
              onOpen={openDetail}
              renderActions={(workitem) => (
                <AwaitReviewActions
                  api={api}
                  workitem={workitem}
                  onDone={resource.reload}
                  onError={setActionError}
                />
              )}
            />
            <InboxSection
              testId="inbox-to-me"
              title="待我处理"
              emptyText="没有待我处理的 WorkItem"
              items={sortByCreatedAsc(data.to_me)}
              onOpen={openDetail}
              renderActions={() => <span style={{ ...styles.muted, fontSize: '12px' }}>点进详情提交输出</span>}
            />
          </>
        )
      ) : null}
    </section>
  )
}

/** 一个区块（标题 + 空行文案或行列表）。 */
function InboxSection({
  testId,
  title,
  emptyText,
  items,
  onOpen,
  renderActions,
}: {
  testId: string
  title: string
  emptyText: string
  items: readonly WorkItem[]
  onOpen: (workitem: WorkItem) => void
  renderActions: (workitem: WorkItem) => JSX.Element
}): JSX.Element {
  return (
    <section style={styles.section} data-testid={testId}>
      <h3 style={styles.sectionTitle}>
        {title}（{items.length}）
      </h3>
      {items.length === 0 ? (
        <div style={styles.muted} data-testid={testId + '-empty'}>
          {emptyText}
        </div>
      ) : (
        items.map((workitem) => (
          <div
            key={workitem.id}
            style={{ ...styles.row, alignItems: 'flex-start', justifyContent: 'space-between' }}
            data-testid={testId + '-row-' + workitem.id}
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
              <button
                type="button"
                style={{ ...styles.button, border: 'none', background: 'transparent', padding: 0, fontWeight: 600 }}
                data-testid={testId + '-open-' + workitem.id}
                onClick={() => onOpen(workitem)}
              >
                {workitem.title}
              </button>
              <div style={styles.row}>
                <StateBadge state={workitem.state} />
                <span style={{ ...styles.mono, ...styles.muted }}>{workitem.id}</span>
                <span style={{ ...styles.mono, ...styles.muted }}>to: {workitem.to}</span>
                <span style={{ ...styles.muted, fontSize: '11px' }}>更新 {formatTime(workitem.updated_at)}</span>
              </div>
            </div>
            <div style={styles.row}>{renderActions(workitem)}</div>
          </div>
        ))
      )}
    </section>
  )
}

/** 待审核行的行内通过 / 驳回（驳回要展开 reason，必填；失败保留输入与错误提示）。 */
export function AwaitReviewActions({
  api,
  workitem,
  onDone,
  onError,
}: {
  api: PageProps['api']
  workitem: WorkItem
  onDone: () => void
  onError: (message: string | null) => void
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
    onError(null)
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
      const message = '审核失败：' + errorMessage(caught)
      setError(message)
      onError(message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', alignItems: 'flex-end' }}>
      <div style={styles.row}>
        <button
          type="button"
          style={styles.buttonPrimary}
          data-testid={'inbox-approve-' + workitem.id}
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
          data-testid={'inbox-reject-' + workitem.id}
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
        <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', alignItems: 'flex-end' }}>
          <textarea
            aria-label={'reject-reason-' + workitem.id}
            style={{ ...styles.textarea, minWidth: '220px' }}
            placeholder="驳回原因（必填）"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
          <div style={styles.row}>
            <button
              type="button"
              style={styles.buttonDanger}
              data-testid={'inbox-confirm-reject-' + workitem.id}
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
        <div role="alert" data-testid={'inbox-error-' + workitem.id} style={{ color: '#b91c1c', fontSize: '12px' }}>
          {error}
        </div>
      )}
    </div>
  )
}
