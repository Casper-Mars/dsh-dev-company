/**
 * files.list / files.read / files.upload 三个文件处理器（方案 §1 / §4.8 Remote 方法清单）。
 *
 * 与 workitem 的 inputs / outputs 元数据配合（元素形状 `{ id, title, kind, path }`，见
 * `src/domain/workitem.ts#WorkitemFile`）：
 * - `files.list({ workitem_id })`：按工单的 inputs + outputs 元数据列出文件（先 inputs 后 outputs，
 *   同 id 只留第一条），`path` 归一后回包，`size` 取磁盘上的实际字节数（文件不在盘上给 `null`）；
 *   工单没有文件时返回 `[]` 不报错。
 * - `files.read({ workitem_id, id })`：按文件 id 从元数据里找到 `path`，读工单目录下对应文件；
 *   元数据里的 `path` 不可信（建工单时只校验非空），读之前同样归一 + 越界拒绝；返回元数据 + base64 内容。
 *   签名见方案 §1 / §4.8 的 Leader 追认（2026-12-20，非人工拍板）：文件 id 只在 inputs / outputs 元数据里，
 *   不带 `workitem_id` 就定位不到 `<filesDir>/<workitem_id>/` 目录。
 * - `files.upload({ workitem_id, path, content_base64, id?, title?, kind? })`：写到
 *   `<filesDir>/<workitem_id>/<归一后的 path>`，返回一条 `WorkitemFile`（附 `size`），
 *   调用方把它放进 inputs / outputs 提交给 workitem 工具。同名覆盖，不产生版本。
 *
 * 三个处理器都是 async：磁盘操作走 node:fs/promises；本模块不改库（只读 workitem 元数据），
 * 真正的 Remote 接线与 `dsh.client` 归 dev08 / dev09。
 */
import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { describeValue } from '../domain/error-text.js'
import {
  optionalText,
  requireText,
  type TextValidationOptions,
} from '../domain/validation.js'
import type { WorkItem, WorkitemFile } from '../domain/workitem.js'
import {
  FileError,
  createLocalFileService,
  normalizeFilePath,
  normalizeWorkitemId,
  type LocalFileService,
} from '../files/file-service.js'
import { readWorkitem } from './workitem-rows.js'

/** 构造三个文件处理器的依赖。 */
export interface FilesToolDeps {
  /** store 连接（要已 migrate）；处理器只读 workitem 的 inputs / outputs 元数据。 */
  db: DatabaseSync
  /** 文件服务；缺省按默认 filesDir（<cwd>/.dev-company/files）建一个，接线卡注入工作区根下的实例。 */
  files?: LocalFileService
  /** 上传文件 id 生成器；缺省 `f_<uuid>`（方案没规定文件 id 格式，先占这个）。 */
  nextId?: () => string
}

/** `files.list` 入参。 */
export interface FilesListArgs {
  workitem_id: string
}

/**
 * `files.list` 的元素：元数据 + 磁盘上的实际字节数（文件不在盘上为 `null`）。
 * 元数据里的 `path` 越界 / 非法，或盘上那条无法安全访问时，该条不拖垮整份 list：
 * 原样回显元数据里的 `path`、`size` 为 `null`，并用 `error` 标出原因。
 */
export interface FilesListEntry extends WorkitemFile {
  size: number | null
  error?: string
}

/** `files.read` 入参：按元数据里的文件 id 读（方案 §1 / §4.8 Leader 追认后的 `files.read({ workitem_id, id })`）。 */
export interface FilesReadArgs {
  workitem_id: string
  id: string
}

/** `files.read` 回包：元数据 + 归一后的 path + 实际字节数 + base64 内容。 */
export interface FilesReadResult extends WorkitemFile {
  size: number
  content_base64: string
}

/** `files.upload` 入参：`content_base64` 必填（二进制安全）；`id` / `title` / `kind` 缺省补默认值。 */
export interface FilesUploadArgs {
  workitem_id: string
  path: string
  content_base64: string
  id?: string
  title?: string
  kind?: string
}

