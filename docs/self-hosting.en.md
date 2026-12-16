# Self-hosting the mothership (bot-mothership)

[中文](self-hosting.zh.md) · English

This page shows how to run the **mothership service** (`packages/bot-mothership`) on your own machine so your team's DS Bots can connect and an administrator can manage it at `/admin/`. For the member side (installing the DSH plugin) see the [root README](../README.en.md#quick-start).

> The mothership is a pilot version, exercised only on a single machine and an internal network. It has **no TLS and no single sign-on**, and tokens are plain Bearer tokens. For anyone beyond the local machine, put it behind an HTTPS reverse proxy, and preferably only reachable from your team network (intranet / VPN).

<p align="center">
  <picture><source media="(prefers-color-scheme: dark)" srcset="images/deployment-en-dark.svg"><img src="images/deployment-en.svg" alt="Deployment architecture" width="860"></picture>
</p>

## 0. Decide three things first

| Question | Advice |
|---|---|
| Who connects? | Only the same machine → no proxy, use `127.0.0.1:18700`. Teammates on other machines → a domain name plus an HTTPS reverse proxy (section 4). |
| Where does it run? | One machine that stays on (an intranet server or a cloud VM). The mothership is a single process plus one SQLite file; no database server is needed; multi-instance deployment is not supported yet. |
| Where is the data? | One directory (the `/data` volume in Docker): database, shared files, audit log and config file are all in it. Backing it up is enough (section 6). |

## 1. Get the code

The mothership service is **not published to npm and there is no prebuilt Docker image**; build it from source (Docker or Node):

```bash
git clone --branch v1.3.3 https://github.com/konglong87/bot-mothership.git
cd bot-mothership/packages/bot-mothership
```

