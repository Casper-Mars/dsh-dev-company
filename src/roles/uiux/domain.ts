/**
 * `uiux` 领域数据：Skill 元数据与设计师人设，不依赖任何外部领域包。
 *
 * 单包声明 8 个只读 Skill，覆盖 UI/UX 的完整链路：方向定位 → 设计智能推荐 →
 * 设计系统 → 前端品味层 → 线框 → 效果图 → 评审 → 交接。{@link UIUXSkill} 只存
 * 元数据（name / dir），SKILL.md 正文由加载器从 `dir/SKILL.md` 读取，
 * 正文不内联进 `src/`。
 *
 * `dir` 一律由 `import.meta.url` 推导为**绝对路径**：源码态 `src/domain.ts`
 * 与编译态 `dist-server/domain.js` 都解析到包根的 `skills/<name>`。
 */
import { fileURLToPath } from 'node:url'
import { UIUX_PERSONA } from './persona.js'

/** 领域内单个 Skill 的元数据（正文不入库，由加载器从 `dir/SKILL.md` 读取）。 */
export interface UIUXSkill {
  /** Skill 名，必须与目录名及 frontmatter.name 一致。 */
  readonly name: string
  /** Skill 目录的绝对路径。 */
  readonly dir: string
}

/** `uiux` 领域数据。 */
export interface UIUXDomain {
  /** 领域标识。 */
  readonly id: 'uiux'
  /** 领域版本（与 package.json 版本解耦，随领域契约变更递增）。 */
  readonly version: string
  /** 展示名。 */
  readonly displayName: string
  /** 设计师人设正文（主会话常驻）。 */
  readonly personaMarkdown: string
  /** 领域提供的全部 Skill（单一列表，顺序稳定便于 review diff）。 */
  readonly skills: readonly UIUXSkill[]
}

/** Skill 目录绝对路径：`<包根>/skills/<name>`（源码态 / 编译态同一语义）。 */
function skillDir(name: string): string {
  return fileURLToPath(new URL(`../../../skills/uiux/${name}`, import.meta.url))
}

/** 声明一个 Skill：name / dir 一次写全，dir 不允许调用方手拼。 */
function skill(name: string): UIUXSkill {
  return { name, dir: skillDir(name) }
}

/** `uiux` 领域：8 个只读 Skill + 设计师人设。 */
export const UIUX_DOMAIN: UIUXDomain = {
  id: 'uiux',
  version: '0.1.0',
  displayName: 'UI/UX Domain',
  personaMarkdown: UIUX_PERSONA,
  skills: [
    skill('uiux-discovery'),
    skill('uiux-pro'),
    skill('uiux-design-system'),
    skill('uiux-frontend-design'),
    skill('uiux-wireframe'),
    skill('uiux-prototype'),
    skill('uiux-design-review'),
  ],
}
