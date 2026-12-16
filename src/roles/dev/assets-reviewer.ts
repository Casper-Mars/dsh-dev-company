/** `dev-assets-reviewer`：Reviewer preset 的领域 Skill 与人设。 */
import { createAssetsPlugin } from '../../assets.js'
import { REVIEWER_PERSONA } from './persona.js'
import { pickSkills, REVIEWER_SKILLS } from './skills.js'

export const name = 'dev-assets-reviewer'
export const inject: string[] = []

const plugin = createAssetsPlugin(name, pickSkills(REVIEWER_SKILLS), REVIEWER_PERSONA)

export const apply = plugin.apply
