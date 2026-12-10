# 0.7.0: one board, a "needs a human" event stream, and write-back

[中文](delivery.zh.md) · English

0.7.0 lets **other systems** (an auto-fix service, a requirement bot, a new team's bots) report work items and milestones to the mothership board; turns everything that **needs a person** (a gate waiting, a hand-over to a human, a failed test, "ready to schedule the release"...) into an event stream a chat bridge (for example a DingTalk bridge) can pull; lets the person answer in chat to write back; and adds reminders, escalation, a morning digest and "unattended" rules. The mothership stores metadata only, never bodies. No 0.6.6 endpoint, field or error code changed.

> Paths are under the mothership address. Auth: `Authorization: Bearer <service token>` (`mss_...`). JSON, UTC times. Errors are `{ "error", "code", "message" }`.

## Token capabilities

| Capability | What it can do |
|---|---|
| `report` | report work items and milestones (only the ones it reported), upload attachments, send heartbeats, appeal its own work items |
| `bridge` | read the event stream and the "waiting on person X" list, perform write-back actions. It can **not** write artifacts, take hand-offs or report (for the chat bridge, least privilege) |

```bash
bot-mothership service token create --name auto-fix --report --token-file /path/to/token   # the token is not printed
bot-mothership service token create --name dingtalk-bridge --bridge --token-file /path/to/token
bot-mothership service token caps --name auto-fix --add report      # add a capability to an existing token; the token itself does not change
```

**Token commands (0.7.3)**: `--token-file` first checks that the directory is writable and the file does not exist, then creates; if it cannot be written nothing is created (it used to leave a record whose token value was lost). `service token rotate --name <name> [--token-file <file>]` replaces the token under the same name (the old token stops working at once; types / roles / capabilities unchanged; if the file cannot be written the old token stays valid). A revoked name cannot be reused (`ALREADY_EXISTS`); create under a new name. Inside a container, write the token file to a directory the container user (`node`) can write (for example `/tmp`) and `docker cp` it out.

**Collab commands on the command line (0.7.3)**: `artifact put` of `mr / review / merge / deploy / test`, or writing / confirming a file of a relay-enabled repository, is refused by default (`USE_REST`): the command line has its own collab instance without the mothership runtime (assignee choice from the registry, relay settings changed in the admin page, the event stream, the inbox), so it would route by the static config and may assign to a service nobody runs. The proper way is a service token on `POST /v1/service/artifacts`; add `--local` only for local rehearsal when you accept that. **Note: `artifact confirm` is now refused for relay-enabled repositories too** — it used to be the only way for a person to confirm from the command line; use the confirm button in the admin "Shared space" / "Board" pages instead (the admin page runs on the mothership runtime). Repositories without relay can still be confirmed from the command line.

`GET /v1/service/info` returns `{ mothership, contract: 1, caps, features }`. A 0.6.6 mothership has no such endpoint (404): clients treat that as "old version" and quietly stop reporting.

## Reporting (`report`)

`PUT /v1/service/work-items/:id` creates a work item or patches it (only the given fields change; always 200): `title` (required on create), `kind` (`bug` / `requirement`, locked after creation), `source` (`auto-fix` / `wish` / `team`, locked), `project`, `repo`, `owner`, `externalId`, `externalUrl`, `adminUrl`, `links` (≤ 5, https). Unknown fields, over-long values and non-https links are rejected with 400: **bodies are never accepted**. The first reporting service owns the item; another service touching it gets 403 `NOT_OWNER`.

`POST /v1/service/work-items/:id/status` takes `{ stage, state, note?, at?, round?, item? }`.

- `stage`: `intake`, `clarify`, `locate`, `confirm`, `dev`, `verify`, `mr`, `done`, `dropped`.
- `state`: `in_progress`, `waiting_human`, `done`, `failed`. `done` / `dropped` only go with `state: done`.
- Idempotent on `(work item, stage, state, round)`: a repeat is recorded once (`recorded: false, duplicate: true`) and its `note` never overwrites the first. Passing `item` creates the work item and reports the milestone in one call.
- If the work item has artifacts or hand-offs, they decide the column and status, and reports only appear in the timeline (never moving a card backwards). With no artifacts or hand-offs the latest reported milestone decides. In a relay repository `done` only means "the source system is finished"; the item is complete when the end-to-end test passes.
- 120 calls per token per minute (429 with `retry-after`); at most 200 milestones per work item.

## Event stream and write-back (`bridge`)

`GET /v1/service/relay-events?after=<cursor>&limit=50&types=a,b`: `after=0` starts from the beginning, `after=latest` only new events, then pass the `next` of the last response. Events have a stable id (`EV-<n>`) so the bridge de-duplicates by id; they are kept for 30 days (too old a cursor → 410 `CURSOR_EXPIRED`). Each event carries the repository, work item, title, owner / backup / repository lead, `recipients` (who to contact now), an admin link, the MR, a one-line `text`, `detail`, and the `actions` a person can take on it.

Event types: `ask.pending` (a hosted bot used `ask` on a person, e.g. the test-case assistant asking the owner to confirm test steps; `detail`: `askId`, `from`, `question` ≤ 1000 characters, `to`, `deadline`; action `answer`), `gate.pending`, `gate.decided`, `gate.auto_released` (unattended auto-release, told after the fact), `gate.superseded` (with the reason), `human.required` (with per-round reasons), `handoff.timeout`, `rounds.exceeded`, `repeat.failure`, `merge.conflict`, `deploy.failed`, `test.failed`, `test.passed` (**verified on the test environment, ready to schedule the release**), `appeal.pending`, `appeal.decided`, `rework.sent`, `evidence.missing`, `reminder`, `escalation`, `live.marked`, `digest.morning`, `service.offline`, `service.recovered`.

`GET /v1/service/relay-pending?person=<person>` lists what is waiting on that person.

`POST /v1/service/relay-actions`:

```json
{ "action": "confirm", "target": { "gate": "GT-BUG-3308-1" }, "reason": "...",
  "onBehalfOf": { "channel": "dingtalk", "actor": "<DingTalk user id>", "person": "alice" },
  "idempotencyKey": "<the bridge's message id>" }
```

| action | meaning |
|---|---|
| `confirm` | confirm a gate |
| `reject` | reject a gate, **a reason is required**; `then: rework` (the bridge default; the reason becomes the evidence sent back to development) or `human` |
| `retry` | redo a step that was handed to a human (`merge` / `deploy` / `test` / `review`) for the same commit, without adding a round |
| `appeal` | "not a bug / the test is wrong": rework pauses and the test owner rules; a development bot may never change the test itself |
| `appeal_rule` | rule: `test_stands` / `test_voided` / `not_a_bug`, a reason is required |
| `mark_live` | after a person has released, mark "live" (only after the test environment verified it) |
| `answer` | answer a bot's question: `target: { ask }`, `text` required; only the person asked may answer (`NOT_PERMITTED`); it reuses the existing answer logic so the asking bot receives the reply as usual; answering twice is 409 `ALREADY_ANSWERED`, an expired ask 409 `ASK_EXPIRED`. Reminders follow 7.6 (only the person asked, no escalation) |
| `presence` | turn your own "unattended" switch on / off: `{ "unattended": true }` |

The mothership decides permission from the repository's owner / backup / lead (403 `NOT_PERMITTED`); stale gates are refused with a reason (409 `GATE_SUPERSEDED` / `GATE_NOT_PENDING` / `NOT_AWAITING`); the same `idempotencyKey` returns the first result (`replayed: true`); every action is audited as `relay.action` and the gate records `decidedVia`. The bridge only turns a verified chat user into a mothership person; it **never confirms on its own when nobody replies**.

## Send-back, evidence, rounds

- When a test or review fails, the mothership opens a `dev` hand-off for the original developer (a service author gets it directly; it takes it with the existing `GET /v1/service/handoffs`, `claim`, `transition`).
- The `dev` hand-off carries `relay.evidence`: a failed test = `loop: test` with `failedSteps` (name, description, screenshot / log attachment ids), the round and the limit; a review asking for changes = `loop: review` with `findings`; a human reject or a merge conflict = `loop: human` with `humanReason`. The source system can rework from it as soon as it takes the hand-off.
- A send-back needs evidence: test = a failed step with a description plus a screenshot or log link; review = at least one `must` finding with text; a human reject = a reason. Without evidence it goes back to the tester / reviewer (`evidence.missing`); a second time without evidence → handed to a human.
- Round limits default to 3 (`rounds.review`, `rounds.test`, per repository). **The same failure twice in a row** stops the loop and hands the item to a human (`repeat.failure`). Fingerprint: test = first failed step name + first 80 characters of its description; review = all `must` findings.

## People, reminders, escalation, quiet hours, unattended

Add three blocks per repository in the relay settings (`PATCH /admin/v1/settings/relay`):

```json
{ "people": { "merge": { "owner": "a", "backup": "b" }, "test": { "owner": "a" }, "release": { "owner": "a" }, "lead": "c" },
  "reminders": { "firstAfterMin": 30, "repeatEveryMin": 60, "maxPerLevel": 3, "escalateAfterMin": 120 },
  "unattended": { "autoRelease": true } }
```

A repository without `people` behaves exactly as in 0.6.6 (everything goes to the same responsible person). Escalation order: owner → backup → repository lead; if the lead level is also ignored the item is marked stuck and summarised every morning. A person whose "unattended" is on (the `presence` action, or `PATCH /admin/v1/settings/relay-global`) is not waited for: events go straight to the backup.

**Global lead** `relay.global.lead` (the `lead` key of `PATCH /admin/v1/settings/relay-global`, `null` = back to the default; unset = `defaultPerson` from the config): the recipient of `service.offline` / `service.recovered` and the last level for repositories without `people`. A repository that has `people` uses those.

Quiet hours (default 22:00 → 08:00 Asia/Shanghai, the `quiet` key of `PATCH /admin/v1/settings/relay-global`) keep non-urgent events out of the stream and send one `digest.morning` in the morning. Urgent ones are always sent: `rounds.exceeded`, `repeat.failure`, an `escalation` to the repository lead, an infrastructure deploy failure, `service.offline`, nobody to dispatch to / over budget.

**Unattended auto-release of the merge gate** (test branch only): when the owner is unattended it is released only if every condition holds: the review `pass` came from another bot / service (not the MR author, not the owner), no merge conflict, review and test rounds below their limits, no "same failure twice", no appeal pending, and the target is not a protected branch. A `gate.auto_released` event is sent afterwards. If any condition fails the backup is contacted instead (`detail.conditionsFailed` names what failed).

## Review gate discovery

`GET /v1/service/review-pending` (the token's `types` must include `review`) returns `{ items: [{ workItem, project, repo, mrRef, sourceSha, handoffId, opinionRef }] }`: work items whose current commit has a review hand-off but no `review` verdict yet (at most 100, no bodies). `opinionRef` is the latest `doc` (the reviewer's opinion), possibly `null`. The review gate uses it to discover work items and still checks them by its own rules before writing a `review`; an old mothership answers 404 and the gate falls back to a hand-written list.

## Service heartbeat

`POST /v1/service/heartbeat` with `{ instance, role, version, state: ok|degraded|draining, startedAt, repos?, note?, stats? }`, every 30 s; the answer is `{ nextInSec: 30, staleAfterSec: 90 }`. The mothership keeps only the latest beat per (service, instance), in memory (the next beat fills it in after a restart). After a restart an instance that has not beaten yet is **not** treated as offline; only one that beat and then stopped is. The admin "Services" page (`GET /admin/v1/services/health`) lists one row per instance, offline in red on top; an instance offline for more than 5 minutes raises an urgent `service.offline`. Heartbeats must not carry tokens or credentials.

## Test screenshots

`POST /v1/service/attachments?workItem=<id>&name=<file>` with the raw image bytes as the body; `content-type` must be `image/png`, `image/jpeg` or `image/webp` (no SVG; the real type is checked against the file header). The token needs `report` or the right to write `test` artifacts. At most 2 MiB each, 40 files / 40 MiB per work item, 2 GiB total by default. The answer is `{ id: "att_..." }`; the same image in the same work item gets the same id. Put `att:<id>` into `steps[].screenshot` (a string) or `links[]` (a string or a `{ url }` object, both are accepted) of the test artifact: the mothership checks that it exists and belongs to that work item. Read: `GET /v1/service/attachments/:id` (the reporting service, the uploader, `bridge`, or a service currently holding a hand-off for that work item), admin `GET /admin/v1/attachments/:id` (in the work item detail the admin page has a "view" button: it fetches the image with the admin token in a header and shows it inline, never in the URL); the mothership itself never pushes screenshots out, and the chat bridge sends them only privately to the `recipients` of that event; responses carry `nosniff` and `content-security-policy: sandbox`. Files live in the data directory under `attachments/` (0600, not in the database) and are kept for 90 days.

## Board

Nine columns: Intake → Requirement → Design → Dev → Review → Merge & deploy → Test → Done → Live. Cards show a source tag, the external id / link and the repository; filters: source / repository / type / "waiting on me"; the Done and Live columns are collapsed by default, and items finished more than 7 days ago are not returned unless `?finished=1` (`?finished=0` drops all finished ones); the detail timeline includes reported milestones, and a card in the Done column has a "mark live" button in its detail. Query: `GET /admin/v1/work-items?source=&repo=&kind=&waiting=<person>&finished=`.
