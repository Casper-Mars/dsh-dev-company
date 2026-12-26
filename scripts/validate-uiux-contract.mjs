/**
 * 校验 UI/UX 文本契约：契约不存在时只给提示，不作为仓库级机检失败；
 * contract 目录存在时，缺文件、引用漂移、截图绑定不全都要 FAIL。
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { parse } from 'yaml'

export function validateUiuxContract(contractRoot) {
  const issues = []
  if (!existsSync(contractRoot)) {
    return { ok: true, contractRoot, issues: [], skipped: true }
  }

  const readYaml = (file) => {
    try {
      return parse(readFileSync(file, 'utf8'))
    } catch (error) {
      issues.push(`${path.relative(contractRoot, file)}: YAML 解析失败：${error instanceof Error ? error.message : String(error)}`)
      return null
    }
  }
  const listYaml = (dir) => {
    const abs = path.join(contractRoot, dir)
    if (!existsSync(abs)) return []
    return readdirSync(abs).filter((name) => name.endsWith('.yaml') || name.endsWith('.yml')).map((name) => path.join(abs, name))
  }

  const contextFile = path.join(contractRoot, 'design-context.yaml')
  const handoffFile = path.join(contractRoot, 'implementation-handoff.yaml')
  const context = existsSync(contextFile) ? readYaml(contextFile) : null
  const handoff = existsSync(handoffFile) ? readYaml(handoffFile) : null

  if (!context) issues.push('缺少 design-context.yaml 或其内容无效')
  else {
    if (!context.design_ref?.git_commit || String(context.design_ref.git_commit).startsWith('<')) issues.push('design-context.yaml 缺少有效 design_ref.git_commit')
    if (!context.scope?.screens?.length) issues.push('design-context.yaml 缺少 scope.screens')
    if (!context.authority?.screenshot || context.authority.screenshot !== 'evidence_only') issues.push('design-context.yaml 未声明截图只作为 evidence_only')
  }

  if (!handoff) issues.push('缺少 implementation-handoff.yaml 或其内容无效')

  const screenFiles = listYaml('screens')
  const componentFiles = listYaml('components')
  const stateFiles = listYaml('states')
  const flowFiles = listYaml('flows')
  const screens = new Map()
  const components = new Map()
  const flows = new Map()

  for (const file of screenFiles) {
    const value = readYaml(file)
    if (!value?.id) { issues.push(`${path.relative(contractRoot, file)} 缺少 id`); continue }
    if (!/^screen\.[a-z0-9-]+\.[a-z0-9-]+$/.test(value.id)) issues.push(`${value.id} 不符合 screen.<feature>.<viewport> ID 格式`)
    if (!value.source?.figma_node_id) issues.push(`${value.id} 缺少 source.figma_node_id`)
    if (!value.purpose?.user || !value.purpose?.goal || !value.purpose?.success) issues.push(`${value.id} 缺少 purpose.user/goal/success`)
    if (!value.viewport?.breakpoint || !value.viewport?.width || !value.viewport?.height) issues.push(`${value.id} 缺少 viewport 口径`)
    screens.set(value.id, value)
  }

  for (const file of componentFiles) {
    const value = readYaml(file)
    if (!value?.id) { issues.push(`${path.relative(contractRoot, file)} 缺少 id`); continue }
    if (!/^component\.[a-z0-9-]+$/.test(value.id)) issues.push(`${value.id} 不符合 component.<name> ID 格式`)
    if (!value.source?.figma_node_id) issues.push(`${value.id} 缺少 source.figma_node_id`)
    components.set(value.id, value)
  }

  for (const file of flowFiles) {
    const value = readYaml(file)
    if (!value?.id) { issues.push(`${path.relative(contractRoot, file)} 缺少 id`); continue }
    if (!/^flow\.[a-z0-9-]+$/.test(value.id)) issues.push(`${value.id} 不符合 flow.<name> ID 格式`)
    if (!value.entry?.screen || !value.entry?.element) issues.push(`${value.id} 缺少 entry.screen/element`)
    flows.set(value.id, value)
  }

  for (const file of stateFiles) {
    const value = readYaml(file)
    if (!Array.isArray(value?.states)) { issues.push(`${path.relative(contractRoot, file)} 缺少 states 数组`); continue }
    for (const state of value.states) {
      for (const field of ['screen', 'state', 'trigger', 'visible', 'disabled', 'copy', 'exit']) {
        if (state[field] === undefined) issues.push(`${path.relative(contractRoot, file)} 状态缺少 ${field}`)
      }
      if (state.screen && !screens.has(state.screen)) issues.push(`状态引用不存在的屏：${state.screen}`)
    }
    for (const evidence of value.visual_evidence ?? []) {
      for (const field of ['screen', 'state', 'viewport', 'figma_node_id', 'purpose']) {
        if (!evidence[field]) issues.push(`${path.relative(contractRoot, file)} 截图证据缺少 ${field}`)
      }
    }
  }

  if (handoff) {
    if (!handoff.design_ref?.git_commit || String(handoff.design_ref.git_commit).startsWith('<')) issues.push('implementation-handoff.yaml 缺少有效 design_ref.git_commit')
    if (!Array.isArray(handoff.acceptance) || handoff.acceptance.length === 0) issues.push('implementation-handoff.yaml 缺少 acceptance')
    for (const acceptance of handoff.acceptance ?? []) {
      for (const field of ['id', 'contract', 'rule', 'evidence']) {
        if (!acceptance[field]) issues.push(`acceptance 缺少 ${field}`)
      }
    }
    for (const screenId of handoff.coverage?.screens ?? []) {
      if (!screens.has(screenId)) issues.push(`交接清单引用不存在的屏：${screenId}`)
    }
    for (const componentId of handoff.coverage?.components ?? []) {
      if (!components.has(componentId)) issues.push(`交接清单引用不存在的组件：${componentId}`)
    }
  }

  if (context?.scope?.screens?.length) {
    for (const screenId of context.scope.screens) {
      if (!screens.has(screenId)) issues.push(`design-context scope 引用不存在的屏：${screenId}`)
    }
  }

  return { ok: issues.length === 0, contractRoot, issues, skipped: false }
}

export function formatUiuxContractResult(result) {
  if (result.skipped) return `SKIP UI/UX contract: ${result.contractRoot} 不存在（本仓库未交付项目契约）`
  if (result.ok) return `PASS UI/UX contract: ${result.contractRoot}`
  return [`FAIL UI/UX contract: ${result.contractRoot}`, ...result.issues.map((issue) => `- ${issue}`)].join('\n')
}

export function main(argv = process.argv.slice(2)) {
  const target = argv[0] ? path.resolve(argv[0]) : path.join(process.cwd(), 'design', 'contract')
  const result = validateUiuxContract(target)
  process.stdout.write(formatUiuxContractResult(result) + '\n')
  return result.ok ? 0 : 1
}

if (process.argv[1] && path.resolve(process.argv[1]) === new URL(import.meta.url).pathname) {
  process.exitCode = main()
}
