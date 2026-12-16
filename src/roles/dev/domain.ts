/**
 * `dev` 领域数据：Skill 元数据与 Leader 人设，不依赖任何外部领域包。
 *
 * 设计要点（任务-02）：
 *   - 单一 Skills 列表，取消 `firmwareSkills` / `baseSkills` 二元结构；
 *   - {@link DevSkill} 只存元数据（name / description / dir），SKILL.md 正文由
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
  /** 模型侧可见的一句话描述（与 frontmatter.description 一致）。 */
  readonly description: string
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

/** 声明一个 Skill：name / description / dir 一次写全，dir 不允许调用方手拼。 */
function skill(name: string, description: string): DevSkill {
  return { name, description, dir: skillDir(name) }
}

/** `dev` 领域：只读 Skill + Leader 人设。 */
export const DEV_DOMAIN: DevDomain = {
  id: 'dev',
  version: '0.9.0',
  displayName: 'Dev Domain',
  personaMarkdown: LEADER_PERSONA,
  skills: [
    skill('dev-environment', 'Agent 侧开发环境管理规程：把「环境定义」存放在工作区的 <workspace>/.agent-env/（既不是项目仓、也不是 $DSH_HOME），开工前先查后建、一 repo 一容器、交付前按账本与 label 双路核销、收尾按固定顺序回收。本技能只教判断与动作（在哪里放、先查什么、怎么复用、怎么核销），不依赖任何随 skill 分发的脚本；技术栈识别与配置编写由 agent 自己完成。不用于纯文档 / 纯阅读任务。'),
    skill('dev-dispatch-contract', 'Leader 派发契约：11 字段上下文卡片（含行为清单与验收分级）、切分任务规则、preset 选择表、Developer/Tester 边界、派发即结束本轮与失败回报格式。'),
    skill('dev-quality-gate', '交付质量门：交付齐备性与代码评审（reviewer）和独立验收（Tester）的分工、按仓库脚本跑三件套、Tester 独立重跑、报告模板与 blocker/major/minor 判定。'),
    skill('dev-worktree-git', '两级分支规范：项目集成分支 feature/<project_id> 收口，每个开发任务一条 task/<任务号> 分支与独立 worktree；任务 PR 合入项目分支，收尾一个 PR 合入默认分支。'),
    skill('dev-implementation-plan', '编码前把任务拆成可执行的小步计划：改哪些文件、接口怎么变、先写什么测试、每步怎么验证。只要用户提到实现计划、编码方案、开工前拆分、任务落地步骤，就使用本技能。不用于需求拆解、技术选型或验收结论。'),
    skill('dev-code-review', '提交前自审或评审同伴代码：正确性、边界、错误处理、测试、安全与可读性，输出可执行的修改项。只要用户提到代码评审、自审、PR 检查、合并前把关，就使用本技能。不用于需求验收、架构决策或格式检查。'),
    skill('dev-systematic-debugging', '系统化排查缺陷：稳定复现、缩小范围、定位根因、修复并补回归测试。只要用户提到调试、排查 bug、定位问题、复现失败，就使用本技能。不用于需求变更、代码评审或性能优化。'),
    skill('dev-release', '准备与执行代码发布：版本号、构建产物、变更记录、灰度与回滚、依赖与安全补丁。只要用户提到发版、发布、上线、版本号、changelog、回滚，就使用本技能。不用于产品发布说明与市场沟通。'),
    skill('dev-observability', '为代码加日志、指标、追踪与告警，让问题能被发现和定位。只要用户提到日志、监控、指标、告警、追踪、可观测性，就使用本技能。不用于业务指标定义与产品分析。'),
    skill('dev-ui-verify', 'UI 黑盒验证流程（L0/L1）：起 dev server、切三档视口、截图、看图判断，并判定是否升级到 L2。不带脚本，不产生仓库内的验证装置。不用于逻辑断言与数据边界（那属于 L2）。'),
    skill('dev-ui-review', '按风险抽样核对 UI 实现与设计契约：默认抽 3 点（主路径/极端态/移动断点），token、状态、对比度、可访问性；输出 file:line 偏差与 blocker/major/minor 分级。不用于功能回归与性能测试。'),
    skill('dev-retro', '任务复盘规范：触发条件、失败模式分类、单变量改进提案格式（现象/证据/预期指标/回滚），禁止把一次性偏好当规则。'),
    skill('node-ts', 'Node / TypeScript 技术栈（package.json、无前端框架）：环境准备、构建、typecheck、vitest/jest 命令、通过口径、失败判据与按栈评审要点。'),
    skill('react', 'React 技术栈（package.json + react 依赖 + vite/next/CRA）：环境准备、构建、typecheck、组件测试与 e2e 命令、通过口径、失败判据与按栈评审要点。'),
    skill('react-ui', '前端 UI 专项（组件契约 / 状态模型 / 可访问性 + L0/L1 黑盒验收）：起 dev server、切视口、截图看图、判定是否升 L2，以及组件代码的按栈评审要点。'),
    skill('go', 'Go 技术栈（go.mod）：环境准备与缓存兜底、构建、gofmt/go vet、go test 命令、通过口径、失败判据与按栈评审要点。'),
    skill('python', 'Python 技术栈（pyproject.toml / requirements.txt）：虚拟环境与锁文件、构建、ruff/mypy、pytest 命令、通过口径、失败判据与按栈评审要点。'),
    skill('harmony-arkts', '鸿蒙 ArkTS 技术栈（build-profile.json5 / oh-package.json5）：DevEco 环境与降级口径、hvigorw 构建与测试、通过口径、失败判据与按栈评审要点。'),
  ],
}
