# 一条 Skill 的解剖
这页回答：一条 Skill 由什么构成、frontmatter 有哪些硬要求、为什么它只读、什么时候该读它。

## 回答什么

- SKILL.md 放在哪、长什么样
- frontmatter 有哪些硬要求、校验失败什么后果
- 加载出来的注册信息里有哪些字段
- 为什么 skills/ 只读、增删一条要同步哪几处

## 结论

结论一：每条 Skill 一个目录一份正文，路径是 `skills/<role>/<skill>/SKILL.md`，文件名固定 `SKILL.md`（`SKILL_FILE`），上游加载器只认这个名字。frontmatter 必须是 `---` 包起来的 YAML 块，解析器逐行按「键: 值」读（不认嵌套），`name`、`description` 两个字段缺一或为空直接抛错；仓库规则第 2 条把「只有这两个单行字段、name 等于目录名」写成硬约束。

结论二：`name` 必须等于声明的 Skill 名，不一致时构造注册信息直接抛错；注册信息里 `content` 来自剥离 frontmatter 后的正文，`description` 就是 frontmatter 那一句（领域清单不存描述，注册时直接取它，由 `tests/domain.spec.ts` 钉着），模型 / 用户可调用都为真，`resourceBase` 指到该 Skill 的目录。**`description` 是模型唯一看得到的字段**——dsh 的技能目录只渲染它，所以触发条件与「不用于」边界都写在那一行里。

结论三：同一次注册里重名声明会被跳过（duplicate-declaration），已注册的同名也被跳过（already-registered）——不重复注册、不覆盖。

结论四：`skills/` 是唯一 Skill 来源、只读（仓库规则第 1 条）：Skill 正文不写仓库特有事实，改正文只改原文件。增删一条 Skill 要同步 `src/roles/<role>/domain.ts`、`scripts/verify-install.mjs`、`scripts/compat-probe.mjs`、测试断言与 README，漏一处由 `pnpm test` 与 `pnpm verify:install` 报出来。

结论五：什么时候读一条 Skill **只由 `description` 决定**——会话目录里每条 skill 只渲染 `- \`name\`: description` 一行，加载器明说「catalog contains summaries only」，没加载就看不到正文，所以「什么时候读我」的判据只能写在 description 里；正文首节「判栈确认」是加载后的复核（确认没拿错栈），不是加载触发器。逐条条目与归属见四个家族页 `concepts/skills-cto.md`、`concepts/skills-pm.md`、`concepts/skills-dev.md`、`concepts/skills-uiux.md`。

结论六：Skill 目录可以有 `references/`——那是按需加载的第二层。注册只把 `SKILL.md` 的正文交给模型，`references/*.md` 要由正文点名、角色用到时才读，所以「只有某个角色才用得上」的细则（如栈 skill 的编码实践与评审要点）放那里，`SKILL.md` 只留三个角色共用的命令层与「谁读哪份」的判据。正文点到 `assets/x.md` / `references/x.md` 的路径必须存在，目录里的辅助 md 也必须被正文点到（不留孤立文件）。

## 锚点

- `src/firmware.ts#parseFirmwareSkillMarkdown` — frontmatter 解析与两字段硬校验（主锚点）
- `src/firmware.ts#SKILL_FILE` — 固定文件名
- `src/firmware.ts#buildFirmwareSkillRegistration` — 注册信息字段与 name 一致性校验
- `src/firmware.ts#planFirmwareSkillRegistrations` — 重复声明 / 已注册的跳过逻辑
- `AGENTS.md#规则` — 规则 1：skills/ 唯一来源与同步清单；规则 2：frontmatter 两字段、领域清单不存描述
- `scripts/verify-install.mjs#ROLE_SKILLS` — 各角色 Skill 清单的核对表
- `skills/dev/node-ts/SKILL.md#判栈确认（加载后先看）` — 加载后的判栈复核节（加载前的触发判据在 description）
- `skills/dev/rust/SKILL.md#按角色读什么` — 栈 skill 把按角色才用得的细则指到 references 的写法
- `tests/skill-references.spec.ts#referencesOf` — 正文引用与目录辅助文件的双向核对
