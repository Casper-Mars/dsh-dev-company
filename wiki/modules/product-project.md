# 模块：产品与项目（domain / tools）
这页回答：产品与项目的字段校验、seq_no 与 project_id 怎么分配、关闭项目有哪些边、tools 的写入口与列表顺序为什么这么定

## 回答什么

- `products` / `projects` 两张表已经由 store 建好，这一层加了什么、没动什么
- `product_id` 的格式与必填口径（方案 §4.2），哪些字段故意不设上限
- `project_id` 与 `seq_no` 为什么不由入参给、为什么必须在写事务里取
- 项目状态机为什么只有 `open → closed`，关项目为什么不碰 WorkItem，已关闭的项目为什么不能再新建 WorkItem
- 错误模型（`ProductProjectError`）与 `WorkitemError` 的关系
- 写的入口在哪、校验器与报错文案从哪来（为什么不在这里重写一份）
- 列表为什么是新建倒序，而不是 `workitem_list` 那种 FIFO

## 结论

- **这一层只加领域校验 + 落库映射 + 工具，不动 `src/store/`**：两张表（含外键 `projects.product_id → products(product_id)`、`UNIQUE(product_id, seq_no)`、`CHECK(seq_no >= 1)`、`CHECK(status IN ('open','closed'))`）随 dev01 的 store 卡已在库里。表口径见 [store](store.md)；本层的三个文件是 `src/domain/product-project.ts`（实体 / 状态机 / 校验入口 / 错误类）、`src/tools/product-project-rows.ts`（行 ↔ 实体，不开事务）、`src/tools/product-project-tools.ts`（五个工具 + 两个写入口）。
- **校验器与报错文案不在这里重写**（结构评审 major 的收口）：文本 helper 用 `validation.ts` 的 `requireText` / `optionalText`，传 `invalid` 把错误类换成 `ProductProjectError`（缺省仍是 `WorkitemError`）；`describeValue` 与状态迁移失败的措辞用 `error-text.ts` 的共享构造（工单传 `工单` + `state`，项目传 `项目` + `status`）；行取值三件套（`asRecord` / `textOf` / `nullableTextOf`）在 `src/tools/row-values.ts`。**同一份实现，两处只 import**——想改文案或取值口径，改共享文件，别在别处再抄一遍。
- **`product_id` 必填 + 格式**：去首尾空白后校验 `^[A-Za-z][A-Za-z0-9_-]{0,31}$`（方案 §4.2：格式同平台原实现）；报错里回显正则与收到的值（`field = 'product_id'`），模型能自己改对。`name` / `git_url` 必填（store 那两列 NOT NULL，平台原实现也必填），`description` / `license` 可选——空白按没带、落库是 NULL 不是空串。**故意不设长度上限、不校验 git_url 的 URL 形态**：方案没规定，别替方案收紧（口径同 dev02 的 WorkItem 校验）。
- **`project_id` 与 `seq_no` 不由入参给**：方案 §4.3 的弹窗只收 `name` / `context_md`（产品由路由 `#/products/:productId/projects` 固定），所以 `project_create` 只收 `product_id` / `name` / `context_md`；`seq_no = COALESCE(MAX(seq_no), 0) + 1`（按 `product_id` 分组），`project_id` 由一个拼法得出：`<product_id>-<seq_no>`（`projectIdOf`）——拼法照平台原实现，已按 **Leader 追认（2026-12-20，非人工拍板）** 补记进方案第六节（要改口径只动 `projectIdOf` 一处）。**seq_no 只在写事务里取**：`MAX+1` 只有在持写锁（`BEGIN IMMEDIATE`）时才稳定，否则并发建项目会撞 `UNIQUE(product_id, seq_no)`；因为 id 由 seq 拼出，`writeProject` 的 id 生成器在同一次事务里把 `seq_no` 交给 `plan`（同一个闭包对象）。关掉的项目占的号不复用（MAX 看的是全表，不是只看 open 的）。撞上已有行只可能是有人绕过写入口手插了数据——报 `conflict`，不静默覆盖。
- **项目状态只有 `open → closed` 一条边**（方案 §4.3 只列「关闭项目」），`closed` 是终态：方案里没有「重开项目」（平台原实现有 reopen，不在本设计里），别顺手加边（`PROJECT_TRANSITIONS` 被单测钉死）。关闭写 `status='closed'`、`closed_at` 与 `update_time`（`create_time` 不动）；已关闭再关报 `invalid_transition`，不存在的项目报 `not_found`。**关项目不读也不改 WorkItem**：方案没有 `force` 取消活动任务的语义，别替它加（要级联等方案裁定）。
- **已关闭的项目不能再新建 WorkItem**（**Leader 追认，2026-12-20，非人工拍板**；与平台原实现一致）：判在 `workitem_create` 里——它用 `readProject` 一次拿到「项目在不在 + 状态」，不存在报 `invalid_argument`、`closed` 报 `WorkitemError('project_closed')`（`field = 'project_id'`，消息里带项目 id）。**只拦新建**：已有工单的 `update` / `submit` / `cancel` 与 `workitem_list` 照常（方案 §4.3 与第六节都记了这一句）。
- **错误模型**：所有失败抛 `ProductProjectError`——`code`（`invalid_argument` / `invalid_transition` / `not_found` / `conflict` / `corrupt`）+ `field` + 带字段名与收到值的 `message`，形状与 `WorkitemError` 一致、code 词表同口径（少 `blocked_by_cycle` 与 `project_closed`——后者是 WorkItem 那边的码）。**不合并成一个类**：`WorkitemError` 已随 dev02 合入并被测试按 `instanceof` 断言，改它的父类属于跨卡重构；接线层按 `code` + `field` 分支即可。`corrupt` 只出现在读路径：`projects.status` 读出来不是 open / closed（有人绕过写入入口改了库），不静默兜底。
- **写路径两个导出入口**：`writeProduct(db, productId, plan)` 与 `writeProject(db, projectId | () => id, plan)`，口径同 `writeWorkitem`——一个 `BEGIN IMMEDIATE` 事务里「读现状 → `plan` 校验并给出整行 → 落库 → 读回」，`plan` 抛错整笔回滚。三个写工具（`product_create` / `project_create` / `project_close`）都只经过它们；后续的改产品 / 重开项目也走同两个入口，**别在工具外另开写事务或直接写这两张表**（那样绕开事务与校验）。产品 / 项目写**不在 dev03 的 WorkItem 串行队列内**（方案 §2.5 只约束 WorkItem 写；要纳入由接线卡决定，见 [runtime](runtime.md)）。
- **列表顺序是新建倒序**（`create_time DESC`，同时间按业务 id 定序）：页面要的是「最新在前」。这与 `workitem_list` 的 FIFO（`created_at ASC`）不同——那份顺序是派发队列的顺序，不是页面的顺序；两者别互相「对齐」。`project_list` 可按 `product_id` 与 `status` 过滤（§4.3 的筛选），查不到返回空数组不报错；`product_list` 没有过滤（§4.2 没有筛选）。
- **已知口径差异（留接线卡统一，本卡不改）**：`project_list` 把 `product_id: null` / `status: null` 当「没给这个过滤」（`validateProjectList` 显式把 `null` 折成 `undefined`），而 `workitem_list` 对 `product_id: null` 是 `invalid_argument`（`requireText` 拒非字符串）。两个工具对 `null` 的处理不一致——Web / 接线层传参时**省略字段**，别传 `null`；统一口径归接线卡。
- **工具名**：`product_create` / `product_list` / `project_create` / `project_list` / `project_close`（已按 Leader 追认补记进方案第六节）。方案原先只写了 Remote 方法名（`products.list / create`、`projects.list / create / close`），这里按 `workitem_*` 的单数惯例定名，接线卡按同名注册即可。
- **与 WorkItem 的衔接**：`workitem_create` 通过 `readProject` 判「项目在不在 + 有没有关」（外键也会拦不存在，但报错不如自己查的清楚）；项目必须由本层建出来才挂得上 WorkItem——`tests/product-project-tools.spec.ts` 把两个模块串起来验过（先拒后建、关后拒建、关后已有工单照常维护）。
- 事实源在 `src/domain/product-project.ts`、`src/domain/error-text.ts`、`src/domain/validation.ts`、`src/tools/product-project-*.ts`、`src/tools/row-values.ts` 与 `tests/product-project-*.spec.ts`；方案口径见 `docs/tech-design-workitem-v1.6.md` §4.2 / §4.3 / 第六节。

