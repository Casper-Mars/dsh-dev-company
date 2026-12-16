/** `dev-assets-tester`：Tester preset 的领域 Skill 与人设。 */
import { createAssetsPlugin } from '../../assets.js'
import { TESTER_PERSONA } from './persona.js'
import { pickSkills, TESTER_SKILLS } from './skills.js'

export const name = 'dev-assets-tester'
export const inject: string[] = []

const plugin = createAssetsPlugin(name, pickSkills(TESTER_SKILLS), TESTER_PERSONA)

export const apply = plugin.apply
