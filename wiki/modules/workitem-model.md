# 模块：WorkItem 领域模型与工具（domain / tools）
这页回答：WorkItem 状态机、实体校验与六个工具的边界为什么这么定，改哪里不会踩到别的东西

## 回答什么

- 状态机有哪些边，`queued → in_review` / `queued → done` 这两条边为什么只对人承接成立
- 提交 / 更新 / 取消各自的状态门（谁在哪个状态能改什么）
- 六个工具的签名与错误模型（code / field / message）
- 写路径为什么只有一个入口
- `lease_id` 匹配与 409 `lease_lost` 在工具层怎么判、租约（认领 / 续租 / 回收）归谁
- 工单 id 默认长什么样、怎么换

## 结论

- **状态机 = 方案第一节状态图 + 两条人承接的提交边**：`queued → in_review`、`queued → done` 只对 `to` 是人（`human` / `human:*`）的工单成立（Leader 裁定，2026-12-20，非人工拍板）：方案 §2.2 让人承接的工单留在 `queued`、§4.5 / §4.6 让人在收件箱提交、§6 说 human 提交可不带 `lease_id`，而状态图漏了这两条边。图上看不出承接方，所以状态表里两条边无条件合法、**按 `to` 的拦截放在提交操作里**（`resolveSubmitTarget`）：agent 承接从 `queued` 提交报 `invalid_transition`，仍只走 `working` 的提交边。
- **状态门**：`workitem_create` 落 `queued`，并且要求所属项目存在且是 `open`（已关闭的项目报 `project_closed`，见下一条）；`workitem_update` 允许 `queued`、`working`（非 human 需带**匹配的** `lease_id`）或 `in_review`；改 `blocked_by` 且 `working` 时回 `queued` 并清 lease；`workitem_submit` 人承接从 `queued` / `working` 提交、agent 承接从 `working`（带 lease）或 `in_review`（审核中重交，状态保持 `in_review`、不需 lease），`requires_review=true` 落 `in_review`、`false` 落 `done`；`workitem_cancel` 只允许 `queued` / `working`（状态图的边）。
- **报错模型**：所有失败抛 `WorkitemError`——`code`（`invalid_argument` / `invalid_transition` / `not_found` / `conflict` / `blocked_by_cycle` / `lease_lost` / `corrupt` / `project_closed`）+ `field`（含 `inputs[0].path` 这种下标路径）+ 带字段名的 `message`。程序靠 code / field 分支，模型靠 message 自纠；别只改 message 不改 field。空更新的 `field` 是 `fields`（没有任何单个字段可指，指整组可选字段）；`corrupt` 是库里的行被写坏（坏 JSON / 非法 state——有人绕过写入入口改了库），读路径自己校验并抛它，不静默兜底。`project_closed` 是「所属项目已关闭，不能再新建工单」（**Leader 追认，2026-12-20，非人工拍板**；`field = 'project_id'`）：**只由 `workitem_create` 抛、只拦新建**——已有工单的 `update` / `submit` / `cancel` 与 `workitem_list` 照常；判定用 `src/tools/product-project-rows.ts#readProject` 一次读拿到「在不在 + 状态」。
- **报错文案与文本校验是共享件**（dev06 返工收口，别再抄第二份）：`src/domain/error-text.ts` 的 `describeValue`（回显收到的值）与 `transitionFailure`（状态迁移失败的措辞，传实体名词与字段名），`src/domain/validation.ts` 的 `requireText` / `optionalText`（`options.invalid` 换错误类，缺省抛 `WorkitemError`），以及 `src/tools/row-values.ts` 的行取值三件套。产品 / 项目（`product-project.ts` / `product-project-rows.ts`）只 import 这几处；**改措辞会同时影响两边**——两边的 spec 都按字面断言消息，改之前先看 `tests/workitem-*.spec.ts` 与 `tests/product-project-*.spec.ts`。
- **业务写入口单一（`writeWorkitem` 已导出）**：`writeWorkitem(db, id | nextId, plan)` 是业务写（create / update / submit / cancel 与后续的审核决定）的唯一入口：一个 `BEGIN IMMEDIATE` 事务里「读现状 → `plan` 做领域校验并给出下一版记录 → 落库（整行 + 依赖边）→ 读回」，`plan` 抛错整笔回滚。`id` 传字符串就按它读现状（update / submit / cancel），传生成函数就在事务里取 id（create）；时钟也在事务内的 `plan` 里取。**runtime 的认领 / 续租 / 回收是例外**：方案 §2.2 / §2.5 要 CAS（`rowsAffected`）与批量回收，它们在 `src/runtime/workitem-runtime.ts` 自己开 `BEGIN IMMEDIATE` 做条件 UPDATE（回收复用 `readWorkitem` / `persistWorkitem` 与领域 `assertTransition`），全部排在同一条串行队列上——别在工具外另开写事务，详情见 [runtime](runtime.md)；也正因为读现状与校验在同一事务里，状态门与无环校验才可信。**单写者不变量还要求整个 Host 只构造一个 runtime 实例**（按请求 / 会话各建一个就是两个写者，队列顺序失效）；这条接线不变量见 [runtime](runtime.md) 的「结论」。
- **`blocked_by` 无环只看与本人有关的环**：从新依赖沿 blocked_by 能走回本工单才算环（`findBlockedByCycle`）；`update` 是整份替换不是追加，旧边不参与；错误消息画出环（`blocked_by 成环：w1 → w2 → w1`）。依赖只允许同项目的工单；`workitem_deps` 没有顺序列，写时与读回都按 **JS 默认比较器**排序（`validateBlockedBy` 与 `blockedByOf` 同一口径——SQL 的 ORDER BY 是 UTF-8 字节序，与 JS 的 UTF-16 比较不是同序，读回必须再排一次），所以 `update` 靠「集合变没变」判断要不要 `working → queued` 才不会被入参顺序误判。
- **`lease_id` 匹配（dev03，方案 §2.5「提交校验」）**：非 human 承接的工单在 `working` 上 `submit` / `update` 时，`lease_id` 必填（缺了报 `invalid_argument`，这是入参必填），且必须等于当前行的 `lease_id`（`state='working' AND lease_id=?`）；对不上抛 `WorkitemError('lease_lost')`（`field = 'lease_id'`，平台 409 `lease_lost` 语义，HTTP 映射归接线），整笔回滚、不落库。**状态门先判**：agent 从非 `working` 提交仍报 `invalid_transition`；human 承接不要求租约。租约的认领 / 续租 / 过期回收 / 重启回收在 [runtime](runtime.md) 那一层，本层只判「这次提交 / 更新带着的租约对不对」，不判过期。
- **id 默认 `w_<uuid>`**：方案没规定格式，`createWorkitemTools` 的 `nextId` 可注入（单测用 `w1` / `w2`）；要换格式改注入或默认生成器，别在 SQL / UI 里散写前缀。
- **`from` 自动取调用方**：`workitem_create` 不接受 `from` 入参，取 `createWorkitemTools` 的 `from`（固定值或按次解析的函数，接线卡按会话身份取）；`to` 只校验必填非空——方案只说 role / agent / human，没给枚举，别替方案收紧。只有 `human` 与 `human:<非空 actor>` 算人承接（`human:` 空 actor 不算，按 agent 口径走）。
- **测试夹具模拟后续卡**：`claim`（`queued → working`）、审核通过（`in_review → done`）、`failed` 不在本模块六个工具里，`tests/workitem-tools.spec.ts` 用 SQL 直接落库，写入前先过领域 `assertTransition`——别把夹具写成绕过状态机。另有一条用例不走夹具、直接调导出的 `writeWorkitem` 走 `queued → working`，证明状态机与写入口可复用（runtime 的 `claim` 现按方案走条件 UPDATE，见 [runtime](runtime.md)）；改 `writeWorkitem` 的签名要同步那条用例。

