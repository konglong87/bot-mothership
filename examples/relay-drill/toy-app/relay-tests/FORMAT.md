# Test spec format (v1) / 测试规格格式

Written by the drill kit (R2b) for the test bot (R2a). One file per work item: `relay-tests/<workItem>.json`, plus an optional `relay-tests/_smoke.json` that is always run first.
由演练套件（R2b）写给测试 bot（R2a）用。一个工作项一个文件 `relay-tests/<工作项>.json`；`_smoke.json`（可选）每次先跑。

**Lookup rule / 查找规则**: the spec for work item `W` is `relay-tests/W.json`; if missing, the part of `W` before the first `.` is tried (the drill runner opens work items such as `TOY-1.a.k3f9` so one bug can be used by many runs; they all use `TOY-1.json`). The files live in the repository root of the target project, so a deployed checkout contains them.
工作项 `W` 的规格是 `relay-tests/W.json`；没有就用 `W` 里第一个 `.` 之前的部分（演练跑批会开 `TOY-1.a.k3f9` 这样的工作项，同一个 Bug 反复用，都对应 `TOY-1.json`）。文件放在被测项目仓库根目录，部署出来的检出里就有。

```jsonc
{
  "version": 1,
  "workItem": "TOY-2",              // informational
  "title": "…", "expectation": "…", // shown in the report
  "steps": [ Step, … ]
}
```

A **Step** has `name` and `type`. The bot runs steps in order and records `{name, ok, detail?, screenshot?}` for each (the `test` artifact's `steps[]`); the verdict is `pass` only if every step is ok.
`type: "api"` — one HTTP call against the environment base URL:
```jsonc
{ "name": "…", "type": "api",
  "request": { "method": "POST", "path": "/api/readings", "json": { "value": 150 } },   // json optional; headers optional
  "expect": { "status": 400, "bodyContains": "between 0 and 100" } }                     // bodyContains optional
```
`type: "ui"` — a real-browser scenario:
```jsonc
{ "name": "…", "type": "ui",
  "do": [ { "goto": "/" }, { "fill": { "selector": "#value", "text": "97" } }, { "click": "#save" }, { "wait": 500 } ],
  "expect": [ { "selector": "#msg", "text": "Saved" },                                  // text = exact (trimmed)
              { "selector": "#list li", "containsText": "abc", "timeoutMs": 2000 },     // containsText = substring in any matching element
              { "selector": "#list li", "count": 3 } ] }                               // count = number of matching elements
```
Each `expect` item auto-waits up to `timeoutMs` (default 2000) for the condition to become true, i.e. an assertion that retries until it holds. A failed step should carry a screenshot when the bot can take one.
`expect` 每一项最多自动等 `timeoutMs`（默认 2000 毫秒）直到条件成立；步骤失败时尽量附截图。

**Placeholders / 占位符**: the string `{{rand}}` in any string value is replaced by one random token (letters and digits) per spec run, the same value everywhere in that run. Use it for notes/names so runs do not see each other's data. `goto`/`path` are relative to the environment base URL.

**Version check / 版本核对**: the environment answers `GET /version` with `{"sha": "<mergedSha>"}`; the bot should check it equals the deployed `version` before testing (otherwise report `human`: wrong version deployed).
