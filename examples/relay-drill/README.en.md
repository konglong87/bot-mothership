# Relay drill kit

A local rehearsal for the mothership **relay flow**. Bots never notify each other directly: each one hands its product (an *artifact*) to the mothership, and the mothership's rule table decides who gets the next step. The chain being rehearsed:

```
develop → review → [owner confirms] merge to the test branch → deploy to the test environment (can be automatic)
        → end-to-end test → passed: tell the owner, the work item is finished
                          → failed: send it back to the developer (round limit, default 3, then a person)
```

Production is never part of the chain. The drill proves the two ways through it:

* **forward** — one pass, every step takes over from the previous one;
* **send back, then forward again** — a step fails, the work goes back to the developer with the reason, the developer pushes a new commit, every earlier verdict about the old commit becomes void (`superseded`), and the chain runs forward again from review to the end.

The kit contains everything except the mothership and the three action bots (merge / deploy / test, package `packages/relay-bots`): a toy project with planted bugs, a local "Codeup", a fake pipeline, a scripted developer and reviewer, and a runner that plays scenarios A–I and writes a Markdown report.

## Prerequisites

* Node.js ≥ 22.19 (or ≥ 24), `git`, `bash`, `curl`. Nothing else for the kit itself (`pnpm install` only for its own tests).
* A running **mothership** with the relay engine, and the repository enabled in its configuration (it is **off by default**; the drill also writes these settings itself before every scenario):
  `relay.repos.toy-app = { enabled: true, testBranch: "dev-test", env: "test", gates: { merge: "human", deploy: "auto" }, rounds: { review: 3, test: 3 } }` — the repository name is the bare name `toy-app`.
* **Tokens**: one admin token (`msa_…`) and two service tokens (`mss_…`):
  * admin — opens work items, presses the owner's gates (`POST /admin/v1/gates/:id/confirm|reject`), reads everything;
  * dev — `--types plan,mr --roles dev`;
  * review — `--types review --roles review`.
  The three action bots have their own service tokens (`merge`, `deploy`, `test`, names matching their `serviceName`).
* The **action bots** running against **the same drill root** (see `packages/relay-bots/README.md` for their configuration): merge bot with repository `toy-app` and test branch `dev-test`; deploy bot running `pipeline.sh --root <root>` with the merged sha in the environment variable `RELAY_VERSION` (exit codes below); test bot with `test.envs.test = { baseUrl: "http://127.0.0.1:<env port>", versionPath: "/version" }` and its spec folder pointing at the repository checkout.
* A **browser for the test bot**: it drives `ui` steps with Playwright (`playwright-core`) and Chromium — run `npx playwright-core install chromium`, or point its `browser.executablePath` at a local Chrome / Chromium. Without a browser, `ui` steps cannot run (scenarios C and D then cannot produce a failing test).
* For scenario F to mean anything, run **two or more deploy bots** (a single deploy bot serializes by itself).

## One command

```bash
# 1) build the local world (once). The last line prints RELAY_DRILL_ROOT=<dir>; point the merge / deploy / test bots at it.
./setup.sh --env-port 18080

# 2) tokens, then run all scenarios and read the report
export RELAY_DRILL_ADMIN_TOKEN=msa_…  RELAY_DRILL_DEV_TOKEN=mss_…  RELAY_DRILL_REVIEW_TOKEN=mss_…
./run-scenarios --mothership http://127.0.0.1:8787 --root "$RELAY_DRILL_ROOT"
```

`--auto-setup` instead of `--root` creates a fresh root and removes it afterwards (only useful if the action bots read the root from `drill.json` at start-up). Clean up with `./teardown.sh --root <dir>`.

| Option | Meaning |
|---|---|
| `--only A,C` | run only these scenarios |
| `--report FILE` | where to write the Markdown report (default `./relay-drill-report.md`) |
| `--timeout SEC` | upper limit of one wait (default 90) |
| `--poll-ms N` | polling interval (default 400) |
| `--offline-timeout SEC`, `--offline-grace SEC` | scenario I: how long a routed handoff may wait, and extra patience |

Exit code: `0` all passed, `1` something failed, `2` bad usage. Tokens are only read from the environment and are never printed or written to the report.
The scripted developer and reviewer run **inside** `run-scenarios` (so every scenario can give them a script). To run one on its own: `node src/cli.ts dev-bot --mothership … --root …` or `reviewer …` (tokens `RELAY_DRILL_DEV_TOKEN` / `RELAY_DRILL_REVIEW_TOKEN`).

## What is in the kit