Change `--branch` to the version you want (see [Releases](https://github.com/konglong87/bot-mothership/releases)), or drop it for the latest. The zip in a Release is the offline installer for the DSH plugins on members' machines and **does not contain the mothership service**.

## 2. Deploy with Docker (recommended)

Requires Docker and Docker Compose.

```bash
docker compose up -d --build
curl http://127.0.0.1:18700/healthz        # {"ok":true}
docker compose exec mothership node bin/bot-mothership.js admin token create --name admin
```

The last command prints an `msa_…` **admin token, shown only once**: store it in a password manager right away; the mothership keeps only its hash. Then open `http://127.0.0.1:18700/admin/` and sign in with it.

[`docker-compose.yml`](../packages/bot-mothership/docker-compose.yml) does the following; read it before changing anything:

- The port is bound to localhost only: `127.0.0.1:18700:18700`. To reach it from other machines, **do not** change this to `0.0.0.0` (there is no TLS); put a reverse proxy in front (section 4).
- Data lives in the volume `mothership-data`, mounted at `/data`. Inside the container `HOME=/data`, so the data directory is `/data/.bot-mothership/`:

  | File | Contents |
  |---|---|
  | `mothership.db` (`-wal`, `-shm`) | SQLite: bots, token hashes, mailbox, invites, settings, team memory |
  | `audit.jsonl` | audit log |
  | `artifacts/` | shared-space files and handoffs |
  | `config.json` | config file (optional, see below) |

- Inside the container it listens on `0.0.0.0:18700`, and **the published port must equal the container port** (`18700:18700`). The mothership checks the request's `Host` header (against DNS rebinding), so a mismatched port gets a 403. To use another port or a domain name, set the environment variable `MOTHERSHIP_EXTRA_HOSTS=domain:port,…` (section 3).

### Without Docker

Requires Node ≥ 22.19 (24 recommended, it uses the built-in `node:sqlite`) and pnpm:

```bash
pnpm install --frozen-lockfile && pnpm build
node bin/bot-mothership.js admin token create --name admin
NODE_NO_WARNINGS=1 node bin/bot-mothership.js serve          # listens on 127.0.0.1:18700 by default
```

Data is in `~/.bot-mothership/` by default (same table as above). For start-on-boot use systemd, pm2 or similar, for example (adjust the paths; not run in the author's environment for this page):

```ini
[Service]
User=mothership
WorkingDirectory=/opt/bot-mothership/packages/bot-mothership
Environment=NODE_NO_WARNINGS=1
ExecStart=/usr/bin/node bin/bot-mothership.js serve
Restart=on-failure
```

## 3. The config file

One JSON file, `~/.bot-mothership/config.json` by default (in Docker: `/data/.bot-mothership/config.json` inside the volume; or point to one with `--config` or the environment variable `MOTHERSHIP_CONFIG`). **If it does not exist, all defaults apply**; restart after changing it. All keys are in the [hub README](../packages/bot-mothership/README.en.md#configuration); the ones you usually need when deploying:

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

| Key | Why set it |
|---|---|
| `mothership.publicUrl` | The public address. **Invite links are built from it**; if unset it is guessed from the request's `Host` and `X-Forwarded-Proto`, which is easy to get wrong behind a proxy. |
| `mothership.extraHosts` | `Host` values accepted besides `127.0.0.1:port` and `localhost:port`. Required to reach the service by domain name, otherwise 403. The environment variable `MOTHERSHIP_EXTRA_HOSTS` (comma separated) is merged with it. |
| `mothership.trustProxy` | Trusted proxies (single IPs or CIDRs). **Required behind a proxy**: when the connection comes from one of them, the source address is taken from `X-Forwarded-For`, and the join-application rate limit, the audit log and device-code applications use it; without it the proxy is the only source and everyone shares one allowance. The environment variable `MOTHERSHIP_TRUST_PROXY` (comma separated) takes precedence. See section 4. |
| `mothership.memoryApprovers` | Who can approve team memory. Empty = nobody can. |
| `mothership.adminInbox` | Who receives notices for the administrator (circuit breaker, reports); default `admin`. |
| `mothership.pluginPackagePath` | Path of the `.tgz` behind the "Download plugin" button on the invite page; without it there is no button. |
| `mothership.adminFrameAncestors` | Set to your DSH address to embed the admin page in the administrator's DSH panel (the admin-panel plugin's embed mode); by default nobody may embed it. |

On hosting platforms and in containers, where a config file is awkward, these environment variables also work (command-line flags beat environment variables, which beat the config file):

| Variable | Effect |
|---|---|
| `HOST` / `PORT` | Listen address and port (default `127.0.0.1`, `18700`; `0.0.0.0` in the container) |
| `MOTHERSHIP_DATA_DIR` | Data directory, default `~/.bot-mothership` (`/data/.bot-mothership` in Docker); database, `artifacts/`, `audit.jsonl` and `config.json` live under it |
| `MOTHERSHIP_PUBLIC_URL` | Same as `mothership.publicUrl` |
| `MOTHERSHIP_EXTRA_HOSTS` | Same as `mothership.extraHosts` (merged with the file) |
| `MOTHERSHIP_TRUST_PROXY` | Same as `mothership.trustProxy` |
| `MOTHERSHIP_BOOTSTRAP_ADMIN_NAME` + `MOTHERSHIP_BOOTSTRAP_ADMIN_TOKEN` | Creates the first administrator at first start (the token must start with `msa_` followed by at least 32 letters, digits, underscores or dashes); ignored once an administrator exists. Remove both variables afterwards |

Two ways to put the config file into Docker:

```bash
# Option 1: copy the file into the volume, then restart
docker compose cp config.json mothership:/data/.bot-mothership/config.json
docker compose restart mothership

# Option 2: mount it in docker-compose.yml (one more line under volumes)
#   - ./config.json:/data/.bot-mothership/config.json:ro
```

## 4. Reverse proxy and HTTPS (for anyone beyond the local machine)

Behind a proxy, get four things right:

1. **Forward `Host`**: the mothership checks it, and the domain must be in `extraHosts` (or `MOTHERSHIP_EXTRA_HOSTS`).
2. **Send `X-Forwarded-Proto: https`** and set `publicUrl`, so invite links start with `https://`.
3. **Do not buffer SSE, and keep the read timeout well above 15 seconds**: bots receive "doorbells" over the SSE long connection `GET /v1/push`, and the mothership sends a heartbeat every 15 seconds together with `X-Accel-Buffering: no` (Nginx then does not buffer it by default); other proxies need buffering turned off by hand.
4. **Expose nothing else**: the proxy forwards to `127.0.0.1:18700` only; the mothership port itself is not open to the outside.

Nginx example (use your own certificate; not run in the author's environment for this page, adjust as needed):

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
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;   # the mothership takes the real source from it (see below)
    proxy_buffering off;            # SSE doorbell
    proxy_read_timeout 1h;          # long connection
  }
}
```

Caddy example (gets its own certificate; also not run here):

```caddyfile
mothership.example.com {
  reverse_proxy 127.0.0.1:18700 {
    flush_interval -1
  }
}
```

Then in the config file: `"publicUrl": "https://mothership.example.com"`, `"extraHosts": ["mothership.example.com"]` and `"trustProxy"` (see below), and restart.

> **Set `trustProxy`, or everyone shares one source address.** The join-application rate limit, the source in the audit log and device-code applications all go by the source address. By default the mothership looks only at the connection's peer address (it does not trust `X-Forwarded-For`, which anyone can write), so behind a proxy the peer is always the proxy and everyone shares one allowance (30 per hour and 10 per minute by default). Put the proxy's address in `trustProxy`: only when the connection comes from one of them does the mothership take the right-most address in `X-Forwarded-For` that is not in the list (or `X-Real-IP`).
>
> - Proxy and mothership on the same machine, no Docker: `"trustProxy": ["127.0.0.1"]`
> - Mothership in Docker, proxy on the host: the peer the container sees is the Docker bridge address (`172.17.0.1` when checked locally), so give the bridge's range, for example `"trustProxy": ["172.16.0.0/12"]`
> - A malformed address makes the mothership fail at start-up instead of silently not working.
>
> For a very large team you can also raise `mothership.applyPerIpPerHour` / `applyPerIpPerMinute`.

### Only the team network

The admin page `/admin/` and the bot endpoints share **one port**; the mothership has no extra network separation. Allow only your intranet / VPN address range in the proxy or firewall (Nginx `allow` / `deny`, or a cloud security group); do not expose it to the public internet.

## 5. Admin tokens and connecting members

```bash
# In Docker, prefix each with: docker compose exec mothership node bin/bot-mothership.js …
admin token create --name <name>     # create; the token is shown once
admin token list                      # which exist, whether valid
admin token revoke <name>             # revoke
```

- **First start on a hosting platform**: set `MOTHERSHIP_BOOTSTRAP_ADMIN_NAME` and `MOTHERSHIP_BOOTSTRAP_ADMIN_TOKEN` (generate an `msa_…` token yourself first) to create the first administrator without entering the container; they are ignored once an administrator exists, so remove them afterwards.
- **Lost the token**: run `admin token create` again on the server, sign in with the new one, then revoke the lost one. Anyone who can log in to the server can create an admin token, so **access to the server is the highest privilege**.
- **How members connect**: the administrator creates an invite link on the "Invites" page and sends it, or a colleague presses "Apply to join" in the plugin and the administrator approves on the "Pending" page. The command-line equivalent is `invite create`.
- **Letting members download the plugin**: put `dsh-plugin-mothership-<version>.tgz` on the server and set `mothership.pluginPackagePath` (in Docker, mount it into the container first); the invite page then shows a "Download plugin" button. Easier still is an offline installer with the address preset: `node release/build-installer.mjs --mothership-url https://mothership.example.com` (see [INSTALL.md](../release/INSTALL.md)); after installing, members' "Connect to Mothership" page uses that address by default.

## 6. Backup and restore

Back up the **whole data directory** (the four items in the table). The database is the easy one to get wrong: it runs in WAL mode, so **the latest data sits in the `-wal` file while it runs, and copying only `mothership.db` loses data**. Two ways:

**Option 1 (recommended, no downtime)**: SQLite's online backup (this command was run in the container; `integrity_check` returned `ok`):

```bash
docker compose exec mothership node -e "
const { DatabaseSync, backup } = require('node:sqlite');
const db = new DatabaseSync('/data/.bot-mothership/mothership.db');
backup(db, '/data/mothership-backup.db').then(n => console.log('pages', n));
"
docker compose cp mothership:/data/mothership-backup.db ./mothership-$(date +%F).db
docker compose exec mothership rm /data/mothership-backup.db
```

Also copy out `audit.jsonl`, `artifacts/` and `config.json` (`docker compose cp mothership:/data/.bot-mothership/audit.jsonl .` and so on).

**Option 2**: stop the service (`docker compose stop`), copy the whole volume or directory, start again.

**Restore**: stop the mothership, put the backed-up `mothership.db` into the data directory (and delete the old `mothership.db-wal` and `mothership.db-shm`), put the other files back, restore ownership (`node` in Docker), and start. Verified: copying a backup into a brand-new volume, `admin token list` shows the original administrator.

Back up daily and keep the last few; backups hold token hashes, team memory and audit, so treat them as sensitive.

## 7. Upgrade and rollback

```bash
# 1. back up first (section 6)
git fetch --tags && git checkout v<new-version>
cd packages/bot-mothership && docker compose up -d --build
```

- Database migrations **run automatically at start-up**; the data volume stays. The Release notes say whether an upgrade needs a manual step.
- **Rollback**: migrations are not reversible, and an old version cannot open a database a newer version migrated. To roll back: stop → check out the old version → restore the backup taken before the upgrade → start.
- The admin's bot detail page shows each member's installed plugin version; after upgrading the mothership, compare with the Release notes to see whether members should upgrade the plugin too.

## 8. Logs and troubleshooting

| Symptom | Where to look / what to do |
|---|---|
| Is it running? | `docker compose ps`, `curl http://127.0.0.1:18700/healthz`, `docker compose logs mothership` |
| `/admin/` returns 403 in the browser | `Host` is not allowed: add the domain (with port) to `extraHosts` or `MOTHERSHIP_EXTRA_HOSTS`; in Docker the published port must equal the container port. |
| Invite link is `http://` or has the wrong address | Set `mothership.publicUrl` and make the proxy send `X-Forwarded-Proto`. |
| Members get messages late or not at all | The proxy buffers SSE (proxies other than Nginx need buffering turned off by hand), or the read timeout is too short. |
| Want request details | Start with `serve --trace` (in Docker change the compose `command`); requests go to standard error. |
| Who failed to sign in or was refused | Read `audit.jsonl` for `auth.denied` (tokens are never written to the log). |

## 9. Go-live checklist

- [ ] `https://<domain>/healthz` opens from a member's machine
- [ ] The mothership port is open to the proxy only; the firewall allows only the team network
- [ ] `publicUrl` and `extraHosts` are set; invite links start with `https://`
- [ ] The admin token is in a password manager, not in chat or documents
- [ ] You have done one backup and restore drill
- [ ] The proxy does not buffer SSE and its read timeout is long enough
- [ ] `trustProxy` is set and `remote` in the audit log is the real source, not the proxy's address

## What was verified

These were **actually run** in a Node 24 Docker image: build, start, `/healthz`, creating an admin token, the files in the data directory, `extraHosts` in `config.json` (another Host on `/admin/` gets 403, the configured domain gets 200), online backup, restoring a backup into a new volume, creating the first administrator from environment variables (`MOTHERSHIP_BOOTSTRAP_ADMIN_*`), and `trustProxy` set to `172.16.0.0/12` making the audit log record the `X-Forwarded-For` address (without it the log records the bridge address `172.17.0.1` the container sees). The Nginx, Caddy and systemd examples follow their own documentation and were **not run here**; try them in your environment. Database migrations on upgrade are covered by each release's tests, but the rollback steps are derived from migrations being irreversible and were not rehearsed.
