---
name: dev-environment
description: Agent 侧开发环境管理规程：把「环境定义」存放在工作区的 <workspace>/.agent-env/（既不是项目仓、也不是 $DSH_HOME），开工前先查后建、一 repo 一容器、交付前按账本与 label 双路核销、收尾按固定顺序回收。本技能只教判断与动作（在哪里放、先查什么、怎么复用、怎么核销），不依赖任何随 skill 分发的脚本；技术栈识别与配置编写由 agent 自己完成。不用于纯文档 / 纯阅读任务。
whenToUse: 任何需要构建、测试、运行、装依赖、起服务的任务开工前（任意语言：Go / Node / Python / Java / Rust…，含版本敏感工具链与 lint）；需要给任务准备容器/浏览器/数据库等运行环境时；用户明确要求使用 dev container 时；任务交付或项目收尾需要回收环境时。不用于纯文档/纯阅读任务（直接在当前环境完成即可）。
---

# 开发环境管理（Agent 侧环境规程）

本 skill 是**唯一**的环境规程：回答「环境定义放在哪、开工先查什么、怎么复用、怎么核销、
按什么顺序回收」，也决定「用什么容器跑命令」——技术栈识别、`devcontainer.json` 生成、
容器创建与回收都在这一个文件里，不再有第二张 skill 分工。

在 Dev Leader 流程里，本 skill 由**阶段 1.5 · 环境确保**（派发编码任务前）与
**阶段 6 · 环境清理**（交付前核销、收尾执行）调用；两处漏做都算交付不完整。

**核心立场**：技术栈识别、依赖判断、配置编写只有 agent 能做，不要指望工具自动完成；
但一致性不靠记性，靠**三条约定 + 一套检查清单**。

## 0. 三条不可协商的约定

1. **环境定义只存工作区**：`$WS/.agent-env/<repo>/`（`$WS` = workspace 根）。**禁止**往项目仓写
   `.devcontainer/`、`Dockerfile`、`make env`、`.env` 之类的环境产物——项目仓只被读、只被改业务代码；
   也**不要**放 `$DSH_HOME`（那是 profile/进程级目录，换个 dsh 进程就丢，且与「工作区里的仓库」不对应）。
   agent 自己跑在**精简容器**里：**不要**在 agent 容器内安装 go / node / python 等 toolchain，
   一律进项目容器执行；文件读写也走容器内路径，不用宿主路径拼接（读不到且会触发沙箱审批）。
2. **一 repo 一容器**：同一仓库的所有 worktree 共用一个容器（`docker run` 形态挂 `<workspace>/projects` 根，
   用 `exec -w <worktree>` 切目录；devcontainer 形态一个 `WF` 一个容器）。**建之前必须先按 label 查**，
   查不到才建。
3. **先核销后拆 worktree**：容器与卷 `reclaim → git worktree remove → worktree prune → 删分支`。
   顺序颠倒会让容器失去可识别的路径锚点，孤儿就再也认不出是谁的。

## 1. 环境定义放在哪（目录约定）

```
$WS/.agent-env/               # $WS = pwd -P 的 workspace 根；不进任何仓库，也不放 $DSH_HOME
├── hostmap.json              # 容器内路径 ↔ 宿主机路径（探测一次，长期复用）
├── images/                   # 可选：自建 dsh-env:<stack> 的 Dockerfile 与构建说明
└── <repo>/                   # 按仓库建目录（repo = 仓库目录名）
    ├── env.md                # 必需：本项目的环境说明（人/AI 都能读）
    ├── devcontainer/         # 可选：devcontainer 后端用的配置副本（见 `references/devcontainer.md`），不在项目仓里改
    ├── Dockerfile            # 可选：基础镜像不满足依赖时才写
    ├── compose.yml           # 可选：需要浏览器 / 数据库 / 多服务时
    └── ledger.jsonl          # 必需：本项目容器/卷流水（appended by agent）
```

为什么放工作区而不是 `$DSH_HOME`：环境是**跟着工作区里的仓库走**的（`$WS/projects/<repo>` 与
`$WS/.agent-env/<repo>` 一一对应），换一个 dsh 进程/会话仍能读到同一份定义；`$DSH_HOME` 是
profile 级目录，跨进程不稳定，也不方便人工查看与清理。

