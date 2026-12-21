/**
 * `scripts/verify-install.mjs` 的客户端 / Typert 接线部分：`./client`、`./typert`、`./remote`、`./types` 导出、
 * `files` 清单、`dsh.client` 声明、构建 / 生成脚本，以及已构建产物（官方生成器抬头 + lazy-CJS factory）。
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  CLIENT_BUNDLE_EXPORT,
  CLIENT_REQUIRED_INJECT,
  TYPERT_ARTIFACT_FILES,
  TYPERT_EXPORTS,
  TYPERT_GENERATED_HEADER,
  formatClientReport,
  verifyClientWiring,
} from '../../scripts/verify-install.mjs'

const ROOT = fileURLToPath(new URL('../..', import.meta.url))
const PACKAGE_NAME = '@casper-mars/dsh-dev-company'

function makePackage(overrides: Record<string, unknown> = {}) {
  return {
    name: PACKAGE_NAME,
    exports: {
      './client': { default: CLIENT_BUNDLE_EXPORT },
      './types': { types: './dist-server/types/shared/web-types.d.ts', default: './dist-server/shared/web-types.js' },
      './typert': { ...TYPERT_EXPORTS['./typert'] },
      './remote': { ...TYPERT_EXPORTS['./remote'] },
    },
    files: ['dist-server/**/*.js', 'dist-client/client.js', ...TYPERT_ARTIFACT_FILES],
    scripts: {
      build: 'pnpm clean && pnpm typecheck && pnpm build:client',
      'build:client': 'node scripts/generate-typert.mjs && node scripts/build-client.mjs',
      'generate:typert': 'node scripts/generate-typert.mjs',
      typecheck: 'node scripts/generate-typert.mjs && tsc -p tsconfig.json --noEmit',
    },
    dsh: { client: { platform: 'web', inject: [...CLIENT_REQUIRED_INJECT] } },
    ...overrides,
  }
}

function tempRoot(manifest: Record<string, unknown> = makePackage()) {
  const root = mkdtempSync(path.join(tmpdir(), 'dev-company-verify-client-'))
  writeFileSync(path.join(root, 'package.json'), JSON.stringify(manifest, null, 2))
  mkdirSync(path.join(root, 'scripts'), { recursive: true })
  writeFileSync(path.join(root, 'scripts', 'build-client.mjs'), '// stub\n')
  writeFileSync(path.join(root, 'scripts', 'generate-typert.mjs'), '// stub\n')
  return root
}

function writeTypertArtifacts(root: string, name = PACKAGE_NAME): void {
  const dir = path.join(root, 'lib')
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, 'typert.host.js'), '/* ' + TYPERT_GENERATED_HEADER + ' from FaceModel — do not edit. */\nexport const TYPERT = {}\n')
  writeFileSync(
    path.join(dir, 'typert.remote-client.js'),
    '/* ' + TYPERT_GENERATED_HEADER + ' from the Host FaceModel — do not edit. */\nexport const TYPERT_REMOTE = { package: ' +
      JSON.stringify(name) +
      ', descriptors: [] }\nexport default TYPERT_REMOTE\n',
  )
}

function goodBundle(name = PACKAGE_NAME): string {
  return (
    'window.__ModuleLoader__.load({id:' +
    JSON.stringify(name) +
    ',factory:require=>{var module={exports:{}};var exports=module.exports;exports.apply=apply;return module.exports}});\n'
  )
}

