# wiki 索引

代码知识层。回答三件事：改哪儿、别碰哪儿、为什么。事实源是代码；历史在 git log。

## 概念

| 页面 | 一句话 | 主锚点 |
|---|---|---|
| [role-and-preset](concepts/role-and-preset.md) | 四个角色、七个 preset 各是什么，谁能派给谁，默认哪个 | `cordis.patch.yml#insert[id=agent-preset-registry]` |
| [two-layer-model](concepts/two-layer-model.md) | 为什么人设只留路由、栈命令只住进栈 Skill | `tests/knowledge-layering.spec.ts#PERSONA_FORBIDDEN_COMMANDS` |
| [skill-anatomy](concepts/skill-anatomy.md) | 一条 Skill 长什么样：frontmatter 两字段、只读、什么时候读它 | `src/firmware.ts#parseFirmwareSkillMarkdown` |
| [dispatch-model](concepts/dispatch-model.md) | Leader 怎么派活：卡片字段、切分任务规则、preset 选择表、元操作与交付动作的界线 | `skills/dev/dev-dispatch-contract/SKILL.md#步骤` |
| [evidence-and-gates](concepts/evidence-and-gates.md) | 四类证据、证据分级、省略要留痕，评审与独立验收的分工 | `skills/dev/dev-quality-gate/SKILL.md#独立证据（默认不可省）` |
| [platform-independence](concepts/platform-independence.md) | 为什么卡片与 Skill 里不许出现平台工具名 | `package.json#peerDependencies` |
| [skills-cto](concepts/skills-cto.md) | CTO 的 12 条 Skill：每条干什么、什么时候读、边界在哪 | `skills/cto/cto-adr/SKILL.md` |
| [skills-pm](concepts/skills-pm.md) | PM 的 10 条 Skill：每条干什么、什么时候读、边界在哪 | `skills/pm/pm-prd/SKILL.md` |
| [skills-dev](concepts/skills-dev.md) | Dev 的 19 条 Skill：每条干什么、什么时候读、边界在哪 | `skills/dev/dev-dispatch-contract/SKILL.md` |
| [skills-uiux](concepts/skills-uiux.md) | UI/UX 的 7 条 Skill：每条干什么、什么时候读、边界在哪 | `skills/uiux/uiux-discovery/SKILL.md` |

## 模块

| 页面 | 一句话 | 主锚点 |
|---|---|---|
| [asset-assembly](modules/asset-assembly.md) | Skill 与人设从哪来、在哪儿注册、为什么只有一处来源 | `src/assets.ts#createAssetsPlugin` |
| [skill-loader](modules/skill-loader.md) | 一条 Skill 怎么被读出来，frontmatter 有哪些硬要求 | `src/firmware.ts#planFirmwareSkillRegistrations` |
| [host-plugin](modules/host-plugin.md) | 宿主插件做了什么：会话权限切换、默认 preset 的落点 | `src/host.ts#apply` |
| [patch-file](modules/patch-file.md) | 装配只有一处：单 insert、compaction 组、插件 id 唯一 | `cordis.patch.yml#insert` |
| [verify-scripts](modules/verify-scripts.md) | 五个既有脚本各校验什么、各拦哪类错 | `scripts/verify-install.mjs#verifyInstall` |
| [store](modules/store.md) | WorkItem 六张表、幂等迁移与 SQLite 连接为什么这么定 | `src/store/migrate.ts#migrate` |
| [workitem-model](modules/workitem-model.md) | WorkItem 状态机（含人承接提交的裁定）、实体校验、六个工具与唯一写入入口 | `src/domain/workitem.ts#WORKITEM_TRANSITIONS` |
| [product-project](modules/product-project.md) | 产品 / 项目的字段校验、seq_no 与 project_id 分配、关闭项目的边、关闭后拒建 WorkItem 与两个导出写入口 | `src/domain/product-project.ts#PROJECT_TRANSITIONS` |
| [runtime](modules/runtime.md) | WorkItem 单写者串行队列、认领 CAS、租约续租 / 过期回收 / 重启回收与 lease_lost 的边界 | `src/runtime/workitem-runtime.ts#createWorkitemRuntime` |
| [dispatch](modules/dispatch.md) | 调度器：候选筛选、一会话一条 working、会话确保（kit 三步）、派发失败回退与五种触发时机 | `src/runtime/dispatch.ts#createSessionDispatcher` |
| [review](modules/review.md) | 审核决定：一份 decide、gate_decisions 同事务落库、reason 必填与决定后的会话唤醒 | `src/runtime/review.ts#createReviewDecider` |
| [im-card](modules/im-card.md) | 飞书验收卡片：纯渲染、轮询 / 指纹 / 补丁 / 关单、回调转审核决定、长连接回调与文档导入 | `src/im/poller.ts#createReviewCardPoller` |
| [files](modules/files.md) | 文件本体落盘、名单点归一与越界拒绝，files.list / read / upload 与元数据配合 | `src/files/file-service.ts#normalizeFilePath` |
| [web-client](modules/web-client.md) | Web 管理面板：slot 挂载、五页与 hash 路由、四态与 15s 轮询、官方 Typert Remote 数据通道（Host @Remote 服务 + 生成产物 + Client $mount）与 lazy-CJS bundle（含 dev09 接线点） | `src/client/index.tsx#apply` |
| [wiring](modules/wiring.md) | 宿主侧接线：一个 runtime / 调度器 / 审核决定器 / 卡片轮询 / Typert 服务、五个触发钩子、`dev-domain` 配置与 `pnpm verify` 验证入口 | `src/wiring.ts#createDevCompanyWiring` |

