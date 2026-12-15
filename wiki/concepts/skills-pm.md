# PM Skill 家族
这页回答：PM 有哪些 Skill、各自干什么、什么时候读、边界在哪。

## 条目与归属

### pm-discovery

- 干什么：评估一个想法值不值得做、设计用户访谈、从社区与反馈里挖需求证据、判断信号强弱并画机会树。
- 什么时候读：评估想法、设计访谈、挖需求证据、判断信号强弱、画机会树时。
- 边界：不写 PRD，不做技术选型与实施方案设计。

### pm-prd

- 干什么：为一个需求编写或修订 PRD / PR-FAQ、评审需求文档、补或评审验收条件。
- 什么时候读：写或改 PRD、写 PR-FAQ、评审需求文档、补或评审 AC 时。
- 边界：不做技术选型、架构决策与实施方案设计。

### pm-brief

- 干什么：把需求、PRD 或需求讨论压成一页决策简报（六段结构），也能把既有 PRD 降维成可读版。
- 什么时候读：要给不看细节的人拍板、文档太长读不下去、评审前要结论与取舍时。
- 边界：不写完整 PRD 与验收条件。

### pm-prioritize

- 干什么：给需求排优先级、砍范围、做路线图、给需求池分层，决定先做什么与不做什么。
- 什么时候读：排优先级、砍范围、做 Now-Next-Later 路线图、需求池分层时。
- 边界：不做人日估算，不承诺上线日期。

### pm-handoff

- 干什么：把需求交接给技术与开发、解释需求边界、处理范围变更、切分故事、做产品侧验收。
- 什么时候读：交接开发、解释需求边界、处理变更、切故事、做 UAT 时。
- 边界：不做技术方案设计与代码评审。

### pm-metrics

- 干什么：定义产品指标与口径、设计 A/B 实验、做上线读数。
- 什么时候读：定指标与口径、设计实验、做上线读数时。
- 边界：不做财务报表与基础设施监控。

### pm-competitive

- 干什么：做竞品分析、市场地图、用户分层、定位与定价讨论。
- 什么时候读：竞品分析、市场地图、ICP 分层、定位陈述、定价讨论时。
- 边界：不做技术选型，不写销售话术。

### pm-launch

- 干什么：写发布说明、做发布前检查、决定灰度与回滚、准备销售与客服赋能材料。
- 什么时候读：写 release notes、发布前检查、灰度与回滚方案、发布赋能时。
- 边界：不做代码发布执行与 CI 配置。

### pm-repo-ops

- 干什么：收到 GitHub 仓库事件时处理 issue 与 PR、回复社区、维护需求池标签、写 release note 条目。
- 什么时候读：收到仓库巡检摘要或 webhook 事件、处理新 issue / 评论 / PR、回复社区时。
- 边界：不评审代码、不合并 PR、不承诺排期。

### pm-stakeholder

- 干什么：准备决策材料（决策备忘录）、写周报、处理跨部门冲突、组织评审会。
- 什么时候读：写决策备忘录、周报、处理部门冲突、准备评审会时。
- 边界：不替决策人拍板，不承诺排期。

### pm-retro

- 干什么：上线后复盘、验证假设、对比目标与结果、把结论回填机会树。
- 什么时候读：上线复盘、假设验证、目标与结果对比、结论回填机会树时。
- 边界：没有数据时不做复盘。

## 锚点

- `skills/pm/pm-prd/SKILL.md` — pm-prd 的正文来源（主锚点）
- `skills/pm/pm-discovery/SKILL.md` — pm-discovery 的正文来源
- `skills/pm/pm-brief/SKILL.md` — pm-brief 的正文来源
- `skills/pm/pm-prioritize/SKILL.md` — pm-prioritize 的正文来源
- `skills/pm/pm-handoff/SKILL.md` — pm-handoff 的正文来源
- `skills/pm/pm-metrics/SKILL.md` — pm-metrics 的正文来源
- `skills/pm/pm-competitive/SKILL.md` — pm-competitive 的正文来源
- `skills/pm/pm-launch/SKILL.md` — pm-launch 的正文来源
- `skills/pm/pm-repo-ops/SKILL.md` — pm-repo-ops 的正文来源
- `skills/pm/pm-stakeholder/SKILL.md` — pm-stakeholder 的正文来源
- `skills/pm/pm-retro/SKILL.md` — pm-retro 的正文来源
- `src/roles/pm/domain.ts#PM_DOMAIN` — 11 条 Skill 的元数据清单
- `tests/domain.spec.ts` — 数量 12 / 11 / 18 / 8 与清单一致的机检
