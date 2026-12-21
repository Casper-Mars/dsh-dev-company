/**
 * 产物链接解析（poller 的 `resolveLinks` 注入点，方案 §5.1「附件：导入成功给链接，失败 / 关闭给文件名」）。
 *
 * **导入不阻塞发卡**（**Leader 裁定，2026-12-21，非人工拍板**）：`resolveLinks` **同步返回、绝不 await 导入**——
 * 一次 `tick` 的最坏耗时不再被文档导入（uploadAll ≤10s + importTask.create ≤10s + 等结果 45s）拖住：
 * - 材料**有缓存**（链接或失败）→ 直接回：成功给 `{ title, url }`，失败 / 次数用尽给 `{ title, url: '' }`（文件名）；
 * - 材料**没缓存**且工单还在 `in_review`（且 `requires_review`）→ **触发后台导入**（不 await；同一材料 in-flight 去重），
 *   这一轮先回退文件名 `{ title, url: '' }`；
 * - 后台导入完成写缓存（成功记 url、失败计次），**下一轮** `reviewCardFingerprint` 里的链接 url 变了 →
 *   poller 走 patch 原卡把链接补上（指纹含 `link:<title>,<url>`，天然支持）；失败到 2 次后不再触发新请求；
 * - 工单离开 `in_review`（含关单循环里的调用）→ **不再触发新导入**，只用缓存（成功缓存仍给链接，让终态卡带上链接）；
 * - **导入期间关单 → 终态卡按文件名关单，后台成功后不再回写**：关单循环里的 `resolveLinks` 看到在飞（或没缓存）就回
 *   文件名，卡片按文件名 patch 成终态并写 `closed_at`；后台导入完成只更新本解析器缓存，已关单的卡不再进 patch 集
 *   （下次同一材料若随重新提交再进审，新卡可直接用这份缓存链接）；
 * - 后台导入的任何错误只 warn，不产生未处理拒绝（`runImport` 全包 try/catch；日志本身抛错也不影响缓存状态）；
 *   `waitForImports()` 是自测 / 验收的对账点（运行期不需要调）。
 *
 * 每份 outputs 材料：读本地 markdown（注入的 `files.read`）→ 交 `DocImporter` 导入成飞书文档 → 链接进卡片；
 * 读不到 / 导入失败一律**回退文件名**（`url: ''`，`card.ts` 渲染成 `N. 标题`），不把整张卡打成 `links_failed`。
 *
 * **同一材料最多导入 {@link DOC_IMPORT_MAX_ATTEMPTS}（2）次**（方案 §5.2 沿用的边界）：缓存键
 * `<workitem_id>:<output_id>`，记「已试几次 + 上次成功的 url + 是否正在导」——
 * - 成功一次后永远复用那个 url（不再请求）；
 * - 失败计一次（读文件失败与导入失败都计：本地读不到也是这份材料这一轮拿不到链接），到上限后**不再请求**，
 *   直接回退文件名；重试发生在之后轮次的 `resolveLinks` 调用里（下一轮触发）;
 * - 「返回前一次」：成功过就返回缓存的 url，没成功过就回退文件名。
 *
 * **容量口径**：缓存是**进程内内存**（随接线栈销毁，不落库；Host 重启后每份材料重新给 2 次机会），
 * 按 LRU 收口——上限 {@link DOC_LINK_CACHE_MAX_ENTRIES}（默认 500 条，可由 `maxEntries` 覆盖），
 * 超过时淘汰**最久未用**的一条（被淘汰的材料下次会重新给 2 次机会；在飞条目完成时会重新入表，
 * 因此瞬时条数可能略超上限，最多多出在飞导入数）。键的数量 ≈ 近期在审工单 × 每工单 outputs 数。
 *
 * 出参形状**不变**：仍是 `(WorkItem) => ReviewCardLink[]`，一项 `{ title, url }`；`title` 与缺省降级
 * （`poller.ts` 的 `outputsAsLinks`）一致，`url: ''` 表示回退文件名。
 */
