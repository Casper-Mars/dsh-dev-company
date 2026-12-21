# 模块：Web 管理面板与数据通道（web-client）

这页回答：管理面板怎么挂到 DSH Web GUI 上、五页与路由的数据从哪来、为什么数据通道是自有 HTTP 路由而不是 Typert Remote、bundle 是什么格式。

## 回答什么

- 客户端入口注册了哪两个 slot、组件怎么拿到数据通道（不碰 `ctx`）
- 五条 hash 路由、看板筛选为什么写进 URL query
- 四态与 15s 轮询收在哪、为什么轮询不打断输入焦点
- 写操作 actor 固定 `human:web` 落在哪一侧
- 数据通道是插件自有精确 Fetch 路由（不是 Typert Remote）——方案 §4.1 写的「读取全部走 Typert Remote」在此处的事实修正与理由
- `dist-client/client.js` 的 lazy-CJS factory 格式与构建自检
- 宿主装配（dev09）要接的那一个函数

## 结论

- **挂载（方案 §4.1）**：`src/client/index.tsx` 是 `dsh.client` 插件的浏览器半，`package.json` 的 `dsh.client`（`platform: web`、`inject: [ui-layout, ui-sidebar]`）与 `exports["./client"]`（`dist-client/client.js`）由宿主 `ClientModuleRegistry` 扫出来。`apply(ctx)` 只要 `slots` 服务，注册两处：`sidebar.panellist`（list，`id = dev-company`、`label = 研发公司`、渲染图标）与 `main`（keyed，`key = dev-company`，渲染面板本体）。`id` 与 `key` 必须是同一个值——宿主 `AppFrame` 用侧栏入口 id 去 `renderSlot('main', …, { entryKey: panelId })`。
- **数据注入**：组件拿不到 `ctx`（slots 的硬规矩）。`DevCompanyApi` 在 `apply` 里建一次，经注册项的 `inject: () => ({ api })` face 传进 `DevCompanyPanel`，所以页面组件只认 `{ api, navigate }`，测试直接塞 fake（`tests/client/fake-api.ts`），不碰网络也不起宿主。
- **数据通道（事实修正，不是 Leader 裁定）**：方案 §4.1 / §4.8 写「读取全部走 Typert Remote」，实现选的是**插件自有的精确 Fetch 路由** `POST /api/dev-company/rpc`（`ctx.connection.fetch.register`，见 `src/web/channel.ts`）+ JSON 信封 `{ ok, value } | { ok, error }`。理由：Typert 的客户端严格描述符由仓库内生成器产出、并由 `@deepseek-ai/dsh-api-remotes` 显式装配，包外插件产不出可被 Client 接受的描述符；精确 Fetch 路由是官方给功能包的口子，走同一套认证 / 信任栅栏。方法名（`products.list` / `workitems.create` / `reviews.decide` … 十六个）与方案 §4.8 清单同名，见 `src/web/data-service.ts` 的 dispatch 表。
- **写路径与 actor**：`src/web/data-service.ts` 全部走既有导出——WorkItem 六个工具实例（`from` 钉死 `human:web`）经 `runtime.runWrite` 串行；产品 / 项目走 `product-project-tools`；审核决定只调注入的 `reviewDecider.decide`（`decided_by` 写死 `human:web`，与飞书卡片同一个实例）；文件走 `files-tools`。客户端不传也不该传 `from` / `decided_by`（`tests/client/api.spec.ts` 钉着 payload 里没有这两个键）。
- **宿主接线（dev09 的活，不在本卡）**：`src/plugin.ts` / `src/index.ts` 在组装好的 `db` / `runtime` / `reviewDecider` / `files` 上调一次 `registerDevCompanyWebChannel(ctx, deps)` 即挂上路由（没有 `connection` 服务的宿主自动跳过、不报错）。`cordis.patch.yml` 要让 `dsh.client` 这半被 Loader 扫到（客户端 bundle 靠包 manifest 的组合，不靠 patch 加新插件 id）。
- **五条 hash 路由**（`src/client/routes.ts`，纯函数、不碰 window）：`#/products`、`#/products/:productId/projects`、`#/projects/:projectId/board`（`?to=…&state=…`）、`#/projects/:projectId/workitems/:workitemId`、`#/inbox`。空 hash / 认不出的路径一律落产品列表；`to` 为空串、`state` 不在六个状态里的 query 都当没传；生成 query 顺序固定 `to` 在前、`state` 在后（方便比对链接）。看板筛选放 URL 而不是组件状态，是为了复制链接 / 刷新 / 重挂还原同一视图（`panel.tsx` 订阅 `hashchange`，挂载时把空 hash 用 `replaceState` 规范成 `#/products`）。
- **四态与轮询**：`src/client/use-resource.ts` 的 `useResource` 收口——首次装载与换依赖 → `loading`（页面画骨架）；装载成功 → `ready`（空数据由页面画空态）；首载失败 → `error`（错误条 + 重试）；**已有数据时刷新失败 → 保留旧数据 + 挂错误条**（不切骨架、不清列表）；15s 静默轮询与写后 `reload()` 都走 `refresh` 模式，迟到结果按「代数」丢弃（换依赖 / 卸载后旧 Promise 不写状态）。轮询不重挂列表与弹窗节点，所以输入焦点、草稿与滚动位置自然保住（jsdom 里用节点同一性 + `document.activeElement` 断言，见 `tests/client/app.spec.tsx`）。
- **五页要点**：产品页（名称 + `product_id`、`git_url`、项目数、更新时间；`product_id` 用领域常量 `PRODUCT_ID_PATTERN` 本地校验；点行进项目列表）；项目页（`seq_no` / 名称 + `project_id` / 状态徽标 / 更新时间 / 打开看板；按状态筛选用 `projects.list` 的 `status` 过滤；关闭项目二次确认）；看板页（6 列顺序取 `WORKITEM_STATES`、列内 `created_at` 升序、`done` / `cancelled` 默认折叠；卡片显示 `to` / 需审核 / 未满足依赖的「被 W-n 阻塞」/ 更新时间；新建 WorkItem 弹窗）；详情页（头部 + 输入区 + 输出区 + 依赖区；取消 / 通过 / 驳回 / 提交输出 / 编辑 `blocked_by`；驳回 reason 必填、提交输出 `output_content` 必填；写失败留在原表单不丢输入）；收件箱页（待审核 = `requires_review` 且 `in_review`、待我处理 = `to = human:web` 且 `queued` / `working`，行内通过 / 驳回）。
- **阻塞判定**（`src/client/workitem-helpers.ts`）：依赖指向的工单状态是 `done` 或 `cancelled` 才算已满足；当前项目列表里读不到的依赖按未满足算（宁可显示阻塞，不误报解锁）。
- **bundle 格式**：`scripts/build-client.mjs` 用 esbuild 打 `src/client/index.tsx`（CJS、classic JSX、只 external `react`——它在宿主共享平台模块表里，打进去会得到第二份 React），再包成 lazy-CJS factory：`window.__ModuleLoader__.load({id:<包名>,factory:require=>{var module={exports:{}};var exports=module.exports;<CJS 体>;return module.exports}});`。构建后自检格式（`checkBundleFormat`），测试另外把真实产物塞进假模块加载器里物化一次，断言导出 `apply` / `inject`（`tests/client/build-client.spec.ts`）。
- **自检**：`pnpm verify:install` 在 93 项技能资产之外再查客户端接线五项——`exports['./client']`、`files` 列出 `dist-client/client.js`、`dsh.client`（`platform: web` + 两个 inject 包）、`scripts/build-client.mjs` 与 `build:client`，以及已构建产物的 lazy-CJS factory 格式（未构建时跳过那项并提示）。
- **口径提醒**：组件测试都需要 `// @vitest-environment jsdom` 头（既有宿主侧用例仍是 node 环境），公共脚手架在 `tests/client/harness.tsx`（`closest` 式原生 DOM 查询 + vitest `expect`，不引 jest-dom）。

