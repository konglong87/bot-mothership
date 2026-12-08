# 接力链路演练报告 / Relay drill report

- 母舰 / mothership: http://127.0.0.1:18701
- 仓库 / repo: toy-app（测试分支 / test branch `dev-test`，测试环境 / test env http://127.0.0.1:18080）
- 开始 / started: 2026-12-08T01:59:01.582Z　运行标记 / run tag: `1wbta`
- 结果 / result: **9/9 通过 passed** ✅　总耗时 / total 110.6s

| 场景 Scenario | 结果 Result | 耗时 Time | 说明 Note |
|---|---|---|---|
| A. Forward, one pass | ✅ 通过 pass | 6.4s |  |
| B. Review sends it back → rework → forward | ✅ 通过 pass | 4.8s |  |
| C. End-to-end test sends it back → rework → forward | ✅ 通过 pass | 12.9s |  |
| D. Test keeps failing → stop and hand to a person (limit 3, then limit 2) | ✅ 通过 pass | 38.8s |  |
| E. Someone tries to merge on an old verdict while the commit has changed | ✅ 通过 pass | 5.7s |  |
| F. Two work items reach deployment together | ✅ 通过 pass | 14.9s |  |
| G. Merge conflict → back to the developer → forward | ✅ 通过 pass | 7.6s |  |
| H. Gate settings: merge automatic, deployment needs a person; rejecting a gate goes to a person | ✅ 通过 pass | 10.0s |  |
| I. A step has nobody answering (reviewer offline) → no deadlock | ✅ 通过 pass | 9.4s |  |

## 场景 A：Forward, one pass

结果 / result: ✅ 通过 pass　耗时 / time: 6.4s　工作项 / work items: `TOY-1.A.1wbta`

步骤 / steps:

- ✅ prepare: reset the test branch, flags, settings and scripts _(0.1s)_
- ✅ open work item TOY-1 _(0.0s)_
- ✅ dev bot delivers an mr (commit pushed to the remote) _(1.3s)_
- ✅ reviewer passes that commit _(0.0s)_
- ✅ the chain stops and waits for the owner before merging (human gate) _(1.2s)_
- ✅ the owner confirms the merge of 20939fe _(0.0s)_
- ✅ merge bot merges into the test branch _(0.9s)_
- ✅ deploy bot deploys the merged version to the test environment _(0.8s)_
- ✅ test bot tests and passes _(2.0s)_
- ✅ work item is finished and the owner is told _(0.0s)_
- ✅ nothing else happened: one round of each, no deploy gate, the fix is live _(0.0s)_

时间线 / timeline:

```
+   0.0s  person:drill-admin       handoff HO-TOY-1.A.1wbta-1 → service:drill-dev (dev), round 1, inputs TOY-1.A.1wbta/plan@v1
+   0.0s  bot:router               handoff HO-TOY-1.A.1wbta-1 (dev) new → routed: 开发方案已确认，交给开发（没有可派的 bot，派给服务 drill-dev）
+   0.0s  human                    opened work item TOY-1.A.1wbta (TOY-1)
+   0.3s  service:drill-dev        handoff HO-TOY-1.A.1wbta-1 (dev) routed → in_progress: 服务领取
+   0.9s  artifact                 TOY-1.A.1wbta/mr@v1 (sha 20939fe) — now draft
+   0.9s  bot:router               handoff HO-TOY-1.A.1wbta-2 → service:drill-review (review), round 1, inputs TOY-1.A.1wbta/mr@v1
+   0.9s  bot:router               handoff HO-TOY-1.A.1wbta-2 (review) new → routed: MR 已产出，交给审核（没有可派的 bot，派给服务 drill-review）
+   0.9s  service:drill-dev        handoff HO-TOY-1.A.1wbta-1 (dev) in_progress → done: dev finished
+   1.1s  service:drill-review     handoff HO-TOY-1.A.1wbta-2 (review) routed → in_progress: 服务领取
+   1.1s  artifact                 TOY-1.A.1wbta/review@v1 (pass, sha 20939fe) — now draft
+   1.1s  bot:router               handoff HO-TOY-1.A.1wbta-2 (review) in_progress → done: TOY-1.A.1wbta/review@v1 已交，这一棒结案
+   1.1s  gate                     GT-TOY-1.A.1wbta-1 merge gate for 20939fe — now confirmed
+   2.5s  bot:router               handoff HO-TOY-1.A.1wbta-3 → service:relay-merge (merge), round 1, inputs TOY-1.A.1wbta/mr@v1 TOY-1.A.1wbta/review@v1
+   2.5s  bot:router               handoff HO-TOY-1.A.1wbta-3 (merge) new → routed: GT-TOY-1.A.1wbta-1 已确认，交给合并（合并到 dev-test）
+   2.5s  human                    confirmed merge gate GT-TOY-1.A.1wbta-1 (commit 20939fe)
+   2.7s  service:relay-merge      handoff HO-TOY-1.A.1wbta-3 (merge) routed → in_progress: 服务领取
+   3.2s  artifact                 TOY-1.A.1wbta/merge@v1 (merged, sha 20939fe, merged 79ad861) — now draft
+   3.2s  bot:router               handoff HO-TOY-1.A.1wbta-3 (merge) in_progress → done: TOY-1.A.1wbta/merge@v1 已交，这一棒结案
+   3.2s  gate                     GT-TOY-1.A.1wbta-2 deploy gate for 20939fe (released by the mothership itself) — now confirmed
+   3.2s  bot:router               handoff HO-TOY-1.A.1wbta-4 → service:relay-deploy (deploy), round 1, inputs TOY-1.A.1wbta/mr@v1 TOY-1.A.1wbta/merge@v1
+   3.2s  bot:router               handoff HO-TOY-1.A.1wbta-4 (deploy) new → routed: GT-TOY-1.A.1wbta-2 按设置自动放行，交给部署（test，版本 79ad8612）
+   3.7s  service:relay-deploy     handoff HO-TOY-1.A.1wbta-4 (deploy) routed → in_progress: 服务领取
+   4.3s  artifact                 TOY-1.A.1wbta/deploy@v1 (ok, sha 20939fe, version 79ad861) — now draft
+   4.3s  bot:router               handoff HO-TOY-1.A.1wbta-5 → service:relay-test (test), round 1, inputs TOY-1.A.1wbta/mr@v1 TOY-1.A.1wbta/deploy@v1 TOY-1.A.1wbta/merge@v1
+   4.3s  bot:router               handoff HO-TOY-1.A.1wbta-5 (test) new → routed: 已部署到 test（版本 79ad8612），交给端到端测试
+   4.3s  bot:router               handoff HO-TOY-1.A.1wbta-4 (deploy) in_progress → done: TOY-1.A.1wbta/deploy@v1 已交，这一棒结案
+   4.7s  service:relay-test       handoff HO-TOY-1.A.1wbta-5 (test) routed → in_progress: 服务领取
+   6.3s  artifact                 TOY-1.A.1wbta/test@v1 (pass, sha 20939fe, version 79ad861) — now draft
+   6.3s  bot:router               handoff HO-TOY-1.A.1wbta-5 (test) in_progress → done: TOY-1.A.1wbta/test@v1 已交，这一棒结案
```

## 场景 B：Review sends it back → rework → forward

结果 / result: ✅ 通过 pass　耗时 / time: 4.8s　工作项 / work items: `TOY-1.B.1wbta`

步骤 / steps:

- ✅ prepare: reset the test branch, flags, settings and scripts _(0.1s)_
- ✅ open work item TOY-1 (reviewer script: changes, then pass) _(0.0s)_
- ✅ dev bot delivers the first mr _(0.8s)_
- ✅ reviewer asks for changes _(0.4s)_
- ✅ the work goes back to the dev bot with the review attached _(0.0s)_
- ✅ dev bot pushes a new commit and delivers a new mr _(0.5s)_
- ✅ the old review is void; the new commit is reviewed again and passes _(0.0s)_
- ✅ no gate or merge ever existed for the old commit _(0.0s)_
- ✅ the owner confirms the merge of bc9482f _(0.0s)_
- ✅ merge bot merges into the test branch _(1.0s)_
- ✅ deploy bot deploys the merged version to the test environment _(1.2s)_
- ✅ test bot tests and passes _(0.8s)_
- ✅ work item is finished and the owner is told _(0.0s)_
- ✅ exactly two review rounds _(0.0s)_

时间线 / timeline:

