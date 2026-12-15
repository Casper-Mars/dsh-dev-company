/** `dev-assets-leader`：Leader preset 的领域 Skill 与 persona。 */
import { createAssetsPlugin } from '../../assets.js'
import { LEADER_PERSONA } from './persona.js'
import { LEADER_SKILLS, pickSkills } from './skills.js'

export const name = 'dev-assets-leader'
export const inject: string[] = []

const plugin = createAssetsPlugin(name, pickSkills(LEADER_SKILLS), LEADER_PERSONA)

export const apply = plugin.apply
