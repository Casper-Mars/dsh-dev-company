# 证据与门禁
这页回答：交付凭什么算成立——四类证据、证据分级、省略怎么留痕、评审与验收怎么分工。

## 回答什么

- 四类证据各是什么、谁执行、能不能省
- L0 / L1 / L2 三档什么时候用哪档、L2 为什么必须写理由
- 省略能力怎么留痕、什么不可让渡
- 评审与独立验收的分工、结论口径、缺陷分级与打回条件

## 结论

结论一：四类证据默认全要——自测（Developer，不可省）、结构评审（Reviewer，可省但要有替代证据与失败信号）、独立验收（通常是 `dev-tester`，能力可省但独立证据本身不可省）、审阅（Leader，不可省，只读证据、不重跑整套）。评审与独立验收串行：reviewer 出结论后才派 Tester。

结论二：评审不等于验收。reviewer 只出 `blocked` / `comment` / `ok`，不判 PASS / FAIL；存在任一 `major` 时结论必须是 `blocked` 并打回 Developer，不进 Tester。这条判据被复述在多处正文，改动要同词，`tests/review-gate.spec.ts` 把它们钉在一起。

结论三：独立性三要素（不同执行者 / 不同环境 / 不同断言来源）至少满足两条；可接受的独立证据有五形态：独立复跑、另写断言、独立环境重装、自动化门加覆盖论证、外部校验——越往下越弱，论证要求越高。

结论四：证据分级三档：L0 看一眼、L1 走一遍、L2 断言（只写一次进 `tests/`）；能用低档不用高档，UI 任务默认 L0 / L1，要求 L2 必须写清理由属于回归保护 / 逻辑边界 / 数据边界哪一类。

结论五：省略的对象是能力，不是独立证据本身。替代证据只能取五形态里的 2–5（自己跑一遍命令不算独立证据），卡片第 7 项要写省的是哪项、替代证据、失败信号，三条缺一条省略不成立，且回执要给 `DISPATCH=` 轨迹行。危险面（安全 / 权限 / 支付 / 密钥 / 生产数据 / 数据迁移 / 破坏性操作）只有加证据一个方向，不走省略。

结论六：缺陷分级看影响不看修复难度——`blocker` 立即停、不 commit、上报；`major` 打回重修并完整重跑；`minor` 可 Leader 自行修或登记遗留；同类问题第二次出现按 `major`。

## 锚点

- `skills/dev/dev-quality-gate/SKILL.md#独立证据（默认不可省）` — 独立性三要素、五形态与省略口径（主锚点）
- `skills/dev/dev-quality-gate/SKILL.md#1.1 四类证据，默认全要（Leader 只执行最后一道）` — 四类证据的归属与默认值
- `skills/dev/dev-quality-gate/SKILL.md#1. 先分清评审和独立验收` — 评审与验收的分工与结论口径
- `skills/dev/dev-quality-gate/SKILL.md#5. 逐条判定 + 分级` — blocker / major / minor 判据
- `skills/dev/dev-quality-gate/SKILL.md#不可让渡的不变量` — 哪些能力只能加证据
- `skills/dev/dev-dispatch-contract/SKILL.md#2.1 验收形态与证据分级` — L0 / L1 / L2 与 L2 的书写要求
- `skills/dev/dev-dispatch-contract/SKILL.md#调度轨迹（一行，给外部系统读）` — 省略留下的轨迹行
- `tests/review-gate.spec.ts` — 各正文里评审口径一致的机检
