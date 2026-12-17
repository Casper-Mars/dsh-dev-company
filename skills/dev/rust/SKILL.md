---
name: rust
description: Rust 技术栈（Cargo.toml / workspace）：工具链与缓存兜底、cargo fmt / clippy 静态检查、cargo test 与特性矩阵、通过口径、失败判据与按栈评审要点（所有权、错误处理、unsafe 与并发）。目标仓库根有 Cargo.toml（含 workspace）、需要确定构建 / 静态检查 / 测试命令或按栈评审 Rust 代码时加载。
---

# Rust 技术栈

适用：仓库根有 `Cargo.toml` 的 crate 或 workspace（看有没有 `[workspace]` 段）。
检测到其它栈信号时按各自的栈 skill 判定，只选一个主栈；混合仓库的判法见「检测信号」末一节。

## 检测信号（什么时候读我）

| 信号 | 说明 |
|------|------|
| `Cargo.toml` | 清单；`[workspace]` 段决定是单 crate 还是 workspace，`edition` 与 `rust-version`（MSRV）读这里 |
| `Cargo.lock` | 锁文件（二进制与 workspace 提交，纯库可选项）；被本次 diff 改动时要单独说明理由 |
| `rust-toolchain.toml` / `rust-toolchain` | 钉住工具链（channel / components）；有它就以它为准，别改系统默认 |
| `src/lib.rs` / `src/main.rs` | crate 根与入口；库的公开面在 `lib.rs` |
| `crates/` + `members` | workspace 成员布局 |
| `build.rs` | 编译期脚本；改动要看有没有引入网络、外部命令或环境变量依赖 |
| `.cargo/config.toml` | 目标三元组、linker、镜像源替换（`[source.*] replace-with`）、离线开关 |
| `tests/` | 集成测试；每个 `.rs` 文件是一个独立 crate |
| `benches/` / `#[cfg(test)]` | 基准与单元测试 |

```bash
ls Cargo.toml Cargo.lock rust-toolchain.toml .cargo/config.toml 2>/dev/null
cargo metadata --no-deps --format-version 1 | jq -r '.workspace_members[]'   # 成员清单
```

版本以 `Cargo.toml` 的 `rust-version` 与 `rust-toolchain.toml` 为准：

```bash
cargo --version && rustc --version
rustup show
```

**混合仓库**：根同时有 `Cargo.toml` 与 `package.json`（wasm 绑定、前端壳、或 JS 侧的脚手架）时，
按**本次 diff 的落点**定主栈：改动落在 crate 内按本栈，落在 JS / TS 侧按那一侧的栈 skill。
两侧都动就按改动量更大的一侧定，并在交付说明里写清另一侧为什么没按它判。

## 环境准备

```bash
cargo --version && rustc --version
rustup component list --installed     # 需要 rustfmt 与 clippy 两个组件
cargo fetch                           # 预下载依赖（离线前先跑一次）
```

- 工具链以 `rust-toolchain.toml` 为准；升级工具链单独成 commit，不和功能改动混在一起；
- 镜像源与替换规则写在 `.cargo/config.toml`；私有 registry 的凭据放 `~/.cargo/credentials.toml`，不进仓库；
- 不要 `cargo update` 全量刷新依赖；`Cargo.lock` 的变更单独成 commit，并写明升了哪个 crate、为什么。

### 沙箱 / CI 缓存兜底（默认缓存不可写时）

```bash
export CARGO_HOME="${CARGO_HOME:-$PWD/.cache/cargo-home}"
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$PWD/.cache/cargo-target}"
mkdir -p "$CARGO_HOME" "$CARGO_TARGET_DIR"
```

默认缓存是 `~/.cargo` 与仓库根的 `target/`，沙箱下常在工作目录外，表现为
`failed to create directory ...: Permission denied` 或 `target dir is read-only`；
先设上面两个变量，**不要**据此判定代码有问题。离线环境加 `--offline`，前提是已经 `cargo fetch` 过。

## 构建

```bash
cargo check --workspace --all-targets            # 编译校验，不产出产物（最快）
cargo build --workspace --all-targets            # 编译所有 crate，含测试 / 示例 / 基准
cargo build --release                            # 发布态
cargo doc --no-deps                              # 文档可构建
```

