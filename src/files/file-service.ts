/**
 * 本地文件服务：文件本体落本地磁盘，无对象存储、无版本链（方案第一节 / 已确认「文件本地存储（无版本）」）。
 *
 * 布局：`<filesDir>/<workitem_id>/<归一后的相对路径>`。`filesDir` 默认「工作区（进程 cwd）下
 * `.dev-company/files`」，可由构造参数覆盖（配置接线归 dev09）。
 *
 * 安全边界：`workitem_id` 与文件路径都不可信——workitem 的 inputs / outputs 元数据只校验非空
 * （见 `src/domain/validation.ts`），所以**每次读写都把路径归一后再校验**：
 * - 路径归一只有一处实现 `normalizeFilePath`：Unicode NFC + `\\` → `/` + 折叠 `.` 与空段，
 *   拒绝 `..`、绝对路径、盘符与控制字符；`workitem_id` 复用同一函数并要求单级段。
 * - 归一通过后仍用 resolve 后的前缀比对 + realpath 比对兜底：符号链接指向根外也拒。
 * - 写文件先落同目录临时文件再 rename（原子覆盖同名文件、不跟随目标符号链接，不产生版本）。
 *   同名覆盖后旧内容不可读。
 */
import { randomUUID } from 'node:crypto'
import type { Dirent, Stats } from 'node:fs'
import { lstat, mkdir, readFile, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { describeValue } from '../domain/error-text.js'

/**
 * 文件服务错误码：`invalid_argument` 入参不合法（含路径某段是已存在文件，ENOTDIR / EEXIST）；
 * `invalid_path` 路径越界 / 非法；`not_found` 文件不存在；`conflict` 文件 id 在工单内重复；
 * `io_error` 真正的磁盘操作失败。
 */
export type FileErrorCode = 'invalid_argument' | 'invalid_path' | 'not_found' | 'conflict' | 'io_error'

/**
 * 文件服务统一错误。`code` 给程序分支，`field` 指出是哪个入参（含 `inputs[0].path` 这种下标路径），
 * `message` 里也带字段名与原因，处理器回包给调用方时靠它自纠。
 */
export class FileError extends Error {
  readonly code: FileErrorCode
  readonly field: string | undefined

  constructor(code: FileErrorCode, message: string, field?: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = 'FileError'
    this.code = code
    this.field = field
  }
}

/**
 * 文件路径的唯一归一实现（名单点归一；别在别处再写一遍 NFC / 分隔符转换）：
 *
 * 1. Unicode NFC——非 ASCII 的分解写法（macOS 常见）与合成写法合成同一种；
 * 2. `\\` → `/`——Windows 分隔符按同一规则拆段；
 * 3. 折叠 `.` 段与空段（`./a//b` → `a/b`）；
 * 4. 拒绝：非字符串 / 空串 / 控制字符（`invalid_argument`），绝对路径（`/` 开头或盘符）、
 *    以 `/` 结尾、任何 `..` 段、归一到空路径（`invalid_path`）。
 *
 * 返回规范化的相对路径（`/` 分隔），可直接按段落到工单目录下。
 */
export function normalizeFilePath(value: unknown, field = 'path'): string {
  if (typeof value !== 'string') {
    throw new FileError('invalid_argument', field + ' 必填，且必须是字符串（收到 ' + describeValue(value) + '）', field)
  }
  const raw = describeValue(value)
  const normalized = value.normalize('NFC')
  if (normalized === '') {
    throw new FileError('invalid_argument', field + ' 不能为空', field)
  }
  if (/[\u0000-\u001f\u007f]/.test(normalized)) {
    throw new FileError('invalid_argument', field + ' 不能包含控制字符（收到 ' + raw + '）', field)
  }
  const slashed = normalized.replace(/\\/g, '/')
  if (slashed.startsWith('/') || /^[A-Za-z]:/.test(slashed)) {
    throw new FileError(
      'invalid_path',
      field + ' 必须是相对于工单目录的路径，不能是绝对路径（收到 ' + raw + '）',
      field,
    )
  }
  const segments = slashed.split('/')
  if (segments[segments.length - 1] === '') {
    throw new FileError('invalid_path', field + ' 必须是文件路径，不能以 / 结尾（收到 ' + raw + '）', field)
  }
  const kept: string[] = []
  for (const segment of segments) {
    if (segment === '' || segment === '.') continue
    if (segment === '..') {
      throw new FileError(
        'invalid_path',
        field + ' 不能包含 .. 段（收到 ' + raw + '）：文件只能落在工单目录内',
        field,
      )
    }
    kept.push(segment)
  }
  if (kept.length === 0) {
    throw new FileError('invalid_path', field + ' 归一到空路径（收到 ' + raw + '）', field)
  }
  return kept.join('/')
}

/**
 * `workitem_id` 当作目录名的校验：复用 `normalizeFilePath`（同一份归一，别另写），
 * 再要求归一后是单级段（不能含 `/`）——防止 `workitem_id` 把读写带出 `filesDir`。
 */
export function normalizeWorkitemId(value: unknown, field = 'workitem_id'): string {
  const id = normalizeFilePath(value, field)
  if (id.includes('/')) {
    throw new FileError(
      'invalid_path',
      field + ' 只能是单级目录名，不能含路径分隔符（收到 ' + describeValue(value) + '）',
      field,
    )
  }
  return id
}

/** 系统路径分隔符：只用于 `path.relative` 结果的前缀判断（文件路径本身一律按 `/` 归一，见 `normalizeFilePath`）。 */
const SEPARATOR = path.sep

/**
 * 磁盘枚举出的单段文件名是否已经是归一后的形式（NFC、不含反斜杠 / 控制字符等）：
 * 归一结果与原名不一致（或归一抛错）返回 `null`——这类名字无法按文件规则表示，列目录时跳过该条。
 */
function canonicalSegment(name: string): string | null {
  try {
    const normalized = normalizeFilePath(name)
    return normalized === name ? normalized : null
  } catch {
    return null
  }
}

/** 候选路径是否严格位于 root 之内（不含 root 本身，不含 `..` 逃逸）。 */
function isInside(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate)
  return rel !== '' && rel !== '..' && !rel.startsWith('..' + SEPARATOR) && !path.isAbsolute(rel)
}

