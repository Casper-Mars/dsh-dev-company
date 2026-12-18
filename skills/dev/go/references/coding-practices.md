# Go 技术栈 · 编码实践

`go` 栈 skill 的按需细则，动手写代码前读。命令、通过口径与失败判据在同目录的 `SKILL.md`，
评审关注点见 `review.md`；评审维度与原则的唯一正文是 Skill `dev-code-review`，本文件不复述。

## 包与分层

- 包名小写、单词、不含 `util` / `common` / `base`；一句话说得清这个包负责什么；
- 接口定义在消费方（accept interfaces, return structs），不为「以后可能」提前抽象；
- `cmd/<name>/main.go` 只做装配与启动；实现住 `internal/`；
- 依赖方向单向，`internal/a` 不反向依赖 `internal/b`；
- 全局变量与 `init()` 副作用是最后手段，注册用显式调用。

## 错误与 context

- 错误信息小写、不加句末标点、不重复调用方的前缀；包装写 `fmt.Errorf("reading config: %w", err)`；
- 判定用 `errors.Is` / `errors.As`，不比较字符串；
- 哨兵错误只在调用方真的要分支时定义；不 `panic`（除启动期不可恢复）；
- `_ = do()` 要带注释说明为什么忽略；`context.Context` 永远第一个参数，传下去不存起来；
- 超时与取消从入口设，几层调用都要把 ctx 传到底。

## 并发

- 每个 goroutine 都有退出路径（`ctx.Done()`）和等待机制（`WaitGroup` / `errgroup`）；
- 多个任务收首个错误用 `errgroup`，不手写 channel 扇入；
- channel 由发送方关闭，只读方向写 `<-chan T`；
- `sync.Mutex` 不拷贝（接收者用指针）；锁内不做 I/O 与回调；
- 能用消息传递就别用共享内存；共享就先写清谁保护它。

## 资源与 defer

- `defer Close()` / `Rollback()` 的错误要处理（或 `t.Cleanup`、显式收口）；
- 循环里的 `defer` 会累积到函数返回，循环内用闭包包一层；
- 结果集要 `defer rows.Close()` 且检查 `rows.Err()`；写文件后 `Sync`；
- 连接与 worker 池在上层建、在下层用，不在函数里每次新建。

## API 与零值

- 零值可用的设计优先；构造器 `NewX(...) (*X, error)` 返回 error 而不是 panic；
- 导出字段只保留真正的契约，其余不导出；
- 可选项用函数式选项（`func WithTimeout(d time.Duration) Option`）；
- 返回 `(T, error)` 二值，不搞多错误通道，也不用 `nil` 表示含糊状态。

## 日志与依赖

- 用 `log/slog` 打结构化日志，key 固定；库代码不 `fmt.Println`；
- `go.mod` 最小化，升级单独成 commit；`go mod tidy` 不混进功能 diff。

## 测试

- 表驱动 + `t.Run`；`t.Parallel()` 只给没有共享状态的用例；
- 用 `t.Cleanup` 回收资源、`t.TempDir()` 建临时目录；
- 不 `time.Sleep` 等结果（用 channel、同步原语或重试带超时）；
- 断言用带 diff 的方式（`cmp.Diff`），不只 `if got != want`；
- 竞态检测用 `-race`，出现在门禁里。

## 反模式（见一条改一条）

- goroutine 没有退出路径；
- `context.Background()` 在深层调用里凭空造；
- 把 `error` 转成字符串再判断；
- 值接收者拷贝 `sync.Mutex`；
- 在 handler 里直接拼 SQL 或做业务判定；
- 全局 `init()` 读环境变量（测试互相污染）。
