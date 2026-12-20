/**
 * 飞书验收卡片的纯渲染（方案 §5.1）：不读库、不发请求、不取时钟——同一个 subject + options 永远得到同一份
 * JSON，布局规则因此可以逐字段断言。
 *
 * 与平台原审核卡片同口径：
 * - 头部：工单标题（不显示 id）；副标题 `<项目名> · 交付验收`；未关单蓝色头（`blue`）、终态灰色头（`grey`）；
 * - 正文：`已等待 X · 提交`；有上次打回则 `上次打回：…`（截断 80 字）；产物链接按传入顺序一行一个，
 *   没有链接的降级为文件名（`N. 标题`），有链接的写成 `N. [标题](url)`；
 * - 表单：`reason` 输入框（placeholder「打回理由（通过可留空）」）+「验收通过」（primary）/「打回」（danger）；
 *   打回必填 reason 由审核决定那一层判（表单本身不标 required，与原生实现一致）；
 * - 底部：工单 ID（灰色小字，`text_size: notation`）；
 * - 终态（关单）：灰色头、**去表单**、正文 `处理结果：已处理` + 链接；
 * - 渲染完做自检：组件 `name` 不能为空 / 不能重复（飞书 200530），整卡不超过 30KB（方案 §5.2）。
 */
import { Buffer } from 'node:buffer'

/** 卡片 JSON 的字节上限（方案 §5.2：30KB）。 */
export const REVIEW_CARD_MAX_BYTES = 30 * 1024

/** 卡片类型标签（副标题后半段，方案 §5.1）。 */
export const REVIEW_CARD_KIND_LABEL = '交付验收'

/** 正文里「上次打回」的截断长度（与原生实现一致）。 */
export const REVIEW_REASON_MAX_CHARS = 80

/** 卡片渲染 / 自检失败（超 30KB、组件 name 为空或重复）。 */
export class ImCardError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ImCardError'
  }
}

/** 一条产物链接：`url` 为空表示还没导入成功 / 已关闭，退化成文件名。 */
export interface ReviewCardLink {
  title: string
  url?: string
}

/** 一张审核卡片要展示的事实（由轮询层从工单 + 项目读出来喂进来）。 */
export interface ReviewCardSubject {
  workitem_id: string
  title: string
  project_name: string
  /** 已等待毫秒数（now - 工单 updated_at；副信息，不进 fingerprint）。 */
  age_ms: number
  /** 上次打回原因（工单 reason 列）；没有就是 null。 */
  reason: string | null
  /**
   * reason 的标签（缺省「上次打回」）。工单 reason 也可能是系统失败原因（`lease_expired` /
   * `dispatch_failed`），轮询层按来源改成「上次失败」，别把失败原因说成打回。
   */
  reason_label?: string
}

/** 渲染参数：当前版本产物链接（顺序同 Web）。 */
export interface ReviewCardOptions {
  links?: readonly ReviewCardLink[]
}

interface FeishuText {
  tag: 'plain_text'
  content: string
}

interface FeishuMarkdown {
  tag: 'markdown'
  content: string
  text_size?: 'notation'
}

type FeishuElement = Record<string, unknown>

const PLAIN = 'plain_text' as const

function plainText(content: string): FeishuText {
  return { tag: PLAIN, content }
}

/** 等待时长的人话（与原生实现同口径）：不到 1 分钟 / N 分钟 / N 小时 / N 天。 */
export function humanAge(ageMs: number): string {
  if (ageMs < 60_000) return '不到 1 分钟'
  if (ageMs < 3_600_000) return Math.floor(ageMs / 60_000) + ' 分钟'
  if (ageMs < 86_400_000) return Math.floor(ageMs / 3_600_000) + ' 小时'
  return Math.floor(ageMs / 86_400_000) + ' 天'
}

/** 按字符（code point）截断，超长补省略号。 */
export function truncateChars(text: string, max: number): string {
  const chars = Array.from(text)
  if (chars.length <= max) return text
  return chars.slice(0, max).join('') + '…'
}

/**
 * 链接显示名的转义表（飞书「特殊字符转义说明」+ 换行折叠）：标题里残留的 markdown 语法要么被解析器吞掉、
 * 要么把链接顶出 `[...]`；换行也不能让一个产物占两行。URL 故意不转义（按文本不解析）。
 */
const LINK_TEXT_ESCAPES: readonly (readonly [string, string])[] = [
  ['&', '&amp;'],
  ['<', '&lt;'],
  ['>', '&gt;'],
  ['[', '&#91;'],
  [']', '&#93;'],
  ['(', '&#40;'],
  [')', '&#41;'],
  ['*', '&#42;'],
  ['_', '&#95;'],
  ['~', '&sim;'],
  ['`', '&#96;'],
  ['\\', '&#92;'],
  ['\r\n', ' '],
  ['\r', ' '],
  ['\n', ' '],
]

export function escapeLinkText(text: string): string {
  let out = text
  for (const [from, to] of LINK_TEXT_ESCAPES) out = out.split(from).join(to)
  return out
}

/**
 * 产物列表：一行一个，`N. ` 前缀（1 起、连续，降级行也占号）；空 URL 退化成文件名（不写占位、不报错）。
 */
export function renderReviewLinks(links: readonly ReviewCardLink[]): string {
  if (links.length === 0) return ''
  return links
    .map((link, index) => {
      const prefix = index + 1 + '. '
      const title = escapeLinkText(link.title)
      const url = link.url ?? ''
      return url === '' ? prefix + title : prefix + '[' + title + '](' + url + ')'
    })
    .join('\n')
}

