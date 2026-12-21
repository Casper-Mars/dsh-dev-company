/**
 * dev-domain 的 patch 配置（方案 §5.2）：**唯一**的配置 schema 与解析出口。
 *
 * 形状照方案 §5.2（dsh patch 文件里 `dev-domain` 那一行的 `config`）：
 *
 * ```yaml
 * - id: dev-domain
 *   config:
 *     rolePreset: { cto: cto, pm: pm, uiux: uiux, dev: dev-leader }
 *     lease_ttl: 60s
 *     max_attempts: 3
 *     files_dir: .dev-company/files
 *     store_path: .dev-company/dev-company.sqlite
 *     tick_interval: 30s
 *     workspace_root: null
 *     im:
 *       enabled: false
 *       app_id: ...
 *       app_secret: ...
 *       allowed_chat_ids: [...]
 *       poll_interval: 30s
 *       max_cards: 10
 *       doc_folder_token: ...
 * ```
 *
 * 口径（配置键命名 / 单位 / 默认值 / 错误形状方案没写死，由本卡定，见交付说明的未覆盖项）：
 * - 每个字段都可缺省，缺省取本文件的 `DEFAULT_*` 常量；patch 里不写 `config` 整段也照跑；
 * - **错误不静默、也不抛到启动**：`parseDevCompanyConfig` 把全部问题收集成一份可读清单抛
 *   `DevCompanyConfigError`，接线层（`src/wiring.ts`）接住后 warn 一行并**不启用** WorkItem 接线
 *   （宿主照常启动，权限切换那件事不受影响）；
 * - 时长**只收带单位的字符串**（`ms` / `s` / `m` / `h`）：`lease_ttl: 60` 这种裸数字一律拒
 *   （读不出是 60 毫秒还是 60 秒；按毫秒放过会变成 60ms → 回收风暴 → attempt 猛涨 → 提前落 failed
 *   且没有报错）。内部默认值与换算是毫秒数字，那是内部形态，和用户配置入口分开；
 * - `lease_ttl` 上界 = runtime 的 `MAX_LEASE_TTL_MS`（24h），校验同一份常量；
 * - `files_dir` / `store_path` 可写相对路径（相对 `workspace_root`），绝对路径原样用；
 *   `store_path` 允许 `:memory:`（单测用内存库）；
 * - 未知键一律当配置错误报出来（配置键拼错不该静默走默认值）；
 * - 报错回显的分寸：普通字段带「收到什么值」（截断 + JSON 化），`app_secret` **只报类型不报值**
 *   （凭据不进日志），整段 `config` 不是对象时也只报类型（那是宿主给错形状，不是用户填错）。
 */
import { resolve as resolvePath } from 'node:path'
import { MAX_LEASE_TTL_MS } from './runtime/workitem-runtime.js'

/** 错误前缀（warn / 报错都用它，便于在日志里定位）。 */
export const CONFIG_TAG = '[dsh-dev-company/config]'

/** `lease_ttl` 的默认值（方案 §2.5 / §5.2：60s）。 */
export const DEFAULT_LEASE_TTL_MS = 60_000

/** `max_attempts` 的默认值（方案第一节：默认 3，与 domain 的 `DEFAULT_MAX_ATTEMPTS` 同值）。 */
export const DEFAULT_MAX_ATTEMPTS = 3

/** 调度 tick 的默认周期（方案没写死，本卡定 30s）。 */
export const DEFAULT_TICK_INTERVAL_MS = 30_000

/** 飞书轮询的默认周期（方案 §5.2 的 `im.poll_interval: 30s`）。 */
export const DEFAULT_IM_POLL_INTERVAL_MS = 30_000

/** 每轮最多打理的卡片数默认值（方案 §5.2 的 `im.max_cards: 10`）。 */
export const DEFAULT_IM_MAX_CARDS = 10

/**
 * 飞书应用 app_id 的形状：`cli_` + 16 位十六进制。
 *
 * 与官方 SDK 的 `WSClient.start()` 内置校验同一正则——SDK 对不合形状的 app_id 只打 error 日志然后 return，
 * 不抛错、连接永不建立；配置层先按同一口径拦下，报可读错（宁可不开 im，也别以为连上了其实没连）。
 */
