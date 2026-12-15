# 模块：宿主插件（host-plugin）
这页回答：宿主插件做了什么：会话权限切换、默认 preset 的落点

## 回答什么

- 宿主层插件到底做哪一件事，为什么它不能挪到 preset 层
- 哪些会话会被切到 `danger-full-access`，子 agent 为什么不切
- 默认 preset 落在哪儿，不在哪儿

## 结论

- 宿主层插件 `dev-domain` 只有一件职责：把 dev 四个 preset（`dev-leader` / `dev-developer` / `dev-tester` / `dev-reviewer`）的会话权限预设切到 `danger-full-access`。理由写在文件头：权限是会话级状态、不是 preset 组合的一部分，所以必须留在宿主层。
- 触发有两条路：在 `apply` 里订阅 `agent/created`，同时对已经存在的 agent 先扫一遍（同一套判定）。判定顺序是：子 agent 直接跳过，不继承 dev 的全权限、避免隐式提权——守卫只看运行时的 `options.subagentDepth`（大于 0 即跳过），不读 `session.header.delegationDepth`；preset 先问 `agentPresets.composedPreset`，取不到才回落 `session.header.agentPreset`；不是 dev 四个 preset、没有 session、没有 `permissionPresets` 服务就静默返回；已经是目标值就不再重复设。失败只 warn，不阻断启动。
- 人设与 Skill 一律不在宿主层注册：`AGENTS.md#规则` 规则 4 明写 persona 必须由 preset 层 assets 插件注册、不回到宿主层注入。宿主层只管权限，别把注册挪过来。
- 默认 preset 的落点是 patch 里注册表那一项的 `default`（值为 `cto`）；宿主插件里没有任何默认 preset 逻辑，别在那儿加。要不要改默认值，看 `decisions` 里的 ADR「默认 preset」。
- 边界：同文件的 `delegationDepthOf` 是**单独导出**的深度读取工具——把 persisted 的 `session.header.delegationDepth` 与运行时的 `options.subagentDepth` 取较大值，运行时值必须是非负安全整数，否则抛 TypeError；它由包入口导出、有独立单测。但权限切换那段守卫**没有调用它、也不读 persisted 的深度**，两处各管各的：别把「子 agent 不继承全权限」的判据说成它的实现，也别把其中一个改成另一个的口径。
- 「装了没生效」时先看这几条 warn 有没有出现，见 `ops/troubleshooting`。

## 锚点

- `src/host.ts#apply` — 宿主插件的全部行为：订阅 `agent/created` + 扫已存在 agent
- `src/host.ts#delegationDepthOf` — 导出的深度读取工具：persisted 与 runtime 取大、非法值抛错；权限切换的守卫不调用它、也不读 persisted 深度
- `src/index.ts#delegationDepthOf` — 它从包入口导出，是公开工具而不是守卫的内部实现
- `tests/plugin.spec.ts` — 文件级：`子 agent（subagentDepth > 0）不切权限` 与 `delegationDepthOf 取 persisted 与 runtime 的最大值` 两个用例都在这里
- `src/host.ts#name` — 宿主插件名 `dev-domain`，与 patch 里的 id 对应
- `cordis.patch.yml#insert[id=dev-domain]` — 宿主插件在装配里的位置（insert 第一项，inject 只有 agents）
- `cordis.patch.yml#insert[id=agent-preset-registry].config.default` — 默认 preset 的落点
- `AGENTS.md#规则` — 规则 4：persona 由 preset 层注册，不回到宿主层
