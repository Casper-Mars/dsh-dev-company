/**
 * 会话确保层（方案 §2.1）：投递前保证「项目 × 角色」会话存在。
 *
 * 与 kit 的 `ensureSession`（`kit/src/session.ts`）同一套三步判定，顺序写死：
 *
 *   1. `agents.get(id)` 命中（live）→ 直接复用，不调 stat / resume / create；
 *   2. `sessionPersistence.stat(id)` 命中（已持久化）→ `resume` 恢复；preset 以 header 的
 *      `agentPreset` 为准（缺失或解析失败只 warn，**不挂 preset 继续 resume**）；cwd / meta 一律
 *      以 header 为准，不覆盖；
 *   3. 都不存在 → `create`：`sessionId=id`、`meta={ cwd, agentPreset }`、`setup` 里 mount preset。
 *
 * 会话键 = `<project_id>--<preset_id>`（方案 §2.1）。分隔符必须走 `SESSION_ID_SEPARATOR`：宿主把会话 id
 * 当 per-record 存储的文件名用，`:` 会被判 not path-safe（kit issue #135 第 3 条），`--` 两端都安全。
 *
 * 口径（同 kit）：
 * - `cwd` 是工作区根（方案 §2.1：不按项目建子目录），由调用方注入；目录必须已存在，本层不创建目录；
 * - `create` / `resume` **都带** `agentOptions`（agentDefaultModel）：缺了模型会话回合只能空转；
 * - **纯逻辑 + 依赖注入**：本层不读 `ctx`，宿主服务走最小结构替身（`EnsureSessionDeps`），单测可 fake；
 *   真实服务接线归 dev09；
 * - **绝不抛错**：任一必需步骤失败 → `undefined` + warn，调用方降级（调度器按派发失败处理：清 lease 回
 *   queued，方案 §2.2）；
 * - 可选服务（sessionPersistence / agentPresets / agentDefaultModel）缺失只影响对应路径，不阻断别的路径；
 *   只有 `agents` 缺失 / 失败才必然放弃。
 *
 * 方案 §2.1 没有列 kit 的 workspaceRegistry / sessionTitle / permissionPresets 三个可选服务（方案只要求
 * 「三步」与 cwd = 工作区根），本层不接这三个，留作接线层的选择。
 */
import { statSync } from 'node:fs'

/** 日志前缀。 */
const TAG = '[dsh-dev-company/session]'

/** 会话 id 的两段分隔符（方案 §2.1：分隔符 `--`，不能用 `:`）。 */
export const SESSION_ID_SEPARATOR = '--'

/**
 * 拼会话 id：`<project_id><sep><preset_id>`（方案 §2.1）。
 *
 * 只对「两段都非空」做校验（为空抛 `TypeError`：调用方拿不到可用的会话号，不该继续往下走）。
 * **字符集本层不校验**：宿主把会话 id 当 per-record 存储的文件名（键要匹配 `^[a-zA-Z0-9_-]+$`），
 * 不合格的 id 由宿主在 create / stat 时拒（本层按降级处理：warn + `undefined`）。`project_id` 的格式
 * 约束在实体验证层（`product_project`），`preset` 来自配置（`rolePreset`）。
 */
export function composeSessionId(projectId: string, presetId: string): string {
  const project = projectId.trim()
  const preset = presetId.trim()
  if (project === '') throw new TypeError('projectId 不能为空')
  if (preset === '') throw new TypeError('presetId 不能为空')
  return project + SESSION_ID_SEPARATOR + preset
}

/** ensure 结局：live 复用 / resume 恢复 / create 新建。 */
export type EnsureOutcome = 'reuse' | 'resumed' | 'created'

/** 会话目标：项目 + 角色 preset（会话号由 `composeSessionId` 拼）。 */
export interface SessionTarget {
  readonly project_id: string
  readonly preset: string
}

/** agent 的最小结构替身（`id` 必填，`session` 供接线层设标题 / 权限）。 */
export interface EnsureAgent {
  readonly id: string
  readonly session?: unknown
}

/** `agentOptions` 的精简投影（provider / model / reasoningEffort，原样透传）。 */
export interface EnsureAgentOptions {
  provider?: string
  model?: string
  reasoningEffort?: string
}

/**
 * `AgentHandle` 的最小结构替身。
 *
 * **本层从不 dispose**：调度器只取 `handle.agent` 去投递，handle 原样交给调用方（接线层）持有到进程
 * 结束——会话是长活的，逐次派发就 dispose 会把下一个工单要用的会话关掉。真正的关闭时机归接线层。
 */
