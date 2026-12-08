// Extra checks against a mothership that a drill run has just used (read-only except the two refused calls, which must change nothing).
// Usage: node evidence/extra-checks.mjs --mothership URL   (env: RELAY_DRILL_ADMIN_TOKEN, RELAY_DRILL_DEV_TOKEN)
import { parseArgs } from 'node:util'
const { values } = parseArgs({ options: { mothership: { type: 'string' } } })
const base = values.mothership?.replace(/\/+$/, '')
const admin = process.env.RELAY_DRILL_ADMIN_TOKEN
const dev = process.env.RELAY_DRILL_DEV_TOKEN
if (!base || !admin || !dev) { console.error('need --mothership, RELAY_DRILL_ADMIN_TOKEN, RELAY_DRILL_DEV_TOKEN'); process.exit(2) }
const call = async (method, path, token, body) => {
  const res = await fetch(base + path, { method, headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) })
  const text = await res.text()
  let json; try { json = JSON.parse(text) } catch { json = text }
  return { status: res.status, json }
}
const results = []
const check = (name, ok, detail) => { results.push({ name, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`) }

// 1. environment lock: the "deploy + test" windows of different work items on the same environment never overlap
const { json: hs } = await call('GET', '/admin/v1/handoffs', admin)
const handoffs = hs.handoffs
const at = (h, to) => h.history.find(t => t.to === to)?.at
const last = h => h.history[h.history.length - 1].at
const windows = []
for (const d of handoffs.filter(h => h.assignee.role === 'deploy')) {
  const start = at(d, 'in_progress')
  if (!start) continue
  const test = handoffs.filter(h => h.workItem === d.workItem && h.assignee.role === 'test' && h.createdAt >= d.createdAt).sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0]
  windows.push({ workItem: d.workItem, start, end: test ? last(test) : last(d) })
}
let overlaps = 0
for (let i = 0; i < windows.length; i++) for (let j = i + 1; j < windows.length; j++) {
  const a = windows[i], b = windows[j]
  if (a.workItem !== b.workItem && a.start < b.end && b.start < a.end) overlaps++
}
check('environment lock: deploy+test windows of different work items never overlap', overlaps === 0, `${windows.length} windows, ${overlaps} overlaps`)

// 2. only a person (admin token) can press a gate; a service token cannot
const { json: gs } = await call('GET', '/admin/v1/gates?state=pending', admin)
const pending = gs.gates ?? []
if (pending.length === 0) check('service token cannot confirm a gate', false, 'no pending gate left to try')
else {
  const g = pending[0]
  const r = await call('POST', `/admin/v1/gates/${encodeURIComponent(g.id)}/confirm`, dev, { reason: 'x' })
  check('service token cannot confirm a gate', r.status === 401 || r.status === 403, `status ${r.status}`)
  const r2 = await call('POST', `/admin/v1/gates/${encodeURIComponent(g.id)}/reject`, admin, {})
  check('rejecting a gate without a reason is refused', r2.status === 400, `status ${r2.status}`)
  const after = (await call('GET', `/admin/v1/gates?workItem=${encodeURIComponent(g.workItem)}&state=pending`, admin)).json.gates ?? []
  check('the refused calls changed nothing (gate still pending)', after.some(x => x.id === g.id))
}

// 3. production never in the chain: the repo settings refuse a production environment name, and the settings stay as they were
const before = (await call('GET', '/admin/v1/relay/repos/toy-app', admin)).json
const prod = await call('PUT', '/admin/v1/relay/repos/toy-app', admin, { env: 'prod' })
check('relay settings refuse environment "prod"', prod.status >= 400 && prod.status < 500, `status ${prod.status}`)
const same = (await call('GET', '/admin/v1/relay/repos/toy-app', admin)).json
check('settings unchanged after the refused change', JSON.stringify(before) === JSON.stringify(same))

// 4. no handoff for a production step exists anywhere (roles seen are only the relay roles)
const roles = [...new Set(handoffs.map(h => h.assignee.role))].sort()
check('only relay roles appear in handoffs (no release / verify step)', roles.every(r => ['dev', 'review', 'merge', 'deploy', 'test', 'human', undefined].includes(r)), roles.join(','))

const failed = results.filter(r => !r.ok).length
console.log(`\n${results.length - failed}/${results.length} extra checks passed`)
process.exit(failed ? 1 : 0)