`env.md` 的最小字段（下表全填，不要留「待补充」）：

```markdown
- 项目：<repo>  @ <git_url>（只读）
- 项目目录：<PROJECT_DIR>（仓库内实际操作的目录；monorepo 子项目就写它，不写挂载根）
- 配置来源：仓库自带 `.devcontainer/`（已复制到本目录 `devcontainer/`）/ agent 侧生成 / 不需要（docker run 形态）
- 镜像：golang:1.26-alpine（含 go1.26.4）/ node:22 / 自建 dsh-env:<stack>
- 额外依赖：bash jq curl lsof（镜像内缺时 apk/apt 装，记下命令）
- 容器名：dsh-<repo>-dev（devcontainer 形态记 containerId 前 12 位）
- label：dsh.repo=<repo> dsh.owner=agent dsh.created_by=<第一个任务的编号>
- 挂载：<WS>/projects → /work（rw，一 repo 一容器靠它复用）
- 卷：dsh-<repo>-gomodcache → /go/pkg/mod；dsh-<repo>-npmcache → /root/.npm
- 工作目录：/work/<repo>
- MODE / WF：same-path|split，WF=<值>（仅 devcontainer 后端需要，见 `references/devcontainer.md` 的 6.2）
- 校验命令：typecheck / test / build 各一条（从仓库脚本抄，不猜）
- 备注：是否有必须走 compose 的服务；配置是否含宿主路径变量（可移植性代价）
```

`<WS>` = `pwd -P` 得到的 workspace 根；环境定义落在 `$WS/.agent-env/`，**不进** `$WS/projects/<repo>`（项目仓），也**不放** `$DSH_HOME`。

**配置跟着项目走，不跟着容器的挂载点走**：先定 `PROJECT_DIR`（任务实际操作的目录——用户点名了子目录
就用它；否则从任务的工作目录逐级向上找最近的 `.devcontainer/`；仍未命中才退回仓库根）。同一仓库允许
存在多份 `.devcontainer/`（monorepo 各子项目各自持有），**不要跨目录复用别的子项目的配置**，也不要用
别的项目的配置顶替。

## 2. 开工决策树（每张卡都走一遍）

```
开工
 │
 ├─0 本任务真的需要环境吗？
 │    纯文档 / 纯阅读 / 纯 grep → 不建环境，直接做（结束）
 │
 ├─1 $WS/.agent-env/<repo>/env.md 是否存在？
 │    ├─ 无 → 读项目事实（第 3 节）→ 写 env.md（+ 必要时 Dockerfile/compose.yml/devcontainer/）
 │    └─ 有 → 第 4 节「复用校验」：env.md 是否仍与项目匹配？
 │              ├─ 匹配 → 复用
 │              └─ 不匹配 → 改 env.md，并在 ledger 记一行 redefined（含原因）
 │
 ├─2 按 label 查本项目容器（**建之前必须查**）
 │    docker ps -a --filter label=dsh.repo=<repo> \
 │      --format '{{.Names}}\t{{.Status}}\t{{.Image}}'
 │    ├─ 有且 Up        → reused，记一行 reuse
 │    ├─ 有但 Exited    → docker start <name> 后记一行 reuse
 │    └─ 无            → 按第 5 节（docker run 形态）或 `references/devcontainer.md`（devcontainer 形态）创建，
 │                       记一行 up
 │
 └─3 之后所有命令都走这一个容器：
      docker run 形态：docker exec -w /work/<worktree> dsh-<repo>-dev <cmd>
      devcontainer 形态：devcontainer exec --workspace-folder "$WF" <cmd>（见 `references/devcontainer.md`）
```

## 3. 读什么来判断项目需要什么（agent 的活，工具替不了）

按存在性依次读，读到就停，不要凭感觉编版本号：

