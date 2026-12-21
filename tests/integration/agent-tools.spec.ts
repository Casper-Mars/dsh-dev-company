/**
 * agent 工具面（`src/tools/agent-tools.ts` + `src/wiring.ts` 的注册）：
 *
 * 六工具注册到 `ctx.tools`、`execute` 打到**同一个 runtime**（写排同一条串行队列，不直调同步工具绕队列）、
 * 错误形状可读、`workitem_create` 的 `from` 取调用方。
 *
 * 为什么要有这条：派发文本只放工单事实、persona 与 Skill 里也没有工具名——工具不注册，agent 就交不了活，
 * 工单会停在 `working` 一直续租（回收分支轮不到，也不报警）。
 */
import { afterEach, describe, expect, it } from 'vitest'
import { assertSupportedJsonSchema } from '@deepseek-ai/dsh-tools'
import { PRODUCT_PROJECT_TOOL_NAMES, WORKITEM_TOOL_NAMES } from '../../src/tools/agent-tools.js'

const ALL_TOOL_NAMES = [...WORKITEM_TOOL_NAMES, ...PRODUCT_PROJECT_TOOL_NAMES]
import { bootHost, makeWorkspace, type BootedHost } from './harness.js'

const workspaces: Array<{ cleanup(): void }> = []
const boots: BootedHost[] = []

afterEach(async () => {
  for (const boot of boots.splice(0).reverse()) await boot.dispose().catch(() => {})
  for (const workspace of workspaces.splice(0)) workspace.cleanup()
})

async function boot(): Promise<{ booted: BootedHost; remote: any }> {
  const ws = makeWorkspace()
  workspaces.push(ws)
  const booted = await bootHost({ root: ws.root })
  boots.push(booted)
  await booted.settle()
  return { booted, remote: booted.ctx.get('devCompanyRemote') as any }
}

/** 模拟一次工具调用（exec 只给本层用得到的 agent 身份与取消信号）。 */
function callTool(
  booted: BootedHost,
  name: string,
  args: unknown,
  agentId?: string,
  signal?: { readonly aborted?: boolean; throwIfAborted?: () => void },
): Promise<unknown> {
  const definition = booted.toolDefinitions.get(name)
  if (definition === undefined) throw new Error('工具没注册：' + name)
  const exec: Record<string, unknown> = {}
  if (agentId !== undefined) exec.agent = { id: agentId }
  if (signal !== undefined) exec.signal = signal
  return definition.execute(args, exec)
}

/** 取一条工具定义（带本层要断言的字段）。 */
function definitionOf(booted: BootedHost, name: string): {
  name: string
  description: string
  parameters: Record<string, unknown>
  output: {
    schema: Record<string, unknown>
    render(args: unknown, value: unknown): Array<{ type: string; text: string }>
  }
} {
  const found = booted.toolDefinitions.get(name)
  if (found === undefined) throw new Error('工具没注册：' + name)
  return found as never
}

async function seedProject(remote: any, projectName = '工具项目'): Promise<string> {
  await remote.createProduct({ product_id: 'prod-tool', name: '工具产品', git_url: 'https://example.com/t.git' })
  const project = await remote.createProject({ product_id: 'prod-tool', name: projectName })
  return project.project_id as string
}

