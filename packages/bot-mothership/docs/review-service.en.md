# How a review service writes its verdict (I1: a single writer for review verdicts)

Goal: a conclusion such as "this MR passed review" must not be written by a bot that can be prompt-injected or talked into it. Only a trusted **review service** may write it. The mothership enforces this with a **service identity**.

```
 review service (your backend) ── POST /v1/service/artifacts  Bearer mss_… ──►  mothership ──►  review file (author = service:review-gate)
 review bot ───────────────────── artifact_put(type=review)   Bearer mst_… ──►  mothership ──►  403 SERVICE_ONLY + audit artifact.put.denied
```

## One-time setup

1. In the config file, declare which file types may **only** be written by which services:

   ```json
   { "serviceWriters": { "review": ["review-gate"] } }
   ```

   Types listed here cannot be written by bots or by people (CLI); services not on the list cannot write them either. Not set = unrestricted (the old behaviour). Restart the mothership after changing the config.

2. Issue a token for the review service (separate from bot and admin tokens; only the hash is stored; the plaintext is shown once):

   ```bash
   bot-mothership service token create --name review-gate --types review --token-file ./review-gate.token
   bot-mothership service token list
   bot-mothership service token revoke review-gate     # takes effect immediately
   ```

   `--types` is the list of file types this token may write (`requirement|design|plan|mr|review|merge`, comma separated). **Both conditions must hold**: the type is in the token's list, and, if `serviceWriters` has an entry for that type, the service name is on it. The command warns about mismatches.

## API

Every request carries `Authorization: Bearer <service token>` (prefix `mss_`). A service token works only on `/v1/service/*`; using it elsewhere gives 401, and so does using a bot token here.

### `POST /v1/service/artifacts` — write a new version (draft)

JSON body:

| Field | Required | Notes |
|---|---|---|
| `project` | yes | project name (letters, digits, `.` `_` `-`) |
| `workItem` | yes | work item id; one id belongs to one project |
| `type` | yes | file type, here `review` |
| `content` | yes | body. For `review` it must be a JSON string: `{"mr":"mr-1","sourceSha":"<7–64 hex>","verdict":"pass\|changes\|human","findings":[{"level":"must\|suggest","file":"…","line":1,"text":"…"}],"summary":"…"}` |
| `format` | no | `md` or `json`; `review` is always `json` |
| `round` | no | round number; default = current highest. After a "changes requested" loop, pass the `round` from the handoff |
| `parentVersion` | no | version this one is based on |
| `ref` | no | `{ "repo": "…", "mrId": "mr-1", "sourceSha": "…" }`; if present it must match `mr` and `sourceSha` in the body |

Example:

```bash
curl -s http://127.0.0.1:18700/v1/service/artifacts \
  -H "Authorization: Bearer $(cat review-gate.token)" -H 'content-type: application/json' \
  -d '{
    "project": "demo", "workItem": "REQ-1001", "type": "review", "round": 1,
    "content": "{\"mr\":\"mr-7\",\"sourceSha\":\"3f2a9c1d5e7b\",\"verdict\":\"changes\",\"findings\":[{\"level\":\"must\",\"file\":\"src/a.ts\",\"line\":12,\"text\":\"null dereference\"}],\"summary\":\"needs changes\"}"
  }'
```

`200` on success:

```json
{ "ref": "REQ-1001/review@v1", "manifest": { "id": "REQ-1001/review", "type": "review", "version": 1, "round": 1, "status": "draft",
    "author": { "kind": "service", "id": "review-gate" }, "sha256": "…", "createdAt": "…" } }
```

What happens next: the service hands `ref` back to the bot that owns the handoff (for example as the return value of the review tool the bot called), and the bot submits it with `handoff_transition(to=needs_review, artifactRefs=[ref])`; the rule table routes on `verdict`. **The bot never writes the review; it only carries the reference.**

### `GET /v1/service/artifacts?workItem=&type=&which=latest|latest_confirmed` — read a file

`version=<n>` reads a specific version; `project=` is optional. A service can read any file, drafts included (e.g. `mr`). Returns `{ ref, manifest, content }`.

## Error codes

Errors are JSON: `{ "error": "<class>", "code": "<code>", "message": "…" }`.

| HTTP | `error` / `code` | When |
|---|---|---|
| 401 | `unauthorized` | no token, unknown or revoked token, or a bot/admin token used here (the reason goes to the audit log only) |
| 403 | `forbidden` / `TYPE_NOT_ALLOWED` | the type is not in the token's list (audit `service.denied`) |
| 403 | `forbidden` / `SERVICE_ONLY` | the type has a `serviceWriters` list in the config and this service is not on it (audit `artifact.put.denied`) |
| 400 | `bad_request` / `BAD_INPUT` | missing or mistyped field |
| 400 | `bad_request` / `BAD_CONTENT` | bad content (`review` not valid JSON, missing fields, `ref` disagrees with the body, `mr` without `ref`) |
| 400 | `bad_request` / `BAD_ID` `EMPTY_CONTENT` `CONTENT_TOO_LARGE` (inline content > 64 KB) `BAD_ROUND` `BAD_PARENT` | invalid id, empty or oversized content, bad round or parent version |
| 404 | `not_found` / `ARTIFACT_NOT_FOUND` `WORK_ITEM_NOT_FOUND` | nothing to read |
| 409 | `conflict` / `PROJECT_MISMATCH` | the work item already belongs to another project |
| 413 | — | request body over 1 MB |

When a bot tries to write `review` over MCP (or a person via the CLI), the error is a tool/CLI error `SERVICE_ONLY`, and the audit log gets `artifact.put.denied` (with `type`, `workItem`, `allowedServices`).

## What to look for in the audit log

| Event | Meaning |
|---|---|
| `service.token.create` / `service.token.revoke` | who issued / revoked which service token (with its type list) |
| `artifact.put` (`actor.kind = service`) | a successful service write |
| `artifact.put.denied` | someone (bot, person, a service not on the list) tried to write a service-only type |
| `service.denied` | a service tried to write a type outside its token's list |
| `auth.denied` | token authentication failed |

## Known limitations

- Writes carry no idempotency key: a retry after a timeout creates one more version (the later one is the latest). The rule table and merge checks always use the latest version, so results stay correct; there is just an extra record.
- A service identity writes / reads files. It can also claim and report handoffs that are assigned to a service (relay repositories only, see [relay.en.md](relay.en.md)); it cannot touch handoffs assigned to bots or people.
- Tokens are plaintext Bearer tokens, so put TLS in front of the mothership (see the security notes in the README).


## Service token roles (`--roles`, 0.6)

`service token create --name <name> --types <types> --roles <roles>`: `--roles` is which **relay handoffs** the token may claim (`merge / deploy / test / dev / review`); default = `--types`. See [relay.en.md](relay.en.md).
