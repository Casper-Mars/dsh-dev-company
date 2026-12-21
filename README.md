# @casper-mars/dsh-dev-company

dsh 的研发公司角色包：把 CTO、PM、Dev、UI/UX 四个角色合成一个插件包。
内含 7 个 agent preset、48 个只读角色 Skill 与 1 个跨角色共享工作交接与流转 Skill（`dev-company-workflow`）。

## 内容

| preset | 名称 | Skill 数 |
|--------|------|----------|
| `cto` | CTO | 12 + 共享 1 |
| `pm` | 产品经理 | 10 + 共享 1 |
| `uiux` | UI/UX 设计师 | 7 + 共享 1 |
| `dev-leader` | Leader | 19（dev 共享）+ 共享 1 |
| `dev-developer` | Developer | 同上 |
| `dev-tester` | Tester | 同上 |
| `dev-reviewer` | Reviewer | 同上 |

- 默认 preset：`cto`。
- 每个 preset 自带上下文压缩组（`compaction-basic` / `command-compact` / `tool-result-pruner`）。
- `dev-domain` 宿主插件做两件事：把 dev 角色会话的权限预设切到 `danger-full-access`（它派生的子会话由 dsh 继承同一权限，不是只给子会话只读）；以及在插件激活处把工单链路（store / runtime / 调度器 / 审核决定器 / 飞书卡片轮询 / 飞书回调长连接 / 文档导入 / Web 数据通道）各装一个实例，并把六个 `workitem_*` 工具注册给 agent（`ctx.tools`）——否则 agent 拿不到工具，工单会一直续租停在 `working`。
- 各 preset 的 persona 与 Skill 由对应的 assets 子路径插件在 preset scope 注册（`assets/cto`、`assets/pm`、`assets/uiux`、`assets/dev-*`）。

## 配置（`dev-domain` 的 patch 行）

工单链路的配置写在 `cordis.patch.yml` 里 `dev-domain` 的 `config`（schema 与校验在 `src/config.ts`，任何字段缺省都取默认值）：

```yaml
- id: dev-domain
  name: "@casper-mars/dsh-dev-company"
  inject: [agents]
  config:
    rolePreset:            # 承接角色 → preset；缺项的角色不派发
      cto: cto
      pm: pm
      uiux: uiux
      dev: dev-leader
    lease_ttl: 60s          # 认领租约时长（**必须带单位**：ms / s / m / h；裸数字一律拒）
    max_attempts: 3         # 每张工单的尝试上限
    files_dir: .dev-company/files          # 文件根目录（相对工作区根）
    store_path: .dev-company/dev-company.sqlite   # 本地库（相对工作区根，或 :memory:）
    tick_interval: 30s      # 调度 tick 周期（只挂一个定时器；同样必须带单位）
    im:                     # 飞书接入（评审卡片 + 回调 + 文档导入）；enabled=false（默认）时不加载飞书 SDK、不连飞书
      enabled: false        # true 时：启动飞书长连接收卡片回调 + 建出站客户端（发卡 / patch）与卡片轮询器
      app_id: ""            # 飞书应用 app_id：enabled=true 时必填，且必须是 cli_ 开头 + 16 位十六进制（与飞书长连接 SDK 同口径）
      app_secret: ""        # 飞书应用 app_secret：enabled=true 时必填（配置报错里不回显值）
      allowed_chat_ids: []  # 允许发卡 / 回调的群 id 白名单：enabled=true 时至少一个，第一项是发卡群
      poll_interval: 30s    # 卡片轮询周期（同样必须带单位：ms / s / m / h）
      max_cards: 10         # 每轮最多打理的待审核工单数
      doc_folder_token: ""  # 文档导入落盘的云文档目录 token；缺省则文档导入不启用，卡片产物链接回退文件名
```

飞书那段的语义（全部经官方 SDK `@larksuiteoapi/node-sdk`，不手写 HTTP）：

