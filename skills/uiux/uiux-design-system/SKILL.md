---
name: uiux-design-system
description: 搭建设计系统：语义 token（颜色/间距/圆角/阴影/字体）、组件契约与变体、状态矩阵，以及文本优先的交付契约（design_ref 与可验收的 screen/component/state/flow）。把视觉方向落成可复用、可交接的规范，或要确认交付物是否齐全时使用。
---

# 设计系统：把方向落成契约

设计系统的价值在于**约束**：让不同的页面、不同的人做出来是一套东西。
产出是文本契约 + token 文件，不是口头约定。

token 角色说明见 `references/token-roles.md`；token 模板见 `assets/design-tokens.md`。

## 第一步：先有语义，再有数值

写 token 的顺序永远是「角色 → 数值」，不是「找一个好看的颜色」。

- 颜色：`color.bg` / `color.surface` / `color.border` / `color.text` / `color.textMuted` /
  `color.primary` / `color.onPrimary` / `color.success` / `color.warning` / `color.danger` / `color.info`。
- 间距：4 或 8 的倍数阶（`space.1..12`）。
- 圆角：`radius.sm/md/lg/full`。
- 阴影：`shadow.sm/md/lg`（层级，不是装饰）。
- 字体：`font.sans` / `font.mono`，字号阶 `text.xs..3xl`，行高与字重成对。

## 第二步：组件契约

每个组件写清：结构、变体（variant）、尺寸、状态、可访问性。

必写状态（缺一不可）：`default / hover / focus / active / disabled / loading /
error / empty`（列表类加 `long-list`）。

变体优先用「语义属性」而不是「颜色名」：`primary`/`secondary`/`ghost`/`danger`，
而不是 `purple`/`gray`。

## 第三步：状态矩阵

按「屏 × 状态」列矩阵。每格要么指到一张图/线框，要么写「不适用 + 原因」。
列了就必须有产出；空白不允许。

## 第四步：自检

- 实现里不应出现裸 hex / px（除 token 定义处）。
- 对比度：正文 ≥ 4.5:1，大字 ≥ 3:1。
- 每个交互元素有可见 focus 态。
- 深色模式单独定义，不是反色。

## 第五步：交付契约（design_ref）

`design/` 下交付物以文本契约为主：缺一项不算可交接：

| 项 | 内容 |
|---|---|
| contract | 屏、组件、状态、流程与交接口径；模板由 `uiux-description-protocol` 约定 |
| tokens | 已填值、校验通过 |
| components | 结构 / 变体 / 状态矩阵 / 可访问性 |
| screens/* | 每屏：结构、token、状态、断点、交互 |
| flows | 入口 / 步骤 / 分支 / 退出 |
| design_ref | 上述文本契约的 commit sha |

`refs/*.png` 是可选补充，只保留文本无法消除歧义的视觉证据；不得用截图数量代替契约完整性。

- 交付时写 `design_ref: <commit sha>`，列出覆盖的屏与状态，没覆盖的写「不在本期」；评审须通过（`uiux-design-review`，0 分维度清零）。
- `design_ref` 与「必须覆盖的状态」清单是下游拆任务与验收的输入。拆任务、派发与实现验收不由本角色做，本技能只保证这两样齐、能对上。
- 视觉偏差回设计稿修，不在实现里「顺手改」。
- 交付单模板见 `assets/handoff-note.md`。

## 反合理化

| 借口 | 现实 |
|---|---|
| 先写页面，token 后面统一 | 页面结构决定 token 组合，补不回来 |
| 这个组件特殊，加个新色 | 例外写进组件契约并说明理由，不是偷偷加 hex |
| 状态太多，先做 default | 空/加载/错误态是产品的一部分，不是附属 |
| 颜色名挺好懂 | 换成语义名，换肤和深色模式才有解 |
| 先合并，回头补设计 | 没有 design_ref 的下游没法验收，等于没做 |
