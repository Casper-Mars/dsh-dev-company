# 模块：会话调度器（候选、认领、会话确保与派发）
这页回答：工单怎么从 queued 变成 working 并被投给某个会话——候选怎么筛、会话怎么定、并发为什么必须单飞、派发失败怎么退、五个触发时机各做什么，以及 Leader 已裁定的那几处口径

## 回答什么

- 调度器在哪一层、和 runtime 的分工边界在哪（候选筛选为什么不归 claim）
- 候选怎么算：blocked_by 要满足到什么程度、FIFO 靠什么保证
- 「一个会话同时只派一个」靠什么拦：会话键是什么、为什么键不是 `(project_id, to)` 的简单复制
- 会话怎么确保：会话号怎么拼、三步判定、resume 为什么不重建、cwd 与 agentOptions 落在哪
- to = human 与 rolePreset 没配的角色，工单在哪一步被跳过
- ensure / followup 失败怎么退：谁清 lease、attempt 为什么不回退、清不掉会怎样
- 五个触发时机各跑哪些步骤、为什么三个带工单号的触发按项目扫而不是只扫那一张
- 两路触发并发为什么必须「pass 单飞」（不单飞会双派进同一个会话）
- 哪些口径是 Leader 已裁定的（2026-12-20，非人工拍板），写进了方案的哪几节

## 结论

- **分工**：`src/runtime/workitem-runtime.ts` 的 `claim` 只管 queued → working 这一条边与同会话占用，**不做候选筛选**；`src/runtime/dispatch.ts` 的 `createSessionDispatcher` 负责「哪些工单该派、派给哪个会话、失败了怎么退」。会话确保在 `src/runtime/session-ensure.ts`（纯逻辑 + 依赖注入，不读 `ctx`）。调度循环用的 claim / renewLeases / sweepExpiredLeases / recoverOnStartup **必须复用整个 Host 的那一个 runtime 实例**（不变量见 `wiki/modules/runtime.md`）；调度器自己也只读透传它的 `workitem_list` / `workitem_get`，不走同步工具。
- **候选**：`state=queued` 且 `blocked_by` 全部落在 `done` / `cancelled`（`DEPENDENCY_SATISFIED_STATES`）——`failed` 不解锁，得人改依赖；FIFO 就是 `listWorkitems` 的 `created_at, id` 升序，不另存顺序列（方案 §2.4：顺序 = 依赖链，无 `order_key`）。依赖读不到（外键保证不会发生）按「未满足」保守处理并 warn，不让整轮触发崩。
- **一个会话同时只派一个**：会话键 = 会话号 `<project_id>--<preset>`（有 `rolePreset` 映射时），没配 preset 的角色退回 `(project_id, to)`。**键取会话号而不是 `(project_id, to)`** 是有意的：两个角色映射到同一个 preset 时它们共用一个会话，也得互相阻塞。**闸门是「单飞 pass + 轮内不变的 working 快照」**（见下面「并发」条）：DB 的 `ux_workitems_session_working` 键是 `(project_id, to)`，**只兜同角色同项目的重复 working**，拦不住上面那种跨角色碰撞——别把那条唯一索引当成会话占用的全部保险。
- **会话**：`ensureSession` 照 kit 三步——`agents.get(会话号)` → `sessionPersistence.stat(会话号)` → `resume` / `create`；`create` 带 `sessionId`、`meta={ cwd: 工作区根, agentPreset }`、`setup` 里 mount preset；`create` / `resume` **都带 `agentOptions`**（缺了模型回合空转）。本层**绝不抛错**：任一必需步骤失败给 `undefined` + warn，调度器按派发失败退租。方案 §2.1 没列 kit 的 `workspaceRegistry` / `sessionTitle` / `permissionPresets`，这三个不接（接线层要的话由 dev09 决定）。
- **resume 的 preset 口径（Leader 追认 2026-12-20，非人工拍板；已回写方案 §2.1）**：header 记了 `agentPreset` 就按 header（解析失败只 warn、不挂 preset 继续恢复）；header 没记就**退回本次请求的 preset 并挂上**（kit 口径）。方案 §2.1 原文写的「缺失只 warn、不挂 preset」已按这条改齐。
- **session-ensure 是 kit `session.ts` 的跨仓同源实现**（三步判定、会话号分隔符、agentOptions 与 setup 的落点都照它）：`/workspace/repos/echuan` 那边的 kit 一改，这里要**手工同步**——两仓之间没有共享代码，也没有测试盯着它漂移。
- **跳过**：`to` 是人（`human` / `human:*`）→ 不建会话、不派发、工单留 `queued` 进收件箱（`human_target`）；角色在 `rolePreset` 里没配 → 跳过 + warn、不猜默认 preset（`no_role_preset`，**Leader 追认 2026-12-20，非人工拍板**，已回写方案 §2.1）；会话 busy → `session_busy`。这三条都记在 `DispatchPass.skipped` 里，不是静默丢。
- **`DispatchPass.skipped` 是「这一轮 pass 的快照」不是待办队列**：全量扫的触发（`onTick` / `onHostStartup`、不带工单号的 `onDependencyResolved`）会扫每个项目，所以其中**必然含**所有 `to=human` 的待办、所有被会话占用挡下的候选、所有没配 `rolePreset` 的角色；按项目的触发只含该项目的候选。别拿它当「还没派的工单」列表用（要看那个就查 `state=queued`）。
- **派发失败怎么退**（Leader 追认 2026-12-20，非人工拍板；已回写方案 §2.2 / §2.5）：`ensureSession` 返回 `undefined` → `ensure_failed`；followup 抛错 → `followup_failed`。两条都调 `runtime.releaseLease(id, leaseId)`，由 runtime 按 `attempt / max_attempts` 分支（与过期回收同名分支同形）：**未到上限**清 lease 回 `queued`（`attempt` / `started_at` 保留，不回退，下次认领再 +1）；**到上限**落 `failed`、`reason = 'dispatch_failed'`（与 `lease_expired` 区分）、写 `finished_at`、清 lease。释放本身没命中（`unreleased`：`not_found` / `not_working` / `lease_mismatch` / `conflict`）只 warn，且**什么都没清**：工单状态由 lease 过期回收兜底（仍是 `working` 等过期，或已被回收 / 重新认领换了 lease），或者它已在 `ensureSession` / `deliver` 的 await 期间被 cancel / 改 `blocked_by` 移走；这种情况下 `skipped` 仍记 `ensure_failed` / `followup_failed`（不另立 reason——reason 只回答「这一轮为什么没派出去」，是不是终态只看工单的 `state`）。到上限落 failed 时调度器多 warn 一条（带 `dispatch_failed`），工单不再进候选。
  - 在 `DispatchPass.skipped` 里，**到上限落 failed 的那张记 `dispatch_failed`**，与「回 queued 等重试」的 `ensure_failed` / `followup_failed` 分得开（前者是终态、不再重试）；`DispatchPass.failed` 只记**回收段**（`onTick` / `onHostStartup`）里到上限的工单。
