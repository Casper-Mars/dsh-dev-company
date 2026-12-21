# 平台无关性
这页回答：为什么卡片与 Skill 里不许出现平台工具名，平台适配层不在本仓、换平台要动什么。

## 回答什么

- 卡片与 Skill 正文为什么不得依赖平台工具名
- 平台适配层不在本仓：换平台改哪儿
- 兼容面怎么声明、本期哪些平台相关要求有意悬空

## 结论

结论一：判据写在派发契约里：卡片自包含，不引用平台工具名（不得要求子 agent「去调某个平台工具拿正文」）。理由是角色包不依赖平台适配层——平台换了、挂了都不该影响开工；任务从哪个入口到达也不改变角色。

结论二：平台工具面不在本包里。7 个 preset 的 `plugins` 已经没有 `echuan-tools`（2026-12-16 决定：本包独立，不依赖 echuan 平台），角色会话不再要求 `echuan` 服务在场；要用平台工具，由下游 profile 自己挂适配层。换平台、换适配层都不动本包的 `skills/` 与 preset。

结论三：依赖声明里没有任何平台包：兼容面只有 `package.json` 的 `peerDependencies`（`@deepseek-ai` 的 cordis / dsh-llm / dsh-skill / dsh-skill-filesystem / dsh-tools / dsh-typert-protocol 六个），兼容性声明的唯一住处是 `engines.dsh`（仓库规则第 6 条）。

结论四：现状是零引用：`skills/` 正文与人设里都不含平台工具名，也没有平台 UI 地址（`tests/platform-terms.spec.ts` 反向断言看住新的回潮，词表与映射见 `pitfalls/platform-coupling` 的「术语层」）。

结论五：本期有意悬空三处要求：`dev-dispatch-contract` 的「Wiki 维护」「Wiki 检索关键词」与 Leader 人设里白名单的「维护 Wiki」。它们不落地到角色包（不动 preset、Skill、人设、派发模板与门禁），顺手改会撞差异比对。

## 锚点

- `package.json#peerDependencies` — 依赖面只有 dsh 生态的六个包，不含平台包（主锚点）
- `package.json#engines.dsh` — 兼容声明的唯一住处
- `cordis.patch.yml#insert[id=preset-cto].config.plugins` — preset 的插件清单里没有任何平台插件（本包不带适配层）
- `skills/dev/dev-dispatch-contract/SKILL.md#2. 填 11 字段卡片（直接复制改写，**不落盘**）` — 卡片不引用平台工具名的出处
- `skills/dev/dev-dispatch-contract/SKILL.md#6. 完成回报格式（子 agent 按此回，≤15 行）` — 完成回执的格式（对外上报同口径）
- `src/roles/cto/persona.ts#CTO_PERSONA` — CTO 人设正文（不含平台工具名与地址）
- `src/roles/pm/persona.ts#PM_PERSONA` — PM 人设正文（不含平台工具名与地址）
- `AGENTS.md#本期有意悬空的三处要求，别顺手改` — 悬空三处的说明
- `AGENTS.md#规则` — 规则 6：兼容声明只有 engines.dsh 一处
