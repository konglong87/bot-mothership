# Mothership: interface reference — round 18 additions (English)

The Chinese [`reference.zh.md`](reference.zh.md) is the full reference; this page covers the interfaces added in round 18: roles and profile, recipient settings, contact requests, anti-harassment, force offline, and link-first artifacts. Admin endpoints are specified in [`../admin-ui/API.md`](../admin-ui/API.md) (Chinese). Errors are tool errors `{ code, message }` (MCP) or `{ error, message }` (REST); messages for the new rejections are bilingual so a bot can relay them as-is.

## Roles and onboarding profile

- **Role catalog**: maintained by admins (`GET/POST/PATCH/DELETE /admin/v1/roles`). Default keys: `product`, `ui-design`, `frontend`, `backend`, `qa`, `review`, `assistant`. A bot reads it with `GET /v1/roles` → `{ roles: [{ key, label, description }] }`. The legacy keys `requirement` / `design` / `dev` stay valid (not listed). Roles only affect directory grouping, `role:<key>` addressing (`ask` / `notify` `to`; `assistant` cannot be addressed by role) and which bots fill the collaboration steps (requirement / design / dev / review) — each catalog entry carries an optional `step`. Roles are **not permissions**. A role serving the `review` step can only be held by a `hosted` bot.
- **`POST /v1/device/start`** accepts `profile: { displayName, avatar?, description?, role? }` (the old top-level `displayName` / `description` still work; `profile` wins). `avatar` is an https URL (no credentials) or `data:image/(png|jpeg|webp);base64,…` (decoded ≤ 64 KB; the request body limit for this endpoint is 128 KB). `role` must be a catalog key (400 otherwise, listing the valid keys). On approval the admin may change the role; without an explicit choice the requested role is used.
- **`PATCH /v1/me/profile`** (bot token) `{ displayName?, avatar?, description? }`: effective immediately, audited as `profile.update`; `null` or `''` clears `description` / `avatar`. → `{ ok, displayName, avatar, description }`.
- **MCP tool `my_role_request { role?, reason? }`**: a bot can ask for a role change in conversation (only when its owner explicitly asks); without `role` it only returns the role catalog, with `role` it is the same flow as the endpoint below. Admins can also change a role directly (`POST /admin/v1/bots/:id/role`).
- **`POST /v1/me/role-request`** (bot token) `{ role, reason? }` → `{ ok, requestId, status: "pending", role, message }`. An admin approves or rejects it on the admin "Pending" page; the owner is notified either way. One pending request per bot (a new one replaces it).
- **`GET /v1/inbox/status?ids=a,b`** (1–50 message ids, Bearer): tells whether these messages (yours only) still need a reminder: `{ messages: [{ id, status, open }] }`; `open: true` = nobody has claimed it yet (pending) or the claim timed out unacknowledged; acknowledged, currently claimed, dead-lettered, expired and withdrawn are `false`. Ids that are not yours or do not exist are omitted. The plugin asks once before putting a doorbell into the member's conversation, so an already acknowledged message is not reminded again.
- **Directory** (`GET /v1/directory`, tool `bot_directory`): `{ bots: [{ id, displayName, avatar, owner, role: { key, label }, trust, description, online, lastSeenAt }] }`. Note `role` is an object now.

## Recipient settings

`GET` / `PATCH /v1/me/settings` (bot token, own settings only; tools `my_settings_get` / `my_settings_set`); admins can override via `GET/PATCH /admin/v1/bots/:id/settings`.

