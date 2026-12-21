---
name: dev-company-workflow
description: 工作交接与流转：接到 issue / 工单后怎样确认输入、调用自己的专业能力完成、判断下一步交给谁，并用 workitem_create / workitem_list / workitem_get / workitem_update / workitem_submit / workitem_cancel 建单、挂依赖、提交。CTO 接单分诊以及任一角色开始或交出一项工作时使用。
---

# 工作交接与流转

## Iron Law

> 一项工作在同一时刻只能有一个承接人；没有写进 WorkItem 的交接，不算交接。

## 什么时候用

- CTO 收到用户贴的 issue / 需求，要用 `maintainer` 分诊并决定从哪开始；
- 收到一张 WorkItem，要开始做，或做完后要交给下一个角色；
- 需要别人先交付、需要人拍板、或不确定项目里现在有多少工作在流转；
- 准备调用 `workitem_create` / `workitem_update` / `workitem_submit` 之前。

## 步骤

### 1. 先看单，再动手

- 收到工单先用 `workitem_get` 读完整内容、输出与依赖；接手前用 `workitem_list` 看本项目还有哪些工单在做、哪些被阻塞。
- 确认输入：目标、验收、边界、来源材料、`lease_id` 是否齐全。缺关键信息就停下来问发起人，不猜、不用默认值补齐。
- 被 `blocked_by` 卡住就等依赖变成 `done`，不空转重试，也不提前开工。
- Dev Leader 收到 `to="dev"` 的工单后，内部仍按 `dev-dispatch-contract` 用 `subagent` 派 Developer / Tester / Reviewer；跨角色交接才建 WorkItem，Dev 内部子任务不建成 WorkItem。

### 2. 判断入口与起点（只对 CTO 的入口需求）

CTO 收到用户贴的 issue 先读 `maintainer`，按分诊结果决定第一张工单（和是否需要建项目）：

- 答疑 / 误报 / 重复 / 不做 → 不建项目、不建工单，按 `maintainer` 的对外动作规则回复；
- 修复（恢复既有预期行为）→ 建项目（如还没有）+ 一张修复工单，`to="dev"`；不建需求单、方案、拆解；
- 需求（改变行为 / 范围 / 验收）→ 建项目（如还没有）+ 一张需求工单，`to="pm"`，附 `maintainer` 的 triage 交接单；
- 已有明确 PRD / 方案 / 设计 → 跳过已完成的上游，直接从下一道未完成的工作开始建单。

只由 CTO 决定起始点；后续角色收到工单后往下游走，不回头重新分诊。

### 3. 用自己的专业能力完成这一单

- 按当前角色加载对应专业 Skill：PM 用 `pm-prd` / `pm-handoff`，CTO 用 `architect-tech-spec` / `dev-task-plan`，UIUX 用 `uiux-*`，Dev Leader 用 `dev-dispatch-contract` / `dev-quality-gate`。
- 只在当前工单范围内做事；不替下游做决定、不扩范围、不改验收标准。
- 产物必须能落到 `output_content` 和 `outputs`：结论、证据（命令与退出码 / 链接 / 文件）、未覆盖项、风险；`outputs` 挂文件元数据。

### 4. 决定下一步交给谁

做完这一单，按下面判断下一步，**不要靠聊天口头转交**：

- **已交付完毕，没有新的下游工作** → `workitem_submit`；需要人审的按 `requires_review` 进 `in_review`，由人在 Web / 飞书处理。
- **PM 做完需求**：`xs` / `s` 建开发工单 `to="dev"`；`m` / `l` 建方案工单 / 拆解工单 `to="cto"`（两者可以合在一张工单，不强制拆开）。
- **CTO 做完方案 / 拆解**：涉及界面建设计工单 `to="uiux"`；否则建开发工单 `to="dev"`。多个开发任务用 `blocked_by` 串依赖，不按文件或技术层拆单。
- **UI/UX 做完设计**：`workitem_submit` 交回发起工单的人，由其继续建开发工单；UIUX 不自己派开发。
- **Dev Leader 做完开发 / 修复**：内部评审与独立验收通过后 `workitem_submit` 交回发起工单的人。
- **需要别人先交付**：建下游工单并把 `blocked_by` 指向前置工单；依赖 `done` 后才会解锁。
- **缺信息 / 冲突 / 需要拍板**：停下来问人，必要时建一张 `to="human"` 的工单；人回答后再继续。

每张下游工单只写一个承接角色、一个可独立验收的结果；一张卡包含不相关结果就拆，两个任务无法独立验收就合。

### 5. 把交接写清楚再提交

新建工单用 `workitem_create`，`input_content` 固定写清这些项（没有就写「无」）：

```markdown
类型：修复 / 需求 / 方案 / 拆解 / 设计 / 开发
目标：一句话说明要交付什么
来源与背景：issue 链接 / 上一张工单编号 / 关键上下文
输入材料：文件或链接（用 inputs 挂文件元数据）
交付要求：要产出什么、给谁看
验收：可观察的验收标准；不能只看“做完了”
约束：不做什么、边界、截止条件
```

- `title` 写明工作类型与主题，便于 `workitem_list` 一眼认出。
- `to` 写承接角色（`pm` / `cto` / `uiux` / `dev` / `human`）；`from` 由工具自动取当前会话。
- `requires_review` 按风险设置：需要人拍板的交付设 `true`。
- 提交用 `workitem_submit`：`output_content` 必填，`outputs` 挂输出文件；agent 承接必须带匹配的 `lease_id`（从工单通知或 `workitem_get` 取），否则报 `lease_lost`。
- 改单用 `workitem_update`（`working` 状态带 `lease_id`）；取消用 `workitem_cancel` 并写原因。

### 6. 交完就停

提交或建完下游工单后，本轮就结束。不反复催、不替下一个承接人开工、不在聊天里重复发一遍结论；等调度或对方交接。

## 反模式

| 借口 | 现实 |
|---|---|
| 我在聊天里说过了 | 没写进 WorkItem 等于没交接，换个人就丢 |
| 所有需求都先把需求、方案、拆解走全 | 小修小补直接建开发工单；按级别裁剪 |
| 我顺手把下游也建了吧 | 只建下一站；更细的拆解由下一站角色决定 |
| 没 `lease_id` 也能提交吧 | agent 承接必须带匹配 `lease_id`，不对就是 `lease_lost` |
| 我先干着，等依赖好了再说 | 被 `blocked_by` 卡住就等 `done`，提前做会返工 |
| 进度我记得 | 先 `workitem_list` 看真实状态，不凭记忆 |

## 检查清单

- [ ] 已用 `workitem_get` / `workitem_list` 确认输入、依赖和当前项目状态
- [ ] 已用自己的角色专业 Skill 完成本单，未越界、未改验收标准
- [ ] 下一站是谁、是否需要人审、是否需要 `blocked_by` 已判断清楚
- [ ] `input_content` 七项齐全（没有写「无」），`to` 只有一个承接角色
- [ ] `workitem_submit` 带匹配 `lease_id` 与完整 `output_content` / `outputs`
- [ ] 交完已停下，没有口头交接、没有替下游开工