成员单跑：`cargo check -p <crate>` / `cargo build -p <crate>`。产物在
`$CARGO_TARGET_DIR/debug`（或 `release`）下的 `<name>`。`cargo check` 不做代码生成与链接，
适合做编译门禁，但它代替不了 `cargo build`。

交叉编译：

```bash
rustup target add x86_64-unknown-linux-musl
cargo build --release --target x86_64-unknown-linux-musl
```

## 静态检查

```bash
cargo fmt --all -- --check                                # 列出未格式化的文件；有 diff 即失败
cargo clippy --workspace --all-targets -- -D warnings     # 警告即失败
```

可选（仓库有对应配置或约定时才跑）：

```bash
cargo deny check      # 许可证与漏洞清单，需 deny.toml
cargo audit           # 依赖漏洞，需先装 cargo-audit
cargo udeps --workspace   # 未用依赖，需 nightly
```

自动化格式修正：`cargo fmt --all`（只改格式，单独提交）。clippy 的例外用 `#[allow(...)]`
就近写清理由，不要在 crate 根上关掉整个 lint 等级。

## 测试

```bash
cargo test --workspace                      # 单测 + 集成测试 + doctest
cargo test --workspace --all-features       # 特性全开
cargo test -p <crate>                       # 单个成员
cargo test <name_filter> -- --nocapture     # 单条用例
cargo test --workspace -- --test-threads=1  # 共用外部资源时串行
```

可选：

```bash
cargo nextest run --workspace    # 装了就用；更快、输出更清楚，但不跑 doctest
cargo test --workspace --doc     # 只跑 doctest
```

`[features]` 有改动时至少跑一次 `--all-features` 与一次 `--no-default-features`：
特性矩阵里一个组合通过不等于通过。

## 通过口径（最小样例）

```rust
// Cargo.toml: [package] name = "mini"  edition = "2021"
pub fn add(a: i32, b: i32) -> i32 {
    a + b
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn adds() {
        assert_eq!(add(1, 2), 3);
        assert_eq!(add(-1, 1), 0);
    }
}
```

验证：

```bash
cargo fmt --all -- --check && cargo clippy --workspace --all-targets -- -D warnings && cargo test --workspace
```

## 失败判据

以下任一情况判 **不通过**：

- `cargo check` / `cargo build --workspace --all-targets` 非 0 退出；
- `cargo fmt --all -- --check` 有任何 diff；
- `cargo clippy --workspace --all-targets -- -D warnings` 报 warning；
- `cargo test --workspace` 有 FAIL，或 doctest 失败（文档示例过期也算）；
- `ignored` 的用例数较基线增加且没有说明（`#[ignore]` 悄悄关用例是常见绕过）；
- 测试被削弱：diff 里新增 `#[ignore]`、`#[should_panic]` 却没写 `expected`、断言被删；
- 改了 `[features]` 却只有一个特性组合编得过；
- 依赖被 `cargo update` 全量刷新，`Cargo.lock` 的 diff 看不出改了什么。

## 评审要点

### 读 diff 的入口

- 清单：`Cargo.toml`（`edition` / `rust-version` / 依赖 / `[features]`）与 `Cargo.lock` 的变更；
- 入口：`src/main.rs`（启动顺序）、`src/lib.rs`（公开面）、workspace 的成员边界；
- 契约：`pub` 项、`#[non_exhaustive]`、`pub(crate)` 的边界——`pub` 变更是对外契约变更；
- 编译期：`build.rs`（网络 / 外部命令 / 环境变量）与 `.cargo/config.toml`；
- 不安全面：`unsafe`、手写的 `Send` / `Sync`、FFI（`extern` 与 `bindgen` 生成的绑定）。

### 所有权与生命周期

- 是否靠大对象 `clone()` 绕开借用检查；性能临界路径上的 `clone` 要说明理由；
- 返回 `&str` / `&[T]` 时生命周期是否收窄到调用方需要的形状；`'static` 是否被当成万能解；
- 跨 `await` 持有 `MutexGuard` / `RefCell` 借用——这是死锁与 panic 源；
- `Rc<RefCell<_>>` 的父子互相引用是否形成循环（内存泄漏），必要时用 `Weak`。

