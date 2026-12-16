# relay-bots (English)

**中文：[README.md](README.md)**

Three **service bots** for the mothership relay flow: the **merge bot**, the **deploy bot** and the **test bot**. They are not chat bots and do not use a model to decide anything: they take a hand-off the mothership routes to them, do one deterministic job, and hand an **artifact** back; the mothership's rule table decides the next step.

```
dev → review → [human confirms] → merge bot → deploy bot → test bot → pass: notify the owner, done
                                   merge        deploy       test       fail: the mothership sends it back to dev
```

- Bots never notify each other. Each one only does: take a hand-off → work → put an artifact → advance the hand-off.
- **Production is never part of the flow.** The merge bot never merges into `main` / `master` / a release branch; the deploy and test bots refuse environment names that look like production.
- One process plays one role (`role`) and handles one hand-off at a time.
- Phase one uses "local bare repository / local script / browser automation" adapters, so the whole chain can be rehearsed on one machine (see [Local rehearsal](#local-rehearsal)). It can also talk to Alibaba Cloud Yunxiao: Codeup (merge) and Flow (deploy), see [Connecting Codeup](#connecting-codeup--codeup-flow).

Contents: [What the three bots do](#what-the-three-bots-do) · [Quick start](#quick-start) · [Issuing service tokens](#issuing-service-tokens) · [Configuration reference](#configuration-reference) · [Merge bot](#merge-bot) · [Deploy bot](#deploy-bot) · [Test bot and test spec](#test-bot-and-test-spec) · [Safety rules](#safety-rules-at-a-glance) · [Local rehearsal](#local-rehearsal) · [Connecting Codeup / Flow](#connecting-codeup--codeup-flow) · [Framework](#framework-all-roles) · [Assumptions about the mothership API](#assumptions-about-the-mothership-api) · [Development](#development) · [Known limits](#known-limits)

## What the three bots do

| Bot | role | On a hand-off | Artifact it puts |
|---|---|---|---|
| Merge | `merge` | checks "the review of the current commit is pass and the source branch has not moved", merges the source commit into the **test branch** and pushes | `merge`: `merged` / `conflict` / `blocked` |
| Deploy | `deploy` | checks the merge result, takes the environment lock, triggers the pipeline and waits | `deploy`: `ok` / `failed` (`failureKind`: `build` / `infra` / `unknown`) |
| Test | `test` | checks the deploy result and the environment version, runs api / browser steps from the test spec against the test environment | `test`: `pass` / `fail` / `human`, per-step results, failure screenshot links |

"Ask a human before merging" and "deploy automatically or not" are gate settings in the mothership, not the bots' business; each bot only re-checks, **at its own step**, that its input is still current (by commit sha).

## Quick start

Node ≥ 22.19. In the repo it runs the TypeScript under `src/`, no build needed:

```bash
pnpm install
export RELAY_BOT_TOKEN="$(cat ./merge.token)"      # service token (starts with mss_); never put it in the config file
node bin/relay-bot check --config ./relay-bot.json  # check the config and the token format only, no mothership needed
node bin/relay-bot once  --config ./relay-bot.json  # one round (at most one hand-off), then exit — for rehearsal scripts
node bin/relay-bot run   --config ./relay-bot.json  # run continuously (Ctrl-C / SIGTERM exits cleanly)
```

Start one process per role, each with its own config and token. Token sources: the `RELAY_BOT_TOKEN` environment variable, or `mothership.tokenFile` in the config (one line). **A `token` key in the config file is rejected outright; the token is replaced by `***` in logs, in error messages, and in failure reasons sent to the mothership.** Logs are one JSON object per line on stderr.

## Issuing service tokens

A service token (starts with `mss_`) is issued by the mothership administrator, **scoped by artifact type and by the hand-off role it may take**; it works only on `/v1/service/*`. One token per bot; the token name is `serviceName` in the config:

```bash
bot-mothership service token create --name relay-merge  --types merge  --roles merge  --token-file ./merge.token
bot-mothership service token create --name relay-deploy --types deploy --roles deploy --token-file ./deploy.token
bot-mothership service token create --name relay-test   --types test   --roles test   --token-file ./test.token
```

`--types` are the artifact types it may write, `--roles` the hand-offs it may take (defaults to `--types`). A repository that takes part in the relay also needs `relay.repos.<repo>.enabled = true` in the mothership (off by default; repositories without it follow the existing rules unchanged) and its test branch, environment, gates and round limits — those live in the mothership admin "relay settings", not in the bot config.

## Configuration reference

One JSON file; `role` decides which section is read. Paths may be relative (to the directory of the config file).

| Key | Default | Meaning |
|---|---|---|
| `mothership.url` | required | mothership address |
| `mothership.tokenFile` | — | token file; the `RELAY_BOT_TOKEN` environment variable wins |
| `role` | required | `merge` / `deploy` / `test`; the matching section must exist |
| `serviceName` | `relay-merge` | this service's name in the mothership (the token name); written into merge artifacts as `by` (only the merge bot uses it) |
| `pollMs` | `15000` | how often to look for work when there is no doorbell (ms) |
| `push` | `false` | `true` also opens the doorbell (SSE) and fetches immediately when it rings; polling continues if the stream drops |
| `timeoutMs` | `600000` | timeout per hand-off (ms) |
| `retryBudgetMs` | `300000` | how long putting artifacts / advancing a hand-off keeps retrying while the mothership is unreachable (connection errors, timeouts, 5xx), in ms, exponential backoff capped at 30 s per wait |
| `stateDir` | `.relay-bot` | lock files, deploy logs, test screenshots |
| `merge.repos.<repo>.path` / `.url` | one of them (neither once `merge.codeup` is set) | local bare repository path / remote git address (plain-git merge) |
| `merge.repos.<repo>.testBranch` | required | test branch; **must not be a protected branch**, otherwise the config is rejected |
| `merge.repos.<repo>.repositoryId` / `.projectId` | — | only when connecting Codeup, see [Connecting Codeup](#connecting-codeup--codeup-flow) |
| `merge.codeup` | — | when present, merge through Codeup instead of a local bare repository |
| `merge.protectedBranches` | `[]` | protected branches **added** to the built-in list (`*` / `**` globs) |
| `merge.committer` | `relay-bot <relay-bot@example.invalid>` | identity of the merge commit |
| `deploy.repos.<repo>.env` | required | environment this repository deploys to (must not look like production) |
| `deploy.envs.<env>.command` | one of `command` / `flow` | deploy command: array = executed directly (recommended), string = `sh -c` |
| `deploy.envs.<env>.flow` / `deploy.codeup` | one of `command` / `flow` | deploy through a Flow pipeline, see [Connecting Codeup](#connecting-codeup--codeup-flow) |
| `deploy.envs.<env>.cwd` / `.env` | — | working directory / extra environment variables (no plain-text secrets here) |
| `deploy.envs.<env>.timeoutMs` | `900000` | script timeout; a timeout counts as `infra` |
| `deploy.envs.<env>.buildExitCodes` / `.infraExitCodes` | `[10]` / `[20]` | exit codes decided directly as `build` / `infra` |
| `deploy.envs.<env>.buildPattern` / `.infraPattern` | see below | decide by output text when the exit code did not match |
| `deploy.envs.<env>.pipelineUrl` | — | pipeline page link put into the `deploy` artifact |
| `deploy.lockWaitMs` | `600000` | longest wait for the environment lock |
| `test.repos.<repo>.env` | required | environment this repository is tested in (must not look like production) |
| `test.repos.<repo>.specRoot` | — | directory holding `relay-tests/` (a checkout of the project under test) |
| `test.envs.<env>.baseUrl` | required | test environment URL |
| `test.envs.<env>.versionPath` | — | e.g. `"/version"`; when set, the version the environment runs is checked first |
| `test.stepTimeoutMs` | `10000` | timeout of an api step |
| `test.artifactsDir` | `<stateDir>/artifacts` | where screenshots are stored |
| `test.publicBaseUrl` | — | prefix of screenshot links; otherwise `file://` links |
| `test.browser.headless` / `.executablePath` | `true` / — | browser mode / use a local Chrome or Chromium |

The keys of `repos` must equal the `repo` in the MR artifact: a hosted repository path such as `group/example-app` in real use, a bare repository name in rehearsals. **Environment names that look like production** (starting with `prod`, `production`, `online`, `live`, `release`, `main`, `master`, or containing a segment like `-prod-`) are rejected in the config.

## Merge bot

role `merge`. On a hand-off:

1. read the latest `mr` (`repo`, `sourceBranch`, `sha`) and `review`;
2. check (if any check fails the bot puts `blocked` and leaves the repository alone): the repository has a test branch configured that is **not a protected branch**; the `mr` the hand-off refers to is not outdated; **the review for the current sha is `pass`** (the review's sha must equal the current mr's sha — an old verdict is always refused); the source branch head **is** the reviewed sha (commits pushed after the review are refused too);
3. merge the source commit into the test branch through `GitHost` and push (`--no-ff`; nothing is merged twice if the commit is already there; if the push is rejected it re-fetches and merges once more);
4. put a `merge` artifact (plan §9.5, the mothership's existing format, **no `verdict`**):

   `{ outcome: merged|conflict|blocked, reason, mr, by, targetBranch, sourceSha, mergedSha?, reviewRef?, code? }`

   - `merged`: carries `mergedSha` (the commit after merging);
   - `conflict`: `reason` lists the conflicting files, the test branch is left untouched;
   - `blocked`: `reason` says why, `code` is the machine-readable cause (`STALE_SHA`, `REVIEW_NOT_PASS`, `NO_REVIEW`, `PROTECTED_BRANCH`, `SOURCE_MOVED`, `SOURCE_BRANCH_MISSING`, `STALE_HANDOFF`, `BRANCH_MISMATCH`, `HOST_REFUSED`, `BOT_ERROR` …);
   - `reviewRef` points at the review artifact relied on; `by` is `serviceName`.

**Never merges into a protected branch.** Built-in list: `main`, `master`, `trunk`, `prod`, `production`, `stable`, `release`, `release/**`, `releases/**`, `hotfix/**`, `online`, `live`; `protectedBranches` in the config can only **add** to it. A test branch with such a name makes `check` / startup fail; even if that were bypassed, the role and `LocalGitHost` each refuse once more.

```json
{
  "mothership": { "url": "http://mothership.example.com:18700", "tokenFile": "./merge.token" },
  "role": "merge",
  "serviceName": "relay-merge",
  "merge": {
    "repos": { "Team/toy-app": { "path": "/srv/git/toy-app.git", "testBranch": "dev-test" } },
    "protectedBranches": ["staging"]
  }
}
```

`LocalGitHost` merges in a throw-away clone and deletes it; the bare repository is only ever pushed to.

## Deploy bot

role `deploy`. On a hand-off: read `mr` and the `merge` artifact, check that `merge.outcome` is `merged` and its `sourceSha` is the current mr sha → take the **environment lock** → trigger the pipeline through `Pipeline` and wait → put a `deploy` artifact:

- `ok`: `{ verdict, env, version(=mergedSha), workItems, pipelineUrl?, logUrl?, workItem, repo, sha }`;
- `failed`: plus `failureKind` and `reason`: `build` (this change does not compile — the mothership sends it back to dev) / `infra` (environment problem — goes to a human) / `unknown` (goes to a human).

**One deployment per environment at a time**: a lock file in the state directory (holds the pid; taken over if the holder process is gone), exclusive within one process and across processes; waiting too long is reported as `infra`. The mothership has its own environment lock; this is the local second line.

### `ScriptPipeline` and the exit-code convention (phase one)

It runs **one local command** from the config and passes context through environment variables: `RELAY_ENV`, `RELAY_VERSION` (= the merged commit), `RELAY_WORK_ITEMS` (comma separated); `{version}`, `{env}` and `{workItems}` in the command are replaced by the same values (per argument for an array command).

> **The pipeline script must deploy the commit named by `RELAY_VERSION` (`{version}`), never the branch head.** After the merge bot is done, someone else may have pushed the test branch further; deploying the head would make "the version that was tested" differ from "the version that was deployed". The test bot refuses a wrong version when `versionPath` is set, but the script should deploy the right one from the start.

Only these three values reach the command, and the deploy bot validates them first: the version must be 7–64 hex characters and the work item id only letters, digits and `. _ -`; otherwise the command is not run. Rules:

| Outcome | Verdict |
|---|---|
| exit code `0` | success (`ok`) |
| exit code `10` (`buildExitCodes`) | `failed` / `build` |
| exit code `20` (`infraExitCodes`) | `failed` / `infra` |
| other exit code, output matches `buildPattern` (default includes `error TS\d+`, `SyntaxError`, `compilation failed`, `build failed`, `BUILD FAILURE`, `Module not found`) | `failed` / `build` |
| other exit code, output matches `infraPattern` (default includes `ECONNREFUSED`, `ETIMEDOUT`, `EAI_AGAIN`, `ENOSPC`, `EADDRINUSE`, `no space left`, `connection refused/reset/timed out`, `Could not resolve host`, `permission denied`) | `failed` / `infra` |
| anything else | `failed` / `unknown` (the rehearsal script uses `30`) |
| timeout (`timeoutMs`, 15 min by default) | the whole process group is killed, `failed` / `infra` |

The full output goes to a log file (`<stateDir>/logs/`); `logUrl` is a `file://` link.

```json
{
  "mothership": { "url": "http://mothership.example.com:18700", "tokenFile": "./deploy.token" },
  "role": "deploy",
  "serviceName": "relay-deploy",
  "deploy": {
    "repos": { "Team/toy-app": { "env": "test" } },
    "envs": { "test": { "command": ["./scripts/deploy-test.sh", "--ref", "{version}"], "cwd": "/srv/toy-app", "timeoutMs": 900000 } }
  }
}
```

## Test bot and test spec

role `test`. On a hand-off: read `mr` and the `deploy` artifact (it must be `ok`, refer to the current mr sha, and the environment must match the config — otherwise the verdict is `human`) → (if `versionPath` is configured) check the version the environment runs → pick a test spec → run the steps against the test environment → put a `test` artifact:

`{ verdict: pass|fail|human, env, version, sha, summary, verified[], unverified[], steps[{name, ok, detail?, screenshot?}], links[], suspectUnrelated?, workItem, repo }`

- **All steps pass** = `pass`; a step fails = `fail` (stops there, the remaining steps go to `unverified`);
- a failing **browser step** gets a full-page screenshot saved as a file; `screenshot` and `links[]` hold its link — `file://` by default, `https://…/<workItem>/<file>.png` when `publicBaseUrl` is set; api steps have no screenshot;
- a failing step from `_smoke.json` → `fail` with `suspectUnrelated: true` (may not be caused by this change; the mothership still treats it as a failed test);
- **needs a human = `human`**: the test environment is unreachable (connection refused / DNS failure…), wrong version, the deploy artifact is wrong or outdated, the spec file is broken, the browser cannot start, the bot timed out.

### Test spec

Specs live under `relay-tests/` in the **root of the repository under test**:

- `relay-tests/<workItem>.json`; if missing, the part of the work item id before the first `.` (`TOY-1.a.k3f9` uses `TOY-1.json`);
- `relay-tests/_smoke.json` (optional) **runs first** every time;
- with neither, the bot asks the `StepWriter` extension point (no model in phase one), and finally falls back to the built-in smoke test (`GET /`, status < 400).

There are two step types: `api` (one HTTP request against the environment base URL, checking the status code and text in the body) and `ui` (a browser scenario: `do` actions `goto` / `fill` / `click` / `wait`, `expect` with `selector` + `text` / `containsText` / `count`, each auto-waiting up to `timeoutMs`, 2000 ms by default). `{{rand}}` in any string is replaced by one random token per run. **The full format, fields and examples are in [`examples/relay-drill/toy-app/relay-tests/FORMAT.md`](../../examples/relay-drill/toy-app/relay-tests/FORMAT.md)** (the same directory has three examples: `TOY-1.json`, `TOY-2.json`, `_smoke.json`).

The browser starts only if the spec has `ui` steps; see [Installing the browser](#installing-the-browser-test-bot) below.

### Installing the browser (test bot)

This package depends on `playwright-core` (version pinned in `package.json`), which ships the driver but **not the browser**. Install the Chromium that matches it, from this package's directory:

```bash
pnpm exec playwright-core install chromium    # installs exactly the build the pinned version needs (on a Linux server with missing system libraries add --with-deps, needs root)
```

The browser goes to Playwright's cache directory (macOS `~/Library/Caches/ms-playwright`, Linux `~/.cache/ms-playwright`; change it with the `PLAYWRIGHT_BROWSERS_PATH` environment variable). Do not use an unversioned `npx playwright-core install`: it may fetch a different version.

**If a browser is already installed** (a local Chrome / Chromium, or one installed some other way): set `test.browser.executablePath` in the config to the executable and there is nothing to install; a browser far from the driver's version may be incompatible, so installing the matching build with the command above is preferred. When the browser cannot start the test bot puts `human` ("browser failed to start"), not a failed test.

**Version check**: when `test.envs.<env>.versionPath` is set (e.g. `"/version"`), the bot `GET`s it first; the returned `{"sha": …}` must equal the `deploy` artifact's `version`; a mismatch (wrong version deployed / overwritten by someone else) or an unreadable answer → `human`, no step is run.

```json
{
  "mothership": { "url": "http://mothership.example.com:18700", "tokenFile": "./test.token" },
  "role": "test",
  "serviceName": "relay-test",
  "test": {
    "repos": { "Team/toy-app": { "env": "test", "specRoot": "/srv/checkouts/toy-app" } },
    "envs": { "test": { "baseUrl": "http://test.example.com", "versionPath": "/version" } },
    "publicBaseUrl": "https://shots.example.com/relay",
    "browser": { "headless": true }
  }
}
```

## Review gate (`relay-bot gate`)

The mothership lets only a trusted **service** write "is this MR approved" (see `review-service.en.md` of `bot-mothership`). The reviewer bot cannot write `review` itself; it writes its opinion as a `doc`, and the gate checks it and writes `review` with a service token. The gate is deterministic code, asks no model, and **posts no MR comment and sends no notice** (shadow mode).

```
reviewer bot ── artifact_put(type=doc, format=json) ──►  mothership  ◄── gate (looks at the watched work items every 15 s)
                                                                       └─ checks pass → POST /v1/service/artifacts type=review → relay opens the merge gate
```

**The reviewer's opinion** (doc, JSON, inline):

```json
{ "kind": "review-opinion", "mr": "!42", "sourceSha": "<current head of the MR>", "verdict": "pass|changes|human",
  "findings": [ { "level": "must|suggest", "file": "src/a.go", "line": 12, "text": "…" } ], "summary": "…" }
```

**For each work item and round the gate**: reads the latest `mr` (must carry a ref) → the latest `doc` → its author must be a bot in `reviewers` (the author the mothership recorded, never the opinion's own claim) → format (verdict, at most 50 findings, text at most 2000 characters, extra fields dropped) → `sourceSha` must be the current mr's commit (an opinion on an older commit is not written) and the `mr` number must match → "pass" with a "must" finding is written as "human" → writes only when the current commit has no review yet. A malformed opinion from the reviewer is written as a "human" review so the relay hands the item to a person instead of waiting for a timeout. A mothership that is down does not count as handled (tried again next round); a 400 / 409 refusal of the same opinion is not retried.

```bash
bot-mothership service token create --name review-gate --types review --token-file ./review-gate.token   # token file mode 0600
# in the mothership config: { "serviceWriters": { "review": ["review-gate"] } } (restart the mothership after changing it)
relay-bot gate check --config gate.json     # config and token shape only
relay-bot gate once  --config gate.json     # one round, prints each work item's result
relay-bot gate run   --config gate.json     # keep running
```

```json
{ "mothership": { "url": "https://mothership.example", "tokenFile": "review-gate.token" }, "project": "demo",
  "reviewers": ["bb01-reviewer-hosted"], "workItems": [], "workItemsFile": "watch.txt", "pollMs": 15000 }
```

- `workItemsFile`: one work item per line (`#` starts a comment), **re-read every round**, so adding one needs no restart. This manual list is now only a supplement: since 0.7.0 the mothership has the read-only `GET /v1/service/review-pending` (the token's types must include `review`), and the gate asks it every round for work items whose current commit has a review hand-off but no review artifact yet, merged with the manual list (`discover`, default on; an old mothership answers 404 and the gate falls back to the manual list, retrying every 5 minutes). The endpoint only discovers: who wrote the opinion, whether the commit matches and whether the format is valid are still checked by the rules above.
- Token: env `RELAY_BOT_TOKEN` or `tokenFile` (mode must be 0600); a `token` key in the config is refused; the log wipes the token.
- One review per work item and commit; to review again the developer submits a new mr (new commit).
- It needs only the right to write `review`: the token cannot write any other type.

## Safety rules at a glance

- The merge bot never merges into a protected branch (config, role and `LocalGitHost` each refuse once; a protected source branch is refused too);
- the deploy and test bots refuse environment names that look like production (even when configured);
- an input that is not current is always refused: a review / merge / deploy for an old sha, a hand-off referring to an old version, a source branch whose head was moved;
- the token lives only in an environment variable or a token file, never in the config, URLs, logs or error messages; a token that is not a service token (`mss_`) stops startup;
- the deploy command is fixed in the config and only gets validated values substituted (version, environment name, work item id); the script must deploy the commit named by `RELAY_VERSION`, never the branch head;
- business failures (conflict, failed deployment, failing test) are put honestly as artifacts; a program error / timeout puts an artifact explaining why and moves the hand-off to `failed` — nothing is swallowed or invented.

## Local rehearsal

[`examples/relay-drill/`](../../examples/relay-drill/README.en.md) is the companion rehearsal kit: a toy project with deliberate bugs, a local bare repository playing the hosted git service, a fake pipeline (`pipeline.sh`, exit codes `0` / `10` build / `20` infra / `30` unknown, the test environment's `GET /version` returns the deployed commit), a scripted dev bot and reviewer, and a runner for scenarios A–I (straight through, review sends it back, test sends it back then straight through, repeated failures hand over to a human, an old verdict is refused, environment queueing, merge conflict, gate settings, a bot going offline).

Running the rehearsal with this package's three bots (use the `RELAY_DRILL_ROOT` printed at the end of `setup.sh`):

1. start a mothership with the relay engine, configure `relay.repos.toy-app = { enabled: true, testBranch: "dev-test", env: "test", … }`, and issue the three service tokens (see above);
2. `./setup.sh --env-port 18080` builds the environment (the local bare repository is `<RELAY_DRILL_ROOT>/remote.git`, test branch `dev-test`);
3. point the three bot configs at the rehearsal directory and start one process each:

   ```jsonc
   // merge: the key of repos is the bare repository name toy-app
   { "role": "merge", "serviceName": "relay-merge", "mothership": { "url": "…" },
     "merge": { "repos": { "toy-app": { "path": "<RELAY_DRILL_ROOT>/remote.git", "testBranch": "dev-test" } } } }
   // deploy: the command is the rehearsal's fake pipeline, --ref names the commit to deploy (the default exit-code convention matches it)
   { "role": "deploy", "serviceName": "relay-deploy", "mothership": { "url": "…" },
     "deploy": { "repos": { "toy-app": { "env": "test" } },
                 "envs": { "test": { "command": ["<repo>/examples/relay-drill/pipeline.sh", "--root", "<RELAY_DRILL_ROOT>", "--ref", "{version}"] } } } }
   // test: the spec directory is the toy project; versionPath is the test environment's /version
   { "role": "test", "serviceName": "relay-test", "mothership": { "url": "…" },
     "test": { "repos": { "toy-app": { "env": "test", "specRoot": "<repo>/examples/relay-drill/toy-app" } },
               "envs": { "test": { "baseUrl": "http://localhost:18080", "versionPath": "/version" } } } }
   ```

4. run the scenarios: `./run-scenarios --mothership … --root "$RELAY_DRILL_ROOT"` (details in the rehearsal kit's README) and read the generated Markdown report.

Note: the test bot reads the **current** spec files in the `specRoot` directory, not the ones in the merged commit; in the rehearsal they are the same.

Without a mothership you can still verify this package on its own: `pnpm test` uses a **fake mothership** implemented from plan §9.4 / §9.5 (`tests/fake-mothership.ts`) to run the happy and failing paths of all three bots, the merge → deploy → test relay, and the send-back-then-straight-through round.

## Connecting Codeup / Codeup Flow

Both adapters are implemented; a new adapter does not change the bot logic (`src/adapters/`):

| Interface | Local rehearsal | Yunxiao |
|---|---|---|
| `GitHost` (`branchHead`, `merge`) | `LocalGitHost`: local bare repository + git commands | **`CodeupGitHost`**: opens a "source branch → test branch" merge request and merges it, so Codeup keeps a record |
| `Pipeline` (`run`) | `ScriptPipeline`: runs one local command | **`CodeupFlowPipeline`**: triggers a Flow pipeline with run variables (`RELAY_VERSION` = the merged commit), polls its status, classifies a failure as `build` / `infra` / `unknown` |
| `StepDriver` (browser) | `PlaywrightDriver` | — |
| `StepWriter` (write test steps) | writes nothing by default | plug in a model that writes steps from the work item; asked only when the repository has no spec file, its output is validated against the spec format |

### Without a Yunxiao token: plain-git merge (`merge.repos.<repo>.url`)

The merge bot can also skip the Yunxiao API: configure the repository as a remote git address (`url`, Codeup's https or ssh address) and `LocalGitHost` merges directly — it clones the remote into a temporary directory, merges, and **pushes only the test branch back** (nothing is pushed on a conflict). Credentials are supplied by **git itself (credential helper / ssh)**; this program never reads or prints them, and the `url` **must not contain a user name or password** (the config is rejected). Trade-off: no merge request record is created on Codeup (only the merge commit on the test branch); no Yunxiao token needed.

```json
"merge": { "repos": { "team/demo-app": { "url": "https://codeup.aliyun.com/<organization>/team/demo-app.git", "testBranch": "relay-test" } } }
```

Write `url` or `path`, not both; `url` and `merge.codeup` (API route) are alternatives.

### Tokens (both adapters)

A Yunxiao **personal access token**, sent in the `x-yunxiao-token` header. It is read **only from an environment variable or a file with mode 0600** (the variable wins; default name `CODEUP_TOKEN`, change it with `tokenEnv`; the file is `tokenFile`, and the bot refuses to start if group or others can read it). It **must not be written into the config file**, and never appears in logs, artifacts or error messages (if it does, it is masked as `***`). The file is re-read on every request, so rotating a token needs no restart.

The merge bot and the deploy bot are separate processes with separate tokens. Create **two tokens**, each with only what it needs:

| Used by | Permission scopes | Notes |
|---|---|---|
| merge bot | Code management: merge requests read-write, branches read-only, repositories read-only | the token's account must also be an allowed **merger** of the test branch (in its protection rules) |
| deploy bot | Flow: pipeline runs read-write (trigger, query, stop), pipeline run jobs read-only (failure log) | it only triggers and queries the configured pipeline |

The endpoint defaults to the central edition `https://openapi-rdc.aliyuncs.com` (`codeup.baseUrl`; for a region edition use the instance domain). It **must be https** except for loopback addresses, and redirects are not followed (the token is never sent elsewhere). A single request times out after 30 s (`codeup.timeoutMs`).

### Merge bot on Codeup (`merge.codeup`)

```json
{
  "mothership": { "url": "https://mothership.example.com", "tokenFile": "./merge.token" },
  "role": "merge",
  "merge": {
    "codeup": { "organizationId": "<organization id>", "tokenFile": "./codeup-merge.token" },
    "repos": { "team/demo-app": { "testBranch": "dev-test" } }
  }
}
```

- The `repos` key is the `repo` of the MR artifact (the Codeup path). The repository is addressed as the URL-encoded "organization id/repository path" by default; you may set `repositoryId` (numeric id or encoded path) and `projectId` (numeric id, needed to create a merge request; if omitted it is looked up once with "get repository").
- Flow: ① read the source branch head (`GetBranch`); it must equal the reviewed sha and the test branch must exist → ② look for an open merge request for the same branch pair, **create** one if none (`CreateChangeRequest`) → ③ wait for Yunxiao's conflict check (`GetChangeRequest.conflictCheckStatus`, up to 60 s): on a conflict hand over `conflict` and **do not merge** → ④ **merge** (`MergeChangeRequest`, `no-fast-forward`, source branch kept) → `mergedRevision` becomes `mergedSha`.
- On a conflict the merge request stays open: after the developer pushes again Yunxiao re-checks it, and the next round **reuses the same merge request**, so they do not pile up.
- The conflicting file list is not available from the API; the `conflict` artifact's `reason` links to the merge request instead.
- Not enough permission (401 / 403), test-branch protection rules, failed gates → `blocked` (`reason` carries Yunxiao's message); network errors / 5xx → the bot first checks whether the merge request was in fact merged (then it succeeds, **no double merge**), otherwise it reports a program failure honestly.
- **Never merges into a protected branch**: blocked in the config, in the role and in `CodeupGitHost` (both target and source branch are checked).

### Deploy bot on Codeup Flow (`deploy.envs.<env>.flow`)

```json
{
  "mothership": { "url": "https://mothership.example.com", "tokenFile": "./deploy.token" },
  "role": "deploy",
  "deploy": {
    "codeup": { "organizationId": "<organization id>", "tokenFile": "./codeup-flow.token" },
    "repos": { "team/demo-app": { "env": "test" } },
    "envs": { "test": { "flow": { "pipelineId": "123456" } } }
  }
}
```

Optional `flow` keys: `versionVar` (run variable name, default `RELAY_VERSION`), `extraEnvs` (fixed run variables sent every time, no secrets), `runUrlTemplate` (the run page for humans, `{pipelineId}` / `{runId}`; default `https://flow.aliyun.com/pipelines/{pipelineId}/builds/{runId}` — **this default has not been checked against a real tenant**, change it if wrong), `pollMs` (default 10000), `timeoutMs` (default 900000), `buildNamePattern` / `infraNamePattern` / `buildPattern` / `infraPattern` (classification rules, below). Leave `organizationId` out for a region edition.

- **Trigger**: `POST /oapi/v1/flow/organizations/{org}/pipelines/{id}/runs`, where `params` is the JSON string `{"envs":{"RELAY_VERSION":"<merged commit>","RELAY_ENV":"test","RELAY_WORK_ITEMS":"WI-1"}}`. The trigger is **never retried** (a retry could start two runs).
- **The pipeline's duty (same as for `ScriptPipeline`)**: declare the run variable `RELAY_VERSION` in the pipeline and **deploy exactly that commit, never the branch head** (for example a first step `git checkout $RELAY_VERSION`). **Use a dedicated test-environment pipeline**: the bot only blocks production by environment *name*; it cannot stop you from filling in a production pipeline's id.
- **Waiting**: `GET .../runs/{runId}` every 10 s; `SUCCESS` succeeds, `FAIL`, `CANCELED` etc. fail; occasional query errors (network, 5xx) are tolerated, 5 in a row give up; on timeout (default 15 min) it **stops the run** (`PUT .../runs/{runId}`) and returns an `infra` failure.
- **Classification**: take the first failed job and look at the job / stage **name** first (default: contains build, compile, package, test → `build`; deploy, release, host, upload → `infra`, in Chinese or English; if both or neither match, look at the log); then the tail of that job's log (`GetPipelineJobRunLog`, best effort — a missing log does not change the result) with the same default patterns as `ScriptPipeline`; still unclear → `unknown` (the mothership escalates to a human).
- **Links**: `pipelineUrl` and `logUrl` are both the run page (a Flow step-log download link needs a step index that is not derivable here, so it is not fetched).
- A rejected or unreachable trigger / query (401 / 403 / 404, no connection) is returned as an `infra` failure (the mothership escalates to a human) instead of hanging until the timeout.

### Not verified

Both adapters were tested **only against a fake Yunxiao server** (`tests/fake-yunxiao.ts`, shaped after the official docs); they have **never called a real Codeup / Flow**. In the online rehearsal check in particular: whether run variables in `envs` must be declared in the pipeline beforehand, whether `GetChangeRequest` returns `conflictCheckStatus`, the shape of the merge-request list response, the default run-page URL, and whether the token's account may merge under the test branch's protection rules.

The online rehearsal runs the same scenarios A–I against a test repository on Codeup only, never a business repository.

## Framework (all roles)

| Step | How |
|---|---|
| Fetch work | `GET /v1/service/handoffs?role=<role>&state=routed`, polled every **15 s** by default; with `push: true` it also opens the `GET /v1/service/push?role=` doorbell (SSE) and fetches immediately when it rings, still polling if the stream drops |
| Claim | `POST /v1/service/handoffs/:id/claim`; if someone else got it first (409) it moves on |
| Work | calls the role's `handle` with a timeout (`timeoutMs`); on timeout the `AbortSignal` fires |
| Put the artifact | `POST /v1/service/artifacts`, inline JSON; the result is a `ref` (like `REQ-1/merge@v1`) |
| Advance | `POST /v1/service/handoffs/:id/transition { to, reason, artifactRefs }` |

- **Business outcomes travel as artifacts**: a merge conflict, a failed deployment, a failing test are all *normal* artifacts (`outcome` for merge, `verdict` for deploy / test). The hand-off moves to `done`; the mothership decides what happens next.
- **Program error / timeout**: the bot tries to put an honest artifact explaining why (merge→`blocked`, deploy→`failed`, test→`human`) and moves the hand-off to `failed` with the reason. If it cannot even do that (e.g. the `mr` cannot be read) it only moves to `failed`.
- Putting artifacts / advancing retries on 5xx, timeouts and network errors (mothership unreachable) with exponential backoff for up to `retryBudgetMs` (5 minutes by default), so the hand-off is delivered once the mothership is back (artifact first, then the state); after that it gives up and leaves the hand-off to the mothership's timeout sweep. 4xx (an explicit refusal) is not retried and is reported as `failed`.
- At most one hand-off at a time per process; `once` handles at most one.

## Assumptions about the mothership API

Plan §9.4 / §9.5 take precedence; where they leave things open, the conventions are:

- The list returns `[handoff…]` or `{ "handoffs": [...] }`; a hand-off has at least `id`, `project`, `workItem`, optionally `round`, `artifactRefs` (like `REQ-1/mr@v2`), `testBranch`, `env`. If the hand-off carries `testBranch` / `env` it must equal the local config, otherwise the bot refuses (guards against config drift).
- Input artifacts are read with `GET /v1/service/artifacts?workItem=&type=&which=latest`; `mr` (`{ repo, mr, url, sourceBranch, sha }`), `review` (the mothership's existing format `{ mr, sourceSha, verdict, findings[], summary }`; `sha` is accepted too), `deploy`, `test` follow §9.2, `merge` follows §9.5; in `mr` the commit id may be written `sha` or `sourceSha`.
- `repo` in artifacts is a hosted repository path (a bare repository name in rehearsals); a work item belongs to the repository named in its first artifact that has a `repo` (usually `mr`).
- Artifacts are put with the hand-off's `round` and `ref: { repo, mrId, sourceSha }` (all of `merge`, `deploy`, `test`; the mothership answers 400 to a `deploy` / `test` without a ref, and a `merge` ref's `sourceSha` must equal the `sourceSha` in the content); the bots read inputs by artifact **type** (latest version), never by the order of the references in the hand-off; on success the hand-off goes `in_progress` → `done`, on error → `failed`.
- A few **added optional fields**: `deploy.reason`; `deploy` and `test` carry `workItem`, `repo`, `sha` (the current mr sha, for "invalidate by SHA").

## Running on a server (systemd)

`deploy/` is the production shape: one systemd service per role, a dedicated system user per role, restart on failure, logs in the journal, memory limits, and one-command install / upgrade / rollback. **It ships inside the `relay-bots-<version>.tgz` attached to each Release.**

```
/opt/relay-bots/releases/<version>/   the program (owned by root, read-only); `current` is a symlink to the live one
/etc/relay-bots/<role>.json           config per role (no secrets); a role is enabled only if its file exists
/etc/relay-bots/secrets/<role>/       that role's own token directory (owned by the role's system user, 0700)
/etc/relay-bots/gate.env              start-gate conditions (below); /etc/relay-bots/hold = do not run
/var/lib/relay-bots/<role>/           state (locks, deploy logs, screenshots)
users: relay-merge / relay-deploy / relay-test / relay-gate (nologin, no home)
units: relay-merge / relay-deploy / relay-test / relay-gate .service + relay-guard.service
```

### Install / upgrade / rollback (root)

Put `deploy/relay-upgrade.sh` on the host (e.g. `tar -xzOf relay-bots-<version>.tgz package/deploy/relay-upgrade.sh > relay-upgrade.sh`), then:

```bash
bash relay-upgrade.sh install v0.7.0      # first time: users, dirs, program + dependencies, units, guard (business services are not started yet)
bash relay-upgrade.sh upgrade v1.4.0      # checks the new version can read the current configs → switch → restart one by one → automatic rollback if one does not come up
bash relay-upgrade.sh rollback            # back to the previous version
bash relay-upgrade.sh status              # read-only status
bash relay-upgrade.sh check               # each role checks its config and token files as its own user
bash relay-upgrade.sh check --online      # also read-only checks against the real Yunxiao: test branch, merge request list, the pipeline's last run (verifies flow.branches), nothing is created, merged or triggered
```

It downloads `relay-bots-<version>.tgz` from the GitHub Release and **installs only if the SHA-256 matches `SHA256SUMS`** (no GitHub from the host: upload the package and set `RELAY_TGZ=<file>` and `RELAY_SHA256=<hash>`). Dependencies are installed with `npm install --omit=dev` (a China mirror by default, `RELAY_NPM_REGISTRY` to change), niced, aborted if available memory drops below 600 MB (the old version keeps running). Needs Node 22.19+ (`RELAY_NODE` to point at it).

### Config and tokens

1. Examples are placed in `/etc/relay-bots/<role>.example.json`: copy to `<role>.json` and fill in repos, organization id, pipeline id. **No tokens in config.**
2. **Mothership service tokens** (one per role, generated on the mothership host, **written straight into 0600 files, never printed**): `bash relay-upgrade.sh tokens` (roles that already have a token file are skipped; `--rotate` replaces). Names and rights: `relay-merge` (writes `merge`, takes `merge`), `relay-deploy`, `relay-test` (writes `test`, **uploads screenshots**), `review-gate` (writes `review`; the mothership config also needs `serviceWriters.review: ["review-gate"]`).
3. **Yunxiao personal access token** (merge bot: merge requests read/write; deploy bot: pipeline runs; one token can serve both): `bash relay-upgrade.sh codeup-token` prompts for a paste (no echo), writes the merge and deploy 0600 files and prints only the length. The token never appears on a command line, in the environment, logs or artifacts; the file is re-read on every request.
4. In the configs `tokenFile` is `/etc/relay-bots/secrets/<role>/mothership.token` and `.../codeup.token`. Services run as their own users, so **the merge bot cannot read the deploy bot's token**.
5. When `bash relay-upgrade.sh check` passes, `bash relay-upgrade.sh start`.

### Browser (test bot)

`bash relay-upgrade.sh browser` downloads headless Chromium to `/opt/relay-bots/browsers` and lists missing system libraries (it does not install them for you; use apt / yum for `libnss3`, `libgbm1`, `libasound2`, …). The test unit cannot restrict JIT and namespaces (Chromium needs them); everything else stays sandboxed. Only if the kernel forbids unprivileged namespaces (Chromium's sandbox cannot start) add `"browser": { "noSandbox": true }`. **Install CJK fonts** for Chinese pages, or screenshots show boxes.

### Heartbeat and screenshots

- **Heartbeat**: every 30 s each service `POST`s `/v1/service/heartbeat` (instance defaults to `<role>-1`, config `instance` to change, `"heartbeat": false` to turn off); it appears on the mothership's Services page; no heartbeat for 90 s = offline. An old mothership without the endpoint is handled silently. 3 failed hand-offs in a row → `degraded`; a normal stop → `draining`. **No token or credential is in a heartbeat.**
- **Screenshots**: the test bot stores screenshots in the mothership (`POST /v1/service/attachments`, ≤ 2 MiB, png / jpeg) and writes `att:<attachment id>` into the test artifact: one per failing ui step, one per passing step marked `"screenshot": true` in the spec, and one final page after a fully passing run (acceptance evidence). A failed upload never changes the verdict; it is noted in `unverified`. `test.uploadScreenshots: false` keeps files local with `file://` links (local drills).

### Where the steps come from (test-case assistant)

Spec sources in order: `relay-tests/<work item>.json` in the repo (+ `_smoke.json`, always first) → if `test.specFromMothership` is set, the steps the test-case assistant wrote and **the owner confirmed** → the built-in smoke. The assistant stores them as a mothership `doc`: `{ "kind": "test-spec", "workItem": "…", "confirmed": true, "confirmedBy": "<owner>", "spec": { "steps": [ … ] } }`. The test bot uses it only if the **author recorded by the mothership** is in `authors` (a claim inside the content is not trusted), `workItem` matches, `confirmed` is `true` with a `confirmedBy`, and every step only touches the same origin as the environment under test. Not confirmed → ignored (built-in smoke); present but invalid → `human` with the reason.

```json
"test": { "specFromMothership": { "authors": ["<test-case assistant bot id>"] } }
```

### Sharing the host: start gate and guard

When other services on the host have a memory-headroom check for releases, these services can make it fail just by running. So:

- Each service's entry point `relay-run.sh` first passes `relay-gate-check.sh` (fail closed) and exits 75 if blocked (systemd does not restart it in a loop). **Conditions differ by role**: merge / deploy / review gate do not run only if ① there is a `/etc/relay-bots/hold` file ② a unit required in `gate.env` is not active ③ a release / upgrade process matches ④ the neighbour service paused intake (releases pause it) ⑤ available memory is too low — they **keep running while the neighbour is busy (running≥1)**, otherwise the rework loop (merge and deploy must run exactly then) would stall; the test bot (Chromium, memory hungry) additionally yields while the neighbour is busy or its state is unreadable. Conditions live in `/etc/relay-bots/gate.env` (example: `deploy/config/gate.env.example`; none configured = hold file and memory only).
- `relay-guard.service` (root, resident) runs each role's own gate every 3 s: a failing role is stopped alone (`--no-block`, in parallel); once it passes for 120 s in a row only that role is **started again** (services you stopped by hand are not restarted). **Only the guard restarts** (the unit has `RestartPreventExitStatus=75`, so systemd does not race it): a service that exits 75 by itself and sits in `failed`, or hits systemd's start limit (`start-limit-hit`), is treated as guard-stopped too and is brought back with `reset-failed` + `start` once the gate has passed long enough; a unit you stopped by hand is `inactive`, not `failed`, and is left alone.
- **Release / maintenance window**: `bash relay-upgrade.sh hold on` (hold, mark the roles that were running, stop all) → work → `bash relay-upgrade.sh hold off` (once the gate passes the guard restarts the roles that were running; ones that were not running stay off; or `start`). If you forget, the guard stops them within 3 s of the condition appearing.
- A hand-off that is cut short is reassigned / escalated by the mothership's hand-off timeout, not lost; a running Flow pipeline keeps running at Yunxiao and is triggered again on the next hand-off.

Limits (`deploy/systemd/*.service`): merge / deploy / review gate `MemoryMax` 160–192 MB each, test bot 1000 MB (Chromium included), high `OOMScoreAdjust` (these are killed first). Sandbox: `NoNewPrivileges`, `ProtectSystem=strict`, `ProtectHome`, `PrivateTmp`, `UMask=0077`, plus `PrivateDevices`, `RestrictNamespaces`, `RestrictAddressFamilies` for all but the test bot.

### Deploy bot: real pipeline, runtime branch, post-deploy check

```json
"envs": { "test-env": {
  "flow": { "pipelineId": "123456", "branches": { "https://codeup.aliyun.com/<org id>/<repo>.git": "test" } },
  "verify": { "url": "https://<test environment>/version", "waitMs": 120000 }
} }
```

- `flow.branches`: pick the branch at run time (Yunxiao `runningBranchs`, key = the pipeline source's repository address). **Test branches only**: `main` / `master` / release branch names are rejected at config load. Omit to use the pipeline's default branch.
- `verify`: after the pipeline succeeds, `GET` this address repeatedly (`{"sha"|"commit"|"version": "<commit>"}`, every 5 s, up to `waitMs`) until it equals the merge commit; never matching → `failed` / `infra` (the pipeline deployed the branch head and it moved after the merge, or the service did not restart).
- The test bot's `versionPath` accepts `sha` / `commit` / `version` too.

## Development

```bash
pnpm test         # vitest, including the fake mothership; the real-browser tests run only when a local Chromium is found (or RELAY_TEST_CHROMIUM points at an executable)
pnpm typecheck    # tsc --noEmit
pnpm build        # compile to lib/
```

## Known limits

- If the bot process dies after claiming (`in_progress`), the hand-off does not return to `routed` by itself; that needs the mothership's timeout re-assignment / escalation to a human.
- Artifact writes have no idempotency key: when the artifact was put but advancing failed, only the advance is retried; an orphan artifact can remain only if the process dies between the two steps (the newest version wins, rules read the newest).
- The test bot reads the current spec files in the `specRoot` directory, not the copy in the commit under test.
- The Codeup / Codeup Flow adapters have only been tested against a fake Yunxiao server, not a real one (see [Connecting Codeup](#connecting-codeup--codeup-flow)).
