/**
 * Web 面板的数据通道（方案 §4.8 的方法清单）：一份可注入依赖的纯服务，
 * 由「方法名 → 处理函数」组成，不碰 HTTP、不碰 Cordis —— `src/web/typert-service.ts` 的
 * `DevCompanyRemoteService` 把这份服务包成 **Typert Remote** 的十六个 `@Remote` 方法（失败映射也在那边），
 * 单测直接建这一份。
 *
 * 方法清单（与方案 §4.8 同名）：
 * - `products.list / products.create`
 * - `projects.list / projects.create / projects.close`
 * - `workitems.list / workitems.get / workitems.create / workitems.update / workitems.submit / workitems.cancel`
 * - `reviews.list / reviews.decide`
 * - `files.list / files.read / files.upload`
 *
 * 写路径的边界（卡片约束，不自行另开写事务、不绕串行队列）：
 * - WorkItem 写一律排在 runtime 的同一条串行队列上（`runtime.runWrite`），落库仍只经过唯一业务写入口
 *   `writeWorkitem`（经 `createWorkitemTools` 的工具实例）；
 * - 产品 / 项目写走 `createProductProjectTools`（内部是 `writeProduct` / `writeProject` 两个写入口）；
 * - 审核决定走注入的 `reviewDecider.decide`（与飞书卡片回调同一份逻辑，见 `src/runtime/review.ts`），
 *   这里不重写校验、不自己插 `gate_decisions`；
 * - 人身份固定 `human:web`（方案 §4.1 / §5.3）：`workitem_create` 的 `from` 与 `decide` 的 `decided_by`
 *   都由本服务写死，**不信客户端传进来的 actor**（参数里根本没有这两个字段）。
 *
 * 两个「带字节」的写操作（`workitems.create` 的 `input_files` 与 `workitems.submit` 的 `output_files`）
 * 是在已有入口之上加的一层编排，原因与做法写在各自函数的注释里：
 * `files.upload` 要求工单已存在，而新建 WorkItem 的弹窗要连文件一起提交，所以创建路径先把字节写进
 * 「这次要用的工单 id」目录、再把元数据随工单落库（`writeWorkitem` 一笔事务）；
 * 提交路径工单已存在，直接用 `files.upload` 那三个处理器（同一份校验与默认值）。
 */
import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { WorkItem, WorkitemFile } from '../domain/workitem.js'
import { WorkitemError, isHumanTarget, resolveSubmitTarget } from '../domain/workitem.js'
import { validateLimit } from '../domain/validation.js'
import { FileError, createLocalFileService, normalizeFilePath } from '../files/file-service.js'
import type { LocalFileService } from '../files/file-service.js'
import { describeValue } from '../domain/error-text.js'
import type { ReviewDecider, ReviewDecision } from '../runtime/review.js'
import type { WorkitemRuntime } from '../runtime/workitem-runtime.js'
import { createFilesTools, type FilesUploadArgs } from '../tools/files-tools.js'
import { createProductProjectTools } from '../tools/product-project-tools.js'
import { createWorkitemTools } from '../tools/workitem-tools.js'
import { listWorkitems } from '../tools/workitem-rows.js'
import type { InboxSections } from '../shared/web-types.js'

export type { InboxSections, UploadFilePayload as WebFilePayload } from '../shared/web-types.js'

/** Web 的人身份：写操作的 `from` 与 `decided_by` 固定用它（方案 §4.1 / §5.3，硬编码、不登录）。 */
export const WEB_ACTOR = 'human:web'

/** 默认的工单 id（与 `createWorkitemTools` 的缺省生成器同形：`w_<uuid>`）。 */
function defaultWorkitemId(): string {
  return 'w_' + randomUUID()
}

/** 默认的文件 id（与 `createFilesTools` 的缺省生成器同形：`f_<uuid>`）。 */
function defaultFileId(): string {
  return 'f_' + randomUUID()
}