```
+   0.0s  person:drill-admin       handoff HO-TOY-1.B.1wbta-1 → service:drill-dev (dev), round 1, inputs TOY-1.B.1wbta/plan@v1
+   0.0s  bot:router               handoff HO-TOY-1.B.1wbta-1 (dev) new → routed: 开发方案已确认，交给开发（没有可派的 bot，派给服务 drill-dev）
+   0.0s  human                    opened work item TOY-1.B.1wbta (TOY-1)
+   0.1s  service:drill-dev        handoff HO-TOY-1.B.1wbta-1 (dev) routed → in_progress: 服务领取
+   0.7s  artifact                 TOY-1.B.1wbta/mr@v1 (sha 4603fed) — now draft
+   0.7s  bot:router               handoff HO-TOY-1.B.1wbta-2 → service:drill-review (review), round 1, inputs TOY-1.B.1wbta/mr@v1
+   0.7s  bot:router               handoff HO-TOY-1.B.1wbta-2 (review) new → routed: MR 已产出，交给审核（没有可派的 bot，派给服务 drill-review）
+   0.7s  service:drill-dev        handoff HO-TOY-1.B.1wbta-1 (dev) in_progress → done: dev finished
+   0.8s  service:drill-review     handoff HO-TOY-1.B.1wbta-2 (review) routed → in_progress: 服务领取
+   0.8s  artifact                 TOY-1.B.1wbta/review@v1 (changes, sha 4603fed) — now superseded
+   0.8s  bot:router               handoff HO-TOY-1.B.1wbta-2 (review) in_progress → done: TOY-1.B.1wbta/review@v1 已交，这一棒结案
+   0.8s  bot:router               handoff HO-TOY-1.B.1wbta-3 → service:drill-dev (dev), round 2, inputs TOY-1.B.1wbta/mr@v1 TOY-1.B.1wbta/review@v1
+   0.8s  bot:router               handoff HO-TOY-1.B.1wbta-3 (dev) new → routed: 审核要求修改（第 1/3 轮），退回开发
+   1.1s  service:drill-dev        handoff HO-TOY-1.B.1wbta-3 (dev) routed → in_progress: 服务领取
+   1.6s  artifact                 TOY-1.B.1wbta/mr@v2 (sha bc9482f) — now draft
+   1.6s  bot:router               handoff HO-TOY-1.B.1wbta-3 (dev) in_progress → done: 开发已交新的 TOY-1.B.1wbta/mr@v2，返工结案
+   1.6s  bot:router               handoff HO-TOY-1.B.1wbta-4 → service:drill-review (review), round 2, inputs TOY-1.B.1wbta/mr@v2
+   1.6s  bot:router               handoff HO-TOY-1.B.1wbta-4 (review) new → routed: MR 已产出，交给审核（没有可派的 bot，派给服务 drill-review）
+   1.6s  service:drill-review     handoff HO-TOY-1.B.1wbta-4 (review) routed → in_progress: 服务领取
+   1.7s  artifact                 TOY-1.B.1wbta/review@v2 (pass, sha bc9482f) — now draft
+   1.7s  bot:router               handoff HO-TOY-1.B.1wbta-4 (review) in_progress → done: TOY-1.B.1wbta/review@v2 已交，这一棒结案
+   1.7s  gate                     GT-TOY-1.B.1wbta-1 merge gate for bc9482f — now confirmed
+   1.7s  bot:router               handoff HO-TOY-1.B.1wbta-5 → service:relay-merge (merge), round 1, inputs TOY-1.B.1wbta/mr@v2 TOY-1.B.1wbta/review@v2
+   1.7s  bot:router               handoff HO-TOY-1.B.1wbta-5 (merge) new → routed: GT-TOY-1.B.1wbta-1 已确认，交给合并（合并到 dev-test）
+   1.7s  human                    confirmed merge gate GT-TOY-1.B.1wbta-1 (commit bc9482f)
+   1.8s  service:relay-merge      handoff HO-TOY-1.B.1wbta-5 (merge) routed → in_progress: 服务领取
+   2.3s  artifact                 TOY-1.B.1wbta/merge@v1 (merged, sha bc9482f, merged f7881b8) — now draft
+   2.3s  bot:router               handoff HO-TOY-1.B.1wbta-5 (merge) in_progress → done: TOY-1.B.1wbta/merge@v1 已交，这一棒结案
+   2.3s  gate                     GT-TOY-1.B.1wbta-2 deploy gate for bc9482f (released by the mothership itself) — now confirmed
+   2.4s  bot:router               handoff HO-TOY-1.B.1wbta-6 → service:relay-deploy (deploy), round 1, inputs TOY-1.B.1wbta/mr@v2 TOY-1.B.1wbta/merge@v1
+   2.4s  bot:router               handoff HO-TOY-1.B.1wbta-6 (deploy) new → routed: GT-TOY-1.B.1wbta-2 按设置自动放行，交给部署（test，版本 f7881b8e）
+   2.9s  service:relay-deploy     handoff HO-TOY-1.B.1wbta-6 (deploy) routed → in_progress: 服务领取
+   3.7s  artifact                 TOY-1.B.1wbta/deploy@v1 (ok, sha bc9482f, version f7881b8) — now draft
+   3.8s  bot:router               handoff HO-TOY-1.B.1wbta-7 → service:relay-test (test), round 1, inputs TOY-1.B.1wbta/mr@v2 TOY-1.B.1wbta/deploy@v1 TOY-1.B.1wbta/merge@v1
+   3.8s  bot:router               handoff HO-TOY-1.B.1wbta-7 (test) new → routed: 已部署到 test（版本 f7881b8e），交给端到端测试
+   3.8s  bot:router               handoff HO-TOY-1.B.1wbta-6 (deploy) in_progress → done: TOY-1.B.1wbta/deploy@v1 已交，这一棒结案
+   3.9s  service:relay-test       handoff HO-TOY-1.B.1wbta-7 (test) routed → in_progress: 服务领取
+   4.3s  artifact                 TOY-1.B.1wbta/test@v1 (pass, sha bc9482f, version f7881b8) — now draft
+   4.3s  bot:router               handoff HO-TOY-1.B.1wbta-7 (test) in_progress → done: TOY-1.B.1wbta/test@v1 已交，这一棒结案
```

## 场景 C：End-to-end test sends it back → rework → forward

结果 / result: ✅ 通过 pass　耗时 / time: 12.9s　工作项 / work items: `TOY-2.C.1wbta`

步骤 / steps:

- ✅ prepare: reset the test branch, flags, settings and scripts _(0.1s)_
- ✅ open work item TOY-2 (dev bot gets it right on the 2nd attempt) _(0.0s)_
- ✅ dev bot delivers the first (wrong) mr _(0.8s)_
- ✅ review passes, owner confirms the merge _(0.4s)_
- ✅ merge and deploy succeed _(2.5s)_
- ✅ the end-to-end test fails and says why (steps) _(2.4s)_
- ✅ the work goes back to the dev bot with the test result; it pushes a new commit _(0.8s)_
- ✅ all old conclusions (review, merge, deploy, test of the old commit) are void _(0.0s)_
- ✅ new review → new gate for the new commit _(0.4s)_
- ✅ the owner confirms the merge of c20591c _(0.0s)_
- ✅ merge bot merges into the test branch _(1.8s)_
- ✅ deploy bot deploys the merged version to the test environment _(1.3s)_
- ✅ test bot tests and passes _(2.1s)_
- ✅ work item is finished and the owner is told _(0.0s)_
- ✅ the second round really used the new commit, and the fix is live _(0.2s)_

时间线 / timeline:

```
+   0.0s  person:drill-admin       handoff HO-TOY-2.C.1wbta-1 → service:drill-dev (dev), round 1, inputs TOY-2.C.1wbta/plan@v1
+   0.0s  bot:router               handoff HO-TOY-2.C.1wbta-1 (dev) new → routed: 开发方案已确认，交给开发（没有可派的 bot，派给服务 drill-dev）
+   0.0s  human                    opened work item TOY-2.C.1wbta (TOY-2)
+   0.0s  service:drill-dev        handoff HO-TOY-2.C.1wbta-1 (dev) routed → in_progress: 服务领取
+   0.6s  artifact                 TOY-2.C.1wbta/mr@v1 (sha 0f7b311) — now draft
+   0.6s  bot:router               handoff HO-TOY-2.C.1wbta-2 → service:drill-review (review), round 1, inputs TOY-2.C.1wbta/mr@v1
+   0.6s  bot:router               handoff HO-TOY-2.C.1wbta-2 (review) new → routed: MR 已产出，交给审核（没有可派的 bot，派给服务 drill-review）
+   0.6s  service:drill-dev        handoff HO-TOY-2.C.1wbta-1 (dev) in_progress → done: dev finished
+   0.9s  service:drill-review     handoff HO-TOY-2.C.1wbta-2 (review) routed → in_progress: 服务领取
+   0.9s  artifact                 TOY-2.C.1wbta/review@v1 (pass, sha 0f7b311) — now superseded
+   0.9s  bot:router               handoff HO-TOY-2.C.1wbta-2 (review) in_progress → done: TOY-2.C.1wbta/review@v1 已交，这一棒结案
+   0.9s  gate                     GT-TOY-2.C.1wbta-1 merge gate for 0f7b311 — now confirmed
+   1.2s  bot:router               handoff HO-TOY-2.C.1wbta-3 → service:relay-merge (merge), round 1, inputs TOY-2.C.1wbta/mr@v1 TOY-2.C.1wbta/review@v1
+   1.2s  bot:router               handoff HO-TOY-2.C.1wbta-3 (merge) new → routed: GT-TOY-2.C.1wbta-1 已确认，交给合并（合并到 dev-test）
+   1.2s  human                    confirmed merge gate GT-TOY-2.C.1wbta-1 (commit 0f7b311)
+   1.5s  service:relay-merge      handoff HO-TOY-2.C.1wbta-3 (merge) routed → in_progress: 服务领取
+   2.0s  artifact                 TOY-2.C.1wbta/merge@v1 (merged, sha 0f7b311, merged f1a5140) — now superseded
+   2.0s  bot:router               handoff HO-TOY-2.C.1wbta-3 (merge) in_progress → done: TOY-2.C.1wbta/merge@v1 已交，这一棒结案
+   2.0s  gate                     GT-TOY-2.C.1wbta-2 deploy gate for 0f7b311 (released by the mothership itself) — now confirmed
+   2.0s  bot:router               handoff HO-TOY-2.C.1wbta-4 → service:relay-deploy (deploy), round 1, inputs TOY-2.C.1wbta/mr@v1 TOY-2.C.1wbta/merge@v1
+   2.0s  bot:router               handoff HO-TOY-2.C.1wbta-4 (deploy) new → routed: GT-TOY-2.C.1wbta-2 按设置自动放行，交给部署（test，版本 f1a5140e）
+   2.5s  service:relay-deploy     handoff HO-TOY-2.C.1wbta-4 (deploy) routed → in_progress: 服务领取
+   3.4s  artifact                 TOY-2.C.1wbta/deploy@v1 (ok, sha 0f7b311, version f1a5140) — now superseded
+   3.4s  bot:router               handoff HO-TOY-2.C.1wbta-5 → service:relay-test (test), round 1, inputs TOY-2.C.1wbta/mr@v1 TOY-2.C.1wbta/deploy@v1 TOY-2.C.1wbta/merge@v1
+   3.4s  bot:router               handoff HO-TOY-2.C.1wbta-5 (test) new → routed: 已部署到 test（版本 f1a5140e），交给端到端测试
+   3.4s  bot:router               handoff HO-TOY-2.C.1wbta-4 (deploy) in_progress → done: TOY-2.C.1wbta/deploy@v1 已交，这一棒结案
+   3.5s  service:relay-test       handoff HO-TOY-2.C.1wbta-5 (test) routed → in_progress: 服务领取
+   6.1s  artifact                 TOY-2.C.1wbta/test@v1 (fail, sha 0f7b311, version f1a5140) — now superseded
+   6.1s  bot:router               handoff HO-TOY-2.C.1wbta-5 (test) in_progress → done: TOY-2.C.1wbta/test@v1 已交，这一棒结案
+   6.1s  bot:router               handoff HO-TOY-2.C.1wbta-6 → service:drill-dev (dev), round 2, inputs TOY-2.C.1wbta/mr@v1 TOY-2.C.1wbta/test@v1
+   6.1s  bot:router               handoff HO-TOY-2.C.1wbta-6 (dev) new → routed: 端到端测试不通过（第 1/3 轮）：第 3 步「save a reading and see it in the list」失败：#list li：期望文字包含「be196f4385」，实际：没有匹配的元素
+   6.3s  service:drill-dev        handoff HO-TOY-2.C.1wbta-6 (dev) routed → in_progress: 服务领取
+   6.8s  artifact                 TOY-2.C.1wbta/mr@v2 (sha c20591c) — now draft
+   6.8s  bot:router               handoff HO-TOY-2.C.1wbta-6 (dev) in_progress → done: 开发已交新的 TOY-2.C.1wbta/mr@v2，返工结案
+   6.9s  bot:router               handoff HO-TOY-2.C.1wbta-7 → service:drill-review (review), round 2, inputs TOY-2.C.1wbta/mr@v2
+   6.9s  bot:router               handoff HO-TOY-2.C.1wbta-7 (review) new → routed: MR 已产出，交给审核（没有可派的 bot，派给服务 drill-review）
+   7.0s  service:drill-review     handoff HO-TOY-2.C.1wbta-7 (review) routed → in_progress: 服务领取
+   7.0s  artifact                 TOY-2.C.1wbta/review@v2 (pass, sha c20591c) — now draft
+   7.0s  bot:router               handoff HO-TOY-2.C.1wbta-7 (review) in_progress → done: TOY-2.C.1wbta/review@v2 已交，这一棒结案
+   7.0s  gate                     GT-TOY-2.C.1wbta-3 merge gate for c20591c — now confirmed
+   7.4s  bot:router               handoff HO-TOY-2.C.1wbta-8 → service:relay-merge (merge), round 1, inputs TOY-2.C.1wbta/mr@v2 TOY-2.C.1wbta/review@v2
+   7.4s  bot:router               handoff HO-TOY-2.C.1wbta-8 (merge) new → routed: GT-TOY-2.C.1wbta-3 已确认，交给合并（合并到 dev-test）
+   7.4s  human                    confirmed merge gate GT-TOY-2.C.1wbta-3 (commit c20591c)
+   8.1s  service:relay-merge      handoff HO-TOY-2.C.1wbta-8 (merge) routed → in_progress: 服务领取
+   8.6s  artifact                 TOY-2.C.1wbta/merge@v2 (merged, sha c20591c, merged d7ac938) — now draft
+   8.6s  bot:router               handoff HO-TOY-2.C.1wbta-8 (merge) in_progress → done: TOY-2.C.1wbta/merge@v2 已交，这一棒结案
+   8.6s  gate                     GT-TOY-2.C.1wbta-4 deploy gate for c20591c (released by the mothership itself) — now confirmed
+   8.7s  bot:router               handoff HO-TOY-2.C.1wbta-9 → service:relay-deploy (deploy), round 1, inputs TOY-2.C.1wbta/mr@v2 TOY-2.C.1wbta/merge@v2
+   8.7s  bot:router               handoff HO-TOY-2.C.1wbta-9 (deploy) new → routed: GT-TOY-2.C.1wbta-4 按设置自动放行，交给部署（test，版本 d7ac9382）
+   9.0s  service:relay-deploy     handoff HO-TOY-2.C.1wbta-9 (deploy) routed → in_progress: 服务领取
+  10.3s  artifact                 TOY-2.C.1wbta/deploy@v2 (ok, sha c20591c, version d7ac938) — now draft
+  10.3s  bot:router               handoff HO-TOY-2.C.1wbta-10 → service:relay-test (test), round 1, inputs TOY-2.C.1wbta/mr@v2 TOY-2.C.1wbta/deploy@v2 TOY-2.C.1wbta/merge@v2
+  10.3s  bot:router               handoff HO-TOY-2.C.1wbta-10 (test) new → routed: 已部署到 test（版本 d7ac9382），交给端到端测试
+  10.4s  bot:router               handoff HO-TOY-2.C.1wbta-9 (deploy) in_progress → done: TOY-2.C.1wbta/deploy@v2 已交，这一棒结案
+  11.3s  service:relay-test       handoff HO-TOY-2.C.1wbta-10 (test) routed → in_progress: 服务领取
+  12.2s  artifact                 TOY-2.C.1wbta/test@v2 (pass, sha c20591c, version d7ac938) — now draft
+  12.2s  bot:router               handoff HO-TOY-2.C.1wbta-10 (test) in_progress → done: TOY-2.C.1wbta/test@v2 已交，这一棒结案
```

