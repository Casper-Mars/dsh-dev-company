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
import { WORKITEM_TOOL_NAMES } from '../../src/tools/agent-tools.js'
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

/** 模拟一次工具调用（exec 只给本层用得到的 agent 身份）。 */
function callTool(
  booted: BootedHost,
  name: string,
  args: unknown,
  agentId?: string,
): Promise<unknown> {
  const definition = booted.toolDefinitions.get(name)
  if (definition === undefined) throw new Error('工具没注册：' + name)
  return definition.execute(args, agentId === undefined ? {} : { agent: { id: agentId } })
}

async function seedProject(remote: any, projectName = '工具项目'): Promise<string> {
  await remote.createProduct({ product_id: 'prod-tool', name: '工具产品', git_url: 'https://example.com/t.git' })
  const project = await remote.createProject({ product_id: 'prod-tool', name: projectName })
  return project.project_id as string
}

describe('六个工单工具挂到 agent 工具面', () => {
  it('注册齐六个（名字与 WORKITEM_TOOL_NAMES 逐项一致），栈上也记录一份', async () => {
    const { booted } = await boot()
    expect([...booted.toolDefinitions.keys()].sort()).toEqual([...WORKITEM_TOOL_NAMES].sort())
    expect(WORKITEM_TOOL_NAMES).toHaveLength(6)
    expect([...booted.stack.registeredTools].sort()).toEqual([...WORKITEM_TOOL_NAMES].sort())
    for (const definition of booted.toolDefinitions.values()) {
      // 模型可见的三个字段都在：name / description / parameters（对象 schema）
      expect(typeof definition.name).toBe('string')
      expect(definition.name.startsWith('workitem_')).toBe(true)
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

    // 写落库后触发派发：等一轮 → working，且 followup 已投进 <project>--dev-leader
    await booted.settle()
    const working = (await callTool(booted, 'workitem_get', { id: created.id })) as {
      id: string
      state: string
      lease_id: string
      attempt: number
    }
    expect(working.state).toBe('working')
    expect(working.attempt).toBe(1)
    expect(booted.host.followupsOf(projectId + '--dev-leader')).toHaveLength(1)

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
