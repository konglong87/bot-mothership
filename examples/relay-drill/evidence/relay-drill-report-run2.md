# 接力链路演练报告 / Relay drill report

- 母舰 / mothership: http://127.0.0.1:18701
- 仓库 / repo: toy-app（测试分支 / test branch `dev-test`，测试环境 / test env http://127.0.0.1:18080）
- 开始 / started: 2026-12-08T02:00:52.677Z　运行标记 / run tag: `1ypj9`
- 结果 / result: **9/9 通过 passed** ✅　总耗时 / total 129.7s

| 场景 Scenario | 结果 Result | 耗时 Time | 说明 Note |
|---|---|---|---|
| A. Forward, one pass | ✅ 通过 pass | 5.6s |  |
| B. Review sends it back → rework → forward | ✅ 通过 pass | 5.6s |  |
| C. End-to-end test sends it back → rework → forward | ✅ 通过 pass | 11.9s |  |
| D. Test keeps failing → stop and hand to a person (limit 3, then limit 2) | ✅ 通过 pass | 45.5s |  |
| E. Someone tries to merge on an old verdict while the commit has changed | ✅ 通过 pass | 8.7s |  |
| F. Two work items reach deployment together | ✅ 通过 pass | 15.0s |  |
| G. Merge conflict → back to the developer → forward | ✅ 通过 pass | 10.5s |  |
| H. Gate settings: merge automatic, deployment needs a person; rejecting a gate goes to a person | ✅ 通过 pass | 12.0s |  |
| I. A step has nobody answering (reviewer offline) → no deadlock | ✅ 通过 pass | 14.8s |  |

## 场景 A：Forward, one pass

结果 / result: ✅ 通过 pass　耗时 / time: 5.6s　工作项 / work items: `TOY-1.A.1ypj9`

步骤 / steps:

- ✅ prepare: reset the test branch, flags, settings and scripts _(0.1s)_
- ✅ open work item TOY-1 _(0.0s)_
- ✅ dev bot delivers an mr (commit pushed to the remote) _(1.3s)_
- ✅ reviewer passes that commit _(0.0s)_
- ✅ the chain stops and waits for the owner before merging (human gate) _(1.2s)_
- ✅ the owner confirms the merge of 7ed6f15 _(0.0s)_
- ✅ merge bot merges into the test branch _(1.0s)_
- ✅ deploy bot deploys the merged version to the test environment _(0.8s)_
- ✅ test bot tests and passes _(1.2s)_
- ✅ work item is finished and the owner is told _(0.0s)_
- ✅ nothing else happened: one round of each, no deploy gate, the fix is live _(0.0s)_

时间线 / timeline:

```
+   0.0s  person:drill-admin       handoff HO-TOY-1.A.1ypj9-1 → service:drill-dev (dev), round 1, inputs TOY-1.A.1ypj9/plan@v1
+   0.0s  bot:router               handoff HO-TOY-1.A.1ypj9-1 (dev) new → routed: 开发方案已确认，交给开发（没有可派的 bot，派给服务 drill-dev）
+   0.0s  human                    opened work item TOY-1.A.1ypj9 (TOY-1)
+   0.3s  service:drill-dev        handoff HO-TOY-1.A.1ypj9-1 (dev) routed → in_progress: 服务领取
+   0.9s  artifact                 TOY-1.A.1ypj9/mr@v1 (sha 7ed6f15) — now draft
+   0.9s  bot:router               handoff HO-TOY-1.A.1ypj9-2 → service:drill-review (review), round 1, inputs TOY-1.A.1ypj9/mr@v1
+   0.9s  bot:router               handoff HO-TOY-1.A.1ypj9-2 (review) new → routed: MR 已产出，交给审核（没有可派的 bot，派给服务 drill-review）
+   0.9s  service:drill-dev        handoff HO-TOY-1.A.1ypj9-1 (dev) in_progress → done: dev finished
+   1.2s  service:drill-review     handoff HO-TOY-1.A.1ypj9-2 (review) routed → in_progress: 服务领取
+   1.2s  artifact                 TOY-1.A.1ypj9/review@v1 (pass, sha 7ed6f15) — now draft
+   1.2s  bot:router               handoff HO-TOY-1.A.1ypj9-2 (review) in_progress → done: TOY-1.A.1ypj9/review@v1 已交，这一棒结案
+   1.2s  gate                     GT-TOY-1.A.1ypj9-1 merge gate for 7ed6f15 — now confirmed
+   2.5s  bot:router               handoff HO-TOY-1.A.1ypj9-3 → service:relay-merge (merge), round 1, inputs TOY-1.A.1ypj9/mr@v1 TOY-1.A.1ypj9/review@v1
+   2.5s  bot:router               handoff HO-TOY-1.A.1ypj9-3 (merge) new → routed: GT-TOY-1.A.1ypj9-1 已确认，交给合并（合并到 dev-test）
+   2.5s  human                    confirmed merge gate GT-TOY-1.A.1ypj9-1 (commit 7ed6f15)
+   2.6s  service:relay-merge      handoff HO-TOY-1.A.1ypj9-3 (merge) routed → in_progress: 服务领取
+   3.1s  artifact                 TOY-1.A.1ypj9/merge@v1 (merged, sha 7ed6f15, merged 307d323) — now draft
+   3.1s  bot:router               handoff HO-TOY-1.A.1ypj9-3 (merge) in_progress → done: TOY-1.A.1ypj9/merge@v1 已交，这一棒结案
+   3.1s  gate                     GT-TOY-1.A.1ypj9-2 deploy gate for 7ed6f15 (released by the mothership itself) — now confirmed
+   3.2s  bot:router               handoff HO-TOY-1.A.1ypj9-4 → service:relay-deploy (deploy), round 1, inputs TOY-1.A.1ypj9/mr@v1 TOY-1.A.1ypj9/merge@v1
+   3.2s  bot:router               handoff HO-TOY-1.A.1ypj9-4 (deploy) new → routed: GT-TOY-1.A.1ypj9-2 按设置自动放行，交给部署（test，版本 307d3239）
+   3.4s  service:relay-deploy     handoff HO-TOY-1.A.1ypj9-4 (deploy) routed → in_progress: 服务领取
+   4.2s  artifact                 TOY-1.A.1ypj9/deploy@v1 (ok, sha 7ed6f15, version 307d323) — now draft
+   4.2s  bot:router               handoff HO-TOY-1.A.1ypj9-5 → service:relay-test (test), round 1, inputs TOY-1.A.1ypj9/mr@v1 TOY-1.A.1ypj9/deploy@v1 TOY-1.A.1ypj9/merge@v1
+   4.2s  bot:router               handoff HO-TOY-1.A.1ypj9-5 (test) new → routed: 已部署到 test（版本 307d3239），交给端到端测试
+   4.2s  bot:router               handoff HO-TOY-1.A.1ypj9-4 (deploy) in_progress → done: TOY-1.A.1ypj9/deploy@v1 已交，这一棒结案
+   4.6s  service:relay-test       handoff HO-TOY-1.A.1ypj9-5 (test) routed → in_progress: 服务领取
+   5.4s  artifact                 TOY-1.A.1ypj9/test@v1 (pass, sha 7ed6f15, version 307d323) — now draft
+   5.4s  bot:router               handoff HO-TOY-1.A.1ypj9-5 (test) in_progress → done: TOY-1.A.1ypj9/test@v1 已交，这一棒结案
```

## 场景 B：Review sends it back → rework → forward

结果 / result: ✅ 通过 pass　耗时 / time: 5.6s　工作项 / work items: `TOY-1.B.1ypj9`

步骤 / steps:

- ✅ prepare: reset the test branch, flags, settings and scripts _(0.1s)_
- ✅ open work item TOY-1 (reviewer script: changes, then pass) _(0.0s)_
- ✅ dev bot delivers the first mr _(0.8s)_
- ✅ reviewer asks for changes _(0.4s)_
- ✅ the work goes back to the dev bot with the review attached _(0.0s)_
- ✅ dev bot pushes a new commit and delivers a new mr _(0.9s)_
- ✅ the old review is void; the new commit is reviewed again and passes _(0.0s)_
- ✅ no gate or merge ever existed for the old commit _(0.0s)_
- ✅ the owner confirms the merge of 944785f _(0.0s)_
- ✅ merge bot merges into the test branch _(1.3s)_
- ✅ deploy bot deploys the merged version to the test environment _(0.8s)_
- ✅ test bot tests and passes _(1.2s)_
- ✅ work item is finished and the owner is told _(0.0s)_
- ✅ exactly two review rounds _(0.0s)_

时间线 / timeline:

