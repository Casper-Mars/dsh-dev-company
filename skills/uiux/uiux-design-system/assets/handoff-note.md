# 设计交付单：<项目 / 屏>

## 设计引用

- `design_ref`：`<commit sha>`
- `Figma`：`<file key / node id / revision>`
- 文本契约：`design/contract/`

## 覆盖的契约

| 类型 | ID | 路径 |
|---|---|---|
| screen | `<screen id>` | `design/contract/screens/*.yaml` |
| component | `<component id>` | `design/contract/components/*.yaml` |
| state | `<screen id>/<state>` | `design/contract/states/*.yaml` |
| flow | `<flow id>` | `design/contract/flows/*.yaml` |

## 不在本期

- <明确排除项>

## 未解决歧义

- <unresolved id / owner / 原因>

## 评审结论

- 通过，总分 <x>/10。

## 给实现的要点

- 按语义 tokens 实现，禁止裸 hex / px。
- 断点：<...>
- 动效：<时长 / 缓动 / reduced-motion>
- 截图只有在节点、状态、视口已绑定时才作为补充证据。
