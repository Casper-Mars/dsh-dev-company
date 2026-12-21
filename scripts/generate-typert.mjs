/**
 * Typert 生成（`pnpm generate:typert`，`pnpm typecheck` / `pnpm build` 的第一步）：
 * 用官方 `@deepseek-ai/dsh-typert-generator` 从本包的 Host 源码生成严格 Remote 描述符与 codec，
 * 产物落在 `lib/`（`package.json` 的 `./typert` 与 `./remote` 导出指向它们）。
 *
 * 为什么需要一个「工作区脚手架」（`.typert-workspace/`，生成完即删、gitignored）：
 * 官方生成器的 `WorkspaceAnalyzer` 只认 dsh 单仓那种布局——工作区根下有 `tsconfig.host.json`，
 * 参与贡献的包必须在 `<root>/packages/<pkg>` 下（源码在 `<pkg>/src`，导出走 `lib/...`），而且
 * `@deepseek-ai/dsh-typert-protocol` 自己也得是其中一个注册包（生成器按「注册包」判定
 * `@Remote` / `TypertRemoteService` 符号的归属）。本包是独立发布的单包仓库（源码在 `src/`、
 * 编译产物在 `dist-server/`），所以生成前在脚手架里搭最小标准布局：
 * - `packages/dsh-dev-company`：**原样复制**宿主侧源码（`src/` 下所有 .ts，跳过 `src/client/`）+ 一份
 *   只给生成器看的 manifest（包名照旧、导出目标改写成 `lib/...` → 生成器据此把源码定位到 `<pkg>/src/...`）；
 * - `packages/typert-protocol`：从已安装的 `@deepseek-ai/dsh-typert-protocol`（带 `src` 的 0.2.2-rc.5）复制源码，
 *   以协议包自己的名字注册；tsconfig `paths` 把 `@deepseek-ai/dsh-typert-protocol` 指到它的源码，
 *   生成器才能在 `@Remote` 装饰器的符号声明上认出协议包归属；
 * - 产物用 `writePackageArtifacts(repoRoot, artifacts)` 写回仓库根的 `lib/`（不是脚手架里）。
 *
 * 不手写、不伪造产物：产物只有这一个来源（官方生成器）。生成失败原样抛出生成器的
 * `TypertAnalysisError` / `TypertEmitError`，非 0 退出。
 */
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { WorkspaceTypertGenerator, writePackageArtifacts } from '@deepseek-ai/dsh-typert-generator'

/** 仓库根：脚本自身位置的上一级，不看 cwd。 */
export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

/** 生成脚手架目录（生成完删掉；gitignored）。 */
export const workspaceDir = path.join(repoRoot, '.typert-workspace')

/** 脚手架里的两个包目录：本包（贡献方）与协议包（`@Remote` / `TypertRemoteService` 的归属注册包）。 */
const SCAFFOLD_PACKAGE_DIR = path.join(workspaceDir, 'packages', 'dsh-dev-company')
const SCAFFOLD_PROTOCOL_DIR = path.join(workspaceDir, 'packages', 'typert-protocol')

/** 协议包在仓库 node_modules 里的真实目录（解析符号链接，拿到带 `src` 的那份）。 */
function protocolPackageDir() {
  const require = createRequire(path.join(repoRoot, 'package.json'))
  const manifest = require.resolve('@deepseek-ai/dsh-typert-protocol/package.json')
  return path.dirname(manifest)
}

/** 复制宿主侧源码：`src/` 下所有 .ts，跳过 `src/client/`（浏览器半不进 Host ts.Program）。 */
function copyHostSources(fromDir, toDir) {
  mkdirSync(toDir, { recursive: true })
  for (const entry of readdirSync(fromDir, { withFileTypes: true })) {
    const from = path.join(fromDir, entry.name)
    const to = path.join(toDir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'client') continue
      copyHostSources(from, to)
      continue
    }
    if (entry.isFile() && entry.name.endsWith('.ts')) cpSync(from, to)
  }
}

/**
 * 生成器用的 scaffold manifest：包名 / 版本照抄真 manifest，导出目标改写成
 * 「`lib/...` → `src/...`」的映射（生成器只认这个布局），并声明 `./typert` `./remote`
 * 与它们要进 `files`（`validateExport` 会逐条校验）。
 */
function scaffoldManifest(realManifest) {
  return {
    name: realManifest.name,
    version: realManifest.version,
    type: realManifest.type,
    exports: {
      '.': { types: './lib/types/index.d.ts', default: './lib/index.js' },
      './types': { types: './lib/types/shared/web-types.d.ts', default: './lib/shared/web-types.js' },
      './web': { types: './lib/types/web/typert-service.d.ts', default: './lib/web/typert-service.js' },
      './typert': { types: './lib/typert.host.d.ts', default: './lib/typert.host.js' },
      './remote': { types: './lib/typert.remote-client.d.ts', default: './lib/typert.remote-client.js' },
    },
    files: [
      'lib/typert.host.js',
      'lib/typert.host.d.ts',
      'lib/typert.remote-client.js',
      'lib/typert.remote-client.d.ts',
    ],
  }
}

/** 协议包的 scaffold manifest（只为生成器注册它，不进任何发布清单）。 */
function scaffoldProtocolManifest(protocolManifest) {
  return {
    name: protocolManifest.name,
    version: protocolManifest.version,
    type: protocolManifest.type,
    exports: {
      '.': { types: './lib/types/index.d.ts', default: './lib/index.js' },
      './types': { types: './lib/types/types.d.ts', default: './lib/types/types.js' },
      './remote-info': { types: './lib/types/remote-info.d.ts', default: './lib/types/remote-info.js' },
    },
  }
}

