/** `pm-assets`：PM preset 的领域 Skill 与 persona。 */
import { createAssetsPlugin } from '../../assets.js'
import { sharedWorkflowSkill } from '../../shared-skills.js'
import { PM_DOMAIN } from './domain.js'
import { PM_PERSONA } from './persona.js'

export const name = 'pm-assets'
export const inject: string[] = []

const plugin = createAssetsPlugin(name, [...PM_DOMAIN.skills, sharedWorkflowSkill()], PM_PERSONA)

export const apply = plugin.apply
