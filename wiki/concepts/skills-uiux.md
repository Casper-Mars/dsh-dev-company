# UI/UX Skill 家族
这页回答：UI/UX 有哪些 Skill、各自干什么、什么时候读、边界在哪。

## 条目与归属

### uiux-discovery

- 干什么：界面设计的前置：搞清产品类型、目标用户、使用场景与约束，产出可执行的设计方向（design brief）。
- 什么时候读：接到新项目 / 新模块、方向未定或很模糊时；只要改的是整体方向而不是单屏细节，就先读它。
- 边界：不用于已有方向的出图与实现。

### uiux-pro

- 干什么：设计智能推荐：按行业、产品类型与气质给出风格方向、配色方案、字体配对与动效基调，并说明取舍理由。
- 什么时候读：方向有了但还没定风格 / 配色 / 字体 / 动效基调，或要拿多套方案对比给非设计的人选时。
- 边界：只给风格推荐与取舍，不产出设计契约、线框与效果图。

### uiux-wireframe

- 干什么：生成低保真、黑白线框图（SVG 或查看页），只用结构说话。
- 什么时候读：结构还没定、要先讨论布局 / 信息层级 / 导航，或在定视觉前快速对齐「这屏大概长什么样」时。
- 边界：不碰颜色与品牌。

### uiux-design-system

- 干什么：搭建设计系统：语义 token（颜色 / 间距 / 圆角 / 阴影 / 字体）、组件契约与变体、状态矩阵。
- 什么时候读：风格已定，需要产出 tokens、组件契约、状态矩阵，或为某个页面 / 组件补规范时。
- 边界：先有语义再有数值；不产出效果图（那是 uiux-prototype）。

### uiux-prototype

- 干什么：产出确定性效果图：三视口乘状态矩阵，作为人工验收与视觉回归的依据。
- 什么时候读：已有设计实例与 tokens，需要出截图供人工验收或做视觉回归时。
- 边界：前提是已有设计契约与 tokens；不负责方向定位与规范设计。

### uiux-frontend-design

- 干什么：前端设计的品味层：字体选择、动效、背景与主题，专治千篇一律的 AI 味。
- 什么时候读：界面已经能用但「一看就是 AI 做的」、缺品牌感，或要做落地页 / 营销页需要更强视觉表达时。
- 边界：只做品味层（字体 / 动效 / 背景 / 主题），不替代 uiux-discovery 的定位与 uiux-design-system 的规范。

### uiux-handoff

- 干什么：设计交接契约：design_ref、屏与状态清单、验收口径，以及 dev 实现与 Tester 核对的一致性规则。
- 什么时候读：设计完成准备提交 design 卡、拆 dev 卡、或验收 dev 实现时。
- 边界：只定交接契约与验收口径，不做前端实现与功能验收。

### uiux-design-review

- 干什么：设计评审与打分：按 rubric 检查结构、token 使用、状态覆盖、可访问性与反 AI-slop，产出可执行的修改清单。
- 什么时候读：设计稿自检、他人评审、合并前把关，或验收 dev 实现与设计是否一致时。
- 边界：出修改清单不直接改稿，不替代功能验收与代码评审。

## 锚点

- `skills/uiux/uiux-discovery/SKILL.md` — uiux-discovery 的正文来源（主锚点）
- `skills/uiux/uiux-pro/SKILL.md` — uiux-pro 的正文来源
- `skills/uiux/uiux-wireframe/SKILL.md` — uiux-wireframe 的正文来源
- `skills/uiux/uiux-design-system/SKILL.md` — uiux-design-system 的正文来源
- `skills/uiux/uiux-prototype/SKILL.md` — uiux-prototype 的正文来源
- `skills/uiux/uiux-frontend-design/SKILL.md` — uiux-frontend-design 的正文来源
- `skills/uiux/uiux-handoff/SKILL.md` — uiux-handoff 的正文来源
- `skills/uiux/uiux-design-review/SKILL.md` — uiux-design-review 的正文来源
- `src/roles/uiux/domain.ts#UIUX_DOMAIN` — 8 条 Skill 的元数据清单
- `tests/domain.spec.ts` — 数量 12 / 11 / 18 / 8 与清单一致的机检
