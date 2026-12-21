# 技术方案：dev-company 嵌入 echuan 业务（WorkItem 模型）v1.6

> 来源：飞书文档 https://www.feishu.cn/docx/DUlDd1ZqCotltdx9PcMciMqynGc

> **echuan 仓库不动**。把 Product / Project 与审核能力嵌入 `dsh-dev-company`。**WorkItem = 一次交接**（谁交给谁、交接什么、当前状态），参照 echuan 任务卡：输入说明 + 输入文件列表，输出说明 + 输出文件列表。

## 一、WorkItem

| 字段 | 说明 |
|---|---|
| `id` | 工单 ID |
| `project_id` | 所属项目 |
| `title` | 标题 |
| `input_content` | 交接内容（Markdown）：背景、要做什么、约束、验收标准 |
| `inputs` | 输入文件列表 |
| `from` | 交办方 |
| `to` | 承接方：role / agent / human |
| `state` | `queued / working / in_review / done / failed / cancelled` |
| `requires_review` | 是否人审 |
| `blocked_by[]` | 前置依赖（`workitem_deps` 表） |
| `lease_id` / `lease_until` | 派发租约（同 kit） |
| `attempt` / `max_attempts` | 派发次数 / 上限（默认 3） |
| `reason` | 最近一次驳回 / 失败原因 |
| `output_content` | 交付内容（Markdown）：处理结果说明 |
| `outputs` | 输出文件列表 |
| `created_at` / `updated_at` / `started_at` / `finished_at` | 时间 |

`inputs` / `outputs` 元素：`{ id, title, kind, path }`。文件本体存本地：`filesDir`（配置，默认工作区下 `.dev-company/files/<workitem_id>/`）；Web 读取走数据通道方法 `readFile`（`files.read` 处理器，`{ workitem_id, id }`），上传走 `uploadFile`（`files.upload` 处理器）。无对象存储、无版本链；需要返工时 agent 直接覆盖文件。

> **Leader 追认（2026-12-20，非人工拍板）**：原稿写 `files.read(id)`。文件 id 只存在 WorkItem 的 `inputs` / `outputs` 元数据里，不定位工单就不知道去 `<filesDir>/<workitem_id>/` 哪个目录读；因此签名定为 `files.read({ workitem_id, id })`，`files.list` / `files.upload` 同样以 `workitem_id` 定位工单目录。

从 A2A 只借 Task 的生命周期和「等人工输入」的中间态（本方案用 `in_review`）。不引入 A2A 的 AgentCard、Message / Part / Artifact、contextId、role、messageId、metadata、extensions、referenceTaskIds 等跨进程协议字段。

```mermaid
stateDiagram-v2
    [*] --> queued
    queued --> working: 派发（blocked_by 满足）
    queued --> in_review: 人承接的提交（requires_review）
    queued --> done: 人承接的提交（免审）
    working --> in_review: 提交且 requires_review
    working --> done: 提交且免审
    in_review --> done: 通过
    in_review --> queued: 驳回（reason 必填）
    working --> queued: 改 blocked_by
    working --> failed: 失败
    queued --> cancelled: 取消
    working --> cancelled: 取消
```

> **Leader 裁定（2026-12-20，非人工拍板）**：状态图漏了 `queued → in_review` / `queued → done` 两条边——`to` 是人（`human` / `human:*`）的 WorkItem 可从 `queued`（或 `working`）提交，`requires_review=true` 落 `in_review`、`false` 落 `done`，不要求 `lease_id`；依据是 §2.2（人承接留 `queued`）、§4.5 / §4.6（人提交在收件箱）、§6（human 可不带 `lease_id`）。agent 承接仍只能从 `working` 提交。

## 二、调度模块

### 2.1 路由与会话

- 路由键：`to`（承接方）+ `project_id`；`from` 只记录交办方，不参与路由。
- `to` 是角色时，按配置里的 `rolePreset`（角色 → preset）映射解析；`to = human` 不建会话，WorkItem 进收件箱。
  - **Leader 追认（2026-12-20，非人工拍板）**：`rolePreset` 里没有这个角色的映射时**不派发**——工单留在 `queued`，调度器写一条 warn 并把跳过原因记进这一轮的快照（`no_role_preset`），**不猜默认 preset**（映射表缺项是配置问题，猜一个会把活投给错的角色；补上配置后下一轮触发即派）。
- **sessionId = `<project_id>--<preset_id>`**（与 kit 一致；分隔符 `--`，不能用 `:`）。
- `ensureSession` 与 kit 一致，三步：
  1. `agents.get(id)` 命中 → 复用；
  2. `sessionPersistence.stat(id)` 命中 → `resume`（preset 以 header 的 `agentPreset` 为准；解析失败只 warn、不挂 preset 继续 resume）；
     - **Leader 追认（2026-12-20，非人工拍板）**：header **没记** `agentPreset` 时**退回本次请求的 preset 并挂上**（同 kit 口径），不是「不挂」——header 记录了就用记录的那个（历史事实，解析失败只 warn、不挂 preset 继续恢复）；只有连着两处都没有 preset 才不挂。原文写「缺失或解析失败只 warn，不挂 preset 继续 resume」，与本条一起按 kit 对齐。
  3. 都不存在 → `create`：`sessionId=id`、`meta={cwd: 工作区根, agentPreset: preset}`、`setup` 里 mount preset。