/** 数据服务的依赖：全部由接线卡（dev09）注入，本模块不自建库连接、不自建 runtime。 */
export interface DevCompanyDataServiceDeps {
  /** store 连接（已 migrate）。 */
  db: DatabaseSync
  /** 与调度 / 审核共用的 runtime：WorkItem 写都排它的串行队列。 */
  runtime: WorkitemRuntime
  /** 审核决定器：Web 收件箱与飞书卡片共用同一个实例。 */
  reviewDecider: ReviewDecider
  /** 文件服务；缺省按默认 `filesDir` 建一个（接线卡注入工作区根下的实例）。 */
  files?: LocalFileService
  /**
   * 新建工单的 `max_attempts`（方案 §5.2 的 `max_attempts` 配置，接线层注入）；缺省 300。
   * 只透传给本服务内部那份 `createWorkitemTools`，不改工单的其它字段与既有口径。
   */
  maxAttempts?: number
  /** 时钟；缺省 `() => new Date()`。 */
  now?: () => Date
  /** 工单 id 生成器；缺省 `w_<uuid>`。 */
  nextWorkitemId?: () => string
  /** 文件 id 生成器；缺省 `f_<uuid>`。 */
  nextFileId?: () => string
}

/** 数据通道服务：一个 `call` 入口 + 方法名清单（通道层与单测都靠它）。 */
export interface DevCompanyDataService {
  /** 本服务认领的方法名（顺序同方案 §4.8）。 */
  readonly methods: readonly string[]
  /** 按方法名调一次；方法不存在报 `invalid_argument`（`field = 'method'`）。 */
  call(method: string, args: unknown): Promise<unknown>
}

/** 方法名清单（顺序同方案 §4.8）。 */
export const WEB_DATA_METHODS = [
  'products.list',
  'products.create',
  'projects.list',
  'projects.create',
  'projects.close',
  'workitems.list',
  'workitems.get',
  'workitems.create',
  'workitems.update',
  'workitems.submit',
  'workitems.cancel',
  'reviews.list',
  'reviews.decide',
  'files.list',
  'files.read',
  'files.upload',
] as const

/** 入参归一：允许 `undefined` 与普通对象（数组 / 标量都拒），返回可读的字段读法。 */
function argsObject(args: unknown, method: string): Record<string, unknown> {
  if (args === undefined || args === null) return {}
  if (typeof args !== 'object' || Array.isArray(args)) {
    throw new WorkitemError(
      'invalid_argument',
      method + ' 的入参必须是对象（收到 ' + describeValue(args) + '）',
      'args',
    )
  }
  return args as Record<string, unknown>
}

/** 必填字符串字段：非字符串就按 `invalid_argument` 报（不把 `undefined` 漏给下层变成别的错）。 */
function requiredString(input: Record<string, unknown>, field: string): string {
  const value = input[field]
  if (typeof value !== 'string') {
    throw new WorkitemError(
      'invalid_argument',
      field + ' 必填，且必须是字符串（收到 ' + describeValue(value) + '）',
      field,
    )
  }
  return value
}

function optionalString(input: Record<string, unknown>, field: string): string | undefined {
  const value = input[field]
  if (value === undefined) return undefined
  if (typeof value !== 'string') {
    throw new WorkitemError(
      'invalid_argument',
      field + ' 必须是字符串（收到 ' + describeValue(value) + '）',
      field,
    )
  }
  return value
}

function optionalBoolean(input: Record<string, unknown>, field: string): boolean | undefined {
  const value = input[field]
  if (value === undefined) return undefined
  if (typeof value !== 'boolean') {
    throw new WorkitemError(
      'invalid_argument',
      field + ' 必须是布尔值（收到 ' + describeValue(value) + '）',
      field,
    )
  }
  return value
}

function optionalStringList(input: Record<string, unknown>, field: string): string[] | undefined {
  const value = input[field]
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw new WorkitemError(
      'invalid_argument',
      field + ' 必须是字符串数组（收到 ' + describeValue(value) + '）',
      field,
    )
  }
  return value as string[]
}

/** 多个入参对象取同一个字段时用：把「不是对象」的入参报成可读错误。 */
function fieldOf(input: unknown, field: string, method: string): unknown {
  return argsObject(input, method)[field]
}

/** 严格 base64（标准字母表 + 合法补位）；空串表示空文件。与 `files-tools` 同口径。 */
const BASE64_PATTERN = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/