import { basename } from 'node:path'
import { WorkitemError, type WorkitemFile } from '../domain/workitem.js'
import type { ReviewCardLink } from './card.js'
import type { DocImporter } from './importer.js'
import type { ReviewLinksResolver } from './poller.js'

/** 日志前缀。 */
const TAG = '[dsh-dev-company/im]'

/** 同一材料最多导入次数（方案 §5.2：每材料最多 2 次）。 */
export const DOC_IMPORT_MAX_ATTEMPTS = 2

/** 链接缓存的 LRU 条数上限（缺省；超出淘汰最久未用的一条）。 */
export const DOC_LINK_CACHE_MAX_ENTRIES = 500

/** 读文件的最小形状（`LocalFileService.read` 满足；单测注入假实现）。 */
export interface DocLinkFilesLike {
  read(workitemId: string, filePath: string): Promise<{ content: Uint8Array }>
}

/** 构造产物链接解析器的依赖。 */
export interface DocLinkResolverDeps {
  /** 文档导入器（`createDocImporter` 的产物）。 */
  importer: DocImporter
  /** 文件服务（读材料正文）。 */
  files: DocLinkFilesLike
  /** 链接缓存条数上限（LRU）；缺省 {@link DOC_LINK_CACHE_MAX_ENTRIES}。 */
  maxEntries?: number
  /** info 日志（导入成功）。 */
  info?: (message: string) => void
  /** warn 日志（读文件 / 导入失败与达到上限）。 */
  warn?: (message: string) => void
}

/** 产物链接解析器：`resolveLinks` 本体同步返回；另带一个等在飞后台导入的 `waitForImports`（自测 / 验收用）。 */
export interface DocLinkResolver extends ReviewLinksResolver {
  /** 等所有已触发的后台导入收尾（不含之后新触发的；循环等完当前在飞集合）。 */
  waitForImports(): Promise<void>
  /** 当前在飞的后台导入数（排障 / 断言用）。 */
  pendingImports(): number
}

interface MaterialState {
  /** 已经试过几次（成功也算一次）。 */
  attempts: number
  /** 上次成功的 url；没成功过是空串。 */
  url: string
  /** 是否有后台导入在飞（去重）。 */
  inFlight: boolean
}

/** 导入用的文档名：`output.title`，空标题退回 `output.path` 的文件名（再不行退回 output.id）。 */
function docNameOf(output: WorkitemFile): string {
  const title = output.title.trim()
  if (title !== '') return title
  const base = basename(output.path)
  return base === '' ? output.id : base
}

/** 调用日志口（日志实现抛错不该影响缓存状态，也不该变成未处理拒绝）。 */
function log(sink: (message: string) => void, message: string): void {
  try {
    sink(message)
  } catch {
    // 日志失败不影响结论
  }
}

/**
 * 建产物链接解析器：一份 deps 建出一个 `DocLinkResolver`（同一实例共享一份「已试次数 / 成功 url / 在飞」
 * 缓存）。**`resolveLinks` 本身同步返回、不抛错、不 await 导入**；导入在后台跑，完成后下一轮 patch 补链接。
 */
