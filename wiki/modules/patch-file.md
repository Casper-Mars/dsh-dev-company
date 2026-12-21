# 模块：装配文件（patch-file）
这页回答：装配只有一处：单 insert、compaction 组、插件 id 唯一

## 回答什么

- 这份装配文件的外层形状是什么，为什么只能有一个 insert
- insert 里的顺序是什么，每个 preset 必须带什么
- 加插件落在哪，哪些写法会红

## 结论

- 外层固定两条：一个 `insert`（装 9 项）+ 一个顶层 `tool-subagent` 覆盖。顶层再多别的条目、或出现第二个 insert，`tests/patch.spec.ts` 立刻红。
- `dev-domain` 那一项从 dev09 起带 `config`（工单链路配置：`rolePreset` / `lease_ttl` / `max_attempts` / `files_dir` / `store_path` / `tick_interval` / `im` 七字段）。认领的键清单与校验在 `src/config.ts`（未知键报错），`tests/config.spec.ts` 钉着「patch 里这份配置能被解析、值就是方案 §5.2 那些」。加配置键要同时改 `src/config.ts` 与那张断言，别只改 yml。
- insert 的顺序是被钉住的：`dev-domain` → `agent-preset-registry` → 7 个 preset（cto / pm / uiux / dev-leader / dev-developer / dev-tester / dev-reviewer）。默认 preset 写在注册表那一项的 `config.default` 上，值为 `cto`。
- 每个 preset 必须挂一个 compaction 组，组内恰好三个子插件 `compaction-basic` / `command-compact` / `tool-result-pruner`；组是 cordis group、带 isolate。少一组、少一个子插件都红。
- 每个 preset 的第一个子插件是对口的 assets 子路径插件，之后是工具面与分组。每个 preset 都有的工具面：presentation、fs / bash / jobs / skill / todo（`compaction` 组见上一条，也是每个 preset 都有）；`task-tools`（dsh-agent-base 的调度工具）只在 cto / pm / uiux / dev-leader 有；平台工具面本包不挂（见 `pitfalls/platform-coupling`）。
- 按 preset 不同的那几处：`tool-web` 与 `tool-schedule`、以及 `planning` / `workflow` 两个分组只在 cto / pm / uiux 面里；子 agent 工具面是 cto / pm / uiux 挂 `tool-subagent-fork`，dev-leader 挂 `tool-subagent` 与 `tool-subagent-control`，三个 dev 子 agent preset 没有这一面；浏览器工具不在本包挂（原先 dev 侧三种 `browser-*` 插件已删，由宿主层部署的 `dsh-browser-native` 统一注册，见 `pitfalls/platform-coupling`）。
- 四个 dev preset 的人设都由各自的 assets 子路径插件注册（`dev-assets-*`，文本在 `src/roles/dev/persona/*.md`）；patch 里不再有 `dsh-persona` 插件，符合规则 4「persona 由 preset 层 assets 插件注册」。
- 插件 id 唯一（`AGENTS.md#规则` 规则 3）；测试按 id 取插件，缺一个就红。所以加插件要落进那唯一一个 insert 数组、按现有顺序插，别在顶层再开一条。
- 已被断言钉死不许回来的写法：`rsi-agent`、顶层 `complete:` 字段、`preset-designer`。
- 边界：这份文件是装配的唯一来源，别在 `src/` 里再拼一份 preset 或工具面；改它要连带跑 `pnpm compat`——组合层证据靠 `--dump-config` 回读，单测全绿不等于装起来能组进配置树。人设前缀的长度预算见 `pitfalls/persona-budget`。

## 锚点

- `cordis.patch.yml#insert` — 唯一的 insert 数组（装配入口），顺序与内容都由它决定
- `cordis.patch.yml#insert[id=agent-preset-registry].config.default` — 默认 preset = cto
- `cordis.patch.yml#insert[id=preset-cto].config.plugins` — 一个 preset 的子插件清单形状（首项 assets、compaction 组）
- `cordis.patch.yml#insert[id=preset-dev-developer].config.plugins` — 子 agent preset 的工具面形态（首项是 assets 插件，人设由它注册）
- `cordis.patch.yml#insert[id=preset-dev-leader].config.plugins` — dev-leader 的子 agent 工具面（`tool-subagent` + `tool-subagent-control`）与没有 web / schedule / planning / workflow
- `tests/patch.spec.ts#INSERTS` — 单 insert 断言与「外层恰好两条」的判据
- `tests/patch.spec.ts#INSERTED` — 展平后的插件列表，所有按 id 查找都从它出发
- `cordis.patch.yml#insert[id=dev-domain].config` — 宿主插件的工单链路配置（`rolePreset` / `lease_ttl` / `max_attempts` / 路径 / `im`）
- `tests/config.spec.ts#patchConfig` — 文件里「patch 那份 config 能解析」的断言入口
- `AGENTS.md#规则` — 规则 3：单 insert、每个 preset 挂 compaction 组、id 唯一
