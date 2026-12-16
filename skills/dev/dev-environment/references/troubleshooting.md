# 常见故障与处置

> 环境侧报错时读：症状 → 根因 → 处置。


| 症状 | 根因 | 处置 |
|---|---|---|
| `Dev container config (<PROJECT_HOST_DIR>/.devcontainer/devcontainer.json) not found`（文件其实存在） | `WF` 用了宿主路径，但该路径在容器内不可见 | 按 6.2 探测，split 形态改用 `WF="$PROJECT_DIR"` |
| `invalid mount config … bind source path does not exist` | `workspaceMount` 源写成了容器路径 | 源改为 `PROJECT_HOST_DIR` 后重建 |
| 容器起来了但项目目录是空的 | split 形态缺 `workspaceMount`，或源写成容器路径 | 补/改副本里的 `workspaceMount` 后重建 |
| `Dev container not found` | `up` 与 `exec` 的 `--workspace-folder` 不一致 | 统一成同一值 |
| 容器里是别的子项目 | `PROJECT_DIR` 定位错，复用了上层或别的项目的配置 | 以任务目标目录向上找最近的 `.devcontainer/` |
| `Error fetching image details: … TLS connection …` | features 从 ghcr.io 拉取未走代理 | 确认代理值已注入 `containerEnv` 与 CLI 进程环境 |
| 改了 `devcontainer.json` 不生效 | 配置是构建期注入 | 重新 `devcontainer up` |
| `docker exec` 里找不到 go/node | 镜像 PATH 或镜像选错 | `docker exec … sh -c 'echo $PATH; which go'` 后修 env.md |
| 端口被占（e2e 随机端口失败） | `--network=host` 与其他进程共用 | 换随机端口重试；或改用默认网络 + 端口映射 |
| 磁盘涨得很快 | 每卡一个容器 + 每卡一个镜像层 | 回到第 0 节第 2 条：一 repo 一容器 |
| 找不到某容器是谁的 | 裸 `docker run`、无 label；或 devcontainer 随机名 | 第 9.2 节按镜像反查 + 挂载源归属判定；devcontainer 形态按 `local_folder` 标签找 |
