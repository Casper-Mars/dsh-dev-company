# 陷阱：装配只能有一个 insert（patch-single-insert）
这页回答：装配只能有一个 insert，加插件要落在哪

## 回答什么

- 「单 insert」管的是哪几件事，红了怎么读
- 加一个插件、改一个 preset 该落在哪儿
- 哪些写法会立刻红

## 结论

- 判据在 `tests/patch.spec.ts`：外层恰好一个条目带 `insert` 数组（数的是「`insert` 是数组」的条目），外层条目恰好两条——另一条是顶层 `tool-subagent` 覆盖；insert 里 9 个 id 的顺序也被钉住（`dev-domain` → `agent-preset-registry` → 7 个 preset）。
- 加插件落在那唯一一个 insert 数组内：属于哪个 preset 就加进那个 preset 的 `config.plugins`；属于全局就按现有顺序插在 insert 的对应位置。别在顶层再开一条 `insert`，也别在顶层放别的新条目——顶层只允许工具覆盖这一类。
- 改 preset 时还会撞到的三条：每个 preset 首项必须是对口的 assets 子路径插件；必须挂 compaction 组且组内恰好三个子插件；测试按 id 取插件，缺一个就红（所以别为了「更整齐」重命名 id）。
- 会立刻红的写法（已被断言钉死不许回来）：`rsi-agent`、顶层 `complete:` 字段、`preset-designer`。
- 边界：这份文件是装配的唯一来源，别在 `src/` 里再拼一份 preset 或工具面；插件 id 唯一（`AGENTS.md#规则` 规则 3）。改完要跑 `pnpm test` 与 `pnpm compat`——组合层证据靠 `--dump-config` 回读，单测全绿不等于装起来能组进配置树。
- 与默认 preset 的关系：默认值写在 insert 里注册表那一项上，不在宿主插件里（见 `modules/host-plugin`）。

## 锚点

- `tests/patch.spec.ts#INSERTS` — 单 insert 的判据（对「insert 为数组」的条目计数）
- `tests/patch.spec.ts#INSERTED` — 展平的插件列表：所有按 id 查找都从它出发
- `tests/patch.spec.ts#byId` — 按 id 取插件，缺项直接红（报错写明缺哪个 id）
- `tests/patch.spec.ts#presetPlugins` — 取某个 preset 的子插件清单
- `cordis.patch.yml#insert` — 唯一的装配入口
- `AGENTS.md#规则` — 规则 3：单 insert、每个 preset 挂 compaction 组、id 唯一