- `create` / `resume` 都带 `agentOptions`（agentDefaultModel）；缺了模型会话会空转。
- 新建会话的 `cwd` 是工作区根目录本身，不按项目建子目录（同 kit）。
- session 粒度同 kit：一 project × 一角色一个会话。

### 2.2 候选与派发

- 候选：`state=queued` 且 `blocked_by` 全部 `done / cancelled`。
- **一个会话同时只派一个**：该会话已有 `working` 工单时不派下一条；空出后取该会话最早的候选（同角色串行，按 `created_at` FIFO）。
  - **Leader 追认（2026-12-20，非人工拍板）**：会话占用的**真闸门**是「调度器同一时间只跑一轮派发（单飞）+ 轮内不变的 `working` 快照」，会话键取会话号 `<project_id>--<preset>`；§2.5 的 `ux_workitems_session_working` 键是 `(project_id, to)`，**只兜同角色同项目的重复 `working`**——两个角色映射到同一个 preset 时它们共用一个会话，但 `(project_id, to)` 查不到对方，只能靠单飞拦（不单飞时：先到那轮在 `ensureSession` 处让出，后到那轮认领另一个 `to` 的工单时预检看不到占用，两张会都投进同一个会话）。
- 认领（事务内 CAS）：`queued → working`，写 `lease_id`、`lease_until`、`attempt = attempt + 1`；`rowsAffected = 1` 才算成功 → ensureSession → `followup(workitem id + lease_id + title + input_content + inputs)`。
  - **Leader 追认（2026-12-20，非人工拍板）**：这条 `followup` 文本**只放工单事实**（编号、租约、标题、承接方、交接内容、输入文件、是否人审、上次驳回原因），**不放「怎么开工 / 怎么交付 / 开不开 PR」这类操作指示**——那属于各角色自己的规范，写进派发文本会让调度层与角色规范互相耦合（与 kit `dispatch-format.ts` 同口径）。
- ensure 或 followup 失败（**Leader 追认（2026-12-20，非人工拍板）** 补分支）：按 `attempt / max_attempts` 分两路，与 §2.5 的回收分支同形、同一事务内落库：
  - `attempt < max_attempts` → 清租约，退回 `queued`（等下一次派发，尝试次数不回退，下次认领再 `attempt + 1`）；
  - `attempt >= max_attempts` → `failed`、`reason = 'dispatch_failed'`（与租约到期的 `lease_expired` 区分）、写 `finished_at`、清租约。
- `to = human`：不派发、不建会话；WorkItem 留在 `queued`，出现在收件箱。

### 2.3 触发时机

- 新工单创建；
- 依赖工单变 `done` / `cancelled`（解锁 `blocked_by`）；
- 审核驳回（`in_review → queued`）；
- Host 启动（扫全部 `queued`，回收遗留 `working`）；
- 租约回收 / 失败重试（定时扫）。

### 2.4 顺序与阻塞

- 顺序 = `blocked_by` 链；无依赖默认 FIFO（`created_at`）。
- 插队：改依赖关系；并行：不加 `blocked_by`。无 `order_key`、无阶段闸门。
- 依赖图必须无环；`blocked_by` 只能由 agent 通过 `workitem_update` 修改（校验无环）。

### 2.5 并发与租约

- **单写者**：runtime 内所有 WorkItem 写操作（create / update / claim / submit / cancel / lease sweep）走同一个串行队列，一次只执行一个事务。
- **认领 CAS**：见 2.2；另建唯一索引 `ux_workitems_session_working ON workitems(project_id, to) WHERE state='working'`，**同一角色**同时只能有一条 `working`（索引的键是 `(project_id, to)`，不是会话号；跨角色的同会话占用由 §2.2 的单飞派发拦，见那里的 Leader 追认）。
- **租约（同 kit）**：认领写 `lease_id` + `lease_until`（`lease_ttl` 配置，默认 60s）。调度 tick 给「`working` 且会话 live」的工单续租；会话不在 / 进程退出则不再续租。
- **回收**：每 tick + Host 启动扫 `state='working' AND lease_until < now`：
  - `attempt < max_attempts` → 清租约，回 `queued`；
  - `attempt >= max_attempts` → `failed`（reason=`lease_expired`）。
  - Host 启动时，上一进程留下的 `working` 直接按过期回收。
