# 运维：安装（install）
这页回答：怎么装、依赖范围怎么声明、装完怎么确认真的生效

## 回答什么

- 安装命令是什么、装到哪个 profile
- 版本与依赖范围声明在哪一处
- 装完凭什么说它真的生效（哪条命令能证明、哪条不能）

## 结论

- 安装走 dsh 的插件命令：`dsh plugin --profile <profile> add @casper-mars/dsh-dev-company`（README 的「安装」一节写的就是它，profile 用 `web`）；部署侧是批量 spec 的替换，见 `MIGRATION.md` 的「部署侧变更（sanding）」一节。
- 兼容范围的真源只有 `package.json` 的 `engines.dsh`（`>=0.2.2-rc.5 <0.3.0`，下限与 `@deepseek-ai/dsh-typert-protocol` peer 的硬要求一致）；同处还有 node 与 pnpm 的版本下限。README 的安装一节展示的是同一区间、兼容巡检的 issue 正文也要求同步 README 兼容矩阵——它们是从属说明：改范围要一起改，判兼容仍由 dsh 自己按 manifest 判。（巡检工作流路径以点开头、按锚点规则不能作锚点，这条只写在正文里。）`AGENTS.md#规则` 规则 6 把真源钉住。
- 运行时依赖面：`peerDependencies` 里六个包（cordis、dsh-llm、dsh-skill、dsh-skill-filesystem、dsh-tools、dsh-typert-protocol——最后一个供 Host `@Remote` 服务与生成产物用，必需），其中三个在 `peerDependenciesMeta` 标了 optional。这份清单里没有平台适配层的包——角色包不依赖平台就能开工，见 `pitfalls/platform-coupling`。
- 装完怎么确认生效：`pnpm verify:install` 不能用来证明——它的检查目标是包内资产，与是否安装到 profile 无关（脚本头注释写明）。能证明的是两条 profile 层证据：`dsh --profile <p> --dump-config` 能把四条装配证据组进配置树，以及真的装上本包后冷启动一次探针（这两条正是 `scripts/dsh-compat.sh` 的第二、三层）。本地跑 `pnpm compat` 就是按这条路径验的。
- 装完「没生效」的几种典型信号（warn）与排查顺序见 `ops/troubleshooting`。
- 回滚：部署侧步骤在 `MIGRATION.md` 的「回滚预案」一节；preset id 全程不变，所以回滚不需要改调用方，旧四包仍留在 GitHub Packages。
- 边界：安装不产任何文件到仓库；发布清单里没有 `wiki/`（见 `ops/publish`），装完不会带上知识库。

## 锚点

- `package.json#engines.dsh` — 兼容声明的唯一真源
- `package.json#engines` — 同处的 node / pnpm 版本下限
- `package.json#peerDependencies` — 运行时依赖面只有 cordis 与五个 dsh 包（含 typert-protocol）
- `package.json#peerDependenciesMeta` — 三个 optional 的标记（缺了不阻断安装）
- `README.md#安装` — 安装命令与依赖说明
- `MIGRATION.md#部署侧变更（sanding）` — 部署侧 spec 怎么换
- `MIGRATION.md#回滚预案` — 回滚步骤与观察期
- `scripts/verify-install.mjs#verifyInstall` — 包内资产自检：它不判安装是否生效
- `scripts/dsh-compat.sh#check_one` — 装完确认生效的真实路径（隔离安装 + 组合 + 冷启动）