## 锚点

- `src/domain/product-project.ts#PRODUCT_ID_PATTERN` — product_id 的格式正则，校验报错里回显它
- `src/domain/product-project.ts#Product` — products 一行的字段与 `null` 语义
- `src/domain/product-project.ts#Project` — projects 一行的字段（`seq_no` / `status` / `closed_at`）
- `src/domain/product-project.ts#PROJECT_TRANSITIONS` — 项目状态图只有 open → closed，closed 是终态
- `src/domain/product-project.ts#assertProjectTransition` — 非法迁移抛 invalid_transition（措辞来自共享的 transitionFailure）
- `src/domain/product-project.ts#projectIdOf` — project_id = `<product_id>-<seq_no>`（Leader 追认后补记进方案第六节）
- `src/domain/product-project.ts#ProductProjectError` — 错误模型（code / field / message），与 WorkitemError 同形状
- `src/domain/product-project.ts#validateProductCreate` — product_id / name / git_url 必填，description / license 可选
- `src/domain/product-project.ts#validateProjectCreate` — 项目创建只收 product_id / name / context_md
- `src/domain/product-project.ts#validateProjectList` — project_list 的 product_id / status 过滤校验（null 折成没给）
- `src/domain/error-text.ts#transitionFailure` — 状态迁移失败的措辞只有一份（传实体名词与字段名）
- `src/domain/error-text.ts#describeValue` — 报错里回显收到的值（截断 40 字符）
- `src/domain/validation.ts#requireText` — 文本 helper 参数化：`options.invalid` 换错误类，缺省仍是 WorkitemError
- `src/domain/validation.ts#TextValidationOptions` — `trim` 与 `invalid` 两个选项
- `src/tools/product-project-tools.ts#createProductProjectTools` — 五个工具的唯一构造入口（写都走导出的两个入口）
- `src/tools/product-project-tools.ts#writeProduct` — 导出的产品写入口（串行队列包装可复用）
- `src/tools/product-project-tools.ts#writeProject` — 导出的项目写入口（事务里分配 seq_no 与 project_id）
- `src/tools/product-project-rows.ts#nextProjectSeqNo` — MAX+1 必须在写事务里取，否则撞 UNIQUE(product_id, seq_no)
- `src/tools/product-project-rows.ts#readProject` — 项目在不在 + 状态，`workitem_create` 用它判 closed
- `src/tools/product-project-rows.ts#persistProject` — projects 整行落库（含 closed_at）
- `src/tools/row-values.ts` — 文件级：`asRecord` / `textOf` / `nullableTextOf` 的共享实现（两个 `*-rows.ts` 都只 import）
- `src/domain/workitem.ts#WorkitemError` — `project_closed` 这个码加在 WorkItem 的错误码里（只由 `workitem_create` 抛）
- `docs/tech-design-workitem-v1.6.md#六、实现` — 方案第六节：表字段、产品 / 项目五个工具与 project_id 拼法（已按 Leader 追认补记）
- `wiki/modules/store.md` — 文件级：两张表的结构与迁移口径
- `tests/product-project-domain.spec.ts` — 文件级：product_id 格式、必填 / 可选、状态机与 projectIdOf
- `tests/product-project-tools.spec.ts` — 文件级：建 / 列 / 关三条路径、seq_no 递增、closed_at、过滤、写入口与「关闭后拒建 WorkItem」