/** 候选路径是否位于 root 之内或就是 root（给父目录校验用）。 */
function isInsideOrSame(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate)
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + SEPARATOR) && !path.isAbsolute(rel))
}

/** 路径的 realpath；不存在返回 null（其余错误照抛）。 */
async function realPathOrNull(target: string): Promise<string | null> {
  try {
    return await realpath(target)
  } catch (error) {
    if (isEnoent(error)) return null
    throw error
  }
}

/** 从 candidate 向上找第一个存在的祖先并返回它的 realpath；一路都不存在返回 null。 */
async function nearestExistingReal(candidate: string): Promise<string | null> {
  let current = candidate
  for (;;) {
    try {
      return await realpath(current)
    } catch (error) {
      if (!isEnoent(error)) throw error
      const parent = path.dirname(current)
      if (parent === current) return null
      current = parent
    }
  }
}

function isErrnoException(error: unknown): error is NodeJS.ErrnoException {
  return typeof error === 'object' && error !== null && 'code' in error
}

function isEnoent(error: unknown): boolean {
  return isErrnoException(error) && error.code === 'ENOENT'
}

/** 路径某段是已存在的文件 / 目录（或目标被目录占用）：算入参路径冲突，不是磁盘 IO 失败。 */
function isPathConflict(error: unknown): boolean {
  return (
    isErrnoException(error) &&
    (error.code === 'ENOTDIR' || error.code === 'EEXIST' || error.code === 'EISDIR')
  )
}

