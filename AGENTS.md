# AGENTS.md

面向在本仓库工作的 agent。

## 仓库结构

| 层 | 位置 | 说明 |
|----|------|------|
| 领域数据 | `src/roles/<role>/domain.ts` | 每个角色的 Skill 元数据与 persona |
| 人设 | `src/roles/<role>/persona.ts`（dev 为 `src/roles/dev/persona/LEADER.md`） | 人设正文 |
| 插件行为 | `src/host.ts` / `src/assets.ts` / `src/plugin.ts` | 宿主权限切换、preset 资产工厂、Skill 注册 |
| Skill 加载 | `src/firmware.ts` | SKILL.md 读取与 frontmatter 解析 |
| Skill 正文 | `skills/<role>/<skill>/SKILL.md` | 唯一来源，只读 |
| 装配 | `cordis.patch.yml` | 单 insert：dev-domain + registry + 7 preset；顶层 tool-subagent 覆盖 |

## 命令

| 命令 | 说明 |
|------|------|
| `pnpm install` | 安装 devDependencies |
| `pnpm typecheck` | 类型检查 |
| `pnpm test` | vitest 全部用例 |
| `pnpm build` | 产出 `dist-server/` |
| `pnpm verify:install` | 80 项包内资产自检 |
| `pnpm compat` | 安装准入 → patch 组合 → 冷启动探针 |

## 规则

1. `skills/` 是唯一 Skill 来源；新增或删除 Skill 时同步 `src/roles/<role>/domain.ts`、`scripts/verify-install.mjs`、`scripts/compat-probe.mjs`、测试断言与 README。
2. 每个 Skill 的 frontmatter 只有 `name` / `description` / `whenToUse` 三个单行字段，`name` 等于目录名。
3. `cordis.patch.yml` 只保留一个 insert；每个 preset 必须挂 compaction 组；顶层插件 id 唯一。
4. persona 必须由 preset 层 assets 插件注册（`deployment:persona-prefix`），不回到宿主层注入。
5. 默认 preset 是 `cto`（`agent-preset-registry.default`）。
6. 兼容性声明只有 `package.json` 的 `engines.dsh` 一处。
7. 发布前跑 `pnpm build && pnpm test && pnpm verify:install`。