- **派发失败释放**（**Leader 追认（2026-12-20，非人工拍板）**）：§2.2 的 ensure / followup 失败由调度器调 runtime 的释放入口（`releaseLease(id, lease_id)`），与认领 / 回收同一条串行队列的 `BEGIN IMMEDIATE` 里做，`working AND lease_id=?` 才命中；落哪同样按 `attempt / max_attempts` 分支——未到上限清租约回 `queued`，到上限落 `failed` 并写 `reason = 'dispatch_failed'`（与 `lease_expired` 区分）。释放没命中（租约已被回收 / 换了新租约）不抛错，租约到期后仍由过期回收兜底。
- **提交校验**：agent 调 `workitem_submit` 必须带 `lease_id`，且 `state='working' AND lease_id=?` 才落库；不匹配返回 409 `lease_lost`（同 kit）。
- **字段更新**：`workitem_update` 只允许 `queued`，或 `working` 且带匹配的 `lease_id`（改 `blocked_by` 时 `working → queued`）；事务内校验状态与无环。人承接（`to` 是 `human` / `human:*`）的 `working` 工单不要求 `lease_id`（实现选择：人承接不认领、没有租约可带，见 `wiki/modules/workitem-model.md`）。
- **SQLite**：`BEGIN IMMEDIATE` + WAL；串行队列已保证单写，CAS / 唯一索引作为第二道保险。

## 三、审核（与 echuan 一致）

- 提交后进 `in_review`；`requires_review=false` 提交即 `done`（同 echuan skipReview）。
- 通过 → `done`；驳回 → `queued`，**reason 必填**。
- 记录 `decided_by`、`decision`、`reason`、`decided_at` → 写 `gate_decisions`（同 echuan）。
- 不涉及产物版本：agent 直接改并覆盖文件（`outputs`），审核只对当前 `outputs` 生效。
- 飞书卡片与 Web 收件箱使用同一套审核逻辑。
- **审核决定一份、走串行队列**（**Leader 追认（2026-12-20，非人工拍板）**）：通过 / 打回、reason 必填、写 `gate_decisions` 与决定后的唤醒只有一份逻辑（`src/runtime/review.ts` 的 `createReviewDecider`），Web 收件箱与飞书卡片回调共用；决定排在 runtime 的同一条串行队列（`runWrite`）里、经 `writeWorkitem` 落库，`gate_decisions` 那一行与工单状态迁移同事务提交 / 回滚。
- **通过 / 打回落什么**（**Leader 追认（2026-12-20，非人工拍板）**）：通过 → `done` 并**清空工单 `reason`**（通过若带了 `reason` 记进 `gate_decisions.reason`，没带记 NULL，工单 `reason` 仍清空）；打回 → `queued`，`reason` 去首尾空白后同时写工单与 `gate_decisions`；`decided_by` 必填（Web `human:web`，飞书 `human:feishu:<open_id>`）。
- **状态门与错误码**（**Leader 追认（2026-12-20，非人工拍板）**）：只有 `in_review` 且 `requires_review=true` 的工单可以审核；非 `in_review` 报 `invalid_transition`（`field='state'`），`requires_review=false` 报 `invalid_transition`（`field='requires_review'`），不新增 `review_not_required`；审核决定层的字段名是 `workitem_id`（报错 `field` 也是它；工具层同义字段叫 `id`）。
- **决定后的会话唤醒**（**Leader 追认（2026-12-20，非人工拍板）**）：通过注入的钩子触发、不直接依赖调度器——打回调 `onReviewRejected(workitemId)`；通过落 `done` 后**无条件**调 `onDependencyResolved(workitemId)`（不预查下游依赖，交给调度器按项目扫候选，重复触发幂等）；钩子不注入就只落库。钩子在串行队列**外**调用（钩子会再进 runtime）；`decide` 会 **await** 钩子——接线层若要求回调 3 秒内返回，自行 fire-and-forget / 加超时。钩子抛错不回滚已落库的决定（warn 一行、结果里带 error），重试只会撞 `invalid_transition`。

## 四、Web 页面（产品 / 项目 / 工单管理）

### 4.1 挂载、布局与路由

- 挂载：`dsh.client` 插件；`sidebar.panellist` 加「研发公司」入口；`main` keyed slot 渲染管理面板。
- 布局：顶部标题栏 + 页签（产品 / 项目 / 收件箱）+ 内容区；面板内 hash 路由。

| 路由 | 页面 |
|---|---|
| `#/products` | 产品列表 |
| `#/products/:productId/projects` | 产品下的项目列表 |
| `#/projects/:projectId/board` | 项目看板 |
| `#/projects/:projectId/workitems/:workitemId` | WorkItem 详情 |
| `#/inbox` | 收件箱（待审核 / 待我处理） |

- 页面只做展示与提交；状态机、调度、审核决定在 runtime（Host）。
- 数据通道（**Leader 裁定，2026-12-21，非人工拍板**）：按官方 DSH Web App 的口径走 **Typert Remote**——Host 侧服务继承 `TypertRemoteService`、十六个方法用 `@Remote` 标注（命名空间 `devCompany`）；构建期 `@deepseek-ai/dsh-typert-generator` 生成严格描述符与 codec（`lib/typert.host.*` 由 `./typert` 导出给 Host Loader，`lib/typert.remote-client.*` 由 `./remote` 导出给 Client）；Client 侧 `ctx.remote.$mount(<本包 /remote>)` 挂载后用 `ctx.remote.devCompany.<method>()` 调用，返回 `{ ok: true, value } | { ok: false, error }`。鉴权 / 信任 / 取消 / 信封 / 访问控制（Gateway 的 `ctx.remoteAccess` 非 owner 判定）都归宿主，本包不再自造 RPC channel 或 Fetch 信封（撤销同日早先「不用 Typert Remote」的裁定：理由是与官方 web app 一致，且本条原本就写 Typert Remote）。写操作成功后立即刷新（列表失败保留上次数据 + 错误条）；客户端**只传业务参数**（Gateway 按实参个数校验，Host 方法没声明 `signal` 就收不了 caller signal，多传一个会被拒），`AbortSignal` 只做本地丢弃：切页 / 卸载后结果不进页面、也不进 error。
- 人身份固定为 `human:web`（硬编码）；不登录。

