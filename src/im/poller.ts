/**
 * 审核卡片轮询（方案 §5.1 / §5.2）：每轮把「in_review 且 requires_review」的工单变成飞书验收卡。
 *
 * 一轮（`tick`）的顺序：
 *
 *   1. 取候选：`runtime.workitem_list({ state: 'in_review' })` 过滤 `requires_review=true`，按 FIFO 顺序
 *      取前 `maxCards` 条（方案 §5.1「每轮最多 max_cards 条」）。**窗口口径（Leader 追认 2026-12-20）**：
 *      窗口内已有卡且指纹不变的候选会一直占着窗口，窗口外的候选要等前面的离开窗口才轮得到——饿死与平台
 *      原实现同窗口口径，本层不另做分页 / 重排；
 *   2. 一工单一卡（`im_card` 主键 `workitem_id`）：未关单的记录按 `workitem_id` 查出来；
 *   3. 指纹（`fingerprint`）没变 → **不重发也不 patch**（方案 §5.2「指纹驱动更新（不变不重发）」）；
 *      变了 → 已有未关单的卡就 patch 原卡（同 message_id），没有就发新卡并记下 message_id；
 *   4. 关单：遍历所有未关单的卡，工单已离开「在审」状态（不是 `in_review` 或不再要求审核）→ patch 成
 *      终态（灰头、去表单、正文「处理结果：已处理」+ 链接），再写 `closed_at`；
 *      查不到工单（理论上外键拦住了）→ warn 并**保留卡片**，下一轮再问（宁可留着也不误关）；
 *   5. 失败分两层（**不要把「单张失败」当成「整轮失败」**）：
 *      - **读层失败**（`workitem_list` / `workitem_get`（非 not_found）/ `listImCards` / 注入的项目名解析 /
 *        触发的数据库异常）**整轮放弃、`tick` reject**，由接线层告警与下一轮重试（读不准就别继续发 / 关卡，
 *        宁可整轮不做也不误关；本层不吞异常）；
 *      - **单张失败**（链接解析 / 渲染 / 发卡 / patch / 关单）只影响那一张：warn 一声、记进 `skipped`，
 *        下一轮再试，不打断同轮其它卡。
 *   6. **单飞**（同实例同一时间只跑一轮）：上一轮还没结束时并发进入的 `tick` 直接 warn 并返回空结果
 *      （不排队——排队会让慢轮次在链上堆积，同 `dispatch.ts` 对定时器叠加的告警口径）；`finally` 里释放锁，
 *      轮内抛错也不会把锁挂死。接线层不叠加定时器：上一轮没完就来下一轮只会被跳过。
 *
 * `requires_review=false` 的工单不产生卡片：它们提交即 `done`，不进候选；关单判据也把「in_review 但
 * requires_review=false」当已离开审核。
 *
 * 飞书客户端、配置、产物链接解析、项目名解析全部从外面注入（`ImCardMessenger` / `ImCardConfig` /
 * `resolveLinks` / `resolveProjectName`），本层不发网络请求、不读宿主服务，也不直接查表读项目（只认注入
 * 的形状）。`resolveLinks` 缺省把工单的 outputs 降级成文件名（没有文档链接）。
 * 文档导入由接线层装配（`src/im/importer.ts` + `src/im/doc-links.ts`）后经 `resolveLinks` 注入：导入成功给链接，
 * 失败 / 达到「每材料最多 2 次」上限回退文件名（`url: ''`）；定时器接线也归接线层，轮询只暴露 `tick`。
 */
import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { WorkitemError, type WorkItem } from '../domain/workitem.js'
import {
  closeImCard,
  listImCards,
  markImCardRendered,
  upsertImCard,
  type ImCardRecord,
} from '../store/im-card-rows.js'
import {
  DISPATCH_FAILED_REASON,
  LEASE_EXPIRED_REASON,
  type WorkitemRuntime,
} from '../runtime/workitem-runtime.js'
import {
  renderClosedCard,
  renderReviewCard,
  REVIEW_REASON_DEFAULT_LABEL,
  type ReviewCardLink,
  type ReviewCardSubject,
} from './card.js'
import type { ImCardConfig, ImCardMessenger } from './types.js'

/** 日志前缀。 */
const TAG = '[dsh-dev-company/im]'

/** 卡片缺省的列样式版本（方案没规定卡片版本语义，先固定 0，见交付说明的未覆盖项）。 */
export const IM_CARD_VERSION = 0

