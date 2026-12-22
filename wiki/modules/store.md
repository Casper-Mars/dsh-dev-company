# 模块：存储层（store）
这页回答：WorkItem 存储层的六张表、迁移策略与 SQLite 连接为什么这么定

## 回答什么

- `src/store/` 三个文件各自管什么
- 为什么自管 `node:sqlite`，而不是套 `ctx.storageDomain` + `storage-sqlite`
- 六张表与 `ux_workitems_session_working` 的口径
- 迁移做什么、什么不做（约束漂移为什么抛错而不是原地收敛）
- 写事务为什么 `BEGIN IMMEDIATE`、async body 为什么进不来
- 用这一层要记住的四件事

## 结论

- **三个文件、一件事一段**：`schema.ts` 是声明（六张表 + 八个索引；表级约束写成结构化字段——主键列组、UNIQUE 列组、跨列 CHECK，因为漂移要按组比对，SQL 文本没法比）；`migrate.ts` 把库迁到声明（先比对漂移，再缺表建表 / 补列 / 建索引 / 写版本号）；`connection.ts` 管连接与写事务。没有 barrel，用哪份 import 哪份（`src/store/*.js`）。
- **为什么自管 `node:sqlite`**：方案原写 `ctx.storageDomain` + `storage-sqlite`，但那两个是 KV 领域与 KV 后端——记录按 key 存整份文档（sqlite 后端「每行存储一份文档」），领域版本兼容也不迁移物理 schema，所以没有业务列、没有部分唯一索引、没有迁移执行器；`ux_workitems_session_working`（一 session 一条 working）与增量迁移在 KV 之上不成立。偏离由**本任务 Leader 确认**（2026-12-20，不是人工拍板），已写回方案第六节，断言出处见那一行引用的 dsh `docs/subsystems/storage.zh.md`。
- **六张表**：`products` / `projects` / `workitems` / `workitem_deps` / `gate_decisions` / `im_card`。`workitems` 的列集合就是方案第一节字段 + `lease_id` / `lease_until` / `attempt` / `max_attempts` / `reason`（`blocked_by` 走 `workitem_deps` 表，不是列）；`workitems.id` 与 `product_id` / `project_id` 都是 TEXT 主键，只有 `gate_decisions.id` 是整数主键；枚举（`workitems.state` / `projects.status` / `gate_decisions.decision`）用 TEXT + CHECK；`inputs` / `outputs` 是 TEXT JSON 数组。唯一索引 `ux_workitems_session_working` 是 `(project_id, to)` 上的**部分**索引（条件 `state='working'`）：同 session 的 queued 不受限，另一个 `to` 的 working 不受限，前一条让出后可以再取一条。
- **迁移只做加表 / 加列 / 建索引 / 写 `PRAGMA user_version`**，幂等靠「先看现状再动手」（`IF NOT EXISTS` 加补列前的 `PRAGMA table_info`）。`ALTER TABLE` 改不动的差异——列类型、NOT NULL、默认值、列级与表级 CHECK、主键、唯一约束、外键、多余列、同名索引的定义——一律抛 `StoreMigrationError` 并逐条列出，**不静默放行**：否则新库会拒、老库会放，同一份声明两套行为。这类库要么重建表，要么单独写一个重建迁移。整段 DDL 在一个 `BEGIN IMMEDIATE` 事务里，失败整段回滚（版本号不涨、缺的列不补）。
- **漂移比对的范围**就是声明的六张表与八个索引：库里多出来的表或索引（别的模块建的）既不被删也不报错。补列用的填充默认值（`alterDefault`）、声明默认值与历史默认值（`legacyDefaults`）都算合法值，所以补过列或默认值改过（ALTER 改不动旧库默认值）的老库再迁一次不会被误判成漂移；新库仍按当前 `default` 建表。
- **写事务一律 `BEGIN IMMEDIATE`**：进事务就拿写锁，并发写会排在 `busy_timeout`（5s）上而不是立刻 busy，也不会出现「先读后写」升级锁失败。**body 必须同步**：node:sqlite 是同步 API，连接不能跨 await 持有事务（COMMIT 会跑在 await 之前）。两道拦：类型上 `async` 函数过不了 `withImmediateTransaction` 的签名；运行时拿到 Promise 就回滚并抛 `AsyncTransactionError`。**后果要记住**：回滚只撤销已经落库的那部分，那个 async body 在 await 之后还会继续跑、在事务外写库——拿到 `AsyncTransactionError` 的调用方应丢弃该连接（关掉重开），别继续在上面读写。
- **连接参数**：`journal_mode=WAL`、`busy_timeout=5000`、`synchronous=NORMAL`、`foreign_keys=ON`（显式打开，不依赖驱动默认；`:memory:` 库上 WAL 不生效，验 WAL 要用文件库）。**外键真的生效**：写 `workitems` 前要有对应 `projects` 行、写 `projects` 前要有 `products` 行，否则撞 `FOREIGN KEY constraint failed`。**`"from"` / `"to"` 是 SQL 保留字**：schema 里所有标识符都加双引号，自己写 SQL 时也得写 `"to"`。
- **时间列两套命名**沿用平台原表：`products` / `projects` / `gate_decisions` 用 `create_time` / `update_time`，`workitems` 用方案第一节的 `created_at` / `updated_at` / `started_at` / `finished_at`；不统一是为了字段名能按方案与原表字面查。
- **`SCHEMA_VERSION`** 写进 `PRAGMA user_version`，只用来拒绝「库比代码新」（版本号更大就抛 `StoreMigrationError`）；要不要收敛、收不了算漂移，全靠声明与现状逐项比对，不看版本号。加表 / 加列 / 加索引或改约束时 +1。
- 两张审核表各有一个行读写助手：`gate-decision-rows.ts`（`insertGateDecision` / `listGateDecisions`，写入必须和工单状态同事务，由 `src/runtime/review.ts` 保证）与 `im-card-rows.ts`（`upsertImCard` / `findImCardByMessageId` / `markImCardRendered` / `closeImCard`，一条语句一次写，不开事务）；都不改 schema、不动 `SCHEMA_VERSION`。
- 事实源在 `src/store/` 与 `tests/store-*.spec.ts`；方案口径见 `docs/tech-design-workitem-v1.6.md` 第六节。

