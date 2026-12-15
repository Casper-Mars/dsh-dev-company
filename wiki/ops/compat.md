# 运维：兼容探测（compat）
这页回答：兼容探测怎么跑：每日巡检、版本矩阵、不兼容时怎么冒出信号

## 回答什么

- `pnpm compat` 一次校验什么、退出码是什么语义
- 要对哪些 dsh 版本做校验，谁决定
- 每日巡检怎么跑、不兼容时信号出现在哪

## 结论

- 本地：`pnpm compat` 就是 `bash scripts/dsh-compat.sh`，不带参数校 npm 上的 `latest`，带版本号就校那一个，可一次给多个。脚本先保证有 `dist-server/`（缺就先 `pnpm build`），再打发布形态的 tarball，然后为每个目标版本建隔离目录与独立 `DSH_HOME`、装目标版本的 dsh，依次过三层：安装准入（dsh 按 manifest 判，不满足会拒装并打印 requirements）、patch 组合（`--dump-config` 里必须找得到注册表、`default: cto`、7 个 preset、assets 插件）、运行时探针（探针必须打印通过那一句）。退出码：全部目标通过 0，任一目标失败 1，用法错误 2。
- 版本矩阵：`latest` 是阻塞线（必须过）、`next` 是预发布线（允许失败，只做预警），另外可由环境变量手工注入额外版本。上游只认 registry 上的 dist-tags，本包不自己判 semver——不兼容的真实报错交给 dsh 安装准入去打印。
- 每日巡检：兼容巡检工作流每天定时一次（09:17 Asia/Shanghai，cron 按 UTC 写，故意避开整点），合并进 main 与 PR 也各跑一次；矩阵里 `next` 与手工版本不卡 main。工作流文件的路径以点开头，按锚点规则不能作锚点，所以这段事实写在这里。
- 不兼容时怎么冒出信号：定时或手工触发的那次，汇总 job 把结果写成一条 issue（label `dsh-compat`，同时加 `bug`）——有失败就新建或评论已有 issue，正文写失败版本、通过版本、声明范围与运行记录；全部通过时自动评论并关闭遗留 issue。push / PR 触发的失败直接显示在页面与日志里，不造 issue 噪音。
- 边界：跑 compat 需要能访问 npm registry（装 dsh、读 dist-tags），离线或代理不通时会停在安装那一步，退出码 1 而不是 0；它本身不改仓库文件，只用临时目录（每个目标版本跑完删）。本地能过即 CI 能过，因为 CI 走的是同一条脚本。
- 与命令表的关系：`pnpm compat` 是命令表六条既有命令之一，其余见 `ops/commands`。

## 锚点

- `package.json#scripts.compat` — `pnpm compat` 指向 `bash scripts/dsh-compat.sh`
- `scripts/dsh-compat.sh#check_one` — 单版本的三层校验、失败分支与退出码
- `scripts/dsh-compat.sh` — 脚本头注释：三层判据、本地与 CI 同一条路径
- `scripts/dsh-versions.mjs` — 版本矩阵解析：latest 阻塞 / next 预警 / 额外版本注入
- `package.json#engines.dsh` — 安装准入实际拿来判兼容的范围