/** 解析工单当前版本的产物链接（文档导入成功给链接，失败 / 未导入给空 URL → 渲染成文件名）。 */
export type ReviewLinksResolver = (
  workitem: WorkItem,
) => readonly ReviewCardLink[] | Promise<readonly ReviewCardLink[]>

/** 解析项目显示名（副标题用；不知道返回 undefined / 空串 → 副标题只留卡类型）。im 不直接查表读项目。 */
export type ProjectNameResolver = (projectId: string) => string | undefined

/** 构造轮询器需要的依赖。 */
export interface ReviewCardPollerDeps {
  /** WorkItem runtime：读候选 / 读工单（不写工单，写工单在审核决定那一层）。 */
  runtime: WorkitemRuntime
  /** store 连接（`im_card` 投影的读写）。 */
  db: DatabaseSync
  /** 出站卡片通道（飞书客户端注入；单测用 fake，不发真实请求）。 */
  messenger: ImCardMessenger
  /** 卡片配置：允许的群与每轮上限。 */
  config: ImCardConfig
  /** 时钟；缺省 `() => new Date()`。 */
  now?: () => Date
  /** 产物链接解析；缺省把 outputs 降级成文件名（url 为空）。 */
  resolveLinks?: ReviewLinksResolver
  /** 项目显示名解析（接线层注入，例如读项目表）；抛错按读层失败整轮放弃。 */
  resolveProjectName: ProjectNameResolver
  /** info 日志（成功路径）。 */
  info?: (message: string) => void
  /** warn 日志（所有失败 / 降级路径）。 */
  warn?: (message: string) => void
}

/** 一轮停掉的候选的原因。 */
export type ReviewCardSkipReason =
  | 'links_failed'
  | 'render_failed'
  | 'send_failed'
  | 'patch_failed'
  | 'close_unknown'

/** 一轮里被跳过 / 失败的一条。 */
export interface ReviewCardSkip {
  workitem_id: string
  reason: ReviewCardSkipReason
}

/** 一轮轮询的结果。 */
export interface ReviewCardPollResult {
  /** 本轮新发卡的工单 id。 */
  sent: string[]
  /** 本轮 patch 原卡的工单 id（指纹变了）。 */
  patched: string[]
  /** 本轮关单（patch 成终态）的工单 id。 */
  closed: string[]
  /** 本轮指纹没变、啥也没动的工单 id。 */
  unchanged: string[]
  /** 本轮跳过 / 失败的。 */
  skipped: ReviewCardSkip[]
}

/**
 * 审核卡片轮询器：定时器由接线层打 `tick`（本卡只提供一轮）。
 *
 * **单飞（同一实例不并发 `tick`）**：上一轮没结束时并发进入的 `tick` 直接 warn 并立刻返回空结果
 * （不排队）；`finally` 释放锁，轮内抛错不会把锁挂死。**接线层不叠加定时器**（`setInterval` 别叠加，
 * 上一轮没完就来下一轮只会被跳过；需要对齐节奏由接线层等上一轮结束再排下一轮）。
 */
export interface ReviewCardPoller {
  tick(): Promise<ReviewCardPollResult>
}

/** 工单的 outputs 降级成文件名链接（没有文档链接时）。 */
function outputsAsLinks(workitem: WorkItem): ReviewCardLink[] {
  return workitem.outputs.map((file) => ({ title: file.title, url: '' }))
}

/** 已等待毫秒：now - 工单 updated_at；解析不了按 0。 */
function ageMsOf(updatedAt: string, nowMs: number): number {
  const ms = Date.parse(updatedAt)
  return Number.isNaN(ms) ? 0 : nowMs - ms
}

/**
 * 卡片的内容摘要（指纹）：`sha256` 的十六进制前 32 位。
 *
 * 纳入「卡片上会变的东西」：工单 id / 状态 / 标题、项目名、`updated_at`、上次打回原因、产物清单、
 * 链接（含 URL，所以文档导入完成后指纹也会变）。**不纳入年龄**（`已等待 X` 随每轮时间漂移，
 * 纳入的话每轮都要 patch 一次）。算法方案没写死，先按这些字段定，见交付说明的未覆盖项。
 */
