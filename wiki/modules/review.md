# 模块：审核决定（review）
这页回答：通过 / 打回的状态迁移、reason 必填、gate_decisions 落库与决定后的会话唤醒为什么都收敛在 `src/runtime/review.ts` 这一份 decide 里，改哪里不会让 Web 收件箱与飞书卡片各长一套逻辑

## 回答什么

- 审核逻辑为什么只有一份，Web 收件箱与卡片回调怎么共用
- 为什么决定要排在 runtime 的串行队列上，`gate_decisions` 又为什么和工单状态同事务
- 通过 / 打回各落什么状态、`reason` 与 `decided_by` 怎么填、哪些情况会被拒
- 决定后的会话唤醒用什么钩子、为什么在队列外调、钩子失败算不算决定失败
- Leader 追认（2026-12-20）后的口径写回方案哪几节（本页只留结论，不抄正文）

## 结论

- **一份 decide**：`createReviewDecider` 建出的 `decide({ workitem_id, decision, reason?, decided_by })` 是唯一审核入口；Web 收件箱（后续接线卡）与飞书卡片回调（`src/im/callback.ts`）调同一个实例 / 同一个函数。入参校验、状态门、落库、唤醒都在这一处，别在两边各写一份校验或各开一个写事务（方案第三节「飞书卡片与 Web 收件箱使用同一套审核逻辑」）。
- **走同一条串行队列**：`decide` 在 `runtime.runWrite` 里执行（与 create / update / submit / cancel 同一个 FIFO 队列，不绕过单写者）；工单行仍只经唯一业务写入口 `writeWorkitem`。`gate_decisions` 那一行在 `writeWorkitem` 的 plan 回调里插——plan 就在事务内执行，所以状态迁移与决定行同事务提交 / 回滚，不另开事务、不改 `writeWorkitem` 签名。
- **状态门与落库**：只有 `state='in_review'` 且 `requires_review=true` 的工单可以审核（其余状态 / 免审工单报 `invalid_transition`：免审的 `field='requires_review'`，其余 `field='state'`）。通过 → `done`（写 `finished_at`、清 `reason`）；打回 → `queued`（`reason = 打回理由`）。两种决定各写一条 `gate_decisions`（`workitem_id / decision / decided_by / reason / create_time`；通过没带 reason 记 NULL）。**打回的 reason 必填**（去首尾空白后非空，缺了在进队列前就报 `invalid_argument` / `field='reason'`，库不动、不唤醒）；通过路径的 `reason` 走 `validateReason`（同一份可选文本校验，非字符串报 `invalid_argument` / `field='reason'`）；入参不合法（`decision` 不是 approve / reject、`decided_by` 空、工单不存在）同样不落库。入参字段名是 `workitem_id`（报错 `field` 也是它；工具层同义字段叫 `id`，别互相套用）。
- **`decided_by` 口径**：Web 传 `human:web`（方案 §5.3 的固定人身份）；飞书回调传 `human:feishu:<open_id>`（与原生实现的 actor 同形，open_id 就在里面）。本层只要求非空、去首尾空白后落库，不解析身份。
- **决定后的会话唤醒**（方案 §2.3）：钩子从外面注入（`wake.onReviewRejected` / `wake.onDependencyResolved`，与调度器同名方法签名兼容），**不依赖真实调度器**，不注入就只落库（`result.wake.hook === null`）。打回调 `onReviewRejected(workitemId)`；通过落 `done` **无条件**调 `onDependencyResolved(workitemId)`（是否真有下游依赖由调度器按项目扫候选，重复触发幂等）。**钩子在 `runWrite` 队列外调用**：钩子会再进 runtime（claim / list），放队列回调里会撞 `SerialQueueReentrancyError`。**`decide` 会 await 钩子**：接线层若要求回调 3 秒内返回，自行 fire-and-forget / 加超时。钩子抛错**不回滚已落库的决定**：决定已生效，重试只会撞 `invalid_transition`；warn 一行并把消息带在 `result.wake.error` 里，调用方看这个字段决定要不要告警。
- **幂等**：不另建动作日志表——重复的决定靠状态门兜底（通过后是 `done`、打回后是 `queued`，再决定只报 `invalid_transition`，不会多写 `gate_decisions`、不会重复唤醒）。卡片回调的重复点击由同一状态门挡（见 `wiki/modules/im-card.md`）。
- **Leader 追认已写回方案**（2026-12-20，非人工拍板）：通过清工单 `reason`、通过无条件 `onDependencyResolved` 与 await 钩子、`decided_by` 形态、状态门错误码、`workitem_id` 字段名——完整条目在 `docs/tech-design-workitem-v1.6.md` 第三节 / §5.1 / §5.3，本页只留结论。事实源在 `src/runtime/review.ts`、`src/store/gate-decision-rows.ts` 与 `tests/review-decide.spec.ts`。

## 锚点

- `src/runtime/review.ts#createReviewDecider` — 审核决定的唯一构造入口（Web 收件箱与卡片回调共用）
- `src/runtime/review.ts#ReviewDecider` — 审核决定器门面：`decide(input)`
- `src/runtime/review.ts#ReviewDecideInput` — 决定入参形状（workitem_id / decision / reason / decided_by）与字段名口径
- `src/runtime/review.ts#ReviewWakeHooks` — 可注入的会话唤醒钩子（与调度器同签名、不依赖真实调度器）
- `src/runtime/review.ts#ReviewDecisionResult` — 决定结果：落库后的工单 + gate_decisions 行 + 唤醒结果
- `src/runtime/review.ts#ReviewWakeOutcome` — 唤醒调了哪个钩子、抛错时的 error（决定不回滚）
- `src/store/gate-decision-rows.ts#insertGateDecision` — gate_decisions 的写入与读回（必须在审核决定的同一事务里调）
- `src/store/gate-decision-rows.ts#GateDecision` — 一条审核决定的列（id / workitem_id / decision / decided_by / reason / create_time）
- `src/store/gate-decision-rows.ts#listGateDecisions` — 按工单读全部决定（按 id 升序）
- `src/domain/workitem.ts#WORKITEM_TRANSITIONS` — 审核用到的 in_review → done / queued 两条边
- `src/runtime/workitem-runtime.ts#WorkitemRuntime` — `runWrite` 的出口（决定与其它写共用一条串行队列）
- `wiki/modules/dispatch.md` — 唤醒钩子的落点：调度器 onReviewRejected / onDependencyResolved
- `wiki/modules/im-card.md` — 卡片回调怎么把一次点击交给这份 decide
- `docs/tech-design-workitem-v1.6.md#三、审核（与 echuan 一致）` — 方案第三节：审核口径与 Leader 追认
- `docs/tech-design-workitem-v1.6.md#5.3 人身份` — 方案 §5.3：Web / 飞书 decided_by 形态
- `tests/review-decide.spec.ts` — 文件级：两条路径写 gate_decisions、reason 必填、状态门与幂等、唤醒钩子与队列边界
