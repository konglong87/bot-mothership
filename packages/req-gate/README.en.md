# req-gate

Runtime-independent logic for a requirement gate: given a requirement draft and the result a checker returned, produce a check report. The mothership (`packages/bot-mothership`) uses it for "check on submit"; anything else can use it directly.

- **Verbatim quote check** — every quote must be found in the text after stripping whitespace and normalising width (NFKC, at least 4 characters); a problem with an unfound quote is dropped and counted.
- **Source-annotation check** — every rule (`R1. …〔来源：人的原话「…」〕` / `〔来源：人确认过的建议〕`) must name its source; a "human's own words" source must appear in the human's turns of the transcript (same matcher).
- **Template / acceptance / scope checks** — required sections, every acceptance item (`A1. …〔对应：R1〕`) maps to a rule and no rule is left uncovered, size limits.
- **Checklist with versions and gate samples** — a new checklist is used only after it passes the built-in samples.
- Company-specific content (section list, sensitive terms, limits) is configuration, never code.

`bot-base/` has plain-text instructions for the checker bot and a generic clarification skill for the product bot. The mothership carries a synced copy of `src/` (`pnpm sync`); edit here, then sync.
