/** `dev-assets-developer`：Developer preset 的领域 Skill。 */
import { createAssetsPlugin } from '../../assets.js'
import { DEVELOPER_SKILLS, pickSkills } from './skills.js'

export const name = 'dev-assets-developer'
export const inject: string[] = []

const plugin = createAssetsPlugin(name, pickSkills(DEVELOPER_SKILLS))

export const apply = plugin.apply
