# @casper-mars/dsh-dev-company

dsh 的研发公司角色包：把 CTO、PM、Dev、UI/UX 四个角色合成一个插件包。
内含 7 个 agent preset 与 48 个只读 Skill。

## 内容

| preset | 名称 | Skill 数 |
|--------|------|----------|
| `cto` | CTO | 12 |
| `pm` | 产品经理 | 10 |
| `uiux` | UI/UX 设计师 | 7 |
| `dev-leader` | Leader | 19（dev 共享） |
| `dev-developer` | Developer | 同上 |
| `dev-tester` | Tester | 同上 |
| `dev-reviewer` | Reviewer | 同上 |

- 默认 preset：`cto`。
- 每个 preset 自带上下文压缩组（`compaction-basic` / `command-compact` / `tool-result-pruner`）。
- `dev-domain` 宿主插件做两件事：把 dev 角色会话的权限预设切到 `danger-full-access`（它派生的子会话由 dsh 继承同一权限，不是只给子会话只读）；以及在插件激活处把工单链路（store / runtime / 调度器 / 审核决定器 / 飞书卡片轮询 / Web 数据通道）各装一个实例，并把六个 `workitem_*` 工具注册给 agent（`ctx.tools`）——否则 agent 拿不到工具，工单会一直续租停在 `working`。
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
    im:                     # 飞书评审卡片；enabled=false 时不建客户端 / 轮询器 / 回调
      enabled: false
      app_id: ""
      app_secret: ""
      allowed_chat_ids: []
      poll_interval: 30s
      max_cards: 10
      doc_folder_token: ""
```

配置写错（未知键、单位不对、`im.enabled: true` 却缺 `app_id` / `app_secret` / `allowed_chat_ids`）时宿主**只 warn 一行可读错误**（`[dsh-dev-company/config]` 前缀），工单链路不启用、权限切换照常——不静默跳过，也不会启动即崩。

## 安装

```
dsh plugin --profile web add @casper-mars/dsh-dev-company
```

依赖 dsh `>=0.2.2-rc.5 <0.3.0`、Node >= 22.19.0、pnpm >= 11.7.0。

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

它会打一张结果清单（每段退出码）；跨卡集成用例在 `tests/integration/`（双 preset 链路 / 飞书回调 mock / 租约回收与重启恢复 / 改 `rolePreset` 后派发跟着变），配置与飞书客户端的用例是 `tests/config.spec.ts` 与 `tests/im-feishu.spec.ts`。

- `skills/<role>/<skill>/SKILL.md` 是 Skill 正文的唯一来源。
- `cordis.patch.yml` 是装配的唯一来源：单个 insert + 顶层 `tool-subagent` 覆盖。
- 领域清单与资产校验：`scripts/verify-install.mjs`（93 项）、`scripts/compat-probe.mjs`（7 个 preset 冷启动探测）。

## 迁移与回滚

旧四角色包的迁移映射、部署变更与回滚步骤见 [MIGRATION.md](./MIGRATION.md)。

## 发布

推 main 后由 `.github/workflows/publish-npm.yml` 发布到 GitHub Packages；版本已存在则跳过。

预发布分支（`v2`）不并入 main：在 `v2` 上改 `package.json` 的 `version` 提交后，手工打 `v<version>` 标签并 `gh release create` 挂上 `npm pack` 的 tarball，再用 `gh workflow run publish-npm.yml --ref v2` 把同一版本发到 GitHub Packages。
