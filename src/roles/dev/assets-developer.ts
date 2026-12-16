/** `dev-assets-developer`：Developer preset 的领域 Skill 与人设。 */
import { createAssetsPlugin } from '../../assets.js'
import { DEVELOPER_PERSONA } from './persona.js'
import { DEVELOPER_SKILLS, pickSkills } from './skills.js'

export const name = 'dev-assets-developer'
export const inject: string[] = []

const plugin = createAssetsPlugin(name, pickSkills(DEVELOPER_SKILLS), DEVELOPER_PERSONA)

export const apply = plugin.apply
