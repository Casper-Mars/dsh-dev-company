# Rust 编码实践

`rust` 栈 skill 的按需细则，动手写 Rust 代码前读。命令、通过口径与失败判据在同目录的 `SKILL.md`，
评审关注点见 `review.md`；评审维度与原则的唯一正文是 Skill `dev-code-review`，本文件不复述。

判据一句话：让类型和借用检查器替你做判断；`panic` 与 `unsafe` 都是要写理由的例外。

## 类型先行

- 单位与约束用 newtype 表达（`struct Meters(f64)`），不用裸 `f64` 加注释；`bool` 参数换成能读懂含义的类型或两个构造函数；
- 状态机用 `enum` 表达、每个状态带自己的数据，不要「`Option` 字段 + `stage: u8`」这种组合；
- 可缺失用 `Option`、可失败用 `Result`，不要拿空串 / 0 / `-1` 当哨兵；
- 公开类型加 `#[non_exhaustive]`，后续加字段就不算破坏性变更。

## 参数与所有权

- 只读入参用 `&str` / `&[T]` / `impl AsRef<Path>`，要存下来才用 `String` / `Vec<T>`；
- 不要让调用方为一次调用先 `clone()`：要不要所有权，画在函数签名上；
- 返回引用时把生命周期收窄到真正需要的范围；`'static` 只给真的常驻的数据；
- 递归类型与大块数据用 `Box<T>` 装，不要在枚举变体里内联。

## 构造器与公开面

- `new` 返回 `Self`（不失败），可失败写 `try_new` 返回 `Result<Self, E>`；`new` 里不写 `unwrap`；
- 字段默认私有，只暴露必须公开的方法；`pub(crate)` 优先于 `pub`；
- 参数超过四个或含可选项用 builder，配 `#[must_use]`，`build()` 返回 `Result`；
- `lib.rs` 只放模块声明、re-export 与文档，实现住模块里；模块按领域切，不按「utils」堆。

## 错误与 `?`

- 库用 `thiserror` 定义错误枚举，应用层用 `anyhow`（或自带的 `Result` 别名）；
- `#[from]` 只用在语义明确的转换上；转层时保留 `source`，不要每层都 `map_err(|e| e.to_string())`；
- 多条路径返回同一种错误时抽成辅助函数或 `impl From`，不在调用点复制文案；
- 错误信息写「哪个值不对、期望什么」，不写「failed」；
- 可恢复错误不 `panic`；`unwrap` 只允许出现在测试与「不变量由构造器保证」的地方，后者用 `expect("不变量：...")`。

## 迭代与集合

- 优先迭代器链或 `for x in xs`，不手写索引循环；
- 批量转换用 `collect::<Result<Vec<_>, _>>()` 一次收敛错误，不嵌套 `match`；
- 规模已知的集合用 `Vec::with_capacity`；空判断用 `is_empty()`，不写 `len() == 0`；
- 查询键用 `&str`（`Borrow` 语义），不要先 `to_string()` 再查。

## derive 与对外契约

- `Debug` 是给维护者看的，类型要有（敏感字段写自定义实现遮蔽）；`Clone` 只在真需要时加，加了要能说出调用点；
- `PartialEq` / `Eq` / `Hash` 不要随手 derive 在含浮点的类型上；
- `serde` 的字段名、`skip_serializing_if`、`deny_unknown_fields` 是对外契约，改它们等于改接口，要在提交说明里点出来。

## 异步与并发

- 优先消息传递（`mpsc` 通道）而不是共享 `Arc<Mutex<_>>`；
- 不持锁 `.await`（`std::sync::Mutex` 尤其）；用 `tokio::sync::Mutex` 时写明为什么必须跨 `await`；
- `tokio::spawn` 要求 `Send + 'static`：用 move 闭包 + `Arc` 传共享数据，不拿 `unsafe` 绕；
- 阻塞或 CPU 密集的工作放 `spawn_blocking`；异步上下文里不调 `block_on`；
- 外部调用加 `tokio::time::timeout`；`select!` 的分支要确认是取消安全的。

## `unsafe` 与 feature

- `unsafe` 只在性能或 ABI 必需时出现，块尽量小，带 `SAFETY:` 注释写清不变量；对外给 safe 封装，不把 `unsafe fn` 交给上层；
- feature 是「加法」：开了不许改既有 API 的语义，也不设计互斥 feature；
- 改 `[features]` 就在提交里写清影响面，并按「测试」一节跑两个极端组合；
- 用到的 API 要与 `rust-version`（MSRV）对齐；要升 MSRV 就单独说明，别顺手用新 API。

## 文档与测试

- 公开项写 doc comment：首行是陈述句（`cargo doc` 会显示），边界写在后面；示例写成 doctest，让它跟着测试跑；
- 单元测试与被测代码同文件 `#[cfg(test)] mod tests`，跨模块行为放 `tests/`；
- 断言给期望值：`assert_eq!(actual, expected, "带上下文的说明")`；
- 错误路径用 `assert!(matches!(err, MyError::X))`，不靠 `#[should_panic]` 测错误；
- 需要临时文件用 `tempfile::tempdir()`，不写固定路径。

## 反模式（见一条改一条）

- `Rc<RefCell<_>>` / `Arc<RefCell<_>>` 当可变共享用；
- 为过借用检查整段 `clone()`；
- `String` 拼查询语句，或 `Command::new("sh").arg("-c")`；
- 缓冲区反复 `extend` 却从不算容量；
- 公开返回 `impl Trait`，但其实隐藏的类型是契约的一部分（该写具体类型或封装）；
- 全局可变状态塞进 `OnceLock`。
