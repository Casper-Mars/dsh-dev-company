/**
 * 四个领域数据与全部 47 个 Skill 的完整性。
 */
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { parseFirmwareSkillMarkdown } from '../src/firmware.js'
import { CTO_DOMAIN } from '../src/roles/cto/domain.js'
import { PM_DOMAIN } from '../src/roles/pm/domain.js'
import { DEV_DOMAIN } from '../src/roles/dev/domain.js'
import { UIUX_DOMAIN } from '../src/roles/uiux/domain.js'
import { ROLE_SKILLS } from '../scripts/verify-install.mjs'

const ROOT = fileURLToPath(new URL('..', import.meta.url))

const DOMAINS = {
  cto: CTO_DOMAIN,
  pm: PM_DOMAIN,
  dev: DEV_DOMAIN,
  uiux: UIUX_DOMAIN,
} as const

describe('领域 Skill 清单', () => {
  it('数量：cto 12 / pm 10 / dev 18 / uiux 7，合计 47', () => {
    expect(CTO_DOMAIN.skills).toHaveLength(12)
    expect(PM_DOMAIN.skills).toHaveLength(10)
    expect(DEV_DOMAIN.skills).toHaveLength(18)
    expect(UIUX_DOMAIN.skills).toHaveLength(7)
    expect(Object.values(DOMAINS).reduce((sum, domain) => sum + domain.skills.length, 0)).toBe(47)
  })

  it('各角色清单与 verify-install 的 ROLE_SKILLS 逐项一致', () => {
    for (const [role, domain] of Object.entries(DOMAINS)) {
      expect(domain.skills.map((skill) => skill.name)).toEqual([...ROLE_SKILLS[role as keyof typeof ROLE_SKILLS]])
    }
  })

  it('全包 47 个 Skill 名不重复', () => {
    const all = Object.values(DOMAINS).flatMap((domain) => domain.skills.map((skill) => skill.name))
    expect(new Set(all).size).toBe(all.length)
  })

  it('每个 Skill 目录存在、SKILL.md 可解析、frontmatter.name 与声明名一致', () => {
    for (const [role, domain] of Object.entries(DOMAINS)) {
      for (const skill of domain.skills) {
        expect(skill.dir).toBe(path.join(ROOT, 'skills', role, skill.name))
        expect(existsSync(skill.dir), `缺少目录 ${skill.dir}`).toBe(true)
        const raw = readFileSync(path.join(skill.dir, 'SKILL.md'), 'utf8')
        const parsed = parseFirmwareSkillMarkdown(raw, skill.dir)
        expect(parsed.name).toBe(skill.name)
        expect(parsed.description.length).toBeGreaterThan(0)
        expect(parsed.content.trim().length).toBeGreaterThan(0)
        expect(skill.description.length).toBeGreaterThan(0)
      }
    }
  })

  it('声明侧 description 与 frontmatter 逐字一致（模型只看得到声明侧那一份，漂了不报错）', () => {
    for (const [role, domain] of Object.entries(DOMAINS)) {
      for (const skill of domain.skills) {
        const raw = readFileSync(path.join(skill.dir, 'SKILL.md'), 'utf8')
        const parsed = parseFirmwareSkillMarkdown(raw, skill.dir)
        expect(parsed.description, `${role}/${skill.name} 的 description 两处不一致`).toBe(skill.description)
      }
    }
  })

  it('whenToUse 写了边界，description 也必须写（模型看不到 whenToUse，边界会丢）', () => {
    let checked = 0
    for (const [role, domain] of Object.entries(DOMAINS)) {
      for (const skill of domain.skills) {
        const raw = readFileSync(path.join(skill.dir, 'SKILL.md'), 'utf8')
        const parsed = parseFirmwareSkillMarkdown(raw, skill.dir)
        if (!/不用于|不用/.test(parsed.whenToUse)) continue
        checked += 1
        expect(/不用于|不用/.test(skill.description), `${role}/${skill.name} 的边界只写在 whenToUse 里`).toBe(true)
      }
    }
    // 防空转：当前有几条 whenToUse 写了边界，就至少得查过几条
    expect(checked).toBeGreaterThan(0)
  })

  it('四份 persona 非空且以 # 标题开头', () => {
    expect(CTO_DOMAIN.personaMarkdown.startsWith('# ')).toBe(true)
    expect(PM_DOMAIN.personaMarkdown.startsWith('# ')).toBe(true)
    expect(DEV_DOMAIN.personaMarkdown.startsWith('# ')).toBe(true)
    expect(UIUX_DOMAIN.personaMarkdown.startsWith('# ')).toBe(true)
  })
})
