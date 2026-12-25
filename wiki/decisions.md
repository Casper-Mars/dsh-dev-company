# 决策档案
这页回答：已经定过什么、代价是什么、还能不能退

## ADR-1 Skill 唯一来源

- 决定：`skills/<role>/<skill>/SKILL.md` 是 Skill 正文的唯一来源；领域清单只存元数据（name / dir），正文由加载器按路径现读。
- 代价：增删一条 Skill 要在多处同步（领域清单、随包自检、探针、测试、README、知识库家族页）；改正文是改文件不是改代码，静态检查抓不到正文里的过时描述。
- 可逆性：部分不可逆（随包发布与资产自检都按这条口径，退回去要把正文搬回 `src/` 并改加载器）。
- 护栏：`AGENTS.md` 规则 1；随包自检的角色清单与领域清单逐项一致的断言；`pnpm verify:install` 的 105 项。
- 来源：卡号与决策日期未记载；仓库内可核对的落地证据是初始提交 `a55c6ed`（根提交、无父提交，提交日期 2026-12-15，提交说明为合并 cto/pm/dev/uiux 为单插件包）与 `AGENTS.md` 规则 1。

## ADR-2 人设只留路由（两层模型）

- 决定：角色只住 persona、技术栈只住栈 Skill；人设层不写按栈命令、不给能力路由。
- 代价：人设要守预算（三段 prefix 各 ≤120 行 / ≤6500 字符、Leader 正文 ≤64 KB），细则只能住别处；子 agent 得自己加载对应栈 Skill，Leader 不预读也不代做。
- 可逆性：部分不可逆（六条机检护栏与指纹表都按这条写，退回去会红一片）。
- 护栏：`tests/knowledge-layering.spec.ts` 里 7 个 describe、8 个 it（编号 1–6 的那六条判据）；指纹表 `tests/persona-routing-fingerprints.ts`；`tests/deliverable-contract.spec.ts` 的全仓反向断言。
- 来源：未记载卡号；指纹表注释记录了 #19 / #26 撤除的字段与卡片 `t_26dev_9` 的取舍。

## ADR-3 装配只有一处

- 决定：装配文件只保留一个 insert（宿主插件 → 注册表 → 7 个 preset），顶层只留工具覆盖；每个 preset 必须挂 compaction 组，插件 id 唯一。
- 代价：新增插件必须落进那唯一一个 insert 的对应位置；改装配要连带跑 `pnpm test` 与 `pnpm compat`，schema 变更只有 `--dump-config` 才看得出来。
- 可逆性：不可逆（发布形态与兼容探测都按单 insert 取证据）。
- 护栏：`tests/patch.spec.ts` 的单 insert / 顺序 / compaction / 禁词断言；`AGENTS.md` 规则 3；兼容探测的组合层。
- 来源：卡号与决策日期未记载；落地证据是初始提交 `a55c6ed`（提交日期 2026-12-15，提交说明为合并四个旧包）与 `AGENTS.md` 规则 3。

## ADR-4 默认 preset 是 cto

- 决定：注册表那一项是 `agent-preset-registry`，默认值 `cto`。
- 代价：不显式传 agent preset 时会落到 CTO 角色，与「编码任务派 developer」的默认期望相反——所以派发卡片必须写 agent preset（派发契约的禁止项里有这条）。
- 可逆性：可逆（改一处配置、一处断言，再重跑兼容探测）。
- 护栏：装配文件里注册表项的默认值；`tests/patch.spec.ts` 的默认值断言；运行时探针的默认 preset 期望；`AGENTS.md` 规则 5。
- 来源：卡号与决策日期未记载；落地证据是装配文件与初始提交 `a55c6ed`（提交日期 2026-12-15）。

## ADR-5 兼容声明只有一处

