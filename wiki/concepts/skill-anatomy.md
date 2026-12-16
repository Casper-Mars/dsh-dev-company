# 一条 Skill 的解剖
这页回答：一条 Skill 由什么构成、frontmatter 有哪些硬要求、为什么它只读、什么时候该读它。

## 回答什么

- SKILL.md 放在哪、长什么样
- frontmatter 有哪些硬要求、校验失败什么后果
- 加载出来的注册信息里有哪些字段
- 为什么 skills/ 只读、增删一条要同步哪几处

## 结论

结论一：每条 Skill 一个目录一份正文，路径是 `skills/<role>/<skill>/SKILL.md`，文件名固定 `SKILL.md`（`SKILL_FILE`），上游加载器只认这个名字。frontmatter 必须是 `---` 包起来的 YAML 块，解析器逐行按「键: 值」读（不认嵌套），`name`、`description`、`whenToUse` 三个字段缺一或为空直接抛错；仓库规则第 2 条把「只有这三个单行字段、name 等于目录名」写成硬约束。

结论二：`name` 必须等于声明的 Skill 名，不一致时构造注册信息直接抛错；注册信息里 `whenToUse` 与正文 `content` 来自 frontmatter 与剥离后的正文，`description` 取声明侧那一份（与 frontmatter 逐字一致，由 `tests/domain.spec.ts` 钉着），模型 / 用户可调用都为真，`resourceBase` 指到该 Skill 的目录。**`whenToUse` 不进模型上下文**——dsh 的技能目录只渲染 `description`，`skill` 工具返回体也不含它，所以它是给人/UI 看的补充，路由与边界都得写在 `description` 里。

结论三：同一次注册里重名声明会被跳过（duplicate-declaration），已注册的同名也被跳过（already-registered）——不重复注册、不覆盖。

结论四：`skills/` 是唯一 Skill 来源、只读（仓库规则第 1 条）：Skill 正文不写仓库特有事实，改正文只改原文件。增删一条 Skill 要同步 `src/roles/<role>/domain.ts`、`scripts/verify-install.mjs`、`scripts/compat-probe.mjs`、测试断言与 README，漏一处由 `pnpm test` 与 `pnpm verify:install` 报出来。

结论五：什么时候读一条 Skill 由它的 `description`（模型唯一看得到的那一行）与首节「检测信号」决定，`whenToUse` 只是补充；逐条条目与归属见四个家族页 `concepts/skills-cto.md`、`concepts/skills-pm.md`、`concepts/skills-dev.md`、`concepts/skills-uiux.md`。

## 锚点

- `src/firmware.ts#parseFirmwareSkillMarkdown` — frontmatter 解析与三字段硬校验（主锚点）
- `src/firmware.ts#SKILL_FILE` — 固定文件名
- `src/firmware.ts#buildFirmwareSkillRegistration` — 注册信息字段与 name 一致性校验
- `src/firmware.ts#planFirmwareSkillRegistrations` — 重复声明 / 已注册的跳过逻辑
- `AGENTS.md#规则` — 规则 1：skills/ 唯一来源与同步清单；规则 2：frontmatter 三字段
- `scripts/verify-install.mjs#ROLE_SKILLS` — 各角色 Skill 清单的核对表
- `skills/dev/node-ts/SKILL.md#检测信号（什么时候读我）` — 栈 skill 的读取判据节
