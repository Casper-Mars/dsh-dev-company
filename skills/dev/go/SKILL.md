---
name: go
description: Go 技术栈（go.mod）：环境准备与缓存兜底、构建、gofmt/go vet、go test 命令、通过口径、失败判据与按栈评审要点。目标仓库根有 go.mod、需要确定构建 / 静态检查 / 测试命令或按栈评审分层与错误处理时加载。
---

# Go 技术栈

适用：仓库根有 `go.mod` 的纯 Go 模块 / 服务。检测到其它栈信号时按各自的栈 skill 判定，只选一个主栈。

## 判栈确认（加载后先看）

加载前的判栈只看 frontmatter 的 `description` 那一行（模型只看得到 name 与 description）；
这一节是加载后的复核：确认仓库确实是本栈，再按下面的文件布局读。

| 信号 | 说明 |
|------|------|
| `go.mod` | 必存在，`module` 行给出模块路径；读 `go` 版本与 `require` 是否有 cgo 依赖 |
| `go.sum` | 依赖锁定；缺失说明从未构建过；被本次 diff 改动时要单独说明理由 |
| `*.go` 文件 | 包内源文件 |
| `Makefile` / `Taskfile.yml` | 可能有 `make test` 之类的封装，**优先看它** |
| `cmd/<name>/main.go` | 服务 / CLI 入口惯例，看启动顺序与依赖注入 |
| `internal/` | 私有实现，外部不可导入；跨 `internal` 的直连通常是分层破坏 |

版本以 `go.mod` 的 `go` 行与 `toolchain` 行为准：

```bash
head -5 go.mod
go version
```

## 环境准备

```bash
go version                      # 需 ≥ go.mod 声明的版本
go env GOMODCACHE GOPATH        # 确认缓存路径
go mod download                 # 预下载依赖（CI 常用）
go mod verify                   # 校验依赖未被篡改
```

- 私有模块需 `GOPRIVATE` / `GONOSUMDB`，否则 `go mod download` 报 404；国内网络可设
  `GOPROXY=https://goproxy.cn,direct`（以团队规范为准）；
- 不要 `go get -u` 全量升级，依赖变更必须单独成 commit。

### 沙箱 / CI 缓存兜底（默认缓存不可写时）

```bash
export GOCACHE="${GOCACHE:-$PWD/.cache/go-build}"
export GOMODCACHE="${GOMODCACHE:-$PWD/.cache/gomod}"
mkdir -p "$GOCACHE" "$GOMODCACHE"
go env GOCACHE GOMODCACHE
```

默认缓存位于 `$HOME/Library/Caches/go-build` 或 `/root/.cache/go-build`，沙箱下常在工作目录外，
表现为 `go build: operation not permitted`；此时先设上面的变量，**不要**以此判定代码有问题。

依赖有变更时补 `go mod tidy`，并单独 commit `go.mod` / `go.sum`；不要把 `go mod tidy` 混进功能 diff。

## 构建

```bash
go build ./...                              # 编译所有包（不产出文件，最快的编译校验）
go build -o bin/<name> ./cmd/<name>         # 编译单个可执行文件
go build -trimpath -ldflags "-s -w" -o bin/<name> ./cmd/<name>   # 发布态
```

产物路径：`bin/<name>`（或 `./<name>`，取决于 `-o`）。`go build ./...` 不写产物到磁盘，
适合在 CI 里做编译门禁。

交叉编译：

```bash
GOOS=linux GOARCH=amd64 go build -o bin/<name>-linux-amd64 ./cmd/<name>
```

## 静态检查

```bash
gofmt -l .                # 列出未格式化的文件；有输出即失败
go vet ./...              # 官方静态检查，必跑
```

可选（仓库有配置时才跑）：

```bash
golangci-lint run ./...   # 需已安装；配置见 .golangci.yml
staticcheck ./...         # 需已安装
```

自动化格式修正：`gofmt -w .`（只改格式，单独提交）。

## 测试

```bash
go test ./...                       # 全部单测
go test ./... -race -cover          # 竞态检测 + 覆盖率（推荐门禁）
go test ./... -count=1 -coverprofile=cover.out && go tool cover -func=cover.out | tail -1
```

单条用例复跑：

```bash
go test ./internal/pack -run TestValidateSkillAsset -v
go test ./... -run 'TestSeed/name_mismatch' -v    # 子测试用 / 分隔
```

只跑失败过的包：`go test ./internal/pack ./cmd/server -count=1`。

基准与集成：

```bash
go test ./... -bench=. -benchmem -run '^$'
go test -tags=integration ./...     # 仅当仓库定义了 build tag
```

## 通过口径（最小样例）

