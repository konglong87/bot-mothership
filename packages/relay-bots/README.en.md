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
- Phase one uses "local bare repository / local script / browser automation" adapters, so the whole chain can be rehearsed on one machine (see [Local rehearsal](#local-rehearsal)). Support for a hosted git service and its pipeline product is on the [roadmap](#later-codeup--codeup-flow).

Contents: [What the three bots do](#what-the-three-bots-do) · [Quick start](#quick-start) · [Issuing service tokens](#issuing-service-tokens) · [Configuration reference](#configuration-reference) · [Merge bot](#merge-bot) · [Deploy bot](#deploy-bot) · [Test bot and test spec](#test-bot-and-test-spec) · [Safety rules](#safety-rules-at-a-glance) · [Local rehearsal](#local-rehearsal) · [Later: Codeup / Codeup Flow](#later-codeup--codeup-flow) · [Framework](#framework-all-roles) · [Assumptions about the mothership API](#assumptions-about-the-mothership-api) · [Development](#development) · [Known limits](#known-limits)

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
| `stateDir` | `.relay-bot` | lock files, deploy logs, test screenshots |
| `merge.repos.<repo>.path` | required | local bare repository path |
| `merge.repos.<repo>.testBranch` | required | test branch; **must not be a protected branch**, otherwise the config is rejected |
| `merge.protectedBranches` | `[]` | protected branches **added** to the built-in list (`*` / `**` globs) |
| `merge.committer` | `relay-bot <relay-bot@example.invalid>` | identity of the merge commit |
| `deploy.repos.<repo>.env` | required | environment this repository deploys to (must not look like production) |
| `deploy.envs.<env>.command` | required | deploy command: array = executed directly (recommended), string = `sh -c` |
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
{ "kind": "review-opinion", "mr": "!135", "sourceSha": "<current head of the MR>", "verdict": "pass|changes|human",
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

- `workItemsFile`: one work item per line (`#` starts a comment), **re-read every round**, so adding one needs no restart. The mothership has no service endpoint yet that lists work items with an opinion waiting, so for the pilot the config names what to watch.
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

## Later: Codeup / Codeup Flow

All three phase-one adapters are local; the interfaces are in place, so a new adapter does not change the bot logic:

| Interface | Phase one | Plan |
|---|---|---|
| `GitHost` (`branchHead`, `merge`) `src/adapters/githost.ts` | `LocalGitHost`: local bare repository + git commands | **`CodeupGitHost`**: use the hosted git service's open API to get the source branch head by MR, call its "merge branch" API to merge the source branch into the test branch, fetch the conflicting files on conflict; token read from an environment variable |
| `Pipeline` (`run`) `src/adapters/pipeline.ts` | `ScriptPipeline`: runs one local command | **`CodeupFlowPipeline`**: use the pipeline product's open API to find the pipeline for an environment, trigger it with the version, poll the run status; on failure tell the "build" stage (`build`) from the "deploy / host" stage (`infra`) |
| `StepDriver` (browser) | `PlaywrightDriver` | — |
| `StepWriter` (write test steps) | writes nothing by default | plug in a model that writes steps from the work item; asked only when the repository has no spec file, its output is validated against the spec format |

The online rehearsal (once a test repository on the hosted service and test-environment accounts are ready) runs the same scenarios A–I and never touches business repositories. For now these two adapters exist only as interfaces and TODOs.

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
- Putting artifacts / advancing retries on 5xx and network errors (3 times by default); 4xx is not retried and is reported as `failed`.
- At most one hand-off at a time per process; `once` handles at most one.

## Assumptions about the mothership API

Plan §9.4 / §9.5 take precedence; where they leave things open, the conventions are:

- The list returns `[handoff…]` or `{ "handoffs": [...] }`; a hand-off has at least `id`, `project`, `workItem`, optionally `round`, `artifactRefs` (like `REQ-1/mr@v2`), `testBranch`, `env`. If the hand-off carries `testBranch` / `env` it must equal the local config, otherwise the bot refuses (guards against config drift).
- Input artifacts are read with `GET /v1/service/artifacts?workItem=&type=&which=latest`; `mr` (`{ repo, mr, url, sourceBranch, sha }`), `review` (the mothership's existing format `{ mr, sourceSha, verdict, findings[], summary }`; `sha` is accepted too), `deploy`, `test` follow §9.2, `merge` follows §9.5; in `mr` the commit id may be written `sha` or `sourceSha`.
- `repo` in artifacts is a hosted repository path (a bare repository name in rehearsals); a work item belongs to the repository named in its first artifact that has a `repo` (usually `mr`).
- Artifacts are put with the hand-off's `round` and `ref: { repo, mrId, sourceSha }` (all of `merge`, `deploy`, `test`; the mothership answers 400 to a `deploy` / `test` without a ref, and a `merge` ref's `sourceSha` must equal the `sourceSha` in the content); the bots read inputs by artifact **type** (latest version), never by the order of the references in the hand-off; on success the hand-off goes `in_progress` → `done`, on error → `failed`.
- A few **added optional fields**: `deploy.reason`; `deploy` and `test` carry `workItem`, `repo`, `sha` (the current mr sha, for "invalidate by SHA").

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
- The Codeup / Codeup Flow adapters are not implemented yet; for now the bots work only with a local bare repository and a local script.