## 场景 D：Test keeps failing → stop and hand to a person (limit 3, then limit 2)

结果 / result: ✅ 通过 pass　耗时 / time: 38.8s　工作项 / work items: `TOY-2.D3.1wbta`, `TOY-2.D2.1wbta`

步骤 / steps:

- ✅ prepare: reset the test branch, flags, settings and scripts _(0.2s)_
- ✅ open work item TOY-2 (the dev bot never gets it right); test rounds limit = 3 _(0.1s)_
- ✅ run the loop until the chain stops by itself (at most 4 rounds) _(22.1s)_
- ✅ the chain stopped after 3 failed tests and the work item went to a person _(1.6s)_
- ✅ every round left its reason (steps) for the person to read _(0.0s)_
- ✅ start over: test branch back to main, dev bot script reset _(0.1s)_
- ✅ open work item TOY-2 (the dev bot never gets it right); test rounds limit = 2 _(0.0s)_
- ✅ run the loop until the chain stops by itself (at most 3 rounds) _(13.0s)_
- ✅ the chain stopped after 2 failed tests and the work item went to a person _(1.6s)_
- ✅ every round left its reason (steps) for the person to read _(0.0s)_

时间线 / timeline:

```
+   0.0s  person:drill-admin       handoff HO-TOY-2.D3.1wbta-1 → service:drill-dev (dev), round 1, inputs TOY-2.D3.1wbta/plan@v1
+   0.0s  bot:router               handoff HO-TOY-2.D3.1wbta-1 (dev) new → routed: 开发方案已确认，交给开发（没有可派的 bot，派给服务 drill-dev）
+   0.1s  human                    opened work item TOY-2.D3.1wbta (TOY-2)
+   0.4s  service:drill-dev        handoff HO-TOY-2.D3.1wbta-1 (dev) routed → in_progress: 服务领取
+   1.3s  artifact                 TOY-2.D3.1wbta/mr@v1 (sha 285633f) — now draft
+   1.4s  bot:router               handoff HO-TOY-2.D3.1wbta-2 → service:drill-review (review), round 1, inputs TOY-2.D3.1wbta/mr@v1
+   1.4s  bot:router               handoff HO-TOY-2.D3.1wbta-2 (review) new → routed: MR 已产出，交给审核（没有可派的 bot，派给服务 drill-review）
+   1.4s  service:drill-dev        handoff HO-TOY-2.D3.1wbta-1 (dev) in_progress → done: dev finished
+   1.7s  service:drill-review     handoff HO-TOY-2.D3.1wbta-2 (review) routed → in_progress: 服务领取
+   1.7s  artifact                 TOY-2.D3.1wbta/review@v1 (pass, sha 285633f) — now superseded
+   1.7s  bot:router               handoff HO-TOY-2.D3.1wbta-2 (review) in_progress → done: TOY-2.D3.1wbta/review@v1 已交，这一棒结案
+   1.7s  gate                     GT-TOY-2.D3.1wbta-1 merge gate for 285633f — now confirmed
+   2.2s  bot:router               handoff HO-TOY-2.D3.1wbta-3 → service:relay-merge (merge), round 1, inputs TOY-2.D3.1wbta/mr@v1 TOY-2.D3.1wbta/review@v1
+   2.2s  bot:router               handoff HO-TOY-2.D3.1wbta-3 (merge) new → routed: GT-TOY-2.D3.1wbta-1 已确认，交给合并（合并到 dev-test）
+   2.2s  human                    confirmed merge gate GT-TOY-2.D3.1wbta-1 (round 1)
+   2.9s  service:relay-merge      handoff HO-TOY-2.D3.1wbta-3 (merge) routed → in_progress: 服务领取
+   3.8s  artifact                 TOY-2.D3.1wbta/merge@v1 (merged, sha 285633f, merged 657e870) — now superseded
+   3.8s  bot:router               handoff HO-TOY-2.D3.1wbta-3 (merge) in_progress → done: TOY-2.D3.1wbta/merge@v1 已交，这一棒结案
+   3.8s  gate                     GT-TOY-2.D3.1wbta-2 deploy gate for 285633f (released by the mothership itself) — now confirmed
+   3.9s  bot:router               handoff HO-TOY-2.D3.1wbta-4 → service:relay-deploy (deploy), round 1, inputs TOY-2.D3.1wbta/mr@v1 TOY-2.D3.1wbta/merge@v1
+   3.9s  bot:router               handoff HO-TOY-2.D3.1wbta-4 (deploy) new → routed: GT-TOY-2.D3.1wbta-2 按设置自动放行，交给部署（test，版本 657e870e）
+   4.9s  service:relay-deploy     handoff HO-TOY-2.D3.1wbta-4 (deploy) routed → in_progress: 服务领取
+   6.0s  artifact                 TOY-2.D3.1wbta/deploy@v1 (ok, sha 285633f, version 657e870) — now superseded
+   6.0s  bot:router               handoff HO-TOY-2.D3.1wbta-5 → service:relay-test (test), round 1, inputs TOY-2.D3.1wbta/mr@v1 TOY-2.D3.1wbta/deploy@v1 TOY-2.D3.1wbta/merge@v1
+   6.0s  bot:router               handoff HO-TOY-2.D3.1wbta-5 (test) new → routed: 已部署到 test（版本 657e870e），交给端到端测试
+   6.0s  bot:router               handoff HO-TOY-2.D3.1wbta-4 (deploy) in_progress → done: TOY-2.D3.1wbta/deploy@v1 已交，这一棒结案
+   6.5s  service:relay-test       handoff HO-TOY-2.D3.1wbta-5 (test) routed → in_progress: 服务领取
+   9.4s  artifact                 TOY-2.D3.1wbta/test@v1 (fail, sha 285633f, version 657e870) — now superseded
+   9.4s  bot:router               handoff HO-TOY-2.D3.1wbta-5 (test) in_progress → done: TOY-2.D3.1wbta/test@v1 已交，这一棒结案
+   9.4s  bot:router               handoff HO-TOY-2.D3.1wbta-6 → service:drill-dev (dev), round 2, inputs TOY-2.D3.1wbta/mr@v1 TOY-2.D3.1wbta/test@v1
+   9.4s  bot:router               handoff HO-TOY-2.D3.1wbta-6 (dev) new → routed: 端到端测试不通过（第 1/3 轮）：第 3 步「save a reading and see it in the list」失败：#list li：期望文字包含「546a198d0c」，实际：没有匹配的元素
+   9.5s  service:drill-dev        handoff HO-TOY-2.D3.1wbta-6 (dev) routed → in_progress: 服务领取
+  10.1s  artifact                 TOY-2.D3.1wbta/mr@v2 (sha 239b6a4) — now draft
+  10.1s  bot:router               handoff HO-TOY-2.D3.1wbta-6 (dev) in_progress → done: 开发已交新的 TOY-2.D3.1wbta/mr@v2，返工结案
+  10.1s  bot:router               handoff HO-TOY-2.D3.1wbta-7 → service:drill-review (review), round 2, inputs TOY-2.D3.1wbta/mr@v2
+  10.1s  bot:router               handoff HO-TOY-2.D3.1wbta-7 (review) new → routed: MR 已产出，交给审核（没有可派的 bot，派给服务 drill-review）
+  10.4s  service:drill-review     handoff HO-TOY-2.D3.1wbta-7 (review) routed → in_progress: 服务领取
+  10.4s  artifact                 TOY-2.D3.1wbta/review@v2 (pass, sha 239b6a4) — now superseded
+  10.4s  bot:router               handoff HO-TOY-2.D3.1wbta-7 (review) in_progress → done: TOY-2.D3.1wbta/review@v2 已交，这一棒结案
+  10.4s  gate                     GT-TOY-2.D3.1wbta-3 merge gate for 239b6a4 — now confirmed
+  10.8s  bot:router               handoff HO-TOY-2.D3.1wbta-8 → service:relay-merge (merge), round 1, inputs TOY-2.D3.1wbta/mr@v2 TOY-2.D3.1wbta/review@v2
+  10.8s  bot:router               handoff HO-TOY-2.D3.1wbta-8 (merge) new → routed: GT-TOY-2.D3.1wbta-3 已确认，交给合并（合并到 dev-test）
+  10.8s  human                    confirmed merge gate GT-TOY-2.D3.1wbta-3 (round 2)
+  11.1s  service:relay-merge      handoff HO-TOY-2.D3.1wbta-8 (merge) routed → in_progress: 服务领取
+  11.6s  artifact                 TOY-2.D3.1wbta/merge@v2 (merged, sha 239b6a4, merged 947fbf1) — now superseded
+  11.6s  bot:router               handoff HO-TOY-2.D3.1wbta-8 (merge) in_progress → done: TOY-2.D3.1wbta/merge@v2 已交，这一棒结案
+  11.6s  gate                     GT-TOY-2.D3.1wbta-4 deploy gate for 239b6a4 (released by the mothership itself) — now confirmed
+  11.6s  bot:router               handoff HO-TOY-2.D3.1wbta-9 → service:relay-deploy (deploy), round 1, inputs TOY-2.D3.1wbta/mr@v2 TOY-2.D3.1wbta/merge@v2
+  11.6s  bot:router               handoff HO-TOY-2.D3.1wbta-9 (deploy) new → routed: GT-TOY-2.D3.1wbta-4 按设置自动放行，交给部署（test，版本 947fbf17）
+  12.1s  service:relay-deploy     handoff HO-TOY-2.D3.1wbta-9 (deploy) routed → in_progress: 服务领取
+  12.9s  artifact                 TOY-2.D3.1wbta/deploy@v2 (ok, sha 239b6a4, version 947fbf1) — now superseded
+  12.9s  bot:router               handoff HO-TOY-2.D3.1wbta-10 → service:relay-test (test), round 1, inputs TOY-2.D3.1wbta/mr@v2 TOY-2.D3.1wbta/deploy@v2 TOY-2.D3.1wbta/merge@v2
+  12.9s  bot:router               handoff HO-TOY-2.D3.1wbta-10 (test) new → routed: 已部署到 test（版本 947fbf17），交给端到端测试
+  12.9s  bot:router               handoff HO-TOY-2.D3.1wbta-9 (deploy) in_progress → done: TOY-2.D3.1wbta/deploy@v2 已交，这一棒结案
+  13.4s  service:relay-test       handoff HO-TOY-2.D3.1wbta-10 (test) routed → in_progress: 服务领取
+  16.1s  artifact                 TOY-2.D3.1wbta/test@v2 (fail, sha 239b6a4, version 947fbf1) — now superseded
+  16.1s  bot:router               handoff HO-TOY-2.D3.1wbta-10 (test) in_progress → done: TOY-2.D3.1wbta/test@v2 已交，这一棒结案
+  16.2s  bot:router               handoff HO-TOY-2.D3.1wbta-11 → service:drill-dev (dev), round 3, inputs TOY-2.D3.1wbta/mr@v2 TOY-2.D3.1wbta/test@v2
+  16.2s  bot:router               handoff HO-TOY-2.D3.1wbta-11 (dev) new → routed: 端到端测试不通过（第 2/3 轮）：第 3 步「save a reading and see it in the list」失败：#list li：期望文字包含「7a0c6082ff」，实际：没有匹配的元素
+  16.3s  service:drill-dev        handoff HO-TOY-2.D3.1wbta-11 (dev) routed → in_progress: 服务领取
+  16.8s  artifact                 TOY-2.D3.1wbta/mr@v3 (sha 4ad9076) — now draft
+  16.8s  bot:router               handoff HO-TOY-2.D3.1wbta-11 (dev) in_progress → done: 开发已交新的 TOY-2.D3.1wbta/mr@v3，返工结案
+  16.8s  bot:router               handoff HO-TOY-2.D3.1wbta-12 → service:drill-review (review), round 3, inputs TOY-2.D3.1wbta/mr@v3
+  16.8s  bot:router               handoff HO-TOY-2.D3.1wbta-12 (review) new → routed: MR 已产出，交给审核（没有可派的 bot，派给服务 drill-review）
+  17.0s  service:drill-review     handoff HO-TOY-2.D3.1wbta-12 (review) routed → in_progress: 服务领取
+  17.0s  artifact                 TOY-2.D3.1wbta/review@v3 (pass, sha 4ad9076) — now draft
+  17.0s  bot:router               handoff HO-TOY-2.D3.1wbta-12 (review) in_progress → done: TOY-2.D3.1wbta/review@v3 已交，这一棒结案
+  17.0s  gate                     GT-TOY-2.D3.1wbta-5 merge gate for 4ad9076 — now confirmed
+  17.3s  bot:router               handoff HO-TOY-2.D3.1wbta-13 → service:relay-merge (merge), round 1, inputs TOY-2.D3.1wbta/mr@v3 TOY-2.D3.1wbta/review@v3
+  17.3s  bot:router               handoff HO-TOY-2.D3.1wbta-13 (merge) new → routed: GT-TOY-2.D3.1wbta-5 已确认，交给合并（合并到 dev-test）
+  17.3s  human                    confirmed merge gate GT-TOY-2.D3.1wbta-5 (round 3)
+  17.7s  service:relay-merge      handoff HO-TOY-2.D3.1wbta-13 (merge) routed → in_progress: 服务领取
+  18.2s  artifact                 TOY-2.D3.1wbta/merge@v3 (merged, sha 4ad9076, merged c9bd4ff) — now draft
+  18.2s  bot:router               handoff HO-TOY-2.D3.1wbta-13 (merge) in_progress → done: TOY-2.D3.1wbta/merge@v3 已交，这一棒结案
+  18.2s  gate                     GT-TOY-2.D3.1wbta-6 deploy gate for 4ad9076 (released by the mothership itself) — now confirmed
+  18.2s  bot:router               handoff HO-TOY-2.D3.1wbta-14 → service:relay-deploy (deploy), round 1, inputs TOY-2.D3.1wbta/mr@v3 TOY-2.D3.1wbta/merge@v3
+  18.2s  bot:router               handoff HO-TOY-2.D3.1wbta-14 (deploy) new → routed: GT-TOY-2.D3.1wbta-6 按设置自动放行，交给部署（test，版本 c9bd4ff7）
+  18.2s  service:relay-deploy     handoff HO-TOY-2.D3.1wbta-14 (deploy) routed → in_progress: 服务领取
+  19.0s  artifact                 TOY-2.D3.1wbta/deploy@v3 (ok, sha 4ad9076, version c9bd4ff) — now draft
+  19.0s  bot:router               handoff HO-TOY-2.D3.1wbta-15 → service:relay-test (test), round 1, inputs TOY-2.D3.1wbta/mr@v3 TOY-2.D3.1wbta/deploy@v3 TOY-2.D3.1wbta/merge@v3
+  19.0s  bot:router               handoff HO-TOY-2.D3.1wbta-15 (test) new → routed: 已部署到 test（版本 c9bd4ff7），交给端到端测试
+  19.0s  bot:router               handoff HO-TOY-2.D3.1wbta-14 (deploy) in_progress → done: TOY-2.D3.1wbta/deploy@v3 已交，这一棒结案
+  19.2s  service:relay-test       handoff HO-TOY-2.D3.1wbta-15 (test) routed → in_progress: 服务领取
+  21.9s  artifact                 TOY-2.D3.1wbta/test@v3 (fail, sha 4ad9076, version c9bd4ff) — now draft
+  21.9s  bot:router               handoff HO-TOY-2.D3.1wbta-15 (test) in_progress → done: TOY-2.D3.1wbta/test@v3 已交，这一棒结案
+  21.9s  bot:router               handoff HO-TOY-2.D3.1wbta-16 → person:owner (person), round 1, inputs TOY-2.D3.1wbta/test@v3
+  21.9s  bot:router               handoff HO-TOY-2.D3.1wbta-16 (person) new → routed: 端到端测试已不通过 3 轮（上限 3 轮），停止自动循环，转人工
+  23.9s  person:drill-admin       handoff HO-TOY-2.D2.1wbta-1 → service:drill-dev (dev), round 1, inputs TOY-2.D2.1wbta/plan@v1
+  23.9s  bot:router               handoff HO-TOY-2.D2.1wbta-1 (dev) new → routed: 开发方案已确认，交给开发（没有可派的 bot，派给服务 drill-dev）
+  23.9s  human                    opened work item TOY-2.D2.1wbta (TOY-2)
+  24.3s  service:drill-dev        handoff HO-TOY-2.D2.1wbta-1 (dev) routed → in_progress: 服务领取
+  24.8s  artifact                 TOY-2.D2.1wbta/mr@v1 (sha e270e92) — now draft
+  24.8s  bot:router               handoff HO-TOY-2.D2.1wbta-2 → service:drill-review (review), round 1, inputs TOY-2.D2.1wbta/mr@v1
+  24.8s  bot:router               handoff HO-TOY-2.D2.1wbta-2 (review) new → routed: MR 已产出，交给审核（没有可派的 bot，派给服务 drill-review）
+  24.8s  service:drill-dev        handoff HO-TOY-2.D2.1wbta-1 (dev) in_progress → done: dev finished
+  24.8s  service:drill-review     handoff HO-TOY-2.D2.1wbta-2 (review) routed → in_progress: 服务领取
+  24.8s  artifact                 TOY-2.D2.1wbta/review@v1 (pass, sha e270e92) — now superseded
+  24.8s  bot:router               handoff HO-TOY-2.D2.1wbta-2 (review) in_progress → done: TOY-2.D2.1wbta/review@v1 已交，这一棒结案
+  24.8s  gate                     GT-TOY-2.D2.1wbta-1 merge gate for e270e92 — now confirmed
+  25.1s  bot:router               handoff HO-TOY-2.D2.1wbta-3 → service:relay-merge (merge), round 1, inputs TOY-2.D2.1wbta/mr@v1 TOY-2.D2.1wbta/review@v1
+  25.1s  bot:router               handoff HO-TOY-2.D2.1wbta-3 (merge) new → routed: GT-TOY-2.D2.1wbta-1 已确认，交给合并（合并到 dev-test）
+  25.1s  human                    confirmed merge gate GT-TOY-2.D2.1wbta-1 (round 1)
+  25.3s  service:relay-merge      handoff HO-TOY-2.D2.1wbta-3 (merge) routed → in_progress: 服务领取
+  25.8s  artifact                 TOY-2.D2.1wbta/merge@v1 (merged, sha e270e92, merged eb9985d) — now superseded
+  25.9s  bot:router               handoff HO-TOY-2.D2.1wbta-3 (merge) in_progress → done: TOY-2.D2.1wbta/merge@v1 已交，这一棒结案
+  25.9s  gate                     GT-TOY-2.D2.1wbta-2 deploy gate for e270e92 (released by the mothership itself) — now confirmed
+  25.9s  bot:router               handoff HO-TOY-2.D2.1wbta-4 → service:relay-deploy (deploy), round 1, inputs TOY-2.D2.1wbta/mr@v1 TOY-2.D2.1wbta/merge@v1
+  25.9s  bot:router               handoff HO-TOY-2.D2.1wbta-4 (deploy) new → routed: GT-TOY-2.D2.1wbta-2 按设置自动放行，交给部署（test，版本 eb9985d6）
+  26.1s  service:relay-deploy     handoff HO-TOY-2.D2.1wbta-4 (deploy) routed → in_progress: 服务领取
+  26.9s  artifact                 TOY-2.D2.1wbta/deploy@v1 (ok, sha e270e92, version eb9985d) — now superseded
+  26.9s  bot:router               handoff HO-TOY-2.D2.1wbta-5 → service:relay-test (test), round 1, inputs TOY-2.D2.1wbta/mr@v1 TOY-2.D2.1wbta/deploy@v1 TOY-2.D2.1wbta/merge@v1
+  26.9s  bot:router               handoff HO-TOY-2.D2.1wbta-5 (test) new → routed: 已部署到 test（版本 eb9985d6），交给端到端测试
+  26.9s  bot:router               handoff HO-TOY-2.D2.1wbta-4 (deploy) in_progress → done: TOY-2.D2.1wbta/deploy@v1 已交，这一棒结案
+  27.0s  service:relay-test       handoff HO-TOY-2.D2.1wbta-5 (test) routed → in_progress: 服务领取
+  29.7s  artifact                 TOY-2.D2.1wbta/test@v1 (fail, sha e270e92, version eb9985d) — now superseded
+  29.7s  bot:router               handoff HO-TOY-2.D2.1wbta-5 (test) in_progress → done: TOY-2.D2.1wbta/test@v1 已交，这一棒结案
+  29.7s  bot:router               handoff HO-TOY-2.D2.1wbta-6 → service:drill-dev (dev), round 2, inputs TOY-2.D2.1wbta/mr@v1 TOY-2.D2.1wbta/test@v1
+  29.7s  bot:router               handoff HO-TOY-2.D2.1wbta-6 (dev) new → routed: 端到端测试不通过（第 1/2 轮）：第 3 步「save a reading and see it in the list」失败：#list li：期望文字包含「82f50655b1」，实际：没有匹配的元素
+  29.8s  service:drill-dev        handoff HO-TOY-2.D2.1wbta-6 (dev) routed → in_progress: 服务领取
+  30.3s  artifact                 TOY-2.D2.1wbta/mr@v2 (sha 5da02f6) — now draft
+  30.3s  bot:router               handoff HO-TOY-2.D2.1wbta-6 (dev) in_progress → done: 开发已交新的 TOY-2.D2.1wbta/mr@v2，返工结案
+  30.3s  bot:router               handoff HO-TOY-2.D2.1wbta-7 → service:drill-review (review), round 2, inputs TOY-2.D2.1wbta/mr@v2
+  30.3s  bot:router               handoff HO-TOY-2.D2.1wbta-7 (review) new → routed: MR 已产出，交给审核（没有可派的 bot，派给服务 drill-review）
+  30.6s  service:drill-review     handoff HO-TOY-2.D2.1wbta-7 (review) routed → in_progress: 服务领取
+  30.6s  artifact                 TOY-2.D2.1wbta/review@v2 (pass, sha 5da02f6) — now draft
+  30.6s  bot:router               handoff HO-TOY-2.D2.1wbta-7 (review) in_progress → done: TOY-2.D2.1wbta/review@v2 已交，这一棒结案
+  30.6s  gate                     GT-TOY-2.D2.1wbta-3 merge gate for 5da02f6 — now confirmed
+  30.8s  bot:router               handoff HO-TOY-2.D2.1wbta-8 → service:relay-merge (merge), round 1, inputs TOY-2.D2.1wbta/mr@v2 TOY-2.D2.1wbta/review@v2
+  30.8s  bot:router               handoff HO-TOY-2.D2.1wbta-8 (merge) new → routed: GT-TOY-2.D2.1wbta-3 已确认，交给合并（合并到 dev-test）
+  30.8s  human                    confirmed merge gate GT-TOY-2.D2.1wbta-3 (round 2)
+  31.0s  service:relay-merge      handoff HO-TOY-2.D2.1wbta-8 (merge) routed → in_progress: 服务领取
+  31.5s  artifact                 TOY-2.D2.1wbta/merge@v2 (merged, sha 5da02f6, merged 04397ed) — now draft
+  31.5s  bot:router               handoff HO-TOY-2.D2.1wbta-8 (merge) in_progress → done: TOY-2.D2.1wbta/merge@v2 已交，这一棒结案
+  31.5s  gate                     GT-TOY-2.D2.1wbta-4 deploy gate for 5da02f6 (released by the mothership itself) — now confirmed
+  31.5s  bot:router               handoff HO-TOY-2.D2.1wbta-9 → service:relay-deploy (deploy), round 1, inputs TOY-2.D2.1wbta/mr@v2 TOY-2.D2.1wbta/merge@v2
+  31.5s  bot:router               handoff HO-TOY-2.D2.1wbta-9 (deploy) new → routed: GT-TOY-2.D2.1wbta-4 按设置自动放行，交给部署（test，版本 04397ed3）
+  32.0s  service:relay-deploy     handoff HO-TOY-2.D2.1wbta-9 (deploy) routed → in_progress: 服务领取
+  33.1s  artifact                 TOY-2.D2.1wbta/deploy@v2 (ok, sha 5da02f6, version 04397ed) — now draft
+  33.1s  bot:router               handoff HO-TOY-2.D2.1wbta-10 → service:relay-test (test), round 1, inputs TOY-2.D2.1wbta/mr@v2 TOY-2.D2.1wbta/deploy@v2 TOY-2.D2.1wbta/merge@v2
+  33.1s  bot:router               handoff HO-TOY-2.D2.1wbta-10 (test) new → routed: 已部署到 test（版本 04397ed3），交给端到端测试
+  33.1s  bot:router               handoff HO-TOY-2.D2.1wbta-9 (deploy) in_progress → done: TOY-2.D2.1wbta/deploy@v2 已交，这一棒结案
+  33.7s  service:relay-test       handoff HO-TOY-2.D2.1wbta-10 (test) routed → in_progress: 服务领取
+  36.5s  artifact                 TOY-2.D2.1wbta/test@v2 (fail, sha 5da02f6, version 04397ed) — now draft
+  36.5s  bot:router               handoff HO-TOY-2.D2.1wbta-10 (test) in_progress → done: TOY-2.D2.1wbta/test@v2 已交，这一棒结案
+  36.5s  bot:router               handoff HO-TOY-2.D2.1wbta-11 → person:owner (person), round 1, inputs TOY-2.D2.1wbta/test@v2
+  36.5s  bot:router               handoff HO-TOY-2.D2.1wbta-11 (person) new → routed: 端到端测试已不通过 2 轮（上限 2 轮），停止自动循环，转人工
```