## 锚点

- `src/client/index.tsx#apply` — 客户端入口：注册 `sidebar.panellist` 与 `main`（同一个 id / key）
- `src/client/index.tsx#inject` — 只要 `slots` 服务
- `src/client/panel.tsx#DevCompanyPanel` — 面板壳：hash 路由选中页面、页签与 `hashchange` 订阅
- `src/client/routes.ts#parseHash` — 五条路由的解析与边界（空 hash / 非法 query 兜底）
- `src/client/routes.ts#hashFor` — 路由与看板筛选 → hash（可复制的链接）
- `src/client/use-resource.ts#useResource` — 四态、15s 轮询、代数丢弃与刷新失败保留旧数据
- `src/client/api.ts#createHttpTransport` — 走 `api/dev-company/rpc` 信封的 transport
- `src/client/api.ts#createDevCompanyApi` — 十六个方法名到 transport 的映射（客户端不传 actor）
- `src/web/rpc.ts#handleDevCompanyRpcRequest` — `POST /api/dev-company/rpc` 的信封处理器
- `src/web/channel.ts#registerDevCompanyWebChannel` — 把路由注册到宿主 Connection 的唯一入口（dev09 接线点）
- `src/web/data-service.ts#createDevCompanyDataService` — 十六个方法的数据服务（写路径走既有导出，actor 固定 `human:web`）
- `scripts/build-client.mjs#buildClient` — esbuild 打包 + 格式自检 + 落盘 `dist-client/client.js`
- `scripts/build-client.mjs#wrapLazyCjs` — lazy-CJS factory 包装（宿主模块系统的加载协议）
- `scripts/verify-install.mjs#verifyClientWiring` — `./client` 导出与 bundle 格式的自检
- `package.json#dsh.client` — 客户端声明（platform / inject）
- `tests/client/fake-api.ts#FakeApi` — 组件测试的内存数据通道（失败注入 / 挂起 / 调用记录）
- `tests/client/app.spec.tsx` — 路由还原与 15s 轮询不动输入焦点 / 不重挂列表的用例
