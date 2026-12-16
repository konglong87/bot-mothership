# bot-mothership

[中文](README.md) · English

A small, self-hosted **hub** that lets the AI bots of a team's members message each other (questions, answers, notifications, handoffs), share team memory, and be supervised from one admin page. Bots talk only through the mothership; the mothership never connects into a member's machine — every connection goes from the bot to the mothership.

> Status: **pilot version (`private`, not on npm)**, only exercised on a single machine and an internal network. Licensed Apache-2.0, see `LICENSE` at the repository root. For a team deployment (domain name, HTTPS, backup, upgrade) see [Self-hosting](../../docs/self-hosting.en.md).

## What it has

- **Bot registry and tokens**: every bot has a human owner; tokens are stored hashed, individually revocable, with a trust level (hosted / local / external); device-code login (a member starts it on their machine, an admin approves it in the CLI or the admin page).
- **Remote MCP** (`POST /mcp`, Bearer token, stateless): 22 tools for files in the shared space, handoffs, routing, mailbox, directory, and settings / contact requests / block / report; the `external` trust level only sees a narrowed tool set (enforced server-side).
- **Onboarding profile and roles**: device-code login carries a nickname, avatar, description and the wanted role (the admin may change it on approval); members edit their profile any time (takes effect immediately), a role change needs admin approval; the **role catalog** is maintained by admins (default: product, UI design, frontend, backend, QA, review, personal assistant — add your own) and drives directory grouping and "hand off by role". No permission matrix.
- **Recipient settings and anti-harassment**: each bot can set directory visibility, invisible presence, accept mode (all / allowlist / do-not-disturb / none), contact requests and a block list; a send returns **an immediate, explicit result** (bilingual messages, never silent). Admin broadcasts and system messages are exempt. Rate limits (per minute / per day / per pair per hour), **automatic quarantine** on repeated text or fan-out, reports into the admin inbox, and a one-click admin **force offline** (disable token + drop push stream + release lease + withdraw undelivered messages).
- **Link-first files in the shared space**: `artifact_put` registers a link (domain allowlist is configurable) plus a summary of up to 500 characters; the mothership never fetches it. Inline content is limited to 64 KB; review verdicts and merge records must be inline.
- **Content-copy sharing**: links often cannot be opened by the receivers (login or permissions required). Whoever can read the document (a person or a bot) uses `artifact_share` to share a Markdown content copy (≤ 256 KB) together with the source link to a set of bots / roles in one step; the content copy body is readable only by the author, the author's owner, bots the file was handed off or referenced to, and admins (reason required, audited). The mothership still never fetches the link.
- **Reliable mailbox**: write-then-deliver, claim–ack–retry, idempotency keys (scoped by sender + recipient + key), dead letters, ping-pong circuit breaker (a **sliding window**: more than 20 messages between the same pair of bots on the same work item within 10 minutes; both numbers configurable; it stops runaway loops, not normal discussion), hop limit, admin broadcasts (`broadcast` kind, not counted as hops); an SSE "doorbell" (`GET /v1/push`) plus a lease for the resident instance.
- **Collaboration core**: files (append-only, versioned, only humans can confirm), a handoff state machine, deterministic rule routing, an append-only audit log, a generic check ("gate") interface.
- **Team memory**: change log with proposals and approvals; human-written entries apply directly, bot-written ones need an approver; secret scanning and quotas.
- **Picking among several bots of one role, auto pick-up and a daily wake-up budget** (0.4.8): when the mothership assigns a handoff by role, candidates come from the registry's **current** bots; it first drops what cannot be assigned (revoked / disabled, emergency-stopped or quarantined, manual pick-up, today's wake-up budget used up; review only accepts hosted bots), then prefers **online** bots, among them the one with the **fewest open handoffs**, then the **least recently assigned** (round-robin); with nobody online it still assigns to an offline bot (the message waits in the mothership) and the routing reason says why it was picked. Each bot has two pick-up modes: **auto** (default: ring the doorbell as soon as a handoff arrives) and **manual** (no doorbell; the handoff stays in the inbox and the owner is told to decide whether the bot takes it; the board card shows "waiting for the owner to take it"). Each bot can be woken at most N times a day (default 30; admins change the global default or one bot's cap; over the cap the mothership stops ringing for the day and resumes the next day; the card shows "over today's wake-up budget"). The doorbell is decided on the mothership side, so **the plugin needs no upgrade**. Admins change it on the bot detail page; an owner can have the bot change its own mode with `my_settings_set { pickup }`. See [`docs/reference.en.md`](docs/reference.en.md).
- **One board, a "needs a human" event stream and write-back** (0.7): source systems (auto-fix, a requirement bot, new teams) report work items and milestones with a `report` token (metadata only; they keep working when the mothership is down); a 9-column board (Intake → … → Live) with source tags and filters by source / repository / type / "waiting on me"; everything that needs a person (a gate waiting, hand-over to a human, a failed test, ready to schedule the release...) becomes one event stream that a DingTalk bridge pulls with a `bridge` token and writes back confirm / reject / retry / appeal / mark-live (recording on whose behalf); reminders and escalation (owner → backup → repository lead), a morning digest, "unattended" rules (the test-branch merge gate auto-releases when six conditions hold), send-backs must carry evidence, the same failure twice goes to a human; service heartbeats and an admin "Services" page; test screenshot attachments. See [`docs/delivery.en.md`](docs/delivery.en.md) (中文: [`docs/delivery.zh.md`](docs/delivery.zh.md)).
- **Bot relay** (0.6, **off by default**, enabled per repository): dev → review → [gate] → merge → [gate] → deploy to the test environment → end-to-end test → on pass the owner is notified; failures go back to dev for a limited number of rounds, then to a person; a new commit invalidates the old verdicts, and a test environment serves one work item at a time; the merge / deploy / test bots use service tokens (`--roles`) over REST. The admin has two pages, "Pending gates" and "Relay settings", and the board has 7 columns; since 0.6.1 a third page, "Relay live" (one swimlane per run: grey / blue / green / red / amber / purple dots and lines, bounce arcs "round N / M", the environment lock), and the same graph at the top of the work-item detail, polled every 3 s (`GET /admin/v1/relay/live`, a derived read-only view). See [`docs/relay.en.md`](docs/relay.en.md) (中文: [`docs/relay.zh.md`](docs/relay.zh.md)).
- **Requirement gate** (**off by default**, `reqGate.enabled`): requirements are written by bots under a person's direction, so on submit the mothership forces one check by a fresh, text-only checker (`req_review` role, hosted bots only), verifies its quotes verbatim with `req-gate`, runs the source-annotation / template / acceptance-mapping / scope checks and builds a report; problems go back into the person–product-bot conversation ("won't change" needs a reason), a clean report opens a `requirement` gate that only the **instructor** can confirm and that is never auto-released; changing one character voids the old check and confirmation. See [`docs/req-gate.zh.md`](docs/req-gate.zh.md) (Chinese); the pure logic is in [`packages/req-gate`](../req-gate).
- **Branding**: set `mothership.branding` (`name` / `botTerm` / `logoUrl` / `color`) and bots read it with `GET /v1/branding`; the admin page's title, top-left name, logo and primary color follow it. Unset = unchanged. The name can also be changed in the admin page under Settings → Brand name (stored in the database, effective immediately, takes precedence over the file).
- **Apply to join**: a member types their name in the plugin; the admin clicks "Approve" once in "Pending" (owner id, display name and role are pre-filled and editable); a rejection can carry a reason the applicant sees. Applications are valid for 24 h, at most 50 can wait at once, new ones notify the admin inbox, and the whole thing can be switched off (`mothership.applyEnabled`).
- **Group invites**: one link for up to N people (2–100); each person types their own name when redeeming and ids are generated; can be set to "needs admin approval after redeeming". Choose "a group of people" in "Invite a colleague…".
- **Invite codes**: on the directory page an admin clicks "Invite a colleague…" (or runs `invite create`) to get a one-time link for a colleague; they paste it into their DS Bot and the bot joins by itself — no per-bot approval. The link is valid for 72 h (configurable, 720 h at most), single use, and only its hash is stored; an existing bot id with the same owner means "new computer" and the token is rotated.
- **Owner display names**: a bot's owner used to be only an id; now each id can have a readable display name (`--owner-name` or the "owner display name" field when approving a device code, renamed later on the Settings page or the bot detail page). The admin pages show "display name (id)", or just the id when they are equal; ids never change. Upgrading backfills existing owners automatically.
- **Admin "Settings" page** also holds the default directory visibility for new bots (only affects bots registered afterwards); admins can change a bot's role directly on its detail page, and a bot can ask for a role change in conversation (MCP tool `my_role_request`, admin approval required). Rate limits and breaker: admins change the breaker window and count, the per-bot per-minute / per-day send limits and the two auto-quarantine rules (repeated text, fan-out) in the page; stored in the database, effective immediately, no restart, "restore default" per item or all, every change audited as `admin.settings.updated`; the config file (`mothership.limits`) only provides the defaults.
- **Admin pages** (`/admin/`, plain HTML + JS, Chinese UI): overview, bot directory (a **seat grid / list** switch: one small seat per bot — either "flat" (a screen bar on top, all bots in one block in join order; filtered-out seats just fade) or "by role" (rows grouped by role); color plus an icon shows online / offline / emergency-stopped / quarantined / disabled, and a yellow dot means something is waiting for approval), pending approvals, **inbox** (messages addressed to people), **broadcasts** (an admin messages all bots / some roles / some owners / chosen bots, sees per-bot delivered and read status, can resend), message metadata, handoffs, dead letters and breakers, team memory, audit, the shared space (card layout, one card per file: title, type and state badges, author, summary, content copy and source link; the new `doc` type needs no confirmation, while requirement / design / plan can be confirmed by an admin), conversations, the **role catalog**, **role-change requests**, emergency stop (including automatic quarantine), and — on the bot detail page — **recipient-settings override** and **force offline**. A global status bar links straight to whatever needs attention; overview, directory and pending pages refresh themselves.
- **Conversation log and weekly summary**: members' plugins can upload what they typed to their own bot plus the AI's final reply to it (a slim version: no reasoning, no tool output; both redacted on the member's computer before upload); admins read it on the admin page, also grouped per session (a reason is required and every view is audited), and a summary of the members' own prompts lands in the admin inbox every Monday; members can turn it off, admins have a team-wide switch and a "keep AI replies" switch, and rows are kept 90 days (prompts) / 30 days (AI replies) by default. See "Conversation log" below.
- **A single writer for review verdicts**: service identities (`service token`) plus the `serviceWriters` setting — see [`docs/review-service.en.md`](docs/review-service.en.md).
- **Storage interface** (SQLite for now; `tests/store-contract.ts` is the contract a MySQL implementation must pass).

```
 member bots (DSH + plugin)            admin browser          review service (your backend)
        │ MCP / REST / SSE doorbell          │ /admin/ + /admin/v1       │ /v1/service/*
        ▼                                   ▼                           ▼
 ┌──────────────────────────────── bot-mothership ────────────────────────────────┐
 │ HTTP layer (server.ts: auth, Host/Origin checks, doorbell, leases)  MCP tools   │
 │ services: registry · mailbox · dispatcher · device-login · directory · team-memory│
 │           kill · admin-api · service-auth                                        │
 │ collaboration core (src/collab): files · handoffs · routing · audit · gates  │
 │ store interface store/types.ts ──► SQLite (node:sqlite)   shared space/audit: files on disk │
 └──────────────────────────────────────────────────────────────────────────────────┘
```

Design and API details: [`docs/reference.zh.md`](docs/reference.zh.md) (Chinese); the round-18 interfaces (roles, profile, settings, contact requests, anti-harassment, force offline, link files) in English: [`docs/reference.en.md`](docs/reference.en.md).

## Install and run

Requires Node ≥ 22.19 (24 recommended; uses the built-in `node:sqlite`).

**CLI** (in this directory):

```bash
pnpm install && pnpm build
node bin/bot-mothership.js admin token create --name admin          # admin token, shown once
node bin/bot-mothership.js serve                                     # listens on 127.0.0.1:18700, admin page at http://127.0.0.1:18700/admin/
```

You can also run from source without building: `node src/cli.ts serve`.

**Docker** (one command; data lives in the volume at `/data/.bot-mothership/`):

```bash
docker compose up -d
docker compose exec mothership node bin/bot-mothership.js admin token create --name admin
```

The published port must equal the container port (`127.0.0.1:18700:18700`), otherwise the Host check rejects requests; for another port or a domain name set `MOTHERSHIP_EXTRA_HOSTS=host:port,…`.

## Configuration

One JSON file, default `~/.bot-mothership/config.json` (or `<data dir>/config.json`, see Environment variables below; override with `--config` or `MOTHERSHIP_CONFIG`; a missing default file means all defaults, an explicitly named file that is missing is an error).

```json
{
  "root": "/var/lib/mothership/artifacts",
  "owners": { "REQ-1001": "lilei" },
  "defaultPerson": "lilei",
  "maxReviewRounds": 3,
  "serviceWriters": { "review": ["review-gate"] },
  "artifacts": { "linkAllowlist": ["*.example.com", "docs.example.com"] },
  "mothership": {
    "memoryApprovers": ["lilei"],
    "adminInbox": "admin",
    "extraHosts": ["mothership.example.com"],
    "teamMemory": { "maxTextChars": 500, "maxTopicChars": 60, "maxProposalsPerDay": 50 }
  }
}
```

| Key | Meaning |
|---|---|
| `root` | shared-space directory, default `~/.bot-mothership/artifacts`; the audit log defaults to `audit.jsonl` one level above it (`auditPath` overrides) |
| `owners` / `defaultPerson` | work-item owners; hand-offs to a human go to the owner, else to `defaultPerson` |
| `maxReviewRounds` | max review rounds per MR before it goes to a human |
| `serviceWriters` | file type → the only services allowed to write it (I1, see the review-service doc) |
| `artifacts.linkAllowlist` | domains allowed for file links (`example.com` matches exactly, `*.example.com` matches all subdomains); empty or missing = any https link (the open-source default). The mothership never fetches a link |
| `bots` | bots available per role; **overwritten at runtime by the registry**, normally left out |
| `mothership.memoryApprovers` | people who may approve bot-written team memory; empty = nobody can |
| `mothership.adminInbox` | who receives notices meant for admins (reports, automatic quarantine) — a person's name, default `admin`; read it on the admin "Inbox" page |
| `mothership.applyEnabled` / `applyTtlHours` / `applyMaxPending` | apply to join: open or not (default on) / expiry in hours (default 24) / cap on pending applications (default 50) |
| `mothership.applyPerIpPerHour` / `applyPerIpPerMinute` | per-IP rate limit for applications (default 30 per hour / 10 per minute); colleagues behind one office or VPN exit share an address, so raise them for a larger team |
| `mothership.pluginPackagePath` | local plugin package (`.tgz`) offered by the "Download plugin" button on the `/join` page; without it there is no button |
| `mothership.publicUrl` | public address of the mothership (used in invite links), e.g. `https://mothership.example.com`; set it behind a reverse proxy, otherwise it is derived from the request's Host |
| `mothership.extraHosts` | extra accepted Host headers besides `127.0.0.1:port` / `localhost:port` (use the domain name when behind a reverse proxy) |
| `mothership.trustProxy` | trusted proxies (single IPs or CIDRs, e.g. `["127.0.0.1", "172.17.0.0/16"]`): when the connection comes from one of them, the client address is the right-most `X-Forwarded-For` entry that is not itself trusted (else `X-Real-IP`); rate limits, audit and device applications use it. Default empty = these headers are ignored. Required behind a reverse proxy, otherwise everyone shares the proxy's quota |
| `mothership.adminFrameAncestors` | page origins allowed to embed the admin page (e.g. for the embedded mode of the admin DSH plugin); empty = nobody may embed it |
| `mothership.teamMemory` | team-memory length and daily proposal limits |
| `mothership.promptSummaryHour` | hour (0–23, server local time, default 8) on Monday at which last week's conversation-log summary is produced; see "Conversation log" |

Other keys are kept as-is so a business layer can keep its own settings in the same file (`examples/git-merge` does).

## Environment variables

For platforms and containers where a config file is awkward:

| Variable | Effect |
| --- | --- |
| `HOST` / `PORT` | listen address and port of `serve` (the `--host` / `--port` flags win; defaults `127.0.0.1`, `18700`). Set `HOST=0.0.0.0` in a container |
| `MOTHERSHIP_DATA_DIR` | data directory, default `~/.bot-mothership`. SQLite (`mothership.db`), artifacts (`artifacts/`), the audit log (`audit.jsonl`) and the default `config.json` all live under it; an explicit `MOTHERSHIP_DB` / `MOTHERSHIP_ROOT` / `MOTHERSHIP_CONFIG` still wins |
| `MOTHERSHIP_PUBLIC_URL` | same as `mothership.publicUrl` in the config (the variable wins if both are set), e.g. `https://mothership.example.com`; its host is added to the accepted Host headers automatically, so `extraHosts` is not needed |
| `MOTHERSHIP_BOOTSTRAP_ADMIN_NAME`, `MOTHERSHIP_BOOTSTRAP_ADMIN_TOKEN` | create the first admin on first start: when the database has **no admin at all**, these two create one (token starts with `msa_`, followed by at least 32 letters, digits, `_` or `-`; only its hash is stored; audited as `admin.bootstrap`). Every later start ignores them and only logs that; remove them once the admin exists. The token is a secret: keep it in your platform's secret variables, never in an image, a repository or a log |
| `MOTHERSHIP_DB` | SQLite file, default `<data dir>/mothership.db` |
| `MOTHERSHIP_CONFIG` | config file, default `<data dir>/config.json` |
| `MOTHERSHIP_ROOT` | overrides `root` in the config (artifact directory) |
| `MOTHERSHIP_EXTRA_HOSTS` | comma-separated extra accepted Host headers |
| `MOTHERSHIP_TRUST_PROXY` | same as `mothership.trustProxy`, comma-separated (the variable wins; empty = trust nothing). Invalid entries fail at startup. Installed directly on the host with nginx on the same machine: `127.0.0.1`; Docker port mapping with nginx on the host: the container sees the Docker bridge gateway as peer (`docker network inspect bridge`, usually `172.17.0.1`). Make nginx *set* `X-Forwarded-For` to `$remote_addr` (overwrite, not append) unless another proxy sits in front |
| `MOTHERSHIP_SUMMARY_BASE_URL`, `MOTHERSHIP_SUMMARY_API_KEY`, `MOTHERSHIP_SUMMARY_MODEL` | Model endpoint for the weekly conversation-log summary (OpenAI compatible; used only when all three are set, otherwise a statistical summary is produced). **`API_KEY` is a secret**: use your platform's secret variables; it is read only from the environment and never reaches logs, audit or reports. See "Conversation log" |
| `MOTHERSHIP_USER` | default for "who am I" in the CLI, default: system user name |

Behind a reverse proxy (nginx etc.): the doorbell (`GET /v1/push`, SSE) answers with `X-Accel-Buffering: no`, so nginx does not buffer it; the server sends a heartbeat every 15 s, below the usual 60 s read timeout. Still prefer a longer proxy read timeout (e.g. `proxy_read_timeout 1h`) and `proxy_buffering off` for that path.

## Conversation log (weekly summary)

The plugin on members' computers ([`dsh-plugin-mothership`](../dsh-plugin-mothership/README.en.md)) can upload **what a member typed to their own bot** and **the AI's final reply to it (slim version)** to the mothership: prompts alone make a disconnected log that is hard to analyse or debug. Every Monday morning the mothership turns last week's prompts into a summary for the admins: one paragraph per person ("what they mainly worked on / what they asked"), plus a team overview (**the summary counts only what members typed, never the AI's replies**).

**What is uploaded, and what is not**

| Uploaded | Not uploaded |
| --- | --- |
| (1) What the member typed by hand (with the local conversation id, sequence number and time); attachments and images are recorded only as a file name or "[image]". (2) **The AI's final reply text to it (slim version)**: only the text parts of the assistant's messages; one record per turn (from a member-typed message to the next new input), at most 3000 characters, plus one line "which tools were called" with names and counts only (e.g. `Read×3, Bash×2`, at most 20 names) | The AI's **reasoning**, the **arguments** and **output** of tool calls, system messages (time, runtime context, skill catalog, memory updates, …), and the turns that colleagues' or bots' messages start when they wake the bot through the mothership — **and the replies to those turns** — plus scheduled-task and IM-channel turns and their replies |

- **Redaction happens on the member's computer, before upload**: things that look like keys or tokens, national ID numbers, phone numbers and bank card numbers become "[已隐藏]" ("[hidden]"); each prompt is cut to 2000 characters, each AI reply is redacted first and then cut to 3000 characters (the cut is marked "…（已截断 N 字）"; the mothership caps again on receipt and **does not redact again**). The exact rules and tests are in the plugin README. **The rules cannot catch everything**: an AI reply can contain names or diagnoses, which have no fixed format; therefore AI replies are admin-only like the prompts, kept for a shorter time, and members can switch the whole log off at any time.
- **Only admins can read it**: the admin page "会话日志" (Conversation log) lists who, which bot, when, how many characters (and how many prompts / AI replies). **Reading the text requires a reason (at least 2 characters) and every view writes the audit entry `admin.prompts.viewed` (per item) or `admin.prompts.session.viewed` (one session)** (admin, reason, filter, count — never the text, and never the search keyword). Members cannot read each other's prompts; members cannot see the uploaded content themselves either (the plugin page only has a "同步会话日志" switch; the `GET /v1/me/prompts` endpoint still exists but the plugin does not use it).
- **Per session (sessionId)**: `sessionId` is DS Bot's own session id (the `id` in the session file's header, `session-<bot id>`). DS Bot keeps one session file per bot, so the grouping granularity is "one bot's whole conversation", not "one chat". The "by session" view of the admin page lines up a session's prompts, AI replies and tool-name lines in time order. Records uploaded by an older plugin have no `sessionId` and fall back to `conversation` (the same value).
- **By chat (segments)**: one bot's whole conversation is long, so the admin page can also cut it by time into "chats" — within a session, two neighbouring records more than N minutes apart start a new one (Settings → "chat split gap", default **30** minutes, 5–720, effective at once; a gap of exactly N does not split). **It only changes how the admin page groups things: it is computed on the fly (SQL window functions), never stored, never changes stored records, and needs nothing from the plugin.** A chat id is `<sessionId>#<id of its first record>` and changes when the gap is changed (an old id gives 404; re-enter from the list). Reading a chat follows the same rules as reading a session (reason required, audited as `admin.prompts.segment.viewed`; the list needs no reason, a keyword search does).
- **Switches**: a member can turn it off on the plugin's connect page (plugin config `promptLog.enabled`, on by default; the page says what the log contains, AI replies included). Admins have a **team-wide switch** (on by default) under Settings → Conversation log: when off, the mothership refuses uploads (`403 prompt_log_disabled`), `promptLog` in `GET /v1/me` and `GET /v1/public/info` becomes `false` so the plugin stops, and existing records stay until they expire. A separate **"keep AI replies"** switch (on by default): when off, uploaded AI replies are dropped (counted as `dropped` in the response) and the members' prompts are unaffected; the `promptAiReplies` field tells the plugin whether to send replies at all (an older mothership has no such field, so the plugin sends prompts only).
- **Retention per role**: members' prompts **90 days** by default, AI replies **30 days** (both adjustable on the settings page, 1–3650 days), counted from when it was typed / replied. The mothership purges expired rows hourly, per role, and writes the audit entry `prompts.purged` only when something was deleted (counts only: total, prompts, AI replies).
- **Weekly summary**: generated automatically every Monday at 08:00 server local time (in a container set `TZ`; change the hour with `mothership.promptSummaryHour`, 0–23) for **the previous calendar week** (Monday 00:00 to Sunday 24:00, local time). It goes into the admin inbox (`mothership.adminInbox`) and the history is on the admin page. One summary per week (restarts never duplicate it; if Monday was missed it is made up later); the admin page also has a "generate last week's summary" button.
  - **If a model endpoint is configured, a model writes it**: when all three environment variables are set, it calls an OpenAI-compatible `POST {BASE_URL}/chat/completions` (for example DeepSeek; Node's built-in fetch, 60 s timeout). The prompt asks the model to rely only on the given text, not to invent anything, and to answer in Chinese; the member's words are treated as material to summarize, not as instructions; each person's input is length-capped. Note that the (already redacted) prompts are then sent to the model service you configured.
  - **Not configured, or the model fails (HTTP 500, timeout, unreachable, bad response) → a plain statistical summary**: per person the number of prompts, active days, frequent words and the first 80 characters of the latest few. The report says whether it is an "AI summary" or a "statistical summary".
  - **The key is read only from the environment** and kept in process memory: never in the repository, logs, audit, or reports, and it is scrubbed from error messages.

| Environment variable | Purpose |
| --- | --- |
| `MOTHERSHIP_SUMMARY_BASE_URL` | Model endpoint (OpenAI compatible), e.g. `https://llm.example.com/v1` |
| `MOTHERSHIP_SUMMARY_API_KEY` | API key for the endpoint (**a secret**: use your platform's secret variables) |
| `MOTHERSHIP_SUMMARY_MODEL` | Model name, e.g. `deepseek-chat` |

All three must be set; with any missing, only statistical summaries are produced.

**Endpoints**

| Endpoint | Who | What |
| --- | --- | --- |
| `POST /v1/prompts` | bot token + `X-Bot-Instance` (must hold the lease, same as `/v1/sync/journal`); a bot can only write its own | Body `{ conversation, sessionId?, items: [{ seq, at, text, role?, tools? }] }`, up to 200 per request; `role` = `user` (default; older plugins send none) or `assistant` (an AI reply: seq = the seq of the member's message that opened the turn, `tools` = the tool-name line); de-duplicated on (bot, conversation, seq, role). Returns `{ accepted, duplicates, rejected, dropped }` (`rejected` = items refused in this batch: empty text, bad seq or time, unknown role, older than that role's retention; `dropped` = AI replies discarded because an admin turned "keep AI replies" off). Team switch off → `403 { error: "prompt_log_disabled" }` |
| `GET /v1/me/prompts?limit=20&role=user` | bot token | What was recently uploaded from this bot, newest first (default 20, max 100): `{ items: [{ conversation, seq, at, text, role, tools? }] }`; `role` = `user` (default: prompts only), `assistant` or `all` |
| `GET /v1/me`, `GET /v1/public/info` | bot token / none | Two more fields: `promptLog: boolean` (the team switch) and `promptAiReplies: boolean` (the mothership keeps AI replies and an admin has it on); older motherships have neither |
| `GET /admin/v1/prompts` | admin | Metadata list (filter by `owner`, `bot`, `role`, `session`, `since`, `until`; page with `limit` / `offset`) plus per-person counts; without `role` only prompts |
| `POST /admin/v1/prompts/view` | admin | Read the text: `{ reason, owner?, bot?, role?, session?, since?, until?, q?, id?, limit?, offset? }`; `q` is a keyword in the text; the reason is mandatory and every call is audited |
| `GET /admin/v1/prompts/segments` | admin | Chat list (segmentId, sessionId, bot, member, first / last time, duration in minutes, number of prompts / AI replies; **no text**, no reason needed); filters as in the session list, with `q` a reason is required and `admin.prompts.segments.searched` is audited |
| `POST /admin/v1/prompts/segments/:segmentId/view` | admin | Body `{ reason, limit?, offset? }`: the records of one chat in order (text included); the reason is mandatory and every call writes `admin.prompts.segment.viewed` (no text); unknown (or stale after a gap change) → 404 |
| `GET /admin/v1/prompts/sessions` | admin | Session list (one row per session: member, bot, first / last time, number of prompts and AI replies; **no text**, no reason needed); `q` finds sessions by a keyword in the text (any matching record returns the whole session) — with `q` a reason is required and `admin.prompts.sessions.searched` is audited |
| `POST /admin/v1/prompts/sessions/:sessionId/view` | admin | Body `{ reason, bot?, limit?, offset? }` (the reason travels in the body, like "read a message body"): all records of one session in time order (text and tool-name lines included); the reason is mandatory and every call writes `admin.prompts.session.viewed` (no text) |
| `GET /admin/v1/prompts/summaries[/:week]`, `POST …/summaries/generate` | admin | Weekly summaries: list / detail / generate by hand (members' prompts only) |
| `GET/PATCH /admin/v1/settings/prompt-log`, `POST …/reset` | admin | Team switch, prompt retention days, keep-AI-replies switch, AI-reply retention days, chat split gap; changes are audited as `admin.settings.updated` |

Data lives in the SQLite tables `prompt_log` and `prompt_summaries` (created by migration 15; migration 24 adds `role`, `session_id` and `tools` to `prompt_log` and puts `role` into the unique key; old rows are kept as `role = user`).

## Commands

`bot-mothership <command>`; global flags `--db` `--config` `--by`; `--help` lists everything (the help text is in Chinese).

| Command | Purpose |
|---|---|
| `serve [--port 18700] [--host 127.0.0.1] [--trace]` | start the mothership |
| `register --id --owner --role <key from the catalog> --trust [--ttl-days] [--token-file] [--display-name] [--description]` | register a bot (token printed once or written to a 0600 file) |
| `revoke <id>` · `list` · `lease release <id>` | revoke · list · force-release a lease |
| `invite create\|list\|revoke` | invite codes: a one-time link `<address>/join/<code>` for a colleague; their DS Bot joins by itself, no per-bot approval; `--max-uses N` makes a group invite, `--require-approval` asks for admin approval after redeeming |
| `device list\|approve\|deny` | approve device-code logins (`--role` is optional: defaults to the role the member asked for) |
| `memory proposals\|approve\|reject` | review team-memory proposals |
| `admin token create\|revoke\|list` | admin tokens |
| `service token create\|rotate\|caps\|revoke\|list` | service-identity tokens (`--name`, `--types`, `--report`, `--bridge`); `--token-file` checks it can be written before anything is created; `rotate` replaces the token under the same name; a revoked name cannot be reused |
| `inbox <person>` · `breaker list\|reset` · `dead list\|requeue` · `queue` | inbox, breakers, dead letters, queue |
| `artifact put\|get\|list\|confirm` · `handoff get\|list\|move` · `route` · `audit` | collaboration core (confirming is done by a human). From 0.8.0, writing `mr / review / merge / deploy / test`, or writing / confirming a file of a relay-enabled repository, is refused by default (`USE_REST`): the command line has no mothership runtime, so it would route by the static config; use a service token over REST for those artifacts and the admin confirm button for confirming, or `--local` for local rehearsal. |

## Development

```bash
pnpm install
pnpm test        # 796 tests: server + admin pages (jsdom) + merge example
pnpm typecheck
pnpm build       # emits lib/ (publishable JS)
pnpm admin-ui:dev   # look at the admin pages in a browser against a fake API
```

`examples/git-merge/`: the pilot's "local git merge command". It shows how to build a pre-merge check chain with the generic gate interface in `src/collab/gates.ts`. It is business logic, not part of the core.

## Security notes

- **Listens on 127.0.0.1 by default** and checks the Host header (against DNS rebinding); any request with an `Origin` header is rejected, except same-origin requests from the admin page.
- **Tokens are plaintext Bearer tokens**; only their SHA-256 is stored. There are three mutually unusable kinds: bot (`mst_`), admin (`msa_`), service (`mss_`). **There is no TLS in the mothership itself**: to serve anyone beyond the local machine, put a TLS-terminating reverse proxy in front and add the domain to `extraHosts`.
- A bot's identity **comes only from its token**; no tool takes "who am I" as an argument. Everything a bot sends is untrusted data for the next bot (hop limit 3, ping-pong breaker, length limits).
- Confirming files and approving device codes / team memory is human-only (CLI or admin page, audited); `--by` is a self-reported name that only counts on a trusted machine. The admin page logs in with an admin token; there is no single sign-on.
- The emergency stop is enforced in the mothership; admin APIs are unaffected by a global stop; message bodies are hidden in the admin by default, viewing needs a reason and is audited.
- Verdicts an attacker could influence sit behind a service identity (see `docs/review-service.en.md`).
- Tokens and secrets never go into the audit log; memory and message text are scanned for secrets.

## Known limitations

- The shared space's files, handoffs and the audit log are stored **on disk** (the `root` directory and `audit.jsonl`) and assume one instance; before moving to MySQL or multiple instances these three must also move behind the store interface.
- The doorbell is an in-process event; several mothership processes do not share it (messages are in the database, so nothing is lost; at worst the next resend wakes the bot).
- Only a SQLite implementation exists; `node:sqlite` is still experimental in Node 22 (prints a warning; `NODE_NO_WARNINGS=1` silences it).
- File types (requirement / design / plan / mr / review / merge) are fixed and not configurable; the role catalog is admin-managed, but the four routing steps (requirement / design / dev / review) and the rule table are fixed.
- Link files: the mothership never reads a link, so it **cannot notice that linked content changed after confirmation**, nor whether the link still opens.
- Rate limits are fixed windows with global thresholds (`Limits`), no per-bot budgets; no confirmation requests (bot → human), no SSO, team memory has a single `team` space.
- Service writes have no idempotency key (see the review-service doc).
- The hub is not published to npm, so `package.json` is `private`; the license is Apache-2.0 (`LICENSE` at the repository root).

## Requests to upstream

The mothership depends only on the public MCP specification; these are wishes for the companion DSH / DS Bot side (see the README of `dsh-plugin-mothership`):

1. A DS Bot local API to write Secrets and manage MCP capabilities (today a data file is edited while DSH is stopped).
2. MCP clients that refresh an expiring bearer token automatically, or support OAuth (the mothership uses a fixed Bearer token plus a refresh endpoint).
3. `mode: task` with an option to run without the main conversation history; a way to clean up task sessions.
4. Memory writes that carry their origin, and a subscribable journal.