## 场景 E：Someone tries to merge on an old verdict while the commit has changed

结果 / result: ✅ 通过 pass　耗时 / time: 5.7s　工作项 / work items: `TOY-1.E.1wbta`

步骤 / steps:

- ✅ prepare: reset the test branch, flags, settings and scripts _(0.1s)_
- ✅ open work item TOY-1; reviewer passes; the merge gate is waiting _(1.2s)_
- ✅ the old merge gate (commit 1) is pending _(0.0s)_
- ✅ the developer pushes another commit meanwhile (new mr) _(0.5s)_
- ✅ the old review and the old gate are void _(0.0s)_
- ✅ pressing "confirm" on the old gate is refused (the verdict is about an older commit) _(0.0s)_
- ✅ the owner confirms the merge of a28610f _(0.0s)_
- ✅ merge bot merges into the test branch _(1.8s)_
- ✅ deploy bot deploys the merged version to the test environment _(0.8s)_
- ✅ test bot tests and passes _(0.8s)_
- ✅ work item is finished and the owner is told _(0.0s)_
- ✅ the new commit goes through review again and the chain finishes on it _(3.8s)_

时间线 / timeline:

```
+   0.0s  person:drill-admin       handoff HO-TOY-1.E.1wbta-1 → service:drill-dev (dev), round 1, inputs TOY-1.E.1wbta/plan@v1
+   0.0s  bot:router               handoff HO-TOY-1.E.1wbta-1 (dev) new → routed: 开发方案已确认，交给开发（没有可派的 bot，派给服务 drill-dev）
+   0.0s  human                    opened work item TOY-1.E.1wbta (TOY-1)
+   0.4s  service:drill-dev        handoff HO-TOY-1.E.1wbta-1 (dev) routed → in_progress: 服务领取
+   0.9s  artifact                 TOY-1.E.1wbta/mr@v1 (sha 4037b52) — now draft
+   0.9s  bot:router               handoff HO-TOY-1.E.1wbta-2 → service:drill-review (review), round 1, inputs TOY-1.E.1wbta/mr@v1
+   0.9s  bot:router               handoff HO-TOY-1.E.1wbta-2 (review) new → routed: MR 已产出，交给审核（没有可派的 bot，派给服务 drill-review）
+   0.9s  service:drill-dev        handoff HO-TOY-1.E.1wbta-1 (dev) in_progress → done: dev finished
+   1.1s  service:drill-review     handoff HO-TOY-1.E.1wbta-2 (review) routed → in_progress: 服务领取
+   1.2s  artifact                 TOY-1.E.1wbta/review@v1 (pass, sha 4037b52) — now superseded
+   1.2s  bot:router               handoff HO-TOY-1.E.1wbta-2 (review) in_progress → done: TOY-1.E.1wbta/review@v1 已交，这一棒结案
+   1.2s  gate                     GT-TOY-1.E.1wbta-1 merge gate for 4037b52 — now superseded
+   1.7s  artifact                 TOY-1.E.1wbta/mr@v2 (sha a28610f) — now draft
+   1.7s  bot:router               handoff HO-TOY-1.E.1wbta-3 → service:drill-review (review), round 2, inputs TOY-1.E.1wbta/mr@v2
+   1.7s  bot:router               handoff HO-TOY-1.E.1wbta-3 (review) new → routed: MR 已产出，交给审核（没有可派的 bot，派给服务 drill-review）
+   1.7s  developer                pushed commit a28610f on top of 4037b52
+   1.7s  human                    tried to confirm old gate GT-TOY-1.E.1wbta-1: refused (409)
+   2.0s  service:drill-review     handoff HO-TOY-1.E.1wbta-3 (review) routed → in_progress: 服务领取
+   2.0s  artifact                 TOY-1.E.1wbta/review@v2 (pass, sha a28610f) — now draft
+   2.0s  bot:router               handoff HO-TOY-1.E.1wbta-3 (review) in_progress → done: TOY-1.E.1wbta/review@v2 已交，这一棒结案
+   2.0s  gate                     GT-TOY-1.E.1wbta-2 merge gate for a28610f — now confirmed
+   2.1s  bot:router               handoff HO-TOY-1.E.1wbta-4 → service:relay-merge (merge), round 1, inputs TOY-1.E.1wbta/mr@v2 TOY-1.E.1wbta/review@v2
+   2.1s  bot:router               handoff HO-TOY-1.E.1wbta-4 (merge) new → routed: GT-TOY-1.E.1wbta-2 已确认，交给合并（合并到 dev-test）
+   2.1s  human                    confirmed merge gate GT-TOY-1.E.1wbta-2 (commit a28610f)
+   3.0s  service:relay-merge      handoff HO-TOY-1.E.1wbta-4 (merge) routed → in_progress: 服务领取
+   3.5s  artifact                 TOY-1.E.1wbta/merge@v1 (merged, sha a28610f, merged a263286) — now draft
+   3.5s  bot:router               handoff HO-TOY-1.E.1wbta-4 (merge) in_progress → done: TOY-1.E.1wbta/merge@v1 已交，这一棒结案
+   3.5s  gate                     GT-TOY-1.E.1wbta-3 deploy gate for a28610f (released by the mothership itself) — now confirmed
+   3.5s  bot:router               handoff HO-TOY-1.E.1wbta-5 → service:relay-deploy (deploy), round 1, inputs TOY-1.E.1wbta/mr@v2 TOY-1.E.1wbta/merge@v1
+   3.5s  bot:router               handoff HO-TOY-1.E.1wbta-5 (deploy) new → routed: GT-TOY-1.E.1wbta-3 按设置自动放行，交给部署（test，版本 a263286c）
+   3.5s  service:relay-deploy     handoff HO-TOY-1.E.1wbta-5 (deploy) routed → in_progress: 服务领取
+   4.3s  artifact                 TOY-1.E.1wbta/deploy@v1 (ok, sha a28610f, version a263286) — now draft
+   4.3s  bot:router               handoff HO-TOY-1.E.1wbta-6 → service:relay-test (test), round 1, inputs TOY-1.E.1wbta/mr@v2 TOY-1.E.1wbta/deploy@v1 TOY-1.E.1wbta/merge@v1
+   4.3s  bot:router               handoff HO-TOY-1.E.1wbta-6 (test) new → routed: 已部署到 test（版本 a263286c），交给端到端测试
+   4.3s  bot:router               handoff HO-TOY-1.E.1wbta-5 (deploy) in_progress → done: TOY-1.E.1wbta/deploy@v1 已交，这一棒结案
+   4.9s  service:relay-test       handoff HO-TOY-1.E.1wbta-6 (test) routed → in_progress: 服务领取
+   5.4s  artifact                 TOY-1.E.1wbta/test@v1 (pass, sha a28610f, version a263286) — now draft
+   5.4s  bot:router               handoff HO-TOY-1.E.1wbta-6 (test) in_progress → done: TOY-1.E.1wbta/test@v1 已交，这一棒结案
```

