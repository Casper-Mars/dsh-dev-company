# 陷阱：人设预算（persona-budget）
这页回答：人设长度有硬上限，多一句就可能红

## 回答什么

- 硬上限是多少、量的是什么
- 三段 prefix 与 Leader 正文各住哪、谁在查
- 超了怎么办、什么不许做

## 结论

- 硬上限三条，都在 `pnpm test` 里：三段 persona prefix 各不超过 120 行、且不超过 6500 字符；`src/roles/dev/persona/LEADER.md` 不超过 64 KB。行数口径是去掉末尾换行后按换行切，字符数是整段 prefix 的长度。
- 量的是谁：三段 prefix 住在 `cordis.patch.yml` 里三个 dev 子 agent preset 的 persona 插件 `config.prefix` 上（Developer / Tester / Reviewer），测试按「首句称呼」把它们定位出来，定位不到就先红；Leader 的正文是 `LEADER.md`，由 `src/roles/dev/persona.ts` 读入、规整行尾与尾空行后导出成常量，再交给 assets 插件注入。
- 这个上限抬高过一次：从「90 行 / 4000 字符」改到现在的「120 行 / 6500 字符」，因为角色细则从独立 Skill 并进了 prefix；量级仍是「一屏人设」，不是「把技能正文搬进人设」。
- 同族还有两条会一起红：段落级零重叠（prefix 与六份栈 Skill 里长度 ≥40 字的段落不得整段重复，挡「删了命令又把正文抄回来」）；人设不点名面外 Skill（`LEADER.md` 提到 Leader 加载面之外的 Skill 时，所在段落必须写清是派发出去的）。
- 边界：超了就该搬走，不许做三件事——删断言、把阈值调大、拆行绕过（行数按换行切，单行超长会被字符数那条挡住）。也别为压行把角色规则挪进栈 Skill 正文，那会撞「段落零重叠」与「栈 Skill 只写本栈」。改文案之前先看 `pitfalls/test-fingerprints`。

## 锚点

- `tests/knowledge-layering.spec.ts#PERSONA_PREFIXES` — 三段 prefix 的采集口径（递归收 YAML 里的 prefix 字段）
- `tests/knowledge-layering.spec.ts#SIDES` — 被查的三段 prefix 是 Developer / Tester / Reviewer
- `tests/knowledge-layering.spec.ts#paragraphsOf` — 「段落」的切法与长度门槛（≥40 字）
- `tests/knowledge-layering.spec.ts#LEADER_FILE` — 64 KB 上限量的那份正文文件
- `src/roles/dev/persona.ts#LEADER_PERSONA` — Leader 人设正文的读取与规整
- `src/roles/dev/persona/LEADER.md` — Leader 人设正文本体
- `cordis.patch.yml#insert[id=preset-dev-developer].config.plugins` — 三段 prefix 所在位置之一（persona 插件的 config.prefix）
