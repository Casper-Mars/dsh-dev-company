/**
 * 跨卡集成用例 ④：派发直接按 `to` 角色走，角色名即 preset id，不再需要角色→preset 映射配置。
 */
import { afterEach, describe, expect, it } from 'vitest'
import { bootHost, createFakeHost, makeWorkspace, type BootedHost } from './harness.js'

const workspaces: Array<{ cleanup(): void }> = []
const boots: BootedHost[] = []

afterEach(async () => {
  for (const boot of boots.splice(0).reverse()) await boot.dispose().catch(() => {})
  for (const workspace of workspaces.splice(0)) workspace.cleanup()
})

describe('按角色直接派发', () => {
  it('cto / pm / dev 各自建 <project>--<to> 会话并挂同名 preset，不需要 rolePreset 配置', async () => {
    const ws = makeWorkspace()
    workspaces.push(ws)
    const booted = await bootHost({
      root: ws.root,
      config: {
        workspace_root: ws.root,
        store_path: ':memory:',
        lease_ttl: '60s',
        max_attempts: 3,
      },
      host: createFakeHost(),
    })
    boots.push(booted)
    await booted.settle()
    const remote = booted.ctx.get('devCompanyRemote') as any
    await remote.createProduct({ product_id: 'prod-role', name: '角色产品', git_url: 'https://example.com/r.git' })
    const project = await remote.createProject({ product_id: 'prod-role', name: '角色项目' })
    for (const to of ['cto', 'pm', 'dev']) {
      await remote.createWorkitem({
        project_id: project.project_id,
        title: to + ' 的活',
        input_content: '做',
        to,
        requires_review: false,
      })
    }
    await booted.settle()
    const records = booted.host.records.map((record) => ({
      sessionId: record.sessionId,
      agentPreset: record.agentPreset,
      mountedPresets: record.mountedPresets,
    }))
    expect(records).toEqual(
      expect.arrayContaining([
        { sessionId: project.project_id + '--cto', agentPreset: 'cto', mountedPresets: ['cto'] },
        { sessionId: project.project_id + '--pm', agentPreset: 'pm', mountedPresets: ['pm'] },
        { sessionId: project.project_id + '--dev', agentPreset: 'dev', mountedPresets: ['dev'] },
      ]),
    )
    expect(records).toHaveLength(3)
  })
})
