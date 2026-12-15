/**
 * `cordis.patch.yml` 结构契约：单 insert + 7 preset + 顶层 tool-subagent 覆盖。
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'

interface PatchPlugin {
  id?: string
  name?: string
  inject?: string[]
  config?: Record<string, unknown>
}

interface PatchEntry {
  insert?: PatchPlugin[]
  id?: string
  config?: Record<string, unknown>
  [key: string]: unknown
}

const PATCH_FILE = fileURLToPath(new URL('../cordis.patch.yml', import.meta.url))
const SOURCE = readFileSync(PATCH_FILE, 'utf8')
const PARSED = parse(SOURCE) as PatchEntry[]

const INSERTS = PARSED.filter((entry) => Array.isArray(entry.insert))
const INSERTED: PatchPlugin[] = INSERTS.flatMap((entry) => entry.insert as PatchPlugin[])

const byId = (id: string): PatchPlugin => {
  const found = INSERTED.find((item) => item.id === id)
  expect(found, `cordis.patch.yml 缺少 insert 项 "${id}"`).toBeDefined()
  return found as PatchPlugin
}

const presetPlugins = (presetId: string): PatchPlugin[] => {
  const plugins = byId(`preset-${presetId}`).config?.plugins
  expect(Array.isArray(plugins)).toBe(true)
  return plugins as PatchPlugin[]
}

describe('cordis.patch.yml 外层形状', () => {
  it('恰好一个 insert 条目 + 一个顶层 tool-subagent 覆盖', () => {
    expect(INSERTS).toHaveLength(1)
    expect(PARSED).toHaveLength(2)
    expect(PARSED.filter((entry) => !Array.isArray(entry.insert)).map((entry) => entry.id)).toEqual([
      'tool-subagent',
    ])
  })

  it('insert 顺序固定：dev-domain → registry → 7 个 preset', () => {
    expect(INSERTED.map((item) => item.id)).toEqual([
      'dev-domain',
      'agent-preset-registry',
      'preset-cto',
      'preset-pm',
      'preset-uiux',
      'preset-dev-leader',
      'preset-dev-developer',
      'preset-dev-tester',
      'preset-dev-reviewer',
    ])
  })
})

describe('cordis.patch.yml preset 注册', () => {
  it('恰好一个 agent-preset-registry，default = cto', () => {
    const registries = INSERTED.filter((item) => item.id === 'agent-preset-registry')
    expect(registries).toHaveLength(1)
    expect(registries[0]?.name).toBe('@deepseek-ai/dsh-agent-preset-registry')
    expect(registries[0]?.config?.default).toBe('cto')
  })

  it('7 个 preset 的 id / order / 工具面数量', () => {
    const rows: Array<[string, string, number, number]> = [
      ['preset-cto', 'cto', 10, 16],
      ['preset-pm', 'pm', 10, 15],
      ['preset-uiux', 'uiux', 10, 15],
      ['preset-dev-leader', 'dev-leader', 10, 13],
      ['preset-dev-developer', 'dev-developer', 20, 11],
      ['preset-dev-tester', 'dev-tester', 30, 11],
      ['preset-dev-reviewer', 'dev-reviewer', 40, 10],
    ]
    for (const [entryId, presetId, order, count] of rows) {
      const config = byId(entryId).config as Record<string, unknown>
      expect(config.id).toBe(presetId)
      expect(config.order).toBe(order)
      expect(typeof config.name).toBe('string')
      expect((config.name as string).trim()).not.toBe('')
      expect(typeof config.description).toBe('string')
      expect((config.description as string).trim()).not.toBe('')
      expect((config.plugins as PatchPlugin[]).length).toBe(count)
    }
  })

  it('每个 preset 首项挂对应 assets 子路径', () => {
    const expected: Record<string, string> = {
      cto: '@casper-mars/dsh-dev-company/assets/cto',
      pm: '@casper-mars/dsh-dev-company/assets/pm',
      uiux: '@casper-mars/dsh-dev-company/assets/uiux',
      'dev-leader': '@casper-mars/dsh-dev-company/assets/dev-leader',
      'dev-developer': '@casper-mars/dsh-dev-company/assets/dev-developer',
      'dev-tester': '@casper-mars/dsh-dev-company/assets/dev-tester',
      'dev-reviewer': '@casper-mars/dsh-dev-company/assets/dev-reviewer',
    }
    for (const [presetId, asset] of Object.entries(expected)) {
      const first = presetPlugins(presetId)[0]
      expect(first?.name).toBe(asset)
    }
  })

  it('每个 preset 都挂 compaction 组（3 个子插件）', () => {
    for (const presetId of ['cto', 'pm', 'uiux', 'dev-leader', 'dev-developer', 'dev-tester', 'dev-reviewer']) {
      const group = presetPlugins(presetId).find((item) => item.id === 'compaction')
      expect(group, `${presetId} 缺少 compaction`).toBeDefined()
      const config = group?.config as unknown
      expect(Array.isArray(config)).toBe(true)
      expect((config as PatchPlugin[]).map((item) => item.id)).toEqual([
        'compaction-basic',
        'command-compact',
        'tool-result-pruner',
      ])
    }
  })

  it('dev-leader 保留 tool-subagent 与 browser，且 agentPreset 兜底 dev-tester', () => {
    const plugins = presetPlugins('dev-leader')
    const subagent = plugins.find((item) => item.id === 'tool-subagent')
    expect(subagent).toBeDefined()
    expect(subagent?.config?.agentPreset).toBe('dev-tester')
    expect(subagent?.config?.allowedAgentPresets).toEqual(['dev-developer', 'dev-reviewer', 'dev-tester'])
    expect(subagent?.config?.maxDepth).toBe(1)
    expect(plugins.some((item) => item.id === 'browser-leader')).toBe(true)
  })

  it('顶层 tool-subagent 覆盖与 dev-leader 内一致', () => {
    const top = PARSED[1] as PatchEntry
    expect(top.config?.agentPreset).toBe('dev-tester')
    expect(top.config?.allowedAgentPresets).toEqual(['dev-developer', 'dev-reviewer', 'dev-tester'])
    expect(top.config?.maxDepth).toBe(1)
  })

  it('dev 权限宿主插件 dev-domain 保留且 inject agents', () => {
    const host = byId('dev-domain')
    expect(host.name).toBe('@casper-mars/dsh-dev-company')
    expect(host.inject).toEqual(['agents'])
  })

  it('禁词：无 rsi-agent、无 complete 字段、无 designer preset', () => {
    expect(SOURCE).not.toMatch(/rsi-agent/)
    expect(SOURCE).not.toMatch(/^\s*complete\s*:/m)
    expect(SOURCE).not.toMatch(/preset-designer/)
  })
})