| 文件 | 取什么 |
|---|---|
| `go.mod` | `go <version>` → 选对应 Go 镜像；`require` 里有无 cgo 依赖（决定要不要装 gcc） |
| `package.json` / `pnpm-lock.yaml` | `engines.node` / `packageManager` → Node 版本、pnpm 版本；有无 test/build/typecheck 脚本 |
| `pyproject.toml` / `requirements.txt` | `requires-python`、依赖组 |
| `pom.xml` / `build.gradle*` | Java 版本 |
| `Cargo.toml` | Rust（一般不锁版本） |
| `Makefile` | `test` / `lint` / `build` 目标里**实际命令**（校验命令照抄，不猜） |
| `.devcontainer/devcontainer.json` | 仓库自带环境 → 走 `references/devcontainer.md`（配置复制到 agent 侧，用 `--override-config`） |
| `Dockerfile` / `docker-compose.yml` | 官方运行方式，可作为镜像与依赖依据 |
| `scripts/*.sh` 头部注释 | 脚本对宿主工具的依赖（例如 `bash / go / jq / curl / lsof`） |

**只读不改**：这些文件是事实来源，读它们不产生任何 commit。

## 4. 复用校验（env.md 可能已过期）

三件事都要做，缺一条就当作「不匹配」：

```bash
# 4.1 版本比对：项目声明 vs env.md 记录（不同则改 env.md）
grep -E '^go |^node ' go.mod package.json 2>/dev/null

# 4.2 实测容器里的真实版本（不信任 env.md 的自述）
docker exec dsh-<repo>-dev sh -c 'go version; node -v; pnpm -v; jq --version; lsof -v 2>&1 | head -1'

# 4.3 挂载是否仍然正确（split 形态下宿主路径变了会让容器看着正常却写错目录）
docker inspect dsh-<repo>-dev --format '{{range .Mounts}}{{.Source}} -> {{.Destination}}{{"\n"}}{{end}}'
```

devcontainer 后端的容器名随机：4.2 / 4.3 用 ledger 里记的 `containerId` 代替容器名
（`docker exec <containerId> …` / `docker inspect <containerId> …`），4.3 同时是「宿主路径变量是否
与当前机器匹配」的检查——挂载源对不上说明配置是从别的布局带过来的（见 `references/devcontainer.md` 的 6.2）。

任何一条不符 → 改 `env.md`，容器差别大就 `docker rm -f` 重建（先记一行 redefined 再记 up）。

## 5. 创建容器（默认形态：`docker run`，唯一模板，照抄改值）

技术栈能用一个镜像覆盖、且仓库不自带 `.devcontainer` 时用本形态；需要多技术栈 features 组合或仓库
自带配置时走 `references/devcontainer.md` 的 devcontainer 后端。

```bash
WS=$(pwd -P)                 # 当前 workspace 根
REPO=<repo>                  # 仓库目录名
HOST_WS=<宿主机上的 WS 路径>  # split 形态必需，探测见 5.1

docker run -d \
  --name "dsh-${REPO}-dev" \
  --label "dsh.repo=${REPO}" \
  --label "dsh.owner=agent" \
  --label "dsh.created_by=${WORK_ID}" \
  --label "dsh.ws=${WS}" \
  --network=host \
  -v "${HOST_WS}/projects:/work" -w "/work/${REPO}" \
  -v "dsh-${REPO}-gomodcache:/go/pkg/mod" \
  -v "dsh-${REPO}-gobuildcache:/root/.cache/go-build" \
  golang:1.26-alpine sleep infinity
```

- **挂 `projects/` 而不是单个 worktree**：这是「一 repo 一容器」的实现方式；
  各卡用 `docker exec -w /work/<worktree> …` 切目录，互不干扰。
- 卷名带 repo 前缀（`dsh-<repo>-*`），避免跨项目误用；需要清缓存时显式
  `docker volume rm dsh-<repo>-gomodcache`。
- 镜像内缺工具时在容器里装（`apk add --no-cache bash jq curl lsof`），**把安装命令写回
  `env.md` 的「额外依赖」**；若每个项目都要装同样的东西，考虑自建 `dsh-env:<stack>` 镜像，
  构建命令和镜像 id 也记进 `env.md` / ledger。
- `--network=host` 只在你确实需要从容器访问宿主端口（浏览器验收、e2e 打本地服务）时用；
  否则用默认网络，避免端口冲突面扩大。
- 本节的 `docker run` 是**唯一允许的单镜像用法**：它是「按 `.agent-env` 规格、带 label 起的项目容器」。
  不得用它给探测不到的技术栈「凑一个能跑的环境」，也不得用别的项目的镜像/配置顶替。

