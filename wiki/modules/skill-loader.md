# 模块：Skill 加载（skill-loader）
这页回答：一条 Skill 怎么被读出来，frontmatter 有哪些硬要求

## 回答什么

- 从清单到注册，一次读文件要过哪几道
- frontmatter 有哪些必填字段，缺了或写错报什么
- 声明重名、注册表已有同名时怎么处理
- 哪些要求是硬的，改了会红在哪

## 结论

- 文件名固定：本包的 Skill 是目录 bundle 形态（一个 Skill 一个目录，目录里的 `SKILL.md` 是正文），加载器按 `<name>/SKILL.md` 解析这个 bundle，文件名常量是 `SKILL_FILE`——这是本仓的形态，不是对 provider 全部解析形态的断言。路径由清单里的 `dir` 决定，源码态与编译态都解析到包根的 `skills/<role>/<skill>/`。
- frontmatter 走的是「简易行式解析」，不是通用 YAML：从第一个 `---` 到下一个 `---` 之间逐行取 `key: value`，跳过空行与 `#` 开头的行，值两端成对引号会被去掉；其余正文原样留作 content。这条链路不引 yaml 库。
- 硬要求三条：`name` / `description` / `whenToUse` 三个字段都必须非空（少一个就抛错，报错前缀统一是 `[dsh-dev-company]`）；`name` 必须等于清单里声明的名字与目录名（不一致直接抛）；`description` 可由清单侧覆盖（清单写了就用清单的），`whenToUse` 只认 frontmatter。这三条与 `AGENTS.md#规则` 规则 2 一致。
- 去重发生在计划阶段：同一批里重名记 `duplicate-declaration` 跳过；注册表里已有同名记 `already-registered` 跳过（判据由调用方给）。被跳过的条目由注册方汇总成一条 warn，不阻断启动。
- 注册参数：source 固定 `runtime`，`resourceBase` 指到 `SKILL.md` 所在目录，`invocation` 双向可调（modelInvocable / userInvocable 都为真）。
- 边界：不认别的文件名；frontmatter 只支持单行 `key: value`，多行值或嵌套结构不会按 YAML 展开；路径一律从模块自身位置推，不看 cwd（要看路径口径先读 `pitfalls/build-paths`）。人设不走这条链路，见 `modules/asset-assembly`。

## 锚点

- `src/firmware.ts#planFirmwareSkillRegistrations` — 从清单到注册计划的唯一入口：去重两种原因与跳过语义在这里
- `src/firmware.ts#parseFirmwareSkillMarkdown` — frontmatter 正则、三字段必填、content 切片与报错文案
- `src/firmware.ts#buildFirmwareSkillRegistration` — 声明名与 frontmatter.name 的一致性检查、source / resourceBase / invocation
- `src/firmware.ts#SKILL_FILE` — 文件名常量：bundle 解析认的就是这个文件名
- `src/firmware.ts#firmwareSkillDir` — `dir` 缺省时按模块位置推 Skill 目录
- `src/plugin.ts#registerDomainFirmwareSkills` — 把计划落到 `ctx.skills`：缺服务降级、失败原子回滚、warn 文案
- `AGENTS.md#规则` — 规则 2：frontmatter 三字段单行，name 等于目录名
