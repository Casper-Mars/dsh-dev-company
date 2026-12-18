---
name: react
description: React 技术栈（package.json + react 依赖 + vite/next/CRA）：环境准备、构建、typecheck、组件测试与 e2e 命令、通过口径、失败判据与按栈评审要点。目标仓库有 react 依赖与前端构建器、需要确定构建 / 静态检查 / 组件测试 / e2e 命令或按栈评审组件与数据层时加载。
---

# React 技术栈

适用：`package.json` 里有 `react` 依赖，且有 `vite.config.*` / `next.config.*` /
`react-scripts`（CRA）之一。仅 SSR 后端或纯组件库也按本文件处理。
UI 行为的黑盒验收（起服务 / 切视口 / 截图 / 看图）读栈 skill `react-ui`；
非前端后端 / CLI 读栈 skill `node-ts`。

## 判栈确认（加载后先看）

加载前的判栈只看 frontmatter 的 `description` 那一行（模型只看得到 name 与 description）；
这一节是加载后的复核：确认仓库确实是本栈，再按下面的文件布局读。

| 信号 | 说明 | 结论 |
|------|------|------|
| `react` + `vite.config.ts` | Vite SPA | `pnpm build` → `dist/` |
| `react` + `next.config.*` | Next.js | `pnpm build` → `.next/` |
| `react` + `react-scripts` | CRA（旧） | `pnpm build` → `build/` |
| `react-dom` 版本 | 是否跟随 `react` 一起升 | 版本漂移记为 major |
| `@testing-library/react` | 组件测试已配 | 用 RTL 写断言 |
| `playwright.config.*` / `cypress.config.*` | e2e 已配 | 跑真实浏览器 |
| `vite.config.*` 里的 `test` 段 | Vitest 复用 vite 配置 | 直接 `vitest run` |
| `src/components/` / `app/` / `pages/` | 组件布局与路由约定 | 组件契约的落点 |

```bash
node -e "const p=require('./package.json');console.log(p.scripts);console.log(Object.keys({...p.dependencies,...p.devDependencies}).filter(k=>/react|vite|next|playwright|cypress|vitest|jest/.test(k)))"
```

命中 `react` 但**没有**任何构建器时，按 `node-ts` 处理并在回报里说明依据。

## 环境准备

```bash
node --version                  # 对照 .nvmrc / engines
pnpm install --frozen-lockfile
pnpm exec playwright install chromium   # 仅当需要 e2e
```

- e2e 依赖浏览器二进制，首次安装较慢；CI 里用 `--with-deps`（Linux）；
- Next.js 需要 `.env.local` 时，从 `.env.example` 复制，**不要**提交 `.env.local`。

## 构建

```bash
pnpm build                      # 以 package.json scripts 为准
```

框架差异：

| 框架 | 命令 | 产物 | 说明 |
|------|------|------|------|
| Vite SPA | `pnpm build`（= `vite build`） | `dist/` | 需 `vite preview` 才能验证产物 |
| Next.js | `pnpm build`（= `next build`） | `.next/` | 构建期会做 SSG/类型检查 |
| CRA | `pnpm build`（= `react-scripts build`） | `build/` | 已废弃，仅维护 |

产物验证（可选但推荐）：`pnpm exec vite preview --port 4173`，再访问首页确认 200。

## 静态检查

```bash
pnpm exec tsc --noEmit          # 或 pnpm run typecheck
pnpm exec eslint . --max-warnings=0
```

- Next.js 的 `next build` 已内含类型检查，但本地快速反馈仍用 `tsc --noEmit`；
- `--max-warnings=0` 是否强制以仓库 CI 为准，不要单方面放宽。

## 测试

**先定档**：UI 重构 / 新页面 / 视觉调整默认走 **L0–L1（黑盒）**——起服务 → 切视口 → 截图 → 看图，
做法见栈 skill `react-ui`。下面的组件测试与 e2e 属于 **L2**，只在需要回归保护或覆盖逻辑分支时写。

**UI 重构卡默认不写组件测试**——组件测试回答不了"这屏对不对"，不要用它替代看一眼。

### L2 · 单元 / 组件（Vitest + Testing Library）

```bash
pnpm exec vitest run
pnpm exec vitest run src/components/Button.test.tsx
pnpm exec vitest run -t "点击后调用 onSubmit"
pnpm exec vitest run --coverage
```

### L2 · e2e（Playwright）

```bash
pnpm exec playwright test
pnpm exec playwright test tests/e2e/login.spec.ts
pnpm exec playwright test --headed          # 本地观察
pnpm exec playwright test --project=chromium
pnpm exec playwright show-report            # 看 HTML 报告
```

e2e 前置：先起应用（`pnpm dev` 或 `pnpm preview`），或用 Playwright 的 `webServer` 配置自动拉起。

**L2 · Cypress 项目**：`pnpm exec cypress run`（无头）/ `pnpm exec cypress open`（本地）。

## 通过口径（最小样例）

`src/Greeting.tsx`：