```
+   0.0s  person:drill-admin       handoff HO-TOY-1.B.1ypj9-1 → service:drill-dev (dev), round 1, inputs TOY-1.B.1ypj9/plan@v1
+   0.0s  bot:router               handoff HO-TOY-1.B.1ypj9-1 (dev) new → routed: 开发方案已确认，交给开发（没有可派的 bot，派给服务 drill-dev）
+   0.0s  human                    opened work item TOY-1.B.1ypj9 (TOY-1)
+   0.3s  service:drill-dev        handoff HO-TOY-1.B.1ypj9-1 (dev) routed → in_progress: 服务领取
+   0.8s  artifact                 TOY-1.B.1ypj9/mr@v1 (sha b8a1a06) — now draft
+   0.8s  bot:router               handoff HO-TOY-1.B.1ypj9-2 → service:drill-review (review), round 1, inputs TOY-1.B.1ypj9/mr@v1
+   0.8s  bot:router               handoff HO-TOY-1.B.1ypj9-2 (review) new → routed: MR 已产出，交给审核（没有可派的 bot，派给服务 drill-review）
+   0.8s  service:drill-dev        handoff HO-TOY-1.B.1ypj9-1 (dev) in_progress → done: dev finished
+   1.1s  service:drill-review     handoff HO-TOY-1.B.1ypj9-2 (review) routed → in_progress: 服务领取
+   1.1s  artifact                 TOY-1.B.1ypj9/review@v1 (changes, sha b8a1a06) — now superseded
+   1.1s  bot:router               handoff HO-TOY-1.B.1ypj9-2 (review) in_progress → done: TOY-1.B.1ypj9/review@v1 已交，这一棒结案
+   1.1s  bot:router               handoff HO-TOY-1.B.1ypj9-3 → service:drill-dev (dev), round 2, inputs TOY-1.B.1ypj9/mr@v1 TOY-1.B.1ypj9/review@v1
+   1.1s  bot:router               handoff HO-TOY-1.B.1ypj9-3 (dev) new → routed: 审核要求修改（第 1/3 轮），退回开发
+   1.3s  service:drill-dev        handoff HO-TOY-1.B.1ypj9-3 (dev) routed → in_progress: 服务领取
+   1.7s  artifact                 TOY-1.B.1ypj9/mr@v2 (sha 944785f) — now draft
+   1.7s  bot:router               handoff HO-TOY-1.B.1ypj9-3 (dev) in_progress → done: 开发已交新的 TOY-1.B.1ypj9/mr@v2，返工结案
+   1.8s  bot:router               handoff HO-TOY-1.B.1ypj9-4 → service:drill-review (review), round 2, inputs TOY-1.B.1ypj9/mr@v2
+   1.8s  bot:router               handoff HO-TOY-1.B.1ypj9-4 (review) new → routed: MR 已产出，交给审核（没有可派的 bot，派给服务 drill-review）
+   2.0s  service:drill-review     handoff HO-TOY-1.B.1ypj9-4 (review) routed → in_progress: 服务领取
+   2.0s  artifact                 TOY-1.B.1ypj9/review@v2 (pass, sha 944785f) — now draft
+   2.0s  bot:router               handoff HO-TOY-1.B.1ypj9-4 (review) in_progress → done: TOY-1.B.1ypj9/review@v2 已交，这一棒结案
+   2.0s  gate                     GT-TOY-1.B.1ypj9-1 merge gate for 944785f — now confirmed
+   2.1s  bot:router               handoff HO-TOY-1.B.1ypj9-5 → service:relay-merge (merge), round 1, inputs TOY-1.B.1ypj9/mr@v2 TOY-1.B.1ypj9/review@v2
+   2.1s  bot:router               handoff HO-TOY-1.B.1ypj9-5 (merge) new → routed: GT-TOY-1.B.1ypj9-1 已确认，交给合并（合并到 dev-test）
+   2.1s  human                    confirmed merge gate GT-TOY-1.B.1ypj9-1 (commit 944785f)
+   2.6s  service:relay-merge      handoff HO-TOY-1.B.1ypj9-5 (merge) routed → in_progress: 服务领取
+   3.2s  artifact                 TOY-1.B.1ypj9/merge@v1 (merged, sha 944785f, merged 56facac) — now draft
+   3.2s  bot:router               handoff HO-TOY-1.B.1ypj9-5 (merge) in_progress → done: TOY-1.B.1ypj9/merge@v1 已交，这一棒结案
+   3.2s  gate                     GT-TOY-1.B.1ypj9-2 deploy gate for 944785f (released by the mothership itself) — now confirmed
+   3.2s  bot:router               handoff HO-TOY-1.B.1ypj9-6 → service:relay-deploy (deploy), round 1, inputs TOY-1.B.1ypj9/mr@v2 TOY-1.B.1ypj9/merge@v1
+   3.2s  bot:router               handoff HO-TOY-1.B.1ypj9-6 (deploy) new → routed: GT-TOY-1.B.1ypj9-2 按设置自动放行，交给部署（test，版本 56facac5）
+   3.3s  service:relay-deploy     handoff HO-TOY-1.B.1ypj9-6 (deploy) routed → in_progress: 服务领取
+   4.1s  artifact                 TOY-1.B.1ypj9/deploy@v1 (ok, sha 944785f, version 56facac) — now draft
+   4.1s  bot:router               handoff HO-TOY-1.B.1ypj9-7 → service:relay-test (test), round 1, inputs TOY-1.B.1ypj9/mr@v2 TOY-1.B.1ypj9/deploy@v1 TOY-1.B.1ypj9/merge@v1
+   4.1s  bot:router               handoff HO-TOY-1.B.1ypj9-7 (test) new → routed: 已部署到 test（版本 56facac5），交给端到端测试
+   4.1s  bot:router               handoff HO-TOY-1.B.1ypj9-6 (deploy) in_progress → done: TOY-1.B.1ypj9/deploy@v1 已交，这一棒结案
+   4.8s  service:relay-test       handoff HO-TOY-1.B.1ypj9-7 (test) routed → in_progress: 服务领取
+   5.3s  artifact                 TOY-1.B.1ypj9/test@v1 (pass, sha 944785f, version 56facac) — now draft
+   5.3s  bot:router               handoff HO-TOY-1.B.1ypj9-7 (test) in_progress → done: TOY-1.B.1ypj9/test@v1 已交，这一棒结案
```

## 场景 C：End-to-end test sends it back → rework → forward

结果 / result: ✅ 通过 pass　耗时 / time: 11.9s　工作项 / work items: `TOY-2.C.1ypj9`

步骤 / steps:

- ✅ prepare: reset the test branch, flags, settings and scripts _(0.1s)_
- ✅ open work item TOY-2 (dev bot gets it right on the 2nd attempt) _(0.0s)_
- ✅ dev bot delivers the first (wrong) mr _(1.2s)_
- ✅ review passes, owner confirms the merge _(0.4s)_
- ✅ merge and deploy succeed _(2.2s)_
- ✅ the end-to-end test fails and says why (steps) _(2.8s)_
- ✅ the work goes back to the dev bot with the test result; it pushes a new commit _(1.2s)_
- ✅ all old conclusions (review, merge, deploy, test of the old commit) are void _(0.0s)_
- ✅ new review → new gate for the new commit _(0.0s)_
- ✅ the owner confirms the merge of f25d76f _(0.0s)_
- ✅ merge bot merges into the test branch _(1.4s)_
- ✅ deploy bot deploys the merged version to the test environment _(1.2s)_
- ✅ test bot tests and passes _(1.2s)_
- ✅ work item is finished and the owner is told _(0.0s)_
- ✅ the second round really used the new commit, and the fix is live _(0.1s)_

时间线 / timeline:

```
+   0.0s  person:drill-admin       handoff HO-TOY-2.C.1ypj9-1 → service:drill-dev (dev), round 1, inputs TOY-2.C.1ypj9/plan@v1
+   0.0s  bot:router               handoff HO-TOY-2.C.1ypj9-1 (dev) new → routed: 开发方案已确认，交给开发（没有可派的 bot，派给服务 drill-dev）
+   0.0s  human                    opened work item TOY-2.C.1ypj9 (TOY-2)
+   0.5s  service:drill-dev        handoff HO-TOY-2.C.1ypj9-1 (dev) routed → in_progress: 服务领取
+   1.0s  artifact                 TOY-2.C.1ypj9/mr@v1 (sha 9749405) — now draft
+   1.0s  bot:router               handoff HO-TOY-2.C.1ypj9-2 → service:drill-review (review), round 1, inputs TOY-2.C.1ypj9/mr@v1
+   1.0s  bot:router               handoff HO-TOY-2.C.1ypj9-2 (review) new → routed: MR 已产出，交给审核（没有可派的 bot，派给服务 drill-review）
+   1.0s  service:drill-dev        handoff HO-TOY-2.C.1ypj9-1 (dev) in_progress → done: dev finished
+   1.4s  service:drill-review     handoff HO-TOY-2.C.1ypj9-2 (review) routed → in_progress: 服务领取
+   1.4s  artifact                 TOY-2.C.1ypj9/review@v1 (pass, sha 9749405) — now superseded
+   1.4s  bot:router               handoff HO-TOY-2.C.1ypj9-2 (review) in_progress → done: TOY-2.C.1ypj9/review@v1 已交，这一棒结案
+   1.4s  gate                     GT-TOY-2.C.1ypj9-1 merge gate for 9749405 — now confirmed
+   1.6s  bot:router               handoff HO-TOY-2.C.1ypj9-3 → service:relay-merge (merge), round 1, inputs TOY-2.C.1ypj9/mr@v1 TOY-2.C.1ypj9/review@v1
+   1.6s  bot:router               handoff HO-TOY-2.C.1ypj9-3 (merge) new → routed: GT-TOY-2.C.1ypj9-1 已确认，交给合并（合并到 dev-test）
+   1.6s  human                    confirmed merge gate GT-TOY-2.C.1ypj9-1 (commit 9749405)
+   1.7s  service:relay-merge      handoff HO-TOY-2.C.1ypj9-3 (merge) routed → in_progress: 服务领取
+   2.2s  artifact                 TOY-2.C.1ypj9/merge@v1 (merged, sha 9749405, merged f579d5f) — now superseded
+   2.2s  bot:router               handoff HO-TOY-2.C.1ypj9-3 (merge) in_progress → done: TOY-2.C.1ypj9/merge@v1 已交，这一棒结案
+   2.2s  gate                     GT-TOY-2.C.1ypj9-2 deploy gate for 9749405 (released by the mothership itself) — now confirmed
+   2.2s  bot:router               handoff HO-TOY-2.C.1ypj9-4 → service:relay-deploy (deploy), round 1, inputs TOY-2.C.1ypj9/mr@v1 TOY-2.C.1ypj9/merge@v1
+   2.2s  bot:router               handoff HO-TOY-2.C.1ypj9-4 (deploy) new → routed: GT-TOY-2.C.1ypj9-2 按设置自动放行，交给部署（test，版本 f579d5fc）
+   2.7s  service:relay-deploy     handoff HO-TOY-2.C.1ypj9-4 (deploy) routed → in_progress: 服务领取
+   3.5s  artifact                 TOY-2.C.1ypj9/deploy@v1 (ok, sha 9749405, version f579d5f) — now superseded
+   3.5s  bot:router               handoff HO-TOY-2.C.1ypj9-5 → service:relay-test (test), round 1, inputs TOY-2.C.1ypj9/mr@v1 TOY-2.C.1ypj9/deploy@v1 TOY-2.C.1ypj9/merge@v1
+   3.5s  bot:router               handoff HO-TOY-2.C.1ypj9-5 (test) new → routed: 已部署到 test（版本 f579d5fc），交给端到端测试
+   3.5s  bot:router               handoff HO-TOY-2.C.1ypj9-4 (deploy) in_progress → done: TOY-2.C.1ypj9/deploy@v1 已交，这一棒结案
+   3.8s  service:relay-test       handoff HO-TOY-2.C.1ypj9-5 (test) routed → in_progress: 服务领取
+   6.6s  artifact                 TOY-2.C.1ypj9/test@v1 (fail, sha 9749405, version f579d5f) — now superseded
+   6.6s  bot:router               handoff HO-TOY-2.C.1ypj9-5 (test) in_progress → done: TOY-2.C.1ypj9/test@v1 已交，这一棒结案
+   6.6s  bot:router               handoff HO-TOY-2.C.1ypj9-6 → service:drill-dev (dev), round 2, inputs TOY-2.C.1ypj9/mr@v1 TOY-2.C.1ypj9/test@v1
+   6.6s  bot:router               handoff HO-TOY-2.C.1ypj9-6 (dev) new → routed: 端到端测试不通过（第 1/3 轮）：第 3 步「save a reading and see it in the list」失败：#list li：期望文字包含「d628671240」，实际：没有匹配的元素
+   7.0s  service:drill-dev        handoff HO-TOY-2.C.1ypj9-6 (dev) routed → in_progress: 服务领取
+   7.5s  artifact                 TOY-2.C.1ypj9/mr@v2 (sha f25d76f) — now draft
+   7.5s  bot:router               handoff HO-TOY-2.C.1ypj9-6 (dev) in_progress → done: 开发已交新的 TOY-2.C.1ypj9/mr@v2，返工结案
+   7.6s  bot:router               handoff HO-TOY-2.C.1ypj9-7 → service:drill-review (review), round 2, inputs TOY-2.C.1ypj9/mr@v2
+   7.6s  bot:router               handoff HO-TOY-2.C.1ypj9-7 (review) new → routed: MR 已产出，交给审核（没有可派的 bot，派给服务 drill-review）
+   7.9s  service:drill-review     handoff HO-TOY-2.C.1ypj9-7 (review) routed → in_progress: 服务领取
+   7.9s  artifact                 TOY-2.C.1ypj9/review@v2 (pass, sha f25d76f) — now draft
+   7.9s  bot:router               handoff HO-TOY-2.C.1ypj9-7 (review) in_progress → done: TOY-2.C.1ypj9/review@v2 已交，这一棒结案
+   7.9s  gate                     GT-TOY-2.C.1ypj9-3 merge gate for f25d76f — now confirmed
+   7.9s  bot:router               handoff HO-TOY-2.C.1ypj9-8 → service:relay-merge (merge), round 1, inputs TOY-2.C.1ypj9/mr@v2 TOY-2.C.1ypj9/review@v2
+   7.9s  bot:router               handoff HO-TOY-2.C.1ypj9-8 (merge) new → routed: GT-TOY-2.C.1ypj9-3 已确认，交给合并（合并到 dev-test）
+   7.9s  human                    confirmed merge gate GT-TOY-2.C.1ypj9-3 (commit f25d76f)
+   8.4s  service:relay-merge      handoff HO-TOY-2.C.1ypj9-8 (merge) routed → in_progress: 服务领取
+   8.9s  artifact                 TOY-2.C.1ypj9/merge@v2 (merged, sha f25d76f, merged 8010bc6) — now draft
+   8.9s  bot:router               handoff HO-TOY-2.C.1ypj9-8 (merge) in_progress → done: TOY-2.C.1ypj9/merge@v2 已交，这一棒结案
+   8.9s  gate                     GT-TOY-2.C.1ypj9-4 deploy gate for f25d76f (released by the mothership itself) — now confirmed
+   8.9s  bot:router               handoff HO-TOY-2.C.1ypj9-9 → service:relay-deploy (deploy), round 1, inputs TOY-2.C.1ypj9/mr@v2 TOY-2.C.1ypj9/merge@v2
+   8.9s  bot:router               handoff HO-TOY-2.C.1ypj9-9 (deploy) new → routed: GT-TOY-2.C.1ypj9-4 按设置自动放行，交给部署（test，版本 8010bc6d）
+   9.4s  service:relay-deploy     handoff HO-TOY-2.C.1ypj9-9 (deploy) routed → in_progress: 服务领取
+  10.2s  artifact                 TOY-2.C.1ypj9/deploy@v2 (ok, sha f25d76f, version 8010bc6) — now draft
+  10.2s  bot:router               handoff HO-TOY-2.C.1ypj9-10 → service:relay-test (test), round 1, inputs TOY-2.C.1ypj9/mr@v2 TOY-2.C.1ypj9/deploy@v2 TOY-2.C.1ypj9/merge@v2
+  10.2s  bot:router               handoff HO-TOY-2.C.1ypj9-10 (test) new → routed: 已部署到 test（版本 8010bc6d），交给端到端测试
+  10.2s  bot:router               handoff HO-TOY-2.C.1ypj9-9 (deploy) in_progress → done: TOY-2.C.1ypj9/deploy@v2 已交，这一棒结案
+  10.7s  service:relay-test       handoff HO-TOY-2.C.1ypj9-10 (test) routed → in_progress: 服务领取
+  11.5s  artifact                 TOY-2.C.1ypj9/test@v2 (pass, sha f25d76f, version 8010bc6) — now draft
+  11.5s  bot:router               handoff HO-TOY-2.C.1ypj9-10 (test) in_progress → done: TOY-2.C.1ypj9/test@v2 已交，这一棒结案
```

