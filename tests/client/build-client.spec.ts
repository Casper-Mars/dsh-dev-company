/**
 * 客户端 bundle 构建（`scripts/build-client.mjs`）的契约：lazy-CJS factory 格式、模块 id、external 与 package 接线。
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  checkBundleFormat,
  readPackageName,
  wrapLazyCjs,
  buildClient,
} from '../../scripts/build-client.mjs'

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
  it('buildClient 产出格式自检通过的 bundle：只 external react、import 到面板导出', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dev-company-client-build-'))
    try {
      const outfile = path.join(dir, 'client.js')
      const result = await buildClient({ root: ROOT, outfile })
      expect(result.id).toBe('@casper-mars/dsh-dev-company')
      const text = readFileSync(outfile, 'utf8')
      expect(text).toBe(result.text)
      expect(checkBundleFormat(text, result.id)).toEqual({ ok: true })
      // 共享平台模块表里的 react 必须留作 external（`require("react")`），不打进包
      expect(text).toContain('require("react")')
      // 面板入口被编进去（apply 注册 sidebar.panellist 与 main；数据走 connection.rpc.call 的 /dev-company 通道）
      expect(text).toContain('sidebar.panellist')
      expect(text).toContain('/dev-company')
      expect(text).toContain('rpc.call(')
      // 只打客户端半：宿主侧模块（数据服务 / 数据库 / node:crypto）不许进 bundle
      expect(text).not.toContain('node:crypto')
      expect(text).not.toContain('createDevCompanyDataService')
      expect(text).not.toContain('node:sqlite')
      expect(text).toContain('return module.exports}});')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('package.json 的 client 导出 / 文件清单 / dsh.client 声明对齐产物路径', () => {
    const manifest = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as {
      exports: Record<string, unknown>
      files: string[]
      dsh: { client: { platform: string; inject: string[] } }
      scripts: Record<string, string>
    }
    expect(manifest.exports['./client']).toEqual({ default: './dist-client/client.js' })
    expect(manifest.files).toContain('dist-client/client.js')
    expect(manifest.dsh.client.platform).toBe('web')
    expect(manifest.dsh.client.inject).toEqual(
      expect.arrayContaining([
        '@deepseek-ai/dsh-client-connection',
        '@deepseek-ai/dsh-client-ui-layout',
        '@deepseek-ai/dsh-client-ui-sidebar',
      ]),
    )
    expect(manifest.scripts['build:client']).toBe('node scripts/build-client.mjs')
    expect(manifest.scripts.build).toContain('build:client')
  })
})