| Part | What it is |
|---|---|
| `toy-app/` | A tiny blood-oxygen log (one page, one JSON API, no dependencies) with **two planted bugs**: `TOY-1` — the API accepts readings outside 0..100 (a reviewer can see it in the code); `TOY-2` — the list does not refresh after Save (only an end-to-end test finds it). |
| `toy-app/relay-tests/` | The test specs for the test bot: `TOY-1.json`, `TOY-2.json`, `_smoke.json`; format in [FORMAT.md](toy-app/relay-tests/FORMAT.md). |
| `setup.sh` / `teardown.sh` | Build / remove the local world inside **one directory** (default: a new temp dir): a bare git repository playing "Codeup" (branches `main`, `dev-test`), work folders, `drill.json` / `env.sh` with paths and ports. Nothing outside it is touched; teardown only deletes a directory carrying the `.relay-drill` marker. |
| `pipeline.sh` | The fake pipeline: check out `dev-test` (or a given sha), build, restart the test environment on the local port. **It deploys the sha in `RELAY_VERSION`** (set by the deploy bot to the merged sha) even if the test branch has moved on meanwhile — a deploy script **must** deploy `RELAY_VERSION`, never the branch head; only without it does it fall back to `--ref`, then to the head of the test branch. Exit codes: `0` ok · `10` does not compile (→ `failureKind: build`) · `20` environment problem, e.g. port busy or fetch failed (→ `infra`) · `30` anything else, e.g. two runs at once (→ `unknown`). The test environment answers `GET /version` with the deployed sha. Flag files in `<root>/inject/`: `delay-sec` (slow pipeline), `infra-fail` (break the environment). `deploy/history.log` records every run (used to prove deployments never overlap). |
| Scripted **developer** | Role `dev`, on the service channel. First handoff: cut `fix/<workItem>` from `main`, edit, push, hand in an `mr`. On a send-back (a review / test / merge / deploy artifact attached) it reads the reason, pushes one more commit on the same branch (after a merge conflict it first merges the test branch in) and hands in a new `mr`. No model: from attempt `correctOnRound` on it applies the right fix, before that it only adds a comment line above the bug. |
| Scripted **reviewer** | Role `review`, on the service channel. Gives `pass` / `changes` / `human` from a script, never reads the code. |
| `run-scenarios` | Plays scenarios A–I: prepare → trigger (the admin token opens work items and plays the owner pressing the gates) → wait → assert by reading the mothership (work item card, handoffs, artifacts, gates, inbox) and the local git / test environment → report. |

Work items are named `<bug>.<scenario>.<run tag>` (e.g. `TOY-1.A.3ifku`) so repeated runs never collide; the test bot uses `TOY-1.json` for all of them (the part before the first dot).

## The nine scenarios

| | Scenario | What is asserted |
|---|---|---|
| A | Forward, one pass | Every step takes over by itself; the chain stops before the merge until the owner confirms; deployment is automatic; after the test passes the work item is finished and the owner's admin inbox (`messages[].body`) holds a "测试环境已验收" notice; exactly one round of each step; the fix is live in the test environment. |
| B | Review sends it back | Review says `changes` → a dev handoff carrying the review → new commit → the old review is `superseded` → re-review → no gate or merge was ever opened for the old commit → forward to the end. |
| C | Test sends it back | The test fails (step list, ⚠ screenshot) → a dev handoff carrying the test result → the developer's reason names the failed step → new commit → **the old review, merge, deploy and test are all `superseded`** → new review, new gate, new merge / deploy / test → finished. |
| D | Test keeps failing | The developer never gets it right: after `rounds.test` failed tests (3; then the setting is changed to 2 and it runs again) the chain stops by itself, the work item goes to a person, every round left readable steps, no extra dev round. |
| E | Old verdict, new commit | While a merge gate is waiting the developer pushes again → the old gate is no longer pending and **confirming it is refused**; the old commit is never merged; the new commit finishes the chain. |
| F | Two items reach deployment together | The pipeline is slowed to 3 s: the pipeline log and the deploy handoffs show no overlap (needs ≥ 2 deploy bots). The test environment is shared, so the first item's test may see the second item's version — the test bot must cope. |
| G | Merge conflict | A teammate pushes a conflicting change to `dev-test` → merge `outcome: conflict` with a reason, nothing pushed → dev handoff carrying the merge result → the developer merges the test branch in and pushes → forward to the end. (A second conflict → person is not covered.) |
| H | Gate settings | `merge = auto`, `deploy = human`: no merge gate, the merge happens by itself; the chain stops at the deploy gate until confirmed. Then a second work item: **rejecting** the deploy gate needs a reason and sends the work item to a person (nothing deployed, no automatic return to the developer). |
| I | Nobody answers | The reviewer stops answering and a routed handoff may wait only `routedTimeoutSec`: the mothership reroutes it or hands the work item to a person within the grace time — no deadlock. |