## 运维

| 页面 | 一句话 | 主锚点 |
|---|---|---|
| [commands](ops/commands.md) | 命令表里每条命令拦什么，发布前跑哪几条 | `AGENTS.md#命令` |
| [install](ops/install.md) | 怎么装、依赖范围怎么声明、装完怎么确认真的生效 | `package.json#engines.dsh` |
| [publish](ops/publish.md) | 推 main 之后发生什么，发布内容清单里有什么 | `package.json#files` |
| [compat](ops/compat.md) | 兼容探测怎么跑：每日巡检、版本矩阵、不兼容时怎么冒出信号 | `package.json#scripts.compat` |
| [troubleshooting](ops/troubleshooting.md) | 装了没生效、Skill 没加载、断言红了，各先看什么 | `skills/dev/dev-environment/references/troubleshooting.md` |

## 陷阱

| 页面 | 一句话 | 主锚点 |
|---|---|---|
| [persona-budget](pitfalls/persona-budget.md) | 人设长度有硬上限，多一句就可能红 | `tests/knowledge-layering.spec.ts#prefixOf` |
| [patch-single-insert](pitfalls/patch-single-insert.md) | 装配只能有一个 insert，加插件要落在哪 | `tests/patch.spec.ts#INSERTS` |
| [skill-sync](pitfalls/skill-sync.md) | 新增或删除一条 Skill 要同步的几处，漏一处哪里红 | `scripts/verify-install.mjs#ROLE_SKILLS` |
| [build-paths](pitfalls/build-paths.md) | 源码态与编译态双路径的语义，改了资产怎么算生效 | `src/roles/dev/persona.ts#LEADER_PERSONA` |
| [test-fingerprints](pitfalls/test-fingerprints.md) | 改文案会让文本指纹断言变红：哪些字不能随手改 | `tests/persona-routing-fingerprints.ts#PERSONA_ROUTING_FINGERPRINTS` |
| [platform-coupling](pitfalls/platform-coupling.md) | 别把平台工具名、任务类型名与执行机制名写进卡片或 Skill | `skills/dev/dev-dispatch-contract/SKILL.md#禁止项` |

## 决策

| 页面 | 一句话 | 主锚点 |
|---|---|---|
| [decisions](decisions.md) | 已定决策的结论与代价：Skill 唯一来源、人设只留路由、装配一处、默认 preset、兼容声明一处、平台不依赖 | `AGENTS.md#规则` |

## 与历史的关系

本目录与代码冲突时以代码为准，然后回来改这里；不设日志文件，变更写在提交说明里。
