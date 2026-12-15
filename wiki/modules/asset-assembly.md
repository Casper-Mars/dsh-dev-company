# 模块：资产装配（asset-assembly）
这页回答：Skill 与人设从哪来、在哪儿注册、为什么只有一处来源

## 回答什么

- Skill 正文与人设正文各自落在哪个文件
- 它们在什么组件里、在哪一层注册
- 为什么同一份资产只能有一处来源，改错地方会红在哪

## 结论

- 正文只有一处：Skill 正文是 `skills/<role>/<skill>/SKILL.md`，四个角色的 Skill 清单写在 `src/roles/<role>/domain.ts`（如 `DEV_DOMAIN`），清单只存元数据（name / description / dir），正文不内联进 `src/`。人设正文在 `src/roles/<role>/persona.ts`；dev Leader 是例外——正文是同目录下的 `persona/LEADER.md`，由 `persona.ts` 读入后导出。
- 注册发生在 preset 层，不在宿主层。工厂 `createAssetsPlugin` 接三个入参（插件 id、该 preset 的 Skill 清单、可选 persona），做两件事：给了 persona 就往 system prompt 里挂一段 `deployment:persona-prefix`（段序沿用宿主的 `DEPLOYMENT_PERSONA_PREFIX` 位置）；无论如何都把这批 Skill 注册进 `ctx.skills`，dispose 时按 LIFO 反注册。
- 那批 Skill 的正文是注册时才读的：清单里只有 `dir`，加载器按 `dir/SKILL.md` 现读现解析（细节见 `modules/skill-loader`）。
- 每个 preset 的第一个子插件就是对口角色的 assets 子路径插件（7 个 preset 对应 7 个 `assets/<角色>`）；dev 的四个 preset 共用 `DEV_DOMAIN` 的 18 条 Skill，各自只取自己面内那几条，名字写错由 `pickSkills` 直接抛错。
- 为什么只有一处来源：Skill 正文只住 `skills/`、人设只住 `persona`，注册只走这一个工厂——同一段内容写第二份，就会出现「改了 A 生效在 B、校验只查 A」。人设也不回到宿主层注入，见 `AGENTS.md#规则` 规则 4。
- 边界：assets 工厂里 persona 注入失败只降级为「不注入 persona」，Skill 注册照常，所以「装了但人设没生效」先看这条 warn，别先怀疑 Skill 清单；`ctx.skills` 不可用时整批跳过注册、warn 一条后继续启动。动 Skill 清单之前先读 `pitfalls/skill-sync`：要同步的地方不止这里。

## 锚点

- `src/assets.ts#createAssetsPlugin` — 唯一的人设与 Skill 注册入口：三个入参、两段 effect、persona 降级与 LIFO 反注册都在这里
- `src/roles/dev/assets-leader.ts` — dev 四个 preset 的 assets 插件都是这个形态：复用同一个工厂，只换 Skill 清单与人设
- `src/roles/cto/assets.ts` — cto 侧的同一形态（`CTO_DOMAIN.skills` + `CTO_PERSONA`），证明不是 dev 特例
- `src/roles/dev/skills.ts#LEADER_SKILLS` — dev 四个预设面清单之一，决定哪些 Skill 在这个 preset 里可见
- `src/roles/dev/skills.ts#pickSkills` — 清单名字与领域清单不一致时直接抛错
- `src/roles/dev/domain.ts#DEV_DOMAIN` — 领域清单真源（18 条）
- `cordis.patch.yml#insert[id=preset-cto].config.plugins[0].name` — 每个 preset 首项挂对口 assets 子路径插件
- `AGENTS.md#规则` — 规则 1（`skills/` 是唯一 Skill 来源）与规则 4（persona 由 preset 层 assets 注册）
