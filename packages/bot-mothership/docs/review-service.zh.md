# 审核服务怎么写入结论（I1：审核结论只有一个写入方）

目的：「这个 MR 审核通过了吗」这类结论，不能由会被提示词注入、会被人诱导的 bot 自己写，只能由一个受信的**审核服务**写进档案。母舰用**服务身份**做到这一点。

```
 审核服务（你的后端）──  POST /v1/service/artifacts  Bearer mss_…  ──►  母舰  ──►  档案里的 review 文件（作者 = service:review-gate）
 审核 bot ───────────  artifact_put(type=review)  Bearer mst_…   ──►  母舰  ──►  403 SERVICE_ONLY + 审计 artifact.put.denied
```

## 一次性设置

1. 配置文件里写清楚哪些文件类型**只能由哪些服务**写：

   ```json
   { "serviceWriters": { "review": ["review-gate"] } }
   ```

   写在这里的类型，bot 和人（命令行）都不能写；不在名单里的服务也不能写。没写 = 不限制（旧行为）。改了配置要重启母舰。

2. 给审核服务发令牌（和 bot 令牌、管理员令牌分开，只存哈希，明文只显示一次）：

   ```bash
   bot-mothership service token create --name review-gate --types review --token-file ./review-gate.token
   bot-mothership service token list
   bot-mothership service token revoke review-gate     # 吊销，立即生效
   ```

   `--types` 是这个令牌能写的文件类型（`requirement|design|plan|mr|review|merge`，逗号分隔）。**写入要同时满足两条**：类型在令牌的清单里；配置里 `serviceWriters` 对这个类型有名单的话，服务名要在名单里。命令会提示不一致的地方。

## 接口

所有请求带 `Authorization: Bearer <服务令牌>`（`mss_` 开头）。服务令牌只能用在 `/v1/service/*`；用在别处是 401，bot 令牌用在这里也是 401。

### `POST /v1/service/artifacts` — 写一个新版本（草稿）

请求体（JSON）：

| 字段 | 必填 | 说明 |
|---|---|---|
| `project` | 是 | 项目名（字母、数字、`.` `_` `-`） |
| `workItem` | 是 | 工作项编号，同一个编号只能属于一个项目 |
| `type` | 是 | 文件类型，这里是 `review` |
| `content` | 是 | 正文。`review` 必须是 JSON 字符串：`{"mr":"mr-1","sourceSha":"<7～64 位十六进制>","verdict":"pass\|changes\|human","findings":[{"level":"must\|suggest","file":"…","line":1,"text":"…"}],"summary":"…"}` |
| `format` | 否 | `md` 或 `json`；`review` 固定 `json` |
| `round` | 否 | 轮次；不填 = 当前最大轮次。审核退回修改后的新一轮要填交接里的 `round` |
| `parentVersion` | 否 | 基于哪个版本 |
| `ref` | 否 | `{ "repo": "…", "mrId": "mr-1", "sourceSha": "…" }`；带了就必须和正文里的 `mr`、`sourceSha` 一致 |

请求例子：

```bash
curl -s http://127.0.0.1:18700/v1/service/artifacts \
  -H "Authorization: Bearer $(cat review-gate.token)" -H 'content-type: application/json' \
  -d '{
    "project": "demo", "workItem": "REQ-1001", "type": "review", "round": 1,
    "content": "{\"mr\":\"mr-7\",\"sourceSha\":\"3f2a9c1d5e7b\",\"verdict\":\"changes\",\"findings\":[{\"level\":\"must\",\"file\":\"src/a.ts\",\"line\":12,\"text\":\"空指针\"}],\"summary\":\"需要修改\"}"
  }'
```

成功 `200`：

```json
{ "ref": "REQ-1001/review@v1", "manifest": { "id": "REQ-1001/review", "type": "review", "version": 1, "round": 1, "status": "draft",
    "author": { "kind": "service", "id": "review-gate" }, "sha256": "…", "createdAt": "…" } }
```

之后的流程：审核服务把 `ref` 交回给负责这次交接的 bot（例如作为它调用的审核工具的返回值），bot 用 `handoff_transition(to=needs_review, artifactRefs=[ref])` 提交审核；规则表按 `verdict` 决定下一步。**bot 全程不写 review，只搬引用。**

### `GET /v1/service/artifacts?workItem=&type=&which=latest|latest_confirmed` — 读文件

也可用 `version=<n>` 读指定版本；`project=` 可选。服务可以读任何文件（含草稿，例如 `mr`）。返回 `{ ref, manifest, content }`。

## 错误码

错误响应都是 JSON：`{ "error": "<类别>", "code": "<错误码>", "message": "…" }`。

| HTTP | `error` / `code` | 什么时候 |
|---|---|---|
| 401 | `unauthorized` | 没带令牌、令牌不认识、已吊销、拿 bot / 管理员令牌来用（原因只写审计，不告诉调用方） |
| 403 | `forbidden` / `TYPE_NOT_ALLOWED` | 令牌的类型清单里没有这个类型（审计 `service.denied`） |
| 403 | `forbidden` / `SERVICE_ONLY` | 配置里这个类型有 `serviceWriters` 名单，这个服务不在名单里（审计 `artifact.put.denied`） |
| 400 | `bad_request` / `BAD_INPUT` | 字段缺失或类型不对 |
| 400 | `bad_request` / `BAD_CONTENT` | 内容格式不对（`review` 不是合法 JSON、缺字段、`ref` 和正文不一致、`mr` 没有 `ref`） |
| 400 | `bad_request` / `BAD_ID` `EMPTY_CONTENT` `CONTENT_TOO_LARGE`（内联内容 > 64 KB）`BAD_ROUND` `BAD_PARENT` | 编号不合法、内容为空或太大、轮次或父版本不对 |
| 404 | `not_found` / `ARTIFACT_NOT_FOUND` `WORK_ITEM_NOT_FOUND` | 读不到 |
| 409 | `conflict` / `PROJECT_MISMATCH` | 这个工作项已经属于别的项目 |
| 413 | — | 请求体超过 1 MB |

bot 通过 MCP 写 `review`（或命令行里的人写）被拒时的错误是工具错误 / 命令行错误 `SERVICE_ONLY`，同样记审计 `artifact.put.denied`（带 `type`、`workItem`、`allowedServices`）。

## 审计里看什么

| 事件 | 含义 |
|---|---|
| `service.token.create` / `service.token.revoke` | 谁发了、吊销了哪个服务令牌（含类型清单） |
| `artifact.put`（`actor.kind = service`） | 服务写入成功 |
| `artifact.put.denied` | 有人（bot、人、不在名单的服务）想写 service-only 的类型被拒绝 |
| `service.denied` | 服务想写令牌清单之外的类型 |
| `auth.denied` | 令牌认证失败 |

## 已知限制

- 写入不带幂等键：服务超时重试会多出一个版本（后一个是最新）。规则表和合并检查都取最新版本，所以不会错，只是多一条记录。
- 服务身份有「写 / 读文件」两个接口；接力仓库里它还能领取和汇报**派给服务**的交接（见 [`relay.zh.md`](relay.zh.md)），派给 bot 或人的交接它碰不了（仍由被派的 bot 或人推进）。
- 令牌是明文 Bearer，母舰前面要有 TLS（见 README 的安全说明）。


## 服务令牌的角色（`--roles`，0.6）

`service token create --name <名字> --types <类型> --roles <角色>`：`--roles` 是它能领哪类**接力交接**（`merge / deploy / test / dev / review`），不给 = 等于 `--types`。合并 / 部署 / 测试服务怎么领交接、交产物，见 [`relay.zh.md`](relay.zh.md)。
