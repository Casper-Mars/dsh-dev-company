# 模块：校验脚本（verify-scripts）
这页回答：五个既有脚本各校验什么、各拦哪类错

## 回答什么

- `scripts/` 下五个既有脚本各自的目标、退出码与失败输出形态
- 每个脚本拦得住哪类错，拦不住什么
- `pnpm lint:wiki` 这条命令与它们是什么关系

## 结论

- `scripts/verify-install.mjs`（`pnpm verify:install`）：查包内资产——48 条 `SKILL.md` + 13 个 assets + 32 个 references = 93 项，逐项判文件在、是普通文件、非空；不接受参数，每次全量查包内 `skills/`。退出码 0 全过 / 1 有 FAIL / 2 参数或环境错。它查的是包内资产、与是否装进 profile 无关，所以别拿它证明「安装生效」。拦得住「删了 Skill 或随包文件、文件被清空、清单与实际不一致」。
- 同一个脚本的第二段（`verifyClientWiring`）：查客户端接线——`package.json` 的 `exports["./client"]` 指向 `./dist-client/client.js`、`files` 列出它、`dsh.client` 是 `platform: web` 且 `inject` 含 `connection` / `ui-layout` / `ui-sidebar`（`connection` 是通用 RPC 数据通道，后两个是 `main` / `sidebar.panellist` 的声明者）、`scripts/build-client.mjs` 与 `build:client` 在，以及**已构建产物** `dist-client/client.js` 是 lazy-CJS factory 且模块 id 等于包名。没构建时产物那项跳过（干净的安装树也得能过），产物格式在 `pnpm build:client` 里已自检一次。拦得住「导出 / 文件清单 / dsh.client 与构建脚本漂移、产物被别的东西替换」。口径见 `modules/web-client`。
- `scripts/compat-probe.mjs`：运行时探针，在真的装上本包的 dsh profile 上冷启动一次，断言启动期无插件加载错误、skills 服务契约可用、7 个 preset 全注册且默认 `cto`、每个 preset 声明了对口 assets 插件并挂了 compaction 组。它不被当成命令直接跑，而是由 `dsh-compat.sh` 复制进隔离目录执行；顶层无副作用，所以测试能导入它的清单做静态一致性检查。拦得住「服务契约变了、模块解析失败、preset 漏注册」。
- `scripts/dsh-compat.sh`（`pnpm compat`）：打包（`npm pack`）→ 为每个目标版本建隔离目录与独立 `DSH_HOME` → 装目标版本的 dsh → 三层校验：安装准入（dsh 自己按 manifest 判）、patch 组合（`--dump-config` 里必须找得到注册表、`default: cto`、7 个 preset、assets 插件）、运行时探针。缺 `dist-server/` 时它先跑 `pnpm build`。退出码 0 / 1 / 2。
- `scripts/dsh-versions.mjs`：解析「要对哪些 dsh 版本做校验」并产出 GitHub Actions matrix（`latest` 阻塞、`next` 仅预警、额外版本由环境变量注入）。取不到 dist-tags 就抛错，不产出空 matrix。它不自己判 semver——版本是否兼容交给 dsh 安装准入，让真实报错出现在日志里。详见 `ops/compat`。
- `scripts/copy-assets.mjs`：`tsc` 不会产出的资源由它搬进 `dist-server/`——`src/**/*.md` 按原相对路径复制（`cordis.patch.yml` 只留包根一份）；先写临时文件再 rename，重复跑幂等。拦得住「编译态读不到人设正文」。详见 `pitfalls/build-paths`。
- 与 `pnpm lint:wiki` 的关系：`scripts/lint-wiki.mjs` 是本期新增的第六条脚本，查的是 `wiki/` 的结构四项，与上面五个互不覆盖（命令口径见 `ops/commands`）。
- 边界：这五个既有脚本都不碰 `wiki/`，也不改仓库文件（只有 copy-assets 写 `dist-server/`）。它们共同的事实源是 `src/roles/<role>/domain.ts` 与 `cordis.patch.yml`——改那两处就要回头核这些脚本里的清单，见 `pitfalls/skill-sync`。

## 锚点

- `scripts/verify-install.mjs#verifyInstall` — 93 项检查的主函数：清单、逐项判定、汇总计数
- `scripts/verify-install.mjs#ROLE_SKILLS` — 48 条 Skill 的角色分组清单（与领域清单逐项一致由测试钉住）
- `scripts/verify-install.mjs#EXPECTED_CHECK_COUNT` — 检查项总数的算法（Skill 数 + 文件数）
- `scripts/verify-install.mjs#verifyClientWiring` — 客户端接线与 bundle 格式的第二段检查
- `scripts/build-client.mjs#buildClient` — 客户端 bundle 的构建与格式自检（产物被它写出）
- `scripts/compat-probe.mjs#EXPECTED_PRESETS` — 探针期望的 7 个 preset
- `scripts/compat-probe.mjs#ROLE_SKILLS` — 探针侧的同名 Skill 清单（与 verify-install 逐项相等）
- `scripts/dsh-compat.sh#check_one` — 单个目标版本的三层校验与退出码传播
- `scripts/dsh-versions.mjs` — 版本矩阵脚本（文件级：取 dist-tags、产出 matrix）
- `scripts/copy-assets.mjs#collectAssets` — 资源收集口径：`src/**` 下扩展名为 `.md` 的文件
