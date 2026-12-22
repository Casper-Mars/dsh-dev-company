---
name: dev-company-workflow
description: 工作交接与流转：完成一项工作后如何判断交给谁，并用 WorkItem 工具写清交接内容、挂依赖、提交。任一角色准备交接或提交工作时使用。
---

# 工作交接与流转

## Iron Law

> 一项工作在同一时刻只能有一个承接人；没有写进 WorkItem 的交接，不算交接。

## 如何判断交接对象

- **还有下游工作要接力**：交给角色 persona 或当前工作约定的下一个承接角色；拿不准就问发起工单的人，不猜。
- **本单已完成且没有下游**：把结果提交回当前工单，交回发起工单的人；不需要另建下游工单。
- **需要别人先交付**：把依赖工单编号填进 `blocked_by`（或先建前置工单再挂住），依赖变成 `done` 后再开工，不提前做。
- **缺信息 / 范围冲突 / 需要拍板**：交给 `human`，不替人做决定；人答复后再继续。
- 一张下游工单只交给一个承接角色、只写一个可独立验收的结果；不把同一份工作同时交给多个角色。
- 交接前先用 `workitem_list`（必带 `project_id`）看本项目已有工单，避免重复建单；能用原工单返工就不要另开一张。

## 怎么用工具交接

| 工具 | 用途 |
|---|---|
| `workitem_list` | 交接前查看本项目有哪些工单、状态与承接方（必带 `project_id`），确认不重复、不遗漏 |
| `workitem_get` | 读单张工单的完整内容、输出与依赖，确认 `lease_id` 与 `blocked_by` |
| `workitem_create` | 建下游或前置工单：`project_id` / `title` / `input_content` / `to` / `requires_review` / `blocked_by` / `inputs` |
| `workitem_update` | 改标题、交接内容、依赖或输入；`working` 状态必须带当前 `lease_id` |
| `workitem_submit` | 提交本单结果：`output_content` 必填，可带 `outputs`；agent 承接必须带匹配 `lease_id`；审核中（`in_review`）更新交付内容也用它（状态保持 `in_review`，不带 `lease_id`） |
| `workitem_cancel` | 取消 queued / working 的工单并写原因 |

新建工单时，`input_content` 固定写清这些项（没有就写「无」）：

```markdown
类型：这一单是什么工作
目标：一句话说明要交付什么
来源与背景：issue 链接 / 上一张工单编号 / 关键上下文
输入材料：文件或链接（用 inputs 挂文件元数据）
交付要求：要产出什么、给谁看
验收：可观察的验收标准；不能只看“做完了”
约束：不做什么、边界、截止条件
```

- `title` 写明工作类型与主题，便于后续 `workitem_list` 识别。
- `to` 写承接角色（或 `human`）；`from` 由工具自动取当前会话，不用手填。
- `requires_review` 按风险设置：需要人拍板的交付设 `true`，进入 `in_review` 由人在 Web / 飞书处理。
- `output_content` 写清结论、证据（命令与退出码 / 链接 / 文件）、未覆盖项与风险；`outputs` 挂输出文件元数据。

## 红线与规则

- 不在聊天里口头交接：所有交接、依赖和结果都要写进 WorkItem。
- 不在 `working` 状态不带 `lease_id` 提交：agent 承接必须带匹配的 `lease_id`，否则报 `lease_lost`。
- `blocked_by` 只能指向同一项目的工单且不能成环；只有 `done` / `cancelled` 解锁，`failed` 不解锁。
- agent 不替人在 `in_review` 里通过或驳回；改验收标准、替下游做决定都算越界。
- 不替下一个承接人开工，不预先铺完整条下游链；一次只交下一站。
- 提交或建完下游工单后，本轮就结束；不反复催、不重复发结论。
- 反模式：把说明写在聊天里不建单；用 `workitem_update` 绕开重新提交；不查已有工单重复建单；把内部执行步骤也拆成跨角色工单。

## 检查清单

- [ ] 已用 `workitem_list`（带 `project_id`） / `workitem_get` 确认已有工单、依赖与 `lease_id`
- [ ] 已确定交接对象：下游角色 / 交回发起人 / `human`，只一个
- [ ] `input_content` 七项齐全（没有写「无」）
- [ ] 需要依赖时已写 `blocked_by`；需要人审时已设 `requires_review`
- [ ] `workitem_submit` 带匹配 `lease_id` 与完整 `output_content` / `outputs`
- [ ] 交完已停下：没有口头交接、没有替下游开工
