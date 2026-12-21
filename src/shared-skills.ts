/**
 * 跨角色共享 Skill（不隶属于单个角色 domain，由多个入口 preset 的 assets 插件共同注册）。
 */
import { fileURLToPath } from 'node:url'
import type { FirmwareSkill } from './firmware.js'

/** 工作流转目录 Skill 名（注册、断言、名单共用这一份）。 */
export const WORKFLOW_SKILL_NAME = 'dev-company-workflow'

/** 取共享工作流转 Skill 的元数据（源文件在 `skills/shared/dev-company-workflow`）。 */
export function sharedWorkflowSkill(): FirmwareSkill {
  return {
    name: WORKFLOW_SKILL_NAME,
    dir: fileURLToPath(new URL('../skills/shared/dev-company-workflow', import.meta.url)),
  }
}