## 场景 D：Test keeps failing → stop and hand to a person (limit 3, then limit 2)

结果 / result: ✅ 通过 pass　耗时 / time: 45.5s　工作项 / work items: `TOY-2.D3.1ypj9`, `TOY-2.D2.1ypj9`

步骤 / steps:

- ✅ prepare: reset the test branch, flags, settings and scripts _(0.2s)_
- ✅ open work item TOY-2 (the dev bot never gets it right); test rounds limit = 3 _(0.1s)_
- ✅ run the loop until the chain stops by itself (at most 4 rounds) _(24.3s)_
- ✅ the chain stopped after 3 failed tests and the work item went to a person _(1.6s)_
- ✅ every round left its reason (steps) for the person to read _(0.0s)_
- ✅ start over: test branch back to main, dev bot script reset _(0.2s)_
- ✅ open work item TOY-2 (the dev bot never gets it right); test rounds limit = 2 _(0.1s)_
- ✅ run the loop until the chain stops by itself (at most 3 rounds) _(17.4s)_
- ✅ the chain stopped after 2 failed tests and the work item went to a person _(1.6s)_
- ✅ every round left its reason (steps) for the person to read _(0.0s)_

时间线 / timeline:

```
+   0.0s  person:drill-admin       handoff HO-TOY-2.D3.1ypj9-1 → service:drill-dev (dev), round 1, inputs TOY-2.D3.1ypj9/plan@v1
+   0.0s  bot:router               handoff HO-TOY-2.D3.1ypj9-1 (dev) new → routed: 开发方案已确认，交给开发（没有可派的 bot，派给服务 drill-dev）
+   0.0s  human                    opened work item TOY-2.D3.1ypj9 (TOY-2)
+   0.3s  service:drill-dev        handoff HO-TOY-2.D3.1ypj9-1 (dev) routed → in_progress: 服务领取
+   1.3s  artifact                 TOY-2.D3.1ypj9/mr@v1 (sha 8921fb4) — now draft
+   1.3s  bot:router               handoff HO-TOY-2.D3.1ypj9-2 → service:drill-review (review), round 1, inputs TOY-2.D3.1ypj9/mr@v1
+   1.3s  bot:router               handoff HO-TOY-2.D3.1ypj9-2 (review) new → routed: MR 已产出，交给审核（没有可派的 bot，派给服务 drill-review）
+   1.3s  service:drill-dev        handoff HO-TOY-2.D3.1ypj9-1 (dev) in_progress → done: dev finished
+   1.5s  service:drill-review     handoff HO-TOY-2.D3.1ypj9-2 (review) routed → in_progress: 服务领取
+   1.5s  artifact                 TOY-2.D3.1ypj9/review@v1 (pass, sha 8921fb4) — now superseded
+   1.5s  bot:router               handoff HO-TOY-2.D3.1ypj9-2 (review) in_progress → done: TOY-2.D3.1ypj9/review@v1 已交，这一棒结案
+   1.5s  gate                     GT-TOY-2.D3.1ypj9-1 merge gate for 8921fb4 — now confirmed
+   1.7s  bot:router               handoff HO-TOY-2.D3.1ypj9-3 → service:relay-merge (merge), round 1, inputs TOY-2.D3.1ypj9/mr@v1 TOY-2.D3.1ypj9/review@v1
+   1.7s  bot:router               handoff HO-TOY-2.D3.1ypj9-3 (merge) new → routed: GT-TOY-2.D3.1ypj9-1 已确认，交给合并（合并到 dev-test）
+   1.7s  human                    confirmed merge gate GT-TOY-2.D3.1ypj9-1 (round 1)
+   2.1s  service:relay-merge      handoff HO-TOY-2.D3.1ypj9-3 (merge) routed → in_progress: 服务领取
+   3.1s  artifact                 TOY-2.D3.1ypj9/merge@v1 (merged, sha 8921fb4, merged d12c18d) — now superseded
+   3.1s  bot:router               handoff HO-TOY-2.D3.1ypj9-3 (merge) in_progress → done: TOY-2.D3.1ypj9/merge@v1 已交，这一棒结案
+   3.1s  gate                     GT-TOY-2.D3.1ypj9-2 deploy gate for 8921fb4 (released by the mothership itself) — now confirmed
+   3.1s  bot:router               handoff HO-TOY-2.D3.1ypj9-4 → service:relay-deploy (deploy), round 1, inputs TOY-2.D3.1ypj9/mr@v1 TOY-2.D3.1ypj9/merge@v1
+   3.1s  bot:router               handoff HO-TOY-2.D3.1ypj9-4 (deploy) new → routed: GT-TOY-2.D3.1ypj9-2 按设置自动放行，交给部署（test，版本 d12c18da）
+   3.5s  service:relay-deploy     handoff HO-TOY-2.D3.1ypj9-4 (deploy) routed → in_progress: 服务领取
+   4.5s  artifact                 TOY-2.D3.1ypj9/deploy@v1 (ok, sha 8921fb4, version d12c18d) — now superseded
+   4.5s  bot:router               handoff HO-TOY-2.D3.1ypj9-5 → service:relay-test (test), round 1, inputs TOY-2.D3.1ypj9/mr@v1 TOY-2.D3.1ypj9/deploy@v1 TOY-2.D3.1ypj9/merge@v1
+   4.5s  bot:router               handoff HO-TOY-2.D3.1ypj9-5 (test) new → routed: 已部署到 test（版本 d12c18da），交给端到端测试
+   4.5s  bot:router               handoff HO-TOY-2.D3.1ypj9-4 (deploy) in_progress → done: TOY-2.D3.1ypj9/deploy@v1 已交，这一棒结案
+   4.7s  service:relay-test       handoff HO-TOY-2.D3.1ypj9-5 (test) routed → in_progress: 服务领取
+   7.6s  artifact                 TOY-2.D3.1ypj9/test@v1 (fail, sha 8921fb4, version d12c18d) — now superseded
+   7.6s  bot:router               handoff HO-TOY-2.D3.1ypj9-5 (test) in_progress → done: TOY-2.D3.1ypj9/test@v1 已交，这一棒结案
+   7.6s  bot:router               handoff HO-TOY-2.D3.1ypj9-6 → service:drill-dev (dev), round 2, inputs TOY-2.D3.1ypj9/mr@v1 TOY-2.D3.1ypj9/test@v1
+   7.6s  bot:router               handoff HO-TOY-2.D3.1ypj9-6 (dev) new → routed: 端到端测试不通过（第 1/3 轮）：第 3 步「save a reading and see it in the list」失败：#list li：期望文字包含「64e5ac02f6」，实际：没有匹配的元素
+   7.9s  service:drill-dev        handoff HO-TOY-2.D3.1ypj9-6 (dev) routed → in_progress: 服务领取
+   8.9s  artifact                 TOY-2.D3.1ypj9/mr@v2 (sha 0c6965a) — now draft
+   8.9s  bot:router               handoff HO-TOY-2.D3.1ypj9-6 (dev) in_progress → done: 开发已交新的 TOY-2.D3.1ypj9/mr@v2，返工结案
+   9.0s  bot:router               handoff HO-TOY-2.D3.1ypj9-7 → service:drill-review (review), round 2, inputs TOY-2.D3.1ypj9/mr@v2
+   9.0s  bot:router               handoff HO-TOY-2.D3.1ypj9-7 (review) new → routed: MR 已产出，交给审核（没有可派的 bot，派给服务 drill-review）
+   9.4s  service:drill-review     handoff HO-TOY-2.D3.1ypj9-7 (review) routed → in_progress: 服务领取
+   9.4s  artifact                 TOY-2.D3.1ypj9/review@v2 (pass, sha 0c6965a) — now superseded
+   9.4s  bot:router               handoff HO-TOY-2.D3.1ypj9-7 (review) in_progress → done: TOY-2.D3.1ypj9/review@v2 已交，这一棒结案
+   9.4s  gate                     GT-TOY-2.D3.1ypj9-3 merge gate for 0c6965a — now confirmed
+   9.7s  bot:router               handoff HO-TOY-2.D3.1ypj9-8 → service:relay-merge (merge), round 1, inputs TOY-2.D3.1ypj9/mr@v2 TOY-2.D3.1ypj9/review@v2
+   9.7s  bot:router               handoff HO-TOY-2.D3.1ypj9-8 (merge) new → routed: GT-TOY-2.D3.1ypj9-3 已确认，交给合并（合并到 dev-test）
+   9.7s  human                    confirmed merge gate GT-TOY-2.D3.1ypj9-3 (round 2)
+  10.4s  service:relay-merge      handoff HO-TOY-2.D3.1ypj9-8 (merge) routed → in_progress: 服务领取
+  11.4s  artifact                 TOY-2.D3.1ypj9/merge@v2 (merged, sha 0c6965a, merged 0c17766) — now superseded
+  11.4s  bot:router               handoff HO-TOY-2.D3.1ypj9-8 (merge) in_progress → done: TOY-2.D3.1ypj9/merge@v2 已交，这一棒结案
+  11.4s  gate                     GT-TOY-2.D3.1ypj9-4 deploy gate for 0c6965a (released by the mothership itself) — now confirmed
+  11.4s  bot:router               handoff HO-TOY-2.D3.1ypj9-9 → service:relay-deploy (deploy), round 1, inputs TOY-2.D3.1ypj9/mr@v2 TOY-2.D3.1ypj9/merge@v2
+  11.4s  bot:router               handoff HO-TOY-2.D3.1ypj9-9 (deploy) new → routed: GT-TOY-2.D3.1ypj9-4 按设置自动放行，交给部署（test，版本 0c17766e）
+  11.8s  service:relay-deploy     handoff HO-TOY-2.D3.1ypj9-9 (deploy) routed → in_progress: 服务领取
+  12.8s  artifact                 TOY-2.D3.1ypj9/deploy@v2 (ok, sha 0c6965a, version 0c17766) — now superseded
+  12.8s  bot:router               handoff HO-TOY-2.D3.1ypj9-10 → service:relay-test (test), round 1, inputs TOY-2.D3.1ypj9/mr@v2 TOY-2.D3.1ypj9/deploy@v2 TOY-2.D3.1ypj9/merge@v2
+  12.8s  bot:router               handoff HO-TOY-2.D3.1ypj9-10 (test) new → routed: 已部署到 test（版本 0c17766e），交给端到端测试
+  12.8s  bot:router               handoff HO-TOY-2.D3.1ypj9-9 (deploy) in_progress → done: TOY-2.D3.1ypj9/deploy@v2 已交，这一棒结案
+  12.9s  service:relay-test       handoff HO-TOY-2.D3.1ypj9-10 (test) routed → in_progress: 服务领取
+  15.8s  artifact                 TOY-2.D3.1ypj9/test@v2 (fail, sha 0c6965a, version 0c17766) — now superseded
+  15.8s  bot:router               handoff HO-TOY-2.D3.1ypj9-10 (test) in_progress → done: TOY-2.D3.1ypj9/test@v2 已交，这一棒结案
+  15.8s  bot:router               handoff HO-TOY-2.D3.1ypj9-11 → service:drill-dev (dev), round 3, inputs TOY-2.D3.1ypj9/mr@v2 TOY-2.D3.1ypj9/test@v2
+  15.8s  bot:router               handoff HO-TOY-2.D3.1ypj9-11 (dev) new → routed: 端到端测试不通过（第 2/3 轮）：第 3 步「save a reading and see it in the list」失败：#list li：期望文字包含「45ed91b44b」，实际：没有匹配的元素
+  16.1s  service:drill-dev        handoff HO-TOY-2.D3.1ypj9-11 (dev) routed → in_progress: 服务领取
+  16.9s  artifact                 TOY-2.D3.1ypj9/mr@v3 (sha a18a3f7) — now draft
+  17.0s  bot:router               handoff HO-TOY-2.D3.1ypj9-11 (dev) in_progress → done: 开发已交新的 TOY-2.D3.1ypj9/mr@v3，返工结案
+  17.0s  bot:router               handoff HO-TOY-2.D3.1ypj9-12 → service:drill-review (review), round 3, inputs TOY-2.D3.1ypj9/mr@v3
+  17.0s  bot:router               handoff HO-TOY-2.D3.1ypj9-12 (review) new → routed: MR 已产出，交给审核（没有可派的 bot，派给服务 drill-review）
+  17.4s  service:drill-review     handoff HO-TOY-2.D3.1ypj9-12 (review) routed → in_progress: 服务领取
+  17.4s  artifact                 TOY-2.D3.1ypj9/review@v3 (pass, sha a18a3f7) — now draft
+  17.4s  bot:router               handoff HO-TOY-2.D3.1ypj9-12 (review) in_progress → done: TOY-2.D3.1ypj9/review@v3 已交，这一棒结案
+  17.4s  gate                     GT-TOY-2.D3.1ypj9-5 merge gate for a18a3f7 — now confirmed
+  17.5s  bot:router               handoff HO-TOY-2.D3.1ypj9-13 → service:relay-merge (merge), round 1, inputs TOY-2.D3.1ypj9/mr@v3 TOY-2.D3.1ypj9/review@v3
+  17.5s  bot:router               handoff HO-TOY-2.D3.1ypj9-13 (merge) new → routed: GT-TOY-2.D3.1ypj9-5 已确认，交给合并（合并到 dev-test）
+  17.5s  human                    confirmed merge gate GT-TOY-2.D3.1ypj9-5 (round 3)
+  17.7s  service:relay-merge      handoff HO-TOY-2.D3.1ypj9-13 (merge) routed → in_progress: 服务领取
+  18.6s  artifact                 TOY-2.D3.1ypj9/merge@v3 (merged, sha a18a3f7, merged abe5060) — now draft
+  18.6s  bot:router               handoff HO-TOY-2.D3.1ypj9-13 (merge) in_progress → done: TOY-2.D3.1ypj9/merge@v3 已交，这一棒结案
+  18.6s  gate                     GT-TOY-2.D3.1ypj9-6 deploy gate for a18a3f7 (released by the mothership itself) — now confirmed
+  18.6s  bot:router               handoff HO-TOY-2.D3.1ypj9-14 → service:relay-deploy (deploy), round 1, inputs TOY-2.D3.1ypj9/mr@v3 TOY-2.D3.1ypj9/merge@v3
+  18.6s  bot:router               handoff HO-TOY-2.D3.1ypj9-14 (deploy) new → routed: GT-TOY-2.D3.1ypj9-6 按设置自动放行，交给部署（test，版本 abe5060f）
+  19.1s  service:relay-deploy     handoff HO-TOY-2.D3.1ypj9-14 (deploy) routed → in_progress: 服务领取
+  20.1s  artifact                 TOY-2.D3.1ypj9/deploy@v3 (ok, sha a18a3f7, version abe5060) — now draft
+  20.1s  bot:router               handoff HO-TOY-2.D3.1ypj9-15 → service:relay-test (test), round 1, inputs TOY-2.D3.1ypj9/mr@v3 TOY-2.D3.1ypj9/deploy@v3 TOY-2.D3.1ypj9/merge@v3
+  20.1s  bot:router               handoff HO-TOY-2.D3.1ypj9-15 (test) new → routed: 已部署到 test（版本 abe5060f），交给端到端测试
+  20.1s  bot:router               handoff HO-TOY-2.D3.1ypj9-14 (deploy) in_progress → done: TOY-2.D3.1ypj9/deploy@v3 已交，这一棒结案
+  21.1s  service:relay-test       handoff HO-TOY-2.D3.1ypj9-15 (test) routed → in_progress: 服务领取
+  24.0s  artifact                 TOY-2.D3.1ypj9/test@v3 (fail, sha a18a3f7, version abe5060) — now draft
+  24.0s  bot:router               handoff HO-TOY-2.D3.1ypj9-15 (test) in_progress → done: TOY-2.D3.1ypj9/test@v3 已交，这一棒结案
+  24.0s  bot:router               handoff HO-TOY-2.D3.1ypj9-16 → person:owner (person), round 1, inputs TOY-2.D3.1ypj9/test@v3
+  24.0s  bot:router               handoff HO-TOY-2.D3.1ypj9-16 (person) new → routed: 端到端测试已不通过 3 轮（上限 3 轮），停止自动循环，转人工
+  26.2s  person:drill-admin       handoff HO-TOY-2.D2.1ypj9-1 → service:drill-dev (dev), round 1, inputs TOY-2.D2.1ypj9/plan@v1
+  26.2s  bot:router               handoff HO-TOY-2.D2.1ypj9-1 (dev) new → routed: 开发方案已确认，交给开发（没有可派的 bot，派给服务 drill-dev）
+  26.2s  human                    opened work item TOY-2.D2.1ypj9 (TOY-2)
+  26.3s  service:drill-dev        handoff HO-TOY-2.D2.1ypj9-1 (dev) routed → in_progress: 服务领取
+  27.2s  artifact                 TOY-2.D2.1ypj9/mr@v1 (sha d890b6f) — now draft
+  27.2s  bot:router               handoff HO-TOY-2.D2.1ypj9-2 → service:drill-review (review), round 1, inputs TOY-2.D2.1ypj9/mr@v1
+  27.2s  bot:router               handoff HO-TOY-2.D2.1ypj9-2 (review) new → routed: MR 已产出，交给审核（没有可派的 bot，派给服务 drill-review）
+  27.2s  service:drill-dev        handoff HO-TOY-2.D2.1ypj9-1 (dev) in_progress → done: dev finished
+  27.6s  service:drill-review     handoff HO-TOY-2.D2.1ypj9-2 (review) routed → in_progress: 服务领取
+  27.6s  artifact                 TOY-2.D2.1ypj9/review@v1 (pass, sha d890b6f) — now superseded
+  27.6s  bot:router               handoff HO-TOY-2.D2.1ypj9-2 (review) in_progress → done: TOY-2.D2.1ypj9/review@v1 已交，这一棒结案
+  27.6s  gate                     GT-TOY-2.D2.1ypj9-1 merge gate for d890b6f — now confirmed
+  27.8s  bot:router               handoff HO-TOY-2.D2.1ypj9-3 → service:relay-merge (merge), round 1, inputs TOY-2.D2.1ypj9/mr@v1 TOY-2.D2.1ypj9/review@v1
+  27.8s  bot:router               handoff HO-TOY-2.D2.1ypj9-3 (merge) new → routed: GT-TOY-2.D2.1ypj9-1 已确认，交给合并（合并到 dev-test）
+  27.8s  human                    confirmed merge gate GT-TOY-2.D2.1ypj9-1 (round 1)
+  28.0s  service:relay-merge      handoff HO-TOY-2.D2.1ypj9-3 (merge) routed → in_progress: 服务领取
+  28.9s  artifact                 TOY-2.D2.1ypj9/merge@v1 (merged, sha d890b6f, merged cabae15) — now superseded
+  28.9s  bot:router               handoff HO-TOY-2.D2.1ypj9-3 (merge) in_progress → done: TOY-2.D2.1ypj9/merge@v1 已交，这一棒结案
+  28.9s  gate                     GT-TOY-2.D2.1ypj9-2 deploy gate for d890b6f (released by the mothership itself) — now confirmed
+  28.9s  bot:router               handoff HO-TOY-2.D2.1ypj9-4 → service:relay-deploy (deploy), round 1, inputs TOY-2.D2.1ypj9/mr@v1 TOY-2.D2.1ypj9/merge@v1
+  28.9s  bot:router               handoff HO-TOY-2.D2.1ypj9-4 (deploy) new → routed: GT-TOY-2.D2.1ypj9-2 按设置自动放行，交给部署（test，版本 cabae15d）
+  29.4s  service:relay-deploy     handoff HO-TOY-2.D2.1ypj9-4 (deploy) routed → in_progress: 服务领取
+  30.5s  artifact                 TOY-2.D2.1ypj9/deploy@v1 (ok, sha d890b6f, version cabae15) — now superseded
+  30.5s  bot:router               handoff HO-TOY-2.D2.1ypj9-5 → service:relay-test (test), round 1, inputs TOY-2.D2.1ypj9/mr@v1 TOY-2.D2.1ypj9/deploy@v1 TOY-2.D2.1ypj9/merge@v1
+  30.5s  bot:router               handoff HO-TOY-2.D2.1ypj9-5 (test) new → routed: 已部署到 test（版本 cabae15d），交给端到端测试
+  30.5s  bot:router               handoff HO-TOY-2.D2.1ypj9-4 (deploy) in_progress → done: TOY-2.D2.1ypj9/deploy@v1 已交，这一棒结案
+  31.4s  service:relay-test       handoff HO-TOY-2.D2.1ypj9-5 (test) routed → in_progress: 服务领取
+  34.3s  artifact                 TOY-2.D2.1ypj9/test@v1 (fail, sha d890b6f, version cabae15) — now superseded
+  34.3s  bot:router               handoff HO-TOY-2.D2.1ypj9-5 (test) in_progress → done: TOY-2.D2.1ypj9/test@v1 已交，这一棒结案
+  34.3s  bot:router               handoff HO-TOY-2.D2.1ypj9-6 → service:drill-dev (dev), round 2, inputs TOY-2.D2.1ypj9/mr@v1 TOY-2.D2.1ypj9/test@v1
+  34.3s  bot:router               handoff HO-TOY-2.D2.1ypj9-6 (dev) new → routed: 端到端测试不通过（第 1/2 轮）：第 3 步「save a reading and see it in the list」失败：#list li：期望文字包含「673a87ef51」，实际：没有匹配的元素
+  34.7s  service:drill-dev        handoff HO-TOY-2.D2.1ypj9-6 (dev) routed → in_progress: 服务领取
+  35.5s  artifact                 TOY-2.D2.1ypj9/mr@v2 (sha 4a04e83) — now draft
+  35.6s  bot:router               handoff HO-TOY-2.D2.1ypj9-6 (dev) in_progress → done: 开发已交新的 TOY-2.D2.1ypj9/mr@v2，返工结案
+  35.6s  bot:router               handoff HO-TOY-2.D2.1ypj9-7 → service:drill-review (review), round 2, inputs TOY-2.D2.1ypj9/mr@v2
+  35.6s  bot:router               handoff HO-TOY-2.D2.1ypj9-7 (review) new → routed: MR 已产出，交给审核（没有可派的 bot，派给服务 drill-review）
+  36.0s  service:drill-review     handoff HO-TOY-2.D2.1ypj9-7 (review) routed → in_progress: 服务领取
+  36.0s  artifact                 TOY-2.D2.1ypj9/review@v2 (pass, sha 4a04e83) — now draft
+  36.0s  bot:router               handoff HO-TOY-2.D2.1ypj9-7 (review) in_progress → done: TOY-2.D2.1ypj9/review@v2 已交，这一棒结案
+  36.0s  gate                     GT-TOY-2.D2.1ypj9-3 merge gate for 4a04e83 — now confirmed
+  36.3s  bot:router               handoff HO-TOY-2.D2.1ypj9-8 → service:relay-merge (merge), round 1, inputs TOY-2.D2.1ypj9/mr@v2 TOY-2.D2.1ypj9/review@v2
+  36.3s  bot:router               handoff HO-TOY-2.D2.1ypj9-8 (merge) new → routed: GT-TOY-2.D2.1ypj9-3 已确认，交给合并（合并到 dev-test）
+  36.3s  human                    confirmed merge gate GT-TOY-2.D2.1ypj9-3 (round 2)
+  37.3s  service:relay-merge      handoff HO-TOY-2.D2.1ypj9-8 (merge) routed → in_progress: 服务领取
+  38.2s  artifact                 TOY-2.D2.1ypj9/merge@v2 (merged, sha 4a04e83, merged 7f9766f) — now draft
+  38.2s  bot:router               handoff HO-TOY-2.D2.1ypj9-8 (merge) in_progress → done: TOY-2.D2.1ypj9/merge@v2 已交，这一棒结案
+  38.2s  gate                     GT-TOY-2.D2.1ypj9-4 deploy gate for 4a04e83 (released by the mothership itself) — now confirmed
+  38.3s  bot:router               handoff HO-TOY-2.D2.1ypj9-9 → service:relay-deploy (deploy), round 1, inputs TOY-2.D2.1ypj9/mr@v2 TOY-2.D2.1ypj9/merge@v2
+  38.3s  bot:router               handoff HO-TOY-2.D2.1ypj9-9 (deploy) new → routed: GT-TOY-2.D2.1ypj9-4 按设置自动放行，交给部署（test，版本 7f9766f7）
+  38.8s  service:relay-deploy     handoff HO-TOY-2.D2.1ypj9-9 (deploy) routed → in_progress: 服务领取
+  39.8s  artifact                 TOY-2.D2.1ypj9/deploy@v2 (ok, sha 4a04e83, version 7f9766f) — now draft
+  39.8s  bot:router               handoff HO-TOY-2.D2.1ypj9-10 → service:relay-test (test), round 1, inputs TOY-2.D2.1ypj9/mr@v2 TOY-2.D2.1ypj9/deploy@v2 TOY-2.D2.1ypj9/merge@v2
+  39.8s  bot:router               handoff HO-TOY-2.D2.1ypj9-10 (test) new → routed: 已部署到 test（版本 7f9766f7），交给端到端测试
+  39.9s  bot:router               handoff HO-TOY-2.D2.1ypj9-9 (deploy) in_progress → done: TOY-2.D2.1ypj9/deploy@v2 已交，这一棒结案
+  40.6s  service:relay-test       handoff HO-TOY-2.D2.1ypj9-10 (test) routed → in_progress: 服务领取
+  43.5s  artifact                 TOY-2.D2.1ypj9/test@v2 (fail, sha 4a04e83, version 7f9766f) — now draft
+  43.5s  bot:router               handoff HO-TOY-2.D2.1ypj9-10 (test) in_progress → done: TOY-2.D2.1ypj9/test@v2 已交，这一棒结案
+  43.5s  bot:router               handoff HO-TOY-2.D2.1ypj9-11 → person:owner (person), round 1, inputs TOY-2.D2.1ypj9/test@v2
+  43.5s  bot:router               handoff HO-TOY-2.D2.1ypj9-11 (person) new → routed: 端到端测试已不通过 2 轮（上限 2 轮），停止自动循环，转人工
```

