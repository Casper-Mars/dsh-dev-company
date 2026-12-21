# 模块：宿主接线（wiring）
这页回答：整条工单链路在宿主里怎么装起来，为什么只有一份实例，配置错了会怎样

## 回答什么

- 谁把 runtime / 调度器 / 审核决定器 / 卡片轮询器 / Typert 服务装起来，各装几个
- 五个派发触发钩子分别接在哪，tick 与卡片轮询的定时器怎么挂
- `dev-domain` 的配置长什么样、默认值在哪、写错了会怎样
- 为什么「一次性构造守卫」在接线层而不在 `createWorkitemRuntime`
- 一条命令跑全部门禁是哪个、集成用例在哪里

## 结论

- **装配入口只有一处**：`src/host.ts` 的 `apply(ctx, config)` 先装权限切换（老职责），再调 `wireDevCompany(ctx, config, logger)` → `createDevCompanyWiring`（`src/wiring.ts`）。整 Host 只建**一个**：`createWorkitemRuntime`（写队列 + lease）、`createSessionDispatcher`（单飞派发链）、`createReviewDecider`（Web 收件箱与飞书卡片共用一份 `decide`）、`createReviewCardPoller` + `createCardActionHandler` + `createCardActionConnection`（只在 `im.enabled=true` 时；长连接整 Host 一条，`dispose` 时 `stop()`）、`createDocImporter` + `createDocLinkResolver`（只在 `im.enabled=true` 且配了 `doc_folder_token` 时，注入 poller 的 `resolveLinks`）、`DevCompanyRemoteService`（`ctx.plugin(...)` 挂上去的 Typert Remote 服务，十六个 `@Remote` 方法）、`createLocalFileService`（`filesDir`）。这些实例挂在 `ctx.devCompany`（`DevCompanyStack`）上，自测 / 运维拿它当入口（`tick()` / `pollCards()` / `settle()` / `dispose()`）。
- **注入面**：`leaseTtlMs` / `maxAttempts` / `rolePreset` / `filesDir` / `storePath` 来自配置；`isSessionLive` 是 `createSessionLiveProbe({ agents, rolePreset })`（`agents.get(<project>--<preset>)` 命中即 live）；`ensureSession` 的依赖（`agents` / `sessionPersistence` / `agentPresets` / `agentDefaultModel`）**每次调用按当前 ctx 探**（服务可能晚于本插件就绪），`cwd` 是工作区根。宿主服务全是 `peekService`（不吃 inject），缺了只降级 + warn。
- **工作区根要等 `workspaceRegistry` 就绪（激活顺序竞态，dev09 返工修）**：`dsh-workspace` 的 init 是异步的，而 `dev-domain` 只 inject `agents`——激活时直接读会拿到未初始化实例，异常被吞掉就**静默**回落进程目录，`store_path` / `files_dir` / 新会话 cwd 三处落点随激活顺序漂移。现在 `resolveWorkspaceRoot` 是 async：显式 `workspace_root` 直接用；否则先看**已激活**（strict `ctx.get(name, true)`）的 `workspaceRegistry`，没就绪就 `ctx.inject(['workspaceRegistry'], ...)` 等它（**不写进** `dev-domain` 的 `inject`——缺这个服务的 profile 也要能接线、权限切换照常；预算 `WORKSPACE_WAIT_MS` 2s），再取会话数最多的那个工作区（`sessionIds.length` 最大）。等不到 / `list()` 抛错 / 列表为空 / 全是 0 会话 → **warn 一行带探测结果**（服务在不在、list 结果、异常原文）并回落 `process.cwd()`。代价写在明处：**缺 `workspaceRegistry` 的 profile 启动时会多等 2s 才建栈**（`WORKSPACE_WAIT_MS`，只 warn、权限切换不受影响——那半段是同步装的）；等完（不管等到没等到）那个注入 fiber 立刻 `dispose`，不留常驻监听（`tests/integration/workspace-root.spec.ts` 钉着 `ctx.registry` 回到调用前的样子）。`wireDevCompany` 因此是 async 的：**先按 `workspace_root`（或进程目录）验一遍配置**（配置错当场报，不该先去等两秒），验过才等工作区根、再按真实根解析相对路径。
- **五个触发钩子接在哪（方案 §2.3）**：`onWorkitemCreated` ← 写操作落库后返回的 `queued` 工单（`workitem_create` / `runWrite` 的结果判形，**Web 数据通道用自己的工具实例**，所以拦截点在 runtime 门面而不是工具上）；`onDependencyResolved` ← 工单落 `done` / `cancelled` 之后 + 审核通过（`wake.onDependencyResolved`）；`onReviewRejected` ← 审核打回（`wake.onReviewRejected`）；`onHostStartup` ← 接线末尾打一次（回收上一进程遗留 `working`）；`onTick` ← **一个** `setInterval`（`tick_interval`，缺省 30s）。卡片轮询另挂**一个** `setInterval`（`im.poll_interval`），`im.enabled=false` 时一个定时器都不挂。定时器都 `unref`，拆卸时 `clearInterval`。
- **触发合并（`dispatch.ts` 留给接线层的那件事）**：在飞的一轮没结束时，新的触发只留**一条**待跑（`pending`），轮次结束再补跑——`setInterval` 与连续写操作不会把单飞链堆成长队。`settle()` 是 fire-and-forget 之后的对账点（自测与验收用它对齐时序）。
- **唤醒的 3 秒预算**：`decide` 会 await 唤醒钩子（见 `modules/review`），接线层给的钩子是「等这次派发轮，最多 `WAKE_TIMEOUT_MS`（3s），超时 warn 一行就返回」，钩子失败只 warn（决定已落库，重试只会撞 `invalid_transition`）——飞书回调不会被一轮慢派发挂住。
- **一次性构造守卫在接线层**：`activeWiring()` 非空时 `createDevCompanyWiring` 只 warn 并返回 `undefined`。为什么**不**塞进 `createWorkitemRuntime`：那条单测会刻意在同一个 `db` 对象上建两个 runtime（重启用例还换连接打开同一路径），构造处判会误伤；接线层才是「整 Host 一个实例」的落点。拆卸（`dispose`）会把守卫清掉，所以「同一库上再起一套」= Host 重启的重启恢复路径。
- **六个 `workitem_*` 工具挂到 agent 工具面（dev09 返工补）**：`src/tools/agent-tools.ts` 建 `workitem_create / list / get / update / submit / cancel` 六条工具定义，接线层用**同一个 `triggeredRuntime`** 把它们 `ctx.tools.register(...)`（`dispose` 时逆序反注册）。为什么必须做：派发文本只放工单事实、persona 与 Skill 里也没有工具名——不注册 agent 就交不了活，工单会停在 `working` 一直续租（回收分支轮不到，也不报警）。三条口径：**execute 只走 runtime**（写 = 异步方法排串行队列，读 = 同步透传；不直调 `src/tools/workitem-tools.ts` 的同步原语绕队列）；**入参校验只有一份**（`parameters` 只声明 JSON Schema 给模型看，领域校验仍在工具层，`WorkitemError` 折成 `[<code>] <message>（字段 <field>）` 的可读 Error）；**`from` 取调用方**（agent 建工单是 `agent:<会话 id>`，经 AsyncLocalStorage 传给 runtime 的 `from` 解析器，没有身份时回落 `human:web`）。`ctx.tools` 缺失（profile 没装 dsh-tools）只 warn 一行并把 `registeredTools` 记空，不阻断接线。**工具定义不 import `@deepseek-ai/dsh-tools` 的 `defineTool`**：那份类型会把 `@deepseek-ai/dsh-session` 的 `TypertResourceMap` 声明拉进 Host 类型图，官方 Typert 生成器分析 Host face 时直接失败；工具定义本来就只是结构化对象（`{ name, description, parameters, output: { schema, render }, execute }`），这里手工写全，形状与 `defineTool` 编出来的一致。
- **配置**：`cordis.patch.yml` 的 `dev-domain.config`，schema 与解析**只在** `src/config.ts`（`parseDevCompanyConfig`）：`rolePreset`（默认 cto/pm/uiux/dev → cto/pm/uiux/dev-leader）、`lease_ttl`（默认 60s，上界与 runtime 的 `MAX_LEASE_TTL_MS` 同源）、`max_attempts`（默认 3）、`files_dir`（默认 `.dev-company/files`）、`store_path`（默认 `.dev-company/dev-company.sqlite`，允许 `:memory:`）、`tick_interval`（默认 30s）、`workspace_root`（缺省走探测）、`im` 七字段（`enabled` / `app_id` / `app_secret` / `allowed_chat_ids` / `poll_interval` / `max_cards` / `doc_folder_token`，默认关闭）。时长**只收带单位的字符串**（`ms` / `s` / `m` / `h`）：裸数字（`lease_ttl: 60`）与无单位串一律拒（读不出是毫秒还是秒，按毫秒放过会变成 60ms → 回收风暴 → attempt 猛涨 → 提前落 failed 且没有报错），报错写「必须带单位，例如 "60s"」。**写错不静默也不崩**：`DevCompanyConfigError` 逐条列出「字段：哪里不对（收到什么）」，`wireDevCompany` 接住后 warn 一行、WorkItem 接线不启用，宿主照常启动、权限切换照常。未知配置键、`im.enabled=true` 却缺凭据 / 群列表、`im.app_id` 形状不对（`cli_` + 16 位十六进制，与 SDK 长连接校验同一正则；SDK 对不合形状的 app_id 只打日志不抛错，配置层先拦）都是错误；`app_secret` 报错**只报类型不回显值**，整段 `config` 不是对象时也只报类型。相对路径走 `node:path` 的 `resolve`（`..` 段被归一化掉，不会原样带进落盘路径）。
- **飞书出站 / 入站 / 文档导入（全部走官方 SDK）**：三处 SDK 用法共用一份注入面 `LarkSdkLike`（`src/im/lark-sdk.ts`，只在 `loadLarkSdk()` 里 `await import('@larksuiteoapi/node-sdk')` 懒加载——`im.enabled=false` 的宿主不加载；接线层 `larkSdk` 可注入，单测用 `tests/im-fake-sdk.ts` 的假 SDK）。出站 `src/im/feishu.ts` 的 `createFeishuMessenger`：SDK `Client` 的 `im.v1.message.create` / `im.v1.message.patch` 两个动作，**每次调用自带超时**（缺省 10s：适配层给 axios 配 `timeout` + 调用侧 `withDeadline`），`tenant_access_token` 由 SDK 缓存。入站走**长连接**（`src/im/ws.ts` 的 `createCardActionConnection`：SDK 的 `WSClient` + `EventDispatcher`，只订阅 `card.action.trigger`；只要 `app_id` / `app_secret`，不需要 verification token / encrypt key，也不占宿主 web 路由）：`im.enabled=true` 时建**一条**并 `start()`（在栈建好后 fire-and-forget），`dispose` 时 `stop()`；`start()` **永不 reject**（SDK 加载 / 启动失败只 warn，轮询发卡、回调处理器、Web 收件箱都照常）。文档导入：配了 `doc_folder_token` 才建 `createDocImporter` + `createDocLinkResolver` 并注入 poller 的 `resolveLinks`——每份 outputs 材料读 `files` 的本地 markdown → SDK `drive.v1.media.uploadAll` → `importTask.create`（`point.mount_key = doc_folder_token`）→ `importTask.get` 轮询拿 url，**同一材料最多 2 次**（读 / 导入失败都计次；第 3 次不再请求，成功过返回缓存 url、没成功过回退文件名）；**导入不在发卡关键路径上**：`resolveLinks` 同步回退文件名并在后台触发导入（不 await、同一材料 in-flight 去重），完成后下一轮指纹（含链接 url）变化 → patch 原卡补链接；缺 `doc_folder_token` 只 warn 一行（可读） → `resolveLinks` 不注入、poller 缺省降级成文件名；栈上留 `imDocLinks`（`waitForImports()` 对账点）。`cardActionHandler` 同时挂在 `ctx.devCompany.cardActionHandler` 上。
- **验证入口**：`pnpm verify`（`scripts/verify.mjs`）一条命令跑六段门禁 generate:typert → typecheck → test → build → verify:install → lint:wiki，任一段非 0 就停并打结果清单（每段退出码 + 判据）。跨卡集成用例在 `tests/integration/`：双 preset 完整链路、飞书回调 mock、租约回收与重启恢复、改 `rolePreset` 后派发跟着变；另有 `tests/config.spec.ts`（配置 schema / 默认值 / patch 那份配置）与 `tests/im-feishu.spec.ts`（客户端超时与错误）。宿主服务是假实现（`tests/integration/harness.ts`），**不连真飞书、不连真网络、不用真 app_secret**。
- **dev09 的遗留已销（下一卡补齐，方案 §5.2 的遗留登记与 §七 同步）**：原「飞书 Webhook 路由接线」改为**长连接回调**（`src/im/ws.ts`，不占宿主 web 路由，`ctx.webServer.register` 那条路不再用）；**文档导入**已落（`src/im/importer.ts` + `src/im/doc-links.ts`，`doc_folder_token` / 每材料最多 2 次 / 失败回退文件名）。六个 `workitem_*` 工具面已在返工时补上（见上）。