### 4.2 产品列表 `#/products`

- 列：产品名（`name`）+ `product_id` 副标题；`git_url`（mono）；项目数；更新时间。
- 操作：新建产品（弹窗：`product_id` / `name` / `git_url` / `description` / `license`）；点行进入 `#/products/:productId/projects`。
- 校验：`product_id` 必填，格式同 echuan（字母开头，`[A-Za-z][A-Za-z0-9_-]{0,31}`）。
- 状态：default / empty（引导新建）/ loading（骨架）/ error（错误条 + 重试）。

### 4.3 项目列表 `#/products/:productId/projects`

- 列：序号（`seq_no`）、名称（`name`）+ `project_id`、状态徽标（open / closed）、更新时间、操作（打开看板）。
- 操作：新建项目（弹窗：`name`、`context_md`）；关闭项目（open → closed）。
- 关闭后（**Leader 追认，2026-12-20，非人工拍板**）：已关闭的项目不能再新建 WorkItem（与平台原实现一致，建工单时按项目状态拒）；只拦新建，已有 WorkItem 的 update / submit / cancel 与列表照常。`closed` 是终态（无重开）。
- 筛选：状态（open / closed）；空态 / loading / error 同上。

### 4.4 项目看板 `#/projects/:projectId/board`

- 固定 6 列：`queued / working / in_review / done / failed / cancelled`。
- 列内排序：`created_at` 升序（FIFO）；`done` / `cancelled` 默认折叠（列头可展开）。
- 卡片：`title`、`to`（角色）、`requires_review` 徽标、`blocked_by` 未满足时显示「被 W-n 阻塞」、更新时间。
- 筛选：`to` / `state`，写入 URL query（可分享）。
- 操作：新建 WorkItem（弹窗）；点卡片进详情。
- 刷新：写操作后立即刷新；15s 自动轮询（刷新不动滚动与输入焦点）。
- 空态：「还没有 WorkItem」+ 新建按钮。

### 4.5 WorkItem 详情 `#/projects/:projectId/workitems/:workitemId`

- 顶部：`title`、state 徽标、`from → to`、`requires_review`、创建 / 开始 / 完成时间；有 `reason` 时显示（上次驳回 / 失败原因）。
- 输入区：`input_content`（Markdown 渲染）+ `inputs` 文件行（标题、类型、打开 / 下载）。
- 输出区：`output_content`（Markdown 渲染）+ `outputs` 文件行。
- 依赖区：`blocked_by` 列表（WorkItem id / title / state，点击跳转）。
- 操作：
  - 取消（queued / working）；
  - `in_review` 且 `requires_review`：通过 / 驳回（驳回弹 reason 输入，必填）；
  - `to = human` 且未完成：提交输出（`output_content` + 添加 `outputs` 文件）；
  - `blocked_by` 编辑（只允许 queued 或自己的 working）。
- 错误：操作失败提示，停留当前页不丢输入。

### 4.6 收件箱 `#/inbox`

派生视图，同 echuan inbox（不建消息表）：WorkItem 进对应区即"投递到人的收件箱"。

| 区块 | 范围 |
|---|---|
| 待审核 | `requires_review` 且 `in_review` 的 WorkItem |
| 待我处理 | `to = human:web` 且 `state in (queued, working)` 的 WorkItem |

- 待审核：行内通过 / 驳回（reason 必填）；点行进详情。
- 待我处理：点进详情并提交输出。
- 空态：对应区块显示空行文案；无数据时整块空态。

### 4.7 新建 WorkItem（弹窗）

- 字段：`project`（当前项目固定）、`title`、`input_content`（Markdown 编辑框）、`inputs`（添加文件）、`to`（role / human）、`requires_review`（开关）、`blocked_by`（多选本项目 WorkItem）。
- `from = human:web`。
- 校验：`title` / `input_content` / `to` 必填；`blocked_by` 无环（服务端校验）。

### 4.8 组件与数据（示意）

- 组件：页头（标题 + 计数）、DataTable、状态徽标、看板列 / 卡片、详情页、Markdown 渲染、文件行、空态 / 骨架 / 错误条。
- 数据通道方法（§4.8 清单；经 Typert Remote 调用——Host `@Remote` 方法以 camelCase 暴露，如 `products.list` → `listProducts`，见 §4.1 的 Leader 裁定）：`products.list / create`、`projects.list / create / close`、`workitems.list / get / create / update / submit / cancel`、`reviews.list / decide`、`files.list / read / upload`（`files.read` 入参 `{ workitem_id, id }`，见第一节的 Leader 追认，2026-12-20）。
- 写操作以 `human:web` 记录；读按 project 过滤。

## 五、飞书通知（与 echuan 一致）

复用 echuan 的 `im` 模块与配置，行为不变。