## 场景 F：Two work items reach deployment together

结果 / result: ✅ 通过 pass　耗时 / time: 14.9s　工作项 / work items: `TOY-2.F2.1wbta`, `TOY-1.F1.1wbta`

步骤 / steps:

- ✅ prepare: reset the test branch, flags, settings and scripts _(0.1s)_
- ✅ make the pipeline slow (3 s) and open TOY-1 and TOY-2 at the same time _(0.0s)_
- ✅ both get an mr and a passing review; the owner confirms both merges back to back _(2.0s)_
- ✅ both merges land and both reach the test result _(12.7s)_
- ✅ the environment was deployed one version at a time (pipeline log shows no overlap, no "two at once" failure) _(0.0s)_
- ✅ the mothership agrees: the two deploy handoffs were never in progress at the same time _(0.0s)_
- ✅ both work items finish (the test environment is shared: each test must still see its own version) _(0.0s)_

时间线 / timeline:

```
+   0.0s  person:drill-admin       handoff HO-TOY-2.F2.1wbta-1 → service:drill-dev (dev), round 1, inputs TOY-2.F2.1wbta/plan@v1
+   0.0s  bot:router               handoff HO-TOY-2.F2.1wbta-1 (dev) new → routed: 开发方案已确认，交给开发（没有可派的 bot，派给服务 drill-dev）
+   0.0s  person:drill-admin       handoff HO-TOY-1.F1.1wbta-1 → service:drill-dev (dev), round 1, inputs TOY-1.F1.1wbta/plan@v1
+   0.0s  bot:router               handoff HO-TOY-1.F1.1wbta-1 (dev) new → routed: 开发方案已确认，交给开发（没有可派的 bot，派给服务 drill-dev）
+   0.0s  human                    opened work item TOY-2.F2.1wbta (TOY-2)
+   0.0s  human                    opened work item TOY-1.F1.1wbta (TOY-1)
+   0.3s  service:drill-dev        handoff HO-TOY-1.F1.1wbta-1 (dev) routed → in_progress: 服务领取
+   0.8s  artifact                 TOY-1.F1.1wbta/mr@v1 (sha 891e351) — now draft
+   0.8s  bot:router               handoff HO-TOY-1.F1.1wbta-2 → service:drill-review (review), round 1, inputs TOY-1.F1.1wbta/mr@v1
+   0.8s  bot:router               handoff HO-TOY-1.F1.1wbta-2 (review) new → routed: MR 已产出，交给审核（没有可派的 bot，派给服务 drill-review）
+   0.8s  service:drill-dev        handoff HO-TOY-1.F1.1wbta-1 (dev) in_progress → done: dev finished
+   0.8s  service:drill-dev        handoff HO-TOY-2.F2.1wbta-1 (dev) routed → in_progress: 服务领取
+   0.9s  service:drill-review     handoff HO-TOY-1.F1.1wbta-2 (review) routed → in_progress: 服务领取
+   0.9s  artifact                 TOY-1.F1.1wbta/review@v1 (pass, sha 891e351) — now draft
+   0.9s  bot:router               handoff HO-TOY-1.F1.1wbta-2 (review) in_progress → done: TOY-1.F1.1wbta/review@v1 已交，这一棒结案
+   0.9s  gate                     GT-TOY-1.F1.1wbta-1 merge gate for 891e351 — now confirmed
+   1.3s  artifact                 TOY-2.F2.1wbta/mr@v1 (sha 53ec138) — now draft
+   1.3s  bot:router               handoff HO-TOY-2.F2.1wbta-2 → service:drill-review (review), round 1, inputs TOY-2.F2.1wbta/mr@v1
+   1.3s  bot:router               handoff HO-TOY-2.F2.1wbta-2 (review) new → routed: MR 已产出，交给审核（没有可派的 bot，派给服务 drill-review）
+   1.3s  service:drill-dev        handoff HO-TOY-2.F2.1wbta-1 (dev) in_progress → done: dev finished
+   1.7s  service:drill-review     handoff HO-TOY-2.F2.1wbta-2 (review) routed → in_progress: 服务领取
+   1.7s  artifact                 TOY-2.F2.1wbta/review@v1 (pass, sha 53ec138) — now draft
+   1.8s  bot:router               handoff HO-TOY-2.F2.1wbta-2 (review) in_progress → done: TOY-2.F2.1wbta/review@v1 已交，这一棒结案
+   1.8s  gate                     GT-TOY-2.F2.1wbta-1 merge gate for 53ec138 — now confirmed
+   2.0s  bot:router               handoff HO-TOY-1.F1.1wbta-3 → service:relay-merge (merge), round 1, inputs TOY-1.F1.1wbta/mr@v1 TOY-1.F1.1wbta/review@v1
+   2.0s  bot:router               handoff HO-TOY-1.F1.1wbta-3 (merge) new → routed: GT-TOY-1.F1.1wbta-1 已确认，交给合并（合并到 dev-test）
+   2.1s  human                    confirmed merge gate GT-TOY-1.F1.1wbta-1 (commit 891e351)
+   2.1s  bot:router               handoff HO-TOY-2.F2.1wbta-3 → service:relay-merge (merge), round 1, inputs TOY-2.F2.1wbta/mr@v1 TOY-2.F2.1wbta/review@v1
+   2.1s  bot:router               handoff HO-TOY-2.F2.1wbta-3 (merge) new → routed: GT-TOY-2.F2.1wbta-1 已确认，交给合并（合并到 dev-test）
+   2.1s  human                    confirmed merge gate GT-TOY-2.F2.1wbta-1 (commit 53ec138)
+   2.9s  service:relay-merge      handoff HO-TOY-1.F1.1wbta-3 (merge) routed → in_progress: 服务领取
+   3.4s  artifact                 TOY-1.F1.1wbta/merge@v1 (merged, sha 891e351, merged a0e0f2f) — now draft
+   3.4s  bot:router               handoff HO-TOY-1.F1.1wbta-3 (merge) in_progress → done: TOY-1.F1.1wbta/merge@v1 已交，这一棒结案
+   3.4s  gate                     GT-TOY-1.F1.1wbta-2 deploy gate for 891e351 (released by the mothership itself) — now confirmed
+   3.4s  bot:router               handoff HO-TOY-1.F1.1wbta-4 → service:relay-deploy (deploy), round 1, inputs TOY-1.F1.1wbta/mr@v1 TOY-1.F1.1wbta/merge@v1
+   3.4s  bot:router               handoff HO-TOY-1.F1.1wbta-4 (deploy) new → routed: GT-TOY-1.F1.1wbta-2 按设置自动放行，交给部署（test，版本 a0e0f2f4）
+   3.4s  service:relay-merge      handoff HO-TOY-2.F2.1wbta-3 (merge) routed → in_progress: 服务领取
+   3.7s  service:relay-deploy     handoff HO-TOY-1.F1.1wbta-4 (deploy) routed → in_progress: 服务领取
+   4.0s  artifact                 TOY-2.F2.1wbta/merge@v1 (merged, sha 53ec138, merged e56fdfb) — now draft
+   4.0s  bot:router               handoff HO-TOY-2.F2.1wbta-3 (merge) in_progress → done: TOY-2.F2.1wbta/merge@v1 已交，这一棒结案
+   4.0s  gate                     GT-TOY-2.F2.1wbta-2 deploy gate for 53ec138 (released by the mothership itself) — now confirmed
+   4.0s  bot:router               handoff HO-TOY-2.F2.1wbta-4 → service:relay-deploy (deploy), round 1, inputs TOY-2.F2.1wbta/mr@v1 TOY-2.F2.1wbta/merge@v1
+   7.8s  artifact                 TOY-1.F1.1wbta/deploy@v1 (ok, sha 891e351, version a0e0f2f) — now draft
+   7.8s  bot:router               handoff HO-TOY-1.F1.1wbta-5 → service:relay-test (test), round 1, inputs TOY-1.F1.1wbta/mr@v1 TOY-1.F1.1wbta/deploy@v1 TOY-1.F1.1wbta/merge@v1
+   7.8s  bot:router               handoff HO-TOY-1.F1.1wbta-5 (test) new → routed: 已部署到 test（版本 a0e0f2f4），交给端到端测试
+   7.8s  bot:router               handoff HO-TOY-1.F1.1wbta-4 (deploy) in_progress → done: TOY-1.F1.1wbta/deploy@v1 已交，这一棒结案
+   7.9s  service:relay-test       handoff HO-TOY-1.F1.1wbta-5 (test) routed → in_progress: 服务领取
+   8.4s  artifact                 TOY-1.F1.1wbta/test@v1 (pass, sha 891e351, version a0e0f2f) — now draft
+   8.4s  bot:router               handoff HO-TOY-1.F1.1wbta-5 (test) in_progress → done: TOY-1.F1.1wbta/test@v1 已交，这一棒结案
+   8.4s  bot:router               handoff HO-TOY-2.F2.1wbta-4 (deploy) new → routed: 环境 test 空闲，轮到它部署
+   8.8s  service:relay-deploy     handoff HO-TOY-2.F2.1wbta-4 (deploy) routed → in_progress: 服务领取
+  12.6s  artifact                 TOY-2.F2.1wbta/deploy@v1 (ok, sha 53ec138, version e56fdfb) — now draft
+  12.6s  bot:router               handoff HO-TOY-2.F2.1wbta-5 → service:relay-test (test), round 1, inputs TOY-2.F2.1wbta/mr@v1 TOY-2.F2.1wbta/deploy@v1 TOY-2.F2.1wbta/merge@v1
+  12.6s  bot:router               handoff HO-TOY-2.F2.1wbta-5 (test) new → routed: 已部署到 test（版本 e56fdfbb），交给端到端测试
+  12.6s  bot:router               handoff HO-TOY-2.F2.1wbta-4 (deploy) in_progress → done: TOY-2.F2.1wbta/deploy@v1 已交，这一棒结案
+  13.5s  service:relay-test       handoff HO-TOY-2.F2.1wbta-5 (test) routed → in_progress: 服务领取
+  14.3s  artifact                 TOY-2.F2.1wbta/test@v1 (pass, sha 53ec138, version e56fdfb) — now draft
+  14.3s  bot:router               handoff HO-TOY-2.F2.1wbta-5 (test) in_progress → done: TOY-2.F2.1wbta/test@v1 已交，这一棒结案
```

