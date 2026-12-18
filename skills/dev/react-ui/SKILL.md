---
name: react-ui
description: 前端 UI 专项：改动落在组件 / 样式 / 设计契约（tsx、jsx、vue、css、stories、design token）、需要打开看一眼或评审界面时加载——L0 / L1 黑盒验收（起 dev server、切视口、截图看图、判定是否升 L2）与组件编码实践、评审细则。不用于纯逻辑与数据边界（读 react / node-ts），也不是技术栈路由目标。
---

# 前端 UI 专项（非技术栈路由目标）

本 skill 是 `react` / `node-ts` 之上的 UI 补充分支，覆盖两件事：
**行为对不对**用 L0 / L1 黑盒看（起服务 → 切视口 → 截图 → 看图），**代码里有没有写对**按组件契约、状态模型与可访问性评审。
逻辑分支、数据边界、长期回归仍走 L2（见栈 skill `react` 的「测试」节）。

## 判栈确认（加载后先看）

加载前的判栈只看 frontmatter 的 `description` 那一行（模型只看得到 name 与 description）；
这一节是加载后的复核：确认仓库确实是本栈，再按下面的文件布局读。

| 信号 | 说明 |
|------|------|
| diff 触及 `*.tsx` / `*.jsx` / `*.vue` / `*.css` | 组件或样式变更 |
| `design/` / `*.stories.*` / `tokens.*` | 设计契约来源（token、状态矩阵） |
| `a11y` / `aria-*` 相关改动 | 可访问性关注点 |
| 卡片要求「页面 / 交互 / 断点」可见结果 | 行为验收，走 L0 / L1 |
| 组件导出面（`index.ts` 的 re-export）变化 | 组件契约变更 |

## 按角色读什么

本文件是三个角色共用的命令层与口径；按栈细则在同目录的 references 里，**用到才读**：

| 谁、什么时候 | 读哪份 |
|---|---|
| Developer 动手写代码前 | `references/coding-practices.md` —— 设计契约与 token / 状态矩阵 / 可访问性 / 布局与溢出 / 组件 API / 动效 / 文案与错误态，附反模式清单 |
| Reviewer 做代码评审前 | `references/review.md` —— 按栈关注点与 blocker / major / minor 判据 |
| Tester 做黑盒验收（L0 / L1） | 两份都不用读，验收步骤在本文件 |

评审维度与原则的唯一正文是 Skill `dev-code-review`，本文件不复述。

## 黑盒验收（L0 / L1）

### 起服务

- `pnpm dev`（Vite 默认 5173，Next 默认 3000）；容器里跑要加 `--host 0.0.0.0`，否则只有容器内可达。
- 用 `tool-jobs` 后台跑，别前台阻塞；等到 `curl -sI http://127.0.0.1:<port>` 返回 200、或页面 body 非空再截图。
- 端口被占先 `lsof -i :<port>` 查占用，不要靠猜端口。

### 切视口

用 `browser_viewport`（`dsh-browser-native`）：

| 档 | width × height | DPR | mobile | touch |
|---|---|---|---|---|
| desktop | 1440 × 900 | 1 | false | false |
| tablet | 1024 × 768 | 2 | false | false |
| mobile | 390 × 844 | 3 | true | true |

抽样规则：普通卡默认 **desktop + 一个移动档**；只有「响应式专项任务」才跑三档。
跑完调 `browser_viewport({ reset: true })` 复位，别把视口状态带到下一张图。

### 截图

1. `browser_navigate` 打开目标路由（SPA 用 hash / route 直达，别靠点菜单绕）。
2. `browser_screenshot` 落盘；文件放 **`.shots/`**，该目录必须已在 `.gitignore` 里，不入库。
3. 每张图用 `read_image` **真的看一眼**；只把路径写进报告不算验收。
4. 命名 `<screen>__<viewport>__<state>.png`，报告里引用相对路径。

### 判断口径（看到什么算不对）

按优先级：

1. 布局塌陷、横向滚动条（`document.scrollingElement.scrollWidth > clientWidth`）；
2. 断点错位：移动档出现宽表格、按钮不可点、文字截断；
3. 状态缺失：空 / 错 / 加载态看不到；
4. token 违规：硬编码颜色、间距与设计不符（交 `dev-ui-review` 判级）；
5. 文案、路由、返回行为与卡片写的行为清单不一致。

### 何时升级到 L2

只有三种情况，写清是哪一类并在 `tests/` **只写一次**：

- **回归保护**：这条路径以后会被反复改；
- **逻辑分支**：同一交互按数据分叉，肉眼不好证明；
- **数据边界**：空 / 超长 / 并发 / 失败重试。

没有理由就不要升 L2。断言形态与命令按栈 skill `react` 的「测试」节取。

## 禁止

- 禁止在仓库里写一次性截图 / 断言脚本（`board-shots.mjs`、`ui-verify.mjs` 之类）；
- 禁止提交 `.shots/`；
- 禁止只贴截图路径、不看图就下结论；
- 禁止用组件测试替代"打开看一眼"。

## 已知限制

- **工具面没有 `browser_viewport` 时**：先做桌面单视口 + 手工截图，报告里标注限制；不要为此写脚本。
- **登录墙**：用仓库已有的 dev 登录态或 seed 用户；不要为截图在仓库里加绕过代码。
- **SSR / 非 SPA**：先确认首屏渲染完成（`networkidle` 或等关键元素出现）再截。
- **需要真实数据**：用仓库自带 seed / mock；现造数据层属于越界。

## 常见坑

1. 受控组件 value 与 onChange 不匹配，输入框变只读；
2. 用 CSS 断点做逻辑判断（应在渲染层做）；
3. aria-label 缺失导致图标按钮无语义；
4. 动画与 `prefers-reduced-motion` 冲突；
5. 在组件里直接读 `localStorage`，SSR 下报错。