export function createDocLinkResolver(deps: DocLinkResolverDeps): DocLinkResolver {
  const info = deps.info ?? ((message: string): void => {})
  const warn = deps.warn ?? ((message: string): void => console.warn(message))
  const maxEntries = deps.maxEntries ?? DOC_LINK_CACHE_MAX_ENTRIES
  if (!Number.isSafeInteger(maxEntries) || maxEntries < 1) {
    throw new WorkitemError(
      'invalid_argument',
      'maxEntries 必须是正整数（链接缓存条数上限），收到 ' + JSON.stringify(maxEntries),
      'max_entries',
    )
  }
  const materials = new Map<string, MaterialState>()
  const pending = new Set<Promise<void>>()

  /** 写缓存并维持 LRU 顺序（先删后插：最近用过的排到最后；满员时淘汰最久未用的）。 */
  const remember = (key: string, state: MaterialState): void => {
    const existed = materials.delete(key)
    if (!existed && materials.size >= maxEntries) {
      const oldest = materials.keys().next().value
      if (oldest !== undefined) materials.delete(oldest)
    }
    materials.set(key, state)
  }

  /** 读缓存并刷新 LRU 顺序。 */
  const recall = (key: string): MaterialState | undefined => {
    const state = materials.get(key)
    if (state === undefined) return undefined
    materials.delete(key)
    materials.set(key, state)
    return state
  }

  /** 后台导入一份材料：成功写 url、失败计次；任何错误只 warn（不抛出、不制造未处理拒绝）。 */
  const runImport = async (
    key: string,
    workitemId: string,
    output: WorkitemFile,
    attempt: number,
  ): Promise<void> => {
    let url = ''
    let failureMessage = ''
    try {
      const stored = await deps.files.read(workitemId, output.path)
      url = await deps.importer.importMarkdown(docNameOf(output), stored.content)
    } catch (error) {
      failureMessage = error instanceof Error ? error.message : String(error)
    }
    if (failureMessage === '') {
      remember(key, { attempts: attempt, url, inFlight: false })
      log(
        info,
        TAG +
          ' 文档已导入（workitem=' +
          workitemId +
          ', output=' +
          output.id +
          ', url=' +
          url +
          '）：下一轮卡片补链接',
      )
      return
    }
    remember(key, { attempts: attempt, url: '', inFlight: false })
    const limit = attempt >= DOC_IMPORT_MAX_ATTEMPTS
    log(
      warn,
      TAG +
        ' 文档导入失败（workitem=' +
        workitemId +
        ', output=' +
        output.id +
        '，第 ' +
        attempt +
        '/' +
        DOC_IMPORT_MAX_ATTEMPTS +
        ' 次）' +
        (limit ? '：已达上限，不再重试，卡片回退文件名' : '：下一轮重试') +
        '：' +
        failureMessage,
    )
  }

  const resolveLinks: ReviewLinksResolver = (workitem) => {
    const links: ReviewCardLink[] = []
    const inReview = workitem.state === 'in_review' && workitem.requires_review
    for (const output of workitem.outputs) {
      const key = workitem.id + ':' + output.id
      const state = recall(key)
      // 成功过：复用缓存的 url，不再请求（也覆盖「第 3 次返回前一次」；离审 / 关单的终态卡照样带链接）
      if (state !== undefined && state.url !== '') {
        links.push({ title: output.title, url: state.url })
        continue
      }
      // 已在后台导入：本轮先回退文件名（下一轮再看缓存）
      if (state !== undefined && state.inFlight) {
        links.push({ title: output.title, url: '' })
        continue
      }
      // 次数用尽：不再请求，回退文件名
      if (state !== undefined && state.attempts >= DOC_IMPORT_MAX_ATTEMPTS) {
        links.push({ title: output.title, url: '' })
        continue
      }
      // 离审 / 关单：不再触发新导入，只回退文件名（缓存命中的成功 url 在上面的分支已经返回）
      if (!inReview) {
        links.push({ title: output.title, url: '' })
        continue
      }
      // 无缓存 / 还没用尽：触发后台导入（不 await），本轮先回退文件名
      const attempt = (state?.attempts ?? 0) + 1
      remember(key, { attempts: attempt, url: '', inFlight: true })
      const task = runImport(key, workitem.id, output, attempt).catch((error: unknown) => {
        // runImport 自己已全包 try/catch；这里再兜一层，保证后台任务永不 reject
        log(warn, TAG + ' 后台文档导入出现未预期错误：' + (error instanceof Error ? error.message : String(error)))
      })
      pending.add(task)
      void task.finally(() => {
        pending.delete(task)
      })
      links.push({ title: output.title, url: '' })
    }
    return links
  }

  const waitForImports = async (): Promise<void> => {
    while (pending.size > 0) await Promise.all([...pending])
  }

  return Object.assign(resolveLinks, {
    waitForImports,
    pendingImports: (): number => pending.size,
  })
}