## 锚点

- `src/domain/workitem.ts#WORKITEM_TRANSITIONS` — 状态图九条边 + 人承接的 queued → in_review / done
- `src/domain/workitem.ts#resolveSubmitTarget` — 提交路径的状态门（按 to 拦 agent 从 queued 提交）
- `src/domain/workitem.ts#WorkitemError` — 错误模型（code / field / message），含 `project_closed` 与 `lease_lost`；lease_lost 的错误形状与 field 由工具层抛（submit / update 共用），不锚定私有 helper `leaseLost`
- `src/domain/workitem.ts#assertTransition` — 状态迁移校验；措辞取自共享的 `transitionFailure`
- `src/domain/error-text.ts#transitionFailure` — 迁移失败措辞只有一份（工单 `state` / 项目 `status` 共用）
- `src/domain/error-text.ts#describeValue` — 报错里回显收到的值（工单与产品 / 项目共用）
- `src/domain/validation.ts#requireText` — 文本 helper 参数化（`invalid` 换错误类，缺省 WorkitemError）
- `src/domain/validation.ts#findBlockedByCycle` — blocked_by 无环判定（只看与本人相关的环）
- `src/domain/validation.ts#assertBlockedByAcyclic` — 成环抛 blocked_by_cycle，消息画出环
- `src/tools/workitem-tools.ts#createWorkitemTools` — 六个工具的唯一构造入口（内部所有写都走导出的 writeWorkitem）
- `src/tools/workitem-tools.ts#writeWorkitem` — 导出的业务写唯一入口；runtime 的认领 / 续租 / 回收是同一连接上的条件 UPDATE（见 runtime.md）
- `wiki/modules/runtime.md` — 文件级：串行队列、认领 CAS、租约续租 / 过期回收 / 重启回收
- `src/tools/workitem-rows.ts#persistWorkitem` — workitems 整行 + workitem_deps 边的落库
- `docs/tech-design-workitem-v1.6.md#一、WorkItem` — 方案第一节：字段、状态图与人承接提交边的裁定
- `AGENTS.md#仓库结构` — 仓库结构表已挂 src/domain/ 与 src/tools/ 两行
- `tests/workitem-domain.spec.ts` — 文件级：状态机（硬编码状态图期望）、校验与无环
- `tests/workitem-tools.spec.ts` — 文件级：六工具链路、human 从 queued 提交、成环拒绝、lease 匹配（lease_lost）
- `tests/product-project-tools.spec.ts` — 文件级：已关闭项目拒建工单（`project_closed`）与关后已有工单照常维护
