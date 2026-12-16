# devcontainer 后端

> 只有仓库自带 `.devcontainer/` 或需要在 agent 侧生成时才读这段；常规形态走 `SKILL.md` 第 5 节的 `docker run`。


两种情形才走这条后端：**仓库自带 `.devcontainer/devcontainer.json`**（项目作者的事实，优先采用），
或技术栈复杂到需要官方 features 组合而单个镜像覆盖不了。两条路都守同一条底线：
**配置只落 `$WS/.agent-env/<repo>/devcontainer/`，不往项目仓写任何东西**。

- **`PROJECT_DIR`**：任务实际操作的目录（第 1 节）。配置跟着项目走、不跟挂载点走；monorepo 多份配置
  不跨目录复用，也不要用别的项目的配置顶替。`env.md` 的「项目目录 / 配置来源」两行要写清用的是哪一份。
- 仓库自带 → 复制到 agent 侧再指过去；不存在 → 按 6.1 生成；配置若在 split 形态缺 `workspaceMount`，
  在**副本**里补（源用宿主路径，见 5.1 / 6.2），不要改仓库原件。

```bash
mkdir -p "$WS/.agent-env/$REPO"
cp -r "$PROJECT_DIR/.devcontainer/." "$WS/.agent-env/$REPO/devcontainer/"   # 复制，不在仓库内改
devcontainer up \
  --workspace-folder "$WF" \
  --override-config "$WS/.agent-env/$REPO/devcontainer/devcontainer.json"
```

- `devcontainer up` 的容器名不可控（随机名），所以：**解析它的返回 JSON 里的 `containerId`
  立即记进 ledger**，并在 `env.md` 记一行「本 repo 用 devcontainer 后端 + 该 containerId 家族」。
  这是本 skill 唯一允许「名字不可预测」的路径，代价必须用 ledger 补上。

## 6.1 没有 `.devcontainer` 时在 agent 侧生成

生成物写到 `$WS/.agent-env/<repo>/devcontainer/devcontainer.json`，用 `--override-config` 指向它，
**不是** `$PROJECT_DIR/.devcontainer/`。探测 `$PROJECT_DIR` 下的依赖清单，**多个可并存**：

| 文件 | 技术栈 | 官方 feature | 版本提取（可省略） |
|---|---|---|---|
| `go.mod` | Go | `ghcr.io/devcontainers/features/go:1` | 首行 `go 1.24` → `"1.24"` |
| `package.json` | Node | `ghcr.io/devcontainers/features/node:1` | `engines.node` 首个数字段（`^22.0.0` → `"22"`） |
| `pyproject.toml` / `requirements.txt` | Python | `ghcr.io/devcontainers/features/python:1` | `requires-python` 主版本（`3.12`） |
| `pom.xml` / `build.gradle` / `build.gradle.kts` | Java | `ghcr.io/devcontainers/features/java:1` | `<java.version>`（无则省略） |
| `Cargo.toml` | Rust | `ghcr.io/devcontainers/features/rust:1` | 省略 |

**一个都识别不出** → 报告「无法从依赖文件推断技术栈，请告知技术栈或提供
`.devcontainer/devcontainer.json`」并结束，**不要**用 `docker run` 单镜像硬凑（单栈镜像满足不了
多技术栈项目）；这种情况也不要拿别的项目的配置顶替。

只保留与识别结果对应的 feature 与缓存卷，写进 agent 侧那份副本：

```jsonc
{
  "name": "<PROJ>-devcontainer",
  "image": "m.daocloud.io/mcr.microsoft.com/devcontainers/base:ubuntu",
  "features": {
    "ghcr.io/devcontainers/features/go:1": { "version": "1.24" }
  },
  "remoteUser": "root",
  // 仅 MODE=split 时保留下面两行；source 必须是 daemon 视角的宿主路径
  "workspaceMount": "source=${localEnv:PROJECT_HOST_DIR},target=<CONTAINER_WORKSPACE>,type=bind,consistency=cached",
  "workspaceFolder": "<CONTAINER_WORKSPACE>",
  "containerEnv": {
    "HTTP_PROXY": "<PROXY_VALUE>",
    "HTTPS_PROXY": "<PROXY_VALUE>",
    "ALL_PROXY": "<PROXY_VALUE>",
    "NO_PROXY": "localhost,127.0.0.1,::1,host.docker.internal,192.168.65.254"
  },
  "mounts": [
    "source=gomodcache,target=/go/pkg/mod,type=volume",
    "source=gobuildcache,target=/root/.cache/go-build,type=volume"
  ]
}
```

规则：