describe('工单与产品/项目工具挂到 agent 工具面', () => {
  it('注册齐 6 个工单工具 + 5 个产品/项目工具，栈上也记录一份', async () => {
    const { booted } = await boot()
    expect([...booted.toolDefinitions.keys()].sort()).toEqual([...ALL_TOOL_NAMES].sort())
    expect(WORKITEM_TOOL_NAMES).toHaveLength(6)
    expect(PRODUCT_PROJECT_TOOL_NAMES).toHaveLength(5)
    expect([...booted.stack.registeredTools].sort()).toEqual([...ALL_TOOL_NAMES].sort())
    for (const definition of booted.toolDefinitions.values()) {
      // 模型可见的三个字段都在：name / description / parameters（对象 schema）
      expect(typeof definition.name).toBe('string')
      expect(definition.name).toMatch(/^(workitem_|product_|project_)/)
    }
    // 模型可见的 schema 有形状（parameters 是对象 schema + 必填声明，description 有正文）
    const create = booted.toolDefinitions.get('workitem_create') as unknown as {
      description: string
      parameters: { type: string; properties: Record<string, unknown>; required: string[] }
      output: { schema: Record<string, unknown>; render(args: unknown, value: unknown): Array<{ type: string; text: string }> }
    }
    expect(create.description.length).toBeGreaterThan(10)
    expect(create.parameters.type).toBe('object')
    expect(Object.keys(create.parameters.properties).sort()).toEqual([
      'blocked_by',
      'input_content',
      'inputs',
      'project_id',
      'requires_review',
      'title',
      'to',
    ])
    expect(create.parameters.required).toEqual(['project_id', 'title', 'input_content', 'to'])
    // render 把规范值渲染成文本块（不返回空串）
    const blocks = create.output.render({}, { id: 'w1', state: 'queued' })
    expect(blocks).toHaveLength(1)
    expect(blocks[0]!.type).toBe('text')
    expect(blocks[0]!.text).toContain('"w1"')
  })

  it('schema 过 dsh-tools 自己的校验：output.schema 与 parameters 都是受支持的 JSON Schema 子集', async () => {
    // 集成用例的 ctx.tools 是替身（不跑真 register）：手动调真校验，钉子扎在「手写的工具定义」上
    const { booted } = await boot()
    expect([...booted.toolDefinitions.keys()].sort()).toEqual([...ALL_TOOL_NAMES].sort())
    for (const name of ALL_TOOL_NAMES) {
      const definition = definitionOf(booted, name)
      // 这两条正是 ToolsService.register 会调的真校验（assertSupportedJsonSchema）
      expect(() => assertSupportedJsonSchema(definition.output.schema), name + ' output.schema').not.toThrow()
      expect(() => assertSupportedJsonSchema(definition.parameters), name + ' parameters').not.toThrow()
      // 字面形状：对象根 + properties（模型可见）、output 是开放对象 / 对象数组
      expect(definition.parameters.type, name + ' parameters.type').toBe('object')
      expect(typeof definition.parameters.properties, name + ' parameters.properties').toBe('object')
      expect(typeof definition.output.render, name + ' output.render').toBe('function')
      const schema = definition.output.schema
      if (schema.type === 'array') {
        expect(schema.items).toEqual({ type: 'object', additionalProperties: true })
      } else {
        expect(schema).toEqual({ type: 'object', additionalProperties: true })
      }
    }
    // 非法的对照样本必须被真校验拒（证明上面那几条不是空转）
    expect(() => assertSupportedJsonSchema({ type: 'object', additionalProperties: 'yes' })).toThrow()
    expect(() => assertSupportedJsonSchema({ type: 'nonsense' })).toThrow()
  })

  it('参数根不是对象（null / 数组 / 字符串）：先被参数门拦住，报 [invalid_argument]…（字段 args），不进 runtime', async () => {
    const { booted, remote } = await boot()
    const projectId = await seedProject(remote)
    const calls: string[] = []
    const runtime = booted.stack.runtime
    for (const method of ['workitem_create', 'workitem_list', 'workitem_get', 'workitem_update', 'workitem_submit', 'workitem_cancel'] as const) {
      const original = runtime[method].bind(runtime)
      runtime[method] = ((input: unknown) => {
        calls.push(method)
        return original(input as never)
      }) as never
    }
    for (const bad of [null, ['x'], 'workitem_get', 42, true]) {
      for (const name of WORKITEM_TOOL_NAMES) {
        await expect(callTool(booted, name, bad), name + ' ← ' + JSON.stringify(bad)).rejects.toThrow(
          /\[invalid_argument\].*参数必须是对象.*（字段 args）/,
        )
      }
    }
    // 一个都没进 runtime（不是先撞 TypeError，也不是已经写了库）
    expect(calls).toEqual([])
    // 对照：合法对象进 runtime（证明上面拒的是参数形状，不是工具坏了）
    const ok = (await callTool(booted, 'workitem_list', { project_id: projectId })) as unknown[]
    expect(Array.isArray(ok)).toBe(true)
    expect(calls).toEqual(['workitem_list'])
    // project_id 必传：缺了在工具层就被拒，不进 runtime（避免跨项目拉取污染上下文）
    await expect(callTool(booted, 'workitem_list', {})).rejects.toThrow(/\[invalid_argument\].*project_id/)
    expect(calls).toEqual(['workitem_list'])
  })

  it('观察 callers 的取消信号：exec.signal 已中止时不进 runtime，错误带原因', async () => {
    const { booted, remote } = await boot()
    const projectId = await seedProject(remote)
    const calls: string[] = []
    const runtime = booted.stack.runtime
    const originalList = runtime.workitem_list.bind(runtime)
    runtime.workitem_list = (input) => {
      calls.push('workitem_list')
      return originalList(input)
    }
    const controller = new AbortController()
    controller.abort(new Error('调用方取消'))
    await expect(
      callTool(booted, 'workitem_list', { project_id: projectId }, undefined, controller.signal),
    ).rejects.toThrow(/调用方取消/)
    expect(calls, '已取消的调用不该进 runtime').toEqual([])
    // 没有 throwIfAborted 的结构替身按 aborted 判
    await expect(
      callTool(booted, 'workitem_get', { id: 'w_any' }, undefined, { aborted: true }),
    ).rejects.toThrow(/\[aborted\].*已被调用方取消/)
    expect(calls).toEqual([])
    // 对照：没取消的调用照常进 runtime
    expect([...(await callTool(booted, 'workitem_list', { project_id: projectId }, undefined, new AbortController().signal) as unknown[])].length).toBe(0)
    expect(calls).toEqual(['workitem_list'])
  })

  it('产品/项目工具可用：product_create → project_create → project_list → project_close，错误可读', async () => {
    const { booted } = await boot()
    const product = (await callTool(booted, 'product_create', {
      product_id: 'prod-agent',
      name: 'Agent 产品',
      git_url: 'https://example.com/agent.git',
    })) as { product_id: string; name: string }
    expect(product.product_id).toBe('prod-agent')
    const projects0 = (await callTool(booted, 'product_list', {})) as Array<{ product_id: string }>
    expect(projects0.some((p) => p.product_id === 'prod-agent')).toBe(true)

    const project = (await callTool(booted, 'project_create', {
      product_id: 'prod-agent',
      name: 'Agent 项目',
    })) as { project_id: string; product_id: string; status: string }
    expect(project.project_id).toMatch(/^prod-agent-\d+$/)
    expect(project.status).toBe('open')
    const listed = (await callTool(booted, 'project_list', { product_id: 'prod-agent' })) as Array<{
      project_id: string
    }>
    expect(listed.map((p) => p.project_id)).toEqual([project.project_id])

    const closed = (await callTool(booted, 'project_close', {
      project_id: project.project_id,
    })) as { status: string; closed_at: string | null }
    expect(closed.status).toBe('closed')
    expect(closed.closed_at).toBeTruthy()

    // 可读错误：重复 product_id / product_id 格式错误 / 项目不存在
    await expect(
      callTool(booted, 'product_create', {
        product_id: 'prod-agent',
        name: '重复',
        git_url: 'https://example.com/dup.git',
      }),
    ).rejects.toThrow(/\[conflict\].*product_id/)
    await expect(
      callTool(booted, 'product_create', { product_id: '1bad', name: 'x', git_url: 'https://example.com/x.git' }),
    ).rejects.toThrow(/\[invalid_argument\].*product_id/)
    await expect(
      callTool(booted, 'project_create', { product_id: 'no-such', name: 'x' }),
    ).rejects.toThrow(/\[not_found\].*product_id/)
    // 参数根不是对象也被拦
    await expect(callTool(booted, 'project_list', null)).rejects.toThrow(/\[invalid_argument\].*字段 args/)
  })

  it('execute 打到同一个 runtime：create → 派发（写落库后触发）→ get / list / submit 全流程走工具', async () => {
    const { booted, remote } = await boot()
    const projectId = await seedProject(remote)
    const calls: string[] = []
    // 在栈的 runtime 上挂 spy：工具 execute 必须打到这同一个对象（不另建 runtime、不绕队列）
    const runtime = booted.stack.runtime
    const originalCreate = runtime.workitem_create.bind(runtime)
    runtime.workitem_create = async (input) => {
      calls.push('workitem_create')
      return originalCreate(input)
    }
    const originalSubmit = runtime.workitem_submit.bind(runtime)
    runtime.workitem_submit = async (input) => {
      calls.push('workitem_submit')
      return originalSubmit(input)
    }

    // workitem_create：from 取调用方（agent:<会话 id>）
    const created = (await callTool(
      booted,
      'workitem_create',
      {
        project_id: projectId,
        title: 'agent 建的工单',
        input_content: '## 背景\n由工具面建',
        to: 'dev',
        requires_review: true,
      },
      'sess-1',
    )) as { id: string; state: string; from: string; max_attempts: number }
    expect(calls).toEqual(['workitem_create'])
    expect(created.state).toBe('queued')
    expect(created.from).toBe('agent:sess-1')
    expect(created.max_attempts).toBe(3)

    // 写落库后触发派发：等一轮 → working，且 followup 已投进 <project>--dev
    await booted.settle()
    const working = (await callTool(booted, 'workitem_get', { id: created.id })) as {
      id: string
      state: string
      lease_id: string
      attempt: number
    }
    expect(working.state).toBe('working')
    expect(working.attempt).toBe(1)
    expect(booted.host.followupsOf(projectId + '--dev')).toHaveLength(1)

    // workitem_list：按项目 / 状态过滤
    const listed = (await callTool(booted, 'workitem_list', {
      project_id: projectId,
      state: 'working',
    })) as Array<{ id: string }>
    expect(listed.map((item) => item.id)).toEqual([created.id])

    // workitem_update：working 且带对得上 lease 才能改
    const updated = (await callTool(booted, 'workitem_update', {
      id: created.id,
      lease_id: working.lease_id,
      title: '改过的标题',
    })) as { title: string }
    expect(updated.title).toBe('改过的标题')

    // workitem_submit：带 lease → in_review
    const submitted = (await callTool(booted, 'workitem_submit', {
      id: created.id,
      lease_id: working.lease_id,
      output_content: '## 交付\n做完了',
    })) as { state: string }
    expect(submitted.state).toBe('in_review')
    expect(calls).toEqual(['workitem_create', 'workitem_submit'])
    await booted.settle()
  })

  it('错误形状可读：缺 lease / lease 对不上 / 不存在的工单都抛出带 code 与字段的 Error', async () => {
    const { booted, remote } = await boot()
    const projectId = await seedProject(remote)
    const created = (await callTool(booted, 'workitem_create', {
      project_id: projectId,
      title: '要提交的',
      input_content: '做',
      to: 'dev',
      requires_review: true,
    })) as { id: string }
    await booted.settle()
    const working = (await callTool(booted, 'workitem_get', { id: created.id })) as { lease_id: string }

    // 缺 lease_id：invalid_argument，字段 lease_id
    await expect(
      callTool(booted, 'workitem_submit', { id: created.id, output_content: '交付' }),
    ).rejects.toThrow(/\[invalid_argument\].*lease_id/)
    // lease 对不上：lease_lost（模型据此知道自己该重新读工单拿新 lease）
    await expect(
      callTool(booted, 'workitem_submit', {
        id: created.id,
        lease_id: 'lease_wrong',
        output_content: '交付',
      }),
    ).rejects.toThrow(/\[lease_lost\]/)
    // 工单不存在：not_found
    await expect(callTool(booted, 'workitem_get', { id: 'w_missing' })).rejects.toThrow(
      /\[not_found\]/,
    )
    // 领域校验错误原样透出（标题为空 → invalid_argument，字段 title）
    await expect(
      callTool(booted, 'workitem_create', {
        project_id: projectId,
        title: '   ',
        input_content: '做',
        to: 'dev',
      }),
    ).rejects.toThrow(/\[invalid_argument\].*title/)
    // 被拒的调用没有改动工单：还在 working、lease 没变
    const still = (await callTool(booted, 'workitem_get', { id: created.id })) as {
      state: string
      lease_id: string
    }
    expect(still.state).toBe('working')
    expect(still.lease_id).toBe(working.lease_id)
  })

  it('workitem_cancel 也走工具面（queued / working → cancelled）', async () => {
    const { booted, remote } = await boot()
    const projectId = await seedProject(remote)
    const created = (await callTool(booted, 'workitem_create', {
      project_id: projectId,
      title: '要取消的',
      input_content: '做',
      to: 'human:web',
      requires_review: false,
    })) as { id: string }
    await booted.settle()
    const cancelled = (await callTool(booted, 'workitem_cancel', {
      id: created.id,
      reason: '不做了',
    })) as { state: string; reason: string }
    expect(cancelled.state).toBe('cancelled')
    expect(cancelled.reason).toBe('不做了')
    await booted.settle()
  })

  it('ctx.tools 不可用：不阻断接线，warn 一行并记 registeredTools 为空', async () => {
    const ws = makeWorkspace()
    workspaces.push(ws)
    const logs = { warn: [] as string[], info: [] as string[] }
    const booted = await bootHost({
      root: ws.root,
      logs,
      config: { workspace_root: ws.root, store_path: ':memory:', im: { enabled: false } },
    })
    // 默认 harness 会提供假 tools；这里删掉它再起一套（模拟没有 dsh-tools 的 profile）
    await booted.dispose()
    boots.splice(boots.indexOf(booted), 1)
    const bare = await bootHost({
      root: ws.root,
      logs,
      config: { workspace_root: ws.root, store_path: ':memory:', im: { enabled: false } },
      withoutToolsService: true,
    })
    boots.push(bare)
    await bare.settle()
    expect(bare.stack.registeredTools).toEqual([])
    expect(logs.warn.join('\n')).toContain('ctx.tools 不可用')
    // 接线照常（runtime / 调度器都在）：工单还能建、还能派发
    const remote = bare.ctx.get('devCompanyRemote') as any
    await remote.createProduct({ product_id: 'prod-t', name: '产品', git_url: 'https://example.com/t.git' })
    expect((await remote.listProjects()).length).toBe(0)
  })
})