export const FEISHU_APP_ID_PATTERN = /^cli_[0-9a-fA-F]{16}$/

/** 文件根目录的默认相对路径（方案第一节：工作区下 `.dev-company/files/<workitem_id>/`）。 */
export const DEFAULT_FILES_DIR = '.dev-company/files'

/** store 库文件的默认相对路径（方案第六节：store 模块自管 SQLite 连接）。 */
export const DEFAULT_STORE_PATH = '.dev-company/dev-company.sqlite'

/** 默认的 `to`（角色）→ preset 映射（方案 §5.2 的值）。 */
export const DEFAULT_ROLE_PRESET: Readonly<Record<string, string>> = Object.freeze({
  cto: 'cto',
  pm: 'pm',
  uiux: 'uiux',
  dev: 'dev-leader',
})

/** `tick_interval` 的下界：低于它每一轮都会在上一轮没跑完时触发，纯属空转。 */
export const MIN_TICK_INTERVAL_MS = 100

/** 解析后（已填默认值、已换算成毫秒与绝对语义）的运行期配置。 */
export interface ResolvedDevCompanyConfig {
  /** `to`（角色）→ preset 映射；缺项的角色不派发（方案 §2.1）。 */
  readonly rolePreset: Readonly<Record<string, string>>
  /** lease 时长（毫秒），1..24h。 */
  readonly leaseTtlMs: number
  /** 每张工单的尝试上限（正整数）。 */
  readonly maxAttempts: number
  /** 文件根目录（已 resolve；`<filesDir>/<workitem_id>/` 是每个工单的目录）。 */
  readonly filesDir: string
  /** store 库文件路径（绝对路径，或 `:memory:`）。 */
  readonly storePath: string
  /** 调度 tick 周期（毫秒）。 */
  readonly tickIntervalMs: number
  /**
   * 工作区根（已 resolve）：`files_dir` / `store_path` 的相对路径基准，也是新建会话的 `cwd`
   * （方案 §2.1「cwd 是工作区根目录本身」）。取值顺序：`workspace_root` 配置 → `base`
   * （接线层探到的宿主工作区 / 进程目录，见 `src/wiring.ts` 的 `resolveWorkspaceRoot`）。
   */
  readonly workspaceRoot: string
  /** 飞书审核卡片配置（`enabled=false` 时不建 poller / 客户端，只留这份配置）。 */
  readonly im: ResolvedImConfig
}

/** 解析后的 `im` 配置。 */
export interface ResolvedImConfig {
  readonly enabled: boolean
  readonly appId: string
  readonly appSecret: string
  readonly allowedChatIds: readonly string[]
  readonly pollIntervalMs: number
  readonly maxCards: number
  readonly docFolderToken: string
}

/**
 * 配置有可读错误：`problems` 逐条列出「字段：哪里不对（收到什么）」。
 *
 * 接线层接住它后 warn 一行、不启用 WorkItem 接线——**不静默跳过、也不让宿主启动失败**。
 */
export class DevCompanyConfigError extends Error {
  readonly problems: readonly string[]

  constructor(problems: readonly string[]) {
    super(CONFIG_TAG + ' 配置有 ' + problems.length + ' 处问题：\n- ' + problems.join('\n- '))
    this.name = 'DevCompanyConfigError'
    this.problems = [...problems]
  }
}

/** 值的人读类型名（报错里「收到 array / object」这种，不回显值）。 */
function typeName(value: unknown): string {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  return typeof value
}

/** 报错里显示收到什么值（截断 + JSON 化，避免把整段配置吐进日志）。 */
function received(value: unknown): string {
  if (value === undefined) return 'undefined'
  let text: string
  try {
    text = typeof value === 'string' ? JSON.stringify(value) : JSON.stringify(value) ?? String(value)
  } catch {
    text = String(value)
  }
  if (text === undefined) text = String(value)
  return text.length > 80 ? text.slice(0, 77) + '…' : text
}

/**
 * 报错里**只报类型不报值**：凭据类字段（`app_secret`）不能把值写进日志，
 * 整段 config 不是对象时回显它自身的值也没意义（那是宿主给错形状，不是用户填错）。
 */
