# 模块：WorkItem runtime（串行队列与租约）
这页回答：WorkItem 写操作的单写者串行队列、认领 CAS、租约续租 / 过期回收 / 重启回收与 submit 的 lease 匹配为什么这么定，改哪里不会踩到别的东西

## 回答什么

- 写操作为什么排一条串行队列，队列与事务各管什么
- **整个 Host 为什么只能建一个 runtime 实例**、按请求 / 会话各建一个会怎样
- 认领 CAS 怎么判成功 / 失败，「一会话一条 working」在哪一层拦
- 租约怎么续、过期怎么回收、重启回收为什么不看 `lease_until`、派发失败怎么释放认领
- `lease_lost` 由哪一层判、什么算不匹配、为什么排在状态门后面
- 哪些写走 `writeWorkitem`、哪些是 runtime 的条件 UPDATE
- 会话 live 探针由谁提供、没接线时缺省什么

## 结论

- **单写者门面是 runtime，不是 tools**：`src/runtime/workitem-runtime.ts` 的 `createWorkitemRuntime` 建出六个工具的异步写方法 + 认领 / 续租 / 回收，全部排同一个 `SerialQueue`（`src/runtime/serial-queue.ts`）。队列管**操作顺序**（FIFO；前一个任务连同它 await 的异步段跑完，下一个才开始），`withImmediateTransaction` 管**事务原子性**（`BEGIN IMMEDIATE`、同步闭合）——「一次只执行一个事务」是两者叠加。`createWorkitemTools` 仍是同步原语，直接调它**不经队列**；接线（dev09）与调度（dev04）要走 runtime 的异步方法或 `runWrite`。
- **整个 Host 只构造一个 `createWorkitemRuntime` 实例**（接线不变量，已由 dev09 落在 `src/wiring.ts`）：在插件激活处建**一次**（`createWorkitemRuntime({ db, from, leaseTtlMs, maxAttempts, isSessionLive })`，参数全从 `dev-domain` 的配置与宿主探针注入——见 `modules/wiring`），挂在 `ctx.devCompany` 上；dev04 的调度循环（`claim` / `renewLeases` / `sweepExpiredLeases` / `recoverOnStartup`）、Web 数据通道、工具调用全部复用这**同一个**实例。按请求 / 按会话 / 按文件各自建实例 = 两个写者：每条队列各跑各的，单写者不变量（方案 §2.5）与 FIFO 操作顺序都会失效（事务因同步与 `BEGIN IMMEDIATE` 仍不重叠，但操作会交叉）。同步 `createWorkitemTools` 不经队列，所以接线不能绕开 runtime 直接注册它；单测里按用例自建 runtime 可以，**生产路径只能有一个实例**；一次性构造守卫**加在接线层（dev09），别塞进 `createWorkitemRuntime`**——现有用例会在同一个 `db` 对象上建两个 runtime，重启用例还会换连接打开同一路径，构造处判会误伤；确需在构造处判就用 `db` 对象维度的 `WeakSet`（同一连接对象只允许建一个），并同步改那两条用例。
- **队列不允许嵌套**：在 `runWrite` 回调里再调 runtime 的写方法会 reject `SerialQueueReentrancyError`（用 `AsyncLocalStorage` 识别同一异步上下文，避免等自己死锁）。要组合多个写动作，加一个 runtime 方法或在回调里直接调同步 tools / `writeWorkitem`，别在 `runWrite` 里套 runtime 方法。
- **认领 CAS**：`claim(id)` 在一个 `BEGIN IMMEDIATE` 里：读现状 → 预检（必须 `queued`；同 `(project_id, to)` 已有 working 就 `session_busy`）→ `UPDATE ... WHERE id = ? AND state = 'queued'` 看 `changes === 1` → 读回。失败返回 `{ claimed: false, reason }`（`not_found` / `not_queued` / `session_busy` / `conflict`），**不抛错**；只有 id 入参非法抛 `invalid_argument`。预检把撞 `ux_workitems_session_working` 变成可判定的 `session_busy`，唯一索引仍是第二道保险。**候选筛选（human 承接不派发、`blocked_by` 是否满足）归调度器（dev04），不归 claim**——claim 只管 `queued → working` 这一条边与同会话占用。
- **认领写什么**：`state='working'`、`lease_id`（`nextLeaseId` 注入，缺省 `lease_<uuid>`）、`lease_until = now + lease_ttl`（`leaseTtlMs` 取值 1..24h（`MAX_LEASE_TTL_MS`），缺省 60s；超出或非正整数构造时报 `invalid_argument` / `field = 'lease_ttl'`）、`attempt = attempt + 1`、`started_at = now`（每次认领刷新）、`updated_at = now`；时钟与 lease_id 都在事务里取。
- **续租**：`renewLeases()` 先读全部带 `lease_id` 的 working，在队列外按顺序问注入的 `isSessionLive({ project_id, to })` 探针（可同步可 async），再把 live 的那些放进队列做 `UPDATE ... WHERE id = ? AND state = 'working' AND lease_id = ?`——**只续快照时那条租约**，探针期间被回收 / 重新认领换了 lease_id 的不动。`lease_id` 不变，`lease_until = now + ttl`，`updated_at = now`。没接线时探针缺省永远 false：不续租，过期后回收，不会把租约挂死在 working。
- **过期回收 / 重启回收**：`sweepExpiredLeases()`（tick）只扫 `state='working' AND lease_until IS NOT NULL AND lease_until < now`（**严格小于**，恰好等于不算过期）；`recoverOnStartup()`（Host 启动）扫**全部** working——上一进程的租约在本进程不可信，不看 `lease_until`。同一套分支：`attempt < max_attempts` → 清 `lease_id` / `lease_until` 回 `queued`（attempt、started_at 保留）；`attempt >= max_attempts` → `failed`、`reason = 'lease_expired'`、写 `finished_at`、清租约。整批一个事务，按 `created_at, id` 顺序，返回 `{ requeued, failed }` 的 id 列表（回 queued 的下次认领再 attempt+1）。
- **派发失败释放认领**：`releaseLease(id, leaseId)` 给调度器（dev04）在 ensureSession / followup 失败后用（方案 §2.2 / §2.5，Leader 追认 2026-12-20）。同样排队 + `BEGIN IMMEDIATE`：读现状 → 预检（必须 working；`lease_id` 必须等于当前那条）→ 按 `attempt / max_attempts` 分支出下一版 → 条件 UPDATE `WHERE id = ? AND state = ? AND lease_id = ?` → 读回。**两个分支**（与过期回收的同名分支同形）：`attempt < max_attempts` → 清 lease 回 `queued`（`attempt` / `started_at` 保留，下次认领再 +1）；`attempt >= max_attempts` → `failed` + `reason = 'dispatch_failed'`（`DISPATCH_FAILED_REASON`，与 `lease_expired` 区分）+ `finished_at` + 清 lease。返回 `{ released: true, state: 'queued' | 'failed', workitem }` 或 `{ released: false, reason }`（`not_found` / `not_working` / `lease_mismatch` / `conflict`），**不抛错**；状态门先于 lease 匹配（工单已回 queued 时报 `not_working`）。释放没命中时 lease 到期后仍由过期回收兜底，不会挂死在 working。调度策略（候选筛选、会话粒度、单飞 pass、五种触发）不在这页，见 `wiki/modules/dispatch.md`。
- **`lease_lost` 在工具层判，不在 runtime 判**：非 human 承接的工单在 `working` 上 `workitem_submit` / `workitem_update` 时，`lease_id` 必填（缺了 `invalid_argument`），且必须等于当前行的 `lease_id`；不等抛 `WorkitemError('lease_lost')`（`field = 'lease_id'`，平台 409 语义，HTTP / 平台码映射归接线），整笔回滚、不落库。**状态门先于 lease 匹配**：agent 从非 working 提交仍报 `invalid_transition`（状态图那一条）；human 承接（`human` / `human:*`）不要求租约。租约过期回收 / 重新认领会清掉或换掉 `lease_id`，旧租约再来就是不匹配。**空串 / 纯空白 `lease_id` 先被 `optionalText` 当「没带」**（trim 后为空）：agent 承接在 `working` 上 submit / update 随即按缺失报 `invalid_argument`，不是 `lease_lost`；只有带上非空值且与当前 lease 不匹配才是 `lease_lost`。
- **写入口分工**：业务写（create / update / submit / cancel）在 runtime 队列里调同步工具，工具内部仍只经 `writeWorkitem`；认领 / 续租 / 回收是方案 §2.2 / §2.5 明写的**条件 UPDATE**（`rowsAffected` 判命中，方案：串行队列是第一道保险，CAS 与唯一索引是第二道），在 runtime 自己开 `BEGIN IMMEDIATE`（回收复用 `readWorkitem` / `persistWorkitem` 与领域 `assertTransition`）。两处都不另开连接、不绕开领域状态机。
- **方案没写死、本卡先定的口径（交付说明里列为待 Leader 裁定）**：`lease_lost` 的错误形状（上一条）；回收入口拆成 `sweepExpiredLeases()` / `recoverOnStartup()` 两个方法（tick 与 Host 启动分开，调用时机归 dev04）；探针入参 `{ project_id, to }` 且允许 async；`runWrite` 作为后续写操作共用队列的扩展口。**审核决定（`src/runtime/review.ts`）已经走 `runWrite`**：`decide` 在队列回调里经 `writeWorkitem` 落库，决定后的会话唤醒在队列**外**调（钩子会再进 runtime，放回调里会撞队列重入），口径见 [review](review.md)。**产品 / 项目写（`writeProduct` / `writeProject`）不在本卡队列内**——方案 §2.5 只约束 WorkItem 写，要纳入等接线卡决定。
- 事实源在 `src/runtime/`、`src/tools/workitem-tools.ts` 与 `tests/workitem-runtime.spec.ts` / `tests/serial-queue.spec.ts`；方案口径见 `docs/tech-design-workitem-v1.6.md` §2.2 / §2.3 / §2.5。

