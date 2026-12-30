# Dokploy 部署：两个 Application + 自带 Traefik（frps 不发布端口）

本文记录一种不使用 `docker-compose.yml` 的部署形态：lumina-code-server 与
frps 各建为一个 Dokploy **Application**，入站流量全部经 Dokploy 自带的
Traefik，frps 容器不发布任何端口。环境变量样例见 §3，Traefik 配置样例见 §4。

其他形态（compose + nginx、compose + Traefik）见 [README.md](./README.md)。

## 1. 思路

### 1.1 lumina-code-server 不连接 frps

server 进程没有任何发往 frps 的网络连接。`LUMINA_FRPS_*` 在 server 里的用途
只有两类：

| 变量 | 消费方 | 性质 |
|---|---|---|
| `LUMINA_FRPS_TOKEN` / `LUMINA_FRPS_BIND_PORT` / `LUMINA_FRPS_CONTROL` | 桌面端 frpc（经 `/api/frp/config` 下发，`server/src/app/api/frp/config/route.ts`） | frpc 视角的公网坐标 |
| `LUMINA_FRPS_VHOST_URL` / `LUMINA_TRAEFIK_TOKEN` | Traefik（经 `/api/frp/traefik`，`server/src/app/api/frp/traefik/route.ts`） | Traefik 视角的内网地址 |

需要到达 frps 的只有两条流量，两条都经 Traefik：

- 桌面 frpc 的控制信道：`wss://<域名>/~!frp` → Traefik 静态路由 → `http://frps:7000`。
- 移动端的 `/t/<routeId>/`：Traefik http provider 动态路由 → `LUMINA_FRPS_VHOST_URL`。

所以 frps 不需要发布端口，也不需要一个让 server "访问 frps" 的地址变量。
Traefik 访问 frps 的两个地址分别来自 Traefik 自己的配置（§4.2）和
`LUMINA_FRPS_VHOST_URL`，都是"Dokploy 应用名 + 容器内端口"。

```mermaid
flowchart LR
    frpc["桌面 frpc"] -- "wss://lumina.example.com/~!frp" --> tk["dokploy-traefik"]
    mob["移动端"] -- "https://lumina.example.com/t/routeId/" --> tk
    tk -- "lumina-frp-ws 路由<br>http://frps:7000" --> frps["frps 应用<br>无 Ports"]
    tk -- "http provider 生成的路由<br>上游 = LUMINA_FRPS_VHOST_URL" --> frps
    tk -- "Dokploy 域名路由<br>http://lumina-code-server:3000" --> srv["lumina-code-server 应用<br>无 Ports"]
    tk -. "http provider 轮询 /api/frp/traefik" .-> srv
```

### 1.2 依赖的 Dokploy 行为

以下事实已对照 Dokploy 源码（main 分支）与文档核对：

| 事实 | 依据 |
|---|---|
| Application 的域名由 Traefik **file provider** 配置文件承载，每个应用一个文件 `/etc/dokploy/traefik/dynamic/<应用名>.yml`，上游写 `http://<应用名>:<容器端口>` | `packages/server/src/utils/traefik/application.ts`、`utils/traefik/domain.ts` |
| 应用名就是 `dokploy-network` 内的 DNS 名（小写字母、数字、连字符，最长 63 字符；部分版本另允许点和下划线） | 同上；Dokploy 文档 Domains |
| Traefik 容器 `dokploy-traefik` 连接 `dokploy-network`；file provider 目录是 `/etc/dokploy/traefik/dynamic`，`watch: true` | `packages/server/src/setup/traefik-setup.ts` |
| 默认 `traefik.yml` 的 `websecure` 在 entrypoint 级启用 TLS（`http.tls.certResolver: letsencrypt`），不带 `tls` 字段的路由在 443 上同样有证书 | 同上，`getDefaultTraefikConfig` |
| 宿主机 `/etc/dokploy/traefik/traefik.yml` 已存在时 Dokploy 不覆盖，可以手工追加 `providers.http` | 同上，`createDefaultTraefikConfig` |
| Application 的 Networking → Traefik 卡片把文本原样写入该应用的 `<应用名>.yml` | `apps/dokploy/server/api/routers/application.ts` 的 `updateTraefikConfig` |
| Application 的 Mounts 支持 File Mount（内容 + 文件名 + 容器内路径） | Dokploy 文档 Advanced |

### 1.3 约束

- 只能走 wss 模式，`LUMINA_FRPS_CONTROL` 必填。传统直连模式下桌面 frpc 连
  `<登录域名>:LUMINA_FRPS_BIND_PORT` 的裸 TCP（`src/hooks/useServerFrp.ts:145`），
  需要 frps 的 7000 在公网监听，不发布端口后不可用。
- `LUMINA_FRPS_BIND_PORT` 在 wss 模式下只做占位：桌面端取
  `config.control?.port ?? config.bindPort`，有 control 时不使用它的值，但字段
  缺失会判 unavailable。
- frps 容器内监听 `0.0.0.0`（`bindAddr`），这是同网络其他容器能访问它的前提。

