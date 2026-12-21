/**
 * `@casper-mars/dsh-dev-company` 包入口：宿主层插件（dev 权限切换）与四个领域数据。
 */
export { name, apply, inject, delegationDepthOf } from './host.js'
export {
  CONFIG_TAG,
  DEFAULT_FILES_DIR,
  DEFAULT_IM_MAX_CARDS,
  DEFAULT_IM_POLL_INTERVAL_MS,
  DEFAULT_LEASE_TTL_MS,
  DEFAULT_MAX_ATTEMPTS,
  DEFAULT_STORE_PATH,
  DEFAULT_TICK_INTERVAL_MS,
  DEV_COMPANY_CONFIG_KEYS,
  DevCompanyConfigError,
  IM_CONFIG_KEYS,
  MIN_TICK_INTERVAL_MS,
  parseDevCompanyConfig,
  parseDurationMs,
  type ResolvedDevCompanyConfig,
  type ResolvedImConfig,
} from './config.js'
export {
  DEV_COMPANY_STACK_KEY,
  DISPOSE_SETTLE_TIMEOUT_MS,
  WAKE_TIMEOUT_MS,
  WIRING_TAG,
  WORKSPACE_WAIT_MS,
  activeWiring,
  createDevCompanyWiring,
  resolveWorkspaceRoot,
  wireDevCompany,
  type DevCompanyStack,
  type DevCompanyWiringOptions,
  type WireDevCompanyOptions,
  type WorkspaceRootProbe,
} from './wiring.js'
export {
  AGENT_ACTOR_PREFIX,
  WORKITEM_TOOL_NAMES,
  PRODUCT_PROJECT_TOOL_NAMES,
  createProductProjectToolDefinitions,
  createWorkitemToolDefinitions,
  currentToolActor,
} from './tools/agent-tools.js'
export { CTO_DOMAIN, type CTODomain, type CTOSkill } from './roles/cto/domain.js'
export { CTO_PERSONA } from './roles/cto/persona.js'
export { PM_DOMAIN, type PMDomain, type PMSkill } from './roles/pm/domain.js'
export { PM_PERSONA } from './roles/pm/persona.js'
export { DEV_DOMAIN, type DevDomain, type DevSkill } from './roles/dev/domain.js'
export { LEADER_PERSONA } from './roles/dev/persona.js'
export { UIUX_DOMAIN, type UIUXDomain, type UIUXSkill } from './roles/uiux/domain.js'
export { UIUX_PERSONA } from './roles/uiux/persona.js'
