/**
 * 六个工单工具的 **agent 工具面**（`ctx.tools` 注册用的工具定义）。
 *
 * 为什么必须有这一层：派发文本只放工单事实（不含工具名）、persona 与 Skill 里也没有工具名——
 * agent 拿不到工具就交不了活，工单会停在 `working` 一直续租（回收分支轮不到，也不报警）。
 * 接线层（`src/wiring.ts`）在装配时把这六个定义注册进 `ctx.tools`，**execute 走的是同一个
 * `runtime`**（写操作排同一条串行队列，认领 / 续租 / 回收都在那条队列上；不直调
 * `src/tools/workitem-tools.ts` 的同步原语绕过队列）。
 *
 * 三个口径：
 * - **入参校验只有一份**：`parameters` 只声明形状（给模型看的 JSON Schema），真正的领域校验仍在
 *   工具层（`WorkitemError`：`code` + `field` + 中文消息）——工具面不重复写一遍校验，也不把错误
 *   吞成笼统失败；
 * - **错误形状可读**：工具层抛的 `WorkitemError` 折成 `[<code>] <message>（字段 <field>）` 的 Error，
 *   模型能看出是哪一步、哪个字段不对（与同仓既有工具面的 `[code] message` 同口径）；
 * - **`from` 取调用方**（方案 §6）：agent 建工单的 `from` 是 `agent:<会话 id>`（`exec.agent.id`），
 *   经 AsyncLocalStorage 传进 runtime 的 `from` 解析器；没有 agent 身份时回落接线层配置的默认身份。
 *
 * **为什么不 import `@deepseek-ai/dsh-tools` 的 `defineTool`**：那份类型会连带把
 * `@deepseek-ai/dsh-session` 的 `TypertResourceMap` 声明拉进 Host 程序的类型图，官方 Typert 生成器
 * 在分析 Host face 时直接失败（`merged interface TypertResourceMap contains a declaration outside this
 * face`）。工具定义就是一个**结构化对象**（`{ name, description, parameters, output: { schema, render },
 * execute }`，见 dsh-tools 的 `ToolDefinition` 契约），`ctx.tools.register` 只校验 `output.schema`
 * 是受支持的 JSON Schema 子集——这里手工写全，形状与 `defineTool({...})` 编出来的逐字段一致
 * （`parameters` = `{ type: 'object', properties, required? }`，`output.schema` = 开放对象 / 对象数组）。
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import { ProductProjectError } from '../domain/product-project.js'
import { WorkitemError } from '../domain/workitem.js'
import type { WorkitemRuntime } from '../runtime/workitem-runtime.js'
import type {
  ProjectCloseArgs,
  ProductCreateArgs,
  ProjectCreateArgs,
  ProjectListArgs,
  ProductProjectTools,
} from './product-project-tools.js'
import type {
  WorkitemCancelArgs,
  WorkitemCreateArgs,
  WorkitemGetArgs,
  WorkitemListArgs,
  WorkitemSubmitArgs,
  WorkitemUpdateArgs,
} from './workitem-tools.js'

/** 六个工具名（注册与断言共用这一份）。 */
export const WORKITEM_TOOL_NAMES = [
  'workitem_create',
  'workitem_list',
  'workitem_get',
  'workitem_update',
  'workitem_submit',
  'workitem_cancel',
] as const

/** 五个产品 / 项目工具名（注册与断言共用这一份）。 */
export const PRODUCT_PROJECT_TOOL_NAMES = [
  'product_create',
  'product_list',
  'project_create',
  'project_list',
  'project_close',
] as const

/** agent 身份前缀（`workitem_create` 的 `from` 用）。 */
export const AGENT_ACTOR_PREFIX = 'agent:'

/** 当前工具调用里的调用方身份（`from`）；不在工具调用里时是 `undefined`。 */
const actorStorage = new AsyncLocalStorage<string>()

/** 读当前这次调用的调用方身份（接线层把它接给 runtime 的 `from` 解析器）。 */
export function currentToolActor(): string | undefined {
  const actor = actorStorage.getStore()
  return actor === undefined || actor === '' ? undefined : actor
}

/** 一条模型可见内容的文本块（`ContentBlock` 的文本形态）。 */
export interface ToolTextBlock {
  readonly type: 'text'
  readonly text: string
}

