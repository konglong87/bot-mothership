# dsh-plugin-mothership-admin

[中文](README.md) · English

An **optional** DSH plugin: adds a "Mothership admin" entry to the administrator's own DSH sidebar that opens your configured [bot-mothership](../bot-mothership/README.en.md) admin page (`/admin/`) — in a new window by default, or embedded in the panel. Only administrators need it; ordinary members just need `dsh-plugin-mothership`.

> Status: pilot version (0.7.1). Install through the plugin market index or GitHub; installing by name from npm is coming.

## Version requirements

DSH 0.2.1-rc.3 (the verified version); `bot-mothership` from the same repository, preferably the same version (now 0.7.1); Node ≥ 22.19.

## Install

**Fastest**: add the index `https://raw.githubusercontent.com/konglong87/bot-mothership/main/market/index.json` in DSH's Discover page, or run `dsh plugin --profile <profile> add 'github:konglong87/bot-mothership#path:/packages/dsh-plugin-mothership-admin'`. The steps below build and install from source.


```bash
cd packages/dsh-plugin-mothership-admin
pnpm install && pnpm pack                       # produces dsh-plugin-mothership-admin-0.7.1.tgz (no build step, plain JavaScript)
dsh plugin --profile <profile> add file:$(pwd)/dsh-plugin-mothership-admin-0.7.1.tgz
```

This adds a `mothership-admin` row to the profile (disabled by default). Enable it and set the address in `~/.dsh/profiles/<profile>/cordis.patch.yml` (this overrides the row the bundle inserted, so it is not an `insert`):

```yaml
- id: mothership-admin
  disabled: false
  config:
    adminUrl: https://mothership.example.com/admin/   # address of the mothership admin page (http/https only, no credentials in it)
    embed: false                                       # true = embed in the panel; default false = open in a new window
```

After a restart (or hot reload) the sidebar shows "Mothership admin". Open it: it shows the address and an "Open in new window" button; log in on the admin page with an **admin token** (issued by `bot-mothership admin token create --name <you>`).

You can also skip the config: without `adminUrl` the panel asks for the address once and keeps it in this browser's localStorage (this browser only).

## Embedded mode

`embed: true` puts the admin page in an iframe inside the panel. By default the mothership **refuses** to be framed by any page (`frame-ancestors 'none'`, against clickjacking), so allow the DSH page's origin explicitly in the mothership config:

```json
{ "mothership": { "adminFrameAncestors": ["http://127.0.0.1:3911"] } }
```

Use the `scheme://host:port` you open DSH with. Restart the mothership after changing its config. A permanently blank frame means it is not allowed — or just use "Open in new window". The iframe carries `sandbox` (`allow-scripts allow-same-origin allow-forms allow-popups`) and `no-referrer`.

## How it works

- **Host half** (`index.js`): DSH does not hand a plugin row's `config` to its browser half, so the Host publishes the two settings (`adminUrl`, `embed`; the address is validated, invalid = `null`) on `/plugins-config/mothership-admin.json`. The route is read-only and carries no secrets.
- **Browser half** (`client.js`, plain JavaScript, no build): registers an entry in `sidebar.panellist` and a panel in `main`; the panel fetches that route and shows either the new-window button or the iframe. The new window opens with `noopener,noreferrer`.
- Tokens **never pass through this plugin**: the admin token is typed only into the mothership admin page.

## Tests

```bash
pnpm install
pnpm test          # 18 tests: browser half (jsdom), Host route, DSH admission check, package manifest
pnpm typecheck     # syntax check (node --check)
```

Also verified in a temporary profile on a real DSH 0.2.1-rc.3: the sidebar entry appears, the Host route returns the config, the panel reads it and embeds a local mothership's admin page.

## Security notes

- Only `http(s)://` addresses are accepted; `javascript:` and addresses with credentials are rejected (checked on both halves).
- Since 0.4.1 the one config route the plugin registers on the Host first asks DSH's own request admission check (`connection.requestRejection` / `connection.admit`): not signed in → 401, foreign origin → 403, and a check that throws counts as a rejection; without the service (a headless profile) only the route's own method check remains.
- The plugin stores and forwards no tokens; embedding needs the mothership to allow the origin explicitly (not allowed by default).
- The new window uses `noopener,noreferrer`; the iframe has `sandbox` and `referrerpolicy=no-referrer`.

## Known limitations

- Verified only with DSH 0.2.1-rc.3; the slot names (`sidebar.panellist`, `main`) are DSH internals — re-verify before upgrading DSH.
- Styling uses a few theme variables with fallbacks; in dark themes it may differ slightly from native pages.
- One mothership address only; no login-state display (login happens on the admin page).
- When embedded cross-site (DSH and the mothership on different sites) the browser may partition the admin page's localStorage, so you may have to log in again.

## Requests to upstream (DSH)

1. **Hand the plugin row's `config` from `cordis.patch.yml` to the browser half** (today the Host must publish it on a route).
2. **A declarative "sidebar entry + external page" plugin type** (an open-link / embed-page panel) so each plugin need not write slot registration itself.
3. Document stability guarantees for the `sidebar.panellist` / `main` slots.
