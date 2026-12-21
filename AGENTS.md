# AGENTS.md

面向在本仓库工作的 agent。

## 仓库结构

| 层 | 位置 | 说明 |
|----|------|------|
| 领域数据 | `src/roles/<role>/domain.ts` | 每个角色的 Skill 元数据与 persona |
| 人设 | `src/roles/<role>/persona.ts`（dev 为 `src/roles/dev/persona/LEADER.md`） | 人设正文 |
| 插件行为 | `src/host.ts` / `src/assets.ts` / `src/plugin.ts` | 宿主权限切换与工单链路装配、preset 资产工厂、Skill 注册 |
| 工单配置与接线 | `src/config.ts` / `src/wiring.ts` / `src/im/feishu.ts` | `dev-domain` 的 patch 配置 schema 与校验（默认值、可读错误；`im.app_id` 形状按 SDK 长连接同一正则校验）；宿主侧装配（runtime / 调度器 / 审核决定器 / 卡片轮询 / 长连接回调 / 文档导入 / Typert 服务各一个）；飞书出站客户端（自带超时） |
| 跨卡集成用例 | `tests/integration/` | 双 preset 完整链路、飞书回调 mock、飞书长连接与文档导入 mock、租约回收与重启恢复、改 `rolePreset` 后派发跟着变；宿主服务是假实现，不连网络 |
| Skill 加载 | `src/firmware.ts` | SKILL.md 读取与 frontmatter 解析 |
| Skill 正文 | `skills/<role>/<skill>/SKILL.md` | 唯一来源，只读 |
| 存储 | `src/store/` | WorkItem 六张表的 schema、幂等迁移与 SQLite 连接（WAL + `BEGIN IMMEDIATE`）；`gate-decision-rows.ts` / `im-card-rows.ts` 是 gate_decisions / im_card 的行读写助手；为什么自管连接、迁移与事务口径见 `wiki/modules/store.md` |
| 领域 | `src/domain/` | WorkItem 类型、状态机、实体校验与 `blocked_by` 无环（`workitem.ts` / `validation.ts`）；产品与项目（`product-project.ts`）的实体、`product_id` 格式、项目状态 `open → closed`；跨实体共用的报错文案在 `error-text.ts`。裁定与错误模型见 `wiki/modules/workitem-model.md`，产品 / 项目见 `wiki/modules/product-project.md` |
| runtime | `src/runtime/` | WorkItem 写操作的单写者门面：FIFO 串行队列、认领 CAS、租约续租 / 过期回收 / 重启回收、派发失败释放认领（`releaseLease`）；队列与租约口径见 `wiki/modules/runtime.md` |
| 调度 | `src/runtime/dispatch.ts` / `src/runtime/session-ensure.ts` | 会话派发层：候选查询、认领、会话确保（kit 三步，依赖注入）、followup、单飞 pass 与五种触发钩子；口径与 Leader 裁定见 `wiki/modules/dispatch.md` |
| 审核 | `src/runtime/review.ts` | 审核决定的唯一逻辑：通过 / 打回、reason 必填、写 gate_decisions、经 `runtime.runWrite` + `writeWorkitem` 同事务落库、决定后在队列外调注入的调度钩子（Web 收件箱与飞书卡片共用）；口径见 `wiki/modules/review.md` |
| 飞书卡片 | `src/im/` | 官方 SDK 唯一适配层（`lark-sdk.ts`：`Client` / `WSClient` + `EventDispatcher`，只在 `loadLarkSdk()` 里懒加载、可注入）、验收卡片纯渲染（`card.ts`）、轮询 / 指纹 / 补丁 / 关单（`poller.ts`）、回调转审核决定（`callback.ts`）、出站客户端（`feishu.ts`：SDK `im.v1.message.create` / `patch`）、长连接回调入站（`ws.ts`：`WSClient` + `EventDispatcher` 只订阅 `card.action.trigger`）、文档导入（`importer.ts`：SDK `drive.v1.media.uploadAll` → `importTask.create` → `importTask.get`，单份上限 20MB；`doc-links.ts` 每材料最多 2 次 / 失败回退文件名 / **后台导入不阻塞发卡、下一轮指纹补链接** / LRU 缓存 500 条）；SDK / 配置全部依赖注入；口径见 `wiki/modules/im-card.md` |
| 工具 | `src/tools/` | 方案第六节六个 WorkItem 工具（create / list / get / update / submit / cancel）与产品 / 项目五个工具（`product_create` / `product_list` / `project_create` / `project_list` / `project_close`），落库在 `*-rows.ts`（行取值共用 `row-values.ts`），写路径收敛到导出写入口（`writeWorkitem` / `writeProduct` / `writeProject`）；同目录 `files-tools.ts` 是 files.list / read / upload 三个文件处理器，`agent-tools.ts` 是挂给 agent 的六个 `workitem_*` 工具定义（execute 只走 runtime 的异步写 / 同步读，接线层用同一个 runtime 注册进 `ctx.tools`）；口径见 `wiki/modules/workitem-model.md`、`wiki/modules/product-project.md` 与 `wiki/modules/files.md` |
| 本地文件 | `src/files/` | 文件本体落盘（`<filesDir>/<workitem_id>/`，默认工作区下 `.dev-company/files`，无版本链）、名单点归一与越界拒绝；口径见 `wiki/modules/files.md` |
| Web 数据通道 | `src/web/` | 官方 **Typert Remote**（Leader 裁定 2026-12-21，非人工拍板）：`typert-service.ts` 的 `DevCompanyRemoteService`（`TypertRemoteService` 子类、十六个 `@Remote` 方法、namespace `devCompany`）薄壳套在 `data-service.ts` 上（写路径走既有导出，actor 固定 `human:web`；领域错误折 `RemoteError` `dev-company/<code>`，非领域折 `gateway/internal` 固定文案）；装配 `ctx.plugin(DevCompanyRemoteService, deps)` 归 dev09；私有 RPC channel / 手写信封已删 |
| 生成产物与共享类型 | `scripts/generate-typert.mjs` / `src/shared/web-types.ts` / `lib/`（gitignored） | `pnpm generate:typert` 用官方 `@deepseek-ai/dsh-typert-generator` 从 Host 源码生成 `lib/typert.host.*`（`./typert`，Host Loader 读）与 `lib/typert.remote-client.*`（`./remote`，Client `$mount`）；生成器只认 dsh 单仓布局，所以脚本在 `.typert-workspace/` 搭脚手架后写回 `lib/`（不手写产物）；`src/shared/web-types.ts` 是 Remote 边界类型（`package.json#exports["./types"]`，零依赖、只放类型）与 `dev-company/*` 失败码声明合并；口径见 `wiki/modules/web-client.md` |
| 客户面板 | `src/client/` | DSH Web Client 面板（React + `dsh.client` 插件）：入口 `index.tsx` 的 async `apply` 先 `ctx.remote.$mount` 本包 `/remote` 贡献、再注册 `sidebar.panellist` 与 `main`（keyed），数据走 `ctx.remote.devCompany.<method>()`（`api.ts` 的 `createRemoteApi` 包成 `DevCompanyApi`），五页（产品 / 项目 / 看板 / WorkItem 详情 / 收件箱）+ hash 路由，四态与 15s 轮询在 `use-resource.ts`；bundle 由 `scripts/build-client.mjs` 打成 lazy-CJS factory（`dist-client/client.js`，external 只有 `react` / `zod`）；口径与 dev09 接线点见 `wiki/modules/web-client.md` |
| 装配 | `cordis.patch.yml` | 单 insert：dev-domain + registry + 7 preset；顶层 tool-subagent 覆盖 |
| 知识库 | `wiki/` | agent 维护的项目知识层；唯一入口 `wiki/index.md`，规则见本文「知识库（wiki/）」 |