describe('verifyClientWiring', () => {
  it('包里真实的接线全过（仓库根；产物没构建时对应项跳过）', () => {
    const result = verifyClientWiring({
      root: ROOT,
      typertDir: path.join(ROOT, 'lib', '__not-generated__'),
      bundleFile: path.join(ROOT, 'dist-client', '__not-built__.js'),
    })
    expect(result.checks.filter((item: { ok: boolean }) => !item.ok)).toEqual([])
    expect(result.ok).toBe(true)
    expect(result.typertChecked).toBe(false)
    expect(result.bundleChecked).toBe(false)
    const names = result.checks.map((item: { name: string }) => item.name)
    expect(names).toEqual([
      "exports['./client']",
      'files 列出客户端产物',
      'dsh.client 声明',
      "exports['./typert']",
      "exports['./remote']",
      "exports['./types']（Remote 边界类型出口）",
      'files 列出 Typert 生成产物',
      'build:client 脚本',
      'generate:typert 脚本（且 typecheck 先跑它）',
    ])
    const report = formatClientReport(result).join('\n')
    expect(report).toContain('Typert 产物检查跳过')
    expect(report).toContain('产物格式检查跳过')
  })

  it('仓库里的客户端 / Typert 接线真的对（不看产物也在的路径）', () => {
    const manifest = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
    expect(manifest.exports['./typert']).toEqual(TYPERT_EXPORTS['./typert'])
    expect(manifest.exports['./remote']).toEqual(TYPERT_EXPORTS['./remote'])
    expect(manifest.exports['./types']).toBeDefined()
    for (const file of TYPERT_ARTIFACT_FILES) expect(manifest.files).toContain(file)
    expect(manifest.dsh.client.inject).toEqual(expect.arrayContaining([...CLIENT_REQUIRED_INJECT]))
    expect(manifest.scripts['generate:typert']).toBe('node scripts/generate-typert.mjs')
    expect(manifest.scripts.typecheck.startsWith('node scripts/generate-typert.mjs && ')).toBe(true)
    // 生成产物存在时，必须是官方生成器产物
    const typert = verifyClientWiring({ root: ROOT })
    const artifact = typert.checks.find((item: { name: string }) => item.name === 'lib/typert.*（官方生成器产物）')
    if (typert.typertChecked) expect(artifact?.ok).toBe(true)
    expect(typert.ok).toBe(true)
  })

  it('产物在时：查官方生成器抬头 + TYPERT_REMOTE，以及 lazy-CJS bundle', () => {
    const root = tempRoot()
    try {
      writeTypertArtifacts(root)
      const bundleFile = path.join(root, 'client.js')
      writeFileSync(bundleFile, goodBundle())
      const ok = verifyClientWiring({ root, bundleFile })
      expect(ok.typertChecked).toBe(true)
      expect(ok.bundleChecked).toBe(true)
      expect(ok.ok).toBe(true)
      expect(ok.passed).toBe(ok.checks.length)
      expect(ok.passed).toBe(11)
      expect(formatClientReport(ok).join('\n')).toContain('11/11 通过')

      // 手写 / 伪造的产物：没有生成器抬头就 FAIL
      writeFileSync(path.join(root, 'lib', 'typert.host.js'), 'export const TYPERT = {}\n')
      const badTypert = verifyClientWiring({ root, bundleFile })
      expect(badTypert.ok).toBe(false)
      expect(badTypert.checks.find((item: { name: string }) => item.name === 'lib/typert.*（官方生成器产物）')?.reason).toContain(
        '官方生成器抬头',
      )
      writeTypertArtifacts(root)

      writeFileSync(bundleFile, 'module.exports = { apply(){} }')
      const badBundle = verifyClientWiring({ root, bundleFile })
      expect(badBundle.ok).toBe(false)
      expect(badBundle.checks.find((item: { kind: string }) => item.kind === 'bundle')?.reason).toContain('lazy-CJS factory')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('导出 / 文件清单 / dsh.client / 脚本任一不对都算 FAIL', () => {
    const root = tempRoot(
      makePackage({
        exports: {
          './client': { default: './lib/client.js' },
          './typert': { types: './lib/typert.host.d.ts', default: './dist/typert.host.js' },
        },
        files: ['dist-server/**/*.js'],
        scripts: { build: 'pnpm build:client', 'build:client': 'node scripts/build-client.mjs' },
        dsh: { client: { platform: 'desktop', inject: [] } },
      }),
    )
    try {
      const result = verifyClientWiring({
        root,
        typertDir: path.join(root, 'missing-lib'),
        bundleFile: path.join(root, 'missing.js'),
      })
      expect(result.ok).toBe(false)
      const reasons = result.checks
        .filter((item: { ok: boolean }) => !item.ok)
        .map((item: { reason: string }) => item.reason)
        .join('\n')
      expect(reasons).toContain('./dist-client/client.js')
      expect(reasons).toContain('files 里没有 dist-client/client.js')
      expect(reasons).toContain('platform=web')
      expect(reasons).toContain("exports['./typert']")
      expect(reasons).toContain("exports['./remote']")
      expect(reasons).toContain("缺 ./types 导出")
      expect(reasons).toContain('files 缺')
      expect(reasons).toContain('generate:typert')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('仓库里 `./typert` / `./remote` 导出指向的路径与生成器写出的路径一致', () => {
    const manifest = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
    expect(manifest.exports['./client'].default).toBe(CLIENT_BUNDLE_EXPORT)
    const generator = readFileSync(path.join(ROOT, 'scripts', 'generate-typert.mjs'), 'utf8')
    expect(generator).toContain('writePackageArtifacts(repoRoot, artifacts)')
    expect(generator).toContain("@deepseek-ai/dsh-typert-generator")
    // 客户端入口挂的是本包 /remote 产物（生成的 typert.remote-client.js）
    const entry = readFileSync(path.join(ROOT, 'src', 'client', 'index.tsx'), 'utf8')
    expect(entry).toContain("from '../../lib/typert.remote-client.js'")
    // 客户端用的命名空间类型来自生成的声明合并（`TypertRemoteNamespaceMap['devCompany']`），不手写结构子集
    const api = readFileSync(path.join(ROOT, 'src', 'client', 'api.ts'), 'utf8')
    expect(api).toContain("TypertRemoteNamespaceMap['devCompany']")
    expect(api).not.toContain('DevCompanyRemoteLike')
  })
})
