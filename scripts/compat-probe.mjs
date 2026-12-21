/**
 * 运行时兼容探针：在**真的装上本包**的 dsh profile 上冷启动一次，断言装配生效。
 *
 * 断言：① 启动期无插件加载错误；② skills 服务契约可用；
 * ③ 7 个 preset 全部注册且默认 preset 为 cto；④ 每个 preset 声明了对应的
 * assets 子路径插件且挂载了 compaction 组。
 *
 * 本文件同时被 `tests/compat-probe.spec.ts` 导入做静态一致性检查，顶层无副作用。
 */
import process from 'node:process'
import { pathToFileURL } from 'node:url'

export const ROLE_SKILLS = {
  cto: [
    'cto-adr', 'architect-tech-spec', 'cto-brief', 'cto-arch-review', 'cto-code-review',
    'cto-tech-debt', 'cto-security-review', 'cto-incident-review', 'cto-standards',
    'cto-harness-audit', 'dev-task-plan', 'maintainer',
  ],
  pm: [
    'pm-discovery', 'pm-prd', 'pm-brief', 'pm-prioritize', 'pm-handoff', 'pm-metrics',
    'pm-competitive', 'pm-launch', 'pm-stakeholder', 'pm-retro',
  ],
  dev: [
    'dev-environment', 'dev-dispatch-contract', 'dev-quality-gate', 'dev-worktree-git',
    'dev-implementation-plan', 'dev-code-review', 'dev-systematic-debugging', 'dev-release',
    'dev-observability', 'dev-ui-verify', 'dev-ui-review', 'dev-retro', 'node-ts', 'react',
    'react-ui', 'go', 'python', 'harmony-arkts', 'rust',
  ],
  uiux: [
    'uiux-discovery', 'uiux-pro', 'uiux-design-system', 'uiux-frontend-design',
    'uiux-wireframe', 'uiux-prototype', 'uiux-design-review',
  ],
}

export const SHARED_SKILLS = ['dev-company-workflow']

export const EXPECTED_SKILLS = [
  ...Object.entries(ROLE_SKILLS).flatMap(([role, names]) => names.map((name) => `${role}/${name}`)),
  ...SHARED_SKILLS.map((name) => `shared/${name}`),
]

export const EXPECTED_PRESETS = [
  'cto',
  'pm',
  'uiux',
  'dev-leader',
  'dev-developer',
  'dev-tester',
  'dev-reviewer',
]

export const EXPECTED_DEFAULT_PRESET = 'cto'

/** preset id → 必须出现在 preset 文档中的 assets 插件包路径。 */
export const EXPECTED_ASSET_PLUGINS = {
  cto: '@casper-mars/dsh-dev-company/assets/cto',
  pm: '@casper-mars/dsh-dev-company/assets/pm',
  uiux: '@casper-mars/dsh-dev-company/assets/uiux',
  'dev-leader': '@casper-mars/dsh-dev-company/assets/dev-leader',
  'dev-developer': '@casper-mars/dsh-dev-company/assets/dev-developer',
  'dev-tester': '@casper-mars/dsh-dev-company/assets/dev-tester',
  'dev-reviewer': '@casper-mars/dsh-dev-company/assets/dev-reviewer',
}

const DEFAULT_TIMEOUT_MS = 90_000

