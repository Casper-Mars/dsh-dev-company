# 模块：WorkItem 领域模型与工具（domain / tools）
这页回答：WorkItem 状态机、实体校验与六个工具的边界为什么这么定，改哪里不会踩到别的东西

## 回答什么

- 状态机有哪些边，`queued → in_review` / `queued → done` 这两条边为什么只对人承接成立
- 提交 / 更新 / 取消各自的状态门（谁在哪个状态能改什么）
- 六个工具的签名与错误模型（code / field / message）
- 写路径为什么只有一个入口
- `lease_id` 现在只占什么位、409 `lease_lost` 归谁
- 工单 id 默认长什么样、怎么换

## 结论

- **状态机 = 方案第一节状态图 + 两条人承接的提交边**：`queued → in_review`、`queued → done` 只对 `to` 是人（`human` / `human:*`）的工单成立（Leader 裁定，2026-12-20，非人工拍板）：方案 §2.2 让人承接的工单留在 `queued`、§4.5 / §4.6 让人在收件箱提交、§6 说 human 提交可不带 `lease_id`，而状态图漏了这两条边。图上看不出承接方，所以状态表里两条边无条件合法、**按 `to` 的拦截放在提交操作里**（`resolveSubmitTarget`）：agent 承接从 `queued` 提交报 `invalid_transition`，仍只走 `working` 的提交边。
- **状态门**：`workitem_create` 落 `queued`；`workitem_update` 只允许 `queued`，或 `working` 且带 `lease_id`（非 human 承接）；改 `blocked_by` 且 `working` 时回 `queued` 并清 lease；`workitem_submit` 人承接从 `queued` / `working` 提交、agent 承接只从 `working`，`requires_review=true` 落 `in_review`、`false` 落 `done`；`workitem_cancel` 只允许 `queued` / `working`（状态图的边）。
- **报错模型**：所有失败抛 `WorkitemError`——`code`（`invalid_argument` / `invalid_transition` / `not_found` / `conflict` / `blocked_by_cycle`）+ `field`（含 `inputs[0].path` 这种下标路径）+ 带字段名的 `message`。程序靠 code / field 分支，模型靠 message 自纠；别只改 message 不改 field。
- **写路径单一入口**：四个写工具（create / update / submit / cancel）只经过 `createWorkitemTools` 内部的 `writeWorkitem`——一个 `BEGIN IMMEDIATE` 事务里「读现状 → 领域校验 → 落库（整行 + 依赖边）→ 读回」，校验抛错整笔回滚。后续 runtime 的单写者队列包这一处即可，别在工具外另开写事务；也正因为读现状与校验在同一事务里，状态门与无环校验才可信。
- **`blocked_by` 无环只看与本人有关的环**：从新依赖沿 blocked_by 能走回本工单才算环（`findBlockedByCycle`）；`update` 是整份替换不是追加，旧边不参与；错误消息画出环（`blocked_by 成环：w1 → w2 → w1`）。依赖只允许同项目的工单；读回来按 id 排序（`workitem_deps` 没有顺序列），所以 `update` 靠「集合变没变」判断要不要 `working → queued`。
- **`lease_id` 只占位**：`submit` / `update` 接受它；非 human 承接缺它报 `invalid_argument`（这是入参必填，不是 lease 冲突）。`state='working' AND lease_id=?` 匹配判定的 409 `lease_lost` 归 runtime / dev03 卡，本模块不判匹配、不判过期。
- **id 默认 `w_<uuid>`**：方案没规定格式，`createWorkitemTools` 的 `nextId` 可注入（单测用 `w1` / `w2`）；要换格式改注入或默认生成器，别在 SQL / UI 里散写前缀。
- **`from` 自动取调用方**：`workitem_create` 不接受 `from` 入参，取 `createWorkitemTools` 的 `from`（固定值或按次解析的函数，接线卡按会话身份取）；`to` 只校验必填非空——方案只说 role / agent / human，没给枚举，别替方案收紧。
- **测试夹具模拟后续卡**：`claim`（`queued → working`）、审核通过（`in_review → done`）、`failed` 不在本模块六个工具里，`tests/workitem-tools.spec.ts` 用 SQL 直接落库，写入前先过领域 `assertTransition`——别把夹具写成绕过状态机。

## 锚点

- `src/domain/workitem.ts#WORKITEM_TRANSITIONS` — 状态图九条边 + 人承接的 queued → in_review / done
- `src/domain/workitem.ts#resolveSubmitTarget` — 提交路径的状态门（按 to 拦 agent 从 queued 提交）
- `src/domain/workitem.ts#WorkitemError` — 错误模型（code / field / message）
- `src/domain/validation.ts#findBlockedByCycle` — blocked_by 无环判定（只看与本人相关的环）
- `src/domain/validation.ts#assertBlockedByAcyclic` — 成环抛 blocked_by_cycle，消息画出环
- `src/tools/workitem-tools.ts#createWorkitemTools` — 六个工具的唯一构造入口（内部 writeWorkitem 是唯一写入入口）
- `src/tools/workitem-rows.ts#persistWorkitem` — workitems 整行 + workitem_deps 边的落库
- `docs/tech-design-workitem-v1.6.md#一、WorkItem` — 方案第一节：字段、状态图与人承接提交边的裁定
- `AGENTS.md#仓库结构` — 仓库结构表已挂 src/domain/ 与 src/tools/ 两行
- `tests/workitem-domain.spec.ts` — 文件级：状态机（硬编码状态图期望）、校验与无环
- `tests/workitem-tools.spec.ts` — 文件级：六工具链路、human 从 queued 提交、成环拒绝、lease 占位
