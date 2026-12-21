/**
 * 面板共用的小组件（方案 §4.8 的组件示意）：状态徽标、错误条、骨架、空态、Markdown 渲染、
 * 文件行、弹窗、字段壳，以及把浏览器选的 File 读成 base64 的小工具。全是无依赖的展示层
 * （只 require `react`），样式用内联对象，不引 CSS 文件（客户端 bundle 不带样式资源）。
 */
import React from 'react'
import type { CSSProperties, ReactNode } from 'react'
import type { WorkitemFile, WorkitemState } from './api.js'

/** 文本与布局的基础样式（内联对象，省掉 CSS 构建与样式注入）。 */
export const styles = {
  page: { padding: '16px 20px', display: 'flex', flexDirection: 'column', gap: '12px' } as CSSProperties,
  pageHeader: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px' } as CSSProperties,
  pageTitle: { margin: 0, fontSize: '18px', fontWeight: 600 } as CSSProperties,
  muted: { color: 'var(--dsh-text-secondary, #6b7280)', fontSize: '12px' } as CSSProperties,
  mono: { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: '12px' } as CSSProperties,
  row: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' as const } as CSSProperties,
  toolbar: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' as const } as CSSProperties,
  table: { width: '100%', borderCollapse: 'collapse' as const, fontSize: '13px' } as CSSProperties,
  th: { textAlign: 'left' as const, padding: '6px 8px', borderBottom: '1px solid var(--dsh-border, #e5e7eb)', fontWeight: 500 } as CSSProperties,
  td: { padding: '6px 8px', borderBottom: '1px solid var(--dsh-border, #e5e7eb)', verticalAlign: 'top' as const } as CSSProperties,
  button: {
    padding: '4px 10px', fontSize: '13px', borderRadius: '6px', cursor: 'pointer',
    border: '1px solid var(--dsh-border, #d1d5db)', background: 'var(--dsh-surface, #fff)', color: 'inherit',
  } as CSSProperties,
  buttonPrimary: {
    padding: '4px 10px', fontSize: '13px', borderRadius: '6px', cursor: 'pointer',
    border: '1px solid #2563eb', background: '#2563eb', color: '#fff',
  } as CSSProperties,
  buttonDanger: {
    padding: '4px 10px', fontSize: '13px', borderRadius: '6px', cursor: 'pointer',
    border: '1px solid #dc2626', background: '#dc2626', color: '#fff',
  } as CSSProperties,
  input: {
    padding: '4px 8px', fontSize: '13px', borderRadius: '6px',
    border: '1px solid var(--dsh-border, #d1d5db)', background: 'var(--dsh-surface, #fff)', color: 'inherit',
  } as CSSProperties,
  textarea: {
    padding: '6px 8px', fontSize: '13px', borderRadius: '6px', width: '100%', boxSizing: 'border-box' as const,
    border: '1px solid var(--dsh-border, #d1d5db)', background: 'var(--dsh-surface, #fff)', color: 'inherit',
    fontFamily: 'inherit', minHeight: '72px',
  } as CSSProperties,
  errorBar: {
    display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px',
    padding: '8px 12px', borderRadius: '6px', border: '1px solid #fca5a5', background: '#fef2f2', color: '#991b1b',
    fontSize: '13px',
  } as CSSProperties,
  empty: {
    padding: '24px', textAlign: 'center' as const, borderRadius: '8px',
    border: '1px dashed var(--dsh-border, #d1d5db)', color: 'var(--dsh-text-secondary, #6b7280)', fontSize: '13px',
  } as CSSProperties,
  skeletonRow: {
    height: '28px', borderRadius: '6px', background: 'var(--dsh-skeleton, #e5e7eb)', marginBottom: '8px',
  } as CSSProperties,
  badge: {
    display: 'inline-block', padding: '1px 8px', borderRadius: '999px', fontSize: '12px',
    border: '1px solid var(--dsh-border, #d1d5db)', whiteSpace: 'nowrap' as const,
  } as CSSProperties,
  card: {
    padding: '8px 10px', borderRadius: '8px', border: '1px solid var(--dsh-border, #e5e7eb)',
    background: 'var(--dsh-surface, #fff)', cursor: 'pointer', display: 'flex', flexDirection: 'column' as const, gap: '4px',
  } as CSSProperties,
  board: { display: 'grid', gridAutoFlow: 'column', gridAutoColumns: 'minmax(200px, 1fr)', gap: '10px', alignItems: 'start' } as CSSProperties,
  column: { display: 'flex', flexDirection: 'column' as const, gap: '8px', padding: '8px', borderRadius: '8px', background: 'var(--dsh-surface-subtle, #f9fafb)' } as CSSProperties,
  modalBackdrop: {
    position: 'fixed' as const, inset: 0, background: 'rgba(0,0,0,0.35)', display: 'flex',
    alignItems: 'center', justifyContent: 'center', zIndex: 1000,
  } as CSSProperties,
  modal: {
    background: 'var(--dsh-surface, #fff)', color: 'inherit', borderRadius: '10px', padding: '16px',
    width: 'min(560px, 92vw)', maxHeight: '86vh', overflow: 'auto', display: 'flex', flexDirection: 'column' as const, gap: '10px',
  } as CSSProperties,
  field: { display: 'flex', flexDirection: 'column' as const, gap: '4px', fontSize: '13px' } as CSSProperties,
  label: { fontSize: '12px', color: 'var(--dsh-text-secondary, #6b7280)' } as CSSProperties,
  pre: { margin: 0, padding: '8px', borderRadius: '6px', background: 'var(--dsh-surface-subtle, #f3f4f6)', overflow: 'auto', fontSize: '12px' } as CSSProperties,
  section: { display: 'flex', flexDirection: 'column' as const, gap: '6px', padding: '12px', borderRadius: '8px', border: '1px solid var(--dsh-border, #e5e7eb)' } as CSSProperties,
  sectionTitle: { margin: 0, fontSize: '14px', fontWeight: 600 } as CSSProperties,
}