export interface EnsureAgentHandle {
  agent: EnsureAgent
  dispose(): Promise<void>
}

/** 新建会话选项（对齐宿主 `ctx.agents.create`）。 */
export interface EnsureCreateOptions {
  sessionId: string
  meta?: { cwd?: string; agentPreset?: string }
  agentOptions?: EnsureAgentOptions
  setup?: (agentCtx: unknown) => void | Promise<void>
}

/** 恢复会话选项（对齐宿主 `ctx.agents.resume`）。 */
export interface EnsureResumeOptions {
  resumeSessionId: string
  agentOptions?: EnsureAgentOptions
  setup?: (agentCtx: unknown) => void | Promise<void>
}

/** `ctx.agents` 的最小结构替身。 */
export interface EnsureAgentsLike {
  get(id: string): EnsureAgent | undefined | null
  create(options: EnsureCreateOptions): Promise<EnsureAgentHandle>
  resume(options: EnsureResumeOptions): Promise<EnsureAgentHandle>
}

/** 会话 header 的投影（resume 用 `agentPreset` 决定挂哪个 preset）。 */
export interface EnsureSessionHeader {
  cwd?: string
  agentPreset?: string
}

/** `ctx.sessionPersistence` 的最小结构替身（ensure 只需 `stat`）。 */
export interface EnsureSessionPersistenceLike {
  stat(id: string): Promise<{ header?: EnsureSessionHeader } | undefined | null>
}

/** `ctx.agentPresets` 的最小结构替身。 */
export interface EnsureAgentPreset {
  readonly id: string
}

export interface EnsureAgentPresetsLike {
  resolve(id?: string): EnsureAgentPreset | Promise<EnsureAgentPreset>
  mount(agentCtx: unknown, id: string): void | Promise<void>
}

/** `ctx.agentDefaultModel` 的最小结构替身。 */
export interface EnsureAgentDefaultModelLike {
  currentSelection(): EnsureAgentOptions | Promise<EnsureAgentOptions>
}

/** ensure 依赖的可注入面；只有 `agents` 与 `cwd` 必需。 */
export interface EnsureSessionDeps {
  /** 活跃 agent 注册表（`ctx.agents`）。 */
  agents: EnsureAgentsLike
  /** 会话持久化（缺失 → 判不了 live 之外的状态，除 live 复用外一律放弃）。 */
  sessionPersistence?: EnsureSessionPersistenceLike
  /** preset registry（缺失 → 挂不上 preset：create 放弃、resume 不挂 preset 继续）。 */
  agentPresets?: EnsureAgentPresetsLike
  /** 默认模型选择（缺失不传 `agentOptions`）。 */
  agentDefaultModel?: EnsureAgentDefaultModelLike
  /** 新建会话的 cwd：工作区根（方案 §2.1：cwd 是工作区根目录本身，不按项目建子目录）。 */
  cwd: string
  /** 目录探测：路径存在且是目录返回 `true`（单测注入，生产用 `node:fs` 的 `statSync`）。 */
  isDirectory?: (path: string) => boolean
  /** info 日志（成功路径）。 */
  info?: (message: string) => void
  /** warn 日志（所有降级路径都会调用；缺省 `console.warn`）。 */
  warn?: (message: string) => void
}

/** ensure 结果：结局 + agent；`handle` 仅 resumed / created 返回，由调用方持有到进程结束（本层不 dispose）。 */
export interface EnsureSessionResult {
  /** 本次 ensure 的会话号（`<project_id>--<preset>`），调用方拿它做日志 / 汇报。 */
  readonly sessionId: string
  readonly outcome: EnsureOutcome
  readonly agent: EnsureAgent
  readonly handle?: EnsureAgentHandle
}

/**
 * 确保目标会话就绪（纯逻辑，可注入依赖）。
 *
 * @param target 项目 + preset（会话号由 `composeSessionId` 拼）。
 * @param deps 可注入依赖。
 * @returns 命中 / 新建成功返回结果；任一必需步骤失败返回 `undefined`，**绝不抛错**。
 */