/**
 * 把 fs 错误转成 FileError：`ENOTDIR` / `EEXIST` / `EISDIR`（路径某段是已存在文件、目录占用路径）
 * 归 `invalid_argument`，其余才是 `io_error`；原始错误放 `cause`。
 */
function ioError(context: string, error: unknown, field?: string): FileError {
  const detail = error instanceof Error ? error.message : String(error)
  if (isPathConflict(error)) {
    return new FileError(
      'invalid_argument',
      context + '：路径与已存在的文件 / 目录冲突（' + detail + '）',
      field,
      { cause: error },
    )
  }
  return new FileError('io_error', context + '：' + detail, field, { cause: error })
}

/** `createLocalFileService` 的构造参数。 */
export interface FileServiceOptions {
  /** 文件根目录；缺省 `<cwd>/.dev-company/files`（工作区根由接线卡传入，配置接线归 dev09）。 */
  filesDir?: string
}

/** `write` 的回包：归一后的相对路径与字节数。 */
export interface WrittenFile {
  path: string
  size: number
}

/** `read` 的回包：归一后的相对路径、字节数与内容。 */
export interface StoredFile {
  path: string
  size: number
  content: Buffer
}

/** `list` 的元素：归一后的相对路径与字节数。 */
export interface FileListingEntry {
  path: string
  size: number
}

/** 本地文件服务：落盘 / 读取 / 列目录，所有写操作只落在 `<filesDir>/<workitem_id>/` 内。 */
export interface LocalFileService {
  /** 文件根目录（绝对路径）。 */
  readonly filesDir: string
  /** 某个工单的目录（绝对路径；只校验不创建）。 */
  workitemDir(workitemId: string): string
  /** 写文件（同名覆盖，原子 rename；不产生版本）。 */
  write(workitemId: string, filePath: string, content: Uint8Array): Promise<WrittenFile>
  /** 读文件；不存在抛 `not_found`，越界抛 `invalid_path`。 */
  read(workitemId: string, filePath: string): Promise<StoredFile>
  /** 文件字节数；工单目录或文件不存在返回 `null`，越界抛 `invalid_path`。 */
  size(workitemId: string, filePath: string): Promise<number | null>
  /** 列某个工单目录下的全部文件（递归，跳过符号链接）；目录不存在返回 `[]`。 */
  list(workitemId: string): Promise<FileListingEntry[]>
}

/**
 * 建本地文件服务。`filesDir` 是文件根目录，每个工单在它下面占 `<workitem_id>/` 子目录；
 * 缺省 `path.resolve(process.cwd(), '.dev-company', 'files')`。
 */
