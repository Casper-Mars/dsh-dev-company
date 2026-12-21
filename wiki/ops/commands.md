# 运维：命令表（commands）
这页回答：命令表里每条命令拦什么，发布前跑哪几条

## 回答什么

- `AGENTS.md` 命令表里每条既有命令拦哪类错
- 发布前（与兼容巡检里）实际跑哪几条
- 每条命令的退出码口径

## 结论

- 命令表在 `AGENTS.md` 的「命令」一节，现在 8 行：`pnpm install` / `pnpm typecheck` / `pnpm test` / `pnpm build` / `pnpm build:client` / `pnpm verify:install` / `pnpm compat` / `pnpm lint:wiki`。本页交代前七条既有命令；最后一条 `pnpm lint:wiki` 是本期新增的知识库结构校验，口径在 `AGENTS.md` 的「知识库（wiki/）」一节。
- `pnpm install`：装 devDependencies（typescript / yaml / vitest 等）。它自己拦不住什么事，但 `pnpm typecheck` 与 `pnpm lint:wiki` 缺了依赖会在加载那一步以退出码 2 结束。新 worktree 先装一次。
- `pnpm typecheck`：串四份 `--noEmit` 配置，只做类型检查、不产生产物，拦类型错误——`tsconfig.json`（宿主 `src/**/*.ts`，排除 `src/client`）、`tsconfig.tests.json`（注意它的 `exclude` 继承自 `tsconfig.json` 含 `tests`，实际不查旧测试文件）、`tsconfig.client.json`（`src/client/**`，DOM lib + classic JSX）、`tsconfig.client-tests.json`（`tests/client/**` + `allowJs` 以便导入 `scripts/*.mjs`）。发布用的编译走 `tsconfig.server.json`（`pnpm build` 的第二段），与这四份不是一回事。
- `pnpm test`：`vitest run` 跑 `tests/` 下全部 spec（含 `tests/client/*.tsx`，逐文件 `// @vitest-environment jsdom`），拦契约型回归——装配形状、领域清单、人设预算与指纹、探针清单一致性、Web 数据通道与面板交互等。失败判据是用例失败数大于 0，或总数较基线下降。
- `pnpm build`：clean + typecheck + 编译 server 配置 + 构建客户端 bundle + 搬资源，产出 `dist-server/`（含 `.md` 资源与 `cordis.patch.yml` 副本）与 `dist-client/client.js`（lazy-CJS factory，见 `modules/web-client`）。拦「编译态缺资源」与「客户端 bundle 缺失 / 格式不对」。
- `pnpm build:client`：只跑客户端 bundle 那一段（esbuild 打包 `src/client/index.tsx` → 包成 lazy-CJS factory → 格式自检 → 写 `dist-client/client.js`）。改前端时不用整包重建。
- `pnpm verify:install`：93 项包内资产自检 + 客户端接线自检（`./client` 导出 / `files` / `dsh.client` / 构建脚本 / 已构建产物的 factory 格式），拦「删了 Skill 或随包文件、文件空、客户端接线漂移」。它不证明安装生效（详见 `ops/install`）。
- `pnpm compat`：安装准入 → patch 组合 → 冷启动探针三层，详见 `ops/compat`。
- 发布前跑哪几条：`AGENTS.md` 规则 7 写的是 `pnpm build && pnpm test && pnpm verify:install` 三件套。发布工作流里实际执行的是 `pnpm install --frozen-lockfile` → `pnpm build` → `pnpm test`；`pnpm verify:install` 在同仓的兼容巡检工作流里跑（它的 quality job）。这两个工作流的路径以点开头，按锚点规则不能作锚点，所以这条事实写在这里而不在锚点段。
- 边界：命令表是唯一入口——卡片与文档要指命令，按命令表的行标题与位置指，别在别处再抄一份命令清单（抄一次就多一处漂移）。新增命令要同时补命令表那一行。

## 锚点

- `AGENTS.md#命令` — 命令表本体（含说明列）
- `AGENTS.md#知识库（wiki/）` — 第七条命令（知识库结构校验）的口径与运行时机
- `package.json#scripts` — 每条命令的真身
- `package.json#scripts.build` — build 的五段：clean / typecheck / 编译 server 配置 / build:client / 搬资源
- `package.json#scripts.build:client` — 只构建 `dist-client/client.js` 的入口
- `scripts/build-client.mjs#buildClient` — esbuild 打包 + lazy-CJS 包装 + 格式自检 + 落盘
- `package.json#scripts.typecheck` — 四份 tsconfig 串起来都 `--noEmit`（宿主 / tests / client / client-tests）
- `package.json#scripts.test` — test = `vitest run`
- `package.json#scripts.verify:install` — 93 项资产自检入口
- `package.json#scripts.compat` — 兼容探测入口
- `package.json#devDependencies` — install 装的正是这批依赖（typescript / yaml 给校验用）
- `AGENTS.md#规则` — 规则 7：发布前三件套
- `scripts/verify-install.mjs#EXPECTED_CHECK_COUNT` — 「93 项」这个数的算法
