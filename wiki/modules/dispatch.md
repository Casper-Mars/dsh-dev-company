# 模块：会话调度器（候选、认领、会话确保与派发）
这页回答：工单怎么从 queued 变成 working 并被投给某个会话——候选怎么筛、会话怎么定、派发失败怎么退、五个触发时机各做什么，以及哪几处是方案没写死、本卡先定的口径

## 回答什么

- 调度器在哪一层、和 runtime 的分工边界在哪（候选筛选为什么不归 claim）
- 候选怎么算：blocked_by 要满足到什么程度、FIFO 靠什么保证
- 「一个会话同时只派一个」靠什么拦：会话键是什么、为什么键不是 `(project_id, to)` 的简单复制
- 会话怎么确保：会话号怎么拼、三步判定、resume 为什么不重建、cwd 与 agentOptions 落在哪
- to = human 与 rolePreset 没配的角色，工单在哪一步被跳过
- ensure / followup 失败怎么退：谁清 lease、attempt 为什么不回退、清不掉会怎样
- 五个触发时机各跑哪些步骤、为什么三个带工单号的触发按项目扫而不是只扫那一张
- 两路触发并发为什么不需要重入锁
- 哪些是方案没写死的口径（待 Leader 裁定）

## 结论

- **分工**：`src/runtime/workitem-runtime.ts` 的 `claim` 只管 queued → working 这一条边与同会话占用，**不做候选筛选**；`src/runtime/dispatch.ts` 的 `createSessionDispatcher` 负责「哪些工单该派、派给哪个会话、失败了怎么退」。会话确保在 `src/runtime/session-ensure.ts`（纯逻辑 + 依赖注入，不读 `ctx`）。调度循环用的 claim / renewLeases / sweepExpiredLeases / recoverOnStartup **必须复用整个 Host 的那一个 runtime 实例**（不变量见 `wiki/modules/runtime.md`）；调度器自己也只读透传它的 `workitem_list` / `workitem_get`，不走同步工具。
- **候选**：`state=queued` 且 `blocked_by` 全部落在 `done` / `cancelled`（`DEPENDENCY_SATISFIED_STATES`）——`failed` 不解锁，得人改依赖；FIFO 就是 `listWorkitems` 的 `created_at, id` 升序，不另存顺序列（方案 §2.4：顺序 = 依赖链，无 `order_key`）。依赖读不到（外键保证不会发生）按「未满足」保守处理并 warn，不让整轮触发崩。
- **一个会话同时只派一个**：会话键 = 会话号 `<project_id>--<preset>`（有 `rolePreset` 映射时），没配 preset 的角色退回 `(project_id, to)`，与唯一索引 `ux_workitems_session_working` 同键。**键取会话号而不是 `(project_id, to)`** 是有意的：两个角色映射到同一个 preset 时它们共用一个会话，也得互相阻塞（DB 那条唯一索引拦不住这种碰撞）。一轮里先按读到的 working 快照跳过 busy 会话，真拦住靠 `claim` 的预检 + 唯一索引。
- **会话**：`ensureSession` 照 kit 三步——`agents.get(会话号)` → `sessionPersistence.stat(会话号)` → `resume` / `create`；`create` 带 `sessionId`、`meta={ cwd: 工作区根, agentPreset }`、`setup` 里 mount preset；`create` / `resume` **都带 `agentOptions`**（缺了模型回合空转）。本层**绝不抛错**：任一必需步骤失败给 `undefined` + warn，调度器按派发失败退租。方案 §2.1 没列 kit 的 `workspaceRegistry` / `sessionTitle` / `permissionPresets`，本卡不接这三个（接线层要的话由 dev09 决定）。
- **resume 的 preset 口径（与方案 §2.1 的字面不同，待裁定）**：方案写「header 缺 `agentPreset` → 不挂 preset 继续 resume」；本卡按 kit 实现——header 记了就按 header（解析失败只 warn、不挂 preset 继续恢复），header 没记就退回本次请求的 preset 并挂上。理由是卡片以「ensureSession 与 kit 一致」为准，且 header 没记 preset 时挂着请求的 preset 比空挂着有用。
- **跳过**：`to` 是人（`human` / `human:*`）→ 不建会话、不派发、工单留 `queued` 进收件箱（`human_target`）；角色在 `rolePreset` 里没配 → 跳过 + warn（`no_role_preset`，不猜默认 preset，这条也是待裁定）；会话 busy → `session_busy`。这三条都记在 `DispatchPass.skipped` 里，不是静默丢。
- **派发失败怎么退**：`ensureSession` 返回 `undefined` → `ensure_failed`；followup 抛错 → `followup_failed`。两条都调 `runtime.releaseLease(id, leaseId)`（方案 §2.2「清 lease、退回 queued」，实现见 `wiki/modules/runtime.md`），`attempt` / `started_at` **保留**（不回退）。释放本身没命中（lease 已换）只 warn：lease 到期后过期回收会把工单退回 queued，不会挂死在 working。**连续失败会把 `attempt` 累加到超过 `max_attempts`，而「到上限落 failed」只发生在过期回收里**——这条待裁定，见下。
- **五个触发时机**（方案 §2.3）各一个钩子：`onWorkitemCreated`（新工单创建）、`onDependencyResolved`（依赖变 done / cancelled）、`onReviewRejected`（审核驳回 in_review → queued）、`onHostStartup`（先 `recoverOnStartup` 回收上一进程遗留的 working，再全量扫 queued）、`onTick`（`renewLeases` → `sweepExpiredLeases` → 全量扫 queued，管续租与失败重试）。**三个带工单号的钩子按该工单所属项目扫候选、不是只扫那一张**：派发顺序是会话内 FIFO，只派指定 id 会插队。钩子不做业务校验（状态对不对、该不该派），那些都在候选与认领里判。
- **并发**：不需要重入锁。两路触发同时跑时，先到的认领成功、会话即 busy；后到的看到 working（或 `claim` 返回 `session_busy` / `not_queued`），不会重复投递；CAS 与唯一索引是第二道保险（用例：并发 `onWorkitemCreated` + `onTick` 只投一条）。
- **会话 live 探针由本卡提供**：`createSessionLiveProbe` 判 `agents.get(会话号) != null`（会话号与 `ensureSession` 同一个 `composeSessionId` 出口）；角色没配 preset 时判不出会话号，返回 `false`（与 runtime 缺省探针同口径，不会把 lease 挂死）；探针**不吞错**，异常冒给调用方。
- **方案没写死、本卡先定的口径（待 Leader 裁定）**：① `rolePreset` 没配某角色时不派发（跳过 + warn，不猜默认 preset）；② 派发失败后 `attempt` 不回退，连续失败会累加到超过 `max_attempts` 却没有落 `failed` 的路径（要不要在释放入口加「到上限落 failed」以及 reason 叫什么）；③ followup 文本模板（`renderDispatchPrompt`：只放工单事实，不放操作指示）；④ resume 的 header 缺 preset 口径（见上）。工具侧已定的另有：`lease_lost` 错误形状、`lease_ttl` 上界（见 `wiki/modules/runtime.md`）。
- 事实源：`src/runtime/dispatch.ts`、`src/runtime/session-ensure.ts`、`src/runtime/workitem-runtime.ts`，用例在 `tests/runtime-dispatch.spec.ts`、`tests/session-ensure.spec.ts`、`tests/workitem-runtime.spec.ts`；方案口径见 `docs/tech-design-workitem-v1.6.md` §2.1 / §2.2 / §2.3。