export function createLocalFileService(options: FileServiceOptions = {}): LocalFileService {
  const filesDir = path.resolve(options.filesDir ?? path.join(process.cwd(), '.dev-company', 'files'))

  /** 归一路径并算出绝对目标（仍做一次 resolve 前缀比对，作为归一之外的兜底）。 */
  const locate = (rawId: unknown, rawPath: unknown, pathField = 'path'): { workitemId: string; relative: string; dir: string; target: string } => {
    const workitemId = normalizeWorkitemId(rawId)
    const relative = normalizeFilePath(rawPath, pathField)
    const dir = path.resolve(filesDir, workitemId)
    if (!isInside(filesDir, dir)) {
      throw new FileError('invalid_path', 'workitem_id 解析后落在文件根目录之外：' + describeValue(rawId), 'workitem_id')
    }
    const target = path.resolve(dir, ...relative.split('/'))
    if (!isInside(dir, target)) {
      throw new FileError('invalid_path', pathField + ' 解析后落在工单目录之外（收到 ' + describeValue(rawPath) + '）', pathField)
    }
    return { workitemId, relative, dir, target }
  }

  const workitemDir = (rawId: string): string => {
    const workitemId = normalizeWorkitemId(rawId)
    const dir = path.resolve(filesDir, workitemId)
    if (!isInside(filesDir, dir)) {
      throw new FileError('invalid_path', 'workitem_id 解析后落在文件根目录之外：' + describeValue(rawId), 'workitem_id')
    }
    return dir
  }

  /**
   * 工单目录的 realpath，并确认它严格位于文件根目录之内——`<filesDir>/<workitem_id>` 本身是指向根外的
   * 符号链接时也必须拒（只在路径字符串上比对拦不住它）。目录 / 根不存在返回 `null`。
   */
  const workitemDirReal = async (dir: string, workitemId: string, pathField: string): Promise<string | null> => {
    let baseReal: string | null
    let dirReal: string | null
    try {
      baseReal = await realPathOrNull(filesDir)
      dirReal = baseReal === null ? null : await realPathOrNull(dir)
    } catch (error) {
      throw ioError('解析工单目录失败：' + workitemId, error, pathField)
    }
    if (baseReal === null || dirReal === null) return null
    if (!isInside(baseReal, dirReal)) {
      throw new FileError(
        'invalid_path',
        '工单目录解析后落在文件根目录之外（符号链接越界）：' + workitemId,
        'workitem_id',
      )
    }
    return dirReal
  }

  const write = async (rawId: string, rawPath: string, content: Uint8Array): Promise<WrittenFile> => {
    const { relative, target } = locate(rawId, rawPath)
    const parent = path.dirname(target)
    // mkdir 之前先看最近的已存在祖先：父目录链上有指向根外的符号链接时，别先建出根外的目录
    let baseReal: string | null
    let ancestorReal: string | null
    try {
      baseReal = await realPathOrNull(filesDir)
      ancestorReal = baseReal === null ? null : await nearestExistingReal(parent)
    } catch (error) {
      throw ioError('解析文件目录失败：' + relative, error, 'path')
    }
    if (baseReal !== null && (ancestorReal === null || !isInsideOrSame(baseReal, ancestorReal))) {
      throw new FileError(
        'invalid_path',
        'path 的父目录解析后落在文件根目录之外（符号链接越界）：' + relative,
        'path',
      )
    }
    try {
      await mkdir(parent, { recursive: true })
    } catch (error) {
      throw ioError('建工单文件目录失败：' + relative, error, 'path')
    }
    let rootReal: string
    let parentReal: string
    try {
      rootReal = await realpath(filesDir)
      parentReal = await realpath(parent)
    } catch (error) {
      throw ioError('解析文件目录失败：' + relative, error, 'path')
    }
    if (!isInside(rootReal, parentReal)) {
      throw new FileError(
        'invalid_path',
        'path 的父目录解析后落在文件根目录之外（符号链接越界）：' + relative,
        'path',
      )
    }
    let existing: Stats | null = null
    try {
      existing = await lstat(target)
    } catch (error) {
      if (!isEnoent(error)) throw ioError('读取目标文件状态失败：' + relative, error, 'path')
    }
    if (existing?.isDirectory() === true) {
      throw new FileError('invalid_argument', 'path 指向已存在的目录，不能覆盖成文件：' + relative, 'path')
    }
    // 临时文件与目标同目录，rename 原子替换；不跟随目标符号链接（替换的是链接本身）
    const temp = path.join(parentReal, '.tmp-' + randomUUID())
    try {
      await writeFile(temp, content)
      await rename(temp, path.join(parentReal, path.basename(target)))
    } catch (error) {
      await rm(temp, { force: true }).catch(() => undefined)
      throw ioError('写文件失败：' + relative, error, 'path')
    }
    return { path: relative, size: content.byteLength }
  }

  const read = async (rawId: string, rawPath: string): Promise<StoredFile> => {
    const { workitemId, relative, dir, target } = locate(rawId, rawPath)
    const rootReal = await workitemDirReal(dir, workitemId, 'path')
    if (rootReal === null) {
      throw new FileError('not_found', '文件不存在：' + relative + '（工单目录还没有文件）', 'path')
    }
    let targetReal: string
    try {
      targetReal = await realpath(target)
    } catch (error) {
      if (isEnoent(error)) throw new FileError('not_found', '文件不存在：' + relative, 'path')
      throw ioError('解析文件路径失败：' + relative, error, 'path')
    }
    if (!isInside(rootReal, targetReal)) {
      throw new FileError('invalid_path', 'path 解析后落在工单目录之外（符号链接越界）：' + relative, 'path')
    }
    let info: Stats
    try {
      info = await stat(targetReal)
    } catch (error) {
      if (isEnoent(error)) throw new FileError('not_found', '文件不存在：' + relative, 'path')
      throw ioError('读取文件状态失败：' + relative, error, 'path')
    }
    if (!info.isFile()) {
      throw new FileError('invalid_argument', 'path 指向的不是文件：' + relative, 'path')
    }
    let content: Buffer
    try {
      content = await readFile(targetReal)
    } catch (error) {
      if (isEnoent(error)) throw new FileError('not_found', '文件不存在：' + relative, 'path')
      throw ioError('读文件失败：' + relative, error, 'path')
    }
    return { path: relative, size: content.byteLength, content }
  }

  const size = async (rawId: string, rawPath: string): Promise<number | null> => {
    const { workitemId, relative, dir, target } = locate(rawId, rawPath)
    const rootReal = await workitemDirReal(dir, workitemId, 'path')
    if (rootReal === null) return null
    let targetReal: string
    try {
      targetReal = await realpath(target)
    } catch (error) {
      if (isEnoent(error)) return null
      throw ioError('解析文件路径失败：' + relative, error, 'path')
    }
    if (!isInside(rootReal, targetReal)) {
      throw new FileError('invalid_path', 'path 解析后落在工单目录之外（符号链接越界）：' + relative, 'path')
    }
    try {
      const info = await stat(targetReal)
      return info.isFile() ? info.size : null
    } catch (error) {
      if (isEnoent(error)) return null
      throw ioError('读取文件状态失败：' + relative, error, 'path')
    }
  }

  const list = async (rawId: string): Promise<FileListingEntry[]> => {
    const workitemId = normalizeWorkitemId(rawId)
    const dir = path.resolve(filesDir, workitemId)
    if (!isInside(filesDir, dir)) {
      throw new FileError('invalid_path', 'workitem_id 解析后落在文件根目录之外：' + describeValue(rawId), 'workitem_id')
    }
    const rootReal = await workitemDirReal(dir, workitemId, 'workitem_id')
    if (rootReal === null) return []
    const entries: FileListingEntry[] = []
    const walk = async (absDir: string, segments: readonly string[]): Promise<void> => {
      let children: Dirent[]
      try {
        children = await readdir(absDir, { withFileTypes: true })
      } catch (error) {
        throw ioError('列目录失败：' + (segments.length === 0 ? workitemId : segments.join('/')), error, 'path')
      }
      for (const child of children) {
        if (child.isSymbolicLink()) continue
        // 按系统分隔符逐段累加相对路径；单段名无法归一时跳过这一条（目录连同其子树），不拖垮整份 list
        const segment = canonicalSegment(child.name)
        if (segment === null) continue
        const nextSegments = [...segments, segment]
        const relative = nextSegments.join('/')
        const abs = path.join(absDir, child.name)
        if (child.isDirectory()) {
          await walk(abs, nextSegments)
          continue
        }
        if (!child.isFile()) continue
        let info: Stats
        try {
          info = await stat(abs)
        } catch (error) {
          if (isEnoent(error)) continue
          throw ioError('读取文件状态失败：' + relative, error, 'path')
        }
        entries.push({ path: relative, size: info.size })
      }
    }
    await walk(rootReal, [])
    entries.sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0))
    return entries
  }

  return { filesDir, workitemDir, write, read, size, list }
}