- `im.enabled=false`（默认）：**不加载飞书 SDK、不连飞书**；卡片轮询器、回调处理器、长连接一个都不建。
- `im.enabled=true`：启动**一条**飞书长连接（`WSClient` + `EventDispatcher`，只订阅 `card.action.trigger`）收卡片回调（通过 / 打回 → 审核决定 → toast；`decided_by` 记 `human:feishu:<open_id>`），并建出站客户端（`im.v1.message.create` / `patch` 发卡与改卡）与卡片轮询器（按 `poll_interval` / `max_cards` 把在审工单变卡）；长连接只要 `app_id` / `app_secret`，不需要 verification token / encrypt key。
- `app_id` 必须是 `cli_` 开头 + 16 位十六进制（与飞书长连接 SDK 的校验同一正则）：**形状不对按配置错处理**——`dev-domain` 整段配置判错、工单链路不启用（宿主照常启动，权限切换照常），不会装出一个连不上的长连接。
- `allowed_chat_ids` 是发卡与回调的群白名单：发卡给第一项；不在白名单的群回调只回 warning toast「无权操作这张卡片」。
- `doc_folder_token`：配了就把产物 markdown 导入成飞书文档、链接进卡片（同一材料最多导入 2 次，失败 / 次数用尽回退文件名）；缺省则文档导入不启用、卡片产物链接一律回退文件名（只 warn 一行，不影响发卡与回调）。

配置写错（未知键、单位不对、`im.enabled: true` 却缺 `app_id` / `app_secret` / `allowed_chat_ids`、`app_id` 形状不对）时宿主**只 warn 一行可读错误**（`[dsh-dev-company/config]` 前缀），工单链路不启用、权限切换照常——不静默跳过，也不会启动即崩。

## 安装

```
dsh plugin --profile web add @casper-mars/dsh-dev-company
```

依赖 dsh `>=0.2.2-rc.5 <0.3.0`、Node >= 22.19.0、pnpm >= 11.7.0。以 mount / 自装配方式挂载本包时，**需同时装 `@casper-mars/dsh-agent-base@0.5.0`**（`cordis.patch.yml` 里各 preset 的 `task-tools` 引用它的 `tools/task-leader` 与 `tools/task-readonly`）。

## 开发

```
pnpm install
pnpm typecheck
pnpm test
pnpm build
pnpm verify:install
pnpm compat
```

一条命令跑全部门禁：

```
pnpm verify      # generate:typert → typecheck → test → build → verify:install → lint:wiki
```

它会打一张结果清单（每段退出码）；跨卡集成用例在 `tests/integration/`（双 preset 链路 / 飞书回调 mock / 飞书长连接与文档导入 mock / 租约回收与重启恢复 / 改 `rolePreset` 后派发跟着变），配置与飞书接入的用例是 `tests/config.spec.ts`、`tests/im-feishu.spec.ts`、`tests/im-importer.spec.ts`、`tests/im-ws.spec.ts` 与 `tests/im-lark-sdk.spec.ts`。

- `skills/<role>/<skill>/SKILL.md` 是角色 Skill 正文的唯一来源；`skills/shared/dev-company-workflow/SKILL.md` 是跨角色共享工作交接与流转 Skill，注册在 `cto` / `pm` / `uiux` / `dev-leader` 四个入口 preset。
- `cordis.patch.yml` 是装配的唯一来源：单个 insert + 顶层 `tool-subagent` 覆盖。
- 领域清单与资产校验：`scripts/verify-install.mjs`（94 项）、`scripts/compat-probe.mjs`（7 个 preset 冷启动探测）。

## 迁移与回滚

旧四角色包的迁移映射、部署变更与回滚步骤见 [MIGRATION.md](./MIGRATION.md)。

## 发布

推 main 后由 `.github/workflows/publish-npm.yml` 发布到 GitHub Packages；版本已存在则跳过。

预发布分支（`v2`）不并入 main：在 `v2` 上改 `package.json` 的 `version` 提交后，手工打 `v<version>` 标签并 `gh release create` 挂上 `npm pack` 的 tarball，再用 `gh workflow run publish-npm.yml --ref v2` 把同一版本发到 GitHub Packages。
