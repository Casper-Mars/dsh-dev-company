---
name: dev-company-workflow
description: 研发公司工作流转目录：说清有哪些流程、有哪些工作（修复/需求/方案/拆解/设计/开发工单）、怎么用 WorkItem 交接、交给哪个角色、从哪个环节开始、哪一步可以跳过。CTO 接 issue 分诊后、其他角色收到工单准备交接或提交前使用。
---

# 工作流转目录

本 Skill 是跨角色的工作流转地图：**专业怎么做**看各角色自己的 Skill，**工作在角色之间怎么流转**看这里。

## 触发条件

- CTO 接 issue / 需求，`maintainer` 分诊后要决定从哪个环节开始、建什么工单；
- 任一角色收到 WorkItem，要判断下一步交给谁、要不要建下游工单；
- 准备 `workitem_create` / `workitem_update` / `workitem_submit` 之前；
- 不确定项目里现在有哪些工作、谁在做、卡在哪一步时。

## 一、入口与起始点

**入口固定是 CTO。** 用户通常直接贴 issue 链接给 CTO，CTO 先读 `maintainer` 做分诊，再按结果决定起始点：

| maintainer 分诊结果 | 起始动作 | 起始点 |
|---|---|---|
| 答疑 / 误报 / 重复 / 不做 | 不建项目、不建工单，按 maintainer 的对外动作规则回复 | 无 |
| 修复（恢复既有预期行为） | 建项目（如还没有）+ **1 张修复工单** `to="dev"`；不建需求单、方案、拆解 | 开发 |
| 需求（改变行为 / 范围 / 验收） | 建项目（如还没有）+ **需求工单** `to="pm"`，附 maintainer 的 triage 交接单 | PM |
| 已有明确 PRD / 方案 / 设计 | CTO 判断跳过已完成的上游，直接从方案 / 拆解 / 开发开始 | CTO 判定 |
| 纯界面改动 | 需求确认后建设计工单 `to="uiux"`，或按标准流程走 | UI/UX |

只由 CTO 决定起始点；其他角色收到工单后按本目录往下游交接，不回头重新分诊。

## 二、工作目录

> 工单没有独立 `kind` 字段：标题和 `input_content` 首行写明类型即可（如 `类型：需求工单`），不改表结构。

| 工作类型 | 承接角色 `to` | 输入 | 交付物（`output_content` / `outputs`） | 完成判据 | 下一站 |
|---|---|---|---|---|---|
| 修复工单 | `dev`（Dev Leader） | issue 链接、复现步骤或可疑文件、验收口径 | 修复 commit / PR、回归证据 | 复现步骤不再复现；测试通过；Dev Leader 完成内部验证 | 按 `requires_review` 进人审或完成 |
| 需求工单 | `pm` | triage 交接单、issue 原文、待澄清项 | 需求文档首行带 `级别`（xs / s / m / l）：一句话需求或 PRD + 交接包（AC、边界、未决项） | `pm-prd` / `pm-handoff` 的 DoR 门禁通过 | xs / s → 开发工单给 `dev`；m / l → 方案工单给 `cto` |
| 方案工单 | `cto` | 需求文档、级别、约束 | 技术方案（模块 / 数据 / 接口 / 流程 / 部署 / 观测 / 回滚） | 开发能照做；`architect-tech-spec` 检查清单通过 | 涉及界面 → 设计工单给 `uiux`；否则 → 拆解或开发工单给 `dev` |
| 拆解工单 | `cto` | 方案、需求 AC | 任务计划：任务、依赖、负责人、任务级验收（`dev-task-plan`） | 每个任务可独立验收并追溯方案；right-size 门禁通过 | 开发工单给 `dev`；任务依赖用 `blocked_by` |
| 设计工单 | `uiux` | 需求 / 方案、界面范围、必须覆盖的状态 | `design_ref` + 屏与状态清单 + 验收口径 | `uiux-design-system` 交付契约齐全 | 交回发起工单的角色，再建开发工单给 `dev` |
| 开发工单 | `dev`（Dev Leader） | 背景、任务 / AC、方案与设计引用、仓库路径与基线 | commit / PR、测试命令与退出码、未覆盖项、风险、`DISPATCH=` 轨迹 | Dev Leader 按 `dev-dispatch-contract` 与 `dev-quality-gate` 完成内部验证后 `workitem_submit` | 交回发起工单的角色；需要人审则进 `in_review` |

