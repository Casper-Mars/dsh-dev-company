# 角色与 preset
这页回答：本仓有哪四个角色、七个 preset，谁能把活派给谁，默认落到哪个。

## 回答什么

- 四个角色各是什么，哪些 preset 挂在它们名下
- 哪些 preset 能把活派给别的 preset，哪些只能同 preset 复制子会话
- 默认 preset 是哪个、改默认要核对哪几处
- dev 会话的全权限在哪儿切、子会话的权限从哪来

## 结论

结论一：四个角色是 CTO、PM、UI/UX、Dev；七 preset 是 `cto`、`pm`、`uiux`，外加 Dev 的四个身份 `dev-leader`、`dev-developer`、`dev-tester`、`dev-reviewer`。宿主插件 `dev-domain` 与七个 preset 都写在 `cordis.patch.yml` 唯一的那次 insert 里，顺序固定为 dev-domain → agent-preset-registry → 七个 preset，顺序或数量被 `tests/patch.spec.ts` 挡着。

结论二：默认 preset 是 `cto`，写在 agent-preset-registry 的 `config.default`；仓库规则第 5 条同口径复述了一遍，改默认值要同时核对两处。

结论三：能指定派发目标 preset 的只有 `dev-leader`：它的 `tool-subagent` 配置里 `allowedAgentPresets` 只列 `dev-developer`、`dev-reviewer`、`dev-tester`，漏传 `agent_preset` 时兜底 `dev-tester`，`maxDepth` 为 1（子 agent 不能再往下派）。`cto`、`pm`、`uiux` 用的是 fork 模式的子会话（同 preset 复制，`maxDepth` 1），派不出别的 preset。

结论四：Dev 域的会话权限在宿主层切换：`dev-domain` 只对「组成 preset 属于 dev 四个身份、且不是子会话」的会话设 `danger-full-access`。子会话的权限由 dsh 在派生时按父会话继承（父是 `danger-full-access`，子也是）——这一点已确认接受，别再写成「子 agent 不继承」，见 `decisions` 的 ADR-7。

结论五：每个 preset 的工具面由它自己的 `plugins` 列表决定，角色差异（平台工具面档位、task-tools 档位、browser、子 agent 方式、compaction 组）全在这一层，不进人设正文。

## 锚点

- `cordis.patch.yml#insert[id=agent-preset-registry]` — 默认 preset 是 cto（主锚点）
- `cordis.patch.yml#insert` — dev-domain 与七个 preset 都在同一次 insert 里
- `cordis.patch.yml#insert[id=preset-dev-leader].config.plugins[id=tool-subagent].config.allowedAgentPresets` — 能派给哪些 preset
- `cordis.patch.yml#insert[id=preset-dev-leader].config.plugins[id=tool-subagent].config.agentPreset` — 漏传 agent_preset 时的兜底
- `src/host.ts#apply` — dev 会话权限切换的注册入口
- `src/host.ts#DEV_PRESETS` — 哪些 preset 享受 dev 全权限
- `AGENTS.md#规则` — 规则 5：默认 preset 是 cto
- `tests/patch.spec.ts` — preset 数量、顺序、default 与 tool-subagent 的机检