## 锚点

- `src/runtime/dispatch.ts#createSessionDispatcher` — 调度器入口：五个触发钩子 + 一轮派发的完整顺序（主锚点）
- `src/runtime/dispatch.ts#renderDispatchPrompt` — followup 文本模板（id / lease_id / title / input_content / inputs）
- `src/runtime/dispatch.ts#createSessionLiveProbe` — 会话 live 探针：注入 runtime 的 `isSessionLive`
- `src/runtime/dispatch.ts#DispatchPass` — 一轮派发的结果形状（dispatched / skipped / renewed / requeued / failed）
- `src/runtime/dispatch.ts#DispatchSkipReason` — 候选没派出去的全部原因（human_target / no_role_preset / session_busy / ensure_failed / followup_failed …）
- `src/runtime/dispatch.ts#SessionDispatcher` — 五个触发钩子的签名（对应方案 §2.3 的五条）
- `src/runtime/session-ensure.ts#ensureSession` — kit 三步会话确保：live 复用 / 持久化 resume / create
- `src/runtime/session-ensure.ts#composeSessionId` — 会话号 `<project_id>--<preset>` 的唯一出口
- `src/runtime/session-ensure.ts#EnsureSessionDeps` — 会话确保依赖注入面（四个宿主服务的最小结构替身）
- `src/runtime/workitem-runtime.ts#ReleaseOutcome` — 派发失败释放 lease 的结果（not_found / not_working / lease_mismatch / conflict）
- `src/runtime/workitem-runtime.ts#createWorkitemRuntime` — 调度循环复用的那一个 runtime 实例（整个 Host 只建一次）
- `docs/tech-design-workitem-v1.6.md#2.2 候选与派发` — 方案 §2.2：候选、一会话一条 working、认领 → ensure → followup、失败回退
- `docs/tech-design-workitem-v1.6.md#2.3 触发时机` — 方案 §2.3：五个触发时机
- `tests/runtime-dispatch.spec.ts` — 文件级：会话占用、会话号与 resume、followup 内容、human 跳过、失败回退、五种触发各一例
- `tests/session-ensure.spec.ts` — 文件级：ensure 三步判定与「绝不抛错」的降级口径
- `wiki/modules/runtime.md` — 同一层的串行队列、认领 CAS、lease 续租与回收口径
