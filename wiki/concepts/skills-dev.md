# Dev Skill 家族
这页回答：Dev 有哪些 Skill、各自干什么、什么时候读、边界在哪。

## 条目与归属

### dev-environment

- 干什么：Agent 侧开发环境管理规程：环境定义放 `<workspace>/.agent-env/`，开工先查后建、一 repo 一容器、交付前按账本与 label 双路核销、收尾按固定顺序回收。
- 什么时候读：任何要构建、测试、运行、装依赖、起服务的任务开工前，或要准备容器 / 浏览器 / 数据库等运行环境时。
- 边界：不用于纯文档 / 纯阅读任务；只教判断与动作，不依赖随 Skill 分发的脚本。

### dev-dispatch-contract

- 干什么：Leader 派发契约：11 字段上下文卡片、切分任务规则、preset 选择表、证据分级、回报与失败格式、DISPATCH= 轨迹行。
- 什么时候读：准备调用 subagent 派发任务之前，或收到子 agent 回报要核对格式时。
- 边界：只管派发契约，不承载评审与验收判据（那是 dev-quality-gate）。

### dev-quality-gate

- 干什么：交付质量门：评审与独立验收的分工、四类证据、按仓库脚本跑三件套、缺陷分级与打回条件、报告模板。
- 什么时候读：收到子 agent 产物或 Tester 报告、准备 commit、准备把任务标为完成时。
- 边界：评审不等于验收；验收结论归 Tester，本 Skill 不给 PASS / FAIL 的替代品。

### dev-worktree-git

- 干什么：两级分支规范：项目集成分支 `feature/<项目号>` 收口，每个开发任务一条 `task/<任务号>` 分支与独立 worktree，任务 PR 合入项目分支，收尾一个 PR 合入默认分支。
- 什么时候读：项目立项建集成分支、开发任务开工建任务 worktree、任务交付开 PR、项目收尾与清理时。
- 边界：只管分支、worktree、提交与 PR 的规范与顺序，不改验收标准与业务实现。

### dev-implementation-plan

- 干什么：编码前把任务拆成可执行的小步计划：改哪些文件、接口怎么变、先写什么测试、每步怎么验证。
- 什么时候读：编码前做实现计划、把任务拆成小步、确定文件与测试顺序时。
- 边界：不做需求拆解、技术选型与验收结论。

### dev-code-review

- 干什么：提交前自审或评审同伴代码：正确性、边界、错误处理、测试、安全与可读性，输出可执行的修改项。
- 什么时候读：提交前自审、同伴代码评审、PR 合并前检查时。
- 边界：不做需求验收、架构决策或格式检查。

### dev-systematic-debugging

- 干什么：系统化排查缺陷：稳定复现、缩小范围、定位根因、修复并补回归测试。
- 什么时候读：排查 bug、复现失败、定位根因、补回归测试时。
- 边界：不做需求变更、代码评审或性能优化。

### dev-observability

- 干什么：为代码加日志、指标、追踪与告警，让问题能被发现和定位。
- 什么时候读：加日志、指标、追踪、告警，排查可观测性缺口时。
- 边界：不做业务指标定义与产品分析。

### dev-release

- 干什么：准备与执行代码发布：版本号、构建产物、变更记录、灰度与回滚、依赖与安全补丁。
- 什么时候读：发版、构建产物、版本号、changelog、灰度回滚、依赖补丁时。
- 边界：不做产品发布说明与市场沟通。

### dev-retro

- 干什么：任务复盘规范：触发条件、失败模式分类、单变量改进提案格式（现象 / 证据 / 预期指标 / 回滚）。
- 什么时候读：任务交付后、同一类问题重复出现时，或准备修改 Skill / 流程 / 规则前。
- 边界：不把一次性偏好当规则，改进提案坚持单变量。

### dev-ui-verify

- 干什么：UI 黑盒验证流程（L0 / L1）：起 dev server、切三档视口、截图、看图判断，并判定是否升级到 L2。
- 什么时候读：交付或验收 UI 改动（布局、断点、交互、状态）需要截图证据时。
- 边界：不带脚本、不在仓库留验证装置；不用于逻辑断言与数据边界（那属于 L2）。

### dev-ui-review

- 干什么：按风险抽样核对 UI 实现与设计契约：token 使用、状态矩阵、对比度、可访问性与断点，输出 file:line 偏差清单与 blocker / major / minor 分级。
- 什么时候读：验收 UI 交付、对照 design_ref 检查实现偏差时。
- 边界：不用于功能回归与性能测试；默认抽样 3 点，不逐屏全量。