## 场景 E：Someone tries to merge on an old verdict while the commit has changed

结果 / result: ✅ 通过 pass　耗时 / time: 8.7s　工作项 / work items: `TOY-1.E.1ypj9`

步骤 / steps:

- ✅ prepare: reset the test branch, flags, settings and scripts _(0.3s)_
- ✅ open work item TOY-1; reviewer passes; the merge gate is waiting _(2.2s)_
- ✅ the old merge gate (commit 1) is pending _(0.0s)_
- ✅ the developer pushes another commit meanwhile (new mr) _(1.1s)_
- ✅ the old review and the old gate are void _(0.0s)_
- ✅ pressing "confirm" on the old gate is refused (the verdict is about an older commit) _(0.0s)_
- ✅ the owner confirms the merge of bca5970 _(0.0s)_
- ✅ merge bot merges into the test branch _(1.8s)_
- ✅ deploy bot deploys the merged version to the test environment _(1.6s)_
- ✅ test bot tests and passes _(1.2s)_
- ✅ work item is finished and the owner is told _(0.0s)_
- ✅ the new commit goes through review again and the chain finishes on it _(5.1s)_

时间线 / timeline:

```
+   0.0s  person:drill-admin       handoff HO-TOY-1.E.1ypj9-1 → service:drill-dev (dev), round 1, inputs TOY-1.E.1ypj9/plan@v1
+   0.0s  bot:router               handoff HO-TOY-1.E.1ypj9-1 (dev) new → routed: 开发方案已确认，交给开发（没有可派的 bot，派给服务 drill-dev）
+   0.1s  human                    opened work item TOY-1.E.1ypj9 (TOY-1)
+   0.4s  service:drill-dev        handoff HO-TOY-1.E.1ypj9-1 (dev) routed → in_progress: 服务领取
+   1.5s  artifact                 TOY-1.E.1ypj9/mr@v1 (sha dab45d9) — now draft
+   1.5s  bot:router               handoff HO-TOY-1.E.1ypj9-2 → service:drill-review (review), round 1, inputs TOY-1.E.1ypj9/mr@v1
+   1.5s  bot:router               handoff HO-TOY-1.E.1ypj9-2 (review) new → routed: MR 已产出，交给审核（没有可派的 bot，派给服务 drill-review）
+   1.5s  service:drill-dev        handoff HO-TOY-1.E.1ypj9-1 (dev) in_progress → done: dev finished
+   1.8s  service:drill-review     handoff HO-TOY-1.E.1ypj9-2 (review) routed → in_progress: 服务领取
+   1.8s  artifact                 TOY-1.E.1ypj9/review@v1 (pass, sha dab45d9) — now superseded
+   1.8s  bot:router               handoff HO-TOY-1.E.1ypj9-2 (review) in_progress → done: TOY-1.E.1ypj9/review@v1 已交，这一棒结案
+   1.8s  gate                     GT-TOY-1.E.1ypj9-1 merge gate for dab45d9 — now superseded
+   3.2s  artifact                 TOY-1.E.1ypj9/mr@v2 (sha bca5970) — now draft
+   3.3s  bot:router               handoff HO-TOY-1.E.1ypj9-3 → service:drill-review (review), round 2, inputs TOY-1.E.1ypj9/mr@v2
+   3.3s  bot:router               handoff HO-TOY-1.E.1ypj9-3 (review) new → routed: MR 已产出，交给审核（没有可派的 bot，派给服务 drill-review）
+   3.3s  developer                pushed commit bca5970 on top of dab45d9
+   3.3s  human                    tried to confirm old gate GT-TOY-1.E.1ypj9-1: refused (409)
+   3.3s  service:drill-review     handoff HO-TOY-1.E.1ypj9-3 (review) routed → in_progress: 服务领取
+   3.3s  artifact                 TOY-1.E.1ypj9/review@v2 (pass, sha bca5970) — now draft
+   3.3s  bot:router               handoff HO-TOY-1.E.1ypj9-3 (review) in_progress → done: TOY-1.E.1ypj9/review@v2 已交，这一棒结案
+   3.3s  gate                     GT-TOY-1.E.1ypj9-2 merge gate for bca5970 — now confirmed
+   3.7s  bot:router               handoff HO-TOY-1.E.1ypj9-4 → service:relay-merge (merge), round 1, inputs TOY-1.E.1ypj9/mr@v2 TOY-1.E.1ypj9/review@v2
+   3.7s  bot:router               handoff HO-TOY-1.E.1ypj9-4 (merge) new → routed: GT-TOY-1.E.1ypj9-2 已确认，交给合并（合并到 dev-test）
+   3.7s  human                    confirmed merge gate GT-TOY-1.E.1ypj9-2 (commit bca5970)
+   4.1s  service:relay-merge      handoff HO-TOY-1.E.1ypj9-4 (merge) routed → in_progress: 服务领取
+   5.1s  artifact                 TOY-1.E.1ypj9/merge@v1 (merged, sha bca5970, merged 93e0143) — now draft
+   5.2s  bot:router               handoff HO-TOY-1.E.1ypj9-4 (merge) in_progress → done: TOY-1.E.1ypj9/merge@v1 已交，这一棒结案
+   5.2s  gate                     GT-TOY-1.E.1ypj9-3 deploy gate for bca5970 (released by the mothership itself) — now confirmed
+   5.2s  bot:router               handoff HO-TOY-1.E.1ypj9-5 → service:relay-deploy (deploy), round 1, inputs TOY-1.E.1ypj9/mr@v2 TOY-1.E.1ypj9/merge@v1
+   5.2s  bot:router               handoff HO-TOY-1.E.1ypj9-5 (deploy) new → routed: GT-TOY-1.E.1ypj9-3 按设置自动放行，交给部署（test，版本 93e0143b）
+   5.7s  service:relay-deploy     handoff HO-TOY-1.E.1ypj9-5 (deploy) routed → in_progress: 服务领取
+   6.8s  artifact                 TOY-1.E.1ypj9/deploy@v1 (ok, sha bca5970, version 93e0143) — now draft
+   6.8s  bot:router               handoff HO-TOY-1.E.1ypj9-6 → service:relay-test (test), round 1, inputs TOY-1.E.1ypj9/mr@v2 TOY-1.E.1ypj9/deploy@v1 TOY-1.E.1ypj9/merge@v1
+   6.8s  bot:router               handoff HO-TOY-1.E.1ypj9-6 (test) new → routed: 已部署到 test（版本 93e0143b），交给端到端测试
+   6.8s  bot:router               handoff HO-TOY-1.E.1ypj9-5 (deploy) in_progress → done: TOY-1.E.1ypj9/deploy@v1 已交，这一棒结案
+   7.4s  service:relay-test       handoff HO-TOY-1.E.1ypj9-6 (test) routed → in_progress: 服务领取
+   8.1s  artifact                 TOY-1.E.1ypj9/test@v1 (pass, sha bca5970, version 93e0143) — now draft
+   8.1s  bot:router               handoff HO-TOY-1.E.1ypj9-6 (test) in_progress → done: TOY-1.E.1ypj9/test@v1 已交，这一棒结案
```

