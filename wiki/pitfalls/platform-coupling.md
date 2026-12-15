# 陷阱：平台耦合（platform-coupling）
这页回答：别把平台工具名写进卡片或 Skill

## 回答什么

- 什么是「平台耦合」，为什么它是硬约束
- 卡片与 Skill 里哪些写法算耦合
- 工具面里挂了平台工具，算不算耦合

## 结论

- 判据一句话：角色包不依赖平台适配层——平台换了、挂了都不该影响开工。所以派发卡片要自包含：不引用平台工具名，不要求子 agent「去调某个平台工具拿正文」。写这条的地方在派发契约的「步骤」一节（填卡片那一小节的硬要求）。
- 卡片里算耦合的写法：让子 agent 调平台工具去取任务正文；把平台字段（工作项编号、租约、截止时间）当成执行理由；把平台报告工具当成回执的替代物。前两条的正面口径分别是「卡片自包含」与 Leader 人设的「入口无关」一节。
- Skill 正文同样不要新增平台工具名。既有的一处出现在派发契约的「完成回报格式」：它提到平台报告工具，那是回报口径（把回执内容原样放进报告），不是「卡片可以引用平台工具名」的先例。
- 工具面里挂的平台工具插件不算耦合：7 个 preset 的工具清单里都挂着平台侧工具插件，按 preset 分三套——cto 与 dev-leader 挂 `dsh-echuan/tools/leader`，pm 与 uiux 挂 `tools/requester`，dev-developer / dev-tester / dev-reviewer 挂 `tools/readonly`。那属于「谁用什么工具」，不是「角色包靠平台才能开工」；包自身的依赖面（`peerDependencies`）里没有任何平台包。
- 边界：别把平台侧字段抄进卡片或 Skill（那是把平台语义固化进角色包）；也别为了「让子 agent 更自足」把平台工具搬进技能正文——平台换了技能就废了。真要贴正文，由 Leader 自己取下来贴进卡片，卡片不落盘。

## 锚点

- `skills/dev/dev-dispatch-contract/SKILL.md#禁止项` — 派发侧红线清单（不行的事写在这）
- `skills/dev/dev-dispatch-contract/SKILL.md#步骤` — 填卡片那一节：卡片自包含，不引用平台工具名
- `skills/dev/dev-dispatch-contract/SKILL.md#完成回报格式（子 agent 按此回，≤15 行）` — 既有的一处平台报告工具提法（回报口径，不是先例）
- `package.json#peerDependencies` — 依赖面只有 cordis 与四个 dsh 包，无平台包
- `cordis.patch.yml#insert[id=preset-cto].config.plugins` — cto 面挂的平台工具插件是 leader 那套（dev-leader 同）
- `cordis.patch.yml#insert[id=preset-pm].config.plugins` — pm 面挂的是 requester 那套（uiux 同）
- `cordis.patch.yml#insert[id=preset-dev-developer].config.plugins` — dev 子 agent 面挂的是 readonly 那套（tester / reviewer 同）
