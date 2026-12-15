/** `dev-assets-tester`：Tester preset 的领域 Skill。 */
import { createAssetsPlugin } from '../../assets.js'
import { pickSkills, TESTER_SKILLS } from './skills.js'

export const name = 'dev-assets-tester'
export const inject: string[] = []

const plugin = createAssetsPlugin(name, pickSkills(TESTER_SKILLS))

export const apply = plugin.apply