## 场景 G：Merge conflict → back to the developer → forward

结果 / result: ✅ 通过 pass　耗时 / time: 7.6s　工作项 / work items: `TOY-1.G.1wbta`

步骤 / steps:

- ✅ prepare: reset the test branch, flags, settings and scripts _(0.1s)_
- ✅ a teammate pushes a conflicting change to the test branch; open work item TOY-1 _(0.3s)_
- ✅ dev bot delivers an mr; review passes; the owner confirms the merge _(1.2s)_
- ✅ the merge bot reports a conflict (and does not push anything) _(1.6s)_
- ✅ the work goes back to the dev bot with the merge result; it brings in the test branch and pushes again _(0.8s)_
- ✅ the owner confirms the merge of 29c43b2 _(0.0s)_
- ✅ merge bot merges into the test branch _(1.7s)_
- ✅ deploy bot deploys the merged version to the test environment _(0.8s)_
- ✅ test bot tests and passes _(0.8s)_
- ✅ work item is finished and the owner is told _(0.0s)_
- ✅ review again, merge again, deploy, test, finished _(3.5s)_

时间线 / timeline:

```
+   0.0s  teammate                 pushed a change to the same line on dev-test
+   0.0s  person:drill-admin       handoff HO-TOY-1.G.1wbta-1 → service:drill-dev (dev), round 1, inputs TOY-1.G.1wbta/plan@v1
+   0.0s  bot:router               handoff HO-TOY-1.G.1wbta-1 (dev) new → routed: 开发方案已确认，交给开发（没有可派的 bot，派给服务 drill-dev）
+   0.0s  human                    opened work item TOY-1.G.1wbta (TOY-1)
+   0.2s  service:drill-dev        handoff HO-TOY-1.G.1wbta-1 (dev) routed → in_progress: 服务领取
+   0.8s  artifact                 TOY-1.G.1wbta/mr@v1 (sha c52fd47) — now draft
+   0.8s  bot:router               handoff HO-TOY-1.G.1wbta-2 → service:drill-review (review), round 1, inputs TOY-1.G.1wbta/mr@v1
+   0.8s  bot:router               handoff HO-TOY-1.G.1wbta-2 (review) new → routed: MR 已产出，交给审核（没有可派的 bot，派给服务 drill-review）
+   0.8s  service:drill-dev        handoff HO-TOY-1.G.1wbta-1 (dev) in_progress → done: dev finished
+   1.0s  service:drill-review     handoff HO-TOY-1.G.1wbta-2 (review) routed → in_progress: 服务领取
+   1.0s  artifact                 TOY-1.G.1wbta/review@v1 (pass, sha c52fd47) — now superseded
+   1.0s  bot:router               handoff HO-TOY-1.G.1wbta-2 (review) in_progress → done: TOY-1.G.1wbta/review@v1 已交，这一棒结案
+   1.0s  gate                     GT-TOY-1.G.1wbta-1 merge gate for c52fd47 — now confirmed
+   1.2s  bot:router               handoff HO-TOY-1.G.1wbta-3 → service:relay-merge (merge), round 1, inputs TOY-1.G.1wbta/mr@v1 TOY-1.G.1wbta/review@v1
+   1.2s  bot:router               handoff HO-TOY-1.G.1wbta-3 (merge) new → routed: GT-TOY-1.G.1wbta-1 已确认，交给合并（合并到 dev-test）
+   1.2s  human                    confirmed merge gate GT-TOY-1.G.1wbta-1 (commit c52fd47)
+   2.1s  service:relay-merge      handoff HO-TOY-1.G.1wbta-3 (merge) routed → in_progress: 服务领取
+   2.6s  artifact                 TOY-1.G.1wbta/merge@v1 (conflict, sha c52fd47) — now superseded
+   2.6s  bot:router               handoff HO-TOY-1.G.1wbta-3 (merge) in_progress → done: TOY-1.G.1wbta/merge@v1 已交，这一棒结案
+   2.6s  bot:router               handoff HO-TOY-1.G.1wbta-4 → service:drill-dev (dev), round 2, inputs TOY-1.G.1wbta/mr@v1 TOY-1.G.1wbta/merge@v1
+   2.6s  bot:router               handoff HO-TOY-1.G.1wbta-4 (dev) new → routed: 合并有冲突，退回开发：合并 c52fd471ea2b 到 dev-test 有冲突：server.js
+   2.9s  service:drill-dev        handoff HO-TOY-1.G.1wbta-4 (dev) routed → in_progress: 服务领取
+   3.5s  artifact                 TOY-1.G.1wbta/mr@v2 (sha 29c43b2) — now draft
+   3.5s  bot:router               handoff HO-TOY-1.G.1wbta-4 (dev) in_progress → done: 开发已交新的 TOY-1.G.1wbta/mr@v2，返工结案
+   3.5s  bot:router               handoff HO-TOY-1.G.1wbta-5 → service:drill-review (review), round 2, inputs TOY-1.G.1wbta/mr@v2
+   3.5s  bot:router               handoff HO-TOY-1.G.1wbta-5 (review) new → routed: MR 已产出，交给审核（没有可派的 bot，派给服务 drill-review）
+   3.6s  service:drill-review     handoff HO-TOY-1.G.1wbta-5 (review) routed → in_progress: 服务领取
+   3.6s  artifact                 TOY-1.G.1wbta/review@v2 (pass, sha 29c43b2) — now draft
+   3.6s  bot:router               handoff HO-TOY-1.G.1wbta-5 (review) in_progress → done: TOY-1.G.1wbta/review@v2 已交，这一棒结案
+   3.6s  gate                     GT-TOY-1.G.1wbta-2 merge gate for 29c43b2 — now confirmed
+   3.7s  bot:router               handoff HO-TOY-1.G.1wbta-6 → service:relay-merge (merge), round 1, inputs TOY-1.G.1wbta/mr@v2 TOY-1.G.1wbta/review@v2
+   3.7s  bot:router               handoff HO-TOY-1.G.1wbta-6 (merge) new → routed: GT-TOY-1.G.1wbta-2 已确认，交给合并（合并到 dev-test）
+   3.7s  human                    confirmed merge gate GT-TOY-1.G.1wbta-2 (commit 29c43b2)
+   4.7s  service:relay-merge      handoff HO-TOY-1.G.1wbta-6 (merge) routed → in_progress: 服务领取
+   5.2s  artifact                 TOY-1.G.1wbta/merge@v2 (merged, sha 29c43b2, merged fffa62e) — now draft
+   5.2s  bot:router               handoff HO-TOY-1.G.1wbta-6 (merge) in_progress → done: TOY-1.G.1wbta/merge@v2 已交，这一棒结案
+   5.2s  gate                     GT-TOY-1.G.1wbta-3 deploy gate for 29c43b2 (released by the mothership itself) — now confirmed
+   5.2s  bot:router               handoff HO-TOY-1.G.1wbta-7 → service:relay-deploy (deploy), round 1, inputs TOY-1.G.1wbta/mr@v2 TOY-1.G.1wbta/merge@v2
+   5.2s  bot:router               handoff HO-TOY-1.G.1wbta-7 (deploy) new → routed: GT-TOY-1.G.1wbta-3 按设置自动放行，交给部署（test，版本 fffa62e1）
+   5.3s  service:relay-deploy     handoff HO-TOY-1.G.1wbta-7 (deploy) routed → in_progress: 服务领取
+   6.1s  artifact                 TOY-1.G.1wbta/deploy@v1 (ok, sha 29c43b2, version fffa62e) — now draft
+   6.1s  bot:router               handoff HO-TOY-1.G.1wbta-8 → service:relay-test (test), round 1, inputs TOY-1.G.1wbta/mr@v2 TOY-1.G.1wbta/deploy@v1 TOY-1.G.1wbta/merge@v2
+   6.1s  bot:router               handoff HO-TOY-1.G.1wbta-8 (test) new → routed: 已部署到 test（版本 fffa62e1），交给端到端测试
+   6.1s  bot:router               handoff HO-TOY-1.G.1wbta-7 (deploy) in_progress → done: TOY-1.G.1wbta/deploy@v1 已交，这一棒结案
+   6.3s  service:relay-test       handoff HO-TOY-1.G.1wbta-8 (test) routed → in_progress: 服务领取
+   6.8s  artifact                 TOY-1.G.1wbta/test@v1 (pass, sha 29c43b2, version fffa62e) — now draft
+   6.8s  bot:router               handoff HO-TOY-1.G.1wbta-8 (test) in_progress → done: TOY-1.G.1wbta/test@v1 已交，这一棒结案
```

