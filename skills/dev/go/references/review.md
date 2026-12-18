# Go 技术栈 · 评审要点

`go` 栈 skill 的评审细则，做代码评审前读；只跑构建与测试不用读。写代码的惯用法见同目录的
`coding-practices.md`。

## 读 diff 的入口

- 入口：`cmd/<binary>/main.go`（装配顺序、优雅关停、超时）；
- 契约：`api/` / `proto/` / `openapi.*`，或导出的接口与结构体字段；
- 配置：`config*.yaml`、环境变量读取点（`os.Getenv`）、默认值；
- 迁移：`migrations/`、`schema.sql`；迁移必须可重复执行且有回滚口径。

## 结构与分层

- handler / service / repository 的边界是否被打破：handler 里直接拼 SQL、repository 里做业务判定，都算越层；
- 依赖方向是否单向：`internal/a` 导入 `internal/b` 的同时 `b` 也导入 `a`，视为循环设计；
- 新包是否放在既有分层的位置上；把通用能力塞进单个调用方的包里，记为 major。

## 边界与错误路径

- 错误是否被 `errors.Is` / `errors.As` 判定，而不是字符串比较；
- 是否用 `%w` 包装保留调用链，还是把原始错误吞成一句文案；
- `defer` 里的 `Close()` / `Rollback()` 是否忽略错误导致连接泄漏；
- nil map / nil slice 写入、`context` 未传、超时未设，都是边界缺口；
- goroutine 是否有退出路径（`ctx.Done()`、`WaitGroup`），否则算资源泄漏。

## 安全

- SQL 是否全部走参数绑定；拼接的 `fmt.Sprintf` 出现在 query 里即阻断；
- 外部命令是否用 `exec.Command` 分离参数，不经 `sh -c` 拼接；
- 凭据是否只从配置 / 环境读取，且不出现在日志与错误信息里；
- 文件路径是否做 `filepath.Clean` + 前缀校验，避免 `../` 穿越。

## 可维护性

- 接口是否被过度抽象（只有一个实现的 interface 且无测试替身需求，记为 minor）；
- 同一条业务规则是否在仓库里出现第二份实现；
- 全局变量与 `init()` 副作用是否新增；
- 导出的符号是否有注释，注释是否说明"为什么"。

## 结论判据

| 级别 | 判据 |
|------|------|
| blocker | 数据损坏或丢失；凭据泄漏；SQL / 命令注入；`go build` 或 `go vet` 会失败的 diff |
| major | 分层被打破且新增隐藏耦合；边界与错误路径缺失；新增行为无测试；引入范围外改动 |
| minor | 命名、注释、重复实现可读性；不影响行为的过度抽象；日志字段不统一 |

评审维度与原则的唯一正文是 Skill `dev-code-review`，本文件只补本栈特有的关注点，不复述其门禁表。
