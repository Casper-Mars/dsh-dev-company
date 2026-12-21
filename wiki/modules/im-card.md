# 模块：飞书验收卡片（im）
这页回答：验收卡片怎么从轮询到关单、指纹和补丁怎么判、轮询为什么单飞、回调为什么永远只回 toast，以及飞书客户端与配置为什么全部依赖注入

## 回答什么

- `src/im/` 九个文件各自管什么
- 一轮轮询的顺序：候选窗口、一工单一卡、指纹、patch / send、关单，以及并发的 `tick` 怎么处理
- 卡片长什么样（头部 / 正文 / 附件 / 表单 / 底部）与终态卡片
- 回调怎么把一次点击变成审核决定，失败为什么只翻 toast，重复点击怎么幂等
- 回调为什么走长连接（`WSClient` + `EventDispatcher` 只订阅 `card.action.trigger`）、连接的启停与失败口径
- 文档导入怎么走（上传 markdown → 建导入任务 → 等结果）、为什么每材料最多 2 次、失败为什么回退文件名、为什么导入不在发卡关键路径上（后台导入 + 下一轮指纹补链接）、缓存容量与单文件上限口径
- 读层失败与单张失败的分界；Leader 追认（2026-12-20）后的口径写回方案哪几节（本页只留结论）

## 结论

