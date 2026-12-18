# 前端 UI 专项 · 编码实践

`react-ui` 栈 skill 的按需细则，动手写代码前读。命令、通过口径与失败判据在同目录的 `SKILL.md`，
评审关注点见 `review.md`；评审维度与原则的唯一正文是 Skill `dev-code-review`，本文件不复述。

## 设计契约与 token

- 颜色、间距、字号、圆角只从 design token 取；实在要例外就在旁边写注释说明为什么；
- 组件变体用 `variant` / `size` 这类联合类型表达，不用三四个布尔开关拼状态；
- token 与设计稿一一对应，改 token 就是改契约（要看影响面）；
- 不允许在组件里写裸色值、裸 px（1px 边框这类例外要统一收口）。

## 状态矩阵

- 每个交互面至少覆盖：默认 / hover / active / focus-visible / disabled / loading / error / empty；
- 状态变化不靠「看起来还行」判断，写进状态矩阵列出来；
- 加载态要给骨架或占位，不要空白，也不要无限转圈（给超时与重试）。

## 可访问性

- 对比度：正文 ≥ 4.5:1，大字号 ≥ 3:1；只用颜色传达状态不算合格；
- 键盘可达：Tab 顺序合理、焦点可见、Esc 可关、Enter 提交；
- 语义与 ARIA：用原生语义元素，`aria-*` 只在语义不够时加；
- 表单：`label` 关联控件，错误用 `aria-describedby` 关联；
- 动效：尊重 `prefers-reduced-motion`，不做必须看懂的动画。

## 布局与溢出

- 移动档先保证内容不溢出：长文本换行、长列表滚动、按钮不被挤出容器；
- 固定宽高的容器要给出溢出策略（`overflow`、`min-width`、省略号）；
- 断点用设计给的档位（desktop / tablet / mobile），不在业务逻辑里读断点判断；
- 容器宽度变化时不出现横向滚动条。

## 组件 API

- props 最小：不给外部留「透传所有 HTML 属性」的漏洞；
- 组件不自己取数，也不读 `localStorage` / `window`（SSR 与测试都会炸）；
- 导出面变化（新增必填 prop、改默认样式）属于契约变更，要写进提交说明；
- `children` 与插槽形态写清类型。

## 文案与错误态

- 按钮文案与提交行为一致（「删除」不会提交表单）；
- 错误提示说清哪一项、怎么改，不只写「操作失败」；
- 空态给下一步（引导创建或说明为什么空）；
- 文案不硬编码在多处，走文案表或常量。

## 反模式（见一条改一条）

- 用 `outline: none` 去掉焦点样式；
- 图标按钮没有可读文本（`aria-label` 缺失）；
- 硬编码颜色与间距，绕开 token；
- 组件里读 `localStorage` 或 `window`；
- 只做默认态，hover / disabled / error 全部缺；
- 用 `dangerouslySetInnerHTML` 渲染未净化的富文本。
