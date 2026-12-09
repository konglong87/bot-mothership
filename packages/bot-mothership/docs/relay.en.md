# Bot relay: dev → review → merge → deploy to test → end-to-end test

> 0.7.0 adds a "needs a human" event stream, chat-bridge write-back, reminders and escalation, unattended auto-release, and send-back evidence / repeated-failure rules on top of this chain: see [`delivery.en.md`](delivery.en.md).

> Mothership 0.6+. **Off by default**: repositories without relay enabled behave exactly as before (`autoRoute` and `handoff_create` are unchanged).

Bots do not call each other. They hand in **artifacts**; the mothership applies a rule table and **dispatches the next leg**. Places that need a human stop at a **gate**; failures go back to dev for a limited number of rounds, then to a person.

```
mr → review ─pass→ [gate: merge] → merge ─merged→ [gate: deploy] → deploy ─ok→ test ─pass→ notify the owner "test environment accepted", done
        │ changes     (default: human)      │ conflict               (default: auto)     │ failed(build)             │ fail / human
        └───────────── back to dev ◄────────┴────────────────────────────────────────┴──────────────────────────┘
```

- **Production is never in the chain.** No rule can send a work item to production; an `env` named `prod / production / live / release / online` is rejected.
- Every artifact carries `workItem`, `repo`, `sha` (`ref = { repo, mrId, sourceSha }`; required on `mr`, `deploy`, `test`). A work item belongs to the repo of its first artifact that has a `repo`.

## Artifacts

| type | written by | content |
|---|---|---|
| `mr` | dev side | free-form; `ref` required |
| `review` | review bot | `{ mr, sourceSha, verdict: pass\|changes\|human, findings[], summary }` |
| `merge` | merge service | `{ outcome: merged\|conflict\|blocked\|rejected, reason, mr, by, targetBranch?, sourceSha?, mergedSha?, reviewRef? }` (field is `outcome`, not `verdict`) |
| `deploy` | deploy service | `{ verdict: ok\|failed, env, version, workItems[]?, pipelineUrl?, logUrl?, failureKind?: build\|infra\|unknown }` |
| `test` | test service | `{ verdict: pass\|fail\|human, env, version, sha?, summary, verified[], unverified[], steps[], links[], suspectUnrelated? }` |

All four machine-checked types must be inline JSON. `merge`, `deploy`, `test` cannot be written through a bot's MCP tools; only a service identity (REST) can.

## Rules, rounds, SHA invalidation, environment lock

See the Chinese document for the full table. In short: `review changes` → dev (`rounds.review`, default `maxReviewRounds`); `merge conflict` → dev once, then a person; `deploy failed(build)` → dev once; `test fail/human` → dev (`rounds.test`, default 3), then a person who receives the reason of every round. A new `mr` with a new sha supersedes every review/merge/deploy/test/gate/handoff of the old sha, and later results for the old sha are rejected with `STALE_SHA` (REST 409). One `env` serves one work item at a time (deploy + test); the others queue (handoff state `new`, `relay.queued`) and are released automatically. Handoffs not picked up / finished within `relay.timeoutMinutes` are reassigned (bots) or handed to a person (services).

## Gates

`GT-<workItem>-<n>`; `GET /admin/v1/gates?state=pending`; `POST /admin/v1/gates/:id/approve` (alias `confirm`); `POST /admin/v1/gates/:id/reject {reason}` (reason required, hands the work item to a person). Only people (admin tokens) can decide; a gate of a superseded sha answers 409 `stale_sha`.

## Service participants

Service tokens (`mss_…`) over REST: `service token create --name merge-bot --types merge --roles merge`. `--roles` is which handoffs the token may claim (default = `--types`). Assignee kind `service` (`id = role:<step>` until claimed). Endpoints: `GET /v1/service/handoffs?role=&state=`, `GET /v1/service/handoffs/:id`, `POST …/claim`, `POST …/transition {to, reason, artifactRefs?}`, `POST /v1/service/artifacts` (the response carries `route` for relay repos). Poll every 15 s (no SSE).

## Starting a work item through relay, failures, timeouts, labels

- A `requirement` / `design` / `plan` artifact may carry `repo` (artifact_put `repo`, service REST `repo`, CLI `--repo`). When that repository has `relay.repos.<repo>.enabled`, confirming it opens the next leg through relay even if the global `autoRoute.onConfirm` is off; any artifact of the work item that carries a repo counts. Without `repo`, or for a repo without relay, nothing changes.
- A service handoff must carry `artifactRefs` when moved to `done`; `failed` / `blocked` only need a reason (the engine hands the work item to a person right away instead of waiting for the timeout).
- The timeout sweep runs inside the 5-second maintenance loop, so timeouts (including per-repo `routedTimeoutSec`) are accurate to about 5 seconds.
- Machine artifacts (`mr`, `review`, `merge`, `deploy`, `test`) are shown as "machine artifact" (机器产物), not "draft", on the board and in the artifacts page; the stored state is still `draft`.

## Configuration

`relay.repos.<repo> = { enabled (default false), testBranch, env, gates: { merge: human|auto, deploy: auto|human }, rounds: { review?, test } }`, plus `relay.timeoutMinutes` (default 30). The admin "Relay settings" page overrides the file (stored in the database, audited as `admin.relay.update`).

## Live graph (0.6.1)

The admin has a **"Relay live"** page (sidebar group "协作", in front of "Relay settings"), and the same graph sits at the top of the work-item detail (click a board card, or a row on the live page):

- **Dots and lines**: dev → review → merge gate → merge → deploy gate → deploy → test → done; circles are steps, diamonds are gates. Grey = not reached, pulsing blue = in progress, green = passed, red = failed, amber = waiting for a human (gate pending, or handed to a person), purple = queued on the environment lock. Passed segments are solid green lines, the current segment is a flowing dashed line, the rest are grey dashed lines. Duration under each dot; hover for who, start / end time and artifact links.
- **Bounces**: a red arc from the failed step back to dev, labelled "round N / M · reason" (N = which failure of that loop, M = the limit in the repository settings, the same numbering as the notifications). At the limit the dev dot turns amber ("转人", handed to a person) and the arc turns amber. A rejected gate: the gate dot turns red and the dev dot amber.
- **Superseded runs**: a new commit on the same MR greys out the old run (folded under "earlier attempts" in the detail) and the new run continues; the bounce arcs stay, so you see how many rounds happened.
- **Pages**: "Relay live" has one swimlane per relay work item and a top strip (who holds each test environment and who is queued, gates waiting for you, hand-overs to people, bounces today); running first, accepted ones stay 24 h; click a row to open the detail. Both places **poll every 3 s, only while the page is open and visible** (other pages stay at 12 s); `prefers-reduced-motion` stops the animations.
- **API**: `GET /admin/v1/relay/live`, `relayGraph` in `GET /admin/v1/work-items/:id` (all rounds), `?only=graph` for just the graph. A derived read-only view: it reads manifests, handoffs, gates and the environment lock only; nothing new is stored, nothing is audited, no artifact content is read or returned; admin token only. Shapes: `admin-ui/API.md` ("接力实况图").

## Notifications and board

The owner (`owners[workItem]` → the person who confirmed the requirement → `defaultPerson`) gets the "test environment accepted" notice, pending-gate notices and hand-over notices in the admin inbox. The board has 7 columns: requirement / design / dev / review / merge+deploy / test / done. A relay work item is only "done" when its test passes.
