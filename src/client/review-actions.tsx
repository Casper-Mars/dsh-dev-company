/**
 * 审核动作（通过 / 驳回）的**唯一**表单：WorkItem 详情页、看板卡片、收件箱行内共用同一套校验与文案
 * （方案 §4.5 / §4.6；AC③：in_review 且 requires_review 的工单在**看板与收件箱**都能通过 / 打回并立即刷新）。
 *
 * 口径：
 * - 驳回 reason 必填：空着点确认只在本地拦（`驳回必须填写原因（reason）`），不发请求、不调 `decideReview`；
 * - 成功：清掉表单、调 `onDone()`（页面传 `useResource().reload` → 立即刷新）；
 * - 失败：错误留在表单里（`审核失败：…`）、reason 输入不丢；同时 `onError` 给页面顶部错误条（收件箱用）；
 * - `decided_by` 由宿主写死成 `human:web`，这里不传。
 *
 * `testIds` 让三个用处各有自己的 testid（详情页用缺省那套 `approve-button` / `reject-button` / …；
 * 看板卡片传 `board-approve-<id>` 这套；收件箱传 `inbox-approve-<id>` 这套），互不撞号。
 */
import React, { useState } from 'react'
import type { WorkItem } from './api.js'
import { errorMessage } from './api.js'
import { Field, Modal, styles } from './components.js'

/** 一组 testid / aria-label（同一套表单在三处的钩子）。 */
export interface ReviewActionTestIds {
  form: string
  approve: string
  confirmApprove: string
  notifySession: string
  reject: string
  confirmReject: string
  reason: string
  error: string
}

/** 详情页（等）用的缺省 testid。 */
export const DETAIL_REVIEW_TEST_IDS: ReviewActionTestIds = {
  form: 'review-actions',
  approve: 'approve-button',
  confirmApprove: 'confirm-approve-button',
  notifySession: 'notify-session-checkbox',
  reject: 'reject-button',
  confirmReject: 'confirm-reject-button',
  reason: 'reject-reason',
  error: 'review-error',
}

/** 按 WorkItem id 生成某处的 testid（看板卡片 / 收件箱行内）。 */
export function reviewTestIds(prefix: string, workitemId: string): ReviewActionTestIds {
  return {
    form: prefix + 'review-' + workitemId,
    approve: prefix + 'approve-' + workitemId,
    confirmApprove: prefix + 'confirm-approve-' + workitemId,
    notifySession: prefix + 'notify-session-' + workitemId,
    reject: prefix + 'reject-' + workitemId,
    confirmReject: prefix + 'confirm-reject-' + workitemId,
    reason: prefix + 'reject-reason-' + workitemId,
    error: prefix + 'review-error-' + workitemId,
  }
}

/** 通过 / 驳回表单。 */
export function ApproveRejectForm({
  api,
  workitem,
  onDone,
  onError,
  testIds = DETAIL_REVIEW_TEST_IDS,
  align = 'flex-start',
}: {
  api: {
    decideReview(input: {
      workitem_id: string
      decision: 'approve' | 'reject'
      reason?: string
      notify_session?: boolean
    }): Promise<WorkItem>
  }
  workitem: Pick<WorkItem, 'id'>
  onDone: () => void
  onError?: (message: string | null) => void
  testIds?: ReviewActionTestIds
  align?: 'flex-start' | 'flex-end'
}): JSX.Element {
  const [showApprove, setShowApprove] = useState(false)
  const [notifySession, setNotifySession] = useState(false)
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
    onError?.(null)
    try {
      await api.decideReview({
        workitem_id: workitem.id,
        decision,
        ...(decision === 'reject'
          ? { reason: reason.trim() }
          : { notify_session: notifySession }),
      })
      setReason('')
      setShowReject(false)
      setShowApprove(false)
      onDone()
    } catch (caught) {
      const message = '审核失败：' + errorMessage(caught)
      setError(message)
      onError?.(message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      style={{ display: 'flex', flexDirection: 'column', gap: '8px', alignItems: align }}
      data-testid={testIds.form}
      onClick={(event) => {
        // 表单自己处理点击，别把点击冒泡到外层可点的卡片上（看板卡片整张可点进详情）
        event.stopPropagation()
      }}
    >
      <div style={styles.row}>
        <button
          type="button"
          style={styles.buttonPrimary}
          data-testid={testIds.approve}
          disabled={busy}
          onClick={() => {
            setError(null)
            setShowApprove(true)
          }}
        >
          通过
        </button>
        <button
          type="button"
          style={styles.buttonDanger}
          data-testid={testIds.reject}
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
              aria-label={testIds.reason}
              style={styles.textarea}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
            />
          </Field>
          <div style={styles.row}>
            <button
              type="button"
              style={styles.buttonDanger}
              data-testid={testIds.confirmReject}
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
      {showApprove ? (
        <Modal
          title="确认通过工单"
          onClose={() => {
            if (!busy) setShowApprove(false)
          }}
          footer={
            <>
              <button
                type="button"
                style={styles.buttonPrimary}
                data-testid={testIds.confirmApprove}
                disabled={busy}
                onClick={() => {
                  void decide('approve')
                }}
              >
                确认
              </button>
              <button
                type="button"
                style={styles.button}
                disabled={busy}
                onClick={() => setShowApprove(false)}
              >
                取消
              </button>
            </>
          }
        >
          <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '13px' }}>
            <input
              type="checkbox"
              aria-label={testIds.notifySession}
              data-testid={testIds.notifySession}
              checked={notifySession}
              onChange={(event) => setNotifySession(event.target.checked)}
            />
            通知对应的 session
          </label>
          <div style={{ ...styles.muted, fontSize: '12px' }}>
            默认不通知。勾选后通过时会把通知发回处理该工单的 agent 会话；不勾选只落库并解锁依赖。
          </div>
        </Modal>
      ) : null}
      {error === null ? null : (
        <div role="alert" data-testid={testIds.error} style={{ color: '#b91c1c', fontSize: '12px' }}>
          {error}
        </div>
      )}
    </div>
  )
}
