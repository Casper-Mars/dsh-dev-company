/** `dev-assets-reviewer`：Reviewer preset 的领域 Skill。 */
import { createAssetsPlugin } from '../../assets.js'
import { pickSkills, REVIEWER_SKILLS } from './skills.js'

export const name = 'dev-assets-reviewer'
export const inject: string[] = []

const plugin = createAssetsPlugin(name, pickSkills(REVIEWER_SKILLS))

export const apply = plugin.apply