## 锚点

- `src/runtime/workitem-runtime.ts#createWorkitemRuntime` — runtime 的构造入口：六个异步写方法 + 认领 / 续租 / 回收共用一条串行队列；整个 Host 只建一次（生产路径一个实例）
- `src/runtime/workitem-runtime.ts#WorkitemRuntime` — runtime 门面（写排队、读透传、runWrite 扩展口）
- `src/runtime/workitem-runtime.ts#WorkitemRuntimeDeps` — `leaseTtlMs` / `maxAttempts` / `isSessionLive` 三处由接线层从配置与探针注入（dev09 落，构造处不含一次性守卫）
- `wiki/modules/wiring.md` — 接线层：谁建这个实例、`leaseTtlMs` / `maxAttempts` / `isSessionLive` 从哪来
- `src/runtime/workitem-runtime.ts#ClaimOutcome` — 认领结果：成功带整行，失败带 not_found / not_queued / session_busy / conflict
- `src/runtime/workitem-runtime.ts#LeaseSweepResult` — 一次回收的 requeued / failed id 列表
- `src/runtime/workitem-runtime.ts#ReleaseOutcome` — 派发失败释放认领的结果：成功带 state（queued / failed）与整行，失败带 not_found / not_working / lease_mismatch / conflict
- `src/runtime/workitem-runtime.ts#DISPATCH_FAILED_REASON` — 派发失败到上限落 failed 时的固定 reason（dispatch_failed）
- `wiki/modules/dispatch.md` — 上层调度器：候选筛选、会话粒度、五种触发时机与派发失败回退
- `src/runtime/workitem-runtime.ts#SessionLiveProbe` — 会话 live 探针：dev04 提供，缺省永远 false
- `src/runtime/workitem-runtime.ts#DEFAULT_LEASE_TTL_MS` — lease_ttl 缺省 60s
- `src/runtime/workitem-runtime.ts#MAX_LEASE_TTL_MS` — lease_ttl 上界 24h（超出报 invalid_argument / field='lease_ttl'）
- `src/runtime/workitem-runtime.ts#LEASE_EXPIRED_REASON` — 到上限落 failed 时的固定 reason（lease_expired）
- `src/runtime/serial-queue.ts#SerialQueue` — FIFO 串行队列：前一个任务（含 await 段）结束才跑下一个
- `src/runtime/serial-queue.ts#SerialQueueReentrancyError` — 队列任务里嵌套调同一个队列会被拒，避免死锁
- `wiki/modules/review.md` — `runWrite` 的下一个使用者：审核决定（队列内落库、队列外唤醒）
- `src/domain/workitem.ts#WorkitemError` — lease_lost 是 WorkItem 的错误码之一（409 语义，工具层抛；submit / update 共用同一报错形状；不锚定私有 helper `leaseLost`，免得改名时锚点腐化）
- `docs/tech-design-workitem-v1.6.md#2.5 并发与租约` — 方案 §2.5：单写者 / 认领 CAS / 租约续租与回收 / 提交校验
- `AGENTS.md#仓库结构` — 仓库结构表已挂 src/runtime/
- `tests/workitem-runtime.spec.ts` — 文件级：并发认领、租约续租 / 过期回收 / 重启回收、lease_lost、串行队列与无交叉事务
- `tests/serial-queue.spec.ts` — 文件级：FIFO、单并发、失败不卡队列、嵌套调用被拒