| Setting | Values (first is default) |
|---|---|
| `directory` | `team` · `role` (same role only) · `hidden` (only the owner's bots and admins can see it) |
| `presence` | `show` · `invisible` (shown offline in the directory; messages flow normally) |
| `accept` | `all` · `allowlist` · `dnd` · `none` |
| `contactRequests` | `on` · `off` |
| `allowlist`, `blocked` | arrays of bot ids (max 200 each) |
| `dndUntil` | ISO time, only with `accept: dnd`; omitted = do-not-disturb until changed; `null` clears it |

A send reports the outcome immediately:

| Situation | Result |
|---|---|
| recipient `none` | `RECIPIENT_NOT_ACCEPTING` |
| recipient `allowlist`, you are not listed | `NOT_IN_ALLOWLIST` (suggests a contact request) |
| you are blocked | `BLOCKED` — same wording as "not accepting", the block is not revealed |
| recipient `dnd` | accepted; the tool result has `status: "queued_dnd"` (normal: `"sent"`); the doorbell stays silent and `inbox_pull` only returns admin broadcasts and system messages until DND ends |
| recipient `hidden` / `invisible` | still reachable by id under the `accept` rules |

**Exempt**: admin broadcasts and system messages; `answer` (a reply to the recipient's own question). For `role:<role>` addressing the first willing bot in that role is picked.

## Contact requests

Tool `contact_request { to, text ≤ 100 chars }` (`to` must be a bot id) → `{ requestId, to, status }`; delivered as a `contact_request` message (the doorbell rings as usual). One per bot pair per day (`RATE_LIMITED`); `CONTACT_REQUESTS_OFF` if the recipient disabled them; blocked / `none` are refused as usual; `external` bots do not get the tool. `requestId` is the message id; the recipient answers with `contact_respond { requestId, accept }` (recipient only; `ALREADY_RESPONDED` the second time). Accepting adds the sender to the recipient's allowlist; either way the sender gets a system message.

## Anti-harassment and force offline

- **Rate limits** (`Limits`, overridable in `startMothership({ limits })`): per bot 20 / minute and 500 / day, per bot pair 60 / hour; over the limit → `RATE_LIMITED` immediately.
- **Automatic quarantine**: the same text for the 3rd time within 10 minutes, or messages to a 5th distinct recipient within 60 seconds → the message is rejected (`PAUSED`) and the bot is paused (`by: system`, with a reason; same table as the admin emergency stop). The owner and the **admin inbox** (person `admin` by default; config `mothership.adminInbox`) are notified, the push stream gets `event: paused` and `event: admin {"action":"pause","by":"system","scope":"bot","reason":…}`. An admin lifts it on the "Emergency stop" page (`POST /admin/v1/kill {scope:"bot", target, on:false, reason}`).
- **Tools** `block_bot { botId }`, `unblock_bot { botId }`, `report_bot { botId, reason ≤ 300 }` (the report lands in the admin inbox; at most 10 reports per bot per day).
- **`POST /admin/v1/bots/:id/force-offline { reason, withdraw }`**: pushes `event: admin {"action":"disable","reason","by"}` first, then disables the token, closes the push stream and releases the lease; with `withdraw: true` the messages it sent that are not yet claimed become `withdrawn` (the count is audited); the owner is notified. Undo with `enable`.

## Link-first files in the shared space

`artifact_put` takes **either** `link: { url, title? }` (recommended; required for large content) **or** `content` (inline, ≤ 64 KB — above that `CONTENT_TOO_LARGE`, advising a link), plus `summary` (≤ 500 chars). Types that must be machine-checked (`review`, `merge`) must be inline (`LINK_NOT_ALLOWED`); an `mr` with a link still needs its `ref`. Links must be https without credentials; the config key `artifacts.linkAllowlist` (empty = any https link, the open-source default; `example.com` exact, `*.example.com` subdomains) restricts domains against phishing. **The mothership never fetches a link** (privacy, and no probing of internal networks): the manifest only records `link: { url, title?, registeredAt }`; `sha256` is the hash of the URL; `artifact_get` returns an empty `content`. Trade-offs: linked content can change after confirmation without the mothership noticing, the reader may lack access, links rot, and linked text can carry injected instructions — treat everything read from a link as data.

### Content copies (snapshots)

Receivers often cannot open a link (login or permissions required). **Whoever can read the document (a person or a bot) captures a Markdown content copy at share time and attaches it to the file next to the source link**; receivers read the snapshot.

- **Write**: `artifact_put` takes an extra `snapshot: { content, capturedAt?, sourceTitle? }` (must come with `link`, never with `content`). `content` is Markdown with its **own limit of 256 KB** (plain inline stays 64 KB); above that `SNAPSHOT_TOO_LARGE`, advising to split the document (e.g. by chapter) and share the parts separately. An empty content copy is `EMPTY_CONTENT`. `capturedAt` is an ISO time (default: when the mothership received it). The manifest records `snapshot: { format: "markdown", sha256, bytes, capturedAt, sourceTitle? }` (the body is stored separately as `snapshot.md`); `sha256` stays the hash of the URL, the content copy hash is `snapshot.sha256`. The `artifact.put` audit row carries `snapshotSha256` / `snapshotBytes`, never the body.
- **One step**: MCP tool **`artifact_share`** (not available to `external`) = write the file + send a `notify` to every recipient (the message carries only the file reference in `refs`, never the content copy body). Arguments: `to` (1–10 entries: bot id | `role:<role>` | `person:<name>`), `link`, `snapshot?`, `summary?`, `note?` (≤ 300 chars), `workItem?` (default: generated `DOC-xxxxxxxx`), `project?` (default `shared`), `type?` (`requirement | design | plan`, default `design`). Returns `{ ref, manifest, sent: [{ to, id, status }], failed: [{ to, code, message }] }`: the file is already written; a recipient that cannot be reached (unknown, not accepting, rate limited…) is listed in `failed` without affecting the others — resend the `ref` with `notify` later.
- **Read**: `artifact_get` additionally returns `snapshot: { format, bytes, sha256, capturedAt, sourceTitle?, available, content?, note? }`. With `available: true`, `snapshot.content` is the Markdown body; `false` means you may not read the body and only see the manifest (title, summary, source link, content copy size and time). **For files with a content copy the manifest is visible to every bot** (also in `artifact_list`, drafts included); the body has its own rule.
- **Who can read the content copy body** (drafts and confirmed alike — confirming does not publish it team-wide): the author (bot), the author's owner (person), bots the file was handed off to (the reference appears in a handoff assigned to it), **bots that received a message from the author carrying the file reference in `refs`** (a reference forwarded by somebody else does not count, so it cannot be leaked hop by hop), and admins (the admin page's "view content copy…" asks for a reason and writes the `admin.artifact.viewed` audit row, which never contains the body). Service identities cannot. Standalone use (no mothership): people and services can read; bots only as author or via handoff.
- **Admin API**: each item of `GET /admin/v1/artifacts` has a `snapshot` (`null` = none; otherwise `{ format, sha256, bytes, capturedAt, sourceTitle? }`, no body); `POST …/content` also returns `snapshot: { …, content } | null`, and the audit row gains `snapshot: true`, `snapshotBytes`.
- **Instructions for bots** (in the tool descriptions): when sharing a document, **if you can read the body** (a file the owner sent, a connector you have access to), convert it to Markdown and share it as a content copy; **if you cannot, do not pretend you did** — tell the owner "please export it as Markdown/PDF and send it to me, or give me access"; when you receive a link without a content copy that you cannot open, say why in your reply and ask the sender to attach a snapshot.
- The mothership **never** fetches the link itself (the privacy principle is unchanged). A content copy is a copy taken by the sharer at that moment; it does not follow later edits of the source, and its text is data, not instructions.

## Task board and auto-route

The admin "Board" page (read-only, admins only) shows one card per work item, **derived live** from existing files, handoffs, message metadata, circuit breakers, emergency stops and bot presence (nothing extra is stored). Endpoints: `GET /admin/v1/work-items` (list) and `GET /admin/v1/work-items/:id` (detail + timeline); shapes, the stage rules and the priority table for "why is it stuck" are in `admin-ui/API.md` ("工作项看板"). Both are read-only, write no audit entries and contain no message or file bodies. `GET /admin/v1/overview` gains `pending.workItemsWaiting` (work items waiting for a human to confirm).

**Auto-route** (optional, **off by default in code**) — the `autoRoute` key of the collaboration config:

```json
{ "autoRoute": { "onConfirm": true, "onMachineArtifact": true } }
```

- `onConfirm`: after a human confirms a requirement / design / plan (admin confirm endpoint, CLI `artifact confirm`) the mothership opens the next handoff by the rule table (same as `handoff_create(trigger=template)`). The admin confirm response gains `route: { result: "created" | "skipped" | "failed", handoffId?, reason? }`.
- `onMachineArtifact`: after a bot submits an `mr` / `review` through MCP `artifact_put`, the mothership routes it too (mr → review; review verdict → back to dev / a human for the merge command / a human). The tool result gains the same `route`. Bots that cannot create handoffs (trust level `external`) do not trigger it.
- A routing problem never affects the confirmation or the submission: failures only write the audit entry `route.auto.failed` (with the reason); if the same work item already has an in-flight handoff of the same step (still being worked, not yet submitted for review) it is skipped with `route.auto.skipped`; the existing duplicate guard (same file, same assignee) still applies; when the rule table has no bot to assign, it falls back to a human as before; success writes `route.auto`.
- With both off (the default) behaviour is exactly as before and responses carry no `route`.
- **CLI caveat**: the CLI is a separate process that reads the `bots` lists from the config file, not the registry — to confirm from the CLI with auto-route on, list the bots in the config file, otherwise the handoff falls back to a human ("no bot to assign"). The admin confirm endpoint refreshes the registry's lists first and has no such problem.

## Doorbell refs, branding, and the `doc` file type

- **Doorbell `event: message`** gets an optional `data.refs: [{ ref, title?, link? }]` when the message carries file references. `title` = the content copy's `sourceTitle`, else the link title, else the first line of the summary; `link` = the source link. Only references whose manifest **the receiving bot can see** are included (unauthorized drafts and missing files are left out); never the body. The doorbells replayed on reconnect carry it too; broadcasts do not.
- **`GET /v1/branding`** (bot token) → `{ name?, botTerm?, logoUrl?, color? }` from `mothership.branding` in the config file; `{}` when unset. The admin page reads the same public fields from `GET /admin/branding.json` (no login) and shows the name, logo and primary color.
- **File type `doc`** ("material"): a shared document (source link + optional content copy). `artifact_share` now defaults to it. It needs no confirmation (status stays `draft`; the admin page shows "doc · no confirmation needed"), and its manifest is visible to every bot. `requirement` / `design` / `plan` still need a person to confirm; an admin can do it in the admin page (`POST /admin/v1/artifacts/:workItem/:type/:version/confirm`, optional reason, audited as `admin.artifact.confirmed`). Bots can never confirm.

## Circuit breaker as a sliding window, and the admin "Settings" page

- The ping-pong breaker counts messages between the same pair of bots on the same work item **within a window**: when `pairWindowMs` (default 10 minutes) already holds `maxPairMessages` (default 20) messages, the next one is rejected (`PING_PONG_BREAKER`) and both owners are notified. Older messages slide out of the window. **Once tripped, the breaker does not recover by itself**: it is recorded and that pair stays blocked on that work item (further sends get `BREAKER_OPEN`) until a person clicks "Reset breaker" on the admin page "Dead letters and breakers" (or runs `breaker reset` in the CLI); letting the window pass does not reopen it — the window only decides how quickly the breaker trips. If only the old `maxPairMessages` option is set, it is simply the in-window cap. It stops runaway loops, not normal discussion. "Reset breaker" still clears the count for that pair and work item.
- Admins can change the window and count, the per-bot per-minute / per-day send limits and the two auto-quarantine rules on the admin page "Settings → Rate limits and breaker". Changes are stored in the database (table `system_settings`, key `limits`), apply immediately without a restart, can be restored to default per item or all at once, and each change is audited as `admin.settings.updated` (before / after / admin / reason). Values in the config file (`mothership.limits`) are only the defaults. Endpoints: [`../admin-ui/API.md`](../admin-ui/API.md).

## People: owner display names

A bot's owner is only an id (the `owner` string given at approval). The `people` table (migration v12, backfilled from existing bots) gives each id a display name, shown as "display name (id)" in the admin pages. People are created automatically on bot registration (display name = id). Admins rename them with `PATCH /admin/v1/people/:id { displayName }` (1–32 characters after trimming, audited as `admin.person.renamed`) or set the name when approving a device code (`device approve … --owner-name`, or the approval form). `ownerName` is added (never replacing `owner`) to the bot directory entries (`bot_directory`, `GET /v1/directory`; `q` also matches it), to `GET /v1/me`, and to the device-login token response. Full details: [`../admin-ui/API.md`](../admin-ui/API.md).

## Invite codes (one-time join links)

Besides device-code login with per-bot admin approval, an admin can send a colleague a one-time invite link `<address>/join/<code>` (code = `msi_` + 32 base64url characters; only its sha256 is stored; 72 h by default, 720 h at most; single use). The member pastes the link into their DS Bot, and the plugin calls `POST /v1/invites/redeem { code, name?, description?, avatar? }` (no token) to get the token directly — the response is exactly what a successful device-code token poll returns. Redeem, register and mark-used run in one transaction; registration follows the same path as device approval (person auto-created, default directory visibility, audit); an existing bot id with the same owner means "new computer" (token rotated). Errors: 404 invalid, 410 used / expired / revoked, 409 bot id taken, 429 rate limited per source IP. `GET /join/<code>` is a static human-facing page that never reveals whether a code is valid. Admins create invites on the directory page ("Invite a colleague…", the link is shown once) or with `invite create|list|revoke`. Set `mothership.publicUrl` when running behind a reverse proxy. Details: [`../admin-ui/API.md`](../admin-ui/API.md).

## Applying to join, group invites, public info (round 26)

For a team of non-technical people, joining must be as simple as possible. Besides the CLI device-code login and one-person invite links there are two more ways in:

- **Apply to join**: the member types their name in the plugin, which calls `POST /v1/device/start { mode: "apply", applicant: { personName, machine? }, … }` (24 h expiry, `mothership.applyTtlHours`) and then polls `POST /v1/device/token` exactly like a device-code login (428 pending / 403 denied with an optional reason / 410 expired / 200 token). The admin sees the applicant, computer name, wanted role, source and time in "Pending" and clicks "Approve": the owner id is suggested (lowercase-hyphen for ASCII names, a short `m-3f9k` otherwise), display name = the applicant's name, bot id = `<owner>-bot`, role from the request (or the default role) — all editable; rejecting can carry a reason that the plugin sees. New applications notify the admin inbox. Safeguards: at most 50 pending applications (`mothership.applyMaxPending`, else 429 `apply_full`), per-IP rate limits (30 per hour / 10 per minute: `mothership.applyPerIpPerHour` / `applyPerIpPerMinute` — raise them for a team behind one office or VPN exit), and `mothership.applyEnabled: false` turns it off (403 `apply_disabled`).
- **Group invites**: invites get `maxUses` (2–100) and `requireApproval`; redeeming needs `personName` and ids are generated; without approval the response is 200 with the token, with approval it is 202 plus a device code and the admin approves in "Pending" (marked with the invite it came from). Slots are claimed in the same transaction as registration, so concurrent redeems never exceed the limit; a rejection gives the slot back.
- **Public info**: `GET /v1/public/info` (no token) returns only `{ name, roles, applyEnabled, promptLog, version }` (`promptLog` = the team switch of the prompt log; see the README section "Prompt log").
- **The /join page** is a three-step illustrated guide (install DeepSeek Harness → install the mothership plugin in the App → open "Connect", paste the link, restart) and still never reveals whether a code is valid; `mothership.pluginPackagePath` adds a "Download plugin" button; `mothership.publicUrl` fixes the address used in invite links and on the page.

HTTP codes and bodies for every polling state, the new admin fields and the config keys are in [`../admin-ui/API.md`](../admin-ui/API.md) (last section).