## 场景 H：Gate settings: merge automatic, deployment needs a person; rejecting a gate goes to a person

结果 / result: ✅ 通过 pass　耗时 / time: 10.0s　工作项 / work items: `TOY-1.H.1wbta`, `TOY-1.Hr.1wbta`

步骤 / steps:

- ✅ prepare: reset the test branch, flags, settings and scripts _(0.1s)_
- ✅ set merge = auto, deploy = human on the web settings; open TOY-1 _(0.0s)_
- ✅ mr delivered and reviewed _(1.6s)_
- ✅ the merge happens by itself, with no merge gate _(1.4s)_
- ✅ the chain stops at the deploy gate: nothing is deployed until the owner confirms _(1.2s)_
- ✅ the owner confirms; deploy, test and finish _(2.1s)_
- ✅ a second work item: the owner REJECTS the deploy gate (with a reason) _(2.1s)_
- ✅ after a rejection the work item goes to a person: no deployment, no automatic return to the dev bot _(1.6s)_

时间线 / timeline:

```
+   0.0s  person:drill-admin       handoff HO-TOY-1.H.1wbta-1 → service:drill-dev (dev), round 1, inputs TOY-1.H.1wbta/plan@v1
+   0.0s  bot:router               handoff HO-TOY-1.H.1wbta-1 (dev) new → routed: 开发方案已确认，交给开发（没有可派的 bot，派给服务 drill-dev）
+   0.0s  human                    opened work item TOY-1.H.1wbta (TOY-1)
+   0.4s  service:drill-dev        handoff HO-TOY-1.H.1wbta-1 (dev) routed → in_progress: 服务领取
+   1.0s  artifact                 TOY-1.H.1wbta/mr@v1 (sha 6d712d2) — now draft
+   1.0s  bot:router               handoff HO-TOY-1.H.1wbta-2 → service:drill-review (review), round 1, inputs TOY-1.H.1wbta/mr@v1
+   1.0s  bot:router               handoff HO-TOY-1.H.1wbta-2 (review) new → routed: MR 已产出，交给审核（没有可派的 bot，派给服务 drill-review）
+   1.0s  service:drill-dev        handoff HO-TOY-1.H.1wbta-1 (dev) in_progress → done: dev finished
+   1.4s  service:drill-review     handoff HO-TOY-1.H.1wbta-2 (review) routed → in_progress: 服务领取
+   1.4s  artifact                 TOY-1.H.1wbta/review@v1 (pass, sha 6d712d2) — now draft
+   1.4s  bot:router               handoff HO-TOY-1.H.1wbta-2 (review) in_progress → done: TOY-1.H.1wbta/review@v1 已交，这一棒结案
+   1.4s  gate                     GT-TOY-1.H.1wbta-1 merge gate for 6d712d2 (released by the mothership itself) — now confirmed
+   1.4s  bot:router               handoff HO-TOY-1.H.1wbta-3 → service:relay-merge (merge), round 1, inputs TOY-1.H.1wbta/mr@v1 TOY-1.H.1wbta/review@v1
+   1.4s  bot:router               handoff HO-TOY-1.H.1wbta-3 (merge) new → routed: GT-TOY-1.H.1wbta-1 按设置自动放行，交给合并（合并到 dev-test）
+   2.1s  service:relay-merge      handoff HO-TOY-1.H.1wbta-3 (merge) routed → in_progress: 服务领取
+   2.6s  artifact                 TOY-1.H.1wbta/merge@v1 (merged, sha 6d712d2, merged 4b1de3a) — now draft
+   2.6s  bot:router               handoff HO-TOY-1.H.1wbta-3 (merge) in_progress → done: TOY-1.H.1wbta/merge@v1 已交，这一棒结案
+   2.6s  gate                     GT-TOY-1.H.1wbta-2 deploy gate for 6d712d2 — now confirmed
+   4.3s  bot:router               handoff HO-TOY-1.H.1wbta-4 → service:relay-deploy (deploy), round 1, inputs TOY-1.H.1wbta/mr@v1 TOY-1.H.1wbta/merge@v1
+   4.3s  bot:router               handoff HO-TOY-1.H.1wbta-4 (deploy) new → routed: GT-TOY-1.H.1wbta-2 已确认，交给部署（test，版本 4b1de3a9）
+   4.3s  human                    confirmed deploy gate GT-TOY-1.H.1wbta-2 (commit 6d712d2)
+   4.5s  service:relay-deploy     handoff HO-TOY-1.H.1wbta-4 (deploy) routed → in_progress: 服务领取
+   5.5s  artifact                 TOY-1.H.1wbta/deploy@v1 (ok, sha 6d712d2, version 4b1de3a) — now draft
+   5.5s  bot:router               handoff HO-TOY-1.H.1wbta-5 → service:relay-test (test), round 1, inputs TOY-1.H.1wbta/mr@v1 TOY-1.H.1wbta/deploy@v1 TOY-1.H.1wbta/merge@v1
+   5.5s  bot:router               handoff HO-TOY-1.H.1wbta-5 (test) new → routed: 已部署到 test（版本 4b1de3a9），交给端到端测试
+   5.5s  bot:router               handoff HO-TOY-1.H.1wbta-4 (deploy) in_progress → done: TOY-1.H.1wbta/deploy@v1 已交，这一棒结案
+   5.7s  service:relay-test       handoff HO-TOY-1.H.1wbta-5 (test) routed → in_progress: 服务领取
+   6.2s  artifact                 TOY-1.H.1wbta/test@v1 (pass, sha 6d712d2, version 4b1de3a) — now draft
+   6.2s  bot:router               handoff HO-TOY-1.H.1wbta-5 (test) in_progress → done: TOY-1.H.1wbta/test@v1 已交，这一棒结案
+   6.3s  person:drill-admin       handoff HO-TOY-1.Hr.1wbta-1 → service:drill-dev (dev), round 1, inputs TOY-1.Hr.1wbta/plan@v1
+   6.3s  bot:router               handoff HO-TOY-1.Hr.1wbta-1 (dev) new → routed: 开发方案已确认，交给开发（没有可派的 bot，派给服务 drill-dev）
+   6.3s  human                    opened work item TOY-1.Hr.1wbta (TOY-1)
+   6.5s  service:drill-dev        handoff HO-TOY-1.Hr.1wbta-1 (dev) routed → in_progress: 服务领取
+   7.0s  artifact                 TOY-1.Hr.1wbta/mr@v1 (sha d3449b8) — now draft
+   7.0s  bot:router               handoff HO-TOY-1.Hr.1wbta-2 → service:drill-review (review), round 1, inputs TOY-1.Hr.1wbta/mr@v1
+   7.0s  bot:router               handoff HO-TOY-1.Hr.1wbta-2 (review) new → routed: MR 已产出，交给审核（没有可派的 bot，派给服务 drill-review）
+   7.0s  service:drill-dev        handoff HO-TOY-1.Hr.1wbta-1 (dev) in_progress → done: dev finished
+   7.3s  service:drill-review     handoff HO-TOY-1.Hr.1wbta-2 (review) routed → in_progress: 服务领取
+   7.3s  artifact                 TOY-1.Hr.1wbta/review@v1 (pass, sha d3449b8) — now draft
+   7.3s  bot:router               handoff HO-TOY-1.Hr.1wbta-2 (review) in_progress → done: TOY-1.Hr.1wbta/review@v1 已交，这一棒结案
+   7.3s  gate                     GT-TOY-1.Hr.1wbta-1 merge gate for d3449b8 (released by the mothership itself) — now confirmed
+   7.3s  bot:router               handoff HO-TOY-1.Hr.1wbta-3 → service:relay-merge (merge), round 1, inputs TOY-1.Hr.1wbta/mr@v1 TOY-1.Hr.1wbta/review@v1
+   7.3s  bot:router               handoff HO-TOY-1.Hr.1wbta-3 (merge) new → routed: GT-TOY-1.Hr.1wbta-1 按设置自动放行，交给合并（合并到 dev-test）
+   7.7s  service:relay-merge      handoff HO-TOY-1.Hr.1wbta-3 (merge) routed → in_progress: 服务领取
+   8.3s  artifact                 TOY-1.Hr.1wbta/merge@v1 (merged, sha d3449b8, merged 30f94d2) — now draft
+   8.3s  bot:router               handoff HO-TOY-1.Hr.1wbta-3 (merge) in_progress → done: TOY-1.Hr.1wbta/merge@v1 已交，这一棒结案
+   8.3s  gate                     GT-TOY-1.Hr.1wbta-2 deploy gate for d3449b8 — now rejected
+   8.3s  bot:router               handoff HO-TOY-1.Hr.1wbta-4 → person:owner (person), round 1, inputs TOY-1.Hr.1wbta/merge@v1
+   8.3s  bot:router               handoff HO-TOY-1.Hr.1wbta-4 (person) new → routed: GT-TOY-1.Hr.1wbta-2 被驳回：relay drill: not now, the environment is needed for something else
+   8.3s  human                    rejected deploy gate GT-TOY-1.Hr.1wbta-2 with a reason
```