/** `files.upload` 回包：可直接放进 workitem 的 inputs / outputs 的元数据 + 字节数。 */
export interface FilesUploadResult extends WorkitemFile {
  size: number
}

/** 三个文件处理器（方法名就是方案 §4.8 的 Remote 方法名）。 */
export interface FilesTools {
  'files.list'(input: FilesListArgs): Promise<FilesListEntry[]>
  'files.read'(input: FilesReadArgs): Promise<FilesReadResult>
  'files.upload'(input: FilesUploadArgs): Promise<FilesUploadResult>
}

/**
 * 本模块的报错工厂：`invalid_argument` + `FileError`。
 * 文案由共享 helper 生成（`validation.ts` 的 `requireText` / `optionalText`），这里只决定错误类型。
 */
function invalid(field: string, message: string): FileError {
  return new FileError('invalid_argument', message, field)
}

/** 共享 helper 的两个选项：文本一律去首尾空白，报错换成 `FileError`（照 `product-project.ts`）。 */
const REQUIRED_TEXT: TextValidationOptions = { trim: true, invalid }
const OPTIONAL_TEXT: TextValidationOptions = { invalid }

/** 入参对象取字段；入参不是对象也给可读错误（不抛 TypeError）。 */
function fieldOf(input: unknown, field: string): unknown {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw invalid('input', '入参必须是对象（收到 ' + describeValue(input) + '）')
  }
  return (input as Record<string, unknown>)[field]
}

/** 严格 base64 校验：只接受标准字母表与合法补位（空白、URL-safe 变体一律拒）；空串表示空文件。 */
const BASE64_PATTERN = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/

function decodeBase64(value: unknown): Buffer {
  if (typeof value !== 'string') {
    throw invalid('content_base64', 'content_base64 必填，且必须是 base64 字符串（收到 ' + describeValue(value) + '）')
  }
  if (!BASE64_PATTERN.test(value)) {
    throw invalid('content_base64', 'content_base64 不是合法的 base64（收到 ' + describeValue(value) + '）')
  }
  return Buffer.from(value, 'base64')
}

/** 归一后相对路径的最后一段（文件名）。 */
function baseNameOf(relativePath: string): string {
  const index = relativePath.lastIndexOf('/')
  return index === -1 ? relativePath : relativePath.slice(index + 1)
}

/** 缺省 `kind`：取文件名的小写扩展名（不含点）；没有扩展名（或隐藏文件如 `.env`）时用 `file`。 */
function kindFromPath(relativePath: string): string {
  const base = baseNameOf(relativePath)
  const dot = base.lastIndexOf('.')
  if (dot <= 0 || dot === base.length - 1) return 'file'
  return base.slice(dot + 1).toLowerCase()
}

/** 元数据里的文件定位：返回文件与它的字段路径（`inputs[0]` / `outputs[0]`），报错时指得清楚。 */
function findMetadataFile(
  workitem: WorkItem,
  id: string,
): { file: WorkitemFile; field: string } | undefined {
  const lists: Array<{ name: string; files: readonly WorkitemFile[] }> = [
    { name: 'inputs', files: workitem.inputs },
    { name: 'outputs', files: workitem.outputs },
  ]
  for (const list of lists) {
    for (let index = 0; index < list.files.length; index += 1) {
      const file = list.files[index]
      if (file === undefined) continue
      if (file.id === id) return { file, field: list.name + '[' + index + '].path' }
    }
  }
  return undefined
}

/**
 * 建三个文件处理器。同一份 deps 建出来的实例共用同一个 db 与文件服务。
 */