```go
// go.mod: module example.com/mini  /  go 1.22
package mini

import "testing"

func Add(a, b int) int { return a + b }

func TestAdd(t *testing.T) {
	cases := []struct{ a, b, want int }{
		{1, 2, 3},
		{-1, 1, 0},
	}
	for _, c := range cases {
		if got := Add(c.a, c.b); got != c.want {
			t.Fatalf("Add(%d,%d)=%d, want %d", c.a, c.b, got, c.want)
		}
	}
}
```

验证：

```bash
go build ./... && go vet ./... && go test ./... -race -cover
```

## 失败判据

以下任一情况判 **不通过**：

- `go build ./...` 非 0 退出；
- `go vet ./...` 有输出；
- `gofmt -l .` 列出任何文件；
- `go test ./...` 有用例 FAIL，或 `-race` 报 `DATA RACE`；
- 测试被削弱：`git -C <worktree> diff <base>..<commit> | rg -n "t\.Skip"` 有命中，或
  `go test ./... -count=1` 的用例数 / 覆盖率较基线下降，且无 issue 或原因说明。

## 评审要点

### 读 diff 的入口

- 入口：`cmd/<binary>/main.go`（装配顺序、优雅关停、超时）；
- 契约：`api/` / `proto/` / `openapi.*`，或导出的接口与结构体字段；
- 配置：`config*.yaml`、环境变量读取点（`os.Getenv`）、默认值；
- 迁移：`migrations/`、`schema.sql`；迁移必须可重复执行且有回滚口径。

### 结构与分层

- handler / service / repository 的边界是否被打破：handler 里直接拼 SQL、repository 里做业务判定，都算越层；
- 依赖方向是否单向：`internal/a` 导入 `internal/b` 的同时 `b` 也导入 `a`，视为循环设计；
- 新包是否放在既有分层的位置上；把通用能力塞进单个调用方的包里，记为 major。

### 边界与错误路径

- 错误是否被 `errors.Is` / `errors.As` 判定，而不是字符串比较；
- 是否用 `%w` 包装保留调用链，还是把原始错误吞成一句文案；
- `defer` 里的 `Close()` / `Rollback()` 是否忽略错误导致连接泄漏；
- nil map / nil slice 写入、`context` 未传、超时未设，都是边界缺口；
- goroutine 是否有退出路径（`ctx.Done()`、`WaitGroup`），否则算资源泄漏。

### 安全

- SQL 是否全部走参数绑定；拼接的 `fmt.Sprintf` 出现在 query 里即阻断；
- 外部命令是否用 `exec.Command` 分离参数，不经 `sh -c` 拼接；
- 凭据是否只从配置 / 环境读取，且不出现在日志与错误信息里；
- 文件路径是否做 `filepath.Clean` + 前缀校验，避免 `../` 穿越。

### 可维护性

- 接口是否被过度抽象（只有一个实现的 interface 且无测试替身需求，记为 minor）；
- 同一条业务规则是否在仓库里出现第二份实现；
- 全局变量与 `init()` 副作用是否新增；
- 导出的符号是否有注释，注释是否说明"为什么"。

### 结论判据

| 级别 | 判据 |
|------|------|
| blocker | 数据损坏或丢失；凭据泄漏；SQL / 命令注入；`go build` 或 `go vet` 会失败的 diff |
| major | 分层被打破且新增隐藏耦合；边界与错误路径缺失；新增行为无测试；引入范围外改动 |
| minor | 命名、注释、重复实现可读性；不影响行为的过度抽象；日志字段不统一 |

评审维度与原则的唯一正文是 Skill `dev-code-review`，本文件只补本栈特有的关注点，不复述其门禁表。

## 常见坑

1. `go test` 命中缓存：输出里出现 `(cached)` 说明没真跑，门禁加 `-count=1`；
2. `-race` 在 cgo 关闭时不可用：需 `CGO_ENABLED=1` 且有 C 工具链，精简容器里常失败——失败时记录原因并降级为 `go test ./...`；
3. 包级 `init()` 读环境变量：单测并行时互相污染，测试内用 `t.Setenv`，不要 `os.Setenv`；
4. `go vet` 对 `%w` / `%v` 很敏感：格式化字符串不匹配会直接失败，不要用 `//nolint` 掩盖；
5. `./...` 会包含 `vendor/` 之外的测试辅助包：仓库有 `testdata` 或 `tools` 模块时，用 `go test ./internal/... ./cmd/...` 缩小范围；
6. 模块路径与目录不一致：`go build` 报 `cannot find module` 时先看 `go.mod` 的 `module` 行；
7. `for range` 里取地址（Go 1.22 之前会共享变量）；
8. 用 `time.Now()` 直接参与可测逻辑，导致测试不可重复；
9. `sync.Mutex` 值拷贝（接收者写成值类型）；
10. 错误分支先 `log.Fatal` 再返回；
11. defer 在循环里累积，直到函数返回才释放。
