/**
 * 收件箱页 `#/inbox`（方案 §4.6）：派生视图，不建消息表。
 *
 * 两个区块：
 * - 待审核：`requires_review` 且 `in_review` 的 WorkItem —— 行内通过 / 驳回（驳回 reason 必填）；
 * - 待我处理：`to = human:web` 且 `state in (queued, working)` 的 WorkItem —— 点进详情提交输出。
 *
 * 行内的通过 / 驳回用的是详情页、看板卡片同一套表单（`src/client/review-actions.tsx`：reason 必填、
 * 成功后 `onDone` 立即刷新、失败保留输入）；失败还会 `onError` 到页面顶部挂一条错误条。
 * 点行 / 点标题进详情（详情路由要 projectId，取工单自己的 `project_id`）。
 * 空态：单个区块空显示一行文案；两个区块都空显示整块空态。
 */
import React, { useState } from 'react'
import type { WorkItem } from '../api.js'
import { ErrorBar, EmptyState, PageHeader, Skeleton, StateBadge, formatTime, styles } from '../components.js'
import type { PageProps } from '../nav.js'
import { ApproveRejectForm, reviewTestIds } from '../review-actions.js'
import { useResource } from '../use-resource.js'
import { sortByCreatedAsc } from '../workitem-helpers.js'

/** 收件箱页。 */
export function InboxPage({ api, navigate }: PageProps): JSX.Element {
  const resource = useResource((signal) => api.listInbox(signal), [api])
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
                <ApproveRejectForm
                  api={api}
                  workitem={workitem}
                  testIds={reviewTestIds('inbox-', workitem.id)}
                  align="flex-end"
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
