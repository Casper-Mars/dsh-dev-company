# 派发模型
这页回答：Leader 怎么把活派出去——卡片有哪些字段、什么时候要切开、preset 怎么选、哪些事不派发。

## 回答什么

- 派发目标有哪几个、谁能派给谁
- 卡片长什么样：11 个字段、放哪、为什么不落盘
- 什么时候必须切成两张卡、一次派发装多少
- 哪些动作是元操作与交付动作、不派发
- 能力怎么选、证据怎么省、省了怎么留痕

## 结论

结论一：派发目标是三个子角色 preset：`dev-developer`（所有写操作都走它，纯文档 / 纯脚本改动也一样）、`dev-reviewer`（只读结构评审）、`dev-tester`（独立验收）。`dev-leader` 不能作为派发目标，漏传 `agent_preset` 时兜底落到 `dev-tester`，reviewer 必须显式传；`maxDepth: 1` 让子 agent 不能再往下派，多人协作由 Leader 串行拆成多次派发。

结论二：卡片是 11 字段的上下文卡，直接作为 `subagent` 的 `prompt`，不落盘（只有同卡返工要引用上一版、会话中断需要恢复才写文件）；卡片自包含、不引用平台工具名，一次派发只装一个可独立验收的任务——两个不相关任务塞一张卡等于返工。卡片里不写按栈命令正文，门禁以仓库既有命令表指代，AC 写预期退出码与关键输出。

结论三：元操作与交付动作不进能力选择表：需求拆解、进度汇报、Wiki 维护是 Leader 元操作，不派发；任务分支 / worktree、`git commit` / `push`、开任务 PR 是交付动作，写进 `dev-developer` 卡片，永远不可省。

结论四：能力按「挡什么风险」选，不按改动类别套表：结构评审挡设计层错，独立验收挡「自己验自己」的盲区；评审与验收串行（reviewer 出结论后才派 Tester），不同时起跑。省略必须留 `DISPATCH=` 轨迹行（面 / 省略 / 替代 / 证据 / 危险面 / 判者 / 时点 七字段），没有轨迹行视为没省，七字段由 `tests/dispatch-tuning.spec.ts` 机检。

结论五：派发后立刻结束本轮（不 sleep、不轮询、不中途改同一批文件）；子 agent 回执 ≤15 行、四要素（结论 / 结果与退出码 / 未覆盖项 / 风险），收到完成通知后按契约里的回报核对步骤核格式，再走评审与验收。

## 锚点

- `skills/dev/dev-dispatch-contract/SKILL.md#步骤` — 派发契约正文：选 preset、填卡片、调用方式、派发后动作、回报核对（主锚点）
- `skills/dev/dev-dispatch-contract/SKILL.md#2.1 验收形态与证据分级` — L0 / L1 / L2 三档与 L2 理由要求
- `skills/dev/dev-dispatch-contract/SKILL.md#2.2 切分任务规则` — 什么情况必须切分任务
- `skills/dev/dev-dispatch-contract/SKILL.md#调度轨迹（一行，给外部系统读）` — 七字段轨迹行格式
- `skills/dev/dev-dispatch-contract/SKILL.md#禁止项` — 派发红线（不写按栈命令正文、不点名验证手段、不塞多任务）
- `cordis.patch.yml#insert[id=preset-dev-leader].config.plugins[id=tool-subagent].config.allowedAgentPresets` — 可派发的 preset 枚举
- `cordis.patch.yml#insert[id=preset-dev-leader].config.plugins[id=tool-subagent].config.maxDepth` — 子 agent 不能再派
- `tests/dispatch-tuning.spec.ts` — 轨迹七字段、能力目录、旧范式清零的机检
- `tests/patch.spec.ts` — tool-subagent 配置与顶层覆盖一致的机检