### 5.1 卡片逻辑

| 项 | 与 echuan 一致 |
|---|---|
| 触发 | 轮询 `in_review` 且 `requires_review` 的 WorkItem；每轮最多 `max_cards` 条 |
| 粒度 | 一 WorkItem 一张卡片；记录 `message_id`；内容变化（fingerprint）→ patch 原卡 |
| 头部 | WorkItem 标题（不显示 id）；副标题 `<项目名> · 交付验收` |
| 正文 | 已等待 X · 提交；有上次打回则「上次打回：…」 |
| 附件 | 当前版本产物链接（导入成功给链接，失败/关闭给文件名）；顺序同 Web |
| 表单 | `reason` 输入框（placeholder「打回理由（通过可留空）」）+「验收通过」（primary）/「打回」（danger）；打回必填 reason |
| 底部 | 工单 ID（灰色小字） |
| 关单 | WorkItem 离开 `in_review` → patch 成终态（灰头、去表单、正文「处理结果：已处理」+ 链接） |
| 回调 | 按 `message_id` 找 WorkItem → 审核结果（通过 `done` / 打回 `queued` + reason）→ 唤醒会话；`decided_by` 记飞书操作人 open_id |

- **指纹**（**Leader 追认（2026-12-20，非人工拍板）**）：sha256 十六进制前 32 位，输入 = 工单 id / state / requires_review / title / 项目名 / `updated_at` / 上次打回原因 / `finished_at` / outputs 清单（id, title, kind, path）/ 链接（title + URL）；**不含年龄**（`已等待 X` 随每轮漂移，纳入会每轮 patch）。指纹没变不重发也不 patch；变了且已有未关单的卡就 patch 原卡，没有就发新卡并换掉 `im_card.message_id`、清 `closed_at`。
- **候选窗口**（**Leader 追认（2026-12-20，非人工拍板）**）：`in_review` 且 `requires_review` 按工单列表 FIFO 取前 `max_cards` 条；窗口内已有卡且指纹不变时，窗口外的候选要等前面的离开窗口（饿死与平台原实现同窗口口径，不另做分页 / 重排）。
- **轮询单飞与失败分层**（**Leader 追认（2026-12-20，非人工拍板）**）：同一 poller 实例同一时间只跑一轮；上一轮没结束时并发进入的 `tick` warn 并返回空结果（不排队），`finally` 释放锁；接线层不叠加定时器。读层（`workitem_list` / `workitem_get` 非 not_found / `listImCards` / 项目名解析）抛错整轮放弃、由接线层告警；链接解析 / 渲染 / 发卡 / patch / 关单的单张失败只影响那一张（warn + skipped，下一轮重试）；`maxCards` 非正整数构造期报 `invalid_argument`（`field='max_cards'`）。
- **回调幂等与提示**（**Leader 追认（2026-12-20，非人工拍板）**）：不设动作日志表，重复点击靠审核状态门兜底（决定落库后状态离开 `in_review`，再点只报 `invalid_transition` → info toast，不多写 `gate_decisions`、不重复唤醒）；回调永远只回 toast 不抛错；打回缺 reason 提示「打回必须填写理由」，通过路径的 reason 非字符串按参数错误原文提示（表单值是不可信输入，原样交给审核决定校验）。
- **投影与终态文案**（**Leader 追认（2026-12-20，非人工拍板）**）：`im_card.version` 恒写 0（列保留，语义未定）；终态正文统一「处理结果：已处理」+ 链接（通过 / 打回不区分文案）；关单判据看工单自身状态（`in_review` 且 `requires_review` 才保持开启），不看本轮候选窗口；工单 `reason` 是系统失败原因（`lease_expired` / `dispatch_failed`）时卡片正文标签写「上次失败：…」，其余写「上次打回：…」。
- **长连接回调与文档导入**（**下一卡补齐 dev09 遗留，2026-12-21，非人工拍板**）：回调入站走飞书**长连接**（`@larksuiteoapi/node-sdk` 的 `WSClient` + `EventDispatcher`，只订阅 `card.action.trigger`）：只要 `app_id` / `app_secret`（不要 verification token / encrypt key，也不占宿主 web 路由），事件映射 `operator.open_id` → openId、`context.open_message_id` → messageId、`context.open_chat_id` → chatId、`action.name` → action、`action.form_value` → form（值原样透传交给 reason 校验），回调响应 `{ toast: { type, content } }`（不带 card）；`im.enabled=true` 时接线层建**一条**连接并 `start()`，`dispose` 时 `stop()`，**启动失败只 warn**（`start()` 永不 reject，不阻断宿主；告警级别不用 error / fatal），同一 Host 只建一条（一次性构造守卫）。**出站、文档导入、入站三处统一用官方 SDK（不手写 HTTP）**（**Leader 裁定，2026-12-21，非人工拍板**）：出站 `Client.im.v1.message.create` / `im.v1.message.patch`（`receive_id_type=chat_id`）、文档导入 `Client.drive.v1.media.uploadAll` → `importTask.create` → `importTask.get` 轮询、入站 `WSClient` + `EventDispatcher`；SDK 只有 `src/im/lark-sdk.ts` 一个适配层、只在 `loadLarkSdk()` 里 `await import('@larksuiteoapi/node-sdk')` 懒加载（`im.enabled=false` 的宿主不加载），单测注入 `LarkSdkLike`（假 SDK）或 `httpInstance`（只换传输层），`tenant_access_token` 由 SDK Client 自管（按 appId 缓存，出站与导入共用一份）。文档导入（`doc_folder_token`）：每份 outputs 材料读本地 markdown → 上传（multipart，`file_name=<标题>.md`，`parent_type=ccm_import_open`）→ 建导入任务（`point.mount_key = doc_folder_token`）→ 轮询结果拿 url，链接进卡片（`resolveLinks` 注入形状不变：`{ title, url }`）；**同一材料最多 2 次**——读文件失败与导入失败都计一次，第 3 次**不再请求**（成功过返回缓存 url、没成功过回退文件名），缓存是进程内内存（不落库，Host 重启后重新计次）；缺 `doc_folder_token` 只 warn 一行可读错误并回退文件名；每次 SDK 调用自带超时（缺省 10s：适配层给 axios 配 `timeout`（真中止），调用侧 `withDeadline` 再兜一层可读超时）。
- **文档导入移出发卡关键路径 + 指纹补链接**（**Leader 裁定（评审返工），2026-12-21，非人工拍板**）：`resolveLinks` **同步返回、绝不 await 导入**——有缓存直接回（成功给 `{ title, url }`、失败 / 次数用尽给 `{ title, url: '' }` 回退文件名）；无缓存且工单还在 `in_review` → 触发**后台导入**（同一材料 in-flight 去重）并本轮先回退文件名；后台完成写缓存 → 下一轮 `reviewCardFingerprint` 含链接 url 变化 → patch 原卡补链接（不重发）；工单离开 `in_review` / 关单后不再触发新导入（成功缓存仍给链接，终态卡带上）；**导入期间关单 → 终态卡按文件名关单，后台成功后不再回写**（已关单的卡不再进 patch 集；缓存留着，日后同材料重新进审的新卡可直接用链接）；后台导入错误只 warn（不产生未处理拒绝）；`waitForImports()` 是自测 / 验收对账点（栈上 `imDocLinks`）。因此一次 `tick` 的最坏耗时不再等于「工单数 × 导入耗时（最坏 ≈10s + 10s + 45s）」，一个卡住的导入不会拖住同轮其它工单的发卡 / patch / 关单（机检：`tests/integration/feishu-ws.spec.ts` 的「卡住不阻塞同轮」「完成后下一轮 patch 补链接」两条）。**缓存容量口径**：进程内内存、LRU 上限 500 条（`DOC_LINK_CACHE_MAX_ENTRIES`，超了淘汰最久未用；被淘汰材料下次重新计次）、随接线栈销毁；**单份文档上传上限** 20MB（`DEFAULT_DOC_IMPORT_MAX_BYTES`，上传前按字节数判、超了抛可读错）。**长连接两处加固**：`im.app_id` 在配置层按 SDK 同一正则（`cli_` + 16 位十六进制）校验并写进 `config.problems`（SDK 对不合形状的 app_id 只打日志不抛错）；「已启动」的 info 只在 `onReady`（首次握手成功）时打，首连也带超时（`timeoutMs` → `wsClient` 的 `httpInstance` axios `timeout` + `handshakeTimeoutMs`）。出站与导入共用 `src/im/lark-sdk.ts` 的 `expectLarkOk` / `createLarkCall` / `withDeadline` / 超时常量（错误类由各自注入，导入不再反向依赖出站模块）。