```tsx
export function Greeting({ name }: { name: string }) {
  return <p role="status">你好，{name || '陌生人'}</p>
}
```

`src/Greeting.test.tsx`：

```tsx
import { render, screen } from '@testing-library/react'
import { expect, it } from 'vitest'
import { Greeting } from './Greeting'

it('有名字时显示名字，空名字时回退', () => {
  const { rerender } = render(<Greeting name="小明" />)
  expect(screen.getByRole('status').textContent).toContain('小明')
  rerender(<Greeting name="" />)
  expect(screen.getByRole('status').textContent).toContain('陌生人')
})
```

验证：`pnpm exec vitest run src/Greeting.test.tsx`。

## 失败判据

- `pnpm build` 非 0，或产物目录为空；
- `tsc --noEmit` 有 `error TS`；
- 组件测试失败，或测试数量较基线下降；
- 测试被削弱：`git -C <worktree> diff <base>..<commit> | rg -n "\.skip|\.only|xit\("` 有命中，
  且 diff 里没有原因说明——`pnpm exec vitest run` / `pnpm exec playwright test` 跳过的用例单列缺陷；
- e2e 关键路径失败（登录、下单、提交表单）；
- 控制台出现未捕获异常 / React error boundary 触发；
- 交互后无用户可见反馈（按钮点了没反应、错误无提示）。

## 评审要点

### 读 diff 的入口

- 入口：路由定义、页面组件、`main.tsx` / `layout.tsx`（Provider 与错误边界）；
- 契约：组件 props 类型、导出面、请求层类型定义；
- 配置：`vite.config.*`、`tsconfig.json` 的 `jsx` 与路径别名；
- 迁移：`migrations/`、数据层 schema；前端改动若伴随字段改名，检查调用点是否同步。

### 结构与分层

- 组件是否越层取数：展示组件直接发请求、容器组件里堆样式细节，都算职责混淆；
- 状态放在哪一层：同一份状态既在 URL 又在 store 里维护，是隐藏不一致；
- 是否新增跨模块的隐式依赖（全局单例、模块级可变缓存）；
- 与本次 AC 无关的组件重写，记为范围外改动。

### 边界与错误路径

- 异步数据是否有 loading / empty / error 三态，缺一态就是边界缺口；
- 列表是否有 key 且 key 稳定（用索引当 key 在可重排列表里算 major）；
- `useEffect` 依赖数组是否完整，清理函数是否释放订阅 / 定时器；
- 表单校验失败、请求超时、并发重复提交是否有显式分支；
- 错误边界是否覆盖新增路由。

### 安全

- 是否直接使用 `dangerouslySetInnerHTML`（未净化即阻断）；
- 用户输入是否拼进 URL / `href`（`javascript:` 伪协议）；
- 凭据是否进入客户端 bundle（`VITE_` / `NEXT_PUBLIC_` 前缀的变量都是公开的）；
- 第三方脚本与 iframe 是否新增来源。

### 可维护性

- props 是否超过必要（穿透四层以上应改为 context 或组合）；
- 同一条展示规则是否有第二份实现（两处格式化函数）；
- 内联样式与 design token 混用是否新增；
- 组件文件是否承担了数据请求 + 展示 + 格式化三件事。

### 结论判据

| 级别 | 判据 |
|------|------|
| blocker | XSS 面（未净化 HTML / 伪协议）；凭据进 bundle；核心路由崩溃无错误边界 |
| major | 三态缺失；effect 依赖 / 清理错误导致泄漏或旧值；契约（props / API 字段）破坏 |
| minor | 命名、样式组织、过深 props、与本次无关的重构建议 |

评审维度与原则的唯一正文是 Skill `dev-code-review`，本文件只补本栈特有的关注点，不复述其门禁表。

## 常见坑

1. 在渲染期做副作用（请求、写 localStorage）；
2. `useMemo` / `useCallback` 依赖写错，导致闭包读到旧值；
3. SSR 场景直接访问 `window` / `document`；
4. 受控与非受控 input 混用；
5. 断言实现而非行为（断言 className / state 内部值），重构就红——用 role、可见文本、可访问名称；
6. 缺 `jsdom` 环境：RTL 测试报 `document is not defined`，需 `test.environment: 'jsdom'`；
7. RTL 未清理副作用：多个用例共用 DOM 导致 `getBy*` 报 found multiple elements——用 `cleanup()`（RTL 默认自动）或 `beforeEach` 重置 store；
8. e2e 与 dev server 抢端口：Playwright 的 `webServer.reuseExistingServer` 在 CI 要关掉，否则连到本地残留进程，验证的是旧代码；
9. 构建通过但运行白屏：`base` / `publicPath` 配错，或路由用 history 模式而静态服务器未回退到 `index.html`——用 `vite preview` 验证，而不是只看 `build` 退出码；
10. Next.js 的 Server / Client 组件边界：在 Server Component 里用 `useState` 会构建失败，报错信息指向 `"use client"` 缺失；
11. 快照测试滥用：整页快照一动就红且没人看 diff，改用关键元素断言。