## 2. frps 应用

| 项 | 值 |
|---|---|
| Build Type | Docker |
| Docker Image | `snowdreamtech/frps:0.71.0-alpine`（版本选择见 `docker-compose.yml` 的注释） |
| 应用名 | `frps`（本文所有 `http://frps:<端口>` 都引用这个名字） |
| Ports | 不添加 |
| Domain | 不添加 |
| Start command | 留空（镜像 entrypoint 只认 `/etc/frp/frps.toml`） |

Volumes/Mounts → File Mount：

| 字段 | 值 |
|---|---|
| File Path | `frps.toml` |
| Mount Path | `/etc/frp/frps.toml`（必须带文件名；挂到别的路径不生效，见 `docker-compose.yml` 的注释） |
| Content | 见下 |

```toml
# 与 server/deploy/frps.toml 相同
bindAddr = "0.0.0.0"
bindPort = 7000

vhostHTTPPort = 7100

auth.token = "<openssl rand -hex 16>"     # 与 LUMINA_FRPS_TOKEN 一致
```

Networking → Traefik 卡片：贴入 §4.2 的内容。

## 3. lumina-code-server 应用

| 项 | 值 |
|---|---|
| Build Type | Docker |
| Docker Image | `iewnfod/lumina-code-server:latest`（或固定版本号） |
| 应用名 | `lumina-code-server`（§4.1 的 http provider endpoint 引用它） |
| Ports | 不添加（Dokploy 文档：Ports 会干扰域名路由） |
| Domain | `lumina.example.com`，Container port `3000`，HTTPS 开，证书 Let's Encrypt |
| Mounts | Bind Mount：宿主机 `/etc/lumina/data` → 容器 `/data`（SQLite 所在目录；也可用 Volume Mount） |

不要在这个应用的 Traefik 卡片（`lumina-code-server.yml`）里手写配置：Dokploy
在域名增删时会读取并整体重写该文件。

环境变量（`.env` 格式）：

```dotenv
# 注册开关。所有人加入后改为 false。
LUMINA_ALLOW_REGISTRATION=true
# 浏览器经 HTTPS 域名访问，cookie 可以带 Secure 标记。
# 本形态没有发布端口，不存在 http://IP:端口 的访问路径。
LUMINA_COOKIE_SECURE=1

# ---- frp 远程访问 ----
# 与 frps 应用的 frps.toml 里 auth.token 一致；留空 = 不提供远程访问。
LUMINA_FRPS_TOKEN=<openssl rand -hex 16>
# wss 模式下桌面端不使用该值，仅占位（§1.3）。
LUMINA_FRPS_BIND_PORT=7000
# 桌面 frpc 的接入点：拨 wss://<host>/~!frp，必填。
LUMINA_FRPS_CONTROL=wss://lumina.example.com
# Traefik 访问 frps vhost 的地址（应用名 + 容器内端口）。
LUMINA_FRPS_VHOST_URL=http://frps:7100
# 可选：设置后 /api/frp/traefik 要求 Authorization: Bearer <token>，
# 需同步写进 §4.1 的 providers.http.headers。留空 = 开放（只暴露 route id）。
LUMINA_TRAEFIK_TOKEN=<openssl rand -hex 16>
```

`LUMINA_DATA_DIR` 不需要设置，镜像已固定为 `/data`。

## 4. Traefik 配置

### 4.1 静态配置 `/etc/dokploy/traefik/traefik.yml`：追加 http provider

静态配置只在 Traefik 启动时读取。在服务器上编辑该文件，在已有的 `providers`
下追加 `http` 键，已有的 `swarm` / `docker` / `file` 三项保持不变：

```yaml
providers:
  # ...已有的 swarm / docker / file 保持不变...
  http:
    endpoint: "http://lumina-code-server:3000/api/frp/traefik"
    pollInterval: "5s"
    # LUMINA_TRAEFIK_TOKEN 未设置时删除下面两行
    headers:
      Authorization: "Bearer <LUMINA_TRAEFIK_TOKEN>"
```

保存后：Infrastructure → Dokploy Server → Traefik 菜单 → Reload
（或 `docker restart dokploy-traefik`）。重启期间经 Traefik 的服务短暂不可达。

### 4.2 frps 应用 → Networking → Traefik 卡片：控制信道路由

```yaml
http:
  routers:
    lumina-frp-ws:
      rule: "Host(`lumina.example.com`) && Path(`/~!frp`)"
      priority: 200
      entryPoints:
        - websecure
      service: frps-control
  services:
    frps-control:
      loadBalancer:
        servers:
          - url: "http://frps:7000"
```

- `Host` 换成 §3 里配置的域名。路径 `/~!frp` 是 frp 0.71.x 的 ws 拨号路径，固定。
- `priority: 200`：高于 Dokploy 为域名生成的 `Host(...)` 路由（Traefik 未指定
  priority 时取 rule 字符串长度）。