function receivedType(value: unknown): string {
  return '类型 ' + typeName(value) + '（值不回显）'
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const DURATION_PATTERN = /^(\d+(?:\.\d+)?)(ms|s|m|h)$/

/**
 * 时长解析：**只认带单位的字符串**（`500ms` / `60s` / `2m` / `1h`）。
 *
 * 裸数字一律拒（`lease_ttl: 60` 读不出是 60 毫秒还是 60 秒，按毫秒放过会变成 60ms → 回收风暴
 * → attempt 猛涨 → 没到预期就落 failed，且没有任何报错）。内部默认值与换算都是毫秒数字，
 * 那是**内部**形态，和用户配置入口分开——用户侧只走这个函数。
 *
 * @returns 毫秒数；解析不了返回 `undefined`（由调用方报问题，不在这里抛）。
 */
export function parseDurationMs(value: unknown): number | undefined {
  if (typeof value !== 'string') return undefined
  const match = DURATION_PATTERN.exec(value.trim())
  if (match === null) return undefined
  const amount = Number(match[1])
  const unit = match[2]
  const factor = unit === 'ms' ? 1 : unit === 's' ? 1000 : unit === 'm' ? 60_000 : 3_600_000
  const ms = amount * factor
  if (!Number.isSafeInteger(ms) || ms <= 0) return undefined
  return ms
}

/** 时长字段的读法：缺省 / `null` 取默认值，非法值记一条问题。 */
function readDuration(
  input: Record<string, unknown>,
  key: string,
  fallback: number,
  problems: string[],
  options: { min?: number; max?: number } = {},
): number {
  const raw = input[key]
  if (raw === undefined || raw === null) return fallback
  const ms = parseDurationMs(raw)
  if (ms === undefined) {
    problems.push(
      key +
        '：必须带单位，例如 "60s" / "500ms" / "2m" / "1h"（带单位的字符串才认；裸数字读不出是毫秒还是秒），收到 ' +
        received(raw),
    )
    return fallback
  }
  if (options.min !== undefined && ms < options.min) {
    problems.push(key + '：不能小于 ' + options.min + 'ms，收到 ' + received(raw) + '（' + ms + 'ms）')
    return fallback
  }
  if (options.max !== undefined && ms > options.max) {
    problems.push(key + '：不能大于 ' + options.max + 'ms，收到 ' + received(raw) + '（' + ms + 'ms）')
    return fallback
  }
  return ms
}

/** 正整数（安全整数 ≥ 1）字段的读法。 */
function readPositiveInteger(
  input: Record<string, unknown>,
  key: string,
  fallback: number,
  problems: string[],
): number {
  const raw = input[key]
  if (raw === undefined || raw === null) return fallback
  if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw < 1) {
    problems.push(key + '：应为正整数，收到 ' + received(raw))
    return fallback
  }
  return raw
}

/** 字符串字段的读法（`trim`；`allowEmpty=false` 时空串记一条问题）。 */
function readString(
  input: Record<string, unknown>,
  key: string,
  fallback: string,
  problems: string[],
  options: { allowEmpty?: boolean; secret?: boolean } = {},
): string {
  const raw = input[key]
  if (raw === undefined || raw === null) return fallback
  if (typeof raw !== 'string') {
    // 凭据类字段（`app_secret`）只报类型不报值：填错类型的值同样不能进日志
    const echo = options.secret === true ? receivedType(raw) : received(raw)
    problems.push(key + '：应为字符串，收到 ' + echo)
    return fallback
  }
  const value = raw.trim()
  if (options.allowEmpty !== true && value === '') {
    problems.push(key + '：不能是空字符串')
    return fallback
  }
  return value
}

/** 布尔字段的读法。 */
function readBoolean(
  input: Record<string, unknown>,
  key: string,
  fallback: boolean,
  problems: string[],
): boolean {
  const raw = input[key]
  if (raw === undefined || raw === null) return fallback
  if (typeof raw !== 'boolean') {
    problems.push(key + '：应为 true / false，收到 ' + received(raw))
    return fallback
  }
  return raw
}

