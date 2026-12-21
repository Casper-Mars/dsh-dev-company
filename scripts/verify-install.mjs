/**
 * 包内资产自检（`pnpm verify:install`）：确认本包 `skills/` 下 48 个角色领域 Skill + 1 个共享工作流转 Skill 的
 * `SKILL.md` 与清单里列的随包文件齐全且非空；另查客户端接线（`./client` 导出 → `dist-client/client.js`、
 * `dsh.client` 声明、构建脚本，以及已构建产物的 lazy-CJS factory 格式）。不接受任何参数。
 *
 * 检查目标是**包内**资产，与是否安装到 profile 无关。
 * 退出码：两段都全 PASS 为 0，有 FAIL 为 1，参数 / 环境错误为 2。
 */
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

/** 各角色的领域 Skill（与 src/roles/<role>/domain.ts 一致）。 */
export const ROLE_SKILLS = {
  cto: [
    'cto-adr',
    'architect-tech-spec',
    'cto-brief',
    'cto-arch-review',
    'cto-code-review',
    'cto-tech-debt',
    'cto-security-review',
    'cto-incident-review',
    'cto-standards',
    'cto-harness-audit',
    'dev-task-plan',
    'maintainer',
  ],
  pm: [
    'pm-discovery',
    'pm-prd',
    'pm-brief',
    'pm-prioritize',
    'pm-handoff',
    'pm-metrics',
    'pm-competitive',
    'pm-launch',
    'pm-stakeholder',
    'pm-retro',
  ],
  dev: [
    'dev-environment',
    'dev-dispatch-contract',
    'dev-quality-gate',
    'dev-worktree-git',
    'dev-implementation-plan',
    'dev-code-review',
    'dev-systematic-debugging',
    'dev-release',
    'dev-observability',
    'dev-ui-verify',
    'dev-ui-review',
    'dev-retro',
    'node-ts',
    'react',
    'react-ui',
    'go',
    'python',
    'harmony-arkts',
    'rust',
  ],
  uiux: [
    'uiux-discovery',
    'uiux-pro',
    'uiux-design-system',
    'uiux-frontend-design',
    'uiux-wireframe',
    'uiux-prototype',
    'uiux-design-review',
  ],
}

/** 跨角色共享 Skill（不隶属单个角色 domain，路径形如 `shared/dev-company-workflow`）。 */
export const SHARED_SKILLS = ['dev-company-workflow']

/** 期望的 48 个角色 Skill + 1 个共享 Skill，路径形如 `cto/cto-adr`。 */
export const EXPECTED_SKILLS = [
  ...Object.entries(ROLE_SKILLS).flatMap(([role, names]) => names.map((name) => `${role}/${name}`)),
  ...SHARED_SKILLS.map((name) => `shared/${name}`),
]

export const EXPECTED_ASSETS = [
  { skill: 'cto/cto-adr', file: 'assets/adr-template.md' },
  { skill: 'cto/cto-adr', file: 'assets/roadmap-template.md' },
  { skill: 'cto/architect-tech-spec', file: 'assets/doc-template.md' },
  { skill: 'cto/cto-brief', file: 'assets/brief-template.md' },
  { skill: 'cto/cto-arch-review', file: 'assets/review-report.md' },
  { skill: 'cto/cto-code-review', file: 'assets/pr-review.md' },
  { skill: 'cto/cto-tech-debt', file: 'assets/debt-register.md' },
  { skill: 'cto/cto-security-review', file: 'assets/threat-model.md' },
  { skill: 'cto/cto-incident-review', file: 'assets/postmortem.md' },
  { skill: 'cto/cto-standards', file: 'assets/rfc-template.md' },
  { skill: 'cto/cto-harness-audit', file: 'assets/harness-report.md' },
  { skill: 'cto/dev-task-plan', file: 'assets/task-plan-template.md' },
  { skill: 'cto/maintainer', file: 'assets/triage-note.md' },
]