export async function ensureSession(
  target: SessionTarget,
  deps: EnsureSessionDeps,
): Promise<EnsureSessionResult | undefined> {
  const warn = deps.warn ?? ((message: string): void => console.warn(message))
  const info = deps.info ?? ((): void => {})

  let sessionId: string
  try {
    sessionId = composeSessionId(target.project_id, target.preset)
  } catch (error) {
    warn(TAG + ' 警告：会话号拼不出来，放弃本次 ensure：' + messageOf(error))
    return undefined
  }
  const requestedPreset = target.preset.trim()

  // 1) live 命中 → 直接复用（不调 stat / resume / create）。
  let live: EnsureAgent | undefined | null
  try {
    live = deps.agents.get(sessionId)
  } catch (error) {
    warn(TAG + ' 警告：agents.get 失败，放弃本次 ensure（session=' + sessionId + '）：' + messageOf(error))
    return undefined
  }
  if (live !== undefined && live !== null) {
    info(TAG + ' 会话已 live，直接复用：' + sessionId)
    return { sessionId, outcome: 'reuse', agent: live }
  }

  // 2) 已持久化 → resume。cwd / meta 以 header 为准，不覆盖。
  if (deps.sessionPersistence === undefined) {
    warn(
      TAG +
        ' 警告：sessionPersistence 服务缺失，判不了会话是否已持久化，放弃本次 ensure（session=' +
        sessionId +
        '）',
    )
    return undefined
  }
  let stat: { header?: EnsureSessionHeader } | undefined | null
  try {
    stat = await deps.sessionPersistence.stat(sessionId)
  } catch (error) {
    warn(
      TAG +
        ' 警告：sessionPersistence.stat 失败，放弃本次 ensure（session=' +
        sessionId +
        '）：' +
        messageOf(error),
    )
    return undefined
  }
  if (stat !== undefined && stat !== null) {
    const header = stat.header ?? {}
    // resume 以 header 为准：header 记录了 preset 就用它（历史事实），没记录才退回本次请求的 preset
    const headerPreset =
      typeof header.agentPreset === 'string' && header.agentPreset.trim() !== ''
        ? header.agentPreset.trim()
        : undefined
    const resumePreset = headerPreset ?? requestedPreset
    // resume 解析失败只 warn，不挂 preset 继续恢复：为一个找不到的 preset 放弃投递，
    // 等于把已存在的会话永久拉黑。
    const preset = await resolvePreset(deps.agentPresets, resumePreset, sessionId, warn, 'resume')
    const agentOptions = await resolveAgentOptions(deps.agentDefaultModel, sessionId, warn, 'resume')
    try {
      const handle = await deps.agents.resume({
        resumeSessionId: sessionId,
        ...(agentOptions === undefined ? {} : { agentOptions }),
        ...(preset === undefined ? {} : { setup: mountSetup(deps.agentPresets, preset.id) }),
      })
      info(
        TAG +
          ' 会话已持久化，resume 恢复：' +
          sessionId +
          '（cwd=' +
          (header.cwd ?? '未记录') +
          '）',
      )
      return { sessionId, outcome: 'resumed', agent: handle.agent, handle }
    } catch (error) {
      warn(TAG + ' 警告：resume 失败，放弃本次 ensure（session=' + sessionId + '）：' + messageOf(error))
      return undefined
    }
  }

  // 3) 都不存在 → create 新建。
  const preset = await resolvePreset(deps.agentPresets, requestedPreset, sessionId, warn, 'create')
  if (preset === undefined) return undefined

  const cwd = deps.cwd.trim()
  const isDirectory = deps.isDirectory ?? defaultIsDirectory
  let usable = false
  try {
    usable = cwd !== '' && isDirectory(cwd)
  } catch (error) {
    warn(
      TAG +
        ' 警告：无法确认工作目录 ' +
        cwd +
        ' 是否存在或是否为目录，放弃本次 ensure（session=' +
        sessionId +
        '）：' +
        messageOf(error),
    )
    return undefined
  }
  if (!usable) {
    // 工作区根理应已存在；本层不自动创建目录，免得在没预期的地方落地空目录树。
    warn(
      TAG +
        ' 警告：工作目录 ' +
        (cwd === '' ? '（空）' : cwd) +
        ' 不存在或不是目录，放弃本次 ensure（session=' +
        sessionId +
        '）；请检查工作区根配置（本层不创建目录）',
    )
    return undefined
  }

  const agentOptions = await resolveAgentOptions(deps.agentDefaultModel, sessionId, warn, 'create')
  let handle: EnsureAgentHandle
  try {
    handle = await deps.agents.create({
      sessionId,
      meta: { cwd, agentPreset: preset.id },
      ...(agentOptions === undefined ? {} : { agentOptions }),
      setup: mountSetup(deps.agentPresets, preset.id),
    })
  } catch (error) {
    warn(
      TAG +
        ' 警告：create 失败，放弃本次 ensure（session=' +
        sessionId +
        ', cwd=' +
        cwd +
        '）：' +
        messageOf(error),
    )
    return undefined
  }

  info(TAG + ' 会话已新建：' + sessionId + '（cwd=' + cwd + ', preset=' + preset.id + '）')
  return { sessionId, outcome: 'created', agent: handle.agent, handle }
}

