# 模块：Web 管理面板与数据通道（web-client）

这页回答：管理面板怎么挂到 DSH Web GUI 上、五页与路由的数据从哪来、数据通道为什么用宿主的通用 Connection RPC 通道（而不是 Typert Remote 或自造 Fetch 信封）、bundle 是什么格式。

## 回答什么

- 客户端入口注册了哪两个 slot、组件怎么拿到数据通道（不碰 `ctx`）
- 数据通道选型：宿主 `connection.rpc.handle` / 客户端 `connection.rpc.call`（**Leader 裁定，2026-12-21，非人工拍板**），以及为什么不选 Typert、不自己定 Fetch 信封
- 失败结果怎么映成 `DevCompanyError`；非领域错误为什么只回固定文案
- 取消（`AbortSignal`）从哪来到哪去
- 五条 hash 路由、看板 6 列与 `in_review` 卡片行内通过 / 打回、详情回看板带筛选、收件箱共用同一套审核表单
- 写操作 actor 固定 `human:web` 落在哪一侧
- 宿主半的几条返工口径（`limit`、`files.*` 入参、`workitems.submit` 先预检再落盘）
- `dist-client/client.js` 的 lazy-CJS factory 格式与构建 / 安装自检
- 宿主装配（dev09）要接的那一个函数与参数

## 结论