/** 工具执行上下文里本层用得到的部分：`agent`（`from` 的调用方身份）与 `signal`（调用方取消）。 */
export interface ToolExecLike {
  readonly agent?: { readonly id?: string }
  /**
   * 调用方取消信号（dsh-tools 契约：`execute` 必须 observe / forward `exec.signal`）。
   * 只声明本层用得到的两个成员，真 `AbortSignal` 结构兼容。
   */
  readonly signal?: { readonly aborted?: boolean; throwIfAborted?: () => void }
}

/**
 * 工具定义（与 `@deepseek-ai/dsh-tools` 的 `ToolDefinition` 结构兼容的那几个字段）。
 *
 * 只声明用得到的部分：`name` / `description` / `parameters`（模型可见）与 `output`（规范值 + 渲染）
 * 与 `execute`（宿主侧）。类型不 import dsh-tools（见文件头最后一段）。
 */
export interface AgentToolDefinition {
  readonly name: string
  readonly description: string
  /** 给模型看的 JSON Schema（隐含开放对象根：`{ type: 'object', properties, required? }`）。 */
  readonly parameters: Record<string, unknown>
  readonly output: {
    readonly schema: Record<string, unknown>
    render(args: unknown, value: unknown): ToolTextBlock[]
  }
  execute(args: unknown, exec: ToolExecLike): Promise<unknown>
}

/** 工单的规范输出 schema：工单行（对象，字段多，按开放对象声明）。 */
const workitemOutputSchema = { type: 'object', additionalProperties: true } as const

/** 工单列表的规范输出 schema。 */
const workitemListOutputSchema = {
  type: 'array',
  items: { type: 'object', additionalProperties: true },
} as const

/** 规范值 → 模型可见文本：缩进 JSON（读工具与写工具共用；空值也能看出结果）。 */
function renderValue(_args: unknown, value: unknown): ToolTextBlock[] {
  let text: string
  try {
    text = JSON.stringify(value, null, 2) ?? String(value)
  } catch {
    text = String(value)
  }
  return [{ type: 'text', text }]
}

/**
 * 无损 JSON 值 / JSON 对象（与工具面 `output.schema` 推断出的类型同构：本包没有直接依赖
 * `@deepseek-ai/dsh-util-values`，就在本地按结构写一份，赋值时结构比对通过）。
 */
type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue }
type JsonObject = { [key: string]: JsonValue }

/**
 * 工单行是封闭接口（`interface WorkItem`，没有索引签名），跨工具边界的规范值按 JSON 对象交出去。
 * 这一处转换是有意的：工具面只要求「可无损 JSON 化的值」，不重复声明一套字段。
 */
function asJsonObject(value: unknown): JsonObject {
  return value as JsonObject
}

/** 工单列表同理：一组 JSON 对象。 */
function asJsonObjectArray(value: unknown): JsonObject[] {
  return value as JsonObject[]
}

/** 工具层错误 → 可读 Error（保留 code 与 field，模型才判得出下一步；非领域错误原样抛）。 */
function toReadableError(error: unknown): Error {
  if (error instanceof WorkitemError || error instanceof ProductProjectError) {
    const field = error.field === undefined || error.field === '' ? '' : '（字段 ' + error.field + '）'
    return new Error('[' + error.code + '] ' + error.message + field)
  }
  return error instanceof Error ? error : new Error(String(error))
}

/** 调用方身份：有 agent 就是 `agent:<会话 id>`，没有就是 `undefined`（由 runtime 的 `from` 回落）。 */
function actorOf(exec: ToolExecLike | undefined): string | undefined {
  const id = exec?.agent?.id
  return typeof id === 'string' && id !== '' ? AGENT_ACTOR_PREFIX + id : undefined
}

/**
 * 观察调用方的取消信号（dsh-tools 契约要求 `execute` observe / forward `exec.signal`）。
 *
 * 在动手之前查：已经取消就别再进 runtime（写操作是同步事务，一旦开局就撤不回来）。真 `AbortSignal`
 * 有 `throwIfAborted()`（抛它的 `reason`）；没有该方法的结构替身按 `aborted` 判。
 */
function throwIfAborted(exec: ToolExecLike | undefined, tool: string): void {
  const signal = exec?.signal
  if (signal === undefined) return
  if (typeof signal.throwIfAborted === 'function') {
    signal.throwIfAborted()
    return
  }
  if (signal.aborted === true) {
    throw new Error('[aborted] ' + tool + ' 已被调用方取消（exec.signal 已触发）')
  }
}

