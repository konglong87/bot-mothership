import { describe, expect, it } from 'vitest'
import type { Ctx } from '../src/collab/types.ts'
import { startRig } from './helpers.ts'
import type { Rig } from './helpers.ts'
import type { BotRole, Trust } from '../src/model.ts'

const ME: Ctx = { actor: { kind: 'bot', id: 'zhang-dev' } }

async function setup() {
  const rig = await startRig()
  await rig.add('zhang-dev', 'dev')
  await rig.m.collab.store.put(ME, { project: 'p', workItem: 'W-1', type: 'doc', content: '背景' })
  return rig
}
const reg = async (rig: Rig, id: string, role: BotRole, trust: Trust = 'local') => {
  await rig.m.registry.register({ id, owner: 'lisi', role, trust })
  await rig.m.refreshRoles()
}
const assign = (rig: Rig, id: string) => rig.m.collab.handoffs.create(ME, { workItem: 'W-1', trigger: 'instant', to: { kind: 'bot', id }, artifactRefs: ['W-1/doc@v1'] })

describe('即时指派：没有环节的角色的 bot 也能当承办方（knownBot 钩子）', () => {
  it('assistant 角色的 bot：能指派，承办方不带 role', async () => {
    const rig = await setup()
    await reg(rig, 'li-asst', 'assistant')
    const h = await assign(rig, 'li-asst')
    expect(h).toMatchObject({ state: 'routed', assignee: { kind: 'bot', id: 'li-asst' } })
    expect(h.assignee.role).toBeUndefined()
  })

  it('qa 角色（清单里 step 为空）的 bot：能指派', async () => {
    const rig = await setup()
    await reg(rig, 'li-qa', 'qa')
    expect((await assign(rig, 'li-qa')).assignee.id).toBe('li-qa')
  })

  it('lead 角色（step 为空，后台新加的角色）的 bot：能指派', async () => {
    const rig = await setup()
    expect((await rig.m.registry.roles.list()).some(r => r.key === 'lead')).toBe(true) // 迁移 22 带的角色，step 为空
    await reg(rig, 'lead-bot', 'lead', 'hosted')
    expect((await assign(rig, 'lead-bot')).assignee.id).toBe('lead-bot')
  })

  it('不存在的 id：仍然 UNKNOWN_BOT', async () => {
    const rig = await setup()
    await expect(assign(rig, 'nobody')).rejects.toMatchObject({ code: 'UNKNOWN_BOT' })
  })

  it('已吊销、已停用的 bot：UNKNOWN_BOT', async () => {
    const rig = await setup()
    await reg(rig, 'gone', 'assistant')
    await reg(rig, 'paused', 'qa')
    await rig.m.registry.revoke('gone')
    await rig.m.registry.setDisabled('paused', true)
    await expect(assign(rig, 'gone')).rejects.toMatchObject({ code: 'UNKNOWN_BOT' })
    await expect(assign(rig, 'paused')).rejects.toMatchObject({ code: 'UNKNOWN_BOT' })
  })

  it('令牌已过期的 bot：UNKNOWN_BOT', async () => {
    const rig = await setup()
    await rig.m.registry.register({ id: 'old', owner: 'lisi', role: 'assistant', trust: 'local', ttlDays: 1 })
    rig.clock.ms += 3 * 86_400_000
    await expect(assign(rig, 'old')).rejects.toMatchObject({ code: 'UNKNOWN_BOT' })
  })

  it('external 的 bot（即使角色是 assistant）：UNKNOWN_BOT，交接不会派到外部', async () => {
    const rig = await setup()
    await reg(rig, 'ext-asst', 'assistant', 'external')
    await reg(rig, 'ext-qa', 'qa', 'external')
    await expect(assign(rig, 'ext-asst')).rejects.toMatchObject({ code: 'UNKNOWN_BOT' })
    await expect(assign(rig, 'ext-qa')).rejects.toMatchObject({ code: 'UNKNOWN_BOT' })
  })

  it('不装钩子 = 和以前一样：assistant 仍是 UNKNOWN_BOT，dev 角色的 bot 照常', async () => {
    const rig = await setup()
    await reg(rig, 'li-asst', 'assistant')
    await reg(rig, 'li-dev', 'dev')
    delete rig.m.collab.handoffs.knownBot
    await expect(assign(rig, 'li-asst')).rejects.toMatchObject({ code: 'UNKNOWN_BOT' })
    expect((await assign(rig, 'li-dev')).assignee).toMatchObject({ id: 'li-dev', role: 'dev' })
  })

  it('没有角色的承办方改派：转人（不会崩）', async () => {
    const rig = await setup()
    await reg(rig, 'li-asst', 'assistant')
    const h = await assign(rig, 'li-asst')
    const moved = await rig.m.collab.handoffs.transition({ actor: { kind: 'bot', id: 'li-asst' } }, h.id, 'blocked', '做不了', [])
    const re = await rig.m.collab.handoffs.transition(ME, moved.id, 'routed', '改派', [])
    expect(re.assignee.kind).toBe('person')
  })
})
