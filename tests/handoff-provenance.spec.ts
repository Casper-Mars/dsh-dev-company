/**
 * 交接来源与范围授权（issue #3 / #4 的回归）。
 *
 * 判据：角色之间交接的是「带出处的结论」——需求方原话 / issue 原文才进已定范围，
 * 分诊或上游推断只能进待确认；范围只归需求方，加码与缩水都算越界。
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url))
const read = (rel: string): string => readFileSync(path.join(REPO_ROOT, rel), 'utf8')

describe('交接来源与范围授权', () => {
  it('分诊交接单把原话与推断分栏', () => {
    const note = read('skills/cto/maintainer/assets/triage-note.md')
    expect(note).toContain('已定决策（需求方原话）')
    expect(note).toContain('需求方明确说的不做（需求方原话）')
    expect(note).toContain('建议边界（分诊推断，待需求方确认）')
    expect(note).not.toMatch(/^- 已定决策：/m)
    expect(note).toContain('前两栏没有需求方原话就写「无」')
  })

  it('maintainer 写明来源纪律', () => {
    const skill = read('skills/cto/maintainer/SKILL.md')
    expect(skill).toContain('来源纪律')
    expect(skill).toContain('只写需求方原话或 issue 原文')
    expect(skill).toContain('不得再收窄')
  })

  it('pm-prd 同时防加码与缩水，门禁 4 量来源', () => {
    const skill = read('skills/pm/pm-prd/SKILL.md')
    expect(skill).toContain('不擅自扩大范围，也不擅自缩水')
    expect(skill).toContain('文档的字段、字数、表格形状都不是裁量权的来源')
    expect(skill).toMatch(/\| 4 \| 范围 \| *本期每项指得到需求方原话或 issue 原文/)
    expect(skill).toContain('不许砍已定范围')
  })

  it('cto 人设区分他说的与我说的', () => {
    const persona = read('src/roles/cto/persona.ts')
    expect(persona).toContain('「他说的」和「我说的」')
    expect(persona).toContain('不冒充需求方口径')
  })
})
