# 陷阱：文本指纹断言（test-fingerprints）
这页回答：改文案会让文本指纹断言变红：哪些字不能随手改

## 回答什么

- 哪些词是人设与技能正文里的「指纹」，出现即红
- 三组指纹各查哪份文本
- 改指纹表本身要注意什么

## 结论

- 三组指纹共一张表，各查各的文本：一组（字段 + 短语 + 六个栈名）查三段 preset prefix；一组（字段 + 「按栈加载」+「判栈」）只查 `src/roles/dev/persona/LEADER.md`；一组（字段 + 两条短语，正则口径）用于全仓反向断言，扫 `skills/dev` 下的 md、dev persona、装配文件、`AGENTS.md` 与 `README.md`。
- 不能随手改、也不能随手加的字：字段类 `STACK=` / `SKILL=` / `DETECT=` / `SKILL_TOOL=` / `REF=`；短语类「按栈加载」与「栈 skill」——注意 prefix 那组禁「栈 skill」，`LEADER.md` 那组**不**禁（那是 Leader 自己的口径）；「判栈」只进 `LEADER.md` 那组；六个栈名按词边界匹配（`go.mod` 例外，`goal` / `ongoing` / `algorithm` 这类不误伤）。同一件事还有一张表在 `tests/knowledge-layering.spec.ts`：每栈必须含本栈命令指纹、不含别栈命令指纹；人设层不许出现代表性的按栈命令。
- 反向断言做了防空转：栈 Skill 里那条指纹被删掉时，「人设层没有它」的断言会先红；指纹表缺整类也会红。
- 改指纹表要注意：期望值集是独立写出的，不从组里派生——派生出来的期望值会跟着被削的组一起缩水，守卫就空转了。加指纹要同时改组与期望值集。
- 边界：判断一句文案会不会红，先看它是不是上面这批词的原样出现（字段类带分隔符，短语类按连续子串）。别为了让某句写回来去改指纹表——表是机检护栏，不是措辞建议；确实要改口径，先改规则正文并写清理由。
- 相关：段落零重叠与人设预算见 `pitfalls/persona-budget`。

## 锚点

- `tests/persona-routing-fingerprints.ts#PERSONA_ROUTING_FINGERPRINTS` — 三段 prefix 的指纹全集（字段 + 短语 + 栈名）
- `tests/persona-routing-fingerprints.ts#LEADER_MD_FORBIDDEN_FINGERPRINTS` — Leader 正文专禁组（含「判栈」）
- `tests/persona-routing-fingerprints.ts#LEADER_MD_EXPECTED_VALUES` — 独立写出的期望值集（防空转）
- `tests/persona-routing-fingerprints.ts#stackNamePattern` — 栈名词边界匹配（`go.mod` 例外）
- `tests/persona-routing-fingerprints.ts#missingFingerprintKinds` — 缺整类指纹的守卫
- `tests/knowledge-layering.spec.ts#PERSONA_FORBIDDEN_COMMANDS` — 人设层不许出现的代表性按栈命令
- `tests/knowledge-layering.spec.ts#STACK_FINGERPRINTS` — 每栈「本栈指纹 / 别栈指纹」表（混栈即红）
