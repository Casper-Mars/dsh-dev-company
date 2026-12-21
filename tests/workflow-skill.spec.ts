/**
 * 共享工作交接 Skill 的内容契约：只讲怎么交接，不重复角色自己的工作流程。
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { sharedWorkflowSkill, WORKFLOW_SKILL_NAME } from '../src/shared-skills.js'
import { CTO_DOMAIN } from '../src/roles/cto/domain.js'
import { PM_DOMAIN } from '../src/roles/pm/domain.js'
import { UIUX_DOMAIN } from '../src/roles/uiux/domain.js'
import { DEV_DOMAIN } from '../src/roles/dev/domain.js'

const SKILL_FILE = fileURLToPath(new URL('../skills/shared/dev-company-workflow/SKILL.md', import.meta.url))
const BODY = readFileSync(SKILL_FILE, 'utf8')

describe('dev-company-workflow Skill', () => {
  it('基本形状：name 与声明一致，是交接能力说明而非全流程手册', () => {
    expect(WORKFLOW_SKILL_NAME).toBe('dev-company-workflow')
    expect(sharedWorkflowSkill().name).toBe(WORKFLOW_SKILL_NAME)
    expect(BODY).toContain(`name: ${WORKFLOW_SKILL_NAME}`)
    expect(BODY.replace(/^---[\s\S]*?---/, '').trim().length).toBeGreaterThan(1000)
    for (const heading of ['## Iron Law', '## 如何判断交接对象', '## 怎么用工具交接', '## 红线与规则', '## 检查清单']) {
      expect(BODY, `缺少章节：${heading}`).toContain(heading)
    }
    expect(BODY, '交接 Skill 不应有“什么时候用”废话章节').not.toContain('## 什么时候用')
    expect(BODY, '交接 Skill 不应有“步骤”章节（角色流程在 persona）').not.toContain('## 步骤')
  })

  it('description 只描述能力与触发场景，不绑工具名与角色', () => {
    const frontmatter = BODY.match(/^---\n([\s\S]*?)\n---/)?.[1] ?? ''
    const description = frontmatter.split('\n').find((line) => line.startsWith('description:')) ?? ''
    expect(description.length).toBeGreaterThan(30)
    expect(description).not.toMatch(/workitem_[a-z]+/)
    expect(description).not.toContain('CTO')
    expect(description).not.toContain('PM')
    expect(description).toContain('工作交接与流转')
  })

  it('如何判断交接对象：下游 / 交回发起人 / 依赖阻塞 / 问人', () => {
    for (const token of ['下一个承接角色', '发起工单的人', 'blocked_by', 'human', '工作', '`done`']) {
      expect(BODY, `缺少交接对象判断：${token}`).toContain(token)
    }
  })

  it('工具使用与交接模板齐全', () => {
    for (const tool of [
      'workitem_list',
      'workitem_get',
      'workitem_create',
      'workitem_update',
      'workitem_submit',
      'workitem_cancel',
    ]) {
      expect(BODY, `缺少工具说明：${tool}`).toContain(tool)
    }
    for (const token of [
      '类型：',
      '目标：',
      '来源与背景：',
      '输入材料：',
      '交付要求：',
      '验收：',
      '约束：',
      'output_content',
      'outputs',
      'lease_id',
      'lease_lost',
    ]) {
      expect(BODY, `缺少交接字段：${token}`).toContain(token)
    }
  })

  it('规则与红线：人工审核、阻塞解锁、单承接人、交完即停', () => {
    for (const token of ['requires_review', 'in_review', '同一时刻只能有一个承接人', '不替下一个承接人开工', '只交下一站']) {
      expect(BODY, `缺少规则/红线：${token}`).toContain(token)
    }
  })

  it('是通用 Skill：正文不耦合具体角色与入口分工（分工写在 persona）', () => {
    for (const roleName of ['CTO', 'PM', 'UIUX', 'Dev Leader', 'maintainer', 'subagent', 'dev-dispatch-contract']) {
      expect(BODY, `通用 Skill 不应耦合角色/入口：${roleName}`).not.toContain(roleName)
    }
  })

  it('入口角色 persona 都有流程蓝图与交接对象列表', () => {
    const personas = [
      ['cto', CTO_DOMAIN.personaMarkdown],
      ['pm', PM_DOMAIN.personaMarkdown],
      ['uiux', UIUX_DOMAIN.personaMarkdown],
      ['dev-leader', DEV_DOMAIN.personaMarkdown],
    ] as const
    for (const [role, persona] of personas) {
      expect(persona, `${role} persona 缺少流程蓝图章节`).toContain('## 流程蓝图与交接对象')
      for (const token of ['需求（`pm`）', '技术方案', 'UI/UX', '需求 → UI/UX → 技术方案', '需求 → 技术方案 → UI/UX', '`dev`', '`human`', 'dev-company-workflow']) {
        expect(persona, `${role} persona 缺少流程/交接对象：${token}`).toContain(token)
      }
    }
  })

  it('不是流程引擎：不出现 echuan 阶段/编排/结算概念', () => {
    for (const forbidden of ['orchestrate', 'settle', '阶段推进', '阶段结算']) {
      expect(BODY, `工作交接 Skill 不应出现流程引擎概念：${forbidden}`).not.toContain(forbidden)
    }
  })
})