## 文档导航

| 文档 | 说明 |
|------|------|
| [README.md](README.md) | 对外说明书：装什么、怎么装、怎么发 |
| [MIGRATION.md](MIGRATION.md) | 迁移与回滚：旧四包合并到本包 |
| [AGENTS.md](AGENTS.md) | 本文件：仓库结构与协作规则（schema） |
| [wiki/index.md](wiki/index.md) | 知识库唯一入口：先读它，再进页 |

## 命令

| 命令 | 说明 |
|------|------|
| `pnpm install` | 安装 devDependencies |
| `pnpm typecheck` | 类型检查 |
| `pnpm test` | vitest 全部用例 |
| `pnpm build` | 产出 `dist-server/`、`dist-client/client.js` 与 `lib/typert.*`（经 `generate:typert`） |
| `pnpm build:client` | 只构建客户端 bundle（`dist-client/client.js`，lazy-CJS factory）；命令里先串了 `generate:typert`（产物缺失也会给可读提示再失败） |
| `pnpm generate:typert` | 用官方 `@deepseek-ai/dsh-typert-generator` 生成 `lib/typert.host.*` 与 `lib/typert.remote-client.*`（`typecheck` / `test` 先跑它） |
| `pnpm verify:install` | 93 项包内资产自检 + 客户端 / Typert 接线自检 |
| `pnpm compat` | 安装准入 → patch 组合 → 冷启动探针 |
| `pnpm lint:wiki` | 知识库结构校验四项（目录名 / 一级标题 / 锚点存活 / 索引与链接一致） |
| `pnpm verify` | 六段门禁一条命令跑全（generate:typert → typecheck → test → build → verify:install → lint:wiki）并打结果清单（`scripts/verify.mjs`） |