/**
 * 参数根必须是普通对象（dsh-tools 的流水线会给解析过的模型实参，但本层的工具定义是手写的、
 * 没走 `defineTool` 那层参数校验）——`null` / 数组 / 字符串先在这里拦，别让它变成裸 `TypeError`。
 *
 * @returns 同一个对象（已窄化，字段校验仍交给工具层的领域校验）。
 */
function requireArgsObject(args: unknown, tool: string): Record<string, unknown> {
  if (typeof args === 'object' && args !== null && !Array.isArray(args)) {
    return args as Record<string, unknown>
  }
  const received = args === null ? 'null' : Array.isArray(args) ? 'array' : typeof args
  throw new Error(
    '[invalid_argument] ' + tool + ' 的参数必须是对象（收到 ' + received + '）（字段 args）',
  )
}

/** 建工单工具依赖：只用 runtime 一个门面（写排同一条队列、读透传）。 */
export interface WorkitemToolFaceOptions {
  /** 接线栈唯一那个 runtime（`triggeredRuntime` 也一样：写落库后还要触发派发）。 */
  runtime: WorkitemRuntime
}

/**
 * 建六个 agent 工具定义（`workitem_create / list / get / update / submit / cancel`）。
 *
 * 每个工具的 `execute` 都只调注入的 runtime：写（create / update / submit / cancel）走异步方法
 * （排串行队列 + 事务），读（list / get）走同步透传。`create` 会把调用方身份带进 `from`。
 *
 * @param options 见 {@link WorkitemToolFaceOptions}。
 * @returns 六个工具定义（顺序同 {@link WORKITEM_TOOL_NAMES}）。
 */