- `entryPoints: [websecure]`：frpc 拨 `wss://`，走 443。80 口上的 `/~!frp`
  落到 Dokploy 的 HTTP→HTTPS 重定向路由。
- 没有 `tls` 字段：证书来自 `websecure` 的 entrypoint 级 TLS（§1.2）。
- WebSocket 升级由 Traefik 原生透传，不需要中间件。

这段内容也可以写成 `/etc/dokploy/traefik/dynamic/` 目录下的独立文件，效果相同。

### 4.3 `/t/<routeId>/` 路由不用手写

由 http provider 轮询 §4.1 的 endpoint 生成：每个已注册路由一个 router 加两个
middleware（剥 `/t/<id>/` 前缀、Host 改写为 `<id>.frp.internal`），上游是
`LUMINA_FRPS_VHOST_URL`，`flushInterval: 1ms`。生成逻辑在
`server/src/lib/frp.ts` 的 `traefikDynamicConfig`。README 里"不要手写静态的
`/t/` 路由兜底"的说明同样适用。

## 5. 部署顺序与验证

顺序：

1. 创建 frps 应用（§2），部署。
2. 创建 lumina-code-server 应用（§3），部署，等域名证书签发完成。
3. 追加 `providers.http`（§4.1），Reload Traefik。
4. 桌面端：设置 → 服务器，登录，打开远程访问。注册成功后，`/t/` 路由在
   下一次轮询出现。

验证：

```bash
# 1. dokploy-network 内能解析应用名并到达两个端口
docker run --rm --network dokploy-network curlimages/curl -s \
  -H "Authorization: Bearer <LUMINA_TRAEFIK_TOKEN>" \
  http://lumina-code-server:3000/api/frp/traefik
# 预期：JSON。还没有桌面注册时 routers 为空对象。

docker run --rm --network dokploy-network curlimages/curl -s \
  -o /dev/null -w '%{http_code}\n' http://frps:7100/
# 预期：404（frps vhost 对无匹配 Host 的请求返回 404，能返回说明网络通）。

# 2. 公网控制信道入口已匹配到 lumina-frp-ws 路由
curl -s -o /dev/null -w '%{http_code}\n' https://lumina.example.com/~!frp
# 预期：不是 404。404 表示请求落到了 lumina-code-server 的 catch-all 路由，
# 即 lumina-frp-ws 没有生效。

# 3. /t/<routeId>/ 整条链路（routeId 见 Web 控制台 overview）
curl -s -o /dev/null -w '%{http_code}\n' \
  https://lumina.example.com/t/<routeId>/api/session
# 预期：401（opencode 的未授权回复；与 src-tauri/src/frp.rs 健康探测的判据相同）。
```

其他检查点：

- 桌面端日志：`[server-frp] route <routeId> live (frps lumina.example.com:443 wss)`。
- Traefik 菜单 → Enable Dashboard，HTTP Routers 里应有
  `lumina-code-server-router-websecure-1@file`、`lumina-frp-ws@file`、
  `frp-t-<routeId>@http`。

## 6. 已知边界

1. 只支持 wss 模式（§1.3）。
2. `/t/<routeId>/` 路由由 server 生成，不带 `entryPoints`，在 80 口上也可达，
   且 priority 100 高于 Dokploy 的 HTTP→HTTPS 重定向路由，所以
   `http://<域名>/t/<id>/` 不会被重定向而是明文转发。实际客户端都走 https
   （桌面端健康探测与移动端连接都取登录地址的 origin）。`/~!frp` 路由的样例
   已限定 `websecure`。
3. `/t/` 路由的 priority 是 100，Dokploy catch-all 的默认 priority 是
   `Host(...)` 的 rule 长度（域名长度 + 8）。域名长度达到 92 字符及以上时，
   catch-all 会盖过 `/t/` 路由。
4. 依赖 Dokploy 默认的 `websecure` entrypoint 级 TLS。在 Web Server 设置里关闭
   HTTPS 并移除了该配置时，不带 `tls` 字段的 `/t/` 路由在 443 上没有证书。
5. file provider 目录内任何一个文件有 YAML 语法错误，整个目录的配置都会被
   拒绝（Dokploy issue #6179、#6362）。Traefik 卡片的内容是原样写入的，保存前
   确认格式。
6. 应用名就是主机名。改名要同步三处：`LUMINA_FRPS_VHOST_URL`、§4.1 的
   `endpoint`、§4.2 的 `url`。
7. 同一 `dokploy-network` 内的其他应用可以直连 `lumina-code-server:3000` 与
   `frps:7000` / `frps:7100`。frps 的 `auth.token` 和 opencode 的 Basic 密码
   仍是必要凭证。设置 `LUMINA_TRAEFIK_TOKEN` 可以收紧 `/api/frp/traefik`。

## 7. 验证状态

§1.2 的 Dokploy 行为来自源码与文档核对。完整链路（桌面 frpc 经 Dokploy Traefik
连到 frps、移动端经 `/t/` 路由访问桌面）尚未在真实 Dokploy 实例上跑过，部署后
按 §5 验证。
