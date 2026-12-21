# 模块：飞书验收卡片（im）
这页回答：验收卡片怎么从轮询到关单、指纹和补丁怎么判、轮询为什么单飞、回调为什么永远只回 toast，以及飞书客户端与配置为什么全部依赖注入

## 回答什么

- `src/im/` 四个文件各自管什么
- 一轮轮询的顺序：候选窗口、一工单一卡、指纹、patch / send、关单，以及并发的 `tick` 怎么处理
- 卡片长什么样（头部 / 正文 / 附件 / 表单 / 底部）与终态卡片
- 回调怎么把一次点击变成审核决定，失败为什么只翻 toast，重复点击怎么幂等
- 读层失败与单张失败的分界；Leader 追认（2026-12-20）后的口径写回方案哪几节（本页只留结论）

## 结论

- **四个文件、一件事一段**：`card.ts` 是纯渲染（不读库、不发请求、不取时钟，同输入同 JSON）；`poller.ts` 是轮询一圈 `tick()`；`callback.ts` 是卡片回调处理器；`types.ts` 是注入用的形状（`ImCardMessenger` / `ImCardAction` / `ImCardConfig`）。**飞书客户端、配置、时钟、产物链接解析、项目名解析全部从外面注入**（`resolveLinks` / `resolveProjectName`），本目录不 import 飞书 SDK、不发任何网络请求、不直接查表读项目；单测用 fake。
- **轮询单飞**（`ReviewCardPoller`）：同一 poller 实例同一时间只跑一轮；上一轮没结束时并发进入的 `tick` 直接 warn 并返回空结果（**不排队**，排队会让慢轮次堆积），`finally` 释放锁，轮内抛错不会把锁挂死。**接线层不叠加定时器**。`maxCards` 非正整数在构造期报 `WorkitemError('invalid_argument', field='max_cards')`（不抛裸 `RangeError`）。
- **轮询一圈**（`createReviewCardPoller` 的 `tick`）：候选 = `runtime.workitem_list({ state: 'in_review' })` 过滤 `requires_review=true`，按 FIFO 取前 `maxCards` 条；窗口内已有卡且指纹不变时，窗口外的候选要等前面的离开窗口（饿死与平台原实现同窗口口径，不另做分页）。没有 `allowedChatIds` 时警告并空跑。一工单一卡：`im_card` 主键是 `workitem_id`，未关单（`closed_at IS NULL`）的投影按工单查。
- **指纹驱动更新**：`reviewCardFingerprint` = 工单 id / 状态 / 是否人审 / 标题 / 项目名 / `updated_at` / 上次打回原因 / `finished_at` / 产物清单 / 链接（含 URL）的 sha256 前 32 位，**不含年龄**（`已等待 X` 每轮都会漂，纳入就会每轮 patch）。指纹没变 → 既不 send 也不 patch（结果记在 `unchanged`）；变了且已有未关单的卡 → `patchCard` 原 message_id 并记新指纹 / `rendered_at`；没有卡 → `sendCard` 后 upsert 投影（message_id / chat_id / fingerprint / sent_at / rendered_at，version 恒写 0）。重新提交后旧投影已 `closed_at`，`upsert` 会换掉 message_id 并清 `closed_at`——旧 message_id 的回调从此查不到卡片。
- **关单**：每轮在候选处理之后遍历所有未关单的投影，按**工单自己的状态**判（不看本轮候选窗口）：不是「`in_review` 且 `requires_review=true`」就把卡片 patch 成终态（灰头、去表单、正文「处理结果：已处理」+ 链接），再写 `closed_at`。查不到工单（理论上外键拦住了）→ warn 并**保留卡片**，下一轮再问（宁可留着也不误关）。`requires_review=false` 的工单提交即 `done`，永远不进候选、不产生卡片。
- **卡片布局**（`renderReviewCard` / `renderClosedCard`，与原生审核卡片同口径）：未关单蓝色头；标题是工单标题（**不显示 id**，空标题退回项目名 / 卡类型）；副标题 `<项目名> · 交付验收`；正文 `已等待 X · 提交`，有上次打回带 `上次打回：…`（截 80 字；工单 `reason` 是系统失败原因 `lease_expired` / `dispatch_failed` 时标签换成「上次失败」），产物按传入顺序一行一个（`N. 标题` 降级为文件名，有链接写 `N. [标题](url)`，标题做 markdown 转义并折叠换行）；表单 `gate_form`：`reason` 输入框（placeholder「打回理由（通过可留空）」）+「验收通过」primary /「打回」danger 两个 submit 按钮（按钮 name 是 `approve` / `reject`）；底部灰色小字 `工单 <id>`。终态卡片：灰色头、去表单、正文 `处理结果：已处理` + 链接。渲染完自检组件 name 非空且唯一（防飞书 200530）与整卡 ≤ 30KB（`REVIEW_CARD_MAX_BYTES`），超了抛 `ImCardError`。
- **回调**（`createCardActionHandler`）：校验群白名单 → 校验按钮 → 按 `message_id` 在 `im_card` 找工单 → 调**同一份** `decide`（`src/runtime/review.ts`，`decided_by = human:feishu:<open_id>`）→ 翻 toast。表单值是不可信输入（`ImCardAction.form` 值是 `unknown`），**原样**交给 `decide` 的 reason 校验，不在回调里吞成空串。回调**永不抛错**：未授权群「无权操作这张卡片」、未知按钮「未知的操作」、找不到卡 / 缺 open_id「该卡片已失效，请回 Web 查看」、打回缺 reason「打回必须填写理由」、通过路径 reason 非字符串按参数错误原文提示、工单已不在 `in_review`「该事项已处理，无需重复操作」、其余 error「平台暂时不可用，请稍后重试」。**幂等不靠动作日志表**（store 只有 `im_card` / `gate_decisions`）：重复点击撞审核决定的状态门，不会多写决定、不会重复唤醒；唤醒仍由 decide 里的注入钩子触发。
- **失败分两层**：**读层失败**（`workitem_list` / `workitem_get` 非 not_found / `listImCards` / 项目名解析 / 数据库异常）整轮放弃、`tick` reject，由接线层告警与下一轮重试（读不准就别继续发 / 关卡）；**单张失败**（链接解析 / 渲染 / 发卡 / patch / 关单）只影响那一张：warn 并记 `skipped`，那张下一轮再试，旧卡保持原样，不打断同轮其它卡。产物链接由 `resolveLinks` 注入，缺省把 outputs 降级成文件名（url 为空）。
- **Leader 追认已写回方案**（2026-12-20，非人工拍板）：指纹、候选窗口、单飞与失败分层、回调幂等与提示、投影 version 与终态文案（含「上次失败」标签）——完整条目在 `docs/tech-design-workitem-v1.6.md` §5.1 / §3 / §5.3，本页只留结论。事实源在 `src/im/`、`src/store/im-card-rows.ts` 与 `tests/im-card.spec.ts`。
- **接线已由 dev09 落（见 `modules/wiring`）**：`im.enabled=true` 时接线层建 `createReviewCardPoller`（`config` = `allowedChatIds` + `maxCards`、`resolveProjectName` 注入读项目表）与 `createCardActionHandler`（`decide` 用同一份），出站走 `src/im/feishu.ts` 的 `createFeishuMessenger`：发卡 / patch 两个动作，**每次调用自带超时**（`AbortController` + 定时器，缺省 10s），token 按 `expire` 缓存，传输层 `fetchImpl` 可注入（单测不连真网络）；卡片轮询只挂**一个** `setInterval`（`im.poll_interval`），`tick` 不叠加。**Webhook 路由本卡没接（登记为遗留，归下一卡）**：宿主对插件**公开**了 `ctx.webServer.register({ kind: 'exact' | 'prefix', path, handler | resource })`（`@deepseek-ai/dsh-host-webserver`，官方 web 组合里已挂它）——不是「没有 seam」而是「路由 + 飞书事件解析归下一卡」；`cardActionHandler` 挂在 `ctx.devCompany` 上，由外部把飞书事件翻成 `ImCardAction` 后调它——集成用例就是这么 mock 的。**仍未做的**：文档导入（`doc_folder_token` / 每材料 2 次，只留配置位）。集成用例：`tests/integration/feishu-callback.spec.ts`（发卡 → 回调 → gate_decisions → 唤醒）。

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
- `tests/im-card.spec.ts` — 文件级：渲染、轮询 / 单飞 / 指纹 / 补丁 / 关单、回调与幂等