function decodeBase64(value: unknown, field: string): Buffer {
  if (typeof value !== 'string') {
    throw new FileError(
      'invalid_argument',
      field + ' 必填，且必须是 base64 字符串（收到 ' + describeValue(value) + '）',
      field,
    )
  }
  if (!BASE64_PATTERN.test(value)) {
    throw new FileError(
      'invalid_argument',
      field + ' 不是合法的 base64（收到 ' + describeValue(value) + '）',
      field,
    )
  }
  return Buffer.from(value, 'base64')
}

function baseNameOf(relativePath: string): string {
  const index = relativePath.lastIndexOf('/')
  return index === -1 ? relativePath : relativePath.slice(index + 1)
}

/** 缺省 `kind`：文件名的扩展名（小写，不含点）；没有扩展名（或隐藏文件）用 `file`。与 `files-tools` 同口径。 */
function kindFromPath(relativePath: string): string {
  const base = baseNameOf(relativePath)
  const dot = base.lastIndexOf('.')
  if (dot <= 0 || dot === base.length - 1) return 'file'
  return base.slice(dot + 1).toLowerCase()
}

/** 待落盘的输入文件：先把入参校验 / 解码 / 归一路径做完，再动磁盘或库（失败不产生任何写入）。 */
interface PreparedInputFile {
  id: string
  title: string
  kind: string
  path: string
  content: Buffer
}

/** 把 `input_files` 里的每一项校验并解码；任何一项不合法就整批拒（不先写一半再报错）。 */
function prepareInputFiles(
  raw: unknown,
  nextFileId: () => string,
): PreparedInputFile[] {
  if (!Array.isArray(raw)) {
    throw new WorkitemError(
      'invalid_argument',
      'input_files 必须是数组（收到 ' + describeValue(raw) + '）',
      'input_files',
    )
  }
  const seen = new Set<string>()
  return raw.map((item, index) => {
    const field = 'input_files[' + index + ']'
    if (item === null || typeof item !== 'object' || Array.isArray(item)) {
      throw new WorkitemError(
        'invalid_argument',
        field + ' 必须是对象（收到 ' + describeValue(item) + '）',
        field,
      )
    }
    const record = item as Record<string, unknown>
    const path = normalizeFilePath(record.path, field + '.path')
    const content = decodeBase64(record.content_base64, field + '.content_base64')
    const id = optionalString(record, 'id') ?? nextFileId()
    if (seen.has(id)) {
      throw new FileError(
        'conflict',
        'input_files 里出现重复的文件 id ' + id + '（文件 id 在工单内必须唯一）',
        'input_files',
      )
    }
    seen.add(id)
    const title = optionalString(record, 'title') ?? baseNameOf(path)
    const kind = optionalString(record, 'kind') ?? kindFromPath(path)
    return { id, title, kind, path, content }
  })
}

/**
 * 建数据服务：同一份 deps 建出来的实例共用同一个 db / runtime / 文件服务。
 *
 * 工具实例都在这里建一次：WorkItem 的工具实例把 `from` 钉死成 `human:web`（Web 建工单的 `from`），
 * 产品 / 项目与文件用各自的工具实例（签名与宿主工具层同一份实现）。
 */