async function main() {
  const profile = process.env.PROBE_PROFILE ?? 'ci'
  const timeoutMs = Number(process.env.PROBE_TIMEOUT_MS ?? DEFAULT_TIMEOUT_MS)
  const failures = []

  const pass = (message) => console.log(`PASS ${message}`)
  const fail = (message) => {
    failures.push(message)
    console.log(`FAIL ${message}`)
  }

  const startupErrors = []
  const startupErrorPatterns = [
    /never started/i,
    /ERR_PACKAGE_PATH_NOT_EXPORTED/,
    /Cannot find package/i,
    /does not provide an export/i,
  ]
  const originalError = console.error
  const originalWarn = console.warn
  const captureStartupError = (...args) => {
    const line = args.map((arg) => (typeof arg === 'string' ? arg : String(arg))).join(' ')
    if (startupErrorPatterns.some((pattern) => pattern.test(line))) startupErrors.push(line)
  }
  console.error = (...args) => {
    captureStartupError(...args)
    originalError(...args)
  }
  console.warn = (...args) => {
    captureStartupError(...args)
    originalWarn(...args)
  }

  const timer = setTimeout(() => {
    console.error(`FAIL 冷启动超时（${timeoutMs}ms）：profile "${profile}" 未在限定时间内完成挂载`)
    process.exit(1)
  }, timeoutMs)

  const { runProfile } = await import('@deepseek-ai/dsh/lib/profile-boot.js')
  const environment = new Map(Object.entries(process.env).map(([key, value]) => [key, { value }]))

  let ctx
  let shutdown
  try {
    ;({ ctx, shutdown } = await runProfile({ environment, profile, patchFiles: [], args: [] }))
  } catch (error) {
    clearTimeout(timer)
    console.error = originalError
    console.warn = originalWarn
    const detail = error instanceof Error ? (error.stack ?? error.message) : String(error)
    console.error(`FAIL profile "${profile}" 冷启动失败：${detail}`)
    process.exit(1)
  }

  console.error = originalError
  console.warn = originalWarn

  try {
    if (startupErrors.length > 0) {
      fail(`启动期有 ${startupErrors.length} 条插件加载错误：${startupErrors[0].slice(0, 240)}`)
    } else {
      pass('启动期无插件加载错误')
    }

    const skills = ctx.get('skills')
    if (skills === undefined || typeof skills.list !== 'function' || typeof skills.get !== 'function') {
      fail('ctx.skills 缺失或缺少 list()/get()：dsh-skill 服务契约可能已变更')
    } else {
      const list = await skills.list()
      if (Array.isArray(list)) pass('skills.list() 契约可用（领域 Skill 在 preset 层注册）')
      else fail('skills.list() 未返回数组')
    }

    const presets = ctx.get('agentPresets')
    if (presets === undefined || typeof presets.list !== 'function') {
      fail('ctx.agentPresets 缺失或不支持 list()：preset 契约可能已变更')
    } else {
      const roster = await presets.list()
      const ids = new Set(roster.map((item) => item.id ?? item.config?.id))
      const missing = EXPECTED_PRESETS.filter((id) => !ids.has(id))
      if (missing.length === 0) pass(`agent preset 已注册：${EXPECTED_PRESETS.join('、')}`)
      else fail(`缺少 preset：${missing.join('、')}`)

      const defaultId = presets.defaultId
      if (defaultId === EXPECTED_DEFAULT_PRESET) pass(`主会话默认 preset = ${defaultId}`)
      else fail(`主会话默认 preset 是 "${String(defaultId)}"，期望 "${EXPECTED_DEFAULT_PRESET}"`)

      if (typeof presets.readDocument !== 'function') {
        fail('ctx.agentPresets 缺少 readDocument()：无法核验 preset 声明的子插件列表')
      } else {
        for (const presetId of EXPECTED_PRESETS) {
          const document = await presets.readDocument(presetId)
          const content = typeof document === 'string' ? document : String(document?.content ?? '')
          const asset = EXPECTED_ASSET_PLUGINS[presetId]
          if (content.includes(asset)) pass(`preset ${presetId} 声明了角色资产插件 ${asset}`)
          else fail(`preset ${presetId} 未声明 ${asset}`)
          if (content.includes('compaction')) pass(`preset ${presetId} 挂载了 compaction 组`)
          else fail(`preset ${presetId} 缺少 compaction 组`)
        }
      }
    }
  } catch (error) {
    const detail = error instanceof Error ? (error.stack ?? error.message) : String(error)
    fail(`探针断言抛错：${detail}`)
  } finally {
    clearTimeout(timer)
    try {
      await shutdown?.shutdown(failures.length === 0 ? 0 : 1)
    } catch {
      // 关停失败不覆盖断言结论
    }
  }

  if (failures.length > 0) {
    console.error(`\n兼容探针失败：${failures.length} 项断言未通过`)
    process.exit(1)
  }
  console.log('\n运行时探针全部通过')
  process.exit(0)
}

const entry = process.argv[1]
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  await main()
}