export const EXPECTED_REFERENCES = [
  { skill: 'cto/cto-adr', file: 'references/checklists.md' },
  { skill: 'cto/cto-adr', file: 'references/decision-catalog.md' },
  { skill: 'cto/cto-adr', file: 'references/option-matrix.md' },
  { skill: 'cto/cto-adr', file: 'references/risk-register.md' },
  { skill: 'cto/architect-tech-spec', file: 'references/checklists.md' },
  { skill: 'cto/architect-tech-spec', file: 'references/data-and-api.md' },
  { skill: 'cto/architect-tech-spec', file: 'references/example.md' },
  { skill: 'cto/cto-brief', file: 'references/brief-vs-spec.md' },
  { skill: 'cto/cto-arch-review', file: 'references/review-checklist.md' },
  { skill: 'cto/cto-arch-review', file: 'references/failure-modes.md' },
  { skill: 'cto/cto-code-review', file: 'references/review-dimensions.md' },
  { skill: 'cto/cto-tech-debt', file: 'references/debt-taxonomy.md' },
  { skill: 'cto/cto-security-review', file: 'references/security-checklist.md' },
  { skill: 'cto/cto-incident-review', file: 'references/rca.md' },
  { skill: 'cto/cto-standards', file: 'references/standard-writing.md' },
  { skill: 'cto/cto-harness-audit', file: 'references/harness-domains.md' },
  { skill: 'cto/dev-task-plan', file: 'references/checklists.md' },
  { skill: 'cto/maintainer', file: 'references/checklist.md' },
  { skill: 'dev/rust', file: 'references/coding-practices.md' },
  { skill: 'dev/rust', file: 'references/review.md' },
  { skill: 'dev/node-ts', file: 'references/coding-practices.md' },
  { skill: 'dev/node-ts', file: 'references/review.md' },
  { skill: 'dev/react', file: 'references/coding-practices.md' },
  { skill: 'dev/react', file: 'references/review.md' },
  { skill: 'dev/react-ui', file: 'references/coding-practices.md' },
  { skill: 'dev/react-ui', file: 'references/review.md' },
  { skill: 'dev/go', file: 'references/coding-practices.md' },
  { skill: 'dev/go', file: 'references/review.md' },
  { skill: 'dev/python', file: 'references/coding-practices.md' },
  { skill: 'dev/python', file: 'references/review.md' },
  { skill: 'dev/harmony-arkts', file: 'references/coding-practices.md' },
  { skill: 'dev/harmony-arkts', file: 'references/review.md' },
]

export const EXPECTED_FILES = [...EXPECTED_ASSETS, ...EXPECTED_REFERENCES]

export const EXPECTED_CHECK_COUNT = EXPECTED_SKILLS.length + EXPECTED_FILES.length

const isDir = (target) => {
  try {
    return statSync(target).isDirectory()
  } catch {
    return false
  }
}

const describeError = (error) => (error instanceof Error ? error.message : String(error))

function check(kind, name, file) {
  let reason = '缺少文件'
  try {
    const info = statSync(file)
    reason = info.isFile() ? (info.size === 0 ? '文件为空' : '') : '不是普通文件'
  } catch {
    /* 缺失即 FAIL */
  }
  return { kind, name, path: file, ok: reason === '', reason }
}

export function verifyInstall({ skillsRoot, source = 'package' }) {
  if (typeof skillsRoot !== 'string' || skillsRoot === '') {
    throw new TypeError('verifyInstall 需要非空的 skillsRoot')
  }
  const checks = [
    ...EXPECTED_SKILLS.map((name) =>
      check('skill', name, path.join(skillsRoot, ...name.split('/'), 'SKILL.md')),
    ),
    ...EXPECTED_FILES.map((item) =>
      check(
        'file',
        `${item.skill}/${item.file}`,
        path.join(skillsRoot, ...item.skill.split('/'), ...item.file.split('/')),
      ),
    ),
  ]
  const passed = checks.filter((item) => item.ok).length
  return {
    skillsRoot,
    source,
    checks,
    passed,
    failed: checks.length - passed,
    ok: passed === checks.length,
  }
}