- **挂载（方案 §4.1）**：`src/client/index.tsx` 是 `dsh.client` 插件的浏览器半，`package.json` 的 `dsh.client`（`platform: web`、`inject: [dsh-client-connection, ui-layout, ui-sidebar]`）与 `exports["./client"]`（`dist-client/client.js`）由宿主 `ClientModuleRegistry` 扫出来。`apply(ctx)` 要两个服务：`slots` 与 `connection`；注册两处——`sidebar.panellist`（list，`id = dev-company`、`label = 研发公司`、渲染图标）与 `main`（keyed，`key = dev-company`，渲染面板本体）。`id` 与 `key` 必须是同一个值（宿主 `AppFrame` 用侧栏入口 id 去 `renderSlot('main', …, { entryKey: panelId })`）。
- **数据注入**：组件拿不到 `ctx`（slots 的硬规矩）。`apply` 把 `ctx.connection.rpc` 经 `createConnectionApi` 包成 `DevCompanyApi` 建一次，再用注册项的 `inject: () => ({ api })` face 传进 `DevCompanyPanel`；页面组件只认 `{ api, navigate }`，测试塞 fake（`tests/client/fake-api.ts`），不碰 Connection。
- **数据通道（Leader 裁定，2026-12-21，非人工拍板；修订了本卡首版的自造 Fetch 信封）**：宿主 `ctx.connection.rpc.handle('/dev-company', handler)`（`src/web/channel.ts`）+ 客户端 `ctx.connection.rpc.call('/dev-company', <方法名>, <入参>, signal)`（`src/client/api.ts`）。物理路由、admit() 信任 / 认证、请求与响应信封（`client-request` / `server-response`）、相关 id、`signal` 取消、`peer` 参数都归 Connection；本包只留「方法名 → 处理函数」的 dispatch 表（`src/web/data-service.ts`）与「业务失败 → Connection 失败结果」的映射（`toRpcFailure`）。channel 名只有一处正文：`src/shared/web-rpc.ts#WEB_RPC_CHANNEL`——放在 `src/shared/` 而不是 `src/web/`，因为客户端 bundle 也引它，住在宿主目录里会读成「客户端指向宿主的运行时 import」的隐式耦合；`src/shared/` 的约定是零依赖、宿主与客户端都认；`endpoint` 就是方案 §4.8 的方法名（`products.list` 等，Connection 的 endpoint 段允许 `.`）。为什么不用 Typert：第三方包不在仓库内生成器的产出线上，产不出 Client 接受的严格描述符；为什么不自己定 Fetch 信封（首版做法）：宿主已有通用 RPC，信封 / 信任 / 取消都现成，再自造一层就多一份正文与漂移面。
- **owner 判定**（评审 minor）：`createDevCompanyRpcHandler` 拿到 Connection 给的 `peer` 后先看 `peer.principal.kind === 'owner'`——非 owner（或缺少 peer / 读不到 principal）一律回 `{ ok: false, error: { code: 'forbidden', … } }`、**不调用数据服务**（旧精确 Fetch 路由那层「非 owner → 403」换通道后由这一条接上；现宿主给浏览器 / API 的都是 owner peer，这一条是 fail-closed 的防御）；之后才判 `signal.aborted`（回 `aborted`）与调用服务。
- **失败映射**：`toRpcFailure` 把带字符串 `code` 的对象（`WorkitemError` / `ProductProjectError` / `FileError`）原样透传 `code` / `message`，`field` 放 `details.field`；**其余一律 `internal` + 固定文案 `内部错误：请求未完成`**，真实错误只 `console.warn`（不把绝对路径 / 栈 / 内部消息回给浏览器）。客户端 `createRpcTransport` 把 `{ ok: false, error }` 折成 `DevCompanyError`（`field` 读 `details.field`）、传输层抛错折 `network`、被取消折 `aborted`；结果形状不对折 `bad_result`。
- **取消**：`DevCompanyApi` 每个方法的最后一个可选参数是 `AbortSignal`（写操作一般不带——用户点下去就让它跑完）；`useResource` 每次装载新建 `AbortController` 并把 signal 交给页面 `load(signal)` → 透传到 `rpc.call`，依赖变化（换页 / 换筛选）、卸载、被新请求顶掉时 abort 旧的。被取消的请求不算错误（`signal.aborted` / `AbortError` / `code === 'aborted'` 静默丢弃，不挂错误条）。宿主 handler 在 `signal.aborted` 时直接回 `{ ok: false, error: { code: 'aborted', … } }`，不调用数据服务。
- **写路径与 actor**：`src/web/data-service.ts` 全部走既有导出——WorkItem 六个工具实例（`from` 钉死 `human:web`）经 `runtime.runWrite` 串行；产品 / 项目走 `product-project-tools`；审核决定只调注入的 `reviewDecider.decide`（`decided_by` 写死 `human:web`，与飞书卡片同一个实例）；文件走 `files-tools`。客户端不传也不该传 `from` / `decided_by`（`tests/client/api.spec.ts` 钉着 payload 里没有这两个键）；客户端的 `WEB_ACTOR` 只用于页头展示「当前身份 human:web」。
- **宿主接线（dev09 的活，不在本卡）**：在组装好的 `db` / `runtime` / `reviewDecider` / `files` 上调一次 `registerDevCompanyWebChannel(ctx, deps)`（`src/web/channel.ts`）即注册 channel `/dev-company`，返回 `{ service, channel }`；它有 `ctx.inject(['connection'], …)` 形式与「已就绪 `ctx.connection`」两条路，两条都没有（headless / CLI）时静默跳过、不报错。通道的生命周期挂在调用方 ctx 的 effect 上（`connection.rpc.handle` 返回 disposer）。
- **五条 hash 路由**（`src/client/routes.ts`，纯函数、不碰 window）：`#/products`、`#/products/:productId/projects`、`#/projects/:projectId/board`（`?to=…&state=…`）、`#/projects/:projectId/workitems/:workitemId`、`#/inbox`。空 hash / 认不出的路径一律落产品列表；`to` 为空串、`state` 不在六个状态里的 query 都当没传；生成 query 顺序固定 `to` 在前、`state` 在后。看板筛选放 URL 而不是组件状态，是为了复制链接 / 刷新 / 重挂还原同一视图（`panel.tsx` 订阅 `hashchange`，挂载时把空 hash 用 `replaceState` 规范成 `#/products`）。
- **面板壳的两个小口径**（`panel.tsx`）：① 从看板点进详情再点「← 看板」时把进详情前看板上的 `to` / `state` 筛选带回去（`lastBoardFilters` 记住最近一次看板路由的筛选；深链接直接开详情时回跳是不带筛选的看板）；② 「项目」页签不再做 disabled——进过项目列表就回到那个产品，深链接直接开看板 / 详情（没有 productId）时跳产品列表。
- **四态与轮询**：`src/client/use-resource.ts` 的 `useResource` 收口——首次装载与换依赖 → `loading`（页面画骨架）；装载成功 → `ready`（空数据由页面画空态）；首载失败 → `error`（错误条 + 重试）；**已有数据时刷新失败 → 保留旧数据 + 挂错误条**；15s 静默轮询与写后 `reload()` 走 `refresh` 模式，迟到结果按「代数」丢弃。轮询不重挂列表与弹窗节点，所以输入焦点、草稿与滚动位置自然保住（jsdom 里用节点同一性 + `document.activeElement` 断言）。
- **五页要点**：产品页（名称 + `product_id`、`git_url`、项目数、更新时间；`product_id` 用领域常量 `PRODUCT_ID_PATTERN` 本地校验；点行进项目列表）；项目页（`seq_no` / 名称 + `project_id` / 状态徽标 / 更新时间 / 打开看板；按状态筛选用 `projects.list` 的 `status` 过滤；关闭项目二次确认）；看板页（6 列顺序取 `WORKITEM_STATES`、列内 `created_at` 升序、`done` / `cancelled` 默认折叠；卡片显示 `to` / 需审核 / 未满足依赖的「被 W-n 阻塞」/ 更新时间；**`in_review` 且 `requires_review` 的卡片直接挂行内通过 / 驳回**（AC③：看板与收件箱都能通过 / 打回并立即刷新）；卡片容器是**普通 `div`**（评审 minor：`role="button"` 的子节点按 WAI-ARIA 是 presentational，会把卡里嵌的按钮 / textarea 从可访问性树里挤掉），打开详情的是标题那颗 `<button type="button">`（`card-open-<id>`），审核表单内部 `stopPropagation`、点审核控件不跳详情）；详情页（头部 + 输入区 + 输出区 + 依赖区；取消 / 通过 / 驳回 / 提交输出 / 编辑 `blocked_by`；驳回 reason 必填、提交输出 `output_content` 必填；写失败留在原表单不丢输入）；收件箱页（待审核 = `requires_review` 且 `in_review`、待我处理 = `to = human:web` 且 `queued` / `working`）。
- **审核表单只有一份**（`src/client/review-actions.tsx` 的 `ApproveRejectForm`）：详情页、看板卡片、收件箱行内共用；驳回 reason 必填（空着只在本地拦、不发请求）、成功后 `onDone()` 立即刷新、失败保留 reason 与错误提示（`审核失败：…`）；`testIds` 让三处 testid 互不撞号（详情页缺省一套、看板 `board-*`、收件箱 `inbox-*`）。
- **阻塞判定**（`src/client/workitem-helpers.ts`）：依赖指向的工单状态是 `done` 或 `cancelled` 才算已满足；当前项目列表里读不到的依赖按未满足算（宁可显示阻塞，不误报解锁）。
- **宿主半返工口径**（评审 minor）：`workitems.list` 的 `limit` 走领域层 `validateLimit`（正整数，与工具层同一份文案）；`files.list / read / upload` 三个方法也过 `argsObject`（数组 / 标量入参按 `invalid_argument` 拒）；`workitems.submit` **先预检再落盘**——工单不存在、状态门（`resolveSubmitTarget`）、承接方式门（Web 提交不带 lease，只承接人）任一没过都在写输出文件之前拒，不留「文件落了盘、工单没提交」的半截（剩下的唯一半截情形是字节已写、提交事务本身数据库出错，与新建路径的「孤儿目录」同性质）；`isWorkitemStateLiteral`（状态清单的第三份正文、无调用方）已删，状态清单只在领域层一处。
- **bundle 格式**：`scripts/build-client.mjs` 用 esbuild 打 `src/client/index.tsx`（CJS、classic JSX、只 external `react`——它在宿主共享平台模块表里，打进去会得到第二份 React），再包成 lazy-CJS factory：`window.__ModuleLoader__.load({id:<包名>,factory:require=>{var module={exports:{}};var exports=module.exports;<CJS 体>;return module.exports}});`。bundle 里只有客户端半（宿主模块如 `node:crypto` / `createDevCompanyDataService` 不许进包，测试钉着）；构建后自检格式，测试另把真实产物塞进假模块加载器物化一次（`tests/client/build-client.spec.ts`）。
- **自检**：`pnpm verify:install` 在 93 项技能资产之外再查客户端接线五项——`exports['./client']`、`files` 列出 `dist-client/client.js`、`dsh.client`（`platform: web` + `inject` 含 `connection` / `ui-layout` / `ui-sidebar`）、`scripts/build-client.mjs` 与 `build:client`，以及已构建产物的 lazy-CJS factory 格式（未构建时跳过那项并提示）。
- **口径提醒**：组件测试都需要 `// @vitest-environment jsdom` 头（既有宿主侧用例仍是 node 环境），公共脚手架在 `tests/client/harness.tsx`（原生 DOM 查询 + vitest `expect`，不引 jest-dom）。

