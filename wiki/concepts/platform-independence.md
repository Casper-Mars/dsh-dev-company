# 平台无关性
这页回答：为什么卡片与 Skill 里不许出现平台工具名，平台适配层挂在哪、换平台要动什么。

## 回答什么

- 卡片与 Skill 正文为什么不得依赖平台工具名
- 平台适配层在本仓挂在哪一层、换平台改哪儿
- 兼容面怎么声明、本期哪些平台相关要求有意悬空

## 结论

结论一：判据写在派发契约里：卡片自包含，不引用平台工具名（不得要求子 agent「去调某个平台工具拿正文」）。理由是角色包不依赖平台适配层——平台换了、挂了都不该影响开工；任务从哪个入口到达也不改变角色。

结论二：平台工具面挂在 preset 的 `plugins` 里，不在 Skill 里：各 preset 挂 `echuan-tools` 插件，按角色给不同档位（CTO 与 dev-leader 是 leader、PM 与 UI/UX 是 requester、Dev 的三个子角色是 readonly）。换平台或换适配层，动的是 preset 的工具面与宿主层，不动 `skills/` 正文。

结论三：依赖声明里没有任何平台包：兼容面只有 `package.json` 的 `peerDependencies`（`@deepseek-ai` 的 cordis / dsh-llm / dsh-skill / dsh-skill-filesystem / dsh-tools 五个），兼容性声明的唯一住处是 `engines.dsh`（仓库规则第 6 条）。

结论四：现状不是零引用：`skills/` 正文里出现平台工具名的地方只有派发契约两处——一处明文禁止卡片引用平台工具名，一处说明完成回执同时充当平台报告；CTO 与 PM 人设正文（`CTO_PERSONA`、`PM_PERSONA`）里写有平台 UI 的访问地址。这些是仓库现状，本页只记边界，不改正文。

结论五：本期有意悬空三处要求：`dev-dispatch-contract` 的「Wiki 维护」「Wiki 检索关键词」与 Leader 人设里白名单的「维护 Wiki」。它们不落地到角色包（不动 preset、Skill、人设、派发模板与门禁），顺手改会撞差异比对。

## 锚点

- `package.json#peerDependencies` — 依赖面只有 dsh 生态的五个包，不含平台包（主锚点）
- `package.json#engines.dsh` — 兼容声明的唯一住处
- `cordis.patch.yml#insert[id=preset-dev-leader].config.plugins[id=echuan-tools].name` — 平台工具面挂在 preset 的插件上（leader 档）
- `cordis.patch.yml#insert[id=preset-pm].config.plugins[id=echuan-tools].name` — 平台工具面的 requester 档
- `cordis.patch.yml#insert[id=preset-dev-developer].config.plugins[id=echuan-tools].name` — 平台工具面的 readonly 档
- `skills/dev/dev-dispatch-contract/SKILL.md#2. 填 11 字段卡片（直接复制改写，**不落盘**）` — 卡片不引用平台工具名的出处
- `skills/dev/dev-dispatch-contract/SKILL.md#6. 完成回报格式（子 agent 按此回，≤15 行）` — 完成回执同时充当平台报告那一句的出处
- `src/roles/cto/persona.ts#CTO_PERSONA` — CTO 人设正文（含平台 UI 的访问地址）
- `src/roles/pm/persona.ts#PM_PERSONA` — PM 人设正文（含平台 UI 的访问地址）
- `AGENTS.md#本期有意悬空的三处要求，别顺手改` — 悬空三处的说明
- `AGENTS.md#规则` — 规则 6：兼容声明只有 engines.dsh 一处