## 规则

1. `skills/` 是唯一 Skill 来源；新增或删除 Skill 时同步 `src/roles/<role>/domain.ts`、`scripts/verify-install.mjs`、`scripts/compat-probe.mjs`、测试断言与 README。
2. 每个 Skill 的 frontmatter 只有 `name` / `description` 两个单行字段，`name` 等于目录名。**`description` 是模型唯一看得到的字段**（dsh 的技能目录只渲染它），所以触发条件与「不用于」边界都写进这一行；领域清单 `src/roles/<role>/domain.ts` 只存 `name` 与目录，不重复存 `description`（测试钉着清单里没有多余字段）。
3. `cordis.patch.yml` 只保留一个 insert；每个 preset 必须挂 compaction 组；顶层插件 id 唯一。
4. persona 必须由 preset 层 assets 插件注册（`deployment:persona-prefix`），不回到宿主层注入。
5. 默认 preset 是 `cto`（`agent-preset-registry.default`）。
6. 兼容性声明只有 `package.json` 的 `engines.dsh` 一处。
7. 发布前跑 `pnpm build && pnpm test && pnpm verify:install`。
8. Skill 与人设只用角色词，不用平台的任务类型名与执行机制名（`dev 卡` / `design 卡` / `requirement 卡` / `派单` / `租约` / `工作项` 这类）；映射表见 `wiki/pitfalls/platform-coupling.md`，机检 `tests/platform-terms.spec.ts`，例外写进它的白名单并注明理由。

## 知识库（wiki/）

`wiki/` 是 agent 维护的项目知识层：只写读不出来的东西（为什么、边界、别碰哪儿），不复制代码与说明正文。唯一入口是 `wiki/index.md`。

### 三层

| 层 | 在本仓是什么 | 谁改 |
|---|---|---|
| 原始层 | 代码、`skills/` 正文、配置、脚本，以及 issue 与交付记录 | 谁改代码谁动 |
| 知识层 | `wiki/` 下的 markdown 页 | agent 写，人复核 |
| schema | 本文件（`AGENTS.md`） | 人与 agent 一起维护 |