### node-ts

- 干什么：Node / TypeScript 技术栈（package.json，无前端框架）：环境准备、构建、typecheck、vitest / jest 命令、通过口径、失败判据与常见坑；正文有「按角色读什么」一节指路。
- 什么时候读：目标仓库根有 package.json 且没有前端框架依赖、需要确定构建 / 静态检查 / 测试命令或评审时。
- 边界：不含前端框架项目的命令（那是 react）；只给本栈命令，不混别栈。
- 按需细则：`references/coding-practices.md`（写代码前读：类型与边界 / 模块与导出 / 错误与异步 / 副作用与配置 / 日志 / 依赖 / 测试 + 反模式）与 `references/review.md`（评审前读：按栈关注点与 blocker / major / minor 判据）；Tester 两份都不用读。

### react

- 干什么：React 技术栈（package.json + react 依赖 + 前端构建器）：环境准备、构建、typecheck、组件测试与 e2e 命令、通过口径、失败判据与常见坑；正文有「按角色读什么」一节指路。
- 什么时候读：目标仓库有 react 依赖与前端构建器、需要确定构建 / 静态检查 / 组件测试 / e2e 命令或评审时。
- 边界：组件 / 样式 / 设计契约的黑盒验收与可访问性走 react-ui。
- 按需细则：`references/coding-practices.md`（写代码前读：组件与 props / hooks 与状态 / 渲染 / 数据流 / 可访问性 / 测试 / 性能 + 反模式）与 `references/review.md`（评审前读：按栈关注点与 blocker / major / minor 判据）；Tester 两份都不用读。

### react-ui

- 干什么：前端 UI 专项：L0 / L1 黑盒验收（起 dev server、切视口、截图看图、判定是否升 L2）留在正文，组件编码实践与评审细则按需读。
- 什么时候读：改动落在组件 / 样式 / 设计契约（tsx、jsx、vue、css、stories、design token），需要打开看一眼或评审界面时。
- 边界：不是技术栈路由目标（不替代 react 等栈 Skill）；不用于逻辑断言与数据边界。
- 按需细则：`references/coding-practices.md`（写代码前读：设计契约与 token / 状态矩阵 / 可访问性 / 布局与溢出 / 组件 API / 文案与错误态 + 反模式）与 `references/review.md`（评审前读：组件评审关注点与 blocker / major / minor 判据）；Tester 做黑盒验收时两份都不用读，步骤在正文。

### go

- 干什么：Go 技术栈（go.mod）：环境准备与缓存兜底、构建、gofmt / go vet、go test 命令、通过口径、失败判据与常见坑；正文有「按角色读什么」一节指路。
- 什么时候读：目标仓库根有 go.mod、需要确定构建 / 静态检查 / 测试命令或评审分层与错误处理时。
- 边界：只给本栈命令与评审要点，不混别栈。
- 按需细则：`references/coding-practices.md`（写代码前读：包与分层 / 错误与 context / 并发 / 资源与 defer / API 与零值 / 日志与依赖 / 测试 + 反模式）与 `references/review.md`（评审前读：按栈关注点与 blocker / major / minor 判据）；Tester 两份都不用读。

### python

- 干什么：Python 技术栈（pyproject.toml / requirements.txt）：虚拟环境与锁文件、构建、ruff / mypy、pytest 命令、通过口径、失败判据与常见坑；正文有「按角色读什么」一节指路。
- 什么时候读：目标仓库根有 pyproject.toml 或 requirements.txt、需要确定环境 / 静态检查 / 测试命令或评审异常与安全时。
- 边界：只给本栈命令与评审要点，不混别栈。
- 按需细则：`references/coding-practices.md`（写代码前读：类型与结构 / 异常与错误链 / 可变默认值与副作用 / 异步 / 资源 / 配置 / 测试与工具 + 反模式）与 `references/review.md`（评审前读：按栈关注点与 blocker / major / minor 判据）；Tester 两份都不用读。

### harmony-arkts

- 干什么：鸿蒙 ArkTS 技术栈（build-profile.json5 / oh-package.json5）：DevEco 环境与降级口径、hvigorw 构建与测试、通过口径、失败判据与常见坑；正文有「按角色读什么」一节指路。
- 什么时候读：目标仓库是 HarmonyOS / OpenHarmony 工程、需要确定构建 / 测试命令或评审状态管理与权限时。
- 边界：只给本栈命令与评审要点，不混别栈。
- 按需细则：`references/coding-practices.md`（写代码前读：ArkTS 严格模式限制 / 状态管理装饰器 / 生命周期与资源 / 并发 / 权限 / UI 与性能 / 测试与依赖 + 反模式）与 `references/review.md`（评审前读：按栈关注点与 blocker / major / minor 判据）；Tester 两份都不用读。

