# 运维：排障（troubleshooting）
这页回答：装了没生效、Skill 没加载、断言红了，各先看什么

## 回答什么

- 「装了但看不出效果」按什么顺序查
- 「Skill 没加载 / 人设没注入 / 权限没切」各看哪几条 warn，分别意味着什么
- 「断言红了」按红的是哪份 spec 分流到哪一页

## 结论

- 环境侧的故障（容器、挂载、端口、镜像）先看 `dev-environment` 的按需参考 `references/troubleshooting.md`，那是本页的前置；本页只管角色包自身。
- 「装了没生效」分两步查：① profile 层有没有把装配组起来——看 `dsh --profile <p> --dump-config` 里的四条装配证据（注册表、默认 preset、7 个 preset、assets 插件），这正是 `pnpm compat` 组合层在查的东西；② 运行时有没有报 warn。别拿 `pnpm verify:install` 当生效证据，它查的是包内资产。
- 「Skill 没加载」先读注册期的 warn，四条含义不同：
  - `ctx.skills` 缺失或不支持注册 → 整批跳过注册，启动继续，日志里会说有多少个 Skill 在会话中不可见；
  - 跳过 N 个领域 Skill（声明内重名 / 注册表已有同名）→ 是去重，不是丢失；
  - 固件 SKILL 缺少 YAML frontmatter、缺 `name` / `description` 等非空字段、声明名与 frontmatter.name 不一致 → 解析阶段直接抛错；
  - 若报的是「读不到文件」→ 路径口径问题，见 `pitfalls/build-paths`。
- 「人设没注入」只看一条 warn：preset scope 缺少 systemPrompt 服务时 persona 降级为不注入，Skill 注册不受影响。这不是 Skill 的问题，去查 systemPrompt 服务。
- 「会话权限没切」看两条 warn：agents 服务不可用（跳过对已存在 agent 的切换）、或切换时抛错（日志里带 preset id）。子 agent 本来就不在切换范围内。
- 「断言红了」按红在哪份 spec 分流：人设预算或指纹 → `pitfalls/persona-budget` / `pitfalls/test-fingerprints`；装配形状 → `pitfalls/patch-single-insert`；Skill 数量、清单与包内资产 → `pitfalls/skill-sync`；探针清单与装配不一致 → 看 `modules/verify-scripts`。
- 边界：先读 warn 再改代码。这些警告是按「尽力而为、不阻断启动」设计的（缺服务就降级并 warn），所以「没有红命令」不等于「装配生效」。

## 锚点

- `skills/dev/dev-environment/references/troubleshooting.md` — 环境侧故障（容器 / 挂载 / 端口 / 镜像）的症状与处置表（文件级锚点）
- `src/plugin.ts#registerDomainFirmwareSkills` — Skill 注册的降级、去重 warning 与原子回滚
- `src/firmware.ts#parseFirmwareSkillMarkdown` — 解析失败的报错文案
- `src/assets.ts#createAssetsPlugin` — persona 降级那条 warn 的出处
- `src/host.ts#apply` — 权限切换的 warnOnce 与失败日志
- `scripts/dsh-compat.sh#check_one` — profile 层四条装配证据的判据
- `tests/knowledge-layering.spec.ts#PERSONA_PREFIXES` — 人设断言的入口（分流到 pitfalls）
- `tests/patch.spec.ts#INSERTS` — 装配断言的入口（分流到 pitfalls）
