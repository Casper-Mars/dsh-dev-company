# 运维：发布（publish）
这页回答：推 main 之后发生什么，发布内容清单里有什么

## 回答什么

- 合进 main 之后由谁发、发到哪、重复触发会怎样
- 发布内容清单包含什么、不包含什么
- 发布前必须跑到什么程度

## 结论

- 推 main 之后由流水线发：合并进 main 触发发布工作流，依次 `pnpm install --frozen-lockfile` → `pnpm build` → `pnpm test` → 读包名与版本 → 先查这个版本有没有发过 → 没发过就按 public 可见性发布到 GitHub Packages（registry 是 npm.pkg.github.com，不往 npmjs 发）→ 打 tarball 挂 GitHub Release（tag 是 `v<版本>`）。版本已存在就跳过，并提示先改 `package.json` 的 `version`。工作流可以手工触发。流水线文件在以点开头的路径下，按锚点规则不能作锚点，所以这段事实写在这里。
- 发布内容清单是 `package.json` 的 `files`：`dist-server/**/*.js`、`dist-server/types/**/*.d.ts`、`dist-server/**/*.md`、`dist-server/cordis.patch.yml`、`scripts/verify-install.mjs`、`skills/`、`cordis.patch.yml`；`package.json` 本体与 README / LICENSE 由 npm 惯例带出。`wiki/` 不在清单里——知识库不随包发布。
- 清单里没有 `dist-server/` 就发出去等于发空壳，所以 `prepublishOnly` 挂了 `pnpm build`。`exports` 一共 10 个键：`.` 与 7 个 `./assets/*` 指向 `dist-server/` 下的产物，另外两个是 `./cordis.patch.yml` 与 `./package.json`；`dsh.bundle.patch` 指向 `./cordis.patch.yml`。这些都在清单覆盖范围内。
- 发版前要跑什么：规则 7 的三件套（`pnpm build && pnpm test && pnpm verify:install`）。知识库结构校验不挂 CI、不进发布流程——交付前手跑，口径见 `AGENTS.md` 的「知识库（wiki/）」一节。
- 边界：别为「让 wiki 也被看到」把 `wiki/` 加进清单；别改「版本已存在则跳过」的判据（发新版的正路是改 `version`）。发版后要做的事（部署侧 spec 替换、回滚口径）在 `MIGRATION.md` 的「后续维护」一节。

## 锚点

- `package.json#files` — 发布内容清单
- `package.json#version` — 版本号；「版本已存在则跳过」靠它
- `package.json#publishConfig` — 发布可见性（public）
- `package.json#dsh.bundle.patch` — 随包的装配入口
- `package.json#exports` — 10 个导出键：`.` 与 7 个 `./assets/*` 指向 dist-server/ 下，另有 `./cordis.patch.yml` 与 `./package.json`
- `package.json#scripts.build` — 发布前必须先产出的产物路径（也是 prepublishOnly 的内容）
- `scripts/copy-assets.mjs#collectAssets` — `dist-server/**/*.md` 这些资源从哪来
- `AGENTS.md#规则` — 规则 7：发布前三件套
- `AGENTS.md#知识库（wiki/）` — 知识库校验是手跑，不挂 CI、不进发布流程
- `MIGRATION.md#后续维护` — 发版后的部署侧维护口径