### 错误处理

- 库用 `thiserror` 或手写 `impl Error`，应用用 `anyhow`：库的公开 API 返回 `anyhow::Error`
  会让上游无法按类型处理，记为 major；
- `unwrap()` / `expect()` 出现在输入处理路径即 blocker；出现在测试或不可违反的不变量旁要写明理由；
- `?` 是否连带丢了上下文：错误链要有 `source`，不要每一步都转成字符串；
- panic 不该跨 FFI 与线程边界；`catch_unwind` 必须有注释说明为什么要接。

### 并发与 unsafe

- 共享状态用 `Arc<Mutex<_>>` 还是 `RwLock`：锁的粒度、加锁顺序是否可能死锁；
- `tokio::spawn` 需要 `Send` 时的逃逸方案（`spawn_local` / 单线程运行时）要显式说明；
- `unsafe` 块必须带 `SAFETY:` 注释写清不变量由什么保证；没有注释的 `unsafe` 记为 blocker；
- 手写 `Send` / `Sync`、裸指针、`transmute`：逐条核对别名规则与生命周期，不靠「本地能跑」判；
- 新引入的带 `unsafe` 依赖要在评审里点名（`cargo geiger` 能列，仓库有约定才跑）。

### 测试

- 新行为是否有测试；边界值（0 / 空 / 极大值）与错误路径是否都覆盖；
- `#[should_panic]` 是否写了 `expected`，避免把 panic 变成通过条件；
- 测试是否依赖网络 / 时钟 / 固定路径：要隔离，或说明为什么只能串行跑；
- 公开 API 的 doctest 会不会随签名变更失配。

### 安全

- 外部命令用 `std::process::Command` 分离参数，不经 shell 拼接；
- 文件路径要处理 `..` 穿越与符号链接；解压、复制前先校验规范化后的前缀；
- 凭据只从环境 / 配置读取，不进日志与错误链；
- 解析不可信输入时注意递归深度（栈溢出）与未知字段策略（`serde` 的
  `deny_unknown_fields`）。

### 结论判据

| 级别 | 判据 |
|------|------|
| blocker | 未校验的 `unsafe` / 裸指针 / 手写 `Send` `Sync` 误实现；凭据泄漏；命令或查询注入；`cargo check` 或 `clippy -D warnings` 会失败的 diff |
| major | 公开 API 破坏且未标注；错误处理退化成 `unwrap`；跨 `await` 持锁；新增行为无测试；引入范围外改动 |
| minor | 命名、文档注释、可读性；不必要的 `clone`；日志字段不统一 |

评审维度与原则的唯一正文是 Skill `dev-code-review`，本文件只补本栈特有的关注点，不复述其门禁表。

## 常见坑

1. 只跑 `cargo test` 不跑 `clippy --all-targets`：测试、示例、基准里的代码全部漏检；
2. `cargo check` 绿了以为构建能过：它不做代码生成与链接，`build.rs`、linker 与特性组合的问题看不出来；
3. 沙箱里 `target/` 只读或 `CARGO_HOME` 不可写，报权限错误时先按「环境准备」的兜底设变量；
4. doctest 默认跟着 `cargo test` 跑，报错位置在文档里，看着像文档问题其实是代码错；
5. `#[ignore]` 关用例后 `test result: ok` 照样出现，门禁要看 `ignored` 数量；
6. 特性矩阵没跑全：`--all-features` 与 `--no-default-features` 至少要各一次；
7. workspace 下 `cargo test` 默认跑全体成员，只想验一个用 `-p`；在子目录里跑只作用于当前包的默认成员；
8. `cargo update` 把 `Cargo.lock` 全量刷新，diff 几万行里看不出真正的改动；
9. 依赖写成 `*` 或指向未锁定的 git 分支，构建不可重复；
10. `Rc` / `RefCell` 这类单线程结构塞进 `Arc<Mutex<_>>` 后跨线程用，靠 `unsafe` 蒙过去；
11. 测试并行时共用固定路径或环境变量，偶发失败被当成「不稳定」放过；
12. 用 `unreachable!()` / `panic!()` 当错误处理。
