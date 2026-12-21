/** `cto-assets`：CTO preset 的领域 Skill 与 persona。 */
import { createAssetsPlugin } from '../../assets.js'
import { sharedWorkflowSkill } from '../../shared-skills.js'
import { CTO_DOMAIN } from './domain.js'
import { CTO_PERSONA } from './persona.js'

export const name = 'cto-assets'
export const inject: string[] = []

const plugin = createAssetsPlugin(name, [...CTO_DOMAIN.skills, sharedWorkflowSkill()], CTO_PERSONA)

export const apply = plugin.apply