## 锚点

- `src/client/index.tsx#apply` — 客户端入口：注册 `sidebar.panellist` 与 `main`（同一个 id / key），api 走 `ctx.connection.rpc`
- `src/client/index.tsx#inject` — 要 `slots` 与 `connection` 两个服务
- `src/client/pages/board.tsx#BoardCard` — 看板卡片：普通 `div` 容器 + 标题 `<button>` 开详情 + 行内审核表单
- `src/client/panel.tsx#DevCompanyPanel` — 面板壳：hash 路由选页、页签（含 fallback）、回跳带看板筛选、身份展示
- `src/client/routes.ts#parseHash` — 五条路由的解析与边界（空 hash / 非法 query 兜底）
- `src/client/routes.ts#hashFor` — 路由与看板筛选 → hash（可复制的链接）
- `src/client/use-resource.ts#useResource` — 四态、15s 轮询、代数丢弃、刷新失败保留旧数据与在途取消
- `src/client/api.ts#ConnectionRpcLike` — 宿主 `connection.rpc.call` 在客户端用的结构子集
- `src/client/api.ts#createRpcTransport` — 把 `connection.rpc` 包成 transport（失败 / 取消 / 结果形状的折算）
- `src/client/api.ts#createDevCompanyApi` — 十六个方法名到 transport 的映射（客户端不传 actor；signal 透传）
- `src/client/review-actions.tsx#ApproveRejectForm` — 通过 / 驳回的唯一表单（详情 / 看板卡片 / 收件箱共用）
- `src/client/workitem-helpers.ts#unresolvedBlockers` — 看板与详情共用的阻塞判定
- `src/shared/web-rpc.ts#WEB_RPC_CHANNEL` — channel 名（`/dev-company`）的唯一正文（宿主与客户端共用；`src/shared/` 零依赖约定）
- `src/web/channel.ts#registerDevCompanyWebChannel` — 把数据服务注册到 `connection.rpc.handle` 的唯一入口（dev09 接线点）
- `src/web/channel.ts#createDevCompanyRpcHandler` — `(endpoint, payload, signal) → { ok, value } | { ok: false, error }`：`endpoint` 即方法名
- `src/web/channel.ts#toRpcFailure` — 领域错误透传 `code` / `message` / `details.field`；非领域错误折 `internal` 固定文案、细节只 warn
- `src/web/data-service.ts#createDevCompanyDataService` — 十六个方法的数据服务（写路径走既有导出，actor 固定 `human:web`）
- `scripts/build-client.mjs#buildClient` — esbuild 打包 + 格式自检 + 落盘 `dist-client/client.js`
- `scripts/build-client.mjs#wrapLazyCjs` — lazy-CJS factory 包装（宿主模块系统的加载协议）
- `scripts/verify-install.mjs#verifyClientWiring` — `./client` 导出与 bundle 格式的自检
- `package.json#dsh.client` — 客户端声明（platform / inject）
- `tests/client/fake-api.ts#FakeApi` — 组件测试的内存数据通道（失败注入 / 挂起 / 调用记录与 signal）
- `tests/client/app.spec.tsx` — 路由还原、回跳带筛选、切页取消在途请求与 15s 轮询不动输入焦点
- `tests/client/board.spec.tsx` — 看板 6 列 / 折叠 / 筛选与 `in_review` 卡片行内通过 / 打回
