/**
 * 客户端 bundle 构建（`scripts/build-client.mjs`）的契约：lazy-CJS factory 格式、模块 id、
 * externals（react + zod）与 package 接线（含官方 Typert 产物导出）。
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  CLIENT_EXTERNALS,
  checkBundleFormat,
  readPackageName,
  wrapLazyCjs,
  buildClient,
} from '../../scripts/build-client.mjs'
import { TYPERT_EXPORTS } from '../../scripts/verify-install.mjs'

const ROOT = fileURLToPath(new URL('../..', import.meta.url))

describe('lazy-CJS factory 包装', () => {
  it('产出 window.__ModuleLoader__.load({id,factory:require=>{...return module.exports}})', () => {
    const wrapped = wrapLazyCjs('@casper-mars/dsh-dev-company', 'module.exports = { a: 1 }')
    expect(wrapped.startsWith('window.__ModuleLoader__.load({id:"@casper-mars/dsh-dev-company",factory:require=>{var module={exports:{}};var exports=module.exports;')).toBe(true)
    expect(wrapped).toContain('module.exports = { a: 1 };')
    expect(wrapped).toContain('return module.exports}});')
    expect(checkBundleFormat(wrapped, '@casper-mars/dsh-dev-company')).toEqual({ ok: true })
  })

  it('模块体没有尾分号时补一个', () => {
    expect(wrapLazyCjs('@x/y', 'exports.a = 1')).toContain('exports.a = 1;return module.exports}});')
  })

  it('格式自检拦得住：裸 CJS / id 不符 / 没有返回 exports', () => {
    expect(checkBundleFormat('module.exports = {}', '@x/y').ok).toBe(false)
    expect(checkBundleFormat(wrapLazyCjs('@x/other', 'exports.a = 1'), '@x/y').ok).toBe(false)
    expect(checkBundleFormat('window.__ModuleLoader__.load({id:"@x/y",factory:require=>{return 1}});', '@x/y').ok).toBe(false)
  })

  it('模块 id 取 package.json 的 name（不带 /client 后缀）', () => {
    expect(readPackageName(ROOT)).toBe('@casper-mars/dsh-dev-company')
  })
})

describe('真实构建产物', () => {
  it('buildClient 产出格式自检通过的 bundle：external 只有平台表里的 react / zod，内联本包 /remote 贡献', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dev-company-client-build-'))
    try {
      const outfile = path.join(dir, 'client.js')
      const result = await buildClient({ root: ROOT, outfile })
      expect(result.id).toBe('@casper-mars/dsh-dev-company')
      expect(CLIENT_EXTERNALS).toEqual(['react', 'zod'])
      const text = readFileSync(outfile, 'utf8')
      expect(text).toBe(result.text)
      expect(checkBundleFormat(text, result.id)).toEqual({ ok: true })
      // 共享平台模块表里的 react / zod 必须留作 external，不打进包
      expect(text).toContain('require("react")')
      expect(text).toContain('require("zod")')
      const requires = [...new Set(text.match(/require\("[^"]*"\)/g) ?? [])].sort()
      expect(requires).toEqual(['require("react")', 'require("zod")'])
      // 面板入口 + Typert Remote 挂载都编进去了
      expect(text).toContain('sidebar.panellist')
      expect(text).toContain('$mount')
      expect(text).toContain('devCompany')
      expect(text).toContain('createTypertRemoteInfo')
      // 只打客户端半：宿主侧模块（数据服务 / 数据库 / node:crypto）不许进 bundle
      expect(text).not.toContain('node:crypto')
      expect(text).not.toContain('createDevCompanyDataService')
      expect(text).not.toContain('node:sqlite')
      expect(text).not.toContain('/dev-company')
      expect(text).toContain('return module.exports}});')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('package.json 的 client / typert / remote 导出、文件清单、dsh.client 与脚本对齐产物路径', () => {
    const manifest = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as {
      exports: Record<string, unknown>
      files: string[]
      dsh: { client: { platform: string; inject: string[] } }
      scripts: Record<string, string>
      dependencies: Record<string, string>
      peerDependencies: Record<string, string>
      engines: Record<string, string>
    }
    expect(manifest.exports['./client']).toEqual({ default: './dist-client/client.js' })
    expect(manifest.exports['./typert']).toEqual(TYPERT_EXPORTS['./typert'])
    expect(manifest.exports['./remote']).toEqual(TYPERT_EXPORTS['./remote'])
    expect(manifest.files).toContain('dist-client/client.js')
    expect(manifest.files).toContain('lib/typert.host.js')
    expect(manifest.files).toContain('lib/typert.remote-client.js')
    expect(manifest.dsh.client.platform).toBe('web')
    expect(manifest.dsh.client.inject).toEqual(
      expect.arrayContaining([
        '@deepseek-ai/dsh-api-remotes',
        '@deepseek-ai/dsh-client-ui-layout',
        '@deepseek-ai/dsh-client-ui-sidebar',
      ]),
    )
    expect(manifest.scripts['build:client']).toBe(
      'node scripts/generate-typert.mjs && node scripts/build-client.mjs',
    )
    expect(manifest.scripts['generate:typert']).toBe('node scripts/generate-typert.mjs')
    expect(manifest.scripts.typecheck.startsWith('node scripts/generate-typert.mjs && ')).toBe(true)
    expect(manifest.scripts.test).toContain('generate-typert')
    expect(manifest.scripts.build).toContain('build:client')
    expect(manifest.dependencies.zod).toBe('4.6.6')
    expect(manifest.peerDependencies['@deepseek-ai/dsh-typert-protocol']).toBeDefined()
    // engines 下限与 typert-protocol peer 的硬要求一致
    expect(manifest.engines.dsh).toBe('>=0.2.2-rc.5 <0.3.0')
  })

  it('缺生成的 Typert 产物时 buildClient 给可读提示（而不是让 esbuild 报解析错）', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dev-company-client-build-missing-'))
    try {
      writeFileSync(
        path.join(dir, 'package.json'),
        JSON.stringify({ name: '@casper-mars/dsh-dev-company', type: 'module' }),
      )
      await expect(buildClient({ root: dir, outfile: path.join(dir, 'client.js') })).rejects.toThrow(
        /缺少生成的 Typert 产物 lib\/typert\.remote-client\.js：先跑 pnpm generate:typert/,
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