/** 客户端接线检查的产物相对路径（与 `package.json` 的 `exports["./client"]` 对齐）。 */
export const CLIENT_BUNDLE_EXPORT = './dist-client/client.js'

function clientCheck(kind, name, file, reason) {
  return { kind, name, path: file, ok: reason === '', reason }
}

/**
 * `dsh.client.inject` 里必须列出的宿主客户端包：`dsh-api-remotes`（提供 `ctx.remote`，挂 `/remote` 贡献）
 * + `ui-layout` / `ui-sidebar`（`main` 与 `sidebar.panellist` 的声明者）。
 */
export const CLIENT_REQUIRED_INJECT = [
  '@deepseek-ai/dsh-api-remotes',
  '@deepseek-ai/dsh-client-ui-layout',
  '@deepseek-ai/dsh-client-ui-sidebar',
]

/** 官方 Typert 生成产物的导出：`./typert`（Host Loader 读）与 `./remote`（Client 挂）。 */
export const TYPERT_EXPORTS = {
  './typert': { types: './lib/typert.host.d.ts', default: './lib/typert.host.js' },
  './remote': { types: './lib/typert.remote-client.d.ts', default: './lib/typert.remote-client.js' },
}

/** 生成产物必须进 `files` 的四份（另加 sourcemap 不强制）。 */
export const TYPERT_ARTIFACT_FILES = [
  'lib/typert.host.js',
  'lib/typert.host.d.ts',
  'lib/typert.remote-client.js',
  'lib/typert.remote-client.d.ts',
]

/** 官方生成器的抬头（区分「官方生成」与「手写 / 伪造」）。 */
export const TYPERT_GENERATED_HEADER = 'Generated by @deepseek-ai/dsh-typert-generator'

function sameExport(actual, expected) {
  if (actual === null || typeof actual !== 'object' || Array.isArray(actual)) return false
  return actual.types === expected.types && actual.default === expected.default
}

/**
 * 客户端与 Typert 接线的自检：查 `package.json` 的导出 / `files` / `dsh.client` / 脚本接线，
 * 以及已构建产物 `lib/typert.*`（官方生成器抬头 + `TYPERT_REMOTE` 挂载值）与
 * `dist-client/client.js`（lazy-CJS factory，模块 id = 包名）。
 *
 * 产物不在时对应那几项跳过（返回 `typertChecked: false` / `bundleChecked: false`，由调用方打提示）——
 * `verify:install` 在干净的安装树里也要能过；产物本身在 `pnpm generate:typert` / `pnpm build:client` 里已自检。
 * @param {{ root?: string, bundleFile?: string, typertDir?: string }} targets `root` 仓库根；另两个只给测试换产物位置
 * @returns {{ root: string, checks: Array<{ kind: string, name: string, path: string, ok: boolean, reason: string }>, passed: number, failed: number, ok: boolean, bundleChecked: boolean, typertChecked: boolean }}
 */