## 场景 F：Two work items reach deployment together

结果 / result: ✅ 通过 pass　耗时 / time: 15.0s　工作项 / work items: `TOY-2.F2.1ypj9`, `TOY-1.F1.1ypj9`

步骤 / steps:

- ✅ prepare: reset the test branch, flags, settings and scripts _(0.2s)_
- ✅ make the pipeline slow (3 s) and open TOY-1 and TOY-2 at the same time _(0.1s)_
- ✅ both get an mr and a passing review; the owner confirms both merges back to back _(2.8s)_
- ✅ both merges land and both reach the test result _(11.9s)_
- ✅ the environment was deployed one version at a time (pipeline log shows no overlap, no "two at once" failure) _(0.0s)_
- ✅ the mothership agrees: the two deploy handoffs were never in progress at the same time _(0.0s)_
- ✅ both work items finish (the test environment is shared: each test must still see its own version) _(0.0s)_

时间线 / timeline:

```
+   0.0s  person:drill-admin       handoff HO-TOY-2.F2.1ypj9-1 → service:drill-dev (dev), round 1, inputs TOY-2.F2.1ypj9/plan@v1
+   0.0s  bot:router               handoff HO-TOY-2.F2.1ypj9-1 (dev) new → routed: 开发方案已确认，交给开发（没有可派的 bot，派给服务 drill-dev）
+   0.0s  person:drill-admin       handoff HO-TOY-1.F1.1ypj9-1 → service:drill-dev (dev), round 1, inputs TOY-1.F1.1ypj9/plan@v1
+   0.0s  bot:router               handoff HO-TOY-1.F1.1ypj9-1 (dev) new → routed: 开发方案已确认，交给开发（没有可派的 bot，派给服务 drill-dev）
+   0.1s  human                    opened work item TOY-2.F2.1ypj9 (TOY-2)
+   0.1s  human                    opened work item TOY-1.F1.1ypj9 (TOY-1)
+   0.4s  service:drill-dev        handoff HO-TOY-1.F1.1ypj9-1 (dev) routed → in_progress: 服务领取
+   1.4s  artifact                 TOY-1.F1.1ypj9/mr@v1 (sha e470c07) — now draft
+   1.4s  bot:router               handoff HO-TOY-1.F1.1ypj9-2 → service:drill-review (review), round 1, inputs TOY-1.F1.1ypj9/mr@v1
+   1.4s  bot:router               handoff HO-TOY-1.F1.1ypj9-2 (review) new → routed: MR 已产出，交给审核（没有可派的 bot，派给服务 drill-review）
+   1.4s  service:drill-dev        handoff HO-TOY-1.F1.1ypj9-1 (dev) in_progress → done: dev finished
+   1.4s  service:drill-dev        handoff HO-TOY-2.F2.1ypj9-1 (dev) routed → in_progress: 服务领取
+   1.7s  service:drill-review     handoff HO-TOY-1.F1.1ypj9-2 (review) routed → in_progress: 服务领取
+   1.7s  artifact                 TOY-1.F1.1ypj9/review@v1 (pass, sha e470c07) — now draft
+   1.7s  bot:router               handoff HO-TOY-1.F1.1ypj9-2 (review) in_progress → done: TOY-1.F1.1ypj9/review@v1 已交，这一棒结案
+   1.7s  gate                     GT-TOY-1.F1.1ypj9-1 merge gate for e470c07 — now confirmed
+   2.4s  artifact                 TOY-2.F2.1ypj9/mr@v1 (sha e2eb78e) — now draft
+   2.5s  bot:router               handoff HO-TOY-2.F2.1ypj9-2 → service:drill-review (review), round 1, inputs TOY-2.F2.1ypj9/mr@v1
+   2.5s  bot:router               handoff HO-TOY-2.F2.1ypj9-2 (review) new → routed: MR 已产出，交给审核（没有可派的 bot，派给服务 drill-review）
+   2.5s  service:drill-dev        handoff HO-TOY-2.F2.1ypj9-1 (dev) in_progress → done: dev finished
+   2.7s  service:drill-review     handoff HO-TOY-2.F2.1ypj9-2 (review) routed → in_progress: 服务领取
+   2.7s  artifact                 TOY-2.F2.1ypj9/review@v1 (pass, sha e2eb78e) — now draft
+   2.7s  bot:router               handoff HO-TOY-2.F2.1ypj9-2 (review) in_progress → done: TOY-2.F2.1ypj9/review@v1 已交，这一棒结案
+   2.7s  gate                     GT-TOY-2.F2.1ypj9-1 merge gate for e2eb78e — now confirmed
+   2.9s  bot:router               handoff HO-TOY-1.F1.1ypj9-3 → service:relay-merge (merge), round 1, inputs TOY-1.F1.1ypj9/mr@v1 TOY-1.F1.1ypj9/review@v1
+   2.9s  bot:router               handoff HO-TOY-1.F1.1ypj9-3 (merge) new → routed: GT-TOY-1.F1.1ypj9-1 已确认，交给合并（合并到 dev-test）
+   2.9s  human                    confirmed merge gate GT-TOY-1.F1.1ypj9-1 (commit e470c07)
+   2.9s  bot:router               handoff HO-TOY-2.F2.1ypj9-3 → service:relay-merge (merge), round 1, inputs TOY-2.F2.1ypj9/mr@v1 TOY-2.F2.1ypj9/review@v1
+   2.9s  bot:router               handoff HO-TOY-2.F2.1ypj9-3 (merge) new → routed: GT-TOY-2.F2.1ypj9-1 已确认，交给合并（合并到 dev-test）
+   2.9s  human                    confirmed merge gate GT-TOY-2.F2.1ypj9-1 (commit e2eb78e)
+   2.9s  service:relay-merge      handoff HO-TOY-1.F1.1ypj9-3 (merge) routed → in_progress: 服务领取
+   3.9s  artifact                 TOY-1.F1.1ypj9/merge@v1 (merged, sha e470c07, merged 62550f1) — now draft
+   3.9s  bot:router               handoff HO-TOY-1.F1.1ypj9-3 (merge) in_progress → done: TOY-1.F1.1ypj9/merge@v1 已交，这一棒结案
+   3.9s  gate                     GT-TOY-1.F1.1ypj9-2 deploy gate for e470c07 (released by the mothership itself) — now confirmed
+   4.0s  bot:router               handoff HO-TOY-1.F1.1ypj9-4 → service:relay-deploy (deploy), round 1, inputs TOY-1.F1.1ypj9/mr@v1 TOY-1.F1.1ypj9/merge@v1
+   4.0s  bot:router               handoff HO-TOY-1.F1.1ypj9-4 (deploy) new → routed: GT-TOY-1.F1.1ypj9-2 按设置自动放行，交给部署（test，版本 62550f18）
+   4.0s  service:relay-merge      handoff HO-TOY-2.F2.1ypj9-3 (merge) routed → in_progress: 服务领取
+   4.7s  service:relay-deploy     handoff HO-TOY-1.F1.1ypj9-4 (deploy) routed → in_progress: 服务领取
+   5.2s  artifact                 TOY-2.F2.1ypj9/merge@v1 (merged, sha e2eb78e, merged 1e8490f) — now draft
+   5.2s  bot:router               handoff HO-TOY-2.F2.1ypj9-3 (merge) in_progress → done: TOY-2.F2.1ypj9/merge@v1 已交，这一棒结案
+   5.2s  gate                     GT-TOY-2.F2.1ypj9-2 deploy gate for e2eb78e (released by the mothership itself) — now confirmed
+   5.3s  bot:router               handoff HO-TOY-2.F2.1ypj9-4 → service:relay-deploy (deploy), round 1, inputs TOY-2.F2.1ypj9/mr@v1 TOY-2.F2.1ypj9/merge@v1
+   8.9s  artifact                 TOY-1.F1.1ypj9/deploy@v1 (ok, sha e470c07, version 62550f1) — now draft
+   8.9s  bot:router               handoff HO-TOY-1.F1.1ypj9-5 → service:relay-test (test), round 1, inputs TOY-1.F1.1ypj9/mr@v1 TOY-1.F1.1ypj9/deploy@v1 TOY-1.F1.1ypj9/merge@v1
+   8.9s  bot:router               handoff HO-TOY-1.F1.1ypj9-5 (test) new → routed: 已部署到 test（版本 62550f18），交给端到端测试
+   8.9s  bot:router               handoff HO-TOY-1.F1.1ypj9-4 (deploy) in_progress → done: TOY-1.F1.1ypj9/deploy@v1 已交，这一棒结案
+   9.0s  service:relay-test       handoff HO-TOY-1.F1.1ypj9-5 (test) routed → in_progress: 服务领取
+   9.7s  artifact                 TOY-1.F1.1ypj9/test@v1 (pass, sha e470c07, version 62550f1) — now draft
+   9.7s  bot:router               handoff HO-TOY-1.F1.1ypj9-5 (test) in_progress → done: TOY-1.F1.1ypj9/test@v1 已交，这一棒结案
+   9.8s  bot:router               handoff HO-TOY-2.F2.1ypj9-4 (deploy) new → routed: 环境 test 空闲，轮到它部署
+  10.0s  service:relay-deploy     handoff HO-TOY-2.F2.1ypj9-4 (deploy) routed → in_progress: 服务领取
+  14.0s  artifact                 TOY-2.F2.1ypj9/deploy@v1 (ok, sha e2eb78e, version 1e8490f) — now draft
+  14.0s  bot:router               handoff HO-TOY-2.F2.1ypj9-5 → service:relay-test (test), round 1, inputs TOY-2.F2.1ypj9/mr@v1 TOY-2.F2.1ypj9/deploy@v1 TOY-2.F2.1ypj9/merge@v1
+  14.0s  bot:router               handoff HO-TOY-2.F2.1ypj9-5 (test) new → routed: 已部署到 test（版本 1e8490fd），交给端到端测试
+  14.0s  bot:router               handoff HO-TOY-2.F2.1ypj9-4 (deploy) in_progress → done: TOY-2.F2.1ypj9/deploy@v1 已交，这一棒结案
+  14.0s  service:relay-test       handoff HO-TOY-2.F2.1ypj9-5 (test) routed → in_progress: 服务领取
+  14.8s  artifact                 TOY-2.F2.1ypj9/test@v1 (pass, sha e2eb78e, version 1e8490f) — now draft
+  14.8s  bot:router               handoff HO-TOY-2.F2.1ypj9-5 (test) in_progress → done: TOY-2.F2.1ypj9/test@v1 已交，这一棒结案
```

