// Open one work item on a running mothership the way the drill does (drill dev token puts a plan, admin token confirms it), so that
// a standalone dev bot and reviewer (`node src/cli.ts dev-bot|reviewer …`) carry it forward and it waits at the merge gate for a person.
// Usage: node evidence/open-work-item.mjs --mothership URL --root DRILL_ROOT --id TOY-1.hold   (env: RELAY_DRILL_ADMIN_TOKEN, RELAY_DRILL_DEV_TOKEN)
import { parseArgs } from 'node:util'
import { loadDrillConfig } from '../src/config.ts'
import { AdminClient, ServiceClient } from '../src/mothership.ts'
const { values } = parseArgs({ options: { mothership: { type: 'string' }, root: { type: 'string' }, id: { type: 'string' }, bug: { type: 'string', default: 'TOY-1' } } })
const cfg = loadDrillConfig(values.root)
const dev = new ServiceClient(values.mothership, process.env.RELAY_DRILL_DEV_TOKEN)
const admin = new AdminClient(values.mothership, process.env.RELAY_DRILL_ADMIN_TOKEN)
const ref = await dev.putArtifact({ project: 'toy', workItem: values.id, type: 'plan', content: { workItem: values.id, repo: cfg.repo, bug: values.bug, title: `Fix ${values.bug}`, baseBranch: cfg.mainBranch }, repo: cfg.repo })
await admin.confirmArtifact(values.id, 'plan', Number(/@v(\d+)$/.exec(ref)[1]))
console.log(`opened ${values.id} (${ref})`)
