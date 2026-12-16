# 陷阱：源码态与编译态双路径（build-paths）
这页回答：源码态与编译态双路径的语义，改了资产怎么算生效

## 回答什么

- 源码态与编译态为什么能共用一条路径语义
- 哪些资源 `tsc` 不管、必须另外搬
- 改了资产什么时候才算生效

## 结论

- 路径一律从模块自身位置推（模块 URL 的上一级），不看 cwd。Skill 目录由加载器按「上一级的 `skills/<name>`」推：源码态与编译态的上一级都是包根，所以两种形态指向同一个 `skills/<role>/<skill>/SKILL.md`；四个角色领域清单里的 `skillDir` 是同一套路。
- 人设正文不一样：它跟代码放在一起（`src/roles/dev/persona/LEADER.md`），靠模块相对路径读——源码态读 `src/` 下那份，编译态就会去读 `dist-server/roles/dev/persona/LEADER.md`。而 `tsc` 只产 js 与 d.ts、不产 md，所以必须有 `scripts/copy-assets.mjs` 把 `src/**/*.md` 按原相对路径复制进 `dist-server/`，顺手把 `cordis.patch.yml` 也复制一份。
- 怎么算生效：改了 `src/**` 下的 md 或 `cordis.patch.yml`，必须重新 `pnpm build`（搬资源先写临时文件再 rename，重复跑幂等）；只跑 `pnpm typecheck` 不复制资源，编译态读到的还是旧副本。`pnpm compat` 发现缺 `dist-server/` 时会先替你 build，但它不检测「资源过期」。
- 发布面上对应的是 `package.json` 的 `files`：`dist-server/**/*.md` 与 `skills/` 都在清单里，所以两种形态都读得到；`main` 与 `exports` 都指向 `dist-server/`，装配文件 `cordis.patch.yml` 只在包根一份（两者都指它）。
- 边界：别用 cwd 或相对 cwd 的路径拼资源路径；别把 md 内容内联进 `src/` 当字符串（那就退回「正文多一份来源」，撞 `pitfalls/skill-sync`）；改路径口径要同时看 `pnpm compat` 的运行时探针那一层。

## 锚点

- `src/roles/dev/persona.ts#LEADER_PERSONA` — 人设正文按模块相对路径读入，双路径语义的样板
- `scripts/copy-assets.mjs#collectAssets` — 搬哪些资源：`src/**` 下扩展名为 `.md` 的文件
- `scripts/copy-assets.mjs#copyAssetIdempotent` — 先写临时文件再 rename 的幂等写法
- `src/firmware.ts#firmwareSkillPath` — 正文路径 = `<dir>/SKILL.md`；`dir` 由领域清单给，不再按模块位置猜
- `src/roles/cto/domain.ts#skillDir` — 领域清单里的同类路径推导
- `package.json#files` — 发布清单覆盖 `dist-server/**/*.md` 与 `skills/`
- `package.json#main` — 产物入口指向 `dist-server/index.js`
