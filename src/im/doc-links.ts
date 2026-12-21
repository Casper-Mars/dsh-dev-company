/**
 * 产物链接解析（poller 的 `resolveLinks` 注入点，方案 §5.1「附件：导入成功给链接，失败 / 关闭给文件名」）。
 *
 * 每份 outputs 材料：读本地 markdown（注入的 `files.read`）→ 交 `DocImporter` 导入成飞书文档 → 链接进卡片；
 * 读不到 / 导入失败一律**回退文件名**（`url: ''`，`card.ts` 渲染成 `N. 标题`），不把整张卡打成 `links_failed`。
 *
 * **同一材料最多导入 {@link DOC_IMPORT_MAX_ATTEMPTS}（2）次**（方案 §5.2 沿用的边界）：
 * 缓存键 `<workitem_id>:<output_id>`，记「已试几次 + 上次成功的 url」——
 * - 成功一次后永远复用那个 url（不再请求）；
 * - 失败计一次（读文件失败与导入失败都计：本地读不到也是这份材料这一轮拿不到链接），到上限后**不再请求**，
 *   直接回退文件名；
 * - 「返回前一次」：成功过就返回缓存的 url，没成功过就回退文件名。
 *
 * 缓存是**进程内内存**（随接线栈销毁，不落库）：Host 重启后每份材料会重新给 2 次机会；「每材料最多 2 次」
 * 的口径因此是「每次进程生命周期内」——见交付说明的未覆盖项。
 *
 * 出参形状**不变**：仍是 `(WorkItem) => ReviewCardLink[]`，一项 `{ title, url }`；`title` 与缺省降级
 * （`poller.ts` 的 `outputsAsLinks`）一致，`url: ''` 表示回退文件名。
 */
import { basename } from 'node:path'
import type { WorkitemFile } from '../domain/workitem.js'
import type { ReviewCardLink } from './card.js'
import type { DocImporter } from './importer.js'
import type { ReviewLinksResolver } from './poller.js'

/** 日志前缀。 */
const TAG = '[dsh-dev-company/im]'

/** 同一材料最多导入次数（方案 §5.2：每材料最多 2 次）。 */
export const DOC_IMPORT_MAX_ATTEMPTS = 2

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
  /** info 日志（导入成功）。 */
  info?: (message: string) => void
  /** warn 日志（读文件 / 导入失败与达到上限）。 */
  warn?: (message: string) => void
}

interface MaterialAttempt {
  /** 已经试过几次（成功也算一次）。 */
  attempts: number
  /** 上次成功的 url；没成功过是空串。 */
  url: string
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 导入用的文档名：`output.title`，空标题退回 `output.path` 的文件名（再不行退回 output.id）。 */
function docNameOf(output: WorkitemFile): string {
  const title = output.title.trim()
  if (title !== '') return title
  const base = basename(output.path)
  return base === '' ? output.id : base
}

/**
 * 建产物链接解析器：一份 deps 建出一个 `resolveLinks`（同一实例共享一份「已试次数 / 成功 url」缓存）。
 *
 * 返回的解析器**永不抛错**：每份材料各自 try/catch，失败回退文件名；`workitem.outputs` 为空给空数组。
 */
export function createDocLinkResolver(deps: DocLinkResolverDeps): ReviewLinksResolver {
  const info = deps.info ?? ((message: string): void => {})
  const warn = deps.warn ?? ((message: string): void => console.warn(message))
  const materials = new Map<string, MaterialAttempt>()

  const resolveLinks: ReviewLinksResolver = async (workitem) => {
    const links: ReviewCardLink[] = []
    for (const output of workitem.outputs) {
      const key = workitem.id + ':' + output.id
      const cached = materials.get(key)
      // 成功过：复用缓存的 url，不再请求（也覆盖「第 3 次返回前一次」）
      if (cached !== undefined && cached.url !== '') {
        links.push({ title: output.title, url: cached.url })
        continue
      }
      // 失败到上限：不再请求，回退文件名
      if (cached !== undefined && cached.attempts >= DOC_IMPORT_MAX_ATTEMPTS) {
        links.push({ title: output.title, url: '' })
        continue
      }
      const attempts = (cached?.attempts ?? 0) + 1
      try {
        const stored = await deps.files.read(workitem.id, output.path)
        const url = await deps.importer.importMarkdown(docNameOf(output), stored.content)
        materials.set(key, { attempts, url })
        info(
          TAG +
            ' 文档已导入（workitem=' +
            workitem.id +
            ', output=' +
            output.id +
            ', url=' +
            url +
            '）',
        )
        links.push({ title: output.title, url })
      } catch (error) {
        materials.set(key, { attempts, url: '' })
        const limit = attempts >= DOC_IMPORT_MAX_ATTEMPTS
        warn(
          TAG +
            ' 文档导入失败（workitem=' +
            workitem.id +
            ', output=' +
            output.id +
            '，第 ' +
            attempts +
            '/' +
            DOC_IMPORT_MAX_ATTEMPTS +
            ' 次）' +
            (limit ? '：已达上限，不再重试，卡片回退文件名' : '：下一轮重试') +
            '：' +
            messageOf(error),
        )
        links.push({ title: output.title, url: '' })
      }
    }
    return links
  }

  return resolveLinks
}