- 决定：兼容范围只在 `package.json` 的 `engines.dsh` 声明。
- 代价：别处（README、说明文档、流水线）不能再各写一份区间；改范围要连带 README 的兼容矩阵与一次 `pnpm compat`，而且不兼容应该改代码、不该改范围蒙过去。
- 可逆性：可逆。
- 护栏：`AGENTS.md` 规则 6；安装准入由 dsh 按 manifest 自己判；兼容巡检与发布工作流都不重复声明范围（巡检把 `engines.dsh` 的原值打进日志与 issue 正文）。
- 来源：未记载卡号与日期；落地证据是 `AGENTS.md` 规则 6，以及 `MIGRATION.md` 末节的同一口径。

## ADR-6 平台不依赖

- 决定：卡片与 Skill 正文不引用平台工具名，角色包不依赖平台适配层开工；依赖面只有 cordis 与四个 dsh 包。
- 代价：平台侧字段（任务编号、领取记录、截止时间）不进卡片；要贴任务正文就由 Leader 自己取下来贴，卡片不落盘。平台换了，调用方要比角色包改得多。
- 可逆性：不可逆（人设、派发契约与反向断言都按这条写，反过来等于把平台语义固化进角色包）。
- 护栏：派发契约的「步骤」（卡片自包含）与「禁止项」；`package.json` 的 `peerDependencies`。
- 来源：未记载卡号与日期；落点是派发契约正文与 Leader 人设的「入口无关」一节。

## ADR-7 子会话继承 dev 全权限（接受）

- 决定：dev 会话被切到 `danger-full-access` 后，它派生的子会话同样拿到这个预设——这是 dsh 的行为（`@deepseek-ai/dsh-subagent` 的 `captureDelegatedPolicyOverrides` 在派发时把父会话的 `danger-full-access` / `auto` 写进子会话），本包不额外降级。宿主插件的守卫只负责不对子会话重复 set，不负责也不阻止继承。
- 代价：子 agent 在自己的容器里同样能改任意文件；凡是按「子 agent 权限更低」做的风险判断都不成立，写风险判断要按全权限算。
- 可逆性：可逆——真要不继承，得在 `agent/created` 里对子会话主动 `set` 回较低档，并验证与平台写入时序不冲突。
- 护栏：`tests/plugin.spec.ts` 的「子 agent 不由本插件切权限」用例保证不对子会话重复 set；继承本身没有机检，只有这条 ADR 记着。
- 来源：2026-12-16 用户拍板（保持现状、接受继承）。

## ADR-8 平台工具插件移出本包

- 决定：7 个 preset 不再挂 `echuan-tools`；本包不带平台适配层，也不要求 `echuan` 服务在场。下游要用平台工具，在 profile 里自己挂。
- 代价：角色会话没有那 21 个 `echuan_*` 工具（收件箱、认领、上报、建项目 / 任务、产品等）；依赖平台动作的流程由下游兜。
- 可逆性：可逆——把三档 `echuan-tools` 挂回对应 preset 即可，但那样等于回到「依赖平台」。
- 护栏：`tests/patch.spec.ts` 的每 preset 插件数断言；`tests/platform-terms.spec.ts` 把 `echuan` 列为禁用词（扫描包含 `cordis.patch.yml`）。
- 来源：2026-12-16 用户拍板（本包独立，不依赖 echuan 平台）。

## 锚点

- `AGENTS.md#规则` — 六条硬约束的规则原文（本页多条 ADR 的护栏锚点）
- `AGENTS.md#知识库（wiki/）` — 知识层自身规则：与代码冲突以代码为准、变更写在提交说明里
- `cordis.patch.yml#insert[id=agent-preset-registry].config.default` — ADR-4 的落点
- `cordis.patch.yml#insert` — ADR-3 的单 insert 落点
- `package.json#engines.dsh` — ADR-5 的落点
- `package.json#peerDependencies` — ADR-6 的依赖面证据
- `tests/patch.spec.ts#INSERTS` — ADR-3 的机检护栏
- `tests/knowledge-layering.spec.ts#prefixOf` — ADR-2 的预算护栏
- `scripts/verify-install.mjs#ROLE_SKILLS` — ADR-1 的清单护栏
- `src/host.ts#apply` — ADR-7 的落点：dev 会话权限切换的入口
- `cordis.patch.yml#insert[id=preset-cto].config.plugins` — ADR-8 的落点：preset 插件清单里没有平台插件