### 5.2 配置（dsh patch 文件，同 kit 配置方式）

放在 `agents/dsh-agent.patch.yml` 的 `dev-company`（`dev-domain`）配置里：

```yaml
- id: dev-domain
  config:
    rolePreset:          # to（角色）→ preset
      cto: cto
      pm: pm
      uiux: uiux
      dev: dev-leader
    lease_ttl: 60s
    max_attempts: 3
    im:
      enabled: true
      app_id: ...
      app_secret: ...
      allowed_chat_ids: [...]
      poll_interval: 30s
      max_cards: 10
      doc_folder_token: ...
```

- 配置键 / 默认值 / 单位 / 错误形状方案原本没写死，**由 dev09 落地时定下（本卡定，非人工拍板；实测落点 `src/config.ts` 与 `cordis.patch.yml` 的 `dev-domain.config`）**：
  - 键名照上面 YAML（`rolePreset` / `lease_ttl` / `max_attempts` / `im` 七个字段），另加四个接线必需键：`files_dir`（默认 `.dev-company/files`）、`store_path`（默认 `.dev-company/dev-company.sqlite`，允许 `:memory:`）、`tick_interval`（调度 tick 周期，默认 30s）、`workspace_root`（缺省由接线层探：配置 → 宿主 `workspaceRegistry` → `process.cwd()`）；`files_dir` / `store_path` 的相对路径相对工作区根；
  - 单位：`lease_ttl` / `tick_interval` / `im.poll_interval` **只收带单位的字符串**（`ms` / `s` / `m` / `h`）；**裸数字与无单位串一律拒**（`lease_ttl: 60` 读不出是 60 毫秒还是 60 秒，按毫秒放过会变成 60ms → 回收风暴 → attempt 猛涨 → 提前落 failed 且没有报错）；报错写明「必须带单位，例如 "60s"」；内部默认值与换算是毫秒数字，与用户配置入口分开。`lease_ttl` 上界与 runtime 的 `MAX_LEASE_TTL_MS`（24h）同源；
  - 默认值：`rolePreset` = cto / pm / uiux / dev → cto / pm / uiux / dev-leader；`lease_ttl` 60s；`max_attempts` 3；`im.enabled` false、`im.poll_interval` 30s、`im.max_cards` 10；每个字段缺省都取默认值，整段 `config` 不写也照跑；
  - 校验错误形状：`DevCompanyConfigError.problems` 逐条「字段：哪里不对（收到什么）」，未知键、`im.enabled=true` 却缺 `app_id` / `app_secret` / `allowed_chat_ids` 都算错；宿主**只 warn 一行**（`[dsh-dev-company/config]` 前缀）且 WorkItem 接线不启用，权限切换照常——不静默跳过，也不让宿主启动即崩；
  - 验证入口形态：`pnpm verify`（`scripts/verify.mjs`）一条命令串六段门禁并打结果清单；跨卡集成用例在 `tests/integration/`。