export function createFilesTools(deps: FilesToolDeps): FilesTools {
  const db = deps.db
  const service = deps.files ?? createLocalFileService()
  const nextId = deps.nextId ?? ((): string => 'f_' + randomUUID())

  /** 工单必须在库里，`workitem_id` 也必须能当目录名；返回归一后的工单号与记录。 */
  const loadWorkitem = (rawId: unknown): { workitemId: string; workitem: WorkItem } => {
    const workitemId = normalizeWorkitemId(rawId)
    const workitem = readWorkitem(db, workitemId)
    if (workitem === null) {
      throw new FileError('not_found', '工单 ' + workitemId + ' 不存在', 'workitem_id')
    }
    return { workitemId, workitem }
  }

  const files_list = async (input: FilesListArgs): Promise<FilesListEntry[]> => {
    const { workitemId, workitem } = loadWorkitem(fieldOf(input, 'workitem_id'))
    const seen = new Set<string>()
    const entries: FilesListEntry[] = []
    const lists: Array<{ name: string; files: readonly WorkitemFile[] }> = [
      { name: 'inputs', files: workitem.inputs },
      { name: 'outputs', files: workitem.outputs },
    ]
    for (const list of lists) {
      for (let index = 0; index < list.files.length; index += 1) {
        const file = list.files[index]
        if (file === undefined) continue
        if (seen.has(file.id)) continue
        seen.add(file.id)
        try {
          const normalized = normalizeFilePath(file.path, list.name + '[' + index + '].path')
          const size = await service.size(workitemId, normalized)
          entries.push({ id: file.id, title: file.title, kind: file.kind, path: normalized, size })
        } catch (error) {
          // 一条坏元数据（越界 path / 符号链接越界等）不拖垮整份 list：原样回显并标错误原因；真正的磁盘 IO 失败照抛
          if (!(error instanceof FileError) || error.code === 'io_error') throw error
          entries.push({
            id: file.id,
            title: file.title,
            kind: file.kind,
            path: file.path,
            size: null,
            error: error.message,
          })
        }
      }
    }
    return entries
  }

  const files_read = async (input: FilesReadArgs): Promise<FilesReadResult> => {
    const { workitemId, workitem } = loadWorkitem(fieldOf(input, 'workitem_id'))
    const id = requireText(fieldOf(input, 'id'), 'id', REQUIRED_TEXT)
    const found = findMetadataFile(workitem, id)
    if (found === undefined) {
      throw new FileError(
        'not_found',
        '工单 ' + workitemId + ' 的 inputs / outputs 里没有文件 ' + id,
        'id',
      )
    }
    const normalized = normalizeFilePath(found.file.path, found.field)
    const stored = await service.read(workitemId, normalized)
    return {
      id: found.file.id,
      title: found.file.title,
      kind: found.file.kind,
      path: stored.path,
      size: stored.size,
      content_base64: stored.content.toString('base64'),
    }
  }

  const files_upload = async (input: FilesUploadArgs): Promise<FilesUploadResult> => {
    const { workitemId, workitem } = loadWorkitem(fieldOf(input, 'workitem_id'))
    const normalizedPath = normalizeFilePath(fieldOf(input, 'path'))
    const content = decodeBase64(fieldOf(input, 'content_base64'))
    const id =
      optionalText(fieldOf(input, 'id'), 'id', OPTIONAL_TEXT) ??
      requireText(nextId(), 'id', REQUIRED_TEXT)
    if (findMetadataFile(workitem, id) !== undefined) {
      throw new FileError(
        'conflict',
        '工单 ' + workitemId + ' 的 inputs / outputs 里已有文件 id ' + id + '（文件 id 在工单内必须唯一）',
        'id',
      )
    }
    const title =
      optionalText(fieldOf(input, 'title'), 'title', OPTIONAL_TEXT) ?? baseNameOf(normalizedPath)
    const kind =
      optionalText(fieldOf(input, 'kind'), 'kind', OPTIONAL_TEXT) ?? kindFromPath(normalizedPath)
    const written = await service.write(workitemId, normalizedPath, content)
    return { id, title, kind, path: written.path, size: written.size }
  }

  return {
    'files.list': files_list,
    'files.read': files_read,
    'files.upload': files_upload,
  }
}