/** 六个状态的展示名（状态 token 本身照方案原样显示，旁边给中文）。 */
export const STATE_LABELS: Readonly<Record<WorkitemState, string>> = {
  queued: '排队中',
  working: '进行中',
  in_review: '待审核',
  done: '已完成',
  failed: '失败',
  cancelled: '已取消',
}

/** 状态徽标：token + 中文（token 保留原样，便于对照方案与链接）。 */
export function StateBadge({ state }: { state: WorkitemState }): JSX.Element {
  return (
    <span style={styles.badge} data-testid={'state-badge-' + state}>
      {state} · {STATE_LABELS[state]}
    </span>
  )
}

/** 项目状态徽标（open / closed）。 */
export function ProjectStatusBadge({ status }: { status: 'open' | 'closed' }): JSX.Element {
  return (
    <span style={styles.badge} data-testid={'project-status-' + status}>
      {status === 'open' ? 'open · 进行中' : 'closed · 已关闭'}
    </span>
  )
}

/** 错误条：一行错误消息 + 重试按钮（四态里的 error / 刷新失败都画它）。 */
export function ErrorBar({ message, onRetry }: { message: string; onRetry?: () => void }): JSX.Element {
  return (
    <div style={styles.errorBar} role="alert" data-testid="error-bar">
      <span>{message}</span>
      {onRetry === undefined ? null : (
        <button type="button" style={styles.button} onClick={onRetry} data-testid="retry-button">
          重试
        </button>
      )}
    </div>
  )
}

/** 骨架（loading 态）：固定几行灰条。 */
export function Skeleton({ rows = 3 }: { rows?: number }): JSX.Element {
  return (
    <div data-testid="skeleton" aria-busy="true" aria-label="加载中">
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} style={styles.skeletonRow} />
      ))}
    </div>
  )
}

/** 空态：一句主文案 + 可选的副文案与操作。 */
export function EmptyState({
  title,
  hint,
  action,
}: {
  title: string
  hint?: string
  action?: ReactNode
}): JSX.Element {
  return (
    <div style={styles.empty} data-testid="empty-state">
      <div>{title}</div>
      {hint === undefined ? null : <div style={{ ...styles.muted, marginTop: '6px' }}>{hint}</div>}
      {action === undefined ? null : <div style={{ marginTop: '10px' }}>{action}</div>}
    </div>
  )
}

/** 文本基准时间的展示：只取到秒（`2026-01-01 00:00:00`），解析不了就原样显示。 */
export function formatTime(value: string | null | undefined): string {
  if (typeof value !== 'string' || value.length === 0) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return date.toISOString().slice(0, 19).replace('T', ' ')
}