export function verifyClientWiring(targets = {}) {
  const root = targets.root ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  const manifestPath = path.join(root, 'package.json')
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  const checks = []
  const clientExport = manifest.exports?.['./client']?.default
  checks.push(
    clientCheck(
      'client',
      "exports['./client']",
      manifestPath,
      clientExport === CLIENT_BUNDLE_EXPORT ? '' : "exports['./client'].default 应为 " + CLIENT_BUNDLE_EXPORT,
    ),
  )
  checks.push(
    clientCheck(
      'client',
      'files 列出客户端产物',
      manifestPath,
      Array.isArray(manifest.files) && manifest.files.includes('dist-client/client.js')
        ? ''
        : 'package.json 的 files 里没有 dist-client/client.js',
    ),
  )
  const clientDecl = manifest.dsh?.client
  const injectList = Array.isArray(clientDecl?.inject) ? clientDecl.inject : []
  const missingInject = CLIENT_REQUIRED_INJECT.filter((name) => !injectList.includes(name))
  checks.push(
    clientCheck(
      'client',
      'dsh.client 声明',
      manifestPath,
      clientDecl?.platform === 'web' && missingInject.length === 0
        ? ''
        : 'dsh.client 应为 platform=web 且 inject 含 ' + CLIENT_REQUIRED_INJECT.join(' / ') +
          (missingInject.length === 0 ? '' : '（缺 ' + missingInject.join('、') + '）'),
    ),
  )
  for (const [subpath, expected] of Object.entries(TYPERT_EXPORTS)) {
    const actual = manifest.exports?.[subpath]
    checks.push(
      clientCheck(
        'typert',
        "exports['" + subpath + "']",
        manifestPath,
        sameExport(actual, expected)
          ? ''
          : "exports['" + subpath + "'] 应为 " + JSON.stringify(expected),
      ),
    )
  }
  const typesExport = manifest.exports?.['./types']
  checks.push(
    clientCheck(
      'typert',
      "exports['./types']（Remote 边界类型出口）",
      manifestPath,
      typesExport !== null && typeof typesExport === 'object' && typeof typesExport.types === 'string'
        ? ''
        : 'package.json 缺 ./types 导出（Remote 边界类型必须从非根子路径导出）',
    ),
  )
  const files = Array.isArray(manifest.files) ? manifest.files : []
  const missingFiles = TYPERT_ARTIFACT_FILES.filter((file) => !files.includes(file))
  checks.push(
    clientCheck(
      'typert',
      'files 列出 Typert 生成产物',
      manifestPath,
      missingFiles.length === 0 ? '' : 'package.json 的 files 缺 ' + missingFiles.join(' / '),
    ),
  )
  const buildScript = path.join(root, 'scripts', 'build-client.mjs')
  const buildScriptExists = existsSync(buildScript) && statSync(buildScript).size > 0
  checks.push(
    clientCheck(
      'client',
      'build:client 脚本',
      buildScript,
      buildScriptExists &&
        manifest.scripts?.['build:client'] === 'node scripts/generate-typert.mjs && node scripts/build-client.mjs'
        ? ''
        : 'scripts/build-client.mjs 缺失，或 build:client 没指它 / 没先串 generate-typert（产物缺失时 build 会先给可读提示再失败）',
    ),
  )
  const typertScript = path.join(root, 'scripts', 'generate-typert.mjs')
  const typertScriptExists = existsSync(typertScript) && statSync(typertScript).size > 0
  const typecheckScript = typeof manifest.scripts?.typecheck === 'string' ? manifest.scripts.typecheck : ''
  checks.push(
    clientCheck(
      'typert',
      'generate:typert 脚本（且 typecheck 先跑它）',
      typertScript,
      typertScriptExists &&
        manifest.scripts?.['generate:typert'] === 'node scripts/generate-typert.mjs' &&
        typecheckScript.startsWith('node scripts/generate-typert.mjs && ')
        ? ''
        : 'scripts/generate-typert.mjs 缺失，或 generate:typert 没指它，或 typecheck 没先跑它',
    ),
  )
  const typertDir = targets.typertDir ?? path.join(root, 'lib')
  const hostArtifact = path.join(typertDir, 'typert.host.js')
  const remoteArtifact = path.join(typertDir, 'typert.remote-client.js')
  const typertChecked = existsSync(hostArtifact)
  if (typertChecked) {
    const hostText = readFileSync(hostArtifact, 'utf8')
    const remoteText = existsSync(remoteArtifact) ? readFileSync(remoteArtifact, 'utf8') : ''
    const okGenerated =
      hostText.includes(TYPERT_GENERATED_HEADER) &&
      remoteText.includes(TYPERT_GENERATED_HEADER) &&
      remoteText.includes('TYPERT_REMOTE') &&
      remoteText.includes(manifest.name)
    checks.push(
      clientCheck(
        'typert',
        'lib/typert.*（官方生成器产物）',
        remoteArtifact,
        okGenerated
          ? ''
          : '产物缺官方生成器抬头 / TYPERT_REMOTE / 包名（先跑 pnpm generate:typert；别手写产物）',
      ),
    )
  }
  const bundlePath = targets.bundleFile ?? path.join(root, 'dist-client', 'client.js')
  const bundleChecked = existsSync(bundlePath)
  if (bundleChecked) {
    const text = readFileSync(bundlePath, 'utf8')
    const id = manifest.name
    const okFormat =
      typeof id === 'string' &&
      text.startsWith('window.__ModuleLoader__.load({id:') &&
      text.includes(',factory:require=>{') &&
      text.includes('id:' + JSON.stringify(id)) &&
      text.includes('return module.exports}});')
    checks.push(
      clientCheck(
        'bundle',
        'dist-client/client.js（lazy-CJS factory）',
        bundlePath,
        okFormat ? '' : '产物不是 lazy-CJS factory 格式或模块 id 不是 ' + String(id) + '（先跑 pnpm build:client）',
      ),
    )
  }
  const passed = checks.filter((item) => item.ok).length
  return {
    root,
    checks,
    passed,
    failed: checks.length - passed,
    ok: passed === checks.length,
    bundleChecked,
    typertChecked,
  }
}

