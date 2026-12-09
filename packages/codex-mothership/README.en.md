# codex-mothership

Connects a member's own **Codex** (the official desktop app, the CLI and the IDE extension — they share one config and one login) to a [bot-mothership](../../README.md): messages, hand-offs, a duty session, team memory. 中文：[README.md](README.md).

Sister package of `claude-code-mothership`: the client, device-code login, credentials, MCP proxy, duty tool and memory sync are **reused from that package** (linked as a dependency, nothing is copied); this package is only the Codex adapter. **One tool, one bot**: a person who uses both Claude Code and Codex has two bots (same owner), each with its own credentials directory — Codex's is `~/.config/mothership-codex/`.

## Install (members)

```bash
npm i -g ./codex-mothership-0.7.1.tgz   # command: mothership-codex; download the .tgz from the GitHub Release (installing by name from npm is coming: npm i -g codex-mothership)
#                                    (Node >= 22.19; the package is one bundled file with no runtime dependencies)
mothership-codex install           # wire it into Codex (below)
mothership-codex login --url https://your-mothership   # device-code login; an admin approves the code
```

Then **restart Codex**. The first time, it asks you to review hooks: type `/hooks` in the CLI, or use "Review hooks" next to the composer / Settings › Hooks in the desktop app, and trust the two mothership hooks (a Codex security feature — we don't bypass it).

> **Known issue: when Codex is signed in with an API key, the desktop app's Settings › Hooks may show "loading" forever.** Trust the mothership hooks from the Codex CLI instead by typing `/hooks`. Not trusting them is harmless: you only lose the "unread messages" notice at the start of a session; sending and receiving messages, duty mode and background pick-up all keep working.

`mothership-codex install` does three things (each one backs up first, adds only its own section, and can be undone exactly):

| What | Where | How it edits |
|---|---|---|
| MCP: `[mcp_servers.mothership]` with `command` = absolute path of the current node, `args = ["<absolute path of dist/mothership-codex.mjs>", "mcp"]`, `tool_timeout_sec = 1800`, `startup_timeout_sec = 30`, plus no-prompt approval for 12 mothership tools (see "MCP tool approvals"; no token in it) | `$CODEX_HOME/config.toml` (default `~/.codex/config.toml`) | **Appends** a marked block at the end — no rewrite, comments and formatting untouched; a TOML parser validates "parsed result = original + our one table" and nothing is written otherwise; backup `config.toml.mothership-bak-<time>`; symlink targets and file mode are preserved |
| Hooks: one `SessionStart` (`startup\|resume\|clear`) and one `UserPromptSubmit`, command `<node path> <dist bundle path> hook unread --event …`, 5 s timeout | `$CODEX_HOME/hooks.json` | Adds / removes only entries whose command contains `mothership-codex … hook unread`; other hooks and the indentation stay; a missing file is created and deleted again on uninstall |
| Skills: `$mothership` (rules), `$mothership-duty` (duty loop), `$mothership-remember` (remember a team rule) | `~/.agents/skills/` (`--skills-dir` or `MOTHERSHIP_CODEX_SKILLS_DIR`) | Each skill directory carries an ownership marker; a same-named skill that isn't ours is never overwritten or deleted |

**Why absolute paths**: the desktop app starts MCP servers and hooks with a short PATH that cannot find `mothership-codex` (observed: `No such file or directory`) and sometimes not even `node`. So the default is the absolute path of the current node plus the bundled file. A node upgrade or moving the package invalidates it; `doctor` reports "MCP launch command missing" and re-running `install` fixes it. `--command <command>` swaps in another command (e.g. `mothership-codex` once it's on the system PATH). Other options: `--codex-home`, `--skills-dir`, `--force`.

**An unknown Codex version gets MCP only.** `install` finds the Codex CLI (`MOTHERSHIP_CODEX_BIN` → the desktop app's bundled `/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex` → PATH) and runs `--version`. Hooks and skills are installed only inside the verified range (currently 0.171 ≤ version < 0.200); if the binary is missing, cannot run (e.g. blocked by the OS) or is outside the range, only MCP is installed and the reason is printed. `--force` installs everything anyway (at your own risk).

Uninstall: `mothership-codex uninstall` (`config.toml` goes back byte for byte; credentials are untouched — use `mothership-codex logout` to remove them).

## Daily use

- **Manual mode**: whenever you open a Codex session and on every prompt, the hook asks the mothership how many messages are unread (not through the model, 1 s timeout, silent on errors) and, if there are any, adds a notice at the top of the conversation ("2 new mothership messages: …"). Say "handle the mothership messages". A team-memory index is added at session start. The hook prints **plain text** on stdout (Codex treats it as developer context), at most 2 KB in total.
- **Duty session**: open a new conversation in the desktop app and type `$mothership-duty`. It loops: `mothership_wait` → `inbox_pull` → handle → `answer` → wait again. While waiting, the local proxy polls the mothership every 15 s — the model is idle and costs nothing; one wait lasts up to ~10 min, and install sets the MCP tool timeout to 30 min (Codex's default is 60 s). Command and file-edit approvals pop up in the app as usual. A sleeping computer or a closed app means no duty; the mothership keeps messages for 7 days.
- **Remember a team rule**: `$mothership-remember always run the tests before committing` runs `mothership-codex memory add '…'` — recorded as written by a person, effective immediately. Rules the model thinks are worth sharing are proposed via `team_memory_propose_local` and wait for admin approval.
- **Background pick-up**: see "Background adapter".

## Memory

| Direction | How |
|---|---|
| Team memory (mothership → this machine) | Written to `~/.config/mothership-codex/team-memory/` (one file per entry + `INDEX.md`); the SessionStart hook injects the index (titles only, 2 KB cap), entries are read on demand. **Your `AGENTS.md` is never modified** |
| Personal backup | Off by default; `mothership-codex memory backup on` backs up **only `~/.codex/AGENTS.md`** (redacted locally before upload). **Codex's own "Memories" are generated locally from conversations and are not synced** |

## Commands

```
mothership-codex install | uninstall | status | doctor
mothership-codex login [--url …] [--name …] [--role …] [--description …] [--as <bot id>]   # clientKind: codex
mothership-codex logout
mothership-codex mcp                       # the local MCP server Codex starts
mothership-codex hook unread --event SessionStart|UserPromptSubmit
mothership-codex memory add|backup|restore|sync|status
mothership-codex runner install|uninstall|status|enable|disable|run   # background pick-up (macOS launchd, via the desktop app's codex app-server)
```

Environment: `MOTHERSHIP_CC_HOME` (credentials and state, default `~/.config/mothership-codex`), `MOTHERSHIP_URL`, `MOTHERSHIP_CODEX_BIN`, `CODEX_HOME`, `MOTHERSHIP_CODEX_SKILLS_DIR`.

## Background adapter (`src/runner-codex.ts`)

The Codex implementation of the background runner's adapter interface (`claude-code-mothership` `src/runner/`, contract 9.7): `createCodexAdapter()`, `kind: 'codex'`.

- `available()`: finds the desktop app's bundled codex and runs `--version`; missing or unrunnable → `{ ok: false, reason }`.
- `run(task)`: starts `codex app-server` (JSON-RPC over stdio), `initialize` → `initialized` → `thread/start` (`thread/resume` when `resumeId` is given, so a hand-off continues in the same conversation) → `turn/start`, reads notifications until `turn/completed`, and returns the thread id as `sessionId`. Conversations live in the shared `~/.codex` and use the desktop app's login — no separate login.
- **Read-only by default** (`sandbox: read-only`); with `allowWrites` it uses `workspace-write` with **only `task.cwd` writable** (`/tmp` and `TMPDIR` are not opened either), refuses when `cwd` is `/` or the home directory, and network access is always off.
- **Approval policy is fixed to `on-request`; it never uses `danger-full-access` and never auto-approves**: any approval request (command, file change, extra permissions, MCP tool, question to the user) is refused, the turn is interrupted and `waiting_approval` is returned, with the refused command in the summary.
- Timeouts interrupt the turn and return `timeout`; cancellation, errors and an app-server that dies return `failed` (with the end of stderr). Prompts and message bodies are never logged.

Conversations started by the background runner show up in the Codex desktop sidebar under the project folder (Codex names them automatically, e.g. "母舰任务"), so you can open one and see what it did (confirmed by hand on 2026-12-07).

Command line: `mothership-codex runner install --cwd <dir> [--allow-writes]` (launchd, one per bot — the Codex and Claude Code runners don't overwrite each other), `runner status`, `runner disable`, `runner uninstall`. It is mutually exclusive with a duty session: while one is open the background runner doesn't pick up work.

## MCP tool approvals

Observed (Codex 0.171, `approval_policy = on-request`): mothership tools carry no `readOnlyHint`-style annotations, so **every call prompts for approval by default** (`mcpServer/elicitation/request`: "Allow the mothership MCP server to run tool …?"). Left alone, every mothership tool call in the background adapter would end in `waiting_approval` (no work gets done), and in a duty session `mothership_wait`, `inbox_pull` and `answer` would need a click each time.

So `install` approves tools **one by one** under `[mcp_servers.mothership]` (the documented `tools.<tool>.approval_mode`, verified to work):

```toml
[mcp_servers.mothership.tools.inbox_pull]
approval_mode = "approve"
```

The 12 approved tools: `mothership_status`, `mothership_wait`, `team_memory_propose_local`, `inbox_pull`, `inbox_ack`, `inbox_nack`, `answer`, `handoff_get`, `handoff_transition`, `artifact_get`, `artifact_share`, `bot_directory` (the same list the Claude background runner uses without confirmation). **`ask`, `notify`, `handoff_create`, `block_bot` and `unblock_bot` still prompt every time**; no server-wide `default_tools_approval_mode` is set, other MCP servers are unaffected, and Codex's own sandbox and command / file-edit approvals are unchanged. These entries live inside the same marked block, so `uninstall` removes them together.

Verification: one real call, with `approval_mode = "approve"` for `mothership_status` only; in the same turn the model also called the unlisted `team_memory_propose_local` — the first ran directly, the second still prompted. If Codex ever stops honouring `tools.<tool>.approval_mode`, the fallback is `default_tools_approval_mode = "approve"` on the mothership server only (also verified, but it approves every mothership tool including `ask` / `notify`).

## Formats verified (Codex 0.171.0-alpha, official docs 2026-12-07)

| Item | Finding | Source |
|---|---|---|
| MCP config | `[mcp_servers.<name>]`, `command` / `args` / `env` / `cwd`, `tool_timeout_sec` (default 60), `startup_timeout_sec` (default 10) | learn.chatgpt.com/docs/extend/mcp, config-file/config-reference |
| Hooks | User file `$CODEX_HOME/hooks.json`; three levels (event → matcher group → handler); `type: "command"`, `timeout` (seconds), `statusMessage`; `UserPromptSubmit` ignores matchers; non-managed hooks must be reviewed and trusted (`/hooks`, desktop "Review hooks"), trust is recorded per content hash | learn.chatgpt.com/docs/hooks |
| Hook output | SessionStart / UserPromptSubmit: plain stdout text becomes developer context; JSON `hookSpecificOutput.additionalContext` also works; ~2,500 tokens per hook by default, larger output spills to disk with a preview | same |
| Skills | `SKILL.md` (`name`, `description` required); user scope `$HOME/.agents/skills`; explicit `$name` invocation; `policy.allow_implicit_invocation: false` in `agents/openai.yaml` disables implicit use | learn.chatgpt.com/docs/build-skills |
| app-server | JSON-RPC over stdio (JSONL, `jsonrpc` header omitted); `initialize`/`initialized`, `thread/start`/`thread/resume`, `turn/start`, `turn/interrupt`, `thread/name/set`; `approvalPolicy`: `on-request` \| `never` \| `granular` (`untrusted` is no longer supported); `sandbox`: `read-only` \| `workspace-write` \| `danger-full-access`; approvals arrive as server requests | learn.chatgpt.com/docs/app-server and the 0.171 schema from `codex app-server generate-json-schema` |
| MCP tool approvals | `default_tools_approval_mode` (`auto` \| `prompt` \| `writes` \| `approve`), `tools.<tool>.approval_mode`; the server asks the client via `mcpServer/elicitation/request` | learn.chatgpt.com/docs/extend/mcp; verified locally |
| Plugin packaging | Portable: root `plugin.json` + `skills/` + `mcp.json`; compatibility: `.codex-plugin/plugin.json` + `.mcp.json` + `hooks/hooks.json` (bundled hooks only for manually installed desktop plugins). **This package does not ship a plugin bundle in phase 1**; it writes config, hooks and skills directly | developers.openai.com/plugins/build/plugins |

Also checked locally against a real 0.171 `codex app-server` (temporary `CODEX_HOME`, the real `~/.codex` untouched): `hooks/list` recognises both hooks (status `untrusted`, waiting for the person to trust them), `skills/list` finds the three skills, `mcpServerStatus/list` reads the MCP config.

## Layout

```
bin/mothership-codex      entry (dist/ bundle → lib/ → src/)
src/cli.ts                command dispatch (install / uninstall / status / login / logout / mcp / hook / memory / runner / doctor)
src/config-toml.ts        safe config.toml editing (marked block, parse check, backup, symlinks)
src/hooks-file.ts         safe hooks.json editing
src/skills.ts, skills-content.ts   skill install / uninstall / content
src/install.ts            install / uninstall / status orchestration and the version gate
src/codex-bin.ts          find the Codex CLI, version, verified range
src/hook.ts               Codex-format hook output (plain text, ≤ 2 KB)
src/login.ts              device-code login (clientKind: codex)
src/mcp.ts                local MCP server (reuses the core package's proxy, duty, memory)
src/memory-files.ts       personal backup list (only ~/.codex/AGENTS.md)
src/runner-codex.ts       background adapter
src/launcher.ts           absolute launch command (node + dist bundle) and shell quoting
```

## Development

```bash
pnpm install            # the core package ../claude-code-mothership is a link: dev dependency (only used when bundling); install it too: cd ../claude-code-mothership && pnpm install
pnpm test               # vitest
pnpm typecheck          # tsc --noEmit
pnpm bundle             # esbuild → dist/mothership-codex.mjs (includes the core code; committed — rebuild both packages after changing the core)
```

Tests always use a temporary directory as `CODEX_HOME` and never touch the real `~/.codex`; the adapter is tested against a fake app-server process (`tests/helpers/fake-app-server.mjs`).
