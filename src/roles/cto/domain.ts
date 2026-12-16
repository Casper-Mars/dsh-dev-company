/**
 * `cto` 领域数据：Skill 元数据与 CTO 人设，不依赖任何外部领域包。
 *
 * 单包声明 12 个只读 Skill，覆盖 CTO 的完整职责：决策、技术设计、评审、治理、拆任务。
 * 界面设计（UI/UX）已独立为 `dsh-agent-uiux` 包，本包不再声明 ui-* Skill。
 * {@link CTOSkill} 只存元数据（name / dir），SKILL.md 正文由加载器
 * 从 `dir/SKILL.md` 读取，正文不内联进 `src/`。
 *
 * `dir` 一律由 `import.meta.url` 推导为**绝对路径**：源码态 `src/domain.ts`
 * 与编译态 `dist-server/domain.js` 都解析到包根的 `skills/<name>`。
 */
import { fileURLToPath } from 'node:url'
import { CTO_PERSONA } from './persona.js'

/** 领域内单个 Skill 的元数据（正文不入库，由加载器从 `dir/SKILL.md` 读取）。 */
export interface CTOSkill {
  /** Skill 名，必须与目录名及 frontmatter.name 一致。 */
  readonly name: string
  /** Skill 目录的绝对路径。 */
  readonly dir: string
}

/** `cto` 领域数据。 */
export interface CTODomain {
  /** 领域标识。 */
  readonly id: 'cto'
  /** 领域版本（与 package.json 版本解耦，随领域契约变更递增）。 */
  readonly version: string
  /** 展示名。 */
  readonly displayName: string
  /** CTO 人设正文（主会话常驻）。 */
  readonly personaMarkdown: string
  /** 领域提供的全部 Skill（单一列表，顺序稳定便于 review diff）。 */
  readonly skills: readonly CTOSkill[]
}

/** Skill 目录绝对路径：`<包根>/skills/<name>`（源码态 / 编译态同一语义）。 */
function skillDir(name: string): string {
  return fileURLToPath(new URL(`../../../skills/cto/${name}`, import.meta.url))
}

/** 声明一个 Skill：name / dir 一次写全，dir 不允许调用方手拼。 */
function skill(name: string): CTOSkill {
  return { name, dir: skillDir(name) }
}

/** `cto` 领域：12 个只读 Skill + CTO 人设。 */
export const CTO_DOMAIN: CTODomain = {
  id: 'cto',
  version: '0.5.0',
  displayName: 'CTO Domain',
  personaMarkdown: CTO_PERSONA,
  skills: [
    skill('cto-adr'),
    skill('architect-tech-spec'),
    skill('cto-brief'),
    skill('cto-arch-review'),
    skill('cto-code-review'),
    skill('cto-tech-debt'),
    skill('cto-security-review'),
    skill('cto-incident-review'),
    skill('cto-standards'),
    skill('cto-harness-audit'),
    skill('dev-task-plan'),
    skill('maintainer'),
  ],
}