## 锚点

- `src/wiring.ts#createDevCompanyWiring` — 整条链路的装配入口：一个 runtime / 调度器 / 审核决定器 / 轮询器 / Typert 服务，含触发合并与定时器
- `src/wiring.ts#DevCompanyStack` — 挂在 `ctx.devCompany` 上的栈：实例（含 `imConnection` 长连接、`imDocLinks` 文档链接解析器）+ `tick` / `pollCards` / `settle` / `dispose`
- `src/wiring.ts#wireDevCompany` — `host.ts` 调的那条：配置错误只 warn，不抛给宿主
- `src/wiring.ts#activeWiring` — 一次性构造守卫的可判定出口（第二次建栈返回 `undefined`）
- `src/wiring.ts#WAKE_TIMEOUT_MS` — 唤醒钩子的 3 秒预算
- `src/wiring.ts#resolveWorkspaceRoot` — 工作区根解析（async）：配置 → 等 `workspaceRegistry` 就绪（`ctx.inject`，预算 `WORKSPACE_WAIT_MS`）→ 回落进程目录并 warn 带探测结果
- `src/wiring.ts#WORKSPACE_WAIT_MS` — 等 `workspaceRegistry` 的预算（2s）
- `src/wiring.ts#DevCompanyStack` 的 `registeredTools` — 已注册到 `ctx.tools` 的工单工具名（`ctx.tools` 缺失时为空）
- `src/tools/agent-tools.ts#createWorkitemToolDefinitions` — 六个 `workitem_*` agent 工具定义（execute 只走 runtime，错误形状可读，`from` 取调用方）
- `src/tools/agent-tools.ts#WORKITEM_TOOL_NAMES` — 六工具名清单（注册与断言共用）
- `src/tools/agent-tools.ts#currentToolActor` — 调用方身份出口（接线层接给 runtime 的 `from` 解析器）
- `src/tools/agent-tools.ts#requireArgsObject` — 参数根必须是普通对象（非对象报 `[invalid_argument]…（字段 args）`，不撞裸 TypeError）
- `src/tools/agent-tools.ts#throwIfAborted` — 观察 `exec.signal`（已取消就不进 runtime；dsh-tools 契约要求 observe / forward）
- `tests/integration/agent-tools.spec.ts` — 文件级：六工具已注册、execute 打到同一个 runtime、错误形状可读、`ctx.tools` 缺失只 warn
- `tests/integration/workspace-root.spec.ts` — 文件级：workspaceRegistry 晚到 / 缺失 / list 抛错 / 列表为空四种情形的根解析与 warn
- `src/wiring.ts#DEV_COMPANY_STACK_KEY` — 接线栈的服务名（`devCompany`），与数据通道的 `DEV_COMPANY_REMOTE_KEY` 区分开
- `src/config.ts#parseDevCompanyConfig` — 配置唯一的归一化出口：默认值 + 字段校验 + 相对路径按工作区根 resolve
- `src/config.ts#DevCompanyConfigError` — 可读错误的形状：`problems` 逐条列「字段：哪里不对（收到什么）」
- `src/config.ts#DEFAULT_LEASE_TTL_MS` — 默认 60s（与方案 §5.2 同值）
- `src/config.ts#parseDurationMs` — 时长只认带单位的字符串（裸数字与无单位串一律拒）
- `src/config.ts#receivedType` — 凭据与整段 config 报错时只报类型不回显值
- `src/im/feishu.ts#createFeishuMessenger` — 飞书出站客户端：走官方 SDK `Client` 的 `im.v1.message.create` / `patch`，每次调用自带超时
- `src/im/lark-sdk.ts#LarkSdkLike` — 官方 SDK 的唯一注入面（Client / EventDispatcher / WSClient；`im.enabled=false` 不加载）
- `src/im/lark-sdk.ts#loadLarkSdk` — 懒加载 `@larksuiteoapi/node-sdk` 的唯一入口（含 axios timeout 包装）
- `src/host.ts#apply` — 宿主插件入口：权限切换（同步） + `wireDevCompany`（async）；配置错也不让宿主启动失败
- `src/host.ts#installStack` — 把栈挂到 ctx；**挂不上就自己 dispose**（插件 fiber 在那 ≤2s 窗口里被卸载时 `ctx.provide` 抛 `INACTIVE_EFFECT`，否则库连接 / 工具注册 / 定时器 / 守卫都会漏）
- `tests/integration/install-stack.spec.ts` — 文件级：`installStack` 抛错时自行拆卸（库关闭、工具注册回滚、守卫清空）
- `src/runtime/workitem-runtime.ts#WorkitemRuntimeDeps` — `leaseTtlMs` / `maxAttempts` / `isSessionLive` 三处从配置注入（构造处不含一次性守卫）
- `cordis.patch.yml#insert[id=dev-domain].config` — 包内自带的配置（rolePreset / lease_ttl / max_attempts / files_dir / store_path / tick_interval / im）
- `scripts/verify.mjs#VERIFY_STEPS` — 六段门禁的顺序与判据（`pnpm verify`）
- `package.json#scripts.verify` — `pnpm verify` 的真身
- `tests/integration/harness.ts#bootHost` — 集成用例怎么起真的宿主插件（真 Cordis Context + 假宿主服务）
- `tests/integration/dispatch-chain.spec.ts` — 文件级：双 preset 完整链路（建工单 → 派发 → 提交 → 审核 → 唤醒）
- `tests/integration/feishu-callback.spec.ts` — 文件级：飞书回调 mock（`decided_by = human:feishu:<open_id>` → gate_decisions → 唤醒）
- `src/im/ws.ts#createCardActionConnection` — 长连接回调入口（只订阅 card.action.trigger，start 永不 reject，dispose 时 stop）
- `src/im/doc-links.ts#createDocLinkResolver` — 文档导入的 `resolveLinks` 注入点（每材料最多 2 次 / 失败回退文件名 / 后台导入不阻塞发卡，返回 `DocLinkResolver`）
- `src/im/doc-links.ts#DocLinkResolver` — 链接解析器门面（`resolveLinks` 同步返回 + `waitForImports()` / `pendingImports()` 对账点；接线栈的 `imDocLinks`）
- `src/config.ts#FEISHU_APP_ID_PATTERN` — `im.app_id` 形状校验（cli_ + 16 位十六进制，与 SDK 长连接同一正则）
- `tests/integration/feishu-ws.spec.ts` — 文件级：长连接启停与失败只 warn、回调 → 审核决定 → toast、文档导入后台跑 → 下一轮 patch 补链接、卡住的导入不阻塞同轮发卡 / 关单、每材料 2 次与回退
- `tests/integration/lease-recovery.spec.ts` — 文件级：`lease_ttl` 回收、`max_attempts` 到上限落 failed、Host 重启回收
- `tests/integration/role-preset-change.spec.ts` — 文件级：改 `rolePreset` 后 preset 与会话号跟着变；没配的角色不派发
- `tests/config.spec.ts#problemsOf` — 配置默认值与可读校验错误的机检落点
- `tests/im-feishu.spec.ts` — 文件级：出站经 SDK `im.v1.message.create` / `patch`、错误翻可读错、超时、客户端建不起来重试
- `tests/im-fake-sdk.ts#createFakeLarkSdk` — 假 SDK（假 Client + 假长连接）：单测不连真飞书、不用真实 app_secret
- `tests/im-lark-sdk.spec.ts#fakeHttp` — 真 SDK + 假传输层：请求形状（发卡 / patch / 上传 / 建任务 / 查结果）与 axios `timeout`
- `README.md` — 对外说明：配置段（键清单与默认值）与 `pnpm verify` 那条验证入口都在这里