## 场景 G：Merge conflict → back to the developer → forward

结果 / result: ✅ 通过 pass　耗时 / time: 10.5s　工作项 / work items: `TOY-1.G.1ypj9`

步骤 / steps:

- ✅ prepare: reset the test branch, flags, settings and scripts _(0.2s)_
- ✅ a teammate pushes a conflicting change to the test branch; open work item TOY-1 _(0.6s)_
- ✅ dev bot delivers an mr; review passes; the owner confirms the merge _(2.0s)_
- ✅ the merge bot reports a conflict (and does not push anything) _(1.2s)_
- ✅ the work goes back to the dev bot with the merge result; it brings in the test branch and pushes again _(1.2s)_
- ✅ the owner confirms the merge of 2e2fe03 _(0.0s)_
- ✅ merge bot merges into the test branch _(1.8s)_
- ✅ deploy bot deploys the merged version to the test environment _(1.2s)_
- ✅ test bot tests and passes _(1.6s)_
- ✅ work item is finished and the owner is told _(0.0s)_
- ✅ review again, merge again, deploy, test, finished _(5.2s)_

时间线 / timeline:

```
+   0.0s  teammate                 pushed a change to the same line on dev-test
+   0.1s  person:drill-admin       handoff HO-TOY-1.G.1ypj9-1 → service:drill-dev (dev), round 1, inputs TOY-1.G.1ypj9/plan@v1
+   0.1s  bot:router               handoff HO-TOY-1.G.1ypj9-1 (dev) new → routed: 开发方案已确认，交给开发（没有可派的 bot，派给服务 drill-dev）
+   0.1s  human                    opened work item TOY-1.G.1ypj9 (TOY-1)
+   0.4s  service:drill-dev        handoff HO-TOY-1.G.1ypj9-1 (dev) routed → in_progress: 服务领取
+   1.4s  artifact                 TOY-1.G.1ypj9/mr@v1 (sha f0cdf35) — now draft
+   1.4s  bot:router               handoff HO-TOY-1.G.1ypj9-2 → service:drill-review (review), round 1, inputs TOY-1.G.1ypj9/mr@v1
+   1.4s  bot:router               handoff HO-TOY-1.G.1ypj9-2 (review) new → routed: MR 已产出，交给审核（没有可派的 bot，派给服务 drill-review）
+   1.4s  service:drill-dev        handoff HO-TOY-1.G.1ypj9-1 (dev) in_progress → done: dev finished
+   1.8s  service:drill-review     handoff HO-TOY-1.G.1ypj9-2 (review) routed → in_progress: 服务领取
+   1.8s  artifact                 TOY-1.G.1ypj9/review@v1 (pass, sha f0cdf35) — now superseded
+   1.8s  bot:router               handoff HO-TOY-1.G.1ypj9-2 (review) in_progress → done: TOY-1.G.1ypj9/review@v1 已交，这一棒结案
+   1.8s  gate                     GT-TOY-1.G.1ypj9-1 merge gate for f0cdf35 — now confirmed
+   2.1s  bot:router               handoff HO-TOY-1.G.1ypj9-3 → service:relay-merge (merge), round 1, inputs TOY-1.G.1ypj9/mr@v1 TOY-1.G.1ypj9/review@v1
+   2.1s  bot:router               handoff HO-TOY-1.G.1ypj9-3 (merge) new → routed: GT-TOY-1.G.1ypj9-1 已确认，交给合并（合并到 dev-test）
+   2.1s  human                    confirmed merge gate GT-TOY-1.G.1ypj9-1 (commit f0cdf35)
+   2.3s  service:relay-merge      handoff HO-TOY-1.G.1ypj9-3 (merge) routed → in_progress: 服务领取
+   3.2s  artifact                 TOY-1.G.1ypj9/merge@v1 (conflict, sha f0cdf35) — now superseded
+   3.2s  bot:router               handoff HO-TOY-1.G.1ypj9-3 (merge) in_progress → done: TOY-1.G.1ypj9/merge@v1 已交，这一棒结案
+   3.2s  bot:router               handoff HO-TOY-1.G.1ypj9-4 → service:drill-dev (dev), round 2, inputs TOY-1.G.1ypj9/mr@v1 TOY-1.G.1ypj9/merge@v1
+   3.2s  bot:router               handoff HO-TOY-1.G.1ypj9-4 (dev) new → routed: 合并有冲突，退回开发：合并 f0cdf35ecd7a 到 dev-test 有冲突：server.js
+   3.3s  service:drill-dev        handoff HO-TOY-1.G.1ypj9-4 (dev) routed → in_progress: 服务领取
+   4.2s  artifact                 TOY-1.G.1ypj9/mr@v2 (sha 2e2fe03) — now draft
+   4.3s  bot:router               handoff HO-TOY-1.G.1ypj9-4 (dev) in_progress → done: 开发已交新的 TOY-1.G.1ypj9/mr@v2，返工结案
+   4.3s  bot:router               handoff HO-TOY-1.G.1ypj9-5 → service:drill-review (review), round 2, inputs TOY-1.G.1ypj9/mr@v2
+   4.3s  bot:router               handoff HO-TOY-1.G.1ypj9-5 (review) new → routed: MR 已产出，交给审核（没有可派的 bot，派给服务 drill-review）
+   4.6s  service:drill-review     handoff HO-TOY-1.G.1ypj9-5 (review) routed → in_progress: 服务领取
+   4.6s  artifact                 TOY-1.G.1ypj9/review@v2 (pass, sha 2e2fe03) — now draft
+   4.6s  bot:router               handoff HO-TOY-1.G.1ypj9-5 (review) in_progress → done: TOY-1.G.1ypj9/review@v2 已交，这一棒结案
+   4.6s  gate                     GT-TOY-1.G.1ypj9-2 merge gate for 2e2fe03 — now confirmed
+   5.0s  bot:router               handoff HO-TOY-1.G.1ypj9-6 → service:relay-merge (merge), round 1, inputs TOY-1.G.1ypj9/mr@v2 TOY-1.G.1ypj9/review@v2
+   5.0s  bot:router               handoff HO-TOY-1.G.1ypj9-6 (merge) new → routed: GT-TOY-1.G.1ypj9-2 已确认，交给合并（合并到 dev-test）
+   5.0s  human                    confirmed merge gate GT-TOY-1.G.1ypj9-2 (commit 2e2fe03)
+   5.4s  service:relay-merge      handoff HO-TOY-1.G.1ypj9-6 (merge) routed → in_progress: 服务领取
+   6.4s  artifact                 TOY-1.G.1ypj9/merge@v2 (merged, sha 2e2fe03, merged ff6e3b9) — now draft
+   6.4s  bot:router               handoff HO-TOY-1.G.1ypj9-6 (merge) in_progress → done: TOY-1.G.1ypj9/merge@v2 已交，这一棒结案
+   6.4s  gate                     GT-TOY-1.G.1ypj9-3 deploy gate for 2e2fe03 (released by the mothership itself) — now confirmed
+   6.4s  bot:router               handoff HO-TOY-1.G.1ypj9-7 → service:relay-deploy (deploy), round 1, inputs TOY-1.G.1ypj9/mr@v2 TOY-1.G.1ypj9/merge@v2
+   6.4s  bot:router               handoff HO-TOY-1.G.1ypj9-7 (deploy) new → routed: GT-TOY-1.G.1ypj9-3 按设置自动放行，交给部署（test，版本 ff6e3b9f）
+   6.8s  service:relay-deploy     handoff HO-TOY-1.G.1ypj9-7 (deploy) routed → in_progress: 服务领取
+   7.9s  artifact                 TOY-1.G.1ypj9/deploy@v1 (ok, sha 2e2fe03, version ff6e3b9) — now draft
+   7.9s  bot:router               handoff HO-TOY-1.G.1ypj9-8 → service:relay-test (test), round 1, inputs TOY-1.G.1ypj9/mr@v2 TOY-1.G.1ypj9/deploy@v1 TOY-1.G.1ypj9/merge@v2
+   7.9s  bot:router               handoff HO-TOY-1.G.1ypj9-8 (test) new → routed: 已部署到 test（版本 ff6e3b9f），交给端到端测试
+   7.9s  bot:router               handoff HO-TOY-1.G.1ypj9-7 (deploy) in_progress → done: TOY-1.G.1ypj9/deploy@v1 已交，这一棒结案
+   8.7s  service:relay-test       handoff HO-TOY-1.G.1ypj9-8 (test) routed → in_progress: 服务领取
+   9.4s  artifact                 TOY-1.G.1ypj9/test@v1 (pass, sha 2e2fe03, version ff6e3b9) — now draft
+   9.4s  bot:router               handoff HO-TOY-1.G.1ypj9-8 (test) in_progress → done: TOY-1.G.1ypj9/test@v1 已交，这一棒结案
```

