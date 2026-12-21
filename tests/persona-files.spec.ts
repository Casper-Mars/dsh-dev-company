/**
 * 入口角色人设：正文只住在 Markdown 文件里，`persona.ts` 只导出读入后的 TS 常量。
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { CTO_PERSONA } from '../src/roles/cto/persona.js'
import { PM_PERSONA } from '../src/roles/pm/persona.js'
import { UIUX_PERSONA } from '../src/roles/uiux/persona.js'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const normalize = (text: string): string => text.replace(/\r\n/g, '\n').replace(/\n+$/, '')

describe('入口角色 persona 以 Markdown 文件为唯一正文', () => {
  for (const [role, constant] of [
    ['cto', CTO_PERSONA],
    ['pm', PM_PERSONA],
    ['uiux', UIUX_PERSONA],
  ] as const) {
    it(`${role}/persona.md 存在且与导出的常量一致`, () => {
      const md = readFileSync(path.join(ROOT, 'src/roles', role, 'persona.md'), 'utf8')
      expect(md.trim().length).toBeGreaterThan(500)
      expect(normalize(md)).toBe(constant)
    })
  }

  it('三份 persona.ts 不再内联逐行字符串数组', () => {
    for (const role of ['cto', 'pm', 'uiux']) {
      const ts = readFileSync(path.join(ROOT, 'src/roles', role, 'persona.ts'), 'utf8')
      expect(ts, role).not.toContain('.join(')
      expect(ts, role).toContain('persona.md')
    }
  })
})
