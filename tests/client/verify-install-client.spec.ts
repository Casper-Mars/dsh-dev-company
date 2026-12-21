/**
 * `scripts/verify-install.mjs` 的客户端接线部分（新增的 `./client` 导出与 bundle 资产）：
 * 导出 / 文件清单 / dsh.client / 构建脚本，以及已构建产物的 lazy-CJS factory 格式。
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  CLIENT_BUNDLE_EXPORT,
  CLIENT_REQUIRED_INJECT,
  formatClientReport,
  verifyClientWiring,
} from '../../scripts/verify-install.mjs'

const ROOT = fileURLToPath(new URL('../..', import.meta.url))

function makePackage(overrides = {}) {
  return {
    name: '@casper-mars/dsh-dev-company',
    exports: { './client': { default: CLIENT_BUNDLE_EXPORT } },
    files: ['dist-server/**/*.js', 'dist-client/client.js'],
    scripts: { build: 'pnpm clean && pnpm typecheck && pnpm build:client', 'build:client': 'node scripts/build-client.mjs' },
    dsh: { client: { platform: 'web', inject: [...CLIENT_REQUIRED_INJECT] } },
    ...overrides,
  }
}

function tempRoot(manifest = makePackage()) {
  const root = mkdtempSync(path.join(tmpdir(), 'dev-company-verify-client-'))
  writeFileSync(path.join(root, 'package.json'), JSON.stringify(manifest, null, 2))
  mkdirSync(path.join(root, 'scripts'), { recursive: true })
  writeFileSync(path.join(root, 'scripts', 'build-client.mjs'), '// stub\n')
  return root
}

function goodBundle(name = '@casper-mars/dsh-dev-company'): string {
  return (
    'window.__ModuleLoader__.load({id:' +
    JSON.stringify(name) +
    ',factory:require=>{var module={exports:{}};var exports=module.exports;exports.apply=apply;return module.exports}});\n'
  )
}

describe('verifyClientWiring', () => {
  it('包里真实的接线全过（仓库根，产物没构建也不失败）', () => {
    const result = verifyClientWiring({ root: ROOT, bundleFile: path.join(ROOT, 'dist-client', '__not-built__.js') })
    expect(result.checks.filter((item: { ok: boolean }) => !item.ok)).toEqual([])
    expect(result.ok).toBe(true)
    expect(result.bundleChecked).toBe(false)
    expect(result.checks.map((item: { name: string }) => item.name)).toEqual([
      "exports['./client']",
      'files 列出客户端产物',
      'dsh.client 声明',
      'build:client 脚本',
    ])
    expect(formatClientReport(result).join('\n')).toContain('产物格式检查跳过')
  })

  it('产物在时查 lazy-CJS factory 格式（id = 包名、return module.exports）', () => {
    const root = tempRoot()
    try {
      const bundleFile = path.join(root, 'client.js')
      writeFileSync(bundleFile, goodBundle())
      const ok = verifyClientWiring({ root, bundleFile })
      expect(ok.bundleChecked).toBe(true)
      expect(ok.ok).toBe(true)
      expect(ok.passed).toBe(5)
      expect(formatClientReport(ok).join('\n')).toContain('5/5 通过')

      writeFileSync(bundleFile, 'module.exports = { apply(){} }')
      const bad = verifyClientWiring({ root, bundleFile })
      expect(bad.ok).toBe(false)
      expect(bad.checks.find((item: { kind: string }) => item.kind === 'bundle')?.reason).toContain('lazy-CJS factory')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('导出 / 文件清单 / dsh.client / 构建脚本任一不对都算 FAIL', () => {
    const root = tempRoot(
      makePackage({
        exports: { './client': { default: './lib/client.js' } },
        files: ['dist-server/**/*.js'],
        scripts: { build: 'pnpm build:client' },
        dsh: { client: { platform: 'desktop', inject: [] } },
      }),
    )
    try {
      const result = verifyClientWiring({ root, bundleFile: path.join(root, 'missing.js') })
      expect(result.ok).toBe(false)
      expect(result.failed).toBe(4)
      const reasons = result.checks.map((item: { reason: string }) => item.reason).join('\n')
      expect(reasons).toContain('./dist-client/client.js')
      expect(reasons).toContain('files 里没有 dist-client/client.js')
      expect(reasons).toContain('platform=web')
      expect(reasons).toContain('build-client.mjs 缺失或 build:client 没指它')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('仓库 package.json 里 client 导出指向的产物真的由 build:client 产出', () => {
    const manifest = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
    const bundle = manifest.exports['./client'].default
    expect(bundle).toBe(CLIENT_BUNDLE_EXPORT)
    const script = readFileSync(path.join(ROOT, 'scripts', 'build-client.mjs'), 'utf8')
    // 构建脚本默认产物就是导出指的那一个
    expect(script).toContain("DEFAULT_OUTFILE = 'dist-client/client.js'")
  })
})
