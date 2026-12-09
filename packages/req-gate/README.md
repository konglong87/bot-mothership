# req-gate（需求门禁的纯逻辑）

不依赖任何 bot 运行时（不依赖 DSH、不依赖母舰）的需求门禁逻辑：给一份需求终稿和检查员交回的结果，出一份检查报告。母舰（`packages/bot-mothership`）用它做「提交即检查」；别的系统也可以直接用。

## 里面有什么

| 模块 | 做什么 |
|---|---|
| `checklist.ts` | 可改的检查清单（`DEFAULT_CHECKLIST`）+ 写死的防注入规则和输出格式（`FIXED_RULES`）；结果格式（zod）和 JSON 容错解析 |
| `verify.ts` | **逐字引用核对**：每段引用去空白、全半角统一后必须在原文里找到（至少 4 个字），找不到整个问题丢掉并记数 |
| `source.ts` | 读出规则（R）和验收（A）条目；**来源标注检查**：每条规则标来源，「人的原话」必须出现在对话记录里「人」说的话中（和上面同一个核对函数） |
| `structure.ts` | 模板段落齐全、验收标准 ↔ 规则编号对应（没有落空）、字数和条数上限 |
| `report.ts` | `runGate`：解析 → 核对 → 程序检查 → 去掉人说过「不改」的 → 出报告；`GateConfig` 放公司自己的设置（段落清单、敏感词、上限） |
| `record.ts` / `samples.ts` | 清单的版本记录；**门禁样本**：新版清单要先让检查员把样本跑一遍，全对才启用 |
| `render.ts` / `diff.ts` | 给产品 bot 的问题清单、给人的一句话摘要、和上一版的逐行差异 |

公司特有的内容（端名、哪些数据算敏感……）一律不在代码里：`GateConfig.sections`、`sensitiveTerms` 由使用方配置。

## 终稿的条目写法

```
R1. 规则正文。〔来源：人的原话「原话片段」〕        或 〔来源：人确认过的建议〕
A1. 验收正文。〔对应：R1、R2〕
```

产品 bot 用的澄清 Skill 和需求检查员的说明在 `bot-base/`（只是文本，由 bot 基座使用，不是代码）。

## 开发

```bash
pnpm install
pnpm test          # vitest
pnpm typecheck     # tsc --noEmit
pnpm sync          # 把 src 同步成母舰里的拷贝（packages/bot-mothership/src/vendor/req-gate）
pnpm sync:check    # 只检查有没有同步（母舰的测试也会查）
```

母舰的 Docker 构建只看自己的目录，没法引用兄弟包，所以母舰带一份拷贝；**源码在这里改，改完运行 `pnpm sync`**。
