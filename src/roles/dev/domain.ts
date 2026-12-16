/**
 * `dev` 领域数据：Skill 元数据与 Leader 人设，不依赖任何外部领域包。
 *
 * 设计要点（任务-02）：
 *   - 单一 Skills 列表，取消 `firmwareSkills` / `baseSkills` 二元结构；
 *   - {@link DevSkill} 只存元数据（name / dir），SKILL.md 正文由
 *     加载器从 `dir/SKILL.md` 读取，正文不再内联进 `src/`；
 *   - `dir` 一律由 `import.meta.url` 推导为**绝对路径**：源码态 `src/domain.ts`
 *     与编译态 `dist-server/domain.js` 都解析到包根的 `skills/<name>`。
 */
import { fileURLToPath } from 'node:url'
import { LEADER_PERSONA } from './persona.js'

/** 领域内单个 Skill 的元数据（正文不入库，由加载器从 `dir/SKILL.md` 读取）。 */
export interface DevSkill {
  /** Skill 名，必须与目录名及 frontmatter.name 一致。 */
  readonly name: string
  /** Skill 目录的绝对路径。 */
  readonly dir: string
}

/** `dev` 领域数据。 */
export interface DevDomain {
  /** 领域标识。 */
  readonly id: 'dev'
  /** 领域版本（与 package.json 版本解耦，随领域契约变更递增）。 */
  readonly version: string
  /** 展示名。 */
  readonly displayName: string
  /** Leader 人设正文（主会话常驻）。 */
  readonly personaMarkdown: string
  /** 领域提供的全部 Skill（单一列表，顺序稳定便于 review diff）。 */
  readonly skills: readonly DevSkill[]
}

/** Skill 目录绝对路径：`<包根>/skills/<name>`（源码态 / 编译态同一语义）。 */
function skillDir(name: string): string {
  return fileURLToPath(new URL(`../../../skills/dev/${name}`, import.meta.url))
}

/** 声明一个 Skill：name / dir 一次写全，dir 不允许调用方手拼。 */
function skill(name: string): DevSkill {
  return { name, dir: skillDir(name) }
}

/** `dev` 领域：只读 Skill + Leader 人设。 */
export const DEV_DOMAIN: DevDomain = {
  id: 'dev',
  version: '0.9.0',
  displayName: 'Dev Domain',
  personaMarkdown: LEADER_PERSONA,
  skills: [
    skill('dev-environment'),
    skill('dev-dispatch-contract'),
    skill('dev-quality-gate'),
    skill('dev-worktree-git'),
    skill('dev-implementation-plan'),
    skill('dev-code-review'),
    skill('dev-systematic-debugging'),
    skill('dev-release'),
    skill('dev-observability'),
    skill('dev-ui-verify'),
    skill('dev-ui-review'),
    skill('dev-retro'),
    skill('node-ts'),
    skill('react'),
    skill('react-ui'),
    skill('go'),
    skill('python'),
    skill('harmony-arkts'),
  ],
}
