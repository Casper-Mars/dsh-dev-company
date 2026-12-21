/**
 * 共享工作交接与流转 Skill 的内容契约：是一份可执行的能力说明，不是工作字典。
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { sharedWorkflowSkill, WORKFLOW_SKILL_NAME } from '../src/shared-skills.js'

const SKILL_FILE = fileURLToPath(new URL('../skills/shared/dev-company-workflow/SKILL.md', import.meta.url))
const BODY = readFileSync(SKILL_FILE, 'utf8')

describe('dev-company-workflow Skill', () => {
  it('基本形状：name 与声明一致、正文是一份有步骤的能力说明', () => {
    expect(WORKFLOW_SKILL_NAME).toBe('dev-company-workflow')
    expect(sharedWorkflowSkill().name).toBe(WORKFLOW_SKILL_NAME)
    expect(BODY).toContain(`name: ${WORKFLOW_SKILL_NAME}`)
    expect(BODY.replace(/^---[\s\S]*?---/, '').trim().length).toBeGreaterThan(1500)
    for (const heading of ['## Iron Law', '## 什么时候用', '## 步骤', '## 反模式', '## 检查清单']) {
      expect(BODY, `缺少能力说明章节：${heading}`).toContain(heading)
    }
  })

  it('description 只描述能力与触发场景，不绑具体工具名（新增工具无需改 description）', () => {
    const frontmatter = BODY.match(/^---\n([\s\S]*?)\n---/)?.[1] ?? ''
    const description = frontmatter.split('\n').find((line) => line.startsWith('description:')) ?? ''
    expect(description.length).toBeGreaterThan(30)
    expect(description).not.toMatch(/workitem_[a-z]+/)
    expect(description).toContain('工作交接与流转')
    expect(description).toContain('接到 issue')
  })

  it('步骤可执行：看单 → 判起点 → 做事 → 决定下一站 → 写交接 → 提交即停', () => {
    for (const token of [
      '### 1. 先看单，再动手',
      '### 2. 判断入口与起点',
      '### 3. 用自己的专业能力完成这一单',
      '### 4. 决定下一步交给谁',
      '### 5. 把交接写清楚再提交',
      '### 6. 交完就停',
    ]) {
      expect(BODY, `缺少步骤：${token}`).toContain(token)
    }
  })

  it('入口与流转规则：CTO/maintainer、修复/需求/设计/开发与阻塞', () => {
    for (const token of [
      'maintainer',
      '修复工单',
      '需求工单',
      '方案工单',
      '拆解工单',
      '设计工单',
      '开发工单',
      'blocked_by',
      'subagent',
      'dev-dispatch-contract',
    ]) {
      expect(BODY, `缺少流转规则：${token}`).toContain(token)
    }
  })

  it('交接模板齐全：输入七项与输出证据', () => {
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

  it('六个 WorkItem 工具与人工审核约定齐全', () => {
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
    for (const token of ['requires_review', 'in_review', 'human']) {
      expect(BODY, `缺少审核/人处理约定：${token}`).toContain(token)
    }
  })

  it('不是流程引擎：不出现 echuan 阶段/编排/结算概念', () => {
    for (const forbidden of ['orchestrate', 'settle', '阶段推进', '阶段结算']) {
      expect(BODY, `工作交接 Skill 不应出现流程引擎概念：${forbidden}`).not.toContain(forbidden)
    }
  })
})