- **九个文件、一件事一段**：`card.ts` 是纯渲染（不读库、不发请求、不取时钟，同输入同 JSON）；`poller.ts` 是轮询一圈 `tick()`；`callback.ts` 是卡片回调处理器；`types.ts` 是注入用的形状（`ImCardMessenger` / `ImCardAction` / `ImCardConfig`）；`lark-sdk.ts` 是**官方 SDK 的唯一适配层**（`Client` 供出站与导入、`WSClient` + `EventDispatcher` 供入站；只在 `loadLarkSdk()` 里 `await import('@larksuiteoapi/node-sdk')` 懒加载，其余文件只 `import type`）；`feishu.ts` 是出站客户端（SDK `Client` 的 `im.v1.message.create` / `im.v1.message.patch`，自带超时）；`ws.ts` 是回调入站的长连接（SDK 的 `WSClient` + `EventDispatcher`，只订阅 `card.action.trigger`）；`importer.ts` 是文档导入客户端（SDK `Client` 的 `drive.v1.media.uploadAll` → `importTask.create` → `importTask.get` 轮询）；`doc-links.ts` 是产物链接解析（`resolveLinks` 注入点：每材料最多 2 次、失败回退文件名、**导入在后台跑不阻塞发卡**、下一轮指纹补链接）。**飞书 SDK、配置、时钟、产物链接解析、项目名解析全部从外面注入**（`sdk` 一份注入面管三处 / `resolveLinks` / `resolveProjectName`），本目录不直接查表读项目、不自己拼 HTTP；`im.enabled=false` 的宿主不加载 SDK，单测用 fake（`tests/im-fake-sdk.ts` 的假 SDK / 假 Client，另有一条真 SDK + 假传输层的适配层用例 `tests/im-lark-sdk.spec.ts`）。
- **轮询单飞**（`ReviewCardPoller`）：同一 poller 实例同一时间只跑一轮；上一轮没结束时并发进入的 `tick` 直接 warn 并返回空结果（**不排队**，排队会让慢轮次堆积），`finally` 释放锁，轮内抛错不会把锁挂死。**接线层不叠加定时器**。`maxCards` 非正整数在构造期报 `WorkitemError('invalid_argument', field='max_cards')`（不抛裸 `RangeError`）。
- **轮询一圈**（`createReviewCardPoller` 的 `tick`）：候选 = `runtime.workitem_list({ state: 'in_review' })` 过滤 `requires_review=true`，按 FIFO 取前 `maxCards` 条；窗口内已有卡且指纹不变时，窗口外的候选要等前面的离开窗口（饿死与平台原实现同窗口口径，不另做分页）。没有 `allowedChatIds` 时警告并空跑。一工单一卡：`im_card` 主键是 `workitem_id`，未关单（`closed_at IS NULL`）的投影按工单查。
- **指纹驱动更新**：`reviewCardFingerprint` = 工单 id / 状态 / 是否人审 / 标题 / 项目名 / `updated_at` / 上次打回原因 / `finished_at` / 产物清单 / 链接（含 URL）的 sha256 前 32 位，**不含年龄**（`已等待 X` 每轮都会漂，纳入就会每轮 patch）。指纹没变 → 既不 send 也不 patch（结果记在 `unchanged`）；变了且已有未关单的卡 → `patchCard` 原 message_id 并记新指纹 / `rendered_at`；没有卡 → `sendCard` 后 upsert 投影（message_id / chat_id / fingerprint / sent_at / rendered_at，version 恒写 0）。重新提交后旧投影已 `closed_at`，`upsert` 会换掉 message_id 并清 `closed_at`——旧 message_id 的回调从此查不到卡片。
- **关单**：每轮在候选处理之后遍历所有未关单的投影，按**工单自己的状态**判（不看本轮候选窗口）：不是「`in_review` 且 `requires_review=true`」就把卡片 patch 成终态（灰头、去表单、正文「处理结果：已处理」+ 链接），再写 `closed_at`。查不到工单（理论上外键拦住了）→ warn 并**保留卡片**，下一轮再问（宁可留着也不误关）。`requires_review=false` 的工单提交即 `done`，永远不进候选、不产生卡片。
- **卡片布局**（`renderReviewCard` / `renderClosedCard`，与原生审核卡片同口径）：未关单蓝色头；标题是工单标题（**不显示 id**，空标题退回项目名 / 卡类型）；副标题 `<项目名> · 交付验收`；正文 `已等待 X · 提交`，有上次打回带 `上次打回：…`（截 80 字；工单 `reason` 是系统失败原因 `lease_expired` / `dispatch_failed` 时标签换成「上次失败」），产物按传入顺序一行一个（`N. 标题` 降级为文件名，有链接写 `N. [标题](url)`，标题做 markdown 转义并折叠换行）；表单 `gate_form`：`reason` 输入框（placeholder「打回理由（通过可留空）」）+「验收通过」primary /「打回」danger 两个 submit 按钮（按钮 name 是 `approve` / `reject`）；底部灰色小字 `工单 <id>`。终态卡片：灰色头、去表单、正文 `处理结果：已处理` + 链接。渲染完自检组件 name 非空且唯一（防飞书 200530）与整卡 ≤ 30KB（`REVIEW_CARD_MAX_BYTES`），超了抛 `ImCardError`。
- **回调**（`createCardActionHandler`，入站见下条「长连接」）：校验群白名单 → 校验按钮 → 按 `message_id` 在 `im_card` 找工单 → 调**同一份** `decide`（`src/runtime/review.ts`，`decided_by = human:feishu:<open_id>`）→ 翻 toast。表单值是不可信输入（`ImCardAction.form` 值是 `unknown`），**原样**交给 `decide` 的 reason 校验，不在回调里吞成空串。回调**永不抛错**：未授权群「无权操作这张卡片」、未知按钮「未知的操作」、找不到卡 / 缺 open_id「该卡片已失效，请回 Web 查看」、打回缺 reason「打回必须填写理由」、通过路径 reason 非字符串按参数错误原文提示、工单已不在 `in_review`「该事项已处理，无需重复操作」、其余 error「平台暂时不可用，请稍后重试」。**幂等不靠动作日志表**（store 只有 `im_card` / `gate_decisions`）：重复点击撞审核决定的状态门，不会多写决定、不会重复唤醒；唤醒仍由 decide 里的注入钩子触发。
- **长连接回调**（`createCardActionConnection`，`src/im/ws.ts`）：`@larksuiteoapi/node-sdk` 的 `WSClient` + `EventDispatcher`，**只注册 `card.action.trigger`**；只要 `app_id` / `app_secret`，不要 verification token / encrypt key，也不占宿主 web 路由（因此不用 `ctx.webServer.register`）。载荷映射（`cardActionFromEvent`，只读不抛）：`operator.open_id` → openId、`context.open_message_id` → messageId、`context.open_chat_id` → chatId、`action.name` → action、`action.form_value` → form（**值原样透传**，由 `decide` 的 reason 校验去拒）；`EventDispatcher` 摊平后的载荷与 `{ schema, header, event }` 原始载荷两种都认。回调响应 `{ toast: { type, content } }`（不带 `card`——改卡仍由轮询 patch，重复点击靠状态门）。`start()` **幂等且永不 reject**：SDK 经 `src/im/lark-sdk.ts` 懒加载 / 构造 / 启动抛错都 warn 一行，不阻断宿主；**「已启动」的 info 只在 `onReady`（首次握手成功）时打**——SDK 的 `start()` 不等连上就返回、对不合形状的 `app_id` 只打日志不抛错，提前报「已启动」是假信号；`im.app_id` 的形状（`cli_` + 16 位十六进制，与 SDK 长连接校验同一正则）在配置层先拦（`src/config.ts` 的 `FEISHU_APP_ID_PATTERN`）；首连也带超时（`timeoutMs` 传进 `createWsClient`：适配层给 `httpInstance` 配 axios `timeout` 并传 `handshakeTimeoutMs`）；`stop()` 幂等，`start` 期间被 stop 会立刻关掉建好的连接；`autoReconnect: true`（断线重连归 SDK，`onReady` / `onReconnecting` / `onReconnected` / `onError` 转进接线层日志，SDK 自己的 logger 只留 error / warn 转 warn）。缺 `app_id` / `app_secret` 构造期抛 `ImConnectionError`（接线层接住只 warn）。
- **文档导入**（`createDocImporter` + `createDocLinkResolver`）：三步一次做完——上传 markdown（`file_name=<标题>.md` / `parent_type=ccm_import_open` / `size` / `extra={"obj_type":"docx","file_extension":"md"}` + `file`）→ 建导入任务（`point.mount_key = doc_folder_token`）→ 轮询 `job_status`（0 完成给 `url` / 1 失败 / 其余继续等，缺省 1.5s 一次、45s 上限）。每份 outputs 材料经 `files.read` 读本地 markdown 再导，`resolveLinks` 出参形状**不变**（`{ title, url }`，`url: ''` 回退文件名）。**同一材料最多 2 次**（缓存键 `<workitem_id>:<output_id>`）：成功一次后永远复用缓存 url；读文件失败与导入失败都计一次，到 2 次后**不再请求**，成功过返回缓存 url、没成功过回退文件名。**导入不在发卡关键路径上**（**Leader 裁定，2026-12-21**）：`resolveLinks` 同步返回、绝不 await 导入——有缓存直接回（成功 url / 失败文件名）；无缓存且工单还在 `in_review` 就**触发后台导入**（同一材料 in-flight 去重）并**本轮先回退文件名**；后台完成后写缓存 → **下一轮**指纹里的链接 url 变了 → poller patch 原卡补链接（不重发）；工单离审 / 关单后不再触发新导入（成功缓存仍给链接，终态卡带上）；**导入期间关单 → 终态卡按文件名关单，后台成功后不再回写**（已关单的卡不再进 patch 集，缓存留给日后重新进审的新卡）；后台错误只 warn（不产生未处理拒绝）；`waitForImports()` 是自测 / 验收对账点。**容量口径**：缓存进程内内存（随接线栈销毁、不落库，Host 重启后重新计次），LRU 上限 `DOC_LINK_CACHE_MAX_ENTRIES`（500 条，超了淘汰最久未用；被淘汰材料下次重新计次）。**单文件上限** `DEFAULT_DOC_IMPORT_MAX_BYTES`（20MB，平台 `upload_all` 上限）：上传前按字节数判、超了抛可读错（不把整份读进内存再等平台拒）。缺 `doc_folder_token` 构造期抛可读错（文案写明「卡片产物链接回退文件名」），接线层只 warn、`resolveLinks` 不注入 → poller 缺省把 outputs 降级成文件名。导入走官方 SDK 的 `Client`（`drive.v1.media.uploadAll` / `importTask.create` / `importTask.get`，不手写 HTTP）；`tenant_access_token` 由 SDK 自管（按 appId 走 SDK 缓存，出站与导入共用一份，代码里没有手写 token 请求）；每次调用自带超时（`timeoutMs` 缺省 10s：适配层给 axios 配 `timeout`（真中止），调用侧再用 `createLarkCall` / `withDeadline` 兜一层可读超时——出站与导入共用 `lark-sdk.ts` 的这份判定，错误类由各自注入）。
- **失败分两层**：**读层失败**（`workitem_list` / `workitem_get` 非 not_found / `listImCards` / 项目名解析 / 数据库异常）整轮放弃、`tick` reject，由接线层告警与下一轮重试（读不准就别继续发 / 关卡）；**单张失败**（链接解析 / 渲染 / 发卡 / patch / 关单）只影响那一张：warn 并记 `skipped`，那张下一轮再试，旧卡保持原样，不打断同轮其它卡。产物链接由 `resolveLinks` 注入，缺省把 outputs 降级成文件名（url 为空）。
- **Leader 追认已写回方案**（2026-12-20，非人工拍板）：指纹、候选窗口、单飞与失败分层、回调幂等与提示、投影 version 与终态文案（含「上次失败」标签）——完整条目在 `docs/tech-design-workitem-v1.6.md` §5.1 / §3 / §5.3，本页只留结论。事实源在 `src/im/`、`src/store/im-card-rows.ts` 与 `tests/im-card.spec.ts`。
- **接线（dev09 落、下一卡补齐入站与文档导入，见 `modules/wiring`）**：`im.enabled=true` 时接线层建 `createReviewCardPoller`（`config` = `allowedChatIds` + `maxCards`、`resolveProjectName` 注入读项目表）、`createCardActionHandler`（`decide` 用同一份）与**一条**长连接 `createCardActionConnection`（`start()` 在栈建好后 fire-and-forget，`dispose` 时 `stop()`；整 Host 一条，一次性构造守卫在接线层）；出站走 `src/im/feishu.ts` 的 `createFeishuMessenger`（官方 SDK `Client` 的 `im.v1.message.create` / `im.v1.message.patch` 两个动作，**每次调用自带超时**，`tenant_access_token` 由 SDK 缓存；SDK 经 `larkSdk` 一份注入面注入）。文档导入在接线层装配：配了 `doc_folder_token` 才建 `createDocImporter` + `createDocLinkResolver` 并注入 poller 的 `resolveLinks`（`resolveLinks` 同步返回，导入在后台跑；**不会把一轮 `tick` 拖在导入上**）；缺 `doc_folder_token` 只 warn 一行（可读），poller 用缺省的产物降级（文件名）。栈上同时留 `imDocLinks`（`DocLinkResolver`，自测 / 运维用 `waitForImports()` 等后台导入收尾）。卡片轮询只挂**一个** `setInterval`（`im.poll_interval`），`tick` 不叠加；`cardActionHandler` 同时挂在 `ctx.devCompany.cardActionHandler` 上。集成用例：`tests/integration/feishu-callback.spec.ts`（发卡 → 回调处理器 → gate_decisions → 唤醒）、`tests/integration/feishu-ws.spec.ts`（长连接装配 / 启停 / 失败只 warn、回调事件 → 审核决定 → toast、文档导入后台跑 → 下一轮 patch 补链接、卡住的导入不阻塞同轮发卡 / 关单、每材料 2 次与回退）。

