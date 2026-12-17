---
name: rust
description: Rust 技术栈：仓库根有 Cargo.toml（单 crate 或 [workspace]）时加载——工具链与缓存兜底、cargo check / build、fmt 与 clippy、cargo test 与特性矩阵、通过口径、失败判据、常见坑；写代码前读 references/coding-practices.md，评审前读 references/review.md。要定 Rust 的构建 / 静态检查 / 测试命令或评审 Rust 代码时用；不用于没有 Cargo.toml 的 C/C++ 构建（CMake / Make）与 JS / TS 工程。
---

# Rust 技术栈

适用：仓库根有 `Cargo.toml` 的 crate 或 workspace（看有没有 `[workspace]` 段）。
检测到其它栈信号时按各自的栈 skill 判定，只选一个主栈；混合仓库的判法见「判栈确认」末一节。

## 判栈确认（加载后先看）

加载前的判栈只看 frontmatter 的 `description` 那一行（模型只看得到 name 与 description）；
这一节是加载后的复核：确认仓库确实是本栈，再按下面的文件布局读。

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

## 按角色读什么

本文件是三个角色共用的命令层与口径；按栈细则在同目录的 references 里，**用到才读**：

| 谁、什么时候 | 读哪份 |
|---|---|
| Developer 动手写 Rust 代码前 | `references/coding-practices.md` —— 类型先行 / 参数与所有权 / 错误与 `?` / 迭代 / derive / 异步并发 / `unsafe` 与 feature / 文档与测试，附反模式清单 |
| Reviewer 做代码评审前 | `references/review.md` —— 按栈关注点与 blocker / major / minor 判据 |
| Tester 只跑构建与测试、给证据 | 两份都不用读，本文件已够 |

评审维度与原则的唯一正文是 Skill `dev-code-review`，本文件不复述。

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
