# 两层模型
这页回答：为什么角色只住人设、栈命令只住进栈 Skill，以及这条分工靠什么机检兜住。

## 回答什么

- 人设层与技能层分别放什么、不许放什么
- 为什么按栈命令与能力路由都不进人设
- 这条分工的护栏在哪、改哪里会红

## 结论

结论一：判据一句话——角色只住 persona，技术栈一个栈一份 skill；按栈命令住 `skills/dev/<stack>/SKILL.md`，人设层只留路由与判据。人设常驻 system prompt、每轮重放，塞命令等于把栈细则写成第二份正文；栈 skill 按需加载，一个栈一份，改栈只改那一份。

结论二：护栏是 `tests/knowledge-layering.spec.ts` 的六条机检：人设层零按栈命令、每栈 skill 含本栈指纹且不混栈、人设不给能力路由、段落级零重叠、persona 预算、人设不点名面外 Skill。第 1、2 条都先逐条证明指纹确实住在对应栈 skill 里再断言人设没有——指纹从栈 skill 里消失时断言立刻变红，不会静默失去判别力。

结论三：人设层不许出现的按栈命令以 `PERSONA_FORBIDDEN_COMMANDS` 表为准；能力路由（字段 / 短语 / 七个栈名）以 `PERSONA_ROUTING_FINGERPRINTS` 表为准；Leader 的 `LEADER_SKILLS` 是它自己的技能面，面外 Skill 名出现在人设里必须写明是派发出去。Leader 的 `LEADER.md` 只禁字段类与「按栈加载」，栈名与「栈 skill」字样是 Leader 自己的派发口径，属于允许项。

结论四：栈 skill 必须自带「判栈确认」首节，机检钉着。注意它管的是**加载之后**的复核（确认没拿错栈、看清楚仓库布局）；**加载前的判栈只看 description**——dsh 的会话目录每条 skill 只渲染 `- \`name\`: description`，没加载就看不到正文，「什么时候读我」的判据只能写在 description 那一行（这也是规则 2 要求触发条件与「不用于」边界都写进 description 的原因）。

结论五：预算也要守：三段子 agent 人设 prefix 各 ≤120 行 / ≤6500 字符，Leader 的 `LEADER.md` ≤64 KB；预算断言遍历锚点段里 `SIDES` 的三段 prefix、用 `prefixOf` 取正文、对 `LEADER_FILE` 量 64 KB；超了说明把技能正文搬进了人设。

## 锚点

- `tests/knowledge-layering.spec.ts#PERSONA_FORBIDDEN_COMMANDS` — 人设层禁用的按栈命令指纹（主锚点）
- `tests/knowledge-layering.spec.ts#STACK_FINGERPRINTS` — 七个栈 skill 各自的本栈 / 别栈指纹
- `tests/persona-routing-fingerprints.ts#PERSONA_ROUTING_FINGERPRINTS` — 人设不许有的能力路由指纹
- `src/roles/dev/skills.ts#LEADER_SKILLS` — Leader 的技能面（面外 Skill 名必须说明是派发）
- `src/roles/dev/persona/LEADER.md` — Leader 人设正文
- `skills/dev/node-ts/SKILL.md#判栈确认（加载后先看）` — 栈 skill 必带的加载后复核节
- `tests/knowledge-layering.spec.ts#SIDES` — 预算断言遍历的三段人设 prefix（各 ≤120 行 / ≤6500 字符）
- `tests/knowledge-layering.spec.ts#prefixOf` — 按段取人设 prefix 正文，预算就量在它返回的文本上
- `tests/knowledge-layering.spec.ts#LEADER_FILE` — ≤64 KB 预算的目标文件（Leader 人设）