## Test spec format

One file per work item in the repository root: `relay-tests/<workItem>.json` (falls back to the part before the first `.`), plus an optional `relay-tests/_smoke.json` that always runs first (its failure means `fail` with `suspectUnrelated`). A spec is a list of steps; each has a required `name` and a `type`:

* `api` — `request: { method, path, json? }`, `expect: { status?, bodyContains? }` (no `status` = anything below 400);
* `ui` — `do: [ {goto}, {fill: {selector, text}}, {click}, {wait} ]`, `expect: [ {selector, text | containsText | count, timeoutMs?} ]`, retried until it holds or `timeoutMs` (default 2000) passes; a failed `ui` step carries a screenshot link.

`{{rand}}` in any string is replaced by one random token per run. The test bot compares `GET /version` (`{"sha": …}`) with the deployed version before testing. Full format with examples: [FORMAT.md](toy-app/relay-tests/FORMAT.md).

## Reading the report

`relay-drill-report.md` has a summary table (pass / fail, time) and then, per scenario:

* **steps** — ✅ / ❌ with time; the failing step carries the reason;
* **warnings** — ⚠️ things that could not be verified or look off (e.g. a failed test step without screenshot); they do not fail the scenario;
* **failure** — the first assertion that did not hold, or which wait timed out;
* **timeline** — handoffs, artifacts (with their final state, e.g. `superseded`), gates and what the simulated owner did, merged by time, with offsets from the start.

A failed run leaves its work items on the mothership: find them on the admin board by the id in the report. Handy knobs when debugging by hand: `<root>/inject/delay-sec` (seconds the pipeline sleeps), `<root>/inject/infra-fail` (pipeline exits 20), `deploy/env.log`, `deploy/history.log`.

## What the drill assumes about the mothership

Everything the plan does not spell out is in one file, `src/mothership.ts`, so a change on the mothership side is a one-place fix:

* a work item is opened the existing way: the dev token puts a `plan`, the admin confirms it (rule `plan-confirmed → dev`);
* `GET /admin/v1/gates?workItem=&state=` → `{ gates: [{ id, workItem, kind: merge | deploy, state, sha }] }` (ids `GT-<workItem>-<n>`); `confirm` / `reject` as in the plan (reject needs a reason);
* `GET` / `PUT /admin/v1/relay/repos/:repo` takes the whole settings object, including — for scenario I only — `routedTimeoutSec`;
* handoffs come from `GET /admin/v1/handoffs?workItem=` with `assignee.role` and `history[]`; "to a person" means a handoff whose `assignee.kind` is `person`;
* a service participant moves a claimed handoff straight to `done` / `failed` with the artifact reference;
* the merge artifact uses `outcome` (merged | conflict | blocked), not `verdict`; the review artifact is the mothership's existing format `{ mr, sourceSha, verdict, findings[], summary }` with a ref whose `mrId` / `sourceSha` match the content;
* the gate list also holds records of gates the mothership released by itself (`auto: true`, state `confirmed`); the drill treats only the others as the owner's gates (it presses nothing on an `auto` record and does not count it as "a gate appeared");
* the order of `artifactRefs` is not relied on — the scripted developer finds the conclusion that sent the work back (review / merge / deploy / test) by its **type**; the real mothership sends `[mr, conclusion]`;
* at the end of a run the relay settings of the repository are put back to what they were before (scenarios change gates, rounds and `routedTimeoutSec`);
* the owner's inbox is read with `GET /admin/v1/inbox` → `messages[]` (`workItem`, `body`);
* "round limit N" means the chain stops **at** the N-th failure (N failed tests → a person), the way the existing review loop counts.

## Tests

```bash
pnpm install && pnpm test && pnpm typecheck     # about 3 minutes
```

The scenarios run against a small in-process fake mothership (`tests/fakes/`, the rule table of the plan) with stand-ins for the merge / deploy / test bots (real git, the real fake pipeline, specs run in a simulated browser DOM). `tests/catches-misbehaviour.spec.ts` proves the scenarios **fail** when the mothership does not void old verdicts, accepts a stale gate, has no environment lock, ignores the gate settings or never times out. Further tests cover the setup / teardown safety, every pipeline exit code, that each spec fails only on its own bug, the fix book, the scripted bots and the command line.
Only `127.0.0.1` and example domains are used; no external service is contacted.
