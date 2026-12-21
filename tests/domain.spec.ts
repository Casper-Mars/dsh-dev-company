/**
 * 四个领域数据、48 个角色 Skill 与 1 个共享工作流转 Skill 的完整性。
 */
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { buildFirmwareSkillRegistration, parseFirmwareSkillMarkdown } from '../src/firmware.js'
import { CTO_DOMAIN } from '../src/roles/cto/domain.js'
import { PM_DOMAIN } from '../src/roles/pm/domain.js'
import { DEV_DOMAIN } from '../src/roles/dev/domain.js'
import { UIUX_DOMAIN } from '../src/roles/uiux/domain.js'
import { ROLE_SKILLS, SHARED_SKILLS } from '../scripts/verify-install.mjs'
import { sharedWorkflowSkill } from '../src/shared-skills.js'

const ROOT = fileURLToPath(new URL('..', import.meta.url))

const DOMAINS = {
  cto: CTO_DOMAIN,
  pm: PM_DOMAIN,
  dev: DEV_DOMAIN,
  uiux: UIUX_DOMAIN,
} as const

describe('领域 Skill 清单', () => {
  it('数量：cto 12 / pm 10 / dev 19 / uiux 7，合计 48', () => {
    expect(CTO_DOMAIN.skills).toHaveLength(12)
    expect(PM_DOMAIN.skills).toHaveLength(10)
    expect(DEV_DOMAIN.skills).toHaveLength(19)
    expect(UIUX_DOMAIN.skills).toHaveLength(7)
    expect(Object.values(DOMAINS).reduce((sum, domain) => sum + domain.skills.length, 0)).toBe(48)
  })

  it('各角色清单与 verify-install 的 ROLE_SKILLS 逐项一致', () => {
    for (const [role, domain] of Object.entries(DOMAINS)) {
      expect(domain.skills.map((skill) => skill.name)).toEqual([...ROLE_SKILLS[role as keyof typeof ROLE_SKILLS]])
    }
  })

  it('全包 48 个角色 Skill + 1 个共享 Skill 名不重复', () => {
    const all = [
      ...Object.values(DOMAINS).flatMap((domain) => domain.skills.map((skill) => skill.name)),
      ...SHARED_SKILLS,
    ]
    expect(all).toHaveLength(49)
    expect(new Set(all).size).toBe(all.length)
  })

  it('共享工作流转 Skill 存在、可解析且不在角色 domain 里', () => {
    const skill = sharedWorkflowSkill()
    expect(SHARED_SKILLS).toContain(skill.name)
    expect(skill.dir).toBe(path.join(ROOT, 'skills', 'shared', 'dev-company-workflow'))
    expect(existsSync(skill.dir)).toBe(true)
    const parsed = parseFirmwareSkillMarkdown(readFileSync(path.join(skill.dir, 'SKILL.md'), 'utf8'), skill.dir)
    expect(parsed.name).toBe(skill.name)
    expect(parsed.description.length).toBeGreaterThan(0)
    expect(parsed.description).not.toContain('\n')
    expect(Object.keys(skill).sort()).toEqual(['dir', 'name'])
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
        expect(parsed.description).not.toContain('\n')
        expect(parsed.content.trim().length).toBeGreaterThan(0)
      }
    }
  })

  it('注册信息里的 description 就是 frontmatter 那一句（领域清单不再存描述，没有第二处可漂）', () => {
    for (const [role, domain] of Object.entries(DOMAINS)) {
      for (const skill of domain.skills) {
        const raw = readFileSync(path.join(skill.dir, 'SKILL.md'), 'utf8')
        const parsed = parseFirmwareSkillMarkdown(raw, skill.dir)
        expect(buildFirmwareSkillRegistration(skill).description, `${role}/${skill.name}`).toBe(parsed.description)
        // 领域清单只留 name 与 dir——这是「description 只在 skill 里」的机检落点
        expect(Object.keys(skill).sort()).toEqual(['dir', 'name'])
      }
    }
  })

  it('四份 persona 非空且以 # 标题开头', () => {
    expect(CTO_DOMAIN.personaMarkdown.startsWith('# ')).toBe(true)
    expect(PM_DOMAIN.personaMarkdown.startsWith('# ')).toBe(true)
    expect(DEV_DOMAIN.personaMarkdown.startsWith('# ')).toBe(true)
    expect(UIUX_DOMAIN.personaMarkdown.startsWith('# ')).toBe(true)
  })
})