- **五个触发时机**（方案 §2.3）各一个钩子：`onWorkitemCreated`（新工单创建）、`onDependencyResolved`（依赖变 done / cancelled）、`onReviewRejected`（审核驳回 in_review → queued）、`onHostStartup`（先 `recoverOnStartup` 回收上一进程遗留的 working，再全量扫 queued）、`onTick`（`renewLeases` → `sweepExpiredLeases` → 全量扫 queued，管续租与失败重试）。**三个带工单号的钩子按该工单所属项目扫候选、不是只扫那一张**：派发顺序是会话内 FIFO，只派指定 id 会插队。钩子不做业务校验（状态对不对、该不该派），那些都在候选与认领里判。
- **并发：pass 单飞**（`enqueuePass`）——同一个调度器实例**同一时间只跑一轮**，并发触发在内部排成 FIFO 链，各自拿到自己那一轮的结果。**不单飞时的双派窗口**：会话键是 `<project>--<preset>`（两个角色同 preset 共用一个会话），而 `claim` 的占用预检与唯一索引 `ux_workitems_session_working` 按 `(project_id, to)` 判——两轮 pass 并发时，先到那轮在 `await ensureSession` 处让出，后到那轮取到的 busy 快照里没有对方刚认领的那张，预检也看不到另一个 `to` 的占用，两张就都投进同一个会话。用例：`tests/runtime-dispatch.spec.ts` 的「同 preset 两角色 + 并发触发」（用 `runWrite` 占住 runtime 队列制造快照窗口；摘掉单飞后这条变红 = 2 条投递）。
- **单飞是实例级闸门 → 整个 Host 只建一个调度器实例**（`createSessionDispatcher` 调一次、作为服务挂上，与 runtime 同一条不变量）：按项目 / 按请求 / 按会话各建一个 = 每实例一条 FIFO 链，两个实例并发时这条闸门就失效，上一条的双派窗口又回来。
- **单飞的代价（接线层必须知道）**：① **不合并同类轮次**——五个触发各占一轮，`setInterval` 别叠加打 tick，一轮没跑完时下一轮排在链上，间隔小于一轮耗时就**逐轮堆积**（堆积的是排队项，不是并发）；② **`ensureSession` 与 `deliver` 必须自带超时**——单飞不打断在跑的那一轮，一个慢调用顶住整条链；③ **一轮挂住 = 所有触发停摆**（链上没有超时、不报错也不推进），要么等它自己返回、要么接线层加看门狗，「同类触发在飞时并入现有轮次」（in-flight 合并）留给 dev09；④ **重入被拒而非挂死**——`deliver` / `ensureSession` 等回调里再调钩子立刻 reject `DispatchReentrancyError`（与 `SerialQueue` 同口径：令牌还没 done 才算重入，轮里留下的延后回调正常排队）；⑤ **一轮抛错不挡后一轮**——只有那一轮的调用方收到 reject，链继续。用例：「一轮 pass 抛错（isSessionLive 探针抛错走 onTick 回收段）→ 后一轮照跑」「链上重入被拒而不是挂死」。
- **会话 live 探针由调度器提供**：`createSessionLiveProbe` 判 `agents.get(会话号) != null`（会话号与 `ensureSession` 同一个 `composeSessionId` 出口）；角色没配 preset 时判不出会话号，返回 `false`（与 runtime 缺省探针同口径，不会把 lease 挂死）；探针**不吞错**，异常冒给调用方。
- **Leader 已裁定的四处（2026-12-20，非人工拍板；已回写进方案）**：① `rolePreset` 没配某角色 → 不派发（跳过 + warn，不猜默认 preset）——**追认**，进方案 §2.1；② 派发失败按 `attempt / max_attempts` 分支（未到上限回 queued，到上限落 `failed` + `reason = 'dispatch_failed'`）——**改行为**，进方案 §2.2 / §2.5；③ followup 文本只放工单事实、不放操作指示（`renderDispatchPrompt`，与 kit `dispatch-format.ts` 同口径）——**追认**，无代码改动；④ resume 时 header 缺 `agentPreset` 按 kit 退回本次请求的 preset 并挂上——**追认实现**，方案 §2.1 已改齐。工具侧早先已定的另有：`lease_lost` 错误形状、`lease_ttl` 上界（见 `wiki/modules/runtime.md`）。
- **已登记的遗留**（不在这一层，另开卡）：候选对每个 `blocked_by` 逐个点查（读放大，量大了改成一条 JOIN 候选查询）；`--` 分隔下 project / preset 自身含 `--` 的碰撞（kit 同源，两仓一起改）；真实宿主服务接线、`isSessionLive` 注入与 tick 定时器归 dev09。
- 事实源：`src/runtime/dispatch.ts`、`src/runtime/session-ensure.ts`、`src/runtime/workitem-runtime.ts`，用例在 `tests/runtime-dispatch.spec.ts`、`tests/session-ensure.spec.ts`、`tests/workitem-runtime.spec.ts`；方案口径见 `docs/tech-design-workitem-v1.6.md` §2.1 / §2.2 / §2.3。

