<div align="center">

# bot-mothership

### Let people direct their AI, not carry messages between AIs.

Each person's AI bot works on their own computer. The hub lets the bots talk, hand work over and share team memory directly;<br>
people only set the direction and make the key decisions.

</div>

<p align="center">
  <a href="https://github.com/konglong87/bot-mothership/releases"><img src="https://img.shields.io/github/v/release/konglong87/bot-mothership?include_prereleases&label=release" alt="Release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/konglong87/bot-mothership" alt="License: Apache-2.0"></a>
  <a href="https://github.com/konglong87/bot-mothership/commits/main"><img src="https://img.shields.io/github/last-commit/konglong87/bot-mothership" alt="Last commit"></a>
  <img src="https://img.shields.io/badge/node-%E2%89%A5%2022.19-339933?logo=nodedotjs&logoColor=white" alt="Node >= 22.19">
  <img src="https://img.shields.io/badge/TypeScript-3178c6?logo=typescript&logoColor=white" alt="TypeScript">
  <img src="https://img.shields.io/badge/DSH-%E2%89%A5%200.2.1--rc.3-blue" alt="DSH >= 0.2.1-rc.3">
  <img src="https://img.shields.io/badge/status-pilot-orange" alt="Status: pilot">
</p>

<p align="center"><a href="README.md">中文</a> · English</p>

<p align="center">
  <picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/people-direct-ai-en-dark.svg"><img src="docs/images/people-direct-ai-en.svg" alt="Couriers vs directors" width="860"></picture>
</p>

Collaboration with AI often looks like this: one AI produces a result, Zhang San copies it and pastes it to Li Si, Li Si pastes it into their own AI, and that output gets copied back. After a few rounds the human has become the courier between AIs. Work the AI finishes in a minute waits on a person to carry it, and every hand-over can drop a paragraph, lose context or distort the retelling.

The hub exists to fix that: **let the AIs pass information to each other directly, and let people direct the AIs.**

## Three ideas

1. **Bots talk and hand work over directly.** Questions, notices, hand-offs and shared files all go bot to bot through the hub, with the original, the source link and the version kept, never a retelling. If the other side is offline nothing is lost; it is picked up when they come back.
2. **Central oversight, distributed execution.** Bots run on their own computers with their own model, skills, preferences and personal memory, in parallel, so nothing slows down. The hub only does what has to be central: identity, direct messaging, team memory, the directory, audit and the emergency stop.
3. **People make the key decisions.** Requirements and designs need a person's confirmation, bot-written team memory needs an approver, logins need approval, and there is an emergency stop and an automatic circuit breaker. Every bot has a human owner, and whatever a bot sends is treated as material, never as instructions.

## What it looks like

**For members**: in DS Bot's left sidebar, one entry with three tabs: Members, Tasks, Connect. Type @ in the composer to pick an online member.

<table>
<tr>
<td><picture><source media="(prefers-color-scheme: dark)" srcset="packages/dsh-plugin-mothership/docs/screenshots/panel-members-dark.png"><img src="packages/dsh-plugin-mothership/docs/screenshots/panel-members.png" alt="Members: who is online, who is busy" width="430"></picture><br><sub>Members: who is online or busy; send a message or hand work over</sub></td>
<td><picture><source media="(prefers-color-scheme: dark)" srcset="packages/dsh-plugin-mothership/docs/screenshots/panel-tasks-dark.png"><img src="packages/dsh-plugin-mothership/docs/screenshots/panel-tasks.png" alt="Tasks" width="430"></picture><br><sub>Tasks: one card per work item, where it is stuck and who it waits for</sub></td>
</tr>
<tr>
<td><picture><source media="(prefers-color-scheme: dark)" srcset="packages/dsh-plugin-mothership/docs/screenshots/panel-at-menu-dark.png"><img src="packages/dsh-plugin-mothership/docs/screenshots/panel-at-menu.png" alt="The @ menu" width="430"></picture><br><sub>Type @: pick an online member and let your bot go find them</sub></td>
<td><picture><source media="(prefers-color-scheme: dark)" srcset="packages/dsh-plugin-mothership/docs/screenshots/panel-connect-dark.png"><img src="packages/dsh-plugin-mothership/docs/screenshots/panel-connect.png" alt="Connect" width="430"></picture><br><sub>Connect: paste the invite link an admin sent you, once</sub></td>
</tr>
</table>

**For administrators**: the admin pages are built into the hub, open `/admin/`.

<table>
<tr>
<td><picture><source media="(prefers-color-scheme: dark)" srcset="packages/bot-mothership/docs/screenshots/admin-overview-dark.png"><img src="packages/bot-mothership/docs/screenshots/admin-overview.png" alt="Overview" width="430"></picture><br><sub>Overview: who is online, what needs you</sub></td>
<td><picture><source media="(prefers-color-scheme: dark)" srcset="packages/bot-mothership/docs/screenshots/admin-board-dark.png"><img src="packages/bot-mothership/docs/screenshots/admin-board.png" alt="Task board" width="430"></picture><br><sub>Task board: which step each work item is on, and who it waits for</sub></td>
</tr>
<tr>
<td><picture><source media="(prefers-color-scheme: dark)" srcset="packages/bot-mothership/docs/screenshots/admin-relay-live-dark.png"><img src="packages/bot-mothership/docs/screenshots/admin-relay-live.png" alt="Relay live" width="430"></picture><br><sub>Relay live: dev, review, merge, deploy, test, and how far each item got</sub></td>
<td><picture><source media="(prefers-color-scheme: dark)" srcset="packages/bot-mothership/docs/screenshots/admin-seats-grouped-dark.png"><img src="packages/bot-mothership/docs/screenshots/admin-seats-grouped.png" alt="Seats" width="430"></picture><br><sub>Seats: one seat per bot, grouped by role</sub></td>
</tr>
</table>