- 沿用 echuan 的边界：卡片 30KB 上限；每材料最多 2 次文档导入；指纹驱动更新（不变不重发）；离开 `in_review` 才关单。
- 只对审核发卡片；`to = human` 的待办在 Web 收件箱，不额外发飞书卡片。
- **遗留登记（dev09 装配时确认未做 → 已由下一卡于 2026-12-21 补齐销项，非人工拍板）**：
  - **飞书 Webhook 路由接线 → 改为长连接回调（已销）**：不需要宿主 web 路由（`ctx.webServer.register` 那条路不再用）——回调入站由 `@larksuiteoapi/node-sdk` 的 `WSClient` + `EventDispatcher` 收 `card.action.trigger`（只要 `app_id` / `app_secret`），落点 `src/im/ws.ts`（`createCardActionConnection`）+ `src/wiring.ts`（`im.enabled=true` 建一条并 `start()`，`dispose` 时 `stop()`）；事件翻成 `ImCardAction` 后仍走 `createCardActionHandler`（同一份审核决定）。字段映射与失败口径见 §5.1「长连接回调与文档导入」；
  - **文档导入（已销）**：`doc_folder_token` / 每材料最多 2 次落地在 `src/im/importer.ts`（官方 SDK `Client` 的 `drive.v1.media.uploadAll` → `importTask.create` → `importTask.get`，自带超时）与 `src/im/doc-links.ts`（缓存计次 + 失败回退文件名 + **后台导入不阻塞发卡、下一轮指纹补链接**，返工口径见 §5.1），经 poller 的 `resolveLinks` 注入；缺 `doc_folder_token` 只 warn 并回退文件名；出站同样改用官方 SDK `Client`（`im.v1.message.create` / `patch`），SDK 适配层与懒加载在 `src/im/lark-sdk.ts`；`im.app_id` 形状进配置校验（`config.problems`），长连接「已启动」只在 `onReady` 打、首连带超时；
  - 机检落点：`tests/im-ws.spec.ts`（载荷映射 + 真实 `EventDispatcher` 摊平形状 + 连接启停 / 幂等 / 失败只 warn）、`tests/im-importer.spec.ts`（三步导入 / 超时 / 错误 / 每材料 2 次）、`tests/im-feishu.spec.ts`（出站经 SDK `im.v1.message.create` / `patch`）、`tests/im-lark-sdk.spec.ts`（真 SDK + 假传输层：请求形状与 axios `timeout`）、`tests/integration/feishu-ws.spec.ts`（长连接装配与启停、回调 → 审核决定 → toast、文档导入进卡片与回退）。

### 5.3 人身份

- Web 人身份固定为 `human:web`（硬编码）；`to = human` 即投给这个用户；`decided_by` / `from` 用该 actor。
- 飞书回调仍可取 open_id 记 `decided_by`（可选）。
- **decided_by 形态**（**Leader 追认（2026-12-20，非人工拍板）**）：飞书回调的 `decided_by` 写 `human:feishu:<open_id>`（与原生实现 actor 同形，open_id 在其中），不是裸 open_id；审核决定只要求 `decided_by` 非空、去首尾空白落库，不解析身份。

## 六、实现