export function reviewCardFingerprint(
  workitem: WorkItem,
  projectName: string,
  links: readonly ReviewCardLink[],
): string {
  const parts: string[] = [
    workitem.id,
    workitem.state,
    workitem.requires_review ? '1' : '0',
    workitem.title,
    projectName,
    workitem.updated_at,
    workitem.reason ?? '',
    workitem.finished_at ?? '',
  ]
  for (const file of workitem.outputs) {
    parts.push('out:' + file.id + ',' + file.title + ',' + file.kind + ',' + file.path)
  }
  for (const link of links) {
    parts.push('link:' + link.title + ',' + (link.url ?? ''))
  }
  return createHash('sha256').update(parts.join('\u0000')).digest('hex').slice(0, 32)
}

/** 工单 reason 的来源标签：系统失败原因（lease_expired / dispatch_failed）说「上次失败」，其余说「上次打回」。 */
function reasonLabelOf(reason: string | null): string {
  if (reason === LEASE_EXPIRED_REASON || reason === DISPATCH_FAILED_REASON) return '上次失败'
  return REVIEW_REASON_DEFAULT_LABEL
}

function subjectOf(workitem: WorkItem, projectName: string, nowMs: number): ReviewCardSubject {
  return {
    workitem_id: workitem.id,
    title: workitem.title,
    project_name: projectName,
    age_ms: ageMsOf(workitem.updated_at, nowMs),
    reason: workitem.reason,
    reason_label: reasonLabelOf(workitem.reason),
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * 建轮询器：一份 deps 建出一个 `tick`。
 *
 * 配置不合法（`maxCards` 非正整数）构造期抛 `WorkitemError('invalid_argument', field='max_cards')`
 *（与 runtime 的 `lease_ttl` 同口径，不抛裸 `RangeError`）。
 */
export function createReviewCardPoller(deps: ReviewCardPollerDeps): ReviewCardPoller {
  const { runtime, db, messenger } = deps
  const config = deps.config
  if (!Number.isSafeInteger(config.maxCards) || config.maxCards < 1) {
    throw new WorkitemError(
      'invalid_argument',
      'maxCards 必须是正整数（每轮最多打理的工单数），收到 ' + JSON.stringify(config.maxCards),
      'max_cards',
    )
  }
  const now = deps.now ?? ((): Date => new Date())
  const resolveLinks: ReviewLinksResolver = deps.resolveLinks ?? outputsAsLinks
  const resolveProjectName = deps.resolveProjectName
  const info = deps.info ?? ((message: string): void => {})
  const warn = deps.warn ?? ((message: string): void => console.warn(message))
  const chatIds = [...config.allowedChatIds]

  const projectNameOf = (projectId: string): string => resolveProjectName(projectId) ?? ''

  const emptyResult = (): ReviewCardPollResult => ({
    sent: [],
    patched: [],
    closed: [],
    unchanged: [],
    skipped: [],
  })

  const runTick = async (): Promise<ReviewCardPollResult> => {
    const result = emptyResult()
    if (chatIds.length === 0) {
      warn(TAG + ' 没有配置 allowedChatIds：本轮不发卡')
      return result
    }
    const chatId = chatIds[0] as string
    const nowDate = now()
    const nowIso = nowDate.toISOString()
    const nowMs = nowDate.getTime()

    // 待审核（方案 §5.1）：in_review 且 requires_review，FIFO 取前 max_cards 条
    const pending = runtime
      .workitem_list({ state: 'in_review' })
      .filter((item) => item.requires_review)
      .slice(0, config.maxCards)
    const open = new Map<string, ImCardRecord>()
    for (const record of listImCards(db)) {
      if (record.closed_at === null) open.set(record.workitem_id, record)
    }

    for (const workitem of pending) {
      const projectName = projectNameOf(workitem.project_id)
      let links: readonly ReviewCardLink[]
      try {
        links = await resolveLinks(workitem)
      } catch (error) {
        warn(TAG + ' 产物链接解析失败（workitem=' + workitem.id + '）：' + messageOf(error))
        result.skipped.push({ workitem_id: workitem.id, reason: 'links_failed' })
        continue
      }
      const subject = subjectOf(workitem, projectName, nowMs)
      const fingerprint = reviewCardFingerprint(workitem, projectName, links)
      const record = open.get(workitem.id)
      if (record !== undefined && record.fingerprint === fingerprint) {
        result.unchanged.push(workitem.id)
        continue
      }
      let body: string
      try {
        body = renderReviewCard(subject, { links })
      } catch (error) {
        warn(TAG + ' 卡片渲染失败（workitem=' + workitem.id + '）：' + messageOf(error))
        result.skipped.push({ workitem_id: workitem.id, reason: 'render_failed' })
        continue
      }
      if (record !== undefined) {
        try {
          await messenger.patchCard(record.message_id, body)
        } catch (error) {
          warn(TAG + ' 卡片 patch 失败（workitem=' + workitem.id + '）：' + messageOf(error))
          result.skipped.push({ workitem_id: workitem.id, reason: 'patch_failed' })
          continue
        }
        markImCardRendered(db, workitem.id, fingerprint, nowIso)
        result.patched.push(workitem.id)
        info(
          TAG +
            ' 已更新卡片（workitem=' +
            workitem.id +
            ', message=' +
            record.message_id +
            ', fingerprint=' +
            fingerprint +
            '）',
        )
      } else {
        let messageId: string
        try {
          messageId = await messenger.sendCard(chatId, body)
        } catch (error) {
          warn(TAG + ' 发卡失败（workitem=' + workitem.id + '）：' + messageOf(error))
          result.skipped.push({ workitem_id: workitem.id, reason: 'send_failed' })
          continue
        }
        if (typeof messageId !== 'string' || messageId.trim() === '') {
          warn(TAG + ' 发卡返回了空 message_id（workitem=' + workitem.id + '）：不记投影，下一轮重试')
          result.skipped.push({ workitem_id: workitem.id, reason: 'send_failed' })
          continue
        }
        upsertImCard(db, {
          workitem_id: workitem.id,
          message_id: messageId,
          chat_id: chatId,
          fingerprint,
          version: IM_CARD_VERSION,
          sent_at: nowIso,
          rendered_at: nowIso,
          closed_at: null,
        })
        result.sent.push(workitem.id)
        info(
          TAG +
            ' 已发卡（workitem=' +
            workitem.id +
            ', message=' +
            messageId +
            ', fingerprint=' +
            fingerprint +
            '）',
        )
      }
    }

    // 关单：工单离开「在审」状态就把卡片 patch 成终态；状态看工单本身，不看本轮的候选窗口
    const openAfterSend = listImCards(db).filter((record) => record.closed_at === null)
    for (const record of openAfterSend) {
      let workitem: WorkItem
      try {
        workitem = runtime.workitem_get({ id: record.workitem_id })
      } catch (error) {
        if (error instanceof WorkitemError && error.code === 'not_found') {
          warn(
            TAG +
              ' 关单跳过：工单 ' +
              record.workitem_id +
              ' 不存在，卡片保留（下一轮再查）',
          )
          result.skipped.push({ workitem_id: record.workitem_id, reason: 'close_unknown' })
          continue
        }
        throw error
      }
      if (workitem.state === 'in_review' && workitem.requires_review) continue
      const projectName = projectNameOf(workitem.project_id)
      let links: readonly ReviewCardLink[]
      try {
        links = await resolveLinks(workitem)
      } catch (error) {
        warn(TAG + ' 关单时产物链接解析失败（workitem=' + workitem.id + '）：' + messageOf(error))
        links = []
      }
      const subject = subjectOf(workitem, projectName, nowMs)
      let body: string
      try {
        body = renderClosedCard(subject, { links })
      } catch (error) {
        warn(TAG + ' 终态卡片渲染失败（workitem=' + workitem.id + '）：' + messageOf(error))
        result.skipped.push({ workitem_id: workitem.id, reason: 'render_failed' })
        continue
      }
      try {
        await messenger.patchCard(record.message_id, body)
      } catch (error) {
        warn(TAG + ' 关单 patch 失败（workitem=' + workitem.id + '）：' + messageOf(error))
        result.skipped.push({ workitem_id: workitem.id, reason: 'patch_failed' })
        continue
      }
      closeImCard(db, workitem.id, nowIso)
      result.closed.push(workitem.id)
      info(
        TAG + ' 已关单（workitem=' + workitem.id + ', message=' + record.message_id + '）',
      )
    }

    return result
  }

  // 单飞（见文件头第 6 条与 ReviewCardPoller 注释）：同实例同一时间只跑一轮；并发进入的直接跳过
  let running = false
  const tick = async (): Promise<ReviewCardPollResult> => {
    if (running) {
      warn(TAG + ' 上一轮轮询还没结束，本轮跳过（同一实例不并发 tick；接线层不要叠加定时器）')
      return emptyResult()
    }
    running = true
    try {
      return await runTick()
    } finally {
      running = false
    }
  }

  return { tick }
}