/** `rolePreset`：普通对象、键值都是非空字符串（角色名与 preset id）。 */
function readRolePreset(input: Record<string, unknown>, problems: string[]): Record<string, string> {
  const raw = input.rolePreset
  if (raw === undefined || raw === null) return { ...DEFAULT_ROLE_PRESET }
  if (!isPlainObject(raw)) {
    problems.push('rolePreset：应为「角色 → preset」映射对象，收到 ' + received(raw))
    return { ...DEFAULT_ROLE_PRESET }
  }
  const resolved: Record<string, string> = {}
  for (const [rawRole, rawPreset] of Object.entries(raw)) {
    const role = rawRole.trim()
    if (role === '') {
      problems.push('rolePreset：角色名不能是空字符串')
      continue
    }
    if (typeof rawPreset !== 'string' || rawPreset.trim() === '') {
      problems.push(
        'rolePreset.' + role + '：应为非空 preset id（字符串），收到 ' + received(rawPreset),
      )
      continue
    }
    resolved[role] = rawPreset.trim()
  }
  return resolved
}

/** `im` 段：缺省 / `null` 取默认值；`enabled=true` 时凭据与群列表必需。 */
function readIm(input: Record<string, unknown>, problems: string[]): ResolvedImConfig {
  const raw = input.im
  const fallback: ResolvedImConfig = {
    enabled: false,
    appId: '',
    appSecret: '',
    allowedChatIds: [],
    pollIntervalMs: DEFAULT_IM_POLL_INTERVAL_MS,
    maxCards: DEFAULT_IM_MAX_CARDS,
    docFolderToken: '',
  }
  if (raw === undefined || raw === null) return fallback
  if (!isPlainObject(raw)) {
    problems.push('im：应为对象（enabled / app_id / app_secret / allowed_chat_ids / poll_interval / max_cards / doc_folder_token），收到 ' + received(raw))
    return fallback
  }
  // 每个字段统一加 `im.` 前缀后并入同一份问题清单（先收本地，再整体加前缀）
  const local: string[] = []
  const enabled = readBoolean(raw, 'enabled', false, local)
  const appId = readString(raw, 'app_id', '', local, { allowEmpty: true })
  // app_secret 是凭据：报错只报类型，不回显值（见 receivedType）
  const appSecret = readString(raw, 'app_secret', '', local, { allowEmpty: true, secret: true })
  const pollIntervalMs = readDuration(raw, 'poll_interval', DEFAULT_IM_POLL_INTERVAL_MS, local, {
    min: MIN_TICK_INTERVAL_MS,
  })
  const maxCards = readPositiveInteger(raw, 'max_cards', DEFAULT_IM_MAX_CARDS, local)
  const docFolderToken = readString(raw, 'doc_folder_token', '', local, { allowEmpty: true })
  const allowedChatIds: string[] = []
  const rawChats = raw.allowed_chat_ids
  if (rawChats !== undefined && rawChats !== null) {
    if (!Array.isArray(rawChats)) {
      local.push('allowed_chat_ids：应为字符串数组，收到 ' + received(rawChats))
    } else {
      rawChats.forEach((item, index) => {
        if (typeof item !== 'string' || item.trim() === '') {
          local.push('allowed_chat_ids[' + index + ']：应为非空字符串，收到 ' + received(item))
          return
        }
        allowedChatIds.push(item.trim())
      })
    }
  }
  for (const problem of local) problems.push('im.' + problem)
  if (enabled) {
    if (appId === '') problems.push('im.app_id：im.enabled=true 时必填（飞书应用的 app_id）')
    else if (!FEISHU_APP_ID_PATTERN.test(appId)) {
      problems.push(
        'im.app_id：应是 cli_ 开头加 16 位十六进制（与飞书 SDK 长连接校验同一口径），收到 ' + received(appId),
      )
    }
    if (appSecret === '') problems.push('im.app_secret：im.enabled=true 时必填（飞书应用的 app_secret）')
    if (allowedChatIds.length === 0) {
      problems.push('im.allowed_chat_ids：im.enabled=true 时至少要有一个群 id（第一项是发卡群）')
    }
  }
  return { enabled, appId, appSecret, allowedChatIds, pollIntervalMs, maxCards, docFolderToken }
}