function headerTitle(subject: ReviewCardSubject): string {
  if (subject.title.trim() !== '') return subject.title
  if (subject.project_name.trim() !== '') return subject.project_name
  return REVIEW_CARD_KIND_LABEL
}

function subtitleText(subject: ReviewCardSubject): string {
  if (subject.project_name.trim() === '') return REVIEW_CARD_KIND_LABEL
  return subject.project_name + ' · ' + REVIEW_CARD_KIND_LABEL
}

function header(subject: ReviewCardSubject, template: 'blue' | 'grey'): Record<string, unknown> {
  return {
    title: plainText(headerTitle(subject)),
    subtitle: plainText(subtitleText(subject)),
    template,
  }
}

/** 底部注脚：工单 ID（灰色、12px），不抢标题。 */
function footerElement(subject: ReviewCardSubject): FeishuMarkdown {
  return {
    tag: 'markdown',
    content: "<font color='grey'>工单 " + subject.workitem_id + '</font>',
    text_size: 'notation',
  }
}

/** 表单：reason 输入框 + 「验收通过」/「打回」两个 submit 按钮（组件 name 必须唯一）。 */
function reviewForm(): FeishuElement {
  return {
    tag: 'form',
    name: 'gate_form',
    elements: [
      {
        tag: 'input',
        name: 'reason',
        required: false,
        placeholder: plainText('打回理由（通过可留空）'),
      },
      {
        tag: 'column_set',
        columns: [
          {
            tag: 'column',
            width: 'auto',
            elements: [
              {
                tag: 'button',
                name: 'approve',
                type: 'primary',
                form_action_type: 'submit',
                text: plainText('验收通过'),
              },
            ],
          },
          {
            tag: 'column',
            width: 'auto',
            elements: [
              {
                tag: 'button',
                name: 'reject',
                type: 'danger',
                form_action_type: 'submit',
                text: plainText('打回'),
              },
            ],
          },
        ],
      },
    ],
  }
}

/** reason 的缺省标签：上次打回。 */
export const REVIEW_REASON_DEFAULT_LABEL = '上次打回'

function markdownBody(subject: ReviewCardSubject, options: ReviewCardOptions): string {
  const lines: string[] = ['已等待 ' + humanAge(subject.age_ms) + ' · 提交']
  const reason = subject.reason?.trim() ?? ''
  if (reason !== '') {
    const label = subject.reason_label ?? REVIEW_REASON_DEFAULT_LABEL
    lines.push(label + '：' + truncateChars(reason, REVIEW_REASON_MAX_CHARS))
  }
  const links = renderReviewLinks(options.links ?? [])
  if (links !== '') lines.push(links)
  return lines.join('\n')
}

/** 渲染未关单的审核卡片（蓝色头 + 表单）。 */
export function renderReviewCard(subject: ReviewCardSubject, options: ReviewCardOptions = {}): string {
  const card = {
    schema: '2.0',
    config: { update_multi: true },
    header: header(subject, 'blue'),
    body: {
      elements: [
        { tag: 'markdown', content: markdownBody(subject, options) },
        reviewForm(),
        footerElement(subject),
      ],
    },
  }
  return checkAndSerialize(card)
}

/** 渲染关单后的终态卡片：灰色头、去表单、正文「处理结果：已处理」+ 链接。 */
export function renderClosedCard(subject: ReviewCardSubject, options: ReviewCardOptions = {}): string {
  const lines: string[] = ['处理结果：已处理']
  const links = renderReviewLinks(options.links ?? [])
  if (links !== '') lines.push(links)
  const card = {
    schema: '2.0',
    config: { update_multi: true },
    header: header(subject, 'grey'),
    body: {
      elements: [{ tag: 'markdown', content: lines.join('\n') }, footerElement(subject)],
    },
  }
  return checkAndSerialize(card)
}

/**
 * 序列化并做上线前自检：
 * - 组件 `name` 必须非空且整卡唯一（飞书对重名回 200530）；
 * - UTF-8 字节数不超过 30KB（方案 §5.2）。
 * 静态模板本身满足两条；自检是为了不让以后改模板时悄悄破线。
 */
function checkAndSerialize(card: Record<string, unknown>): string {
  const json = JSON.stringify(card)
  const bytes = Buffer.byteLength(json, 'utf8')
  if (bytes > REVIEW_CARD_MAX_BYTES) {
    throw new ImCardError(
      '卡片超过 ' + REVIEW_CARD_MAX_BYTES + ' 字节上限（' + bytes + ' 字节）',
    )
  }
  const seen = new Map<string, number>()
  collectNames(JSON.parse(json) as unknown, seen)
  const duplicates: string[] = []
  for (const [name, count] of seen) {
    if (name === '') throw new ImCardError('卡片里有 name 为空的组件')
    if (count > 1) duplicates.push(name)
  }
  if (duplicates.length > 0) {
    throw new ImCardError('卡片组件 name 重复：' + duplicates.sort().join(', '))
  }
  return json
}

function collectNames(node: unknown, seen: Map<string, number>): void {
  if (Array.isArray(node)) {
    for (const item of node) collectNames(item, seen)
    return
  }
  if (typeof node !== 'object' || node === null) return
  for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
    if (key === 'name' && typeof value === 'string') {
      seen.set(value, (seen.get(value) ?? 0) + 1)
    }
    collectNames(value, seen)
  }
}
