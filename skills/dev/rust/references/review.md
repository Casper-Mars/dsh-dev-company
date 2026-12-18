# Rust 栈评审要点

`rust` 栈 skill 的评审细则，做代码评审前读；只跑构建与测试不用读。写代码的惯用法见同目录的
`coding-practices.md`。

## 读 diff 的入口

- 清单：`Cargo.toml`（`edition` / `rust-version` / 依赖 / `[features]`）与 `Cargo.lock` 的变更；
- 入口：`src/main.rs`（启动顺序）、`src/lib.rs`（公开面）、workspace 的成员边界；
- 契约：`pub` 项、`#[non_exhaustive]`、`pub(crate)` 的边界——`pub` 变更是对外契约变更；
- 编译期：`build.rs`（网络 / 外部命令 / 环境变量）与 `.cargo/config.toml`；
- 不安全面：`unsafe`、手写的 `Send` / `Sync`、FFI（`extern` 与 `bindgen` 生成的绑定）。

## 所有权与生命周期

- 是否靠大对象 `clone()` 绕开借用检查；性能临界路径上的 `clone` 要说明理由；
- 返回 `&str` / `&[T]` 时生命周期是否收窄到调用方需要的形状；`'static` 是否被当成万能解；
- 跨 `await` 持有 `MutexGuard` / `RefCell` 借用——这是死锁与 panic 源；
- `Rc<RefCell<_>>` 的父子互相引用是否形成循环（内存泄漏），必要时用 `Weak`。

## 错误处理

- 库用 `thiserror` 或手写 `impl Error`，应用用 `anyhow`：库的公开 API 返回 `anyhow::Error`
  会让上游无法按类型处理，记为 major；
- `unwrap()` / `expect()` 出现在输入处理路径即 blocker；出现在测试或不可违反的不变量旁要写明理由；
- `?` 是否连带丢了上下文：错误链要有 `source`，不要每一步都转成字符串；
- panic 不该跨 FFI 与线程边界；`catch_unwind` 必须有注释说明为什么要接。

## 并发与 unsafe

- 共享状态用 `Arc<Mutex<_>>` 还是 `RwLock`：锁的粒度、加锁顺序是否可能死锁；
- `tokio::spawn` 需要 `Send` 时的逃逸方案（`spawn_local` / 单线程运行时）要显式说明；
- `unsafe` 块必须带 `SAFETY:` 注释写清不变量由什么保证；没有注释的 `unsafe` 记为 blocker；
- 手写 `Send` / `Sync`、裸指针、`transmute`：逐条核对别名规则与生命周期，不靠「本地能跑」判；
- 新引入的带 `unsafe` 依赖要在评审里点名（`cargo geiger` 能列，仓库有约定才跑）。

## 测试

- 新行为是否有测试；边界值（0 / 空 / 极大值）与错误路径是否都覆盖；
- `#[should_panic]` 是否写了 `expected`，避免把 panic 变成通过条件；
- 测试是否依赖网络 / 时钟 / 固定路径：要隔离，或说明为什么只能串行跑；
- 公开 API 的 doctest 会不会随签名变更失配。

## 安全

- 外部命令用 `std::process::Command` 分离参数，不经 shell 拼接；
- 文件路径要处理 `..` 穿越与符号链接；解压、复制前先校验规范化后的前缀；
- 凭据只从环境 / 配置读取，不进日志与错误链；
- 解析不可信输入时注意递归深度（栈溢出）与未知字段策略（`serde` 的
  `deny_unknown_fields`）。

## 结论判据

| 级别 | 判据 |
|------|------|
| blocker | 未校验的 `unsafe` / 裸指针 / 手写 `Send` `Sync` 误实现；凭据泄漏；命令或查询注入；`cargo check` 或 `clippy -D warnings` 会失败的 diff |
| major | 公开 API 破坏且未标注；错误处理退化成 `unwrap`；跨 `await` 持锁；新增行为无测试；引入范围外改动 |
| minor | 命名、文档注释、可读性；不必要的 `clone`；日志字段不统一 |

评审维度与原则的唯一正文是 Skill `dev-code-review`，本文件只补本栈特有的关注点，不复述其门禁表。
