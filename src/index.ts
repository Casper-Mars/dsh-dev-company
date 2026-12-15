/**
 * `@casper-mars/dsh-dev-company` 包入口：宿主层插件（dev 权限切换）与四个领域数据。
 */
export { name, apply, inject, delegationDepthOf } from './host.js'
export { CTO_DOMAIN, type CTODomain, type CTOSkill } from './roles/cto/domain.js'
export { CTO_PERSONA } from './roles/cto/persona.js'
export { PM_DOMAIN, type PMDomain, type PMSkill } from './roles/pm/domain.js'
export { PM_PERSONA } from './roles/pm/persona.js'
export { DEV_DOMAIN, type DevDomain, type DevSkill } from './roles/dev/domain.js'
export { LEADER_PERSONA } from './roles/dev/persona.js'
export { UIUX_DOMAIN, type UIUXDomain, type UIUXSkill } from './roles/uiux/domain.js'
export { UIUX_PERSONA } from './roles/uiux/persona.js'