## 场景 I：A step has nobody answering (reviewer offline) → no deadlock

结果 / result: ✅ 通过 pass　耗时 / time: 9.4s　工作项 / work items: `TOY-1.I.1wbta`

步骤 / steps:

- ✅ prepare: reset the test branch, flags, settings and scripts _(0.1s)_
- ✅ the reviewer goes offline; a routed handoff may wait at most 8 s; open TOY-1 _(0.0s)_
- ✅ dev bot delivers an mr; the review handoff sits unclaimed _(1.2s)_
- ✅ within 38 s the mothership reroutes it to another reviewer or hands the work item to a person _(8.1s)_
- ✅ the reviewer comes back; the work item can still be completed or at least is not stuck silently _(0.0s)_

时间线 / timeline:

```
+   0.0s  drill                    reviewer stopped answering
+   0.0s  person:drill-admin       handoff HO-TOY-1.I.1wbta-1 → service:drill-dev (dev), round 1, inputs TOY-1.I.1wbta/plan@v1
+   0.0s  bot:router               handoff HO-TOY-1.I.1wbta-1 (dev) new → routed: 开发方案已确认，交给开发（没有可派的 bot，派给服务 drill-dev）
+   0.0s  human                    opened work item TOY-1.I.1wbta (TOY-1)
+   0.3s  service:drill-dev        handoff HO-TOY-1.I.1wbta-1 (dev) routed → in_progress: 服务领取
+   0.8s  artifact                 TOY-1.I.1wbta/mr@v1 (sha 254dfb1) — now draft
+   0.9s  bot:router               handoff HO-TOY-1.I.1wbta-2 → service:drill-review (review), round 1, inputs TOY-1.I.1wbta/mr@v1
+   0.9s  bot:router               handoff HO-TOY-1.I.1wbta-2 (review) new → routed: MR 已产出，交给审核（没有可派的 bot，派给服务 drill-review）
+   0.9s  service:drill-dev        handoff HO-TOY-1.I.1wbta-1 (dev) in_progress → done: dev finished
+   9.2s  bot:router               handoff HO-TOY-1.I.1wbta-2 (review) routed → cancelled: drill-review 8 秒没有处理，超时取消，转人
+   9.2s  bot:router               handoff HO-TOY-1.I.1wbta-3 → person:owner (person), round 1, inputs TOY-1.I.1wbta/mr@v1
+   9.2s  bot:router               handoff HO-TOY-1.I.1wbta-3 (person) new → routed: 审核服务 8 秒没有处理（上限 8 秒），交给人
+   9.3s  mothership               a person was asked
```
