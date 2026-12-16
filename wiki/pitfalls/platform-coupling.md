# 陷阱：平台耦合（platform-coupling）
这页回答：别把平台工具名写进卡片或 Skill

## 回答什么

- 什么是「平台耦合」，为什么它是硬约束
- 卡片与 Skill 里哪些写法算耦合
- 平台插件挂在哪儿才算、为什么不挂在本包

## 结论

- 判据一句话：角色包不依赖平台适配层——平台换了、挂了都不该影响开工。所以派发卡片要自包含：不引用平台工具名，不要求子 agent「去调某个平台工具拿正文」。写这条的地方在派发契约的「步骤」一节（填卡片那一小节的硬要求）。
- 卡片里算耦合的写法：让子 agent 调平台工具去取任务正文；把平台字段（工作项编号、租约、截止时间）当成执行理由；把平台报告工具当成回执的替代物。前两条的正面口径分别是「卡片自包含」与 Leader 人设的「入口无关」一节。
- Skill 正文同样不要新增平台工具名：派发契约里提到平台工具的两处（卡片自包含的反例、完成回报里的工具名）已改成中性说法，现在 `skills/` 与人设里没有平台工具名，也没有平台 UI 地址。
- 平台适配层不在本包：2026-12-16 起 7 个 preset 的 `plugins` 里没有任何平台插件（原先按 preset 挂 `tools/leader|requester|readonly` 三档，已删）。要用平台工具，由下游 profile 自己挂适配层——那属于「谁用什么工具」，不是「角色包靠平台才能开工」；包自身的依赖面（`peerDependencies`）里也没有平台包。
- 浏览器工具插件同样不在本包挂：dev 侧原先的三个 `browser-*` 插件已删，`@casper-mars/dsh-browser-native` 由部署层装在宿主上（它自己的 bundle patch 就是宿主级，把 browser 工具注册进全局 tools 层，所有会话可见）。顺带一处默认值变化：本包不再替它设 `screenshotDir: .shots`，宿主那份配置不写就落到 `''`（cwd）——要保 `.shots` 就在宿主配置里写回来。
- 边界：别把平台侧字段抄进卡片或 Skill（那是把平台语义固化进角色包）；也别为了「让子 agent 更自足」把平台工具搬进技能正文——平台换了技能就废了。真要贴正文，由 Leader 自己取下来贴进卡片，卡片不落盘。

## 术语层（平台的任务类型与执行机制）

- 判据：Skill 与人设只说角色自己的词，不说平台的任务类型名与执行机制名。平台换了这些词就不成立；平台不换，它们也只是「这一家用什么」，不是角色包的能力定义。
- 映射表（左列禁用，右列角色词）：

| 平台词 | 角色词 |
|---|---|
| `dev 卡` | 开发任务 |
| `design 卡` | 设计交付物 |
| `requirement 卡` / `需求卡` | 需求单 |
| `任务卡` | 任务 |
| `拆卡` | 拆任务 |
| `切卡` | 切分任务 |
| `派单` | 分派 |
| `租约` | 领取记录 |
| `平台任务正文` | 任务说明 |
| `工作项` | 任务 |

- **不属于**平台词、不要跟着改的：`weight` / `xs|s|m|l`（PM 自己的需求厚度）、`L0 / L1 / L2`（本包自己的验收形态刻度）、`design_ref`（commit sha 约定）、`派发`（dsh 的 subagent 语义）、`派发卡片` 与 `项目卡片`（本包自己的产物）。
- 机检：`tests/platform-terms.spec.ts` 扫 `skills/**`、`src/**` 与 `cordis.patch.yml`，命中禁用词即红；例外写进那个测试的白名单并注明理由（口径见 `AGENTS.md` 规则 8），不要靠改断言绕。

## 锚点

- `skills/dev/dev-dispatch-contract/SKILL.md#禁止项` — 派发侧红线清单（不行的事写在这）
- `skills/dev/dev-dispatch-contract/SKILL.md#步骤` — 填卡片那一节：卡片自包含，不引用平台工具名
- `skills/dev/dev-dispatch-contract/SKILL.md#完成回报格式（子 agent 按此回，≤15 行）` — 完成回报的格式（回报口径；原先那里写着一个平台工具名，已改掉）
- `tests/platform-terms.spec.ts#BANNED_TERMS` — 术语层反向断言的禁用词表（主锚点之一）
- `AGENTS.md#规则` — 规则 8：术语用角色词，例外走白名单
- `package.json#peerDependencies` — 依赖面只有 cordis 与四个 dsh 包，无平台包
- `cordis.patch.yml#insert[id=preset-cto].config.plugins` — cto 面挂的平台工具插件是 leader 那套（dev-leader 同）
- `cordis.patch.yml#insert[id=preset-pm].config.plugins` — pm 面挂的是 requester 那套（uiux 同）
- `cordis.patch.yml#insert[id=preset-dev-developer].config.plugins` — dev 子 agent 面挂的是 readonly 那套（tester / reviewer 同）