## 场景 H：Gate settings: merge automatic, deployment needs a person; rejecting a gate goes to a person

结果 / result: ✅ 通过 pass　耗时 / time: 12.0s　工作项 / work items: `TOY-1.H.1ypj9`, `TOY-1.Hr.1ypj9`

步骤 / steps:

- ✅ prepare: reset the test branch, flags, settings and scripts _(0.2s)_
- ✅ set merge = auto, deploy = human on the web settings; open TOY-1 _(0.1s)_
- ✅ mr delivered and reviewed _(1.6s)_
- ✅ the merge happens by itself, with no merge gate _(1.4s)_
- ✅ the chain stops at the deploy gate: nothing is deployed until the owner confirms _(1.2s)_
- ✅ the owner confirms; deploy, test and finish _(2.5s)_
- ✅ a second work item: the owner REJECTS the deploy gate (with a reason) _(3.4s)_
- ✅ after a rejection the work item goes to a person: no deployment, no automatic return to the dev bot _(1.6s)_

时间线 / timeline:

```
+   0.0s  person:drill-admin       handoff HO-TOY-1.H.1ypj9-1 → service:drill-dev (dev), round 1, inputs TOY-1.H.1ypj9/plan@v1
+   0.0s  bot:router               handoff HO-TOY-1.H.1ypj9-1 (dev) new → routed: 开发方案已确认，交给开发（没有可派的 bot，派给服务 drill-dev）
+   0.0s  human                    opened work item TOY-1.H.1ypj9 (TOY-1)
+   0.1s  service:drill-dev        handoff HO-TOY-1.H.1ypj9-1 (dev) routed → in_progress: 服务领取
+   1.1s  artifact                 TOY-1.H.1ypj9/mr@v1 (sha 632b280) — now draft
+   1.2s  bot:router               handoff HO-TOY-1.H.1ypj9-2 → service:drill-review (review), round 1, inputs TOY-1.H.1ypj9/mr@v1
+   1.2s  bot:router               handoff HO-TOY-1.H.1ypj9-2 (review) new → routed: MR 已产出，交给审核（没有可派的 bot，派给服务 drill-review）
+   1.2s  service:drill-dev        handoff HO-TOY-1.H.1ypj9-1 (dev) in_progress → done: dev finished
+   1.3s  service:drill-review     handoff HO-TOY-1.H.1ypj9-2 (review) routed → in_progress: 服务领取
+   1.3s  artifact                 TOY-1.H.1ypj9/review@v1 (pass, sha 632b280) — now draft
+   1.3s  bot:router               handoff HO-TOY-1.H.1ypj9-2 (review) in_progress → done: TOY-1.H.1ypj9/review@v1 已交，这一棒结案
+   1.3s  gate                     GT-TOY-1.H.1ypj9-1 merge gate for 632b280 (released by the mothership itself) — now confirmed
+   1.3s  bot:router               handoff HO-TOY-1.H.1ypj9-3 → service:relay-merge (merge), round 1, inputs TOY-1.H.1ypj9/mr@v1 TOY-1.H.1ypj9/review@v1
+   1.3s  bot:router               handoff HO-TOY-1.H.1ypj9-3 (merge) new → routed: GT-TOY-1.H.1ypj9-1 按设置自动放行，交给合并（合并到 dev-test）
+   1.7s  service:relay-merge      handoff HO-TOY-1.H.1ypj9-3 (merge) routed → in_progress: 服务领取
+   2.6s  artifact                 TOY-1.H.1ypj9/merge@v1 (merged, sha 632b280, merged fcdae95) — now draft
+   2.6s  bot:router               handoff HO-TOY-1.H.1ypj9-3 (merge) in_progress → done: TOY-1.H.1ypj9/merge@v1 已交，这一棒结案
+   2.6s  gate                     GT-TOY-1.H.1ypj9-2 deploy gate for 632b280 — now confirmed
+   4.3s  bot:router               handoff HO-TOY-1.H.1ypj9-4 → service:relay-deploy (deploy), round 1, inputs TOY-1.H.1ypj9/mr@v1 TOY-1.H.1ypj9/merge@v1
+   4.3s  bot:router               handoff HO-TOY-1.H.1ypj9-4 (deploy) new → routed: GT-TOY-1.H.1ypj9-2 已确认，交给部署（test，版本 fcdae95c）
+   4.3s  human                    confirmed deploy gate GT-TOY-1.H.1ypj9-2 (commit 632b280)
+   4.4s  service:relay-deploy     handoff HO-TOY-1.H.1ypj9-4 (deploy) routed → in_progress: 服务领取
+   5.4s  artifact                 TOY-1.H.1ypj9/deploy@v1 (ok, sha 632b280, version fcdae95) — now draft
+   5.4s  bot:router               handoff HO-TOY-1.H.1ypj9-5 → service:relay-test (test), round 1, inputs TOY-1.H.1ypj9/mr@v1 TOY-1.H.1ypj9/deploy@v1 TOY-1.H.1ypj9/merge@v1
+   5.4s  bot:router               handoff HO-TOY-1.H.1ypj9-5 (test) new → routed: 已部署到 test（版本 fcdae95c），交给端到端测试
+   5.4s  bot:router               handoff HO-TOY-1.H.1ypj9-4 (deploy) in_progress → done: TOY-1.H.1ypj9/deploy@v1 已交，这一棒结案
+   5.8s  service:relay-test       handoff HO-TOY-1.H.1ypj9-5 (test) routed → in_progress: 服务领取
+   6.5s  artifact                 TOY-1.H.1ypj9/test@v1 (pass, sha 632b280, version fcdae95) — now draft
+   6.5s  bot:router               handoff HO-TOY-1.H.1ypj9-5 (test) in_progress → done: TOY-1.H.1ypj9/test@v1 已交，这一棒结案
+   6.8s  person:drill-admin       handoff HO-TOY-1.Hr.1ypj9-1 → service:drill-dev (dev), round 1, inputs TOY-1.Hr.1ypj9/plan@v1
+   6.8s  bot:router               handoff HO-TOY-1.Hr.1ypj9-1 (dev) new → routed: 开发方案已确认，交给开发（没有可派的 bot，派给服务 drill-dev）
+   6.9s  human                    opened work item TOY-1.Hr.1ypj9 (TOY-1)
+   7.0s  service:drill-dev        handoff HO-TOY-1.Hr.1ypj9-1 (dev) routed → in_progress: 服务领取
+   8.0s  artifact                 TOY-1.Hr.1ypj9/mr@v1 (sha b50bc9c) — now draft
+   8.1s  bot:router               handoff HO-TOY-1.Hr.1ypj9-2 → service:drill-review (review), round 1, inputs TOY-1.Hr.1ypj9/mr@v1
+   8.1s  bot:router               handoff HO-TOY-1.Hr.1ypj9-2 (review) new → routed: MR 已产出，交给审核（没有可派的 bot，派给服务 drill-review）
+   8.1s  service:drill-dev        handoff HO-TOY-1.Hr.1ypj9-1 (dev) in_progress → done: dev finished
+   8.2s  service:drill-review     handoff HO-TOY-1.Hr.1ypj9-2 (review) routed → in_progress: 服务领取
+   8.2s  artifact                 TOY-1.Hr.1ypj9/review@v1 (pass, sha b50bc9c) — now draft
+   8.2s  bot:router               handoff HO-TOY-1.Hr.1ypj9-2 (review) in_progress → done: TOY-1.Hr.1ypj9/review@v1 已交，这一棒结案
+   8.2s  gate                     GT-TOY-1.Hr.1ypj9-1 merge gate for b50bc9c (released by the mothership itself) — now confirmed
+   8.2s  bot:router               handoff HO-TOY-1.Hr.1ypj9-3 → service:relay-merge (merge), round 1, inputs TOY-1.Hr.1ypj9/mr@v1 TOY-1.Hr.1ypj9/review@v1
+   8.2s  bot:router               handoff HO-TOY-1.Hr.1ypj9-3 (merge) new → routed: GT-TOY-1.Hr.1ypj9-1 按设置自动放行，交给合并（合并到 dev-test）
+   9.0s  service:relay-merge      handoff HO-TOY-1.Hr.1ypj9-3 (merge) routed → in_progress: 服务领取
+   9.9s  artifact                 TOY-1.Hr.1ypj9/merge@v1 (merged, sha b50bc9c, merged 3f75acd) — now draft
+   9.9s  bot:router               handoff HO-TOY-1.Hr.1ypj9-3 (merge) in_progress → done: TOY-1.Hr.1ypj9/merge@v1 已交，这一棒结案
+   9.9s  gate                     GT-TOY-1.Hr.1ypj9-2 deploy gate for b50bc9c — now rejected
+  10.1s  bot:router               handoff HO-TOY-1.Hr.1ypj9-4 → person:owner (person), round 1, inputs TOY-1.Hr.1ypj9/merge@v1
+  10.1s  bot:router               handoff HO-TOY-1.Hr.1ypj9-4 (person) new → routed: GT-TOY-1.Hr.1ypj9-2 被驳回：relay drill: not now, the environment is needed for something else
+  10.2s  human                    rejected deploy gate GT-TOY-1.Hr.1ypj9-2 with a reason
```

