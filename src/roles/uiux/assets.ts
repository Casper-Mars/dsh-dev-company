/** `uiux-assets`：UI/UX preset 的领域 Skill 与 persona。 */
import { createAssetsPlugin } from '../../assets.js'
import { sharedWorkflowSkill } from '../../shared-skills.js'
import { UIUX_DOMAIN } from './domain.js'
import { UIUX_PERSONA } from './persona.js'

export const name = 'uiux-assets'
export const inject: string[] = []

const plugin = createAssetsPlugin(name, [...UIUX_DOMAIN.skills, sharedWorkflowSkill()], UIUX_PERSONA)

export const apply = plugin.apply
