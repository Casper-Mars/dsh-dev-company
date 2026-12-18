# Node / TypeScript 技术栈 · 编码实践

`node-ts` 栈 skill 的按需细则，动手写代码前读。命令、通过口径与失败判据在同目录的 `SKILL.md`，
评审关注点见 `review.md`；评审维度与原则的唯一正文是 Skill `dev-code-review`，本文件不复述。

## 类型与边界

- 新代码不留 `any`；外部输入（JSON、env、文件、HTTP）先按 `unknown` 接，再用校验器或手写守卫窄化；
- `as` 只在紧邻一次运行时校验之后用，并写明依据；`!` 非空断言同理；
- 对外契约用 `interface`，组合与联合用 `type`，枚举值用联合字面量而不是 `enum`；
- 参数超过三个或含可选项时收成一个对象，并给显式类型；
- 泛型的约束（`extends`）写清楚，返回类型不靠 `any` 兜底。

## 模块与导出

- `package.json` 的 `exports` 是对外契约，改它等于改接口；
- 不建 barrel（`index.ts` 全量 re-export）——它让循环依赖变隐蔽，也拖慢启动；
- 依赖方向单向：`domain` 不 import `infra`，跨层类型放独立的 types 文件；
- 一个模块一个职责，文件名说清楚它是什么，不出现 `helpers` / `misc`。

## 错误与异步

- 抛具体的 Error 子类，带 `cause` 保留原始错误；不抛字符串，不 `catch` 后只 `console.log`；
- `catch (e)` 里按类型或错误码分支，不比较错误消息字符串；
- 每个 `await` 要么在 `try` 里，要么显式说明它为什么不失败；不在 `forEach` 里 `await`；
- 独立任务用 `Promise.all`，并写清「部分失败怎么办」；需要全部结果时用 `Promise.allSettled`；
- 外部调用（HTTP / 子进程 / 文件）带超时，用 `AbortController` 或等价机制。

## 副作用与配置

- 模块顶层不做 I/O、不读 env、不起 timer；配置在入口读一次并校验；
- 时间、随机数、uuid 这类不确定来源在边界注入，测试才好控制；
- 限流与并发上限显式写出来，不藏在 `Promise.all` 里一次打满。

## 日志与输出

- 用结构化 logger（字段化），不拼字符串；日志里不打凭据与整份请求体；
- CLI 的正常结果走 stdout、诊断走 stderr，退出码在入口统一设置。

## 依赖与工具

- 新增依赖写清理由与被替代的内建能力；分清 `dependencies` 与 `devDependencies`；
- 锁文件改动单独成 commit；
- lint / format 用仓库既有配置，不顺手改规则；`eslint-disable` 要带原因。

## 测试

- 断言行为不测实现：给输入看输出，不为内部调用次数写断言；
- 不 mock 日期（注入）、不 `sleep` 等异步（用 `waitFor` 或直接 await 那个 promise）；
- 文件系统用临时目录，不写固定路径；
- 一个 `describe` 一个行为面，用例名写成「什么时候、做什么、期望什么」。

## 反模式（见一条改一条）

- 用 `any` 或 `as unknown as X` 把整条链路打通；
- `forEach(async ...)` 里等异步；
- 顶层直接 `process.env.X` 拼进业务逻辑；
- 把 `JSON.parse` 的结果当类型用；
- 库里留 `console.log`；
- 用 barrel 把整个包 re-export 成一个大桶；
- 抛字符串、吞异常、`catch (e) {}`。