- `<PROJ>` 用项目目录名；缓存卷按技术栈增删（Node→`/root/.npm`，Python→`/root/.cache/pip`）。
- `<CONTAINER_WORKSPACE>` 用容器内目标路径（如 `/workspaces/<PROJ>`），与 `workspaceFolder`
  保持一致；`PROJECT_HOST_DIR` 是项目目录在**宿主**上的路径（见 5.1 / 6.2），不能用容器路径。
- 代理值取运行环境已有的 `DOCKER_PROXY`，缺省回落 `HTTPS_PROXY`；两者都没有就删掉整块
  `containerEnv`，不要凭空编造代理地址。
- `image` 默认走 DaoCloud 加速前缀；加速站不可用时切回
  `mcr.microsoft.com/devcontainers/base:ubuntu` 并依赖代理。
- 引用宿主路径变量会引入**可移植性代价，必须向用户说明**：在本地 IDE 直接「Reopen in Container」时
  变量为空会导致构建失败；项目要长期给多人用时，应由平台侧改成同路径挂载（回到 MODE=same-path）
  或按项目约定硬编码宿主路径。

## 6.2 `WF` 的取值（CLI 视角 vs daemon 视角）

`--workspace-folder` 的值要**同时**满足两个视角，这是本 skill 最容易出错的一处：

- **CLI 视角**：`devcontainer` CLI 进程跑在 agent 容器内，会去读 `<WF>/.devcontainer/devcontainer.json`
  并计算 `${localWorkspaceFolder}` —— 只认**容器内路径**；
- **daemon 视角**：bind 挂载源由宿主 daemon 解析 —— 只认**宿主路径**（`PROJECT_HOST_DIR`）。

记 `PROJECT_HOST_DIR` 为项目目录在宿主上的路径（宿主挂载根 + `PROJECT_DIR` 相对挂载根的部分；
项目目录就是挂载根时两者相等），探测：

```bash
[ -d "$PROJECT_HOST_DIR" ] && echo MODE=same-path || echo MODE=split
```

- **MODE=same-path**（宿主前缀在容器内同样存在）：`WF="$PROJECT_HOST_DIR"`，配置里**不要**
  写 `workspaceMount`/`workspaceFolder`，走 CLI 默认值。
- **MODE=split**（容器内只重建了挂载根，宿主前缀不可见）：`WF="$PROJECT_DIR"`（容器路径，
  满足 CLI 视角），并在副本里把 `workspaceMount` 的源写成 `PROJECT_HOST_DIR`（满足 daemon 视角）。
- `up` 与 `exec` 使用**同一个** `WF`；CLI 按建容器时写入的 `local_folder` 标签定位容器，
  值不同会报 `Dev container not found`。
- daemon 为远程（`DOCKER_HOST` 指向别处）时，`PROJECT_HOST_DIR` 必须是**那台 daemon 主机**
  上存在的路径。
- **可移植性代价**：带 `workspaceMount` 的配置只在当前宿主布局下成立；把 `.agent-env/<repo>/`
  搬到布局不同的机器上，必须重新探测 MODE 并改 `source`——第 4 节复用校验的 4.3 挂载核对就是
  用来发现这件事的。

## 6.3 构建、执行与回收

先自检 daemon 可达，再构建；首次数分钟，之后走镜像层缓存，容器**保持运行以复用依赖缓存**：

```bash
docker version >/dev/null 2>&1 && docker ps >/dev/null 2>&1 || { echo "宿主机 Docker socket 不可达"; exit 1; }
devcontainer up \
  --workspace-folder "$WF" \
  --override-config "$WS/.agent-env/$REPO/devcontainer/devcontainer.json"

devcontainer exec --workspace-folder "$WF" <CMD>   # 例：devcontainer exec --workspace-folder "$WF" go test ./...
```

- 每次任务一次 `exec`，`WF` 与 `up` 完全一致。
- 修改了 `devcontainer.json` 或 features 后需重新 `up` 才生效——配置是构建期注入，
  不是运行期动态附加。
- **回收按 `local_folder` 标签找**：devcontainer 建的容器没有我们的 `dsh.repo` 自定义 label，
  名字又是随机名，只能按脚本写入的标签定位：

```bash
docker ps -a --filter "label=devcontainer.local_folder=$WF" \
  --format '{{.Names}}\t{{.Status}}\t{{.Label "devcontainer.local_folder"}}'
```

- **不要动别的项目的容器**：回收前先确认 `local_folder` / 挂载源落在本 workspace 下（第 9 节口径）。
- 同一 repo 只允许一个容器（第 0 节第 2 条）：`docker run` 与 devcontainer 两种形态不要混着起，
  决定复用还是新建前，`label=dsh.repo=<repo>` 与 `label=devcontainer.local_folder=<WF>` 两条都要查过。