export function createDevCompanyDataService(deps: DevCompanyDataServiceDeps): DevCompanyDataService {
  const { db, runtime, reviewDecider } = deps
  const files = deps.files ?? createLocalFileService()
  const now = deps.now ?? ((): Date => new Date())
  const nextWorkitemId = deps.nextWorkitemId ?? defaultWorkitemId
  const nextFileId = deps.nextFileId ?? defaultFileId

  // 新建工单要连输入文件一起落：字节必须写进「这条工单的目录」，而目录名就是工单 id，
  // 所以创建路径先在队列外层把 id 定下来，再交给 workitem_create 用它（runWrite 串行，覆盖变量安全）。
  let pendingWorkitemId: string | undefined
  const workitems = createWorkitemTools({
    db,
    from: WEB_ACTOR,
    now,
    nextId: () => pendingWorkitemId ?? nextWorkitemId(),
    ...(deps.maxAttempts === undefined ? {} : { maxAttempts: deps.maxAttempts }),
  })
  const products = createProductProjectTools({ db, now })
  const fileTools = createFilesTools({ db, files, nextId: nextFileId })

  const productsList = (): unknown => products.product_list()

  const productsCreate = (input: unknown): unknown => {
    const args = argsObject(input, 'products.create')
    return products.product_create({
      product_id: requiredString(args, 'product_id'),
      name: requiredString(args, 'name'),
      git_url: requiredString(args, 'git_url'),
      ...(optionalString(args, 'description') === undefined ? {} : { description: optionalString(args, 'description') }),
      ...(optionalString(args, 'license') === undefined ? {} : { license: optionalString(args, 'license') }),
    })
  }

  const projectsList = (input: unknown): unknown => {
    const args = argsObject(input, 'projects.list')
    const productId = optionalString(args, 'product_id')
    const status = optionalString(args, 'status')
    return products.project_list({
      ...(productId === undefined ? {} : { product_id: productId }),
      ...(status === undefined ? {} : { status }),
    })
  }

  const projectsCreate = (input: unknown): unknown => {
    const args = argsObject(input, 'projects.create')
    const contextMd = optionalString(args, 'context_md')
    return products.project_create({
      product_id: requiredString(args, 'product_id'),
      name: requiredString(args, 'name'),
      ...(contextMd === undefined ? {} : { context_md: contextMd }),
    })
  }

  const projectsClose = (input: unknown): unknown => {
    const args = argsObject(input, 'projects.close')
    return products.project_close({ project_id: requiredString(args, 'project_id') })
  }

  const workitemsList = (input: unknown): unknown => {
    const args = argsObject(input, 'workitems.list')
    const projectId = optionalString(args, 'project_id')
    const state = optionalString(args, 'state')
    const to = optionalString(args, 'to')
    // limit 的「正整数」判定走领域层的 validateLimit（与工具层同一份，不在这里重写一条文案）
    const limit = args.limit === undefined ? undefined : validateLimit(args.limit)
    return runtime.workitem_list({
      ...(projectId === undefined ? {} : { project_id: projectId }),
      ...(state === undefined ? {} : { state }),
      ...(to === undefined ? {} : { to }),
      ...(limit === undefined ? {} : { limit }),
    })
  }

  const workitemsGet = (input: unknown): unknown => {
    const args = argsObject(input, 'workitems.get')
    return runtime.workitem_get({ id: requiredString(args, 'id') })
  }

  /**
   * 新建工单。`input_files`（带字节）时的顺序：定 id → 解码 / 归一路径 → 写字节 → 建工单（元数据随工单落库）。
   * 必须在建工单前写字节，因为工单 id 就是文件目录名；所以校验全部前置，建工单失败最多留下
   * 「一条没人引用的目录」（不产生坏行，重试是干净的）。
   */
  const workitemsCreate = (input: unknown): Promise<unknown> => {
    const args = argsObject(input, 'workitems.create')
    const requiresReview = optionalBoolean(args, 'requires_review')
    const blockedBy = optionalStringList(args, 'blocked_by')
    const rawInputFiles = args.input_files
    const metadataInputs = Array.isArray(args.inputs) ? (args.inputs as WorkitemFile[]) : []
    return runtime.runWrite(async () => {
      const base = {
        project_id: requiredString(args, 'project_id'),
        title: requiredString(args, 'title'),
        input_content: requiredString(args, 'input_content'),
        to: requiredString(args, 'to'),
        ...(requiresReview === undefined ? {} : { requires_review: requiresReview }),
        ...(blockedBy === undefined ? {} : { blocked_by: blockedBy }),
      }
      if (rawInputFiles === undefined) {
        return workitems.workitem_create({ ...base, inputs: metadataInputs })
      }
      const prepared = prepareInputFiles(rawInputFiles, nextFileId)
      if (prepared.length === 0) return workitems.workitem_create({ ...base, inputs: metadataInputs })
      const workitemId = nextWorkitemId()
      const uploaded: WorkitemFile[] = []
      for (const file of prepared) {
        const written = await files.write(workitemId, file.path, file.content)
        uploaded.push({ id: file.id, title: file.title, kind: file.kind, path: written.path })
      }
      pendingWorkitemId = workitemId
      try {
        return workitems.workitem_create({ ...base, inputs: [...metadataInputs, ...uploaded] })
      } finally {
        pendingWorkitemId = undefined
      }
    })
  }

  const workitemsUpdate = (input: unknown): Promise<unknown> => {
    const args = argsObject(input, 'workitems.update')
    const id = requiredString(args, 'id')
    const title = optionalString(args, 'title')
    const inputContent = optionalString(args, 'input_content')
    const requiresReview = optionalBoolean(args, 'requires_review')
    const blockedBy = optionalStringList(args, 'blocked_by')
    const inputs = Array.isArray(args.inputs) ? (args.inputs as WorkitemFile[]) : undefined
    return runtime.runWrite(() =>
      workitems.workitem_update({
        id,
        ...(title === undefined ? {} : { title }),
        ...(inputContent === undefined ? {} : { input_content: inputContent }),
        ...(requiresReview === undefined ? {} : { requires_review: requiresReview }),
        ...(blockedBy === undefined ? {} : { blocked_by: blockedBy }),
        ...(inputs === undefined ? {} : { inputs }),
      }),
    )
  }

  /**
   * 提交输出。`output_files`（带字节）先经 `files.upload` 那三个处理器落盘并拿到元数据，
   * 再随 `workitem_submit` 一起提交——工单已存在，所以这里能直接用现成的 `files.upload`，
   * 校验与默认值（title / kind / 重复 id）只有一份。
   *
   * **先预检、再落盘**（评审返工）：不存在的工单、承接方式不对（agent 工单要带 lease_id，Web 提交不带）、
   * 过不了状态门（人承接只有 queued / working 能提交）的提交都在写字节之前拒——否则会「文件落了盘、
   * 工单没提交」留半截。预检用领域层的 `resolveSubmitTarget` / `isHumanTarget`（与 `workitem_submit`
   * 同一份判定），真写时 `workitem_submit` 还会在事务里再校验一次（两次都过才落库）。
   * 剩下唯一可能留半截的是「字节写完、提交事务本身意外失败」（数据库错）——与新建路径的
   * 「孤儿目录」同性质：多一份没人引用的文件，不产生坏行，重试是干净的。
   */
  const workitemsSubmit = (input: unknown): Promise<unknown> => {
    const args = argsObject(input, 'workitems.submit')
    const id = requiredString(args, 'id')
    const outputContent = requiredString(args, 'output_content')
    const metadataOutputs = Array.isArray(args.outputs) ? (args.outputs as WorkitemFile[]) : undefined
    const rawOutputFiles = args.output_files
    return runtime.runWrite(async () => {
      // 预检 1：工单要存在（不存在就报 not_found，不要等文件写完才报）
      const current = workitems.workitem_get({ id })
      // 预检 2：状态门（人承接可从 queued / working 提交；agent 承接只允许 working）
      resolveSubmitTarget(current)
      // 预检 3：Web 提交不带 lease_id，所以只承接人；agent 工单在这里就拒，不先写文件
      if (!isHumanTarget(current.to)) {
        throw new WorkitemError(
          'invalid_argument',
          'workitems.submit 需要 lease_id：agent 承接的工单（' + id + '）提交必须带当前 lease_id',
          'lease_id',
        )
      }
      let uploaded: WorkitemFile[] = []
      if (Array.isArray(rawOutputFiles)) {
        const pending: WorkitemFile[] = []
        for (let index = 0; index < rawOutputFiles.length; index += 1) {
          const item = rawOutputFiles[index]
          const uploadArgs: FilesUploadArgs = {
            workitem_id: id,
            path: fieldOf(item, 'path', 'workitems.submit') as string,
            content_base64: fieldOf(item, 'content_base64', 'workitems.submit') as string,
          }
          const title = optionalString(item as Record<string, unknown>, 'title')
          const kind = optionalString(item as Record<string, unknown>, 'kind')
          const fileId = optionalString(item as Record<string, unknown>, 'id')
          if (title !== undefined) uploadArgs.title = title
          if (kind !== undefined) uploadArgs.kind = kind
          if (fileId !== undefined) uploadArgs.id = fileId
          const written = await fileTools['files.upload'](uploadArgs)
          pending.push({ id: written.id, title: written.title, kind: written.kind, path: written.path })
        }
        uploaded = pending
      }
      const outputs = [...(metadataOutputs ?? []), ...uploaded]
      return workitems.workitem_submit({
        id,
        output_content: outputContent,
        ...(outputs.length === 0 ? {} : { outputs }),
      })
    })
  }

  const workitemsCancel = (input: unknown): Promise<unknown> => {
    const args = argsObject(input, 'workitems.cancel')
    const id = requiredString(args, 'id')
    const reason = optionalString(args, 'reason')
    return runtime.runWrite(() =>
      workitems.workitem_cancel({ id, ...(reason === undefined ? {} : { reason }) }),
    )
  }

  /** 收件箱两个区块：派生态（不建消息表，方案 §4.6）。 */
  const reviewsList = (): InboxSections => {
    const awaitReview = listWorkitems(db, { state: 'in_review' }).filter(
      (workitem) => workitem.requires_review,
    )
    const toMe = [
      ...listWorkitems(db, { state: 'queued', to: WEB_ACTOR }),
      ...listWorkitems(db, { state: 'working', to: WEB_ACTOR }),
    ].sort((left, right) =>
      left.created_at === right.created_at
        ? left.id.localeCompare(right.id)
        : left.created_at.localeCompare(right.created_at),
    )
    return { await_review: awaitReview, to_me: toMe }
  }

  /**
   * 审核决定：只调注入的 `reviewDecider.decide`（与飞书卡片同一份逻辑）；
   * `decided_by` 写死成 `human:web`（方案 §5.3），不读入参里的 actor。
   */
  const reviewsDecide = async (input: unknown): Promise<unknown> => {
    const args = argsObject(input, 'reviews.decide')
    const decision = requiredString(args, 'decision')
    if (decision !== 'approve' && decision !== 'reject') {
      throw new WorkitemError(
        'invalid_argument',
        'decision 必须是 approve / reject 之一（收到 ' + describeValue(decision) + '）',
        'decision',
      )
    }
    const workitemId = requiredString(args, 'workitem_id')
    const reason = args.reason
    if (reason !== undefined && reason !== null && typeof reason !== 'string') {
      throw new WorkitemError(
        'invalid_argument',
        'reason 必须是字符串（收到 ' + describeValue(reason) + '）',
        'reason',
      )
    }
    const notifySession = optionalBoolean(args, 'notify_session')
    const result = await reviewDecider.decide({
      workitem_id: workitemId,
      decision: decision as ReviewDecision,
      ...(typeof reason === 'string' ? { reason } : {}),
      ...(notifySession === undefined ? {} : { notify_session: notifySession }),
      decided_by: WEB_ACTOR,
    })
    return result.workitem
  }

  const dispatch: Record<string, (input: unknown) => unknown> = {
    'products.list': productsList,
    'products.create': productsCreate,
    'projects.list': projectsList,
    'projects.create': projectsCreate,
    'projects.close': projectsClose,
    'workitems.list': workitemsList,
    'workitems.get': workitemsGet,
    'workitems.create': workitemsCreate,
    'workitems.update': workitemsUpdate,
    'workitems.submit': workitemsSubmit,
    'workitems.cancel': workitemsCancel,
    'reviews.list': reviewsList,
    'reviews.decide': reviewsDecide,
    // 三个文件方法也统一过 argsObject（数组 / 标量入参照拒，报 invalid_argument，不直接 cast 下去）
    'files.list': (input) =>
      fileTools['files.list'](argsObject(input, 'files.list') as unknown as { workitem_id: string }),
    'files.read': (input) =>
      fileTools['files.read'](
        argsObject(input, 'files.read') as unknown as { workitem_id: string; id: string },
      ),
    'files.upload': (input) =>
      fileTools['files.upload'](argsObject(input, 'files.upload') as unknown as FilesUploadArgs),
  }

  const methods = Object.keys(dispatch)

  return {
    methods,
    async call(method: string, args: unknown): Promise<unknown> {
      const handler = Object.hasOwn(dispatch, method) ? dispatch[method] : undefined
      if (handler === undefined) {
        throw new WorkitemError(
          'invalid_argument',
          '未知方法 ' + describeValue(method) + '（本服务认领：' + methods.join(' / ') + '）',
          'method',
        )
      }
      return await handler(args)
    },
  }
}