export function createWorkitemToolDefinitions(
  options: WorkitemToolFaceOptions,
): AgentToolDefinition[] {
  const { runtime } = options

  const text = (description: string): Record<string, unknown> => ({ type: 'string', description })
  const bool = (description: string): Record<string, unknown> => ({ type: 'boolean', description })
  const int = (description: string): Record<string, unknown> => ({ type: 'integer', description })
  const stringArray = (description: string): Record<string, unknown> => ({
    type: 'array',
    items: { type: 'string' },
    description,
  })
  const fileArray = (description: string): Record<string, unknown> => ({
    type: 'array',
    items: { type: 'object', additionalProperties: true },
    description,
  })

  return [
    {
      name: 'workitem_create',
      description:
        '新建一张工单（落 queued，随后由调度器派发；to 是承接角色时按配置映射到 preset 会话，' +
        'to = human 留在收件箱不派发）。from 自动取调用方（本工具为 agent:<会话 id>）。' +
        'blocked_by 只能指向同一项目的工单且必须无环；requires_review 缺省 true。',
      parameters: {
        type: 'object',
        properties: {
          project_id: text('所属项目编号'),
          title: text('工单标题'),
          input_content: text('交接内容（Markdown）'),
          to: text('承接方：角色名、human 或 human:<id>'),
          requires_review: bool('是否需要人审（缺省 true）'),
          blocked_by: stringArray('前置依赖的工单编号'),
          inputs: fileArray('输入文件元数据列表（{ id, title, kind, path }）'),
        },
        required: ['project_id', 'title', 'input_content', 'to'],
      },
      output: { schema: workitemOutputSchema, render: renderValue },
      async execute(args, exec) {
        const actor = actorOf(exec)
        try {
          throwIfAborted(exec, 'workitem_create')
          const input = requireArgsObject(args, 'workitem_create') as unknown as WorkitemCreateArgs
          const create = (): Promise<JsonObject> =>
            runtime.workitem_create(input).then(asJsonObject)
          // 调用方身份走 AsyncLocalStorage：runtime 的 from 解析器读它（不把 from 塞进入参）
          return await (actor === undefined ? create() : actorStorage.run(actor, create))
        } catch (error) {
          throw toReadableError(error)
        }
      },
    },
    {
      name: 'workitem_list',
      description:
        '列订单：必须带 project_id（限定在单个项目内，避免跨项目拉取污染上下文）；' +
        '按创建时间 FIFO，可按 state / to 过滤，limit 是正整数上限。',
      parameters: {
        type: 'object',
        properties: {
          project_id: text('所属项目编号（必传）'),
          state: text('只看这个状态：queued / working / in_review / done / failed / cancelled'),
          to: text('只看这个承接方的工单'),
          limit: int('最多返回多少条（正整数）'),
        },
        required: ['project_id'],
      },
      output: { schema: workitemListOutputSchema, render: renderValue },
      async execute(args, exec) {
        try {
          throwIfAborted(exec, 'workitem_list')
          const input = requireArgsObject(args, 'workitem_list') as unknown as WorkitemListArgs
          const projectId = typeof input.project_id === 'string' ? input.project_id.trim() : ''
          if (projectId === '') {
            throw new WorkitemError(
              'invalid_argument',
              'workitem_list 需要 project_id：必须限定在单个项目内查询，避免跨项目拉取污染上下文',
              'project_id',
            )
          }
          return asJsonObjectArray(runtime.workitem_list({ ...input, project_id: projectId }))
        } catch (error) {
          throw toReadableError(error)
        }
      },
    },
    {
      name: 'workitem_get',
      description: '按编号读一张工单（含 state / lease_id / attempt / max_attempts / reason / 输入输出文件）。',
      parameters: {
        type: 'object',
        properties: { id: text('工单编号') },
        required: ['id'],
      },
      output: { schema: workitemOutputSchema, render: renderValue },
      async execute(args, exec) {
        try {
          throwIfAborted(exec, 'workitem_get')
          const input = requireArgsObject(args, 'workitem_get') as unknown as WorkitemGetArgs
          return asJsonObject(runtime.workitem_get(input))
        } catch (error) {
          throw toReadableError(error)
        }
      },
    },
    {
      name: 'workitem_update',
      description:
        '改工单字段（title / input_content / inputs / requires_review / blocked_by）。' +
        '允许 queued、working（非 human 承接必带当前 lease_id）或 in_review；' +
        '改 blocked_by 时 working 会退回 queued。',
      parameters: {
        type: 'object',
        properties: {
          id: text('工单编号'),
          lease_id: text('当前认领的 lease（working 的工单必带）'),
          title: text('新标题'),
          input_content: text('新的交接内容'),
          requires_review: bool('是否需要人审'),
          blocked_by: stringArray('新的前置依赖清单'),
          inputs: fileArray('新的输入文件元数据列表（{ id, title, kind, path }）'),
        },
        required: ['id'],
      },
      output: { schema: workitemOutputSchema, render: renderValue },
      async execute(args, exec) {
        try {
          throwIfAborted(exec, 'workitem_update')
          const input = requireArgsObject(args, 'workitem_update') as unknown as WorkitemUpdateArgs
          return asJsonObject(await runtime.workitem_update(input))
        } catch (error) {
          throw toReadableError(error)
        }
      },
    },
    {
      name: 'workitem_submit',
      description:
        '提交交付（output_content 必填，outputs 是输出文件元数据）。' +
        'agent 承接必须带当前 lease_id（对不上报 lease_lost）；requires_review=true 落 in_review，' +
        'false 直接 done。人承接（to = human）可不带 lease_id。' +
        '审核中（in_review）也可再次提交来更新交付内容：状态保持 in_review，无需 lease_id。',
      parameters: {
        type: 'object',
        properties: {
          id: text('工单编号'),
          lease_id: text('当前认领的 lease（agent 承接必带）'),
          output_content: text('交付内容（Markdown）'),
          outputs: fileArray('输出文件元数据列表（{ id, title, kind, path }）'),
        },
        required: ['id', 'output_content'],
      },
      output: { schema: workitemOutputSchema, render: renderValue },
      async execute(args, exec) {
        try {
          throwIfAborted(exec, 'workitem_submit')
          const input = requireArgsObject(args, 'workitem_submit') as unknown as WorkitemSubmitArgs
          return asJsonObject(await runtime.workitem_submit(input))
        } catch (error) {
          throw toReadableError(error)
        }
      },
    },
    {
      name: 'workitem_cancel',
      description: '取消一张工单（只允许 queued / working，落 cancelled；reason 可选）。',
      parameters: {
        type: 'object',
        properties: {
          id: text('工单编号'),
          reason: text('取消原因（可选）'),
        },
        required: ['id'],
      },
      output: { schema: workitemOutputSchema, render: renderValue },
      async execute(args, exec) {
        try {
          throwIfAborted(exec, 'workitem_cancel')
          const input = requireArgsObject(args, 'workitem_cancel') as unknown as WorkitemCancelArgs
          return asJsonObject(await runtime.workitem_cancel(input))
        } catch (error) {
          throw toReadableError(error)
        }
      },
    },
  ]
}