### rust

- 干什么：Rust 技术栈（Cargo.toml / workspace）：工具链与缓存兜底、cargo fmt / clippy 静态检查、cargo test 与特性矩阵、通过口径、失败判据与常见坑；正文开头有「按角色读什么」一节，把两份按需细则指出来。
- 什么时候读：目标仓库根有 Cargo.toml（含 workspace）、需要确定构建 / 静态检查 / 测试命令或按栈评审 Rust 代码时。
- 边界：只给本栈命令与评审要点，不混别栈；混合仓库（Cargo.toml + package.json）按改动落点定主栈。
- 按需细则：`references/coding-practices.md`（写代码前读：类型先行 / 所有权 / 错误 / 迭代 / derive / 异步并发 / unsafe 与 feature / 文档与测试 + 反模式）与 `references/review.md`（评审前读：按栈关注点与 blocker / major / minor 判据）；Tester 只跑构建与测试不用读这两份。

## 锚点

- `skills/dev/dev-dispatch-contract/SKILL.md` — dev-dispatch-contract 的正文来源（主锚点）
- `skills/dev/dev-environment/SKILL.md` — dev-environment 的正文来源
- `skills/dev/dev-quality-gate/SKILL.md` — dev-quality-gate 的正文来源
- `skills/dev/dev-worktree-git/SKILL.md` — dev-worktree-git 的正文来源
- `skills/dev/dev-implementation-plan/SKILL.md` — dev-implementation-plan 的正文来源
- `skills/dev/dev-code-review/SKILL.md` — dev-code-review 的正文来源
- `skills/dev/dev-systematic-debugging/SKILL.md` — dev-systematic-debugging 的正文来源
- `skills/dev/dev-observability/SKILL.md` — dev-observability 的正文来源
- `skills/dev/dev-release/SKILL.md` — dev-release 的正文来源
- `skills/dev/dev-retro/SKILL.md` — dev-retro 的正文来源
- `skills/dev/dev-ui-verify/SKILL.md` — dev-ui-verify 的正文来源
- `skills/dev/dev-ui-review/SKILL.md` — dev-ui-review 的正文来源
- `skills/dev/node-ts/SKILL.md` — node-ts 的正文来源
- `skills/dev/react/SKILL.md` — react 的正文来源
- `skills/dev/react-ui/SKILL.md` — react-ui 的正文来源
- `skills/dev/go/SKILL.md` — go 的正文来源
- `skills/dev/python/SKILL.md` — python 的正文来源
- `skills/dev/harmony-arkts/SKILL.md` — harmony-arkts 的正文来源
- `skills/dev/rust/SKILL.md` — rust 的正文来源
- `skills/dev/rust/references/coding-practices.md` — rust 编码实践的按需细则
- `skills/dev/rust/references/review.md` — rust 评审要点的按需细则
- `skills/dev/node-ts/references/coding-practices.md` — node-ts 编码实践的按需细则
- `skills/dev/node-ts/references/review.md` — node-ts 评审要点的按需细则
- `skills/dev/react/references/coding-practices.md` — react 编码实践的按需细则
- `skills/dev/react/references/review.md` — react 评审要点的按需细则
- `skills/dev/react-ui/references/coding-practices.md` — react-ui 组件编码实践的按需细则
- `skills/dev/react-ui/references/review.md` — react-ui 组件评审要点的按需细则
- `skills/dev/go/references/coding-practices.md` — go 编码实践的按需细则
- `skills/dev/go/references/review.md` — go 评审要点的按需细则
- `skills/dev/python/references/coding-practices.md` — python 编码实践的按需细则
- `skills/dev/python/references/review.md` — python 评审要点的按需细则
- `skills/dev/harmony-arkts/references/coding-practices.md` — harmony-arkts 编码实践的按需细则
- `skills/dev/harmony-arkts/references/review.md` — harmony-arkts 评审要点的按需细则
- `src/roles/dev/domain.ts#DEV_DOMAIN` — 19 条 Skill 的元数据清单
- `tests/domain.spec.ts` — 数量 12 / 10 / 19 / 7 与清单一致的机检
