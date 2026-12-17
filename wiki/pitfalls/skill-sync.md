# 陷阱：Skill 增删要同步的地方（skill-sync）
这页回答：新增或删除一条 Skill 要同步的几处，漏一处哪里红

## 回答什么

- 一条 Skill 从目录到随包自检，一共在哪些地方被列名
- 漏掉每一处会红在哪，还是根本不会红
- 哪些地方是纯人工、没有机检兜底

## 结论

- 一条 Skill 要被列名的地方：正文目录 `skills/<role>/<skill>/SKILL.md`；领域清单 `src/roles/<role>/domain.ts`；随包资产自检 `scripts/verify-install.mjs` 的 `ROLE_SKILLS`；运行时探针 `scripts/compat-probe.mjs` 的 `ROLE_SKILLS`；`README.md` 的内容表（各角色 Skill 数）；dev 还有一份预设面清单 `src/roles/dev/skills.ts`（Leader / Developer / Tester / Reviewer 各一条）。知识库侧的落点是角色家族页 `concepts/skills-<role>`。
- 漏掉会怎样：
  - 漏 `domain.ts`：按名单取 Skill 的地方会直接抛「未知的领域 Skill」；领域清单的数量与逐项一致性断言红。
  - 漏 `verify-install.mjs`：`pnpm verify:install` 报 FAIL（缺文件或计数漂）；测试钉着 47 + 13 + 18 = 78 这个总数与 78/78 的结果。
  - 漏 `compat-probe.mjs`：测试断言探针侧清单与随包自检侧清单逐项相等，且当前为 47 项——两份有一份漏改就红。
  - 漏 `src/roles/dev/skills.ts`：那个 preset 面上看不见这条 Skill，或取名字时抛错。
  - 漏 README 与知识库家族页：没有机检兜底，只能靠人看，是最容易漂的两处。
- 随包辅助文件（assets / references）不靠手写清单守：`tests/skill-references.spec.ts` 从 SKILL.md 正文反推——正文点到的文件必须存在，目录里的辅助 md 也必须被正文点到（防断链与孤立文件）。`pnpm verify:install` 的手写清单仍守着 48 份 SKILL.md + 33 个文件的底线，两者互补。
- 边界：新增 Skill 还要过 frontmatter 两条硬要求（见 `modules/skill-loader`），且 Skill 是只读文档、不写可执行入口。别为了对齐数量去改测试的期望值——数量断言是规则 1 的机检落点，改它等于把规则删了。

## 锚点

- `scripts/verify-install.mjs#ROLE_SKILLS` — 48 条 Skill 的角色分组清单（随包自检的判据）
- `scripts/compat-probe.mjs#ROLE_SKILLS` — 探针侧同名清单，两份必须逐项相等
- `scripts/verify-install.mjs#EXPECTED_CHECK_COUNT` — 检查项总数随 Skill 数联动的算法
- `scripts/verify-install.mjs#EXPECTED_SKILLS` — 展平等比的期望清单（`role/skill` 形态）
- `src/roles/dev/domain.ts#DEV_DOMAIN` — dev 领域清单真源（19 条）
- `src/roles/dev/skills.ts#LEADER_SKILLS` — dev 四个预设面清单之一
- `src/roles/dev/skills.ts#pickSkills` — 名字取不到就抛错的入口
- `AGENTS.md#规则` — 规则 1：`skills/` 是唯一来源，增删要同步的那几处
- `README.md#内容` — 各角色 Skill 数（纯人工同步）
- `tests/skill-references.spec.ts` — 辅助文件引用完整性的机检（文件级锚点）
