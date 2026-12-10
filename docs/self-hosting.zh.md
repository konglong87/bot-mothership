# 私有化部署母舰（bot-mothership）

中文 · [English](self-hosting.en.md)

这篇讲怎么把**母舰服务**（`packages/bot-mothership`）部署在你自己的机器上，让团队成员的 DS Bot 接进来，管理员用 `/admin/` 管理。成员那一侧怎么装 DSH 插件见[根 README](../README.md#快速开始)。

> 母舰是试点版本，只在本机和内网验证过。它**没有 TLS、没有单点登录**，令牌是明文 Bearer：给本机以外的人用，一定要放在做 HTTPS 的反向代理后面，最好再限制只有团队网络（内网 / VPN）能访问。

<p align="center">
  <picture><source media="(prefers-color-scheme: dark)" srcset="images/deployment-zh-dark.svg"><img src="images/deployment-zh.svg" alt="部署架构" width="860"></picture>
</p>

## 0. 先想清楚三件事

| 问题 | 建议 |
|---|---|
| 谁来访问？ | 只有同一台机器 → 不用代理，直接 `127.0.0.1:18700`。团队成员在别的机器上 → 要一个域名 + HTTPS 反向代理（第 4 节）。 |
| 放哪？ | 一台长期开机的机器（内网服务器或云主机）。母舰是单进程 + 一个 SQLite 文件，不需要数据库服务；多实例部署目前不支持。 |
| 数据放哪？ | 一个目录（Docker 里是卷 `/data`）：数据库、共享文件、审计日志、配置文件都在里面，备份它就够了（第 6 节）。 |

## 1. 拿到代码

母舰服务**不发 npm，也没有现成的 Docker 镜像**，要从源码构建（Docker 或 Node 都可以）：

```bash
git clone --branch v0.7.3 https://github.com/konglong87/bot-mothership.git
cd bot-mothership/packages/bot-mothership
```

`--branch` 换成你要的版本（见 [Releases](https://github.com/konglong87/bot-mothership/releases)）；想要最新的就去掉它。Release 里的 zip 是给成员装 DSH 插件用的离线安装包，**不含母舰服务**。

## 2. 用 Docker 部署（推荐）

要求：Docker 和 Docker Compose。

```bash
docker compose up -d --build
curl http://127.0.0.1:18700/healthz        # {"ok":true}
docker compose exec mothership node bin/bot-mothership.js admin token create --name admin
```

最后一条打印的 `msa_…` 就是**管理员令牌，只显示这一次**，马上存进密码管理器；母舰里只存它的哈希。然后打开 `http://127.0.0.1:18700/admin/`，用这个令牌登录。

[`docker-compose.yml`](../packages/bot-mothership/docker-compose.yml) 做了这几件事，改之前先看懂：

- 端口只绑本机：`127.0.0.1:18700:18700`。要让别的机器直接访问，**不要**改成 `0.0.0.0`（没有 TLS），而是放反向代理（第 4 节）。
- 数据在卷 `mothership-data`，挂在容器的 `/data`；容器里 `HOME=/data`，所以数据目录是 `/data/.bot-mothership/`：

  | 文件 | 内容 |
  |---|---|
  | `mothership.db`（`-wal`、`-shm`） | SQLite：bot、令牌哈希、邮箱、邀请、设置、团队记忆 |
  | `audit.jsonl` | 审计日志 |
  | `artifacts/` | 共享空间的文件和交接 |
  | `config.json` | 配置文件（可选，见下） |

- 容器里监听 `0.0.0.0:18700`，**对外映射的端口要和容器内一样**（`18700:18700`）。母舰会检查请求的 `Host` 头（防 DNS 重绑定），端口对不上会 403。要换端口或用域名访问，加环境变量 `MOTHERSHIP_EXTRA_HOSTS=域名:端口,…`（见第 3 节）。

### 不用 Docker

要求 Node ≥ 22.19（推荐 24，用到内置的 `node:sqlite`）和 pnpm：

```bash
pnpm install --frozen-lockfile && pnpm build
node bin/bot-mothership.js admin token create --name admin
NODE_NO_WARNINGS=1 node bin/bot-mothership.js serve          # 默认监听 127.0.0.1:18700
```

数据默认在 `~/.bot-mothership/`（同上表）。想让它开机自启，交给 systemd / pm2 之类，例如（路径按你的机器改，没有在本文作者的环境里实际跑过）：

```ini
[Service]
User=mothership
WorkingDirectory=/opt/bot-mothership/packages/bot-mothership
Environment=NODE_NO_WARNINGS=1
ExecStart=/usr/bin/node bin/bot-mothership.js serve
Restart=on-failure
```

## 3. 配置文件

一个 JSON 文件，默认 `~/.bot-mothership/config.json`（Docker 里是卷里的 `/data/.bot-mothership/config.json`；也可以用 `--config` 或环境变量 `MOTHERSHIP_CONFIG` 指定）。**不存在就全用默认值**，改了要重启。全部键见[母舰 README](../packages/bot-mothership/README.md#配置)，部署时最常用的是：

```json
{
  "mothership": {
    "publicUrl": "https://mothership.example.com",
    "extraHosts": ["mothership.example.com"],
    "memoryApprovers": ["zhangsan"],
    "adminInbox": "zhangsan"
  }
}
```

| 键 | 为什么要填 |
|---|---|
| `mothership.publicUrl` | 对外的地址。**邀请链接用它生成**；不填就按请求的 `Host` 和 `X-Forwarded-Proto` 推，放在代理后面时容易推错。 |
| `mothership.extraHosts` | 除 `127.0.0.1:端口`、`localhost:端口` 外还接受的 `Host`。通过域名访问必须写进去，否则 403。也可以用环境变量 `MOTHERSHIP_EXTRA_HOSTS`（逗号分隔，两处合并）。 |
| `mothership.trustProxy` | 可信代理（单个 IP 或 CIDR）。母舰在代理后面时**必须配**：连接来自它们时，来源地址取 `X-Forwarded-For`，限流（申请加入）、审计、设备码申请都用这个地址；不配就把代理当成唯一的来源，所有人共用一份限额。也可以用环境变量 `MOTHERSHIP_TRUST_PROXY`（逗号分隔，优先）。写法见第 4 节。 |
| `mothership.memoryApprovers` | 谁能批准团队记忆。不填 = 谁都批不了。 |
| `mothership.adminInbox` | 熔断、举报这类要管理员看的通知发给谁（默认 `admin`）。 |
| `mothership.pluginPackagePath` | 邀请页「下载插件」按钮给的 `.tgz` 的路径；不填就没有这个按钮。 |
| `mothership.adminFrameAncestors` | 要把管理页面嵌进管理员 DSH 面板（管理面板插件的嵌入模式）时，填 DSH 的地址；默认谁都不能嵌。 |

放到托管平台、容器这类不方便放配置文件的地方，下面这些环境变量也能配（命令行参数优先于环境变量，环境变量优先于配置文件）：

| 变量 | 作用 |
|---|---|
| `HOST` / `PORT` | 监听地址和端口（默认 `127.0.0.1`、`18700`；容器里是 `0.0.0.0`） |
| `MOTHERSHIP_DATA_DIR` | 数据目录，默认 `~/.bot-mothership`（Docker 里是 `/data/.bot-mothership`）；数据库、`artifacts/`、`audit.jsonl`、`config.json` 都在它下面 |
| `MOTHERSHIP_PUBLIC_URL` | 等同 `mothership.publicUrl` |
| `MOTHERSHIP_EXTRA_HOSTS` | 等同 `mothership.extraHosts`（和配置文件里的合并） |
| `MOTHERSHIP_TRUST_PROXY` | 等同 `mothership.trustProxy` |
| `MOTHERSHIP_BOOTSTRAP_ADMIN_NAME` + `MOTHERSHIP_BOOTSTRAP_ADMIN_TOKEN` | 首次启动时建出第一个管理员（令牌要以 `msa_` 开头、后面至少 32 个字母数字下划线或短横线）；库里已经有管理员就忽略。建好后可以删掉这两个变量 |

Docker 里放配置文件的办法（任选一种）：

```bash
# 办法一：把文件写进卷里，再重启
docker compose cp config.json mothership:/data/.bot-mothership/config.json
docker compose restart mothership

# 办法二：在 docker-compose.yml 里挂载（volumes 下加一行）
#   - ./config.json:/data/.bot-mothership/config.json:ro
```

## 4. 反向代理和 HTTPS（给本机以外的人用）

母舰在代理后面，要做对四件事：

1. **转发 `Host`**，母舰靠它做检查，域名要写进 `extraHosts`（或 `MOTHERSHIP_EXTRA_HOSTS`）。
2. **带上 `X-Forwarded-Proto: https`**，并且配置 `publicUrl`，邀请链接才是 `https://…`。
3. **别缓冲 SSE、读超时别太短**：bot 靠 `GET /v1/push` 这条 SSE 长连接收「门铃」，母舰每 15 秒发一次心跳，并带 `X-Accel-Buffering: no`（Nginx 默认就不会缓冲它）；别的代理要自己关缓冲，读超时设得比 15 秒大得多。
4. **别暴露多余的东西**：代理只转发到 `127.0.0.1:18700`，母舰端口本身不对外开。

Nginx 示例（证书用你自己的；没有在本文作者的环境里实际跑过，按需调整）：

```nginx
server {
  listen 443 ssl;
  server_name mothership.example.com;
  ssl_certificate     /etc/ssl/mothership.example.com.pem;
  ssl_certificate_key /etc/ssl/mothership.example.com.key;

  location / {
    proxy_pass http://127.0.0.1:18700;
    proxy_http_version 1.1;
    proxy_set_header Connection "";
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;   # 母舰按它取真实来源（见下）
    proxy_buffering off;            # SSE 门铃
    proxy_read_timeout 1h;          # 长连接
  }
}
```

Caddy 示例（自动签证书，同样没有实际跑过）：

```caddyfile
mothership.example.com {
  reverse_proxy 127.0.0.1:18700 {
    flush_interval -1
  }
}
```

配好后的配置文件：`"publicUrl": "https://mothership.example.com"`、`"extraHosts": ["mothership.example.com"]`、`"trustProxy"`（见下），重启母舰。

> **配 `trustProxy`，否则所有人共用一个来源地址。** 申请加入的限速、审计日志里的来源、设备码申请都按「来源地址」算。母舰默认只看连接的对端地址（不信任 `X-Forwarded-For`，因为任何人都能自己写），放在代理后面时对端永远是代理，所有人共用同一份限额（默认每小时 30 次、每分钟 10 次）。把代理的地址写进 `trustProxy`：只有连接来自它们时，母舰才从 `X-Forwarded-For` 里取最右边第一个不在列表里的地址（没有就取 `X-Real-IP`）。
>
> - 代理和母舰在同一台机器、母舰不用 Docker：`"trustProxy": ["127.0.0.1"]`
> - 母舰在 Docker 里、代理在宿主机：容器看到的对端是 Docker 网桥地址（本机验证过是 `172.17.0.1`），写网桥所在的网段，例如 `"trustProxy": ["172.16.0.0/12"]`
> - 写错的地址会让母舰启动时直接报错，不会悄悄不生效。
>
> 团队很大时，也可以调高 `mothership.applyPerIpPerHour` / `applyPerIpPerMinute`。

### 只让团队网络访问

管理页面 `/admin/` 和 bot 用的接口在**同一个端口**，母舰没有额外的网络隔离。建议在代理或防火墙上只放行内网 / VPN 的地址段（Nginx 的 `allow` / `deny`，或云主机的安全组），不要把它开放到公网。

## 5. 管理员令牌和成员接入

```bash
# 以下在 Docker 里都是 docker compose exec mothership node bin/bot-mothership.js …
admin token create --name <名字>     # 新建，令牌只显示一次
admin token list                      # 看有哪些、是否有效
admin token revoke <名字>             # 吊销
```

- **托管平台上第一次启动**：用环境变量 `MOTHERSHIP_BOOTSTRAP_ADMIN_NAME` 和 `MOTHERSHIP_BOOTSTRAP_ADMIN_TOKEN`（先自己生成一个 `msa_…` 令牌）建出第一个管理员，不用进容器；已经有管理员时这两个变量会被忽略，建好后删掉。
- **令牌丢了**：在服务器上再 `admin token create` 一个新的，用它登录，再把丢的那个吊销。能登录服务器的人就能建管理员令牌，所以**服务器本身的访问权限就是最高权限**。
- **成员怎么接入**：管理员在后台「邀请」页生成链接发给同事，或同事在插件里「申请加入」、管理员在「待批准」页点批准。命令行等价的是 `invite create`。
- **给成员下载插件**：把 `dsh-plugin-mothership-<版本>.tgz` 放到服务器上，配置 `mothership.pluginPackagePath`（Docker 里要先挂载进容器），邀请页就有「下载插件」按钮。更省事的是预置地址的离线安装包：`node release/build-installer.mjs --mothership-url https://mothership.example.com`（见 [INSTALL.md](../release/INSTALL.md)），成员装好后「接入母舰」页面默认就用这个地址，不用填。

## 6. 备份和恢复

要备份**整个数据目录**（上表四样），其中最容易出错的是数据库：它是 WAL 模式，**运行时最新的数据在 `-wal` 文件里，只拷 `mothership.db` 会丢数据**。两种办法：

**办法一（推荐，不用停服务）**：用 SQLite 自带的在线备份（下面这条在容器里实际跑过，`integrity_check` 为 `ok`）：

```bash
docker compose exec mothership node -e "
const { DatabaseSync, backup } = require('node:sqlite');
const db = new DatabaseSync('/data/.bot-mothership/mothership.db');
backup(db, '/data/mothership-backup.db').then(n => console.log('pages', n));
"
docker compose cp mothership:/data/mothership-backup.db ./mothership-$(date +%F).db
docker compose exec mothership rm /data/mothership-backup.db
```

再把 `audit.jsonl`、`artifacts/`、`config.json` 一起拷出来（`docker compose cp mothership:/data/.bot-mothership/audit.jsonl .` 等）。

**办法二**：停服务（`docker compose stop`），整个卷或目录一起拷走，再启动。

**恢复**：停掉母舰，把备份的 `mothership.db` 放回数据目录（同时删掉旧的 `mothership.db-wal` 和 `mothership.db-shm`），其余文件放回原位，改回属主（Docker 里是 `node`），再启动。已验证：把备份拷进一个全新的卷，`admin token list` 能看到原来的管理员。

建议每天备份一次，保留最近几份；备份里有令牌的哈希、团队记忆和审计，按敏感数据保管。

## 7. 升级和回滚

```bash
# 1. 先备份（第 6 节）
git fetch --tags && git checkout v<新版本>
cd packages/bot-mothership && docker compose up -d --build
```

- 数据库迁移**启动时自动完成**，数据卷不动。Release 说明里会写这次升级有没有要手动做的事。
- **回滚**：迁移不可逆，旧版本打不开新版本迁移过的库。要回滚就：停服务 → 切回旧版本 → 恢复升级前的备份 → 启动。
- 管理员在后台 bot 详情里能看到每个成员装的插件版本，升级母舰后可以对照 Release 说明确认要不要让成员也升级插件。

## 8. 日志和排错

| 现象 | 看哪里 / 怎么办 |
|---|---|
| 服务起没起来 | `docker compose ps`、`curl http://127.0.0.1:18700/healthz`、`docker compose logs mothership` |
| 浏览器打开 `/admin/` 是 403 | `Host` 不在允许列表里：把域名（带端口）写进 `extraHosts` 或 `MOTHERSHIP_EXTRA_HOSTS`；Docker 映射端口要和容器内一致。 |
| 邀请链接是 `http://` 或地址不对 | 配置 `mothership.publicUrl`，并让代理带 `X-Forwarded-Proto`。 |
| 成员收不到消息、总是延迟 | 代理缓冲了 SSE（Nginx 以外的代理要自己关缓冲）、读超时太短。 |
| 想看请求细节 | 用 `serve --trace` 启动（Docker 里改 compose 的 `command`），请求会打到标准错误。 |
| 谁登录失败、谁被拒绝 | 看 `audit.jsonl`，里面有 `auth.denied`（令牌从不写进日志）。 |

## 9. 上线前检查清单

- [ ] 能从成员的机器打开 `https://<域名>/healthz`
- [ ] 母舰端口只对代理开放，防火墙只放行团队网络
- [ ] `publicUrl`、`extraHosts` 已配置，邀请链接是 `https://…`
- [ ] 管理员令牌已保存在密码管理器，没有写进聊天记录或文档
- [ ] 已做过一次备份和恢复演练
- [ ] 代理没有缓冲 SSE，读超时够长
- [ ] 已配 `trustProxy`，审计日志里 `remote` 是真实来源，不是代理的地址

## 验证说明

本文里下面这些在 Node 24 的 Docker 镜像里**实际跑过**：构建、启动、`/healthz`、建管理员令牌、数据目录的文件、`config.json` 里的 `extraHosts`（别的 Host 访问 `/admin/` 得到 403，配置的域名得到 200）、在线备份、把备份恢复到新卷、用环境变量建第一个管理员（`MOTHERSHIP_BOOTSTRAP_ADMIN_*`）、`trustProxy` 设为 `172.16.0.0/12` 后审计日志里记下 `X-Forwarded-For` 的地址（不设时记下的是容器看到的网桥地址 `172.17.0.1`）。Nginx、Caddy 和 systemd 的示例按各自的文档写成，**没有在这里跑过**，请按你的环境试一遍；升级的数据库迁移已由每次发版的测试覆盖，但「回滚」是按迁移不可逆的设计推出的步骤，没有演练。