/** 客户端 / Typert 接线自检的报告行（与技能资产那段分开打）。 */
export function formatClientReport(result) {
  const lines = ['# verify-install：客户端与 Typert 接线（./client / ./typert / ./remote 与产物）']
  for (const item of result.checks) {
    lines.push(
      item.ok
        ? `PASS ${item.kind} ${item.name} ${item.path}`
        : `FAIL ${item.kind} ${item.name} ${item.reason}：${item.path}`,
    )
  }
  if (!result.typertChecked) lines.push('# 提示：lib/typert.* 尚未生成，Typert 产物检查跳过（pnpm generate:typert 会产出并自检）')
  if (!result.bundleChecked) lines.push('# 提示：dist-client/client.js 尚未构建，产物格式检查跳过（pnpm build:client 会产出并自检）')
  lines.push(
    `# 结果：${result.passed}/${result.checks.length} 通过，${result.ok ? '退出码 0' : '有 FAIL'}`,
  )
  return lines
}

export function formatReport(result) {
  const lines = [`# verify-install：skills=${result.skillsRoot} 来源=${result.source}`]
  for (const item of result.checks) {
    lines.push(
      item.ok
        ? `PASS ${item.kind} ${item.name} ${item.path}`
        : `FAIL ${item.kind} ${item.name} ${item.reason}：${item.path}`,
    )
  }
  lines.push(`# 结果：${result.passed}/${result.checks.length} 通过，退出码 ${exitCode(result)}`)
  return lines
}

export function exitCode(result) {
  return result.ok ? 0 : 1
}

export function main(argv) {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  if (argv.length > 0) {
    console.error(`[verify-install] 未知参数 "${argv[0]}"：本命令不接受参数，每次检查包内 skills/`)
    return 2
  }

  const targets = { skillsRoot: path.join(repoRoot, 'skills'), source: 'package' }
  if (!isDir(targets.skillsRoot)) {
    console.error(`[verify-install] 包内 skills 目录不存在：${targets.skillsRoot}`)
    return 2
  }

  try {
    const result = verifyInstall(targets)
    for (const line of formatReport(result)) console.log(line)
    const clientResult = verifyClientWiring({ root: repoRoot })
    for (const line of formatClientReport(clientResult)) console.log(line)
    return exitCode(result) === 0 && clientResult.ok ? 0 : 1
  } catch (error) {
    console.error(`[verify-install] 自检异常：${describeError(error)}`)
    return 2
  }
}

function isDirectRun() {
  const invoked = process.argv[1]
  if (invoked === undefined) return false
  const self = fileURLToPath(import.meta.url)
  try {
    return realpathSync(invoked) === realpathSync(self)
  } catch {
    try {
      const [a, b] = [statSync(invoked), statSync(self)]
      return a.dev === b.dev && a.ino === b.ino
    } catch {
      return path.resolve(invoked) === path.resolve(self)
    }
  }
}

if (isDirectRun()) process.exitCode = main(process.argv.slice(2))
