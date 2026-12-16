# 迁移说明：四角色包合并为 dsh-dev-company

日期：2026-12-15
技术方案：https://www.feishu.cn/docx/DaNPdC7iSoRWlvx0LMdc60JVnbJ

## 旧包 → 新包

| 旧包 | 旧版本 | preset | 处理 |
|------|--------|--------|------|
| `@casper-mars/dsh-agent-cto` | 0.10.3 | `cto` | 已并入，仓库已归档 |
| `@casper-mars/dsh-agent-pm` | 0.9.1 | `pm` | 已并入，仓库已归档 |
| `@casper-mars/dsh-agent-dev` | 0.14.0 | `dev-leader` / `dev-developer` / `dev-tester` / `dev-reviewer` | 已并入，仓库已归档 |
| `@casper-mars/dsh-agent-uiux` | 0.2.1 | `uiux` | 已并入，仓库已归档 |
| — | — | 合计 | `@casper-mars/dsh-dev-company@0.1.0`（7 preset / 49 Skill；pm-repo-ops 与 uiux-handoff 后续已移除，现为 47） |

preset id 全部保持不变，kit 的 `presetByKind`、驿传派单与平台代码零改动。

## 部署侧变更（sanding）

`~/project/opc/sanding/deployment/.env` 的 `DSH_MERGED_PLUGIN_SPECS` 中四项：

```
@casper-mars/dsh-agent-cto@0.10.3 @casper-mars/dsh-agent-uiux@0.2.1 @casper-mars/dsh-agent-pm@0.9.1 @casper-mars/dsh-agent-dev@0.14.0
```

替换为：

```
@casper-mars/dsh-dev-company@0.1.0
```

两个 Host（`dsh-agent` / `dsh-agent-2`）的 profile 已清理并重新初始化，`smee` 已随 `dsh-agent` 一起重建。

验证：
- `dump-config`：11 个 preset（4 官方 + 7 角色），默认 `cto`，`compaction` 齐全；
- `scripts/status.sh`、`scripts/smoke-test.sh` 全绿；
- 两个 worker 均注册 7 个 kinds。

## 回滚预案

旧四个版本仍保留在 GitHub Packages，未删除。观察期一周（至 2026-12-22）。

回滚步骤：

1. 将 `deployment/.env` 与 `.env.example` 的 `DSH_MERGED_PLUGIN_SPECS` 中 `@casper-mars/dsh-dev-company@0.1.0` 换回四行旧 spec：
   ```
   @casper-mars/dsh-agent-cto@0.10.3 @casper-mars/dsh-agent-uiux@0.2.1 @casper-mars/dsh-agent-pm@0.9.1 @casper-mars/dsh-agent-dev@0.14.0
   ```
2. 备份并清理两个 Host 的 `profiles/web`（`package.json` / `pnpm-lock.yaml` / `node_modules` / `.plugin-manager`），保留 `cordis.patch.yml`、`cordis.yml`、`webhook`；
3. `docker compose up -d --force-recreate dsh-agent dsh-agent-2 smee`；
4. 跑 `scripts/status.sh`、`scripts/smoke-test.sh` 确认。

> 注意：回滚后 preset id 不变，kit 与平台无需改动；旧仓库已归档，仅用于查阅历史，不再接受推送（需回滚代码时先取消 GitHub 归档）。

## 后续维护

- 新功能只改本仓库，`@casper-mars/dsh-dev-company` 统一发版；
- 旧四仓库不再发布新版本；
- 兼容性声明唯一真源：`package.json` 的 `engines.dsh`。