interface MarkdownBlock {
  kind: 'heading' | 'paragraph' | 'code' | 'list'
  level?: number
  ordered?: boolean
  lines: string[]
}

/** 极简 Markdown 分块：标题 / 围栏代码 / 列表 / 段落（够方案第四节要的渲染，不引依赖）。 */
function parseBlocks(text: string): MarkdownBlock[] {
  const blocks: MarkdownBlock[] = []
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  let current: MarkdownBlock | undefined
  let inFence = false
  for (const line of lines) {
    if (line.trimStart().startsWith('```')) {
      if (inFence) {
        current = undefined
        inFence = false
        continue
      }
      inFence = true
      current = { kind: 'code', lines: [] }
      blocks.push(current)
      continue
    }
    if (inFence) {
      current?.lines.push(line)
      continue
    }
    if (line.trim().length === 0) {
      current = undefined
      continue
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line)
    if (heading !== null) {
      blocks.push({ kind: 'heading', level: heading[1]?.length ?? 1, lines: [heading[2] ?? ''] })
      current = undefined
      continue
    }
    const unordered = /^\s*[-*]\s+(.*)$/.exec(line)
    const ordered = /^\s*\d+[.)]\s+(.*)$/.exec(line)
    if (unordered !== null || ordered !== null) {
      if (current === undefined || current.kind !== 'list' || current.ordered !== (ordered !== null)) {
        current = { kind: 'list', ordered: ordered !== null, lines: [] }
        blocks.push(current)
      }
      current.lines.push((unordered ?? ordered)?.[1] ?? '')
      continue
    }
    if (current === undefined || current.kind !== 'paragraph') {
      current = { kind: 'paragraph', lines: [] }
      blocks.push(current)
    }
    current.lines.push(line)
  }
  return blocks
}