### 5.1 探测宿主机路径（split 形态，一次性）

```bash
# 容器内拿不到宿主路径，用挂载信息反推（本容器自身就是 agent 容器）
docker inspect "$(hostname)" --format '{{range .Mounts}}{{.Source}} -> {{.Destination}}{{"\n"}}{{end}}'
# 例：/Users/xxx/project/opc/devcontainer/test -> /workspace
# → HOST_WS=/Users/xxx/project/opc/devcontainer/test
```

探测结果写进 `$WS/.agent-env/hostmap.json`，之后每张卡直接取，不要重新猜。
判定规则：宿主前缀在容器内**也可见** → same-path（`HOST_WS=$WS`）；不可见 → split（用探测值）。
同一份探测值同时供 devcontainer 形态的 `PROJECT_HOST_DIR` 使用（见 `references/devcontainer.md` 的 6.2）。

## 6. devcontainer 后端

只有仓库自带 `.devcontainer/`、或要在 agent 侧生成时才走这条后端（6.1 生成 / 6.2 `WF` 取值 / 6.3 构建回收）。操作细节在 `references/devcontainer.md`，本文件只留原则：配置只落 `$WS/.agent-env/<repo>/devcontainer/`，不往项目仓写东西。常规形态按第 5 节的 `docker run` 走。

## 7. 多服务（浏览器 / 数据库 / e2e）

放在 `$WS/.agent-env/<repo>/compose.yml`，**仍然只有一个入口**：

```bash
docker compose -p "dsh-${REPO}" -f "$WS/.agent-env/$REPO/compose.yml" up -d
docker compose -p "dsh-${REPO}" -f "$WS/.agent-env/$REPO/compose.yml" down -v
```

- `-p dsh-<repo>` 让整套服务可被一条 label/名字前缀识别；
- 服务容器名 `dsh-<repo>-<role>`（`chromium` / `db` / `e2e`），同样带
  `dsh.repo=<repo>` label；
- **禁止**用裸 `docker run` 起「临时凑一下」的服务——那就是这次环境失控的起点。

## 8. 记账（每次 up / reuse / redefined / audit / retain / reclaim 各一行）

账本是**一行一条 JSON** 的追加型文件。schema 以历史 66 行为基线（不要另起字段名，历史行不重写）：

| 键 | 必填 | 说明 |
|----|------|------|
| `ts` | 是 | UTC ISO8601，`date -u +%FT%TZ` |
| `repo` | 是 | 仓库名 |
| `event` | 是 | `up` / `reuse` / `redefined` / `audit` / `retain` / `reclaim` |
| `name` | 是 | 容器名（devcontainer 后端填 containerId 前 12 位） |
| `by` | 是 | 写入者：任务号 或 `<项目>-closeout` |
| `note` | 是 | 一句话：做了什么 / 为什么保留；说不清就贴命令 |
| `id` | 否 | 容器 id 前 12 位；不适用写 `n/a` |
| `image` | 否 | 镜像；不适用写 `n/a` |

写法：**node 单行**（agent 容器里有 node，没有 jq / python3；也不要把 JSON 拼进 heredoc，note 一带引号就会坏）。

```bash
node -e 'const [ts,repo,event,name,id,image,by,note]=process.argv.slice(1);
process.stdout.write(JSON.stringify({ts,repo,event,name,id,image,by,note})+"\n")' \
  "$(date -u +%FT%TZ)" "$REPO" up "dsh-$REPO-dev" \
  "$(docker inspect -f '{{.Id}}' "dsh-$REPO-dev" 2>/dev/null | cut -c1-12)" \
  "golang:1.26-alpine" "$WORK_ID" "按 env.md 起容器" \
  >> "$WS/.agent-env/$REPO/ledger.jsonl"
```

校验（交付前跑一次，退出码非 0 即账本不合格）：