## 锚点

- `src/im/poller.ts#createReviewCardPoller` — 轮询器构造入口：单飞、候选窗口、指纹、patch / send、关单
- `src/im/poller.ts#reviewCardFingerprint` — 卡片指纹算法（内容变了才 patch / 重发）
- `src/im/poller.ts#ReviewCardPoller` — 轮询门面：`tick()` 一圈（单飞语义）
- `src/im/poller.ts#ReviewCardPollResult` — 一圈结果：sent / patched / closed / unchanged / skipped
- `src/im/poller.ts#ProjectNameResolver` — 注入的项目显示名解析（im 不直接查表读项目）
- `src/im/card.ts#renderReviewCard` — 未关单卡片纯渲染（蓝头 + 表单 + 底部灰字 ID）
- `src/im/card.ts#renderClosedCard` — 终态卡片纯渲染（灰头、去表单、处理结果 + 链接）
- `src/im/card.ts#REVIEW_REASON_DEFAULT_LABEL` — reason 的缺省标签（上次打回；系统失败原因由轮询层改「上次失败」）
- `src/im/card.ts#REVIEW_CARD_MAX_BYTES` — 卡片 30KB 上限（渲染自检）
- `src/im/card.ts#ImCardError` — 渲染 / 自检失败（超限、组件 name 为空或重复）
- `src/im/callback.ts#createCardActionHandler` — 卡片回调处理器（转同一份 decide，失败只回 toast）
- `src/im/callback.ts#FEISHU_ACTOR_PREFIX` — 回调 decided_by 的身份前缀（`human:feishu:<open_id>`）
- `src/im/types.ts#ImCardMessenger` — 注入的出站卡片通道（发卡 / 改卡）
- `src/im/types.ts#ImCardAction` — 一次卡片回调的最小形状（form 值为不可信输入）
- `src/im/types.ts#ImCardConfig` — 注入的配置（allowedChatIds / maxCards）
- `src/im/feishu.ts#createFeishuMessenger` — 出站客户端（发卡 / patch，自带超时、token 缓存、传输层可注入）
- `wiki/modules/wiring.md` — 接线层：poller / 回调 / 出站客户端怎么建，定时器只挂一个
- `src/store/im-card-rows.ts#upsertImCard` — im_card 整行 upsert（重新提交后换 message_id、清 closed_at）
- `src/store/im-card-rows.ts#findImCardByMessageId` — 回调按 message_id 找工单
- `src/store/im-card-rows.ts#closeImCard` — 关单写 closed_at
- `src/runtime/review.ts#createReviewDecider` — 回调与 Web 收件箱共用的审核决定入口
- `wiki/modules/review.md` — 审核决定：状态门、gate_decisions、唤醒钩子
- `docs/tech-design-workitem-v1.6.md#5.1 卡片逻辑` — 方案 §5.1：卡片逻辑表与 Leader 追认
- `docs/tech-design-workitem-v1.6.md#5.3 人身份` — 方案 §5.3：decided_by 形态
- `src/im/ws.ts#createCardActionConnection` — 长连接回调入口：WSClient + EventDispatcher 只订阅 card.action.trigger，start 永不 reject、stop 幂等
- `src/im/ws.ts#cardActionFromEvent` — card.action.trigger 载荷 → ImCardAction 的字段映射（摊平 / 嵌套两种都认）
- `src/im/lark-sdk.ts#loadLarkSdk` — 官方 SDK 唯一适配层：懒加载 + 包成 `LarkSdkLike`（Client / EventDispatcher / WSClient，axios timeout 包装）
- `src/im/lark-sdk.ts#LarkSdkLike` — 三处 SDK 用法的注入面（`createClient` / `createEventDispatcher` / `createWsClient`；单测注入假 SDK，不连真飞书）
- `src/im/lark-sdk.ts#createLazyLarkClient` — 惰性建 SDK Client（同一实例一个；建不起来不缓存失败）
- `src/im/lark-sdk.ts#withDeadline` — 调用侧超时兜底（可读超时，不让慢调用挂住轮询）
- `src/im/lark-sdk.ts#createLarkCall` — 出站与导入共用的「带超时的 SDK 调用」（懒建客户端 / 超时 / 错误翻可读，错误类由调用方注入）
- `src/im/lark-sdk.ts#expectLarkOk` — SDK 响应信封判定（`code === 0`；失败细节交调用方错误工厂）
- `src/im/lark-sdk.ts#DEFAULT_FEISHU_TIMEOUT_MS` — 单次调用缺省超时（10s；出站 / 导入 / 长连接首连共用）
- `src/im/importer.ts#createDocImporter` — 文档导入客户端（SDK Client 的 `drive.v1.media.uploadAll` → `importTask.create` → `importTask.get`，每次调用自带超时）
- `src/im/importer.ts#DEFAULT_DOC_IMPORT_MAX_BYTES` — 单份文档上传上限（20MB，上传前按字节数判）
- `src/im/doc-links.ts#DocLinkResolver` — 产物链接解析器门面（`resolveLinks` 同步返回 + `waitForImports()` 对账）
- `src/im/doc-links.ts#DOC_LINK_CACHE_MAX_ENTRIES` — 链接缓存 LRU 上限（500 条，超了淘汰最久未用）
- `src/config.ts#FEISHU_APP_ID_PATTERN` — `im.app_id` 形状校验（cli_ + 16 位十六进制，与 SDK 长连接同一正则）
- `tests/im-lark-sdk.spec.ts` — 文件级：真 SDK + 假传输层——发卡 / patch / 上传 / 建任务 / 查结果的实际请求形状与 axios timeout
- `tests/im-fake-sdk.ts` — 文件级：假 SDK（假 Client + 假长连接），单测不连真飞书
- `src/im/importer.ts#FeishuImportError` — 文档导入的可读错误（缺 doc_folder_token 写明回退文件名）
- `src/im/doc-links.ts#createDocLinkResolver` — 产物链接解析（resolveLinks 注入点）：每材料最多 2 次、失败回退文件名
- `src/im/doc-links.ts#DOC_IMPORT_MAX_ATTEMPTS` — 同一材料最多导入 2 次
- `tests/im-card.spec.ts` — 文件级：渲染、轮询 / 单飞 / 指纹 / 补丁 / 关单、回调与幂等
- `tests/im-ws.spec.ts` — 文件级：载荷映射（含真实 EventDispatcher 摊平形状）、连接启停 / 幂等 / 失败只 warn
- `tests/im-feishu.spec.ts` — 文件级：出站走 SDK `im.v1.message.create` / `patch`、错误翻可读错、超时、客户端建不起来重试
- `tests/im-importer.spec.ts` — 文件级：三步导入走 SDK、超时 / 错误、Client 复用、每材料 2 次与回退文件名
- `tests/integration/feishu-ws.spec.ts` — 文件级：长连接装配与启停、回调 → 审核决定 → toast、文档导入后台跑 → 下一轮 patch 补链接、卡住的导入不阻塞同轮发卡 / 关单、每材料 2 次与回退
