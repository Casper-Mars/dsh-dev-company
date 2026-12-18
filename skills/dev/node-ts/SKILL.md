---
name: node-ts
description: Node / TypeScript 技术栈：仓库根有 package.json 且没有前端框架依赖时加载——环境准备、构建、typecheck、vitest / jest 命令、通过口径、失败判据、常见坑；写代码前读 references/coding-practices.md，评审前读 references/review.md。要定构建 / 静态检查 / 测试命令或评审 Node 代码时用；不用于有 react / vue 等框架依赖的前端工程（读 react / react-ui）。
---

# Node / TypeScript 技术栈

适用：有 `package.json`、但**没有**前端框架依赖（React/Vue/Svelte）的库、CLI、服务端项目。
前端项目读栈 skill `react`；UI 行为的黑盒验收读栈 skill `react-ui`。

## 判栈确认（加载后先看）

加载前的判栈只看 frontmatter 的 `description` 那一行（模型只看得到 name 与 description）；
这一节是加载后的复核：确认仓库确实是本栈，再按下面的文件布局读。

| 信号 | 说明 |
|------|------|
| `package.json` | 必存在，且**没有** `react` / `vue` / `svelte` 依赖；先读 `scripts` 与 `packageManager` |
| `tsconfig.json` | 存在即 TypeScript 项目；看 `strict` 与 `include` 是否漏掉测试目录 |
| `pnpm-lock.yaml` / `package-lock.json` / `yarn.lock` | 决定包管理器；也看本次 diff 是否改了锁文件 |
| `.nvmrc` / `.node-version` | Node 版本约束 |
| `vitest.config.*` / `jest.config.*` | 测试入口已定，决定评审与验收引用哪条命令 |
| `src/**/*.ts` | 源码目录 |

包管理器判定（按锁文件，不按个人习惯）：

```bash
ls pnpm-lock.yaml package-lock.json yarn.lock 2>/dev/null
node -e "console.log(require('./package.json').packageManager)"
```

若有 `packageManager` 字段，必须用对应版本（corepack 会校验）。

## 按角色读什么

本文件是三个角色共用的命令层与口径；按栈细则在同目录的 references 里，**用到才读**：

| 谁、什么时候 | 读哪份 |
|---|---|
| Developer 动手写代码前 | `references/coding-practices.md` —— 类型与边界 / 模块与导出 / 错误与异步 / 副作用与配置 / 日志 / 依赖 / 测试，附反模式清单 |
| Reviewer 做代码评审前 | `references/review.md` —— 按栈关注点与 blocker / major / minor 判据 |
| Tester 只跑构建与测试、给证据 | 两份都不用读，本文件已够 |

评审维度与原则的唯一正文是 Skill `dev-code-review`，本文件不复述。

## 环境准备

```bash
node --version                  # 对照 .nvmrc / engines
cat .nvmrc 2>/dev/null
corepack enable                 # 需要时
pnpm install --frozen-lockfile  # 有 pnpm-lock.yaml
npm ci                          # 只有 package-lock.json
```

- `--frozen-lockfile` 保证锁文件不被改写，CI 与验证环境必须加；
- 需要重新解析依赖时才用 `pnpm install`（会改锁文件，单独 commit）；
- monorepo 用 `pnpm install` 在根目录执行，不要在各子包重复装。

## 构建

**优先用仓库脚本**，不要猜：

```bash
node -e "console.log(Object.keys(require('./package.json').scripts))"
pnpm run build
```

无 `build` 脚本时的等价做法：

```bash
pnpm exec tsc -p tsconfig.json          # 类型 + 产物（看 tsconfig 的 outDir）
pnpm exec tsc --noEmit                  # 仅类型检查
```

典型产物：`dist/`、`dist-server/`、`lib/`（以 `tsconfig.outDir` 与 `package.json.files` 为准）。
产物目录必须在 `.gitignore` 中。

## 静态检查

```bash
pnpm exec tsc --noEmit          # 无 typecheck 脚本时的类型检查
pnpm run typecheck              # 有脚本时优先
pnpm exec eslint .              # 有 eslint 配置时
pnpm exec prettier --check .    # 有 prettier 配置时
```

顺序：typecheck → lint。类型错修完再管风格，否则会反复改同一文件。

## 测试

| 场景 | 命令 |
|------|------|
| 跑全部（脚本存在） | `pnpm test` |
| 跑全部（vitest 直接用） | `pnpm exec vitest run` |
| 监听模式（本地调试） | `pnpm exec vitest` |
| 单个文件 | `pnpm exec vitest run tests/domain.spec.ts` |
| 单个用例 | `pnpm exec vitest run -t "frontmatter 解析"` |
| 覆盖率 | `pnpm exec vitest run --coverage` |
| jest 项目 | `pnpm exec jest --ci`、`pnpm exec jest path/to.spec.ts -t "name"` |

失败用例复跑要点：

- 加 `--no-file-parallelism` 排除并发干扰；
- 用 `-t` 精确到用例名，确认是稳定失败还是 flaky；
- 记录 `Tests X passed / Y failed` 汇总行作为证据。

## 通过口径（最小样例）

`package.json`：

```json
{
  "name": "mini",
  "type": "module",
  "scripts": { "typecheck": "tsc --noEmit", "test": "vitest run" },
  "devDependencies": { "typescript": "^5.7.0", "vitest": "^3.0.0" }
}
```

`src/sum.ts` 与 `tests/sum.spec.ts`：

```ts
export function sum(a: number, b: number): number {
  return a + b
}
```

```ts
import { expect, it } from 'vitest'
import { sum } from '../src/sum'

it('sum 处理正数与负数', () => {
  expect(sum(1, 2)).toBe(3)
  expect(sum(-1, 1)).toBe(0)
})
```

验证：`pnpm exec tsc --noEmit && pnpm exec vitest run`。

## 失败判据

- `pnpm exec tsc --noEmit` 非 0 退出，或输出任何 `error TS`；
- 测试失败数 > 0，或用例总数较基线下降（说明被删/被跳过）；
- 出现 `skipped` 且无原因说明；
- 测试被削弱：`git -C <worktree> diff <base>..<commit> | rg -n "\.skip|\.only|xit\("` 有命中，
  且 diff 里没有原因说明——被跳过的用例单列缺陷，不按「先放着」放过；
- 构建产物中包含源码未引用的旧文件（未 clean）；
- 锁文件在验证过程中被修改（环境不稳定）。

## 常见坑

1. `tsc --noEmit` 与 `build` 不是一回事，构建可能因 `composite` / `references` 才报错；
2. `"type": "module"` 下 `require` 不可用，相对导入扩展名与 `moduleResolution` 强相关；
3. 测试脚本里裸 `vitest` 会挂住 CI，必须是 `run` / `--ci`；
4. `pnpm install` 不加 `--frozen-lockfile` 会改锁文件；
5. `--passWithNoTests` 让空测试集也变绿，用例数要单独核；
6. `tsconfig` 的 `include` 只含 `src` 时，测试文件的类型错误不会被 typecheck 发现——需另跑 `vitest --typecheck`，或在测试 tsconfig 中覆盖。