- 存储：store 模块自管 SQLite 连接（`node:sqlite`，`PRAGMA journal_mode = WAL`，写事务走 `BEGIN IMMEDIATE`；schema 与迁移在 `src/store/`）；表字段照 echuan：
  - 偏离（由本任务 Leader 确认，2026-12-20；不是人工拍板）：原写 `ctx.storageDomain` + `storage-sqlite`。这两个是 KV 领域与 KV 后端：记录按 key 读写、值是一份记录文档（`@deepseek-ai/dsh-storage-domain` 的表句柄是 `KvTable`，`get` / `put` / `update` 都以 key 为单位，见 `@deepseek-ai/dsh` 包内 `docs/subsystems/storage.zh.md`「打开的领域」段），sqlite 后端「在单个数据库中每行存储一份文档」（同文档「后端约定」段），且「领域兼容性不迁移 SQLite 物理 schema」（同文档「领域版本」段）——没有业务列、没有部分唯一索引、没有迁移执行器；§2.5 的 `ux_workitems_session_working` 与增量迁移在 KV 之上不成立，因此由 store 自管连接。
  - `products`（`product_id` / `name` / `git_url` / `description` / `license` / 时间）
  - `projects`（`project_id` / `product_id` / `seq_no` / `name` / `context_md` / `status` / 时间 / `closed_at`）
  - `workitems`（第一节字段 + `lease_id` / `lease_until` / `attempt` / `max_attempts` / `reason`）
  - `workitem_deps`（`workitem_id` / `blocked_workitem_id`，同 echuan `task_deps`）
  - `gate_decisions`（`workitem_id` / `decision` / `decided_by` / `reason` / `create_time`，同 echuan）
  - `im_card`（`message_id` ↔ workitem 映射，同 echuan）
  - 无 `workitem_history`
- 模块：`domain` / `store` / `runtime`（调度 + 租约）/ `tools` / `client`。
- 工具：
  - `workitem_create({ project_id, title, input_content, inputs?, to, requires_review?, blocked_by? })` → WorkItem；`from` 自动取调用方
  - `workitem_list({ project_id?, state?, to?, limit? })` → WorkItem[]
  - `workitem_get({ id })` → WorkItem
  - `workitem_update({ id, lease_id?, title?, input_content?, inputs?, requires_review?, blocked_by? })` → WorkItem
  - `workitem_submit({ id, lease_id?, output_content, outputs? })` → WorkItem（agent 必带 `lease_id`；人处理可不带）
  - `workitem_cancel({ id, reason? })` → WorkItem
  - 产品 / 项目五个工具（**Leader 追认，2026-12-20，非人工拍板**：§4.2 / §4.3 只写了页面操作、§4.8 只写了数据通道方法名 `products.list / create`、`projects.list / create / close`，没有工具签名；这里按 `workitem_*` 的单数惯例定名，并在方案里补记口径）：
    - `product_create({ product_id, name, git_url, description?, license? })` → Product（`product_id` 格式 `^[A-Za-z][A-Za-z0-9_-]{0,31}$`，`product_id` / `name` / `git_url` 必填；重复 id 报冲突）
    - `product_list()` → Product[]（新建倒序）
    - `project_create({ product_id, name, context_md? })` → Project（`project_id = <product_id>-<seq_no>`，`seq_no` 在同一产品下从 1 起、写事务里取 `MAX+1`；产品不存在报不存在）
    - `project_list({ product_id?, status? })` → Project[]（新建倒序；查不到给空数组）
    - `project_close({ project_id })` → Project（只有 `open → closed` 一条边，写 `closed_at` 与 `update_time`；`closed` 是终态；不级联该项目下的 WorkItem）
  - 写路径：产品 / 项目同 WorkItem 一样收敛到单一写入入口（`writeProduct` / `writeProject`，`BEGIN IMMEDIATE` 里「读现状 → 校验 → 落库 → 读回」），别在工具外另开写事务
- Web：`dsh.client` + Slots（`sidebar.panellist` / `main`）+ Typert Remote（**Leader 裁定，2026-12-21，非人工拍板**，见 §4.1：Host `@Remote` 服务 + `./typert` / `./remote` 生成产物 + Client `ctx.remote.$mount`）；页面见第四节。
- 约束：单写者 + CAS；一 session 一个 working；租约过期回收；`blocked_by` 无环；`done / cancelled` 才满足依赖（`failed` 不自动解锁）；派发内容自包含。

## 七、实施顺序

1. **M0**：`workitems` / `workitem_deps` + `workitem_create / list / get / update / submit` + 调度 + 租约 + 会话唤醒。
2. **M1**：`in_review` + `gate_decisions` + 飞书审核卡片（通过 / 驳回）+ 唤醒。
3. **M2**：Product / Project 字段、工具与页面接上；Web 页面（产品 / 项目 / 看板 / WorkItem 详情 / 收件箱）。
4. **M3**：配置（`rolePreset` / `lease_ttl` / `max_attempts` / `im`）与宿主侧装配（一个 runtime / 调度器 / 审核决定器 / 卡片轮询 / Typert 服务；**六个 `workitem_*` 工具挂到 `ctx.tools`**，否则 agent 拿不到工具会一直续租停在 `working`）+ 文件本地存储；**本段遗留已销**（下一卡补齐）：飞书长连接回调与文档导入（见 §5.2 的遗留登记销项）。

## 已确认

- 旧 echuan 数据不同步（不迁移）
- Session 粒度按 kit 包（project × preset 会话）
- 飞书复用 echuan 现有 `im` 配置，配置写在 dsh 的 patch 文件
- Web 人身份固定 `human:web`（不登录）
- 文件本地存储（无版本）
- 无 playbook：映射走 dsh patch 配置
- 无 workitem_history
- 审核不涉及产物版本
- WorkItem 不设深度、不限流
