# v1.3.3

中文 · [English](#english)

这一版修的是接力链路（开发 → 审核 → 合并 → 部署 → 测试）在出事时的稳定性：4 处修复，其中 2 处会改变原来的行为，升级前请看「行为变化」。

## 修复

1. **服务 bot（合并 / 部署 / 测试）在母舰连不上时不再很快放弃交付**（接力服务 `relay-bots`）。以前交产物、改状态只重试 3 次、约 2 秒，母舰哪怕只掉线几秒，这一棒的结果就丢了，交接停在「进行中」要等超时扫描才有人知道。现在连不上、超时、5xx、408、429 都会指数退避（第一次等 1 秒，之后翻倍，单次最多 30 秒）持续重试，最多 5 分钟，母舰恢复后把这一棒交上去（先产物、后状态）。新配置项 `retryBudgetMs`（默认 300000，毫秒）可以改这个上限。4xx（母舰明确拒绝）仍然不重试；停止服务时会打断等待；超过上限才放弃，交接留在原状态等母舰的超时扫描。没有做落盘队列：重试期间进程被杀，这一棒仍会丢。
2. **环境锁：卡住的部署不再永远占着环境**（母舰）。
   - 服务把部署交接标成 `blocked` 转人时，原交接现在结案成 `failed`、同时放掉环境锁，排队的同环境部署立刻被放行（以前原交接留在 `blocked`，锁一直占着，第二个部署永远排队）。
   - 所有取消路径都会放锁并拉起排队的部署：后台取消、命令行 `handoff move … cancelled`、超时取消。
   - 母舰每个维护周期（默认 5 秒）还会兜底检查一遍：有排队的部署而锁已经空了，就拉起它（别的进程、别的工具放掉的锁也能在几秒内生效）。
3. **MCP 的 `handoff_transition` 标 `failed` / `blocked`，在接力里和服务通道一样转人**（母舰）。以前 bot 通过 MCP 把审核交接标成失败或阻塞，既没有转人也没有任何通知，看板只显示「失败」，超时也没人管。现在接力里的交接被标 `failed` / `blocked` 会转给负责人并发通知；不属于接力的交接不受影响。
4. **紧急停止解除后，补发期间没能发出的交接消息**（母舰）。以前停止期间派给 bot 的交接，消息被拒后就不再发，解除停止后收件箱里什么也没有，看板还显示「已派发」，要重启母舰才补发。现在暂时性的失败（对方被紧急停止、限速）会在 60 秒后重试，在本进程里解除紧急停止时立刻补发；永久性的失败（收件人不存在、不在白名单、熔断等）仍然不重试。

## 行为变化（请重点看）

- **超时取消后，服务迟到的产物和状态会被拒绝。** 交接超时（默认 30 分钟，接力设置里的「交接超时」）被取消并转人后，如果服务（合并 / 部署 / 测试）又把结果交上来，母舰现在返回 `409 HANDOFF_CANCELLED`，写审计 `relay.late.denied`，链路不会因它推进（以前会接受，链路悄悄走到「测试环境已验收」，而给人的那张交接还悬在那里，负责人收到互相矛盾的通知）。人在后台手工取消了服务正在做的交接，之后服务交上来的结果同样被拒。
  - **代价：一条做得慢的流水线（超过超时时间）的成果会被丢掉**：服务那边其实成功了，但母舰不认，需要人点「重试」再做一遍。**「in_progress 期间用心跳续期超时」这一版没有做。** 在做出来之前，流水线可能超过 30 分钟的团队，请把接力设置里的「交接超时」调大。
  - 只拦服务身份的 merge / deploy / test；审核 bot 迟到的 review、服务自己标 `failed` 之后又交的产物，行为不变。
- **接力里 bot（开发 / 审核）把交接标成 `blocked`，现在会转人，原交接结案成 `failed`。** 以前 bot 可以自己再把 `blocked` 改回 `in_progress`；现在标 `blocked` 就是「做不下去，交给人」，要继续得由负责人改派 / 重试。

## 升级

- **母舰需要升级**（修复 2、3、4 在母舰里）；没有数据库迁移，接口没有新增或删除。
- **接力服务 `relay-bots` 需要单独升级才有修复 1**（母舰升级不会带动它）：服务器上按 `packages/relay-bots/README.md`「在服务器上运行」里的 `relay-upgrade.sh upgrade v1.3.3`。没升级的 relay-bots 仍按旧逻辑，只重试约 2 秒。
- DSH 成员插件、Claude Code、Codex、后台页面没有功能变化（版本号一起升到 1.3.3）。
- 发版前在本机沙盘里（母舰 + 真的合并 / 部署 / 测试 bot）对修复重做了验证：紧急停止期间派发、服务标 blocked、命令行取消、MCP 标 failed / blocked、超时后迟到的部署产物被拒，以及顺向通过、测试打回再通过、测试连续失败转人，都符合预期。

## 安装

插件市场索引、`github:` 命令，或离线安装包 zip（见 Release 附件和 `release/INSTALL.md`）。

---

<a id="english"></a>

# v1.3.3

This release is about how the relay chain (develop → review → merge → deploy → test) behaves when something goes wrong: four fixes, two of which change existing behaviour — please read "Behaviour changes" before upgrading.

## Fixes

1. **Service bots (merge / deploy / test) no longer give up quickly when the mothership is unreachable** (`relay-bots`). Before, delivering an artifact or a state change was retried 3 times in about 2 seconds, so even a few seconds of mothership downtime lost the result and left the handoff `in_progress` until the timeout sweep. Now connection errors, timeouts, 5xx, 408 and 429 are retried with exponential backoff (1 s first, doubling, at most 30 s per wait) for up to 5 minutes, and the result is delivered once the mothership is back (artifact first, then state). The new option `retryBudgetMs` (default 300000, milliseconds) sets that limit. 4xx (an explicit refusal) is still not retried; stopping the service interrupts a wait; after the limit the bot gives up as before and the handoff stays in its state for the mothership's timeout sweep. There is no on-disk queue: if the process is killed while retrying, that result is still lost.
2. **Environment lock: a stuck deploy no longer holds the environment forever** (mothership).
   - When a service marks a deploy handoff `blocked` and the chain goes to a person, the original handoff is now closed as `failed` and the lock is released at once, so a queued deploy for the same environment is let through (before, the original stayed `blocked`, kept the lock, and the second deploy queued forever).
   - Every cancel path releases the lock and wakes the queue: cancel in the admin page, the command line `handoff move … cancelled`, and timeout cancellation.
   - Each mothership maintenance cycle (5 seconds by default) also checks as a safety net: a queued deploy with a free lock is let through (a lock released by another process or tool takes effect within seconds).
3. **MCP `handoff_transition` marking `failed` / `blocked` now hands a relay handoff to a person, like the service channel** (mothership). Before, a bot marking a review handoff failed or blocked over MCP gave no hand-over and no notice; the board only showed "failed" and the timeout never fired. Now a relay handoff marked `failed` / `blocked` goes to the owner with a notice; handoffs outside the relay are unaffected.
4. **After an emergency stop is lifted, handoff messages that could not be sent meanwhile are sent** (mothership). Before, a handoff assigned to a bot during its emergency stop had its message refused and never re-sent: after the stop was lifted the inbox stayed empty and the board kept saying "dispatched" until the mothership was restarted. Now transient failures (the recipient is stopped, rate limiting) are retried after 60 seconds, and lifting the stop in the same process sends them immediately; permanent failures (unknown recipient, not on the allow-list, circuit breaker, …) are still not retried.

## Behaviour changes (please read)

- **After a timeout cancellation, late artifacts and state changes from the service are refused.** When a handoff times out (30 minutes by default, the relay setting "handoff timeout") and is cancelled and handed to a person, a result that the service (merge / deploy / test) delivers afterwards now gets `409 HANDOFF_CANCELLED` and an audit entry `relay.late.denied`, and the chain does not advance because of it (before, it was accepted and the chain quietly ran on to "test environment accepted" while the handoff given to the person stayed open, so the owner got contradictory notices). If a person cancels a handoff the service is working on in the admin page, the result it delivers afterwards is refused for the same reason.
  - **The price: the result of a slow pipeline (longer than the timeout) is thrown away**: the service actually succeeded, but the mothership does not accept it and a person has to press "Retry" to do it again. **Renewing the timeout from a heartbeat while `in_progress` is not part of this release.** Until it is, teams whose pipelines can take longer than 30 minutes should raise the relay setting "handoff timeout".
  - Only the service identity's merge / deploy / test is refused; a review bot's late review, and an artifact delivered after the service itself marked `failed`, behave as before.
- **A bot (developer / reviewer) marking a relay handoff `blocked` now hands it to a person, and the original handoff is closed as `failed`.** Before, a bot could move `blocked` back to `in_progress` itself; now `blocked` means "cannot continue, over to a person", and carrying on takes the owner reassigning or retrying.

## Upgrading

- **The mothership needs an upgrade** (fixes 2, 3 and 4 live there); no database migration, no API added or removed.
- **The relay services (`relay-bots`) need their own upgrade to get fix 1** (upgrading the mothership does not touch them): on the server use `relay-upgrade.sh upgrade v1.3.3` as described in "Running on a server" in `packages/relay-bots/README.md`. A relay-bots that is not upgraded keeps the old logic and still retries for only about 2 seconds.
- The DSH member plugin, Claude Code, Codex and the admin pages have no functional change (their version numbers move to 1.3.3 together).
- Before release the fixes were checked again in a local sandbox (a mothership plus real merge / deploy / test bots): delivery during an emergency stop, a service marking blocked, a command-line cancel, MCP marking failed / blocked, a late deploy artifact after a timeout being refused, plus the forward run, test sent back then passing, and repeated test failures going to a person — all as expected.

## Install

Plugin market index, the `github:` command, or the offline installer zip (see the Release assets and `release/INSTALL.md`).