/** 认领的配置键清单（未知键报错用；`im` 段单列）。 */
export const DEV_COMPANY_CONFIG_KEYS: readonly string[] = [
  'rolePreset',
  'lease_ttl',
  'max_attempts',
  'files_dir',
  'store_path',
  'tick_interval',
  'workspace_root',
  'im',
]

/** `im` 段认领的键。 */
export const IM_CONFIG_KEYS: readonly string[] = [
  'enabled',
  'app_id',
  'app_secret',
  'allowed_chat_ids',
  'poll_interval',
  'max_cards',
  'doc_folder_token',
]

/**
 * 解析 `dev-domain` 的 patch 配置：填默认值 + 字段校验，**唯一**的配置出口。
 *
 * @param raw 宿主交给 `apply(ctx, config)` 的原始配置；缺省（`undefined` / `null`）按「全默认」处理。
 * @param base 工作区根的解析结果（`files_dir` / `store_path` 的相对路径相对它）；缺省 `process.cwd()`。
 * @returns 已填默认值、已换算单位的运行期配置。
 * @throws DevCompanyConfigError 任一处校验不过（`problems` 逐条可读）；调用方决定怎么降级。
 */
export function parseDevCompanyConfig(raw: unknown, base?: string): ResolvedDevCompanyConfig {
  const problems: string[] = []
  if (raw !== undefined && raw !== null && !isPlainObject(raw)) {
    throw new DevCompanyConfigError([
      'config：应为对象（dev-domain 那一行的 config），收到 ' + receivedType(raw),
    ])
  }
  const input: Record<string, unknown> = (raw ?? {}) as Record<string, unknown>
  for (const key of Object.keys(input)) {
    if (!DEV_COMPANY_CONFIG_KEYS.includes(key)) {
      problems.push('未知配置键 ' + JSON.stringify(key) + '（认领：' + DEV_COMPANY_CONFIG_KEYS.join(' / ') + '）')
    }
  }
  if (isPlainObject(input.im)) {
    for (const key of Object.keys(input.im)) {
      if (!IM_CONFIG_KEYS.includes(key)) {
        problems.push('未知配置键 ' + JSON.stringify('im.' + key) + '（认领：im.' + IM_CONFIG_KEYS.join(' / im.') + '）')
      }
    }
  }

  const rolePreset = readRolePreset(input, problems)
  const leaseTtlMs = readDuration(input, 'lease_ttl', DEFAULT_LEASE_TTL_MS, problems, {
    min: 1,
    max: MAX_LEASE_TTL_MS,
  })
  const maxAttempts = readPositiveInteger(input, 'max_attempts', DEFAULT_MAX_ATTEMPTS, problems)
  const tickIntervalMs = readDuration(input, 'tick_interval', DEFAULT_TICK_INTERVAL_MS, problems, {
    min: MIN_TICK_INTERVAL_MS,
  })
  const filesDirRaw = readString(input, 'files_dir', DEFAULT_FILES_DIR, problems)
  const storePathRaw = readString(input, 'store_path', DEFAULT_STORE_PATH, problems)
  const workspaceRootRaw = readString(input, 'workspace_root', '', problems, { allowEmpty: true })
  const im = readIm(input, problems)

  if (problems.length > 0) throw new DevCompanyConfigError(problems)

  // 工作区根：显式 `workspace_root` 覆盖 base；`files_dir` / `store_path` 的相对路径都相对它
  const fallbackBase = base ?? process.cwd()
  const root = workspaceRootRaw === '' ? fallbackBase : resolveUnder(fallbackBase, workspaceRootRaw)
  const storePath = storePathRaw === ':memory:' ? ':memory:' : resolveUnder(root, storePathRaw)
  return {
    rolePreset,
    leaseTtlMs,
    maxAttempts,
    filesDir: resolveUnder(root, filesDirRaw),
    storePath,
    tickIntervalMs,
    workspaceRoot: root,
    im,
  }
}

/**
 * 相对路径按 `base` 解析，绝对路径原样返回。
 *
 * 用 `node:path` 的 `resolve`：`..` 段会被归一化掉（`data/../files` → `<base>/files`），
 * 尾部斜杠与重复分隔符也一并归一——自己拼字符串会把 `..` 原样带进落盘路径。
 */
function resolveUnder(base: string, target: string): string {
  return resolvePath(base, target)
}