/** 产品 / 项目工具面的依赖：直接复用同步工具层（与 Web 数据通道同一套写入入口）。 */
export interface ProductProjectToolFaceOptions {
  tools: ProductProjectTools
}

/**
 * 建五个产品 / 项目 agent 工具定义（`product_create / product_list / project_create / project_list / project_close`）。
 *
 * 走与 Web 面板同一套同步工具（`createProductProjectTools`），不另开写事务；
 * 写工具返回落库后的行，列表工具返回对象数组；领域错误折成可读 Error。
 */
export function createProductProjectToolDefinitions(
  options: ProductProjectToolFaceOptions,
): AgentToolDefinition[] {
  const { tools } = options
  const text = (description: string): Record<string, unknown> => ({ type: 'string', description })
  const objectOutput = { schema: workitemOutputSchema, render: renderValue }
  const listOutput = { schema: workitemListOutputSchema, render: renderValue }
  return [
    {
      name: 'product_create',
      description:
        '创建一个产品（project 的容器）。product_id 必填且匹配 ^[A-Za-z][A-Za-z0-9_-]{0,31}$；' +
        'name / git_url 必填；已存在的 product_id 会报 conflict。',
      parameters: {
        type: 'object',
        properties: {
          product_id: text('产品编号（字母开头，字母 / 数字 / 下划线 / 连字符，最长 32）'),
          name: text('产品名称'),
          git_url: text('代码仓库地址'),
          description: text('产品描述（可选）'),
          license: text('许可证（可选）'),
        },
        required: ['product_id', 'name', 'git_url'],
      },
      output: objectOutput,
      async execute(args, exec) {
        try {
          throwIfAborted(exec, 'product_create')
          const input = requireArgsObject(args, 'product_create') as unknown as ProductCreateArgs
          return asJsonObject(tools.product_create(input))
        } catch (error) {
          throw toReadableError(error)
        }
      },
    },
    {
      name: 'product_list',
      description: '列出所有产品（按创建时间倒序）。',
      parameters: { type: 'object', properties: {} },
      output: listOutput,
      async execute(_args, exec) {
        try {
          throwIfAborted(exec, 'product_list')
          return asJsonObjectArray(tools.product_list())
        } catch (error) {
          throw toReadableError(error)
        }
      },
    },
    {
      name: 'project_create',
      description:
        '在指定产品下创建项目：product_id / name 必填，context_md 可选；' +
        'project_id 与 seq_no 由写入入口自动分配；产品不存在报 not_found。',
      parameters: {
        type: 'object',
        properties: {
          product_id: text('所属产品编号'),
          name: text('项目名称'),
          context_md: text('项目上下文（可选，Markdown）'),
        },
        required: ['product_id', 'name'],
      },
      output: objectOutput,
      async execute(args, exec) {
        try {
          throwIfAborted(exec, 'project_create')
          const input = requireArgsObject(args, 'project_create') as unknown as ProjectCreateArgs
          return asJsonObject(tools.project_create(input))
        } catch (error) {
          throw toReadableError(error)
        }
      },
    },
    {
      name: 'project_list',
      description: '列出项目（按创建时间倒序）；可按 product_id 与 status（open / closed）过滤。',
      parameters: {
        type: 'object',
        properties: {
          product_id: text('只看这个产品下的项目'),
          status: text('只看这个状态：open / closed'),
        },
      },
      output: listOutput,
      async execute(args, exec) {
        try {
          throwIfAborted(exec, 'project_list')
          const input = requireArgsObject(args, 'project_list') as unknown as ProjectListArgs
          return asJsonObjectArray(tools.project_list(input))
        } catch (error) {
          throw toReadableError(error)
        }
      },
    },
    {
      name: 'project_close',
      description: '关闭一个项目（open → closed；已关闭再关报 invalid_transition；不取消已有工单）。',
      parameters: {
        type: 'object',
        properties: { project_id: text('项目编号') },
        required: ['project_id'],
      },
      output: objectOutput,
      async execute(args, exec) {
        try {
          throwIfAborted(exec, 'project_close')
          const input = requireArgsObject(args, 'project_close') as unknown as ProjectCloseArgs
          return asJsonObject(tools.project_close(input))
        } catch (error) {
          throw toReadableError(error)
        }
      },
    },
  ]
}
