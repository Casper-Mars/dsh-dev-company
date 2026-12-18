---
name: node-ts
description: Node / TypeScript 技术栈（package.json、无前端框架）：环境准备、构建、typecheck、vitest/jest 命令、通过口径、失败判据与按栈评审要点。目标仓库根有 package.json 且没有前端框架依赖、需要确定构建 / 静态检查 / 测试命令或按栈评审时加载。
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

## 评审要点

### 读 diff 的入口

- 入口：`src/index.ts`、`bin/*`（导出面与 CLI 参数解析）；
- 契约：导出的函数签名、`exports` 字段、类型声明文件；
- 配置：`package.json` 的 `files` / `exports` / `engines`，构建脚本与产物目录；
- 迁移：`migrations/`、`scripts/` 下的数据修复脚本（必须可重复执行）。

### 结构与分层

- 模块边界是否被打破：工具函数目录反向依赖业务模块，或业务模块直接读环境变量绕过配置层；
- 是否新增循环依赖；
- 构建产物是否被提交（`dist/`、`dist-server/`、`node_modules/` 一律不进 diff）；
- 类型断言（`as`）是否被用来跳过真实不匹配，而不是收窄。

### 边界与错误路径

- 异步错误是否被 `await` 或 `.catch` 接住，而不是悬空 Promise；
- 错误对象是否保留原因（`cause` / 原始 message），还是被改写成一句泛化文案；
- 空值 / `undefined` / 空数组是否显式分支；`JSON.parse` 是否有失败路径；
- 资源是否有释放路径（文件句柄、监听器、定时器、订阅）。

### 安全

- 外部输入是否校验后再拼路径 / 命令 / SQL；
- 子进程是否用参数数组，避免 `shell: true` 拼接；
- 密钥是否只从环境或配置读取，不进日志、不进错误堆栈；
- 依赖是否新增（新依赖要单独说明，且检查是否只是为了一行工具函数）。

### 可维护性

- 公共类型是否只有一处定义；
- 同一条规则是否有第二份实现（两处校验、两处重试）；
- 是否顺手重构了与 AC 无关的代码（范围外改动记为 major）；
- 测试是否被削弱：跳过、放宽断言、删用例，一律阻断。

### 结论判据

| 级别 | 判据 |
|------|------|
| blocker | 数据损坏或丢失；凭据泄漏；命令 / 路径注入；构建产物缺失或 module 解析失败 |
| major | 分层被打破；异步错误未接；契约（导出签名 / `exports`）破坏；测试被削弱 |
| minor | 命名、注释、日志字段、与本次无关的小重构建议 |

评审维度与原则的唯一正文是 Skill `dev-code-review`，本文件只补本栈特有的关注点，不复述其门禁表。

## 常见坑

1. `tsc --noEmit` 与 `build` 不是一回事，构建可能因 `composite` / `references` 才报错；
2. `"type": "module"` 下 `require` 不可用，相对导入扩展名与 `moduleResolution` 强相关；
3. 测试脚本里裸 `vitest` 会挂住 CI，必须是 `run` / `--ci`；
4. `pnpm install` 不加 `--frozen-lockfile` 会改锁文件；
5. `--passWithNoTests` 让空测试集也变绿，用例数要单独核；
6. `tsconfig` 的 `include` 只含 `src` 时，测试文件的类型错误不会被 typecheck 发现——需另跑 `vitest --typecheck`，或在测试 tsconfig 中覆盖。