```bash
node -e '
const fs=require("fs");const p=process.argv[1];
const need=["ts","repo","event","name","by","note"];
const evs=new Set(["up","reuse","redefined","audit","retain","reclaim"]);
let bad=0,n=0;
for(const [i,l] of fs.readFileSync(p,"utf8").split("\n").entries()){
  if(!l.trim()) continue; n++;
  try{const d=JSON.parse(l);
    const miss=need.filter(k=>!d[k]);
    if(miss.length||!evs.has(d.event)){bad++;console.log(`line ${i+1}: miss=${miss.join(",")||"-"} event=${d.event}`)}}
  catch(e){bad++;console.log(`line ${i+1}: not json`)}}
console.log(bad?`FAIL ${bad}/${n}`:`OK ${n} rows`);process.exit(bad?1:0)' \
  "$WS/.agent-env/$REPO/ledger.jsonl"
```

规则：只追加不改写历史行；同一动作只记一行；`retain` 必须写 `note` 说明保留理由；
不用 `write` 临时文件再 `cat >>`（三步并一步，且临时文件易残留）。

## 9. 交付前核销（固定两步，缺一步不算交付完成）

```bash
# 9.1 账本侧：本项目应有的容器都在？状态是否 active 却没被复用？
docker ps -a --filter "label=dsh.repo=${REPO}" \
  --format '{{.Names}}\t{{.Status}}\t{{.Image}}\t{{.Label "dsh.created_by"}}'

# 9.2 label 侧兜底：本项目用过镜像、但没有本 repo label 的容器（漏登/裸 docker run 留下的）
for img in $(grep -o 'image=[^ ]*' "$WS/.agent-env/$REPO/env.md" | cut -d= -f2 | sort -u); do
  docker ps -a --filter "ancestor=$img" --format '{{.ID}}\t{{.Names}}\t{{.CreatedAt}}\t{{.Image}}'
done
# 逐个判定归属：看挂载源是否落在本 workspace 下
docker inspect <id> --format '{{range .Mounts}}{{.Source}}{{"\n"}}{{end}}'
```

devcontainer 后端的容器没有 `dsh.repo` label，9.1 换用它自己的标签补一遍（见 `references/devcontainer.md` 的 6.3）：

```bash
docker ps -a --filter "label=devcontainer.local_folder=${WF}" --format '{{.Names}}\t{{.Status}}\t{{.Image}}'
```

交付说明里必须出现其中之一：

- **孤儿清单为空**（贴命令与空输出）；或
- **显式保留**：列出容器名 + 理由（例：`dsh-<repo>-dev` 保留，下张卡还要用），并在 ledger 记
  `retain`。

判定「孤儿」的口径：`dsh.repo=<repo>`（或 `devcontainer.local_folder=<WF>`）存在、但项目已收尾 /
该容器挂载的目录已不存在 / created_by 的卡已交付且无后续卡 → 回收。**不确定归属的容器一律不删**，
写进交付说明交人判断（本机同时跑着别人的容器是常态）。

## 10. 收尾（顺序写死）

```
1. 核销并回收容器/卷   docker rm -f dsh-<repo>-dev；docker ps -a --filter label=devcontainer.local_folder=<WF> 后 rm -f；compose down -v
                       docker volume rm dsh-<repo>-*（默认保留缓存，项目结束再删）
2. git worktree remove <项目 worktree>
3. git worktree prune；删项目分支（-d 保护，确认 PR 已合并）
```

项目级收尾（最后一个任务 + 合并 PR 合并后）才动「镜像 / 全局缓存卷」；中途只删本项目的容器与
服务，保留缓存以复用。

## 11. 子 agent 协议（派发/被派发时都要遵守）

- **共享环境由 Leader 独占管理**：Developer / Tester 只使用 Leader 给的容器名与 `WF`，
  **禁止**自己 `docker run` / `devcontainer up` / 改 `.devcontainer/`（多 agent 并行时重建容器
  会互相打断）。
- **私有环境自建者负责登记**：确需自建（浏览器验收、独立 e2e），必须在报告里写
  `name=… id=…` 与 `已回收|待回收`，并写进本项目 ledger。
- **中断兜底**：agent 被中止时不会执行收尾段，因此 Leader 的交付核销（第 9 节）是唯一兜底，
  不能假设子 agent 一定清理过。

## 12. 常见故障与处置

环境侧报错时读 `references/troubleshooting.md`（容器起不来、挂载不对、端口冲突、镜像拉不到等）。

## 禁止项

