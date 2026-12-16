# 多服务（浏览器 / 数据库 / e2e）

> 需要浏览器 / 数据库 / e2e 时才读；单容器够用就别读。


放在 `$WS/.agent-env/<repo>/compose.yml`，**仍然只有一个入口**：

```bash
docker compose -p "dsh-${REPO}" -f "$WS/.agent-env/$REPO/compose.yml" up -d
docker compose -p "dsh-${REPO}" -f "$WS/.agent-env/$REPO/compose.yml" down -v
```

- `-p dsh-<repo>` 让整套服务可被一条 label/名字前缀识别；
- 服务容器名 `dsh-<repo>-<role>`（`chromium` / `db` / `e2e`），同样带
  `dsh.repo=<repo>` label；
- **禁止**用裸 `docker run` 起「临时凑一下」的服务——那就是这次环境失控的起点。