/** 两个脚手架包共用的编译选项（照仓库 tsconfig.json，补上协议源码 `.ts` 扩展名 import 要的那两项）。 */
const BASE_COMPILER_OPTIONS = {
  target: 'ES2022',
  module: 'ESNext',
  moduleResolution: 'Bundler',
  lib: ['ES2022'],
  strict: true,
  esModuleInterop: true,
  skipLibCheck: true,
  forceConsistentCasingInFileNames: true,
  resolveJsonModule: true,
  isolatedModules: true,
  allowImportingTsExtensions: true,
  noEmit: true,
  types: ['node'],
}

/** 工作区根的 face aggregate：`references` 指向两个脚手架包，`paths` 把协议包指到它的源码注册。 */
function aggregateConfig() {
  return {
    compilerOptions: {
      ...BASE_COMPILER_OPTIONS,
      rootDir: '.',
      baseUrl: '.',
      paths: {
        '@deepseek-ai/dsh-typert-protocol': ['./packages/typert-protocol/src/index.ts'],
        '@deepseek-ai/dsh-typert-protocol/*': ['./packages/typert-protocol/src/*'],
      },
    },
    references: [
      { path: './packages/typert-protocol/tsconfig.json' },
      { path: './packages/dsh-dev-company/tsconfig.json' },
    ],
  }
}

/** 单个脚手架包的 tsconfig（`include` 只扫它自己的 `src/`）。 */
function packageConfig() {
  return { compilerOptions: BASE_COMPILER_OPTIONS, include: ['src/**/*.ts'] }
}

/** 清掉上一次的脚手架。 */
function cleanWorkspace() {
  rmSync(workspaceDir, { recursive: true, force: true })
}

/** 搭脚手架：复制两边的宿主源码 + 写 tsconfig 与 scaffold manifest。 */
export function prepareWorkspace() {
  cleanWorkspace()
  const realManifest = JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8'))
  copyHostSources(path.join(repoRoot, 'src'), path.join(SCAFFOLD_PACKAGE_DIR, 'src'))
  writeFileSync(
    path.join(SCAFFOLD_PACKAGE_DIR, 'package.json'),
    JSON.stringify(scaffoldManifest(realManifest), null, 2) + '\n',
  )
  writeFileSync(path.join(SCAFFOLD_PACKAGE_DIR, 'tsconfig.json'), JSON.stringify(packageConfig(), null, 2) + '\n')

  const protocolDir = protocolPackageDir()
  const protocolManifest = JSON.parse(readFileSync(path.join(protocolDir, 'package.json'), 'utf8'))
  const protocolSource = path.join(protocolDir, 'src')
  if (!existsSync(protocolSource)) {
    throw new Error(
      'typert: 已安装的 ' + protocolManifest.name + '@' + protocolManifest.version + ' 不带 src/，生成器要求协议包以注册源码身份在场；请把 @deepseek-ai/dsh-typert-protocol 升到带 src 的版本（0.2.2-rc.5+）',
    )
  }
  copyHostSources(protocolSource, path.join(SCAFFOLD_PROTOCOL_DIR, 'src'))
  writeFileSync(
    path.join(SCAFFOLD_PROTOCOL_DIR, 'package.json'),
    JSON.stringify(scaffoldProtocolManifest(protocolManifest), null, 2) + '\n',
  )
  writeFileSync(path.join(SCAFFOLD_PROTOCOL_DIR, 'tsconfig.json'), JSON.stringify(packageConfig(), null, 2) + '\n')

  writeFileSync(path.join(workspaceDir, 'tsconfig.host.json'), JSON.stringify(aggregateConfig(), null, 2) + '\n')
}

/**
 * 跑生成器并把产物写回仓库根 `lib/`。
 * @returns {{ files: string[], packageCount: number }} 写出的产物文件名（相对 `lib/`）与贡献包数量
 */
export function generateTypertArtifacts() {
  prepareWorkspace()
  const generator = new WorkspaceTypertGenerator(workspaceDir, { checkDiagnostics: false })
  const artifacts = generator.generateContributors(['host'])
  if (artifacts.length === 0) {
    throw new Error('typert: 生成器没有发现贡献包（检查 scaffold manifest 的导出 / 源码里的 @Remote）')
  }
  writePackageArtifacts(repoRoot, artifacts)
  const libDir = path.join(repoRoot, 'lib')
  const files = existsSync(libDir) ? readdirSync(libDir).sort() : []
  return { files, packageCount: artifacts.length }
}

/** CLI 入口：不接受参数。 */
export function main(argv = []) {
  if (argv.length > 0) {
    console.error('[generate-typert] 未知参数 "' + argv[0] + '"：本命令不接受参数')
    return 2
  }
  try {
    const result = generateTypertArtifacts()
    cleanWorkspace()
    console.log(
      '[generate-typert] 生成 ' + result.files.join(' / ') + '（' + String(result.packageCount) + ' 个贡献包，官方 dsh-typert-generator）',
    )
    return 0
  } catch (error) {
    console.error('[generate-typert] 生成失败：' + (error instanceof Error ? error.stack ?? error.message : String(error)))
    return 1
  }
}

function isDirectRun() {
  const invoked = process.argv[1]
  if (invoked === undefined) return false
  return path.resolve(invoked) === path.resolve(fileURLToPath(import.meta.url))
}

if (isDirectRun()) process.exitCode = main(process.argv.slice(2))
