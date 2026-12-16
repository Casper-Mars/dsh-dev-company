# CTO Skill 家族
这页回答：CTO 有哪些 Skill、各自干什么、什么时候读、边界在哪。

## 条目与归属

### cto-adr

- 干什么：做一个技术决策并落成 ADR：该不该做、选哪个、边界、代价与风险、什么证据会推翻、怎么退出。
- 什么时候读：技术选型、架构边界、build vs buy、技术路线、技术债偿还等不可逆决策时。
- 边界：不做实施级技术方案（数据模型、接口、流程）、PRD 编写或开发任务拆解。

### architect-tech-spec

- 干什么：把已评审的 PRD 与 ADR 落成可实施的技术方案：模块、数据、接口、流程、部署与观测。
- 什么时候读：写技术方案、评估可行性与影响面、设计数据 / 接口 / 流程 / 部署 / 观测时。
- 边界：不做业务价值判断、需求取舍、不可逆架构选型与开发任务拆解。

### cto-brief

- 干什么：把技术方案、评审结论或架构决策压成一页决策简报，也能把既有方案降维成可读版。
- 什么时候读：要给不看细节的人拍板、方案太长读不下去、评审前要结论与取舍时。
- 边界：不写完整技术方案，不做代码评审与任务拆解。

### cto-arch-review

- 干什么：评审技术方案或架构设计，判断可实施性、边界是否清楚、风险是否可控，给通过 / 修改 / 驳回结论。
- 什么时候读：评审技术方案、架构评审、设计文档把关时。
- 边界：不写方案、不做技术选型决策与任务拆解。

### cto-code-review

- 干什么：从架构与风险角度评审 PR 或代码变更：边界、契约、数据、安全、可观测性与测试覆盖，不逐行挑格式。
- 什么时候读：代码评审、PR 评审、合并前风险检查时。
- 边界：不替代自动化 lint、不写实现代码、不做需求验收。

### cto-tech-debt

- 干什么：登记、排序与偿还技术债，判断现在还是以后还，把债务转成可评估的风险与计划。
- 什么时候读：技术债登记、排序与偿还计划、遗留系统评估时。
- 边界：不做具体重构实现，不做故障复盘。

### cto-security-review

- 干什么：安全与合规评审：威胁建模、权限边界、数据分级、密钥与依赖风险，出可执行整改项。
- 什么时候读：安全评审、威胁建模、权限与数据合规、依赖漏洞评估时。
- 边界：不执行渗透测试，不修代码。

### cto-incident-review

- 干什么：技术故障复盘：时间线、影响、根因、机制失效与改进项，产出可跟踪的整改计划。
- 什么时候读：故障复盘、事故复盘、postmortem、根因分析时。
- 边界：不做责任认定，不写对外公关稿。

### cto-standards

- 干什么：编写与发布工程技术规范或 RFC，把团队共识变成可执行、可检查的规则，并定义例外与复审机制。
- 什么时候读：写技术规范、编码规范、RFC、团队工程约定时。
- 边界：不做单次技术决策或具体方案设计。

### cto-harness-audit

- 干什么：审查 Agent Harness 层是否覆盖开发、构建、测试、部署所需的工具能力，输出缺口与通过 / 不通过结论。
- 什么时候读：harness 审查、工具链覆盖评估、Agent 开发环境能力盘点时。
- 边界：不做具体技术选型与实施方案设计。

### dev-task-plan

- 干什么：把已评审的 PRD 与技术方案拆成可分配的开发任务计划：负责人、依赖 DAG、里程碑、任务级验收、集成点与风险。
- 什么时候读：拆开发任务、给开发人员分工、排开发计划、协调并行开发、排依赖或里程碑时。
- 边界：不做编码操作拆解（文件、函数、提交顺序），不派发任务，不做技术方案设计本身。

### maintainer

- 干什么：仓库维护分诊：把 issue / 缺陷 / 小改动分成答疑、修复、需求、不做四类，按证据门槛定出口，并约束对外动作。
- 什么时候读：要检查、处理、修复、回复或关闭仓库 issue（GitHub issue / 缺陷报告 / 小改动请求）时先读它。
- 边界：只做只读与静态分析（读 issue、读代码、跑复现命令），不写产品代码、不写 PRD，对外动作按分级走、发布需授权。

## 锚点

- `skills/cto/cto-adr/SKILL.md` — cto-adr 的正文来源（主锚点）
- `skills/cto/architect-tech-spec/SKILL.md` — architect-tech-spec 的正文来源
- `skills/cto/cto-brief/SKILL.md` — cto-brief 的正文来源
- `skills/cto/cto-arch-review/SKILL.md` — cto-arch-review 的正文来源
- `skills/cto/cto-code-review/SKILL.md` — cto-code-review 的正文来源
- `skills/cto/cto-tech-debt/SKILL.md` — cto-tech-debt 的正文来源
- `skills/cto/cto-security-review/SKILL.md` — cto-security-review 的正文来源
- `skills/cto/cto-incident-review/SKILL.md` — cto-incident-review 的正文来源
- `skills/cto/cto-standards/SKILL.md` — cto-standards 的正文来源
- `skills/cto/cto-harness-audit/SKILL.md` — cto-harness-audit 的正文来源
- `skills/cto/dev-task-plan/SKILL.md` — dev-task-plan 的正文来源
- `skills/cto/maintainer/SKILL.md` — maintainer 的正文来源
- `src/roles/cto/domain.ts#CTO_DOMAIN` — 12 条 Skill 的元数据清单
- `tests/domain.spec.ts` — 数量 12 / 10 / 18 / 7 与清单一致的机检