/** 默认目录探测：存在且是目录才算可用（不创建、不写盘）。 */
function defaultIsDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

/** `setup` 回调：建 / 恢复会话时把 preset 挂到会话上下文上（create / resume 共用同一份）。 */
function mountSetup(
  presets: EnsureAgentPresetsLike | undefined,
  presetId: string,
): (agentCtx: unknown) => Promise<void> {
  return async (agentCtx: unknown): Promise<void> => {
    await presets?.mount(agentCtx, presetId)
  }
}

/** 解析要挂载的 preset；`mode` 决定失败语义（create 放弃 / resume 不挂 preset 继续）。 */
async function resolvePreset(
  presets: EnsureAgentPresetsLike | undefined,
  requestedId: string | undefined,
  sessionId: string,
  warn: (message: string) => void,
  mode: 'create' | 'resume',
): Promise<EnsureAgentPreset | undefined> {
  const label = requestedId === undefined || requestedId === '' ? '默认 preset' : requestedId
  if (presets === undefined) {
    warn(
      mode === 'resume'
        ? TAG + ' 警告：agentPresets 服务缺失，resume 不挂 preset 继续恢复（preset=' + label + ', session=' + sessionId + '）'
        : TAG + ' 警告：agentPresets 服务缺失，挂不上 preset，放弃本次 ensure（session=' + sessionId + '）',
    )
    return undefined
  }
  try {
    const preset = requestedId === undefined ? await presets.resolve() : await presets.resolve(requestedId)
    if (
      preset === undefined ||
      preset === null ||
      typeof preset.id !== 'string' ||
      preset.id.trim() === ''
    ) {
      warn(
        mode === 'resume'
          ? TAG + ' 警告：preset ' + label + ' 未解析出有效结果，resume 不挂 preset 继续恢复（session=' + sessionId + '）'
          : TAG + ' 警告：agentPresets.resolve 未返回有效 preset，放弃本次 ensure（session=' + sessionId + '）',
      )
      return undefined
    }
    return preset
  } catch (error) {
    warn(
      mode === 'resume'
        ? TAG + ' 警告：preset ' + label + ' 解析失败，resume 不挂 preset 继续恢复（session=' + sessionId + '）：' + messageOf(error)
        : TAG + ' 警告：agentPresets.resolve 失败，放弃本次 ensure（session=' + sessionId + '）：' + messageOf(error),
    )
    return undefined
  }
}

/**
 * 默认模型选择（agentDefaultModel）→ `agentOptions`。
 *
 * create / resume 必须用同一份：宿主 agent-loop 用 `options.agentOptions ?? {}` 建 agent，
 * 缺模型时回合只能空转（没有 request / header）。服务缺失或读失败返回 `undefined`
 * （不传 `agentOptions`，run 由宿主按它的缺省走）。
 */
async function resolveAgentOptions(
  service: EnsureAgentDefaultModelLike | undefined,
  sessionId: string,
  warn: (message: string) => void,
  mode: 'create' | 'resume',
): Promise<EnsureAgentOptions | undefined> {
  if (service === undefined) return undefined
  let selection: EnsureAgentOptions | undefined
  try {
    selection = await service.currentSelection()
  } catch (error) {
    warn(
      TAG +
        ' 警告：读取默认模型失败，本次 ' +
        mode +
        ' 不带 agentOptions（session=' +
        sessionId +
        '）：' +
        messageOf(error),
    )
    return undefined
  }
  if (selection === undefined || selection === null) return undefined
  const options: EnsureAgentOptions = {}
  if (typeof selection.provider === 'string' && selection.provider !== '') {
    options.provider = selection.provider
  }
  if (typeof selection.model === 'string' && selection.model !== '') {
    options.model = selection.model
  }
  if (typeof selection.reasoningEffort === 'string' && selection.reasoningEffort !== '') {
    options.reasoningEffort = selection.reasoningEffort
  }
  return options.provider === undefined &&
    options.model === undefined &&
    options.reasoningEffort === undefined
    ? undefined
    : options
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
