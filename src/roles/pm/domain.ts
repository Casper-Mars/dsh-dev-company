/**
 * `pm` 领域数据：Skill 元数据与 PM 人设，不依赖任何外部领域包。
 *
 * 单包声明 11 个只读 Skill，覆盖 PM 完整价值链：洞察 → 定义 → 排序 → 交接 →
 * 发布 → 度量 → 复盘，外加市场、仓库运营与组织沟通。{@link PMSkill} 只存元数据
 * （name / dir），SKILL.md 正文由加载器从 `dir/SKILL.md` 读取，
 * 正文不内联进 `src/`。
 *
 * `dir` 一律由 `import.meta.url` 推导为**绝对路径**：源码态 `src/domain.ts`
 * 与编译态 `dist-server/domain.js` 都解析到包根的 `skills/<name>`。
 */
import { fileURLToPath } from 'node:url'
import { PM_PERSONA } from './persona.js'

/** 领域内单个 Skill 的元数据（正文不入库，由加载器从 `dir/SKILL.md` 读取）。 */
export interface PMSkill {
  /** Skill 名，必须与目录名及 frontmatter.name 一致。 */
  readonly name: string
  /** Skill 目录的绝对路径。 */
  readonly dir: string
}

/** `pm` 领域数据。 */
export interface PMDomain {
  /** 领域标识。 */
  readonly id: 'pm'
  /** 领域版本（与 package.json 版本解耦，随领域契约变更递增）。 */
  readonly version: string
  /** 展示名。 */
  readonly displayName: string
  /** PM 人设正文（主会话常驻）。 */
  readonly personaMarkdown: string
  /** 领域提供的全部 Skill（单一列表，顺序稳定便于 review diff）。 */
  readonly skills: readonly PMSkill[]
}

/** Skill 目录绝对路径：`<包根>/skills/<name>`（源码态 / 编译态同一语义）。 */
function skillDir(name: string): string {
  return fileURLToPath(new URL(`../../../skills/pm/${name}`, import.meta.url))
}

/** 声明一个 Skill：name / dir 一次写全，dir 不允许调用方手拼。 */
function skill(name: string): PMSkill {
  return { name, dir: skillDir(name) }
}

/** `pm` 领域：11 个只读 Skill + PM 人设。 */
export const PM_DOMAIN: PMDomain = {
  id: 'pm',
  version: '0.5.0',
  displayName: 'PM Domain',
  personaMarkdown: PM_PERSONA,
  skills: [
    skill('pm-discovery'),
    skill('pm-prd'),
    skill('pm-brief'),
    skill('pm-prioritize'),
    skill('pm-handoff'),
    skill('pm-metrics'),
    skill('pm-competitive'),
    skill('pm-launch'),
    skill('pm-stakeholder'),
    skill('pm-retro'),
  ],
}