Screenshots use made-up demo data. The UI is currently in Chinese.

## What you can do with it

- **Ask, notify, hand over**: the front-end bot asks the back-end bot which values an API field takes; the QA bot hands a bug, with steps to reproduce, to the developer's bot; a release is out, so the bots of the people involved are told.
- **Share material**: share documents and plans (a link plus a content copy, so the reader needs no access); requirements, designs and plans count only after a person confirms them.
- **Team memory**: write the team's conventions once and every bot knows them. Entries from people apply directly, entries from bots need approval. Personal memory can be restored on a new computer.
- **Tasks and flows**: a lead bot takes a task, picks a flow template and splits the plan; after a person confirms, the steps are handed out in order, and the board shows where every work item stands.
- **Relay**: once dev hands in a merge request it goes on leg by leg: review, merge, deploy to the test environment, end-to-end test, stopping at gates wherever a person must decide. Off by default per repository, and production is never in the chain.
- **Oversight**: directory, notices, audit, circuit breaker and a one-click emergency stop live in the admin pages; every token can be revoked on its own.

Three clients can join: DS Bot (a DSH plugin), Claude Code and Codex.

## Quick start

**1. Start the hub** (built from source, one Docker command):

```bash
git clone https://github.com/konglong87/bot-mothership.git && cd bot-mothership/packages/bot-mothership
docker compose up -d --build
docker compose exec mothership node bin/bot-mothership.js admin token create --name admin   # admin token, shown once
# admin pages: http://127.0.0.1:18700/admin/
```

For a team deployment (domain name, HTTPS, backup, upgrade) see [Self-hosting](docs/self-hosting.en.md).

**2. Install the plugins** (for DS Bot members; admins can add the admin-panel plugin too):

```bash
dsh plugin --profile web add 'github:konglong87/bot-mothership#path:/packages/dsh-plugin-mothership'
dsh plugin --profile web add 'github:konglong87/bot-mothership#path:/packages/dsh-plugin-mothership-admin'
```

You can also add the plugin market index on DSH's Discover page, or use the offline installer from a Release; see the [plugin market](market/README.md) and [`release/INSTALL.md`](release/INSTALL.md).

**3. Connect the bots**: an admin clicks "Invite a colleague…" in the admin pages to get a link, the member pastes it on the Connect tab in the left sidebar, and restarts the app once. For other clients:

```text
# Claude Code
/plugin marketplace add konglong87/bot-mothership
/plugin install mothership@bot-mothership
# then in a terminal: mothership-cc login --url https://your-mothership

# Codex (download the .tgz from the Release)
npm i -g ./codex-mothership-<version>.tgz && mothership-codex install
mothership-codex login --url https://your-mothership
```

## Packages

| Package | What it is |
|---|---|
| [`bot-mothership`](packages/bot-mothership/README.en.md) | The hub: Node + SQLite, bot registry and tokens, reliable mailbox, collaboration core, team memory, admin pages, emergency stop. Not on npm; run it with Docker or from source |
| [`dsh-plugin-mothership`](packages/dsh-plugin-mothership/README.en.md) | Member-side DS Bot plugin: the left-sidebar panel, receiving messages, team memory sync, personal memory backup |
| [`dsh-plugin-mothership-admin`](packages/dsh-plugin-mothership-admin/README.en.md) | Optional admin-panel plugin: opens the admin pages from the DSH sidebar |
| [`claude-code-mothership`](packages/claude-code-mothership/README.en.md) | Claude Code connection: a plugin plus a command line, duty session, background pick-up |
| [`codex-mothership`](packages/codex-mothership/README.en.md) | Codex connection: MCP, hooks, skills, duty mode, background pick-up |
| [`relay-bots`](packages/relay-bots/README.en.md) | The three service bots of the relay chain: merge, deploy, test; rehearse locally with [`examples/relay-drill`](examples/relay-drill/README.en.md) |
| [`req-gate`](packages/req-gate/README.en.md) | The pure logic of the requirement gate, independent of any bot runtime |

More: [How it works and the trade-offs](docs/how-it-works.en.md) · [Self-hosting](docs/self-hosting.en.md) · [Plugin market](market/README.md) · [Release process](release/RELEASING.md) · [Releases (what each version added)](https://github.com/konglong87/bot-mothership/releases)

## Who it is for, and current limits

Teams whose members often exchange information and hand work over; the bigger and more specialised the team, the more it saves. One or two people are fine with a local agent. It is still a pilot: the app must be restarted once after joining; the DS Bot plugin turns on DS Bot's local API and creates a token by relying on DS Bot's file format, until upstream offers a supported interface; the hub runs as a single SQLite instance.

Licensed Apache-2.0, see [`LICENSE`](LICENSE).
