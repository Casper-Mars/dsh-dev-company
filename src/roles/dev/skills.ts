/**
 * dev 角色的 preset 技能面清单（Leader / Developer / Tester / Reviewer）。
 */
import type { FirmwareSkill } from '../../firmware.js'
import { sharedWorkflowSkill, WORKFLOW_SKILL_NAME } from '../../shared-skills.js'
import { DEV_DOMAIN } from './domain.js'

export const STACK_SKILLS = [
  'go',
  'harmony-arkts',
  'node-ts',
  'python',
  'react',
  'react-ui',
  'rust',
] as const

export const LEADER_SKILLS = [
  WORKFLOW_SKILL_NAME,
  'dev-dispatch-contract',
  'dev-environment',
  'dev-quality-gate',
  'dev-release',
  'dev-retro',
  'dev-worktree-git',
] as const

export const DEVELOPER_SKILLS = [
  'dev-code-review',
  'dev-environment',
  'dev-implementation-plan',
  'dev-quality-gate',
  'dev-observability',
  'dev-systematic-debugging',
  'dev-ui-verify',
  ...STACK_SKILLS,
] as const

export const TESTER_SKILLS = [
  'dev-environment',
  'dev-quality-gate',
  'dev-ui-review',
  'dev-ui-verify',
  ...STACK_SKILLS,
] as const

export const REVIEWER_SKILLS = [
  'dev-code-review',
  'dev-environment',
  ...STACK_SKILLS,
] as const

/** 按名字取领域 Skill；名字写错时直接抛错。 */
export function pickSkills(names: readonly string[]): readonly FirmwareSkill[] {
  const byName = new Map([...DEV_DOMAIN.skills, sharedWorkflowSkill()].map((skill) => [skill.name, skill]))
  return names.map((name) => {
    const skill = byName.get(name)
    if (skill === undefined) {
      throw new Error(`[dsh-dev-company] 未知的领域 Skill "${name}"：请检查 assets 清单与 DEV_DOMAIN.skills 是否一致`)
    }
    return skill
  })
}
