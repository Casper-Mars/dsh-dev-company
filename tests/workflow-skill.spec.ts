/**
 * 共享工作流转 Skill 的内容契约：教的是「工作流转」，不是流程引擎。
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { sharedWorkflowSkill, WORKFLOW_SKILL_NAME } from '../src/shared-skills.js'

const SKILL_FILE = fileURLToPath(new URL('../skills/shared/dev-company-workflow/SKILL.md', import.meta.url))
const BODY = readFileSync(SKILL_FILE, 'utf8')

describe('dev-company-workflow Skill', () => {
  it('基本形状：name 与声明一致、正文非空', () => {
    expect(WORKFLOW_SKILL_NAME).toBe('dev-company-workflow')
    expect(sharedWorkflowSkill().name).toBe(WORKFLOW_SKILL_NAME)
    expect(BODY).toContain(`name: ${WORKFLOW_SKILL_NAME}`)
    expect(BODY.replace(/^---[\s\S]*?---/, '').trim().length).toBeGreaterThan(1200)
  })

  it('入口起点：CTO + maintainer，覆盖修复与需求出口', () => {
    for (const token of ['CTO', 'maintainer', '修复工单', '需求工单', '起始点']) {
      expect(BODY, `缺少入口/起点约定：${token}`).toContain(token)
    }
  })

  it('工作目录齐全：修复 / 需求 / 方案 / 拆解 / 设计 / 开发', () => {
    for (const token of ['修复工单', '需求工单', '方案工单', '拆解工单', '设计工单', '开发工单']) {
      expect(BODY, `缺少工作类型：${token}`).toContain(token)
    }
  })

  it('WorkItem 使用约定：六个工具 + 关键字段', () => {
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
    for (const token of ['blocked_by', 'requires_review', 'lease_id', 'output_content', 'outputs', 'in_review']) {
      expect(BODY, `缺少字段约定：${token}`).toContain(token)
    }
  })

  it('角色交接与裁剪：小需求直通、方案/拆解按需、Dev 内部仍用 subagent', () => {
    for (const token of ['xs', 's', 'm', 'l', 'subagent', 'dev-dispatch-contract', '设计工单', 'DoD']) {
      expect(BODY, `缺少流转约定：${token}`).toContain(token)
    }
  })

  it('不是流程引擎：不出现 echuan 阶段/编排/结算概念', () => {
    for (const forbidden of ['orchestrate', 'settle', '阶段推进', '阶段结算']) {
      expect(BODY, `工作流转 Skill 不应出现流程引擎概念：${forbidden}`).not.toContain(forbidden)
    }
  })
})
