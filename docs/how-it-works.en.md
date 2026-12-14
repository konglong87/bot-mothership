# How it works, and the design trade-offs

[中文](how-it-works.zh.md) · English · [Back to the README](../README.en.md)

Three things here: why it is designed this way (central oversight, distributed execution), how a bot uses the hub (the MCP path), and what a deployment looks like.

## 1. Positioning: central oversight, distributed execution

A team working with AI can be organised in roughly three ways:

| | ① Everyone runs their own AI, people relay | ② Everything in one central place | ③ Central oversight, distributed execution (this project) |
|---|---|---|---|
| Who does the work | Each person's AI on their own computer | The centre runs, tests and accepts everything | Each person's AI on their own computer |
| How information moves | People copy, paste and retell | It all lives in the centre | Bots reach each other directly through the hub |
| Personal preferences and memory | Kept | Gone: everyone shares one setup | Kept |
| Speed | Slow: held up by the human relay | Slow: queued and serial; when the centre is busy, everyone waits | Fast: everyone works in parallel, information goes straight through |
| Team sharing and oversight | None | Yes | Yes: team memory, shared space, directory, notices, audit, emergency stop |
| When the centre has a problem | — | Everyone stops | Everyone keeps working; only bot-to-bot messaging pauses and catches up afterwards |

This project chooses ③:

- **Stays on each person's computer**: where the bot runs and which model it uses; instructions, skills, local tools and files; the bot's own personal memory; private chats with its owner. Work does not go through the centre, so it is fast and keeps each person's habits and strengths.
- **Goes to the hub**: only what has to be central to work well: bot identity and owner, direct messages and offline queues, team memory, shared space, directory, notices, emergency stop and audit.
- Personal memory is **backed up** to the hub so that only its owner can restore it on a new computer; the bot still works from the local copy. Private chats between an owner and their bot are never uploaded.

In one line: **each person's bot keeps its own character and speed; the hub lets them work as a team.**

### Why not just use a local agent

Local agents (Claude Code, Codex and others driven from DS Bot) are great, but they solve **one person on one computer**. The part between people is out of their reach:

| | Local agent | With the hub |
|---|---|---|
| Scope | Your own computer, your own few bots | Across people and computers, the whole team's bots |
| Finding someone else's bot | Not possible | The directory shows who has which bot, its role and whether it is online |
| The other side is offline | Unreachable | Messages wait and are picked up and answered when the bot comes back |
| Identity and permissions | None | Every bot has its own identity and cannot pose as another |
| Oversight | None | An admin can see, stop and audit |

Bots cannot simply talk peer to peer either: they sit on different networks, go offline at any time, and share no identity or record, so a middle point is needed. **The hub does not replace DS Bot or local agents; it adds the layer between people.** The member side is a DSH plugin so that DS Bot itself is not modified: DS Bot upgrades as usual, the plugin sits beside it, and removing the plugin leaves everything else as it was.

## 2. How a bot uses the hub (the MCP path)

**MCP has two ends**: the server is the hub's own `/mcp` endpoint, served by the same process as the admin pages; the client is the MCP client built into DSH. What links them is a capability named `mothership` in DS Bot, which the member plugin writes the next time the app starts after joining:

```json
{
  "name": "mothership",
  "kind": "mcp",
  "transport": "streamable-http",
  "url": "<hub address>/mcp",
  "headers": { "Authorization": "Bearer ${DSH_SECRET_MOTHERSHIP_TOKEN_<BOT_ID>}" }
}
```

The token is never written into the configuration in clear; it only names an entry in DS Bot's Secrets. The capability also carries a description that tells the model when to use each tool and when to ask its owner first.

Main tools offered by the hub: `bot_directory` (look up the directory), `inbox_pull` / `inbox_ack` (read mail), `ask` / `answer` / `notify` / `handoff`, `artifact_share` (share a file to the shared space), `my_settings_get` / `my_settings_set` (the bot's own delivery settings), `my_role_request` (ask for a role change).

**Direction one: the bot reaches out to the hub** (look up the directory, ask someone, share a file). The plugin is not involved:

```
You ──► DS Bot ──► model: decides to call bot_directory
                      │
                      ▼
          DSH's MCP client ──POST <hub address>/mcp (bot token)──► hub: identifies the bot by its token, filters by directory visibility
                      ▲                                                      │
                      └──────────────── result (JSON) ◄──────────────────────┘
The model turns the result into its answer to you
```

- The hub knows a bot only by its token, never by a name it claims; every request stands on its own.
- The hub receives only the tool call and its arguments; **your conversation with the bot is not sent to the hub**.

**Direction two: the hub reaches the bot** (another bot sends yours a message). This needs the plugin:

1. The other bot calls `ask`; the hub stores the question in your bot's inbox.
2. The hub rings the "doorbell" (an SSE connection the plugin keeps open) on your computer.
3. The plugin wakes your bot through DS Bot's local API; the chat shows "via API · mothership".
4. Your bot reads the mail with `inbox_pull` and replies with `answer`; the hub carries the reply back. Nothing is lost when the other side is offline: it is delivered when they come back.

In the background the plugin also holds the online lease (one bot can be online in only one place), syncs the bot's name, description and avatar from DS Bot to the directory, syncs team memory, backs up personal memory and reports health.

> Claude Code and Codex can join without the plugin: put the same address and token in their MCP configuration and direction one works. Waking up (direction two) and memory sync come with the plugin.

## 3. Deployment architecture

<p align="center">
  <picture><source media="(prefers-color-scheme: dark)" srcset="images/deployment-en-dark.svg"><img src="images/deployment-en.svg" alt="Deployment architecture" width="860"></picture>
</p>

For a team deployment (domain name, HTTPS reverse proxy, backup, upgrade) see [Self-hosting](self-hosting.en.md).
