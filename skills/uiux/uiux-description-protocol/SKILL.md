---
name: uiux-description-protocol
description: 建立文本优先的 UI/UX 描述协议，把产品意图、页面结构、组件、状态、流程、token 与验收口径写成稳定、可解析、LLM 友好的文本契约；截图只作为补充证据，或在视觉歧义无法由文本消除时使用。需要让 UI/UX、开发和验收团队依据同一份契约工作时使用。
---

# 描述协议：文本是主契约，截图是证据

这套协议解决的是「设计结论只存在于图片里」的问题。标准交付物是结构化 YAML：可搜索、可拆分、可比较、可交给下游角色实现与核对。

## 使用顺序

1. 先读 `uiux-discovery` 的设计方向，再把方向改写为本协议的五类记录。
2. 用 `assets/design-context-template.yaml` 建立来源、范围和真相优先级。
3. 用 `assets/screen-template.yaml` 描述屏；用 `assets/state-matrix-template.yaml` 描述状态覆盖。
4. 用 `assets/component-template.yaml` 描述组件；用 `assets/flow-template.yaml` 描述流程。
5. 用 `assets/implementation-handoff-template.yaml` 形成开发与验收清单。
6. 截图只在状态矩阵或交接清单明确要求时生成，不能替代文本契约。

## 最小交付物

| 记录 | 作用 | 主字段 |
|---|---|---|
| 产品与屏规格 | 描述意图、结构、布局与文案 | `id` / `goal` / `regions` / `elements` / `layout` |
| 状态矩阵 | 枚举每屏的行为与可见结果 | `screen_id` / `state` / `trigger` / `visible` / `next_action` |
| 组件契约 | 描述可复用组件的语义与变体 | `id` / `anatomy` / `variants` / `states` / `a11y` |
| 流程 | 描述入口、步骤、分支、退出 | `entry` / `steps` / `branches` / `exit` |
| 交付清单 | 给开发和验收明确范围与口径 | `design_ref` / `covered` / `excluded` / `acceptance` |

## 强制字段

- 所有屏、组件、状态使用稳定 ID，如 `screen.checkout.confirm`、`component.button.primary`。
- 区块按阅读顺序编号，并写明角色、文案、可交互动作与可见条件。
- 布局写响应规则，不写只存在于截图里的模糊词，例如「放在中间偏上」。
- 文案写真实文本或明确占位类型；不得使用「Lorem ipsum」掩盖长度与换行问题。
- 状态不得只写名称，必须写触发条件、可见变化、可用动作与退出方式。
- 验收口径必须可判定：可观察的布局、文案、交互、断点、空态或错误状态。
- 无法由文本消除歧义时，才标注需要截图，并写明截图用途与视口。

## 文本优先的判定规则

| 情况 | 处理 |
|---|---|
| 有清晰结构与文案 | 用屏规格与组件契约，不强制截图 |
| 状态差异可枚举 | 用状态矩阵，不强制逐状态截图 |
| 响应式规则可定义 | 写断点、列宽、重排与隐藏规则，不强制三视口截图 |
| 品牌质感或复杂视觉无法写完整 | 保留少量参考截图，文本仍写比例、层级、色彩角色和动效 |
| 验收需要运行时证据 | 截图或观察记录作为补充证据，不替代文本口径 |

## Figma 图层摘要

Figma MCP 或适配层只向 Agent 提供精简图层摘要，不直接 dump 完整节点对象：

- 保留节点 ID、类型、名称、直接父子关系、尺寸、布局模式和约束。
- 保留文本、组件属性、变量引用和可导出资源引用。
- 不保留无关调试字段、绝对坐标细节和无语义的自动生成名称作为主依据。
- 每个屏、区块和元素都保留 `figma_node_id`，作为证据锚点。
- MCP 返回的数据先转换为下面的语义契约，再允许下游角色读取。

原始布局可作为诊断数据保留；开发消费的是语义布局：排列方向、间距、内边距、对齐和断点规则。

## 输出位置

- `design/contract/design-context.yaml`：来源、范围和 authority。
- `design/contract/screens/*.yaml`：屏规格。
- `design/contract/components/*.yaml`：组件契约。
- `design/contract/states/*.yaml`：状态矩阵。
- `design/contract/flows/*.yaml`：流程。
- `design/contract/unresolved.yaml`：未解决歧义。
- `design/contract/implementation-handoff.yaml`：开发与验收交接。
- `design/tokens/semantic-tokens.yaml`：语义 token。
- `design/refs/*.png`：可选视觉证据，不是需求来源。

固定 schema 见 `schemas/`；各模板见 `assets/*.yaml`。

兼容模板（旧版 Markdown）：`assets/protocol.md`、`assets/screen-spec.md`、`assets/component-spec.md`、`assets/state-matrix.md`、`assets/implementation-handoff.md`。

校验规则见仓库的 `scripts/validate-uiux-contract.mjs`：缺引用、缺状态、缺截图绑定或混入未定义歧义时，交付不得通过。

## 开发与验收

- 开发先读 screen、component、state、flow 与 handoff；按 ID 在代码与测试命名中保留可追踪性。
- 验收按文本口径逐条判定；截图只补充布局或运行时证据，不得凭截图臆测未写明的需求。
- 缺少交互、状态、断点或文案时，向设计角色补契约，不在实现里自行发明。
- 能用文本断言的字段优先使用文本断言；截图用于肉眼难以在文本中稳定表达的结果。

模板：`assets/design-context-template.yaml`、`assets/screen-template.yaml`、`assets/component-template.yaml`、`assets/state-matrix-template.yaml`、`assets/flow-template.yaml`、`assets/implementation-handoff-template.yaml`。

## 禁止

- 不用一组截图代替结构化屏规格。
- 不用模糊词（左边一点、接近、差不多、看起来好看）作为验收条件。
- 不把截图命名、文件数量或视觉相似度当作需求真相。
- 不让开发从截图猜文案、区块顺序、状态、断点或可访问性要求。
- 不新增无来源的页面、状态、组件或交互。