## 场景 I：A step has nobody answering (reviewer offline) → no deadlock

结果 / result: ✅ 通过 pass　耗时 / time: 14.8s　工作项 / work items: `TOY-1.I.1ypj9`

步骤 / steps:

- ✅ prepare: reset the test branch, flags, settings and scripts _(0.2s)_
- ✅ the reviewer goes offline; a routed handoff may wait at most 8 s; open TOY-1 _(0.1s)_
- ✅ dev bot delivers an mr; the review handoff sits unclaimed _(1.2s)_
- ✅ within 38 s the mothership reroutes it to another reviewer or hands the work item to a person _(13.3s)_
- ✅ the reviewer comes back; the work item can still be completed or at least is not stuck silently _(0.0s)_

时间线 / timeline:

```
+   0.0s  drill                    reviewer stopped answering
+   0.1s  person:drill-admin       handoff HO-TOY-1.I.1ypj9-1 → service:drill-dev (dev), round 1, inputs TOY-1.I.1ypj9/plan@v1
+   0.1s  bot:router               handoff HO-TOY-1.I.1ypj9-1 (dev) new → routed: 开发方案已确认，交给开发（没有可派的 bot，派给服务 drill-dev）
+   0.1s  human                    opened work item TOY-1.I.1ypj9 (TOY-1)
+   0.2s  service:drill-dev        handoff HO-TOY-1.I.1ypj9-1 (dev) routed → in_progress: 服务领取
+   1.2s  artifact                 TOY-1.I.1ypj9/mr@v1 (sha 0f00d28) — now draft
+   1.2s  bot:router               handoff HO-TOY-1.I.1ypj9-2 → service:drill-review (review), round 1, inputs TOY-1.I.1ypj9/mr@v1
+   1.2s  bot:router               handoff HO-TOY-1.I.1ypj9-2 (review) new → routed: MR 已产出，交给审核（没有可派的 bot，派给服务 drill-review）
+   1.2s  service:drill-dev        handoff HO-TOY-1.I.1ypj9-1 (dev) in_progress → done: dev finished
+  14.3s  bot:router               handoff HO-TOY-1.I.1ypj9-2 (review) routed → cancelled: drill-review 13 秒没有处理，超时取消，转人
+  14.3s  bot:router               handoff HO-TOY-1.I.1ypj9-3 → person:owner (person), round 1, inputs TOY-1.I.1ypj9/mr@v1
+  14.3s  bot:router               handoff HO-TOY-1.I.1ypj9-3 (person) new → routed: 审核服务 13 秒没有处理（上限 8 秒），交给人
+  14.6s  mothership               a person was asked
```
