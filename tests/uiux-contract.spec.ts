import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { validateUiuxContract } from '../scripts/validate-uiux-contract.mjs'

const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function fixtureContract(): string {
  const root = mkdtempSync(path.join(os.tmpdir(), 'uiux-contract-'))
  tempDirs.push(root)
  mkdirSync(path.join(root, 'screens'), { recursive: true })
  mkdirSync(path.join(root, 'components'), { recursive: true })
  mkdirSync(path.join(root, 'states'), { recursive: true })
  mkdirSync(path.join(root, 'flows'), { recursive: true })

  writeFileSync(path.join(root, 'design-context.yaml'), `
design_ref:
  git_commit: "abc123"
scope:
  screens: [screen.orders.mobile]
  components: [component.order-row]
  viewports: [mobile]
authority:
  structure: contract
  layout: contract
  behavior: contract
  tokens: contract
  screenshot: evidence_only
source_of_truth:
  structure: "design/contract/"
  layout: "screen layout intent"
  behavior: "states and flows"
  tokens: "semantic tokens"
  visual: "evidence only"
`)
  writeFileSync(path.join(root, 'screens', 'orders.yaml'), `
id: screen.orders.mobile
name: 订单列表
source:
  figma_node_id: "482:915"
purpose:
  user: 普通用户
  goal: 查看订单
  success: 找到并打开订单
viewport:
  breakpoint: mobile
  width: 390
  height: 844
regions: []
states: [default, empty, loading, error]
unresolved: []
`)
  writeFileSync(path.join(root, 'components', 'order-row.yaml'), `
id: component.order-row
name: 订单行
source:
  figma_node_id: "511:220"
`)
  writeFileSync(path.join(root, 'states', 'orders.yaml'), `
states:
  - screen: screen.orders.mobile
    state: default
    trigger: 首次进入
    visible: [region.orders.list]
    disabled: []
    copy:
      title: 我的订单
      action: 查看详情
    exit:
      success: screen.orders.detail
visual_evidence:
  - screen: screen.orders.mobile
    state: default
    viewport: 390x844
    figma_node_id: "482:915"
    purpose: 主结构证据
`)
  writeFileSync(path.join(root, 'implementation-handoff.yaml'), `
design_ref:
  git_commit: "abc123"
coverage:
  screens: [screen.orders.mobile]
  components: [component.order-row]
  states: [default, empty, loading, error]
  viewports: [mobile]
  excluded: []
acceptance:
  - id: acceptance.orders.1
    contract: screen.orders.mobile
    rule: 列表按更新时间倒序
    evidence: text
`)
  return root
}

describe('UI/UX 文本契约校验', () => {
  it('完整契约通过', () => {
    const result = validateUiuxContract(fixtureContract())
    expect(result.ok).toBe(true)
    expect(result.issues).toEqual([])
  })

  it('contract 目录不存在时安全跳过', () => {
    const root = path.join(os.tmpdir(), 'uiux-contract-missing')
    const result = validateUiuxContract(root)
    expect(result.skipped).toBe(true)
    expect(result.ok).toBe(true)
  })

  it('缺少 design_ref 或截图区块绑定时失败', () => {
    const root = fixtureContract()
    writeFileSync(path.join(root, 'implementation-handoff.yaml'), `
design_ref:
  git_commit: "<git commit sha>"
coverage:
  screens: [screen.orders.mobile]
  components: [component.order-row]
  states: [default]
  viewports: [mobile]
  excluded: []
acceptance:
  - id: acceptance.orders.1
    contract: screen.orders.mobile
    rule: 列表按更新时间倒序
    evidence: text
`)
    const result = validateUiuxContract(root)
    expect(result.ok).toBe(false)
    expect(result.issues.join('\n')).toContain('缺少有效 design_ref.git_commit')
  })
})