方案与拆解可以合并成一张工单；设计、方案、拆解都可以按级别跳过或合并，不强制全走。

## 三、流程变体

| 流程 | 路径 | 适用 |
|---|---|---|
| 修复流程 | CTO → `dev`（修复工单） | 恢复既有预期行为；跳过分诊后的 PM / 方案 / 拆解 |
| 小需求直通 | CTO → PM（需求工单）→ `dev`（开发工单） | xs / s 需求；不强制方案与拆解 |
| 标准需求研发 | CTO → PM → CTO（方案 / 拆解）→ `dev` | m / l 需求 |
| 带界面的需求 | 标准需求研发 + `uiux` 设计工单 → `dev` | 涉及界面或交互 |

## 四、用 WorkItem 交接

| 工具 | 用途 |
|---|---|
| `workitem_list` | 开工 / 交接前查看本项目有哪些工单、状态与承接方，不凭记忆猜 |
| `workitem_get` | 读单张工单的完整内容、输出与依赖 |
| `workitem_create` | 建下一张交接工单（`project_id` / `title` / `input_content` / `to` / `requires_review` / `blocked_by` / `inputs`） |
| `workitem_update` | 改标题、交接内容、依赖等；working 状态必须带当前 `lease_id` |
| `workitem_submit` | 提交本单交付：`output_content` 必填，可带 `outputs`；agent 承接必须带匹配的 `lease_id` |
| `workitem_cancel` | 取消 queued / working 的工单并写原因 |

约定：

- `from` 由工具自动取当前 agent 会话，不用手填；一次工单只交给一个承接角色。
- `input_content` 写清：类型 / 目标 / 背景与来源 / 输入材料 / 交付要求 / 验收 / 约束；没有的项写「无」。
- 上游没交付前的下游工单用 `blocked_by` 挂住；只有 `done` / `cancelled` 解锁，不靠口头等待。
- 收到工单通知时从中取 `workitem_id` 与 `lease_id`（缺失就用 `workitem_get` 查）；提交必须带匹配的 `lease_id`，否则报 `lease_lost`。
- `output_content` 写清结论、证据（命令与退出码 / 链接 / 文件）、未覆盖项与风险；`outputs` 挂输出文件元数据。
- `requires_review` 按风险设置：需要人拍板的交付设 `true`，人会在 Web 收件箱或飞书卡片处理；agent 不替人通过或驳回。
- 返工用原工单或重新建单并写清上次 `reason`；不要另开重复工单绕过状态。

## 五、角色交接要点

- **CTO**：先 `maintainer` 分诊；建项目用项目工具，建工单按上面的起始点与工作目录。
- **PM**：收到需求工单后先看级别；xs / s 产出可评审需求后直接建开发工单给 `dev`；m / l 建方案工单给 `cto`。
- **CTO（设计/拆解）**：交付方案或拆解后，需要界面就建设计工单给 `uiux`，否则建开发工单给 `dev`；多个开发任务用 `blocked_by` 串依赖。
- **UIUX**：收到设计工单后产出 `design_ref` 与状态清单并 `workitem_submit`，不自己派开发。
- **Dev Leader**：收到 `to="dev"` 的工单后，内部仍按 `dev-dispatch-contract` 用 `subagent` 派 `dev-developer` / `dev-tester` / `dev-reviewer`；收齐证据后 `workitem_submit`。跨角色交接用 WorkItem，Dev 内部子任务不建成 WorkItem。

## 六、完成判据（DoD）与反模式

- 交付前确认：下游能不看聊天记录就知道要做什么；输入输出字段齐全；`outputs` 有实际文件或链接；证据可复核。
- 不交付未自测的结果，不把「我跑过了」当证据；需要人审的必须进 `in_review` 等人处理。
- 反模式：所有需求都套完整方案与拆解；把文件级编码步骤拆成多张工单；在对话里口头交接不建 WorkItem；`working` 状态不带 `lease_id` 提交；不查 `workitem_list` 就凭记忆说下一步。