## 锚点

- `src/runtime/dispatch.ts#createSessionDispatcher` — 调度器入口：五个触发钩子 + 一轮派发的完整顺序（主锚点）
- `src/runtime/dispatch.ts#renderDispatchPrompt` — followup 文本模板（id / lease_id / title / input_content / inputs）
- `src/runtime/dispatch.ts#createSessionLiveProbe` — 会话 live 探针：注入 runtime 的 `isSessionLive`
- `src/runtime/dispatch.ts#DispatchPass` — 一轮派发的结果形状（dispatched / skipped / renewed / requeued / failed）
- `src/runtime/dispatch.ts#DispatchSkipReason` — 候选没派出去的全部原因（human_target / no_role_preset / session_busy / ensure_failed / followup_failed / dispatch_failed …）
- `src/runtime/dispatch.ts#DispatchReentrancyError` — 一轮派发里再调钩子会被拒（不是挂死）
- `src/runtime/dispatch.ts#SessionDispatcherDeps` — 调度器依赖注入面；整个 Host 只建一个调度器实例的约束写在这里
- `src/runtime/dispatch.ts#SessionDispatcher` — 五个触发钩子的签名（对应方案 §2.3 的五条）
- `src/runtime/session-ensure.ts#ensureSession` — kit 三步会话确保：live 复用 / 持久化 resume / create
- `src/runtime/session-ensure.ts#composeSessionId` — 会话号 `<project_id>--<preset>` 的唯一出口
- `src/runtime/session-ensure.ts#EnsureSessionDeps` — 会话确保依赖注入面（四个宿主服务的最小结构替身）
- `src/runtime/workitem-runtime.ts#ReleaseOutcome` — 派发失败释放 lease 的结果：落到 queued / failed，或没命中（not_found / not_working / lease_mismatch / conflict）
- `src/runtime/workitem-runtime.ts#DISPATCH_FAILED_REASON` — 派发失败到 attempt 上限时写进 reason 的固定文本（dispatch_failed，与 lease_expired 区分）
- `src/runtime/workitem-runtime.ts#createWorkitemRuntime` — 调度循环复用的那一个 runtime 实例（整个 Host 只建一次）
- `docs/tech-design-workitem-v1.6.md#2.2 候选与派发` — 方案 §2.2：候选、一会话一条 working、认领 → ensure → followup、失败回退
- `docs/tech-design-workitem-v1.6.md#2.3 触发时机` — 方案 §2.3：五个触发时机
- `tests/runtime-dispatch.spec.ts` — 文件级：会话占用、会话号与 resume、followup 内容、human 跳过、失败回退、五种触发各一例
- `tests/session-ensure.spec.ts` — 文件级：ensure 三步判定与「绝不抛错」的降级口径
- `wiki/modules/runtime.md` — 同一层的串行队列、认领 CAS、lease 续租与回收口径