### 三种操作

- **查询**：开工先读本文件，再读 `wiki/index.md`，按索引进入相关页；回答带页与锚点。库里没有就明说「库里没有这一条」。
- **摄取**：每张改到本仓的卡，交付前回答「这一轮的结论要不要进库」：要，就在同一张卡里改页、挂回索引、写清提交说明并跑校验；不要，就在交付说明里写一句理由。
- **体检**：交付前跑 `pnpm lint:wiki`（四项，见下）；读页那半（矛盾、过时、缺口）本期不做，由人复核。

### 页规范

- 第一行是唯一的一级标题 `# 标题`；下一行写「这页回答：……」，一句话说清这页解决什么问题。
- 正文先结论后理由，只写读不出来的东西；不复制代码，不整段搬 Skill 或说明文档。
- 页尾必须有 `## 锚点` 段，一条一行：`<路径>#<符号>` — 这条锚点证明什么（不带 `#` 是文件级锚点，只证明文件在）。索引例外：索引的锚点在页面表第三列。
- `wiki/index.md` 是唯一入口：除索引外每页都要挂上去，一行 `| [页](路径.md) | 一句话 | <主锚点> |`；主锚点必须写在该页锚点段里。
- 不设日志文件：时间线用 git 提交历史，变更用提交说明写清「这一轮的结论、动了哪几页、为什么」。
- Skill 增删时，同步 `concepts/skills-<role>.md` 的小节与源锚点。

### 锚点写法

- 一律 `路径#符号`，路径写仓库相对路径，不写行号；不带 `#` 时是文件级锚点。
- 符号按文件类型分三类：
  - 代码（.ts / .tsx / .mjs / .js / .cjs）：文件顶层声明的名字（函数 / 类 / 变量 / 类型 / 接口 / 枚举，不要求 export）；.sh 用函数名；
  - 配置（.json / .yml / .yaml）：键路径，用 . 分段，数组用 [序号] 或 [键=值] 选择，如 `scripts.verify:install`、`insert[id=preset-cto].config.default`；
  - Markdown（.md）：ATX 标题原文，可省略标题前的编号。
- 不指 `dist/`、`dist-server/`、`node_modules/`、`.git/` 这类生成或依赖路径；锚点只写在页尾锚点段与索引第三列。
- 路径写错、符号被删、标题被改，`pnpm lint:wiki` 都会红。

### 校验

`pnpm lint:wiki` 查四项，失败会指出页、锚点或链接：

1. 目录名只允许小写 `wiki/`，四个分类目录只能是 `concepts` / `modules` / `ops` / `pitfalls`；
2. 每个 `wiki/**/*.md` 有且只有一个一级标题，且在第一行；
3. 锚点存活：锚点段与索引里的锚点，路径存在、符号按上一节规则能在目标文件里找到；
4. 索引与链接一致：除索引外每页都挂在 `wiki/index.md`，索引与页内链接都指向存在的页，索引第三列的主锚点在该页锚点段里。

**校验查不出描述过时**：页里结论写错、页间说法打架、代码变了页没改，它照样全绿。不拿「校验全绿」当「内容还准」；这半靠评审时人读。

### 与代码冲突

`wiki/`、`README.md`、`MIGRATION.md` 与代码冲突时以代码为准，然后回来改对应页；改代码时顺手核对锚点指向的页是否还成立。

### 本期有意悬空的三处要求，别顺手改

`skills/dev/dev-dispatch-contract/SKILL.md`（「Wiki 维护」「Wiki 检索关键词」）与 `src/roles/dev/persona/LEADER.md`（Leader 白名单的「维护 Wiki」）里的三处要求本期不落地到角色包：不动 preset、Skill、人设、派发卡片模板与交付门禁。它们仍然悬空，是有意的；顺手改会撞 AC12 的差异比对。