## 锚点

- `src/store/schema.ts#TABLES` — 六张表的声明（列与表级约束都在这一份里）
- `src/store/schema.ts#INDEXES` — 八个索引，含 `ux_workitems_session_working` 部分唯一索引
- `src/store/schema.ts#TableSpec` — 表级约束为何写成结构化字段（漂移要按组比对）
- `src/store/schema.ts#ColumnSpec` — 列的声明形状，含补列用的 `alterDefault`
- `src/store/schema.ts#SCHEMA_VERSION` — 版本号只拦「库比代码新」，收敛判断不靠它
- `src/store/migrate.ts#migrate` — 迁移入口：先比对漂移，再建表 / 补列 / 建索引 / 写版本号
- `src/store/migrate.ts#StoreMigrationError` — 漂移、加不了的列、建索引失败都抛它
- `src/store/migrate.ts#detectTableDrift` — 逐项比对清单（类型 / NOT NULL / 默认值 / CHECK / 主键 / 唯一 / 外键 / 多余列）
- `src/store/migrate.ts#addColumnSql` — 补列的边界与拒绝条件
- `src/store/connection.ts#openStore` — 四个连接参数
- `src/store/connection.ts#withImmediateTransaction` — `BEGIN IMMEDIATE` 写事务与两道 async 拦截
- `src/store/connection.ts#AsyncTransactionError` — 拿到它就该丢弃连接
- `src/store/gate-decision-rows.ts#insertGateDecision` — gate_decisions 行助手：写入必须与工单状态同事务（`src/runtime/review.ts`）
- `src/store/im-card-rows.ts#upsertImCard` — im_card 行助手：一工单一卡投影的整行 upsert
- `docs/tech-design-workitem-v1.6.md#六、实现` — 方案第六节：表字段与存储偏离（确认人是本任务 Leader）
- `tests/store-schema.spec.ts` — 文件级：表 / 列 / 唯一索引的期望清单
- `tests/store-migration.spec.ts` — 文件级：幂等、老库升级、六类漂移、建索引失败
- `tests/store-connection.spec.ts` — 文件级：WAL、`BEGIN IMMEDIATE`、async body 被拒