- 禁止在前台 bash 里用 `&` / `nohup` 起**任何需要跨调用驻留的进程**（dev server、mock server、数据库、队列消费者、文件 watcher、daemon、长跑压测等）：Linux 沙箱是 bwrap 私有 PID namespace，调用一结束就会连子进程一起回收。判断标准：**起完之后还要在后续调用里访问、观察或停止**的，一律 `run_in_background: true` 起、`job_output` 等到 ready、`job_kill` 收尾；只有能在单次超时内自行结束的命令才用前台。正式验收仍按第 7 节进项目容器。
- 禁止把环境定义写进项目仓（`.devcontainer/`、`Dockerfile`、`.env`、`make env` 一律不落仓库）。
- 禁止在 agent 自己的容器内安装 go / node / python 等语言 toolchain；编码任务一律进项目容器。
- 禁止用宿主路径拼接文件读写（读不到且会触发沙箱审批）；文件操作走容器内路径。
- 禁止不查 label 就 `docker run` 新容器（这是「一卡一容器」和孤儿容器的唯一来源）。
- 禁止用裸 `docker run` 替代 compose（多服务必须进 `compose.yml`）。
- 单镜像 `docker run` **只允许**用于「按本 skill 第 5 节规格、带 label 起的项目容器」；禁止用它给
  探测不到的技术栈硬凑环境，也禁止用别的项目的配置/镜像顶替。
- 禁止在 build / `devcontainer up` 失败时反复盲改而不报告：调整一次仍失败就报错原文 + 配置路径 +
  已排除的假设。
- 禁止为绕过沙箱拦截而换命令；拦截时报「需要一次更宽放行」，由用户决定。
- 禁止跳过第 9 节核销就宣布交付。
- 禁止全局清理（`docker system prune`、`docker volume prune`）：会误删别人的容器/卷。
- 禁止先删 worktree 再回收容器。
- 禁止删除归属不明的容器——写进交付说明交人判断。

## 检查清单

开工前：

- [ ] 判断过「本任务是否真的需要环境」（纯文档任务不建）
- [ ] `$WS/.agent-env/<repo>/env.md` 存在且已通过第 4 节三项校验（版本比对 / 容器内实测 / 挂载核对）
- [ ] 已按 label 查过本项目容器，结论是「复用」或「新建」并已写入 ledger
- [ ] devcontainer 后端：已写明 `PROJECT_DIR`、探测到的 MODE（same-path / split）与 `WF`，且 `up` / `exec` 取值一致；自动生成配置时已告知生成路径与宿主路径变量带来的可移植性代价
- [ ] 容器内**实际跑通**至少一条命令并回显真实版本号；容器内工作目录内容与 `PROJECT_DIR` 一致（split 形态确认 bind 生效）
- [ ] 未向项目仓写入任何环境产物（`git status --short` 不出现环境文件）

交付前：

- [ ] 第 9.1 节 label 清单与第 9.2 节兜底反查都已执行，输出贴在交付说明里（devcontainer 后端另贴 `local_folder` 清单）
- [ ] 孤儿要么已回收、要么已按 `retain` 记账并写明理由
- [ ] 交付声明含：容器名 / 镜像 / 账本行数 / 核销结论
- [ ] 失败路径如实报告：错误原文 + 已排除的假设 + 下一步建议，不伪造通过结果

收尾：

- [ ] 顺序为 回收容器与卷 → `worktree remove` → `worktree prune` → 删分支
- [ ] `docker ps -a --filter label=dsh.repo=<repo>` 为空（或仅剩显式保留项）
- [ ] 项目结束后清理镜像与缓存卷（`docker volume rm dsh-<repo>-*`）

## 浏览器测试（browserless）

- 被测服务在容器网络里的地址是 `<服务名>:<端口>`；从浏览器容器访问不要用宿主 `127.0.0.1:<端口>`。
- 浏览器跑在 `browserless` 容器里：`127.0.0.1` 指浏览器自己；`host.docker.internal` 可能被宿主代理拦截。CDP 连接必须带 `--no-proxy-server`。
- 不要为了跑测试自行安装 Chrome。`browser` 工具连不上或页面报 `ERR_HTTP_RESPONSE_CODE_FAILURE` 时，先停下报告现象与 URL，不要改用本地 Chromium 绕过。
- 与本项目同网络的容器之间可直接用服务名互访；浏览器服务固定为 `http://browserless:3000`。