/** 行内：`**粗体**` 与 \`行内代码\`（不渲染链接：外部 URL 不进 HTML 渲染，避免把不可信文本变成可点的跳转）。 */
function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = []
  const pattern = /(\*\*[^*]+\*\*|`[^`]+`)/g
  let lastIndex = 0
  let match: RegExpExecArray | null
  let index = 0
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) nodes.push(text.slice(lastIndex, match.index))
    const token = match[0]
    const key = keyPrefix + '-i' + String(index)
    index += 1
    if (token.startsWith('**')) {
      nodes.push(<strong key={key}>{token.slice(2, -2)}</strong>)
    } else {
      nodes.push(
        <code key={key} style={styles.mono}>
          {token.slice(1, -1)}
        </code>,
      )
    }
    lastIndex = match.index + token.length
  }
  if (lastIndex < text.length) nodes.push(text.slice(lastIndex))
  return nodes
}

/**
 * Markdown 渲染（方案 §4.5 的 `input_content` / `output_content`）：标题 / 段落 / 列表 / 围栏代码，
 * 行内支持粗体与行内代码。**只用 React 节点**（不拼 HTML、不用 dangerouslySetInnerHTML）。
 */
export function Markdown({ text }: { text: string }): JSX.Element {
  const blocks = parseBlocks(text)
  if (blocks.length === 0) {
    return (
      <div style={styles.muted} data-testid="markdown">
        （空）
      </div>
    )
  }
  return (
    <div data-testid="markdown" style={{ fontSize: '13px', lineHeight: 1.6 }}>
      {blocks.map((block, blockIndex) => {
        if (block.kind === 'code') {
          return (
            <pre key={blockIndex} style={styles.pre}>
              <code>{block.lines.join('\n')}</code>
            </pre>
          )
        }
        if (block.kind === 'heading') {
          const level = Math.min(6, Math.max(2, (block.level ?? 1) + 1))
          const Tag = ('h' + String(level)) as 'h2' | 'h3' | 'h4' | 'h5' | 'h6'
          return (
            <Tag key={blockIndex} style={{ margin: '8px 0 4px', fontSize: String(18 - level * 2) + 'px' }}>
              {renderInline(block.lines.join(' '), 'b' + String(blockIndex))}
            </Tag>
          )
        }
        if (block.kind === 'list') {
          const items = block.lines.map((line, lineIndex) => (
            <li key={lineIndex}>{renderInline(line, 'b' + String(blockIndex) + '-' + String(lineIndex))}</li>
          ))
          return block.ordered === true ? (
            <ol key={blockIndex}>{items}</ol>
          ) : (
            <ul key={blockIndex}>{items}</ul>
          )
        }
        return (
          <p key={blockIndex} style={{ margin: '4px 0' }}>
            {renderInline(block.lines.join(' '), 'b' + String(blockIndex))}
          </p>
        )
      })}
    </div>
  )
}

/** 文件行：标题、类型、打开 / 下载（方案 §4.5 的输入 / 输出文件行）。 */
export function FileRow({
  file,
  onOpen,
  busy = false,
}: {
  file: WorkitemFile
  onOpen: (file: WorkitemFile) => void
  busy?: boolean
}): JSX.Element {
  return (
    <div style={styles.row} data-testid={'file-row-' + file.id}>
      <span>{file.title}</span>
      <span style={{ ...styles.mono, ...styles.muted }}>{file.kind}</span>
      <span style={{ ...styles.mono, ...styles.muted }}>{file.path}</span>
      <button type="button" style={styles.button} disabled={busy} onClick={() => onOpen(file)}>
        打开 / 下载
      </button>
    </div>
  )
}

/** 弹窗壳：标题栏 + 内容 + 底部按钮（遮罩点击关闭）。 */
export function Modal({
  title,
  onClose,
  children,
  footer,
}: {
  title: string
  onClose: () => void
  children: ReactNode
  footer?: ReactNode
}): JSX.Element {
  return (
    <div style={styles.modalBackdrop} role="presentation">
      <div style={styles.modal} role="dialog" aria-label={title} data-testid="modal">
        <div style={styles.pageHeader}>
          <h3 style={{ ...styles.pageTitle, fontSize: '15px' }}>{title}</h3>
          <button type="button" style={styles.button} onClick={onClose} aria-label={'关闭' + title}>
            关闭
          </button>
        </div>
        {children}
        {footer === undefined ? null : <div style={styles.row}>{footer}</div>}
      </div>
    </div>
  )
}

/** 表单字段壳：标签 + 控件 + 校验错误行。 */
export function Field({
  label,
  hint,
  error,
  children,
}: {
  label: string
  hint?: string
  error?: string
  children: ReactNode
}): JSX.Element {
  return (
    <label style={styles.field}>
      <span style={styles.label}>{label}</span>
      {children}
      {hint === undefined ? null : <span style={{ ...styles.muted, fontSize: '11px' }}>{hint}</span>}
      {error === undefined ? null : (
        <span style={{ color: '#b91c1c', fontSize: '12px' }} role="alert">
          {error}
        </span>
      )}
    </label>
  )
}

/** 把浏览器选的 File 读成 base64（去掉 data URL 前缀）。测试环境（jsdom）同样可用。 */
export function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('读取文件失败：' + file.name))
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : ''
      const comma = result.indexOf(',')
      resolve(comma === -1 ? result : result.slice(comma + 1))
    }
    reader.readAsDataURL(file)
  })
}

/** 页头：标题 + 可选副标题（mono，如 project_id）+ 右侧操作区（方案 §4.8 的页头：标题 + 计数）。 */
export function PageHeader({
  title,
  subtitle,
  actions,
}: {
  title: string
  subtitle?: string
  actions?: ReactNode
}): JSX.Element {
  return (
    <header style={styles.pageHeader}>
      <div>
        <h2 style={styles.pageTitle}>{title}</h2>
        {subtitle === undefined ? null : <div style={{ ...styles.muted, ...styles.mono }}>{subtitle}</div>}
      </div>
      {actions === undefined ? null : <div style={styles.toolbar}>{actions}</div>}
    </header>
  )
}

/** 小标签（to / requires_review / 阻塞标记这类短徽标）。 */
export function Tag({ children, testId }: { children: ReactNode; testId?: string }): JSX.Element {
  return (
    <span style={styles.badge} data-testid={testId}>
      {children}
    </span>
  )
}

/** 一组 `File` 一起读成 base64 负载（`path` 取文件名）。 */
export async function readFilesAsPayload(
  files: readonly File[],
): Promise<Array<{ path: string; content_base64: string }>> {
  const payloads: Array<{ path: string; content_base64: string }> = []
  for (const file of files) {
    payloads.push({ path: file.name, content_base64: await readFileAsBase64(file) })
  }
  return payloads
}
