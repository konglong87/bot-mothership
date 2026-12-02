import { afterEach, describe, expect, it } from 'vitest'
import { runCli } from '../src/cli.ts'
import { SettingsInputError, describeSettings, parseAssignments, parseUntil } from '../src/settings.ts'
import { BOT, makeEnv } from './helpers.ts'
import type { Env } from './helpers.ts'

let env: Env | undefined
afterEach(async () => {
  await env?.close()
  env = undefined
})

const NOW = new Date('2026-12-01T10:00:00')

async function cli(e: Env, args: string[]) {
  const out: string[] = []
  const err: string[] = []
  const code = await runCli([...args, '--mothership', e.ms.url, '--state-dir', e.stateDir, '--ds-home', e.dsHome], { out: l => out.push(l), err: l => err.push(l), env: {}, now: () => NOW.getTime() })
  return { code, out: out.join('\n'), err: err.join('\n') }
}

describe('parseUntil / parseAssignments', () => {
  it('勿扰结束时间：HH:MM（下一个这个时刻）、+2h、+30m、完整时间、off 清除', () => {
    expect(parseUntil('18:00', NOW)).toBe(new Date('2026-12-01T18:00:00').toISOString())
    expect(parseUntil('09:30', NOW)).toBe(new Date('2026-12-02T09:30:00').toISOString()) // 今天已经过了 → 明天
    expect(parseUntil('+2h', NOW)).toBe(new Date(NOW.getTime() + 7_200_000).toISOString())
    expect(parseUntil('+30m', NOW)).toBe(new Date(NOW.getTime() + 1_800_000).toISOString())
    expect(parseUntil('2026-12-05T08:00:00Z', NOW)).toBe('2026-12-05T08:00:00.000Z')
    expect(parseUntil('off', NOW)).toBeNull()
    expect(() => parseUntil('25:00', NOW)).toThrow(SettingsInputError)
    expect(() => parseUntil('明天', NOW)).toThrow('看不懂')
  })

  it('项=值：枚举值校验、白名单拆成数组、写错就报错（不发请求）', () => {
    expect(parseAssignments(['accept=dnd', 'dndUntil=+1h', 'allowlist=a, b，c', 'presence=invisible', 'directory=role', 'contactRequests=off'], NOW)).toEqual({
      accept: 'dnd',
      dndUntil: new Date(NOW.getTime() + 3_600_000).toISOString(),
      allowlist: ['a', 'b', 'c'],
      presence: 'invisible',
      directory: 'role',
      contactRequests: 'off'
    })
    expect(parseAssignments(['allowlist='], NOW)).toEqual({ allowlist: [] })
    expect(() => parseAssignments(['accept=sometimes'], NOW)).toThrow('只能是：all / allowlist / dnd / none')
    expect(() => parseAssignments(['accept'], NOW)).toThrow('项=值')
    expect(() => parseAssignments(['colour=red'], NOW)).toThrow('不认识的项')
    expect(() => parseAssignments(['blocked=x'], NOW)).toThrow('block_bot')
    expect(() => parseAssignments([], NOW)).toThrow('没有要改的项')
  })

  it('describeSettings：每项一行值 + 含义 + 对方会看到什么', () => {
    const text = describeSettings({ directory: 'team', presence: 'invisible', accept: 'none', allowlist: [], contactRequests: 'off', blocked: ['spam-bot'] }, NOW).join('\n')
    expect(text).toContain('accept = none')
    expect(text).toContain('RECIPIENT_NOT_ACCEPTING「对方目前不接收消息」')
    expect(text).toContain('CONTACT_REQUESTS_OFF')
    expect(text).toContain('照常排队、照常投递')
    expect(text).toContain('blocked = spam-bot')
    expect(text).toContain('管理员公告和系统消息不会被拒收')
    const dnd = describeSettings({ directory: 'team', presence: 'show', accept: 'dnd', dndUntil: '2026-12-01T09:00:00Z', allowlist: [], contactRequests: 'on', blocked: [] }, new Date('2026-12-02T00:00:00Z')).join('\n')
    expect(dnd).toContain('已过期')
    expect(dnd).toContain('已排队，对方勿扰结束后送达')
  })
})

describe('settings 命令', () => {
  it('get：默认值 + 每项的含义；只发 GET', async () => {
    env = await makeEnv()
    const r = await cli(env, ['settings', 'get', '--bot', BOT.local])
    expect(r.code).toBe(0)
    expect(r.out).toContain(`${BOT.local} → ${BOT.mother} 的收发设置`)
    expect(r.out).toContain('accept = all')
    expect(r.out).toContain('presence = show')
    expect(env.ms.requests.filter(x => x.path === '/v1/me/settings').map(x => x.method)).toEqual(['GET'])
  })

  it('set accept=dnd dndUntil=…：只发要改的项，母舰里生效，打印改完后的全部设置', async () => {
    env = await makeEnv()
    const r = await cli(env, ['settings', 'set', '--bot', BOT.local, 'accept=dnd', 'dndUntil=18:00'])
    expect(r.code).toBe(0)
    expect(r.out).toContain('已更新')
    expect(r.out).toContain('accept = dnd，到')
    const patch = env.ms.requests.find(x => x.method === 'PATCH' && x.path === '/v1/me/settings')!
    expect(patch.body).toEqual({ accept: 'dnd', dndUntil: new Date('2026-12-01T18:00:00').toISOString() })
    expect(env.ms.settings(BOT.mother)).toMatchObject({ accept: 'dnd', presence: 'show' })
    // 清除勿扰结束时间 + 恢复
    const back = await cli(env, ['settings', 'set', 'accept=all', 'dndUntil=off']) // 只有一个绑定时可以不写 --bot
    expect(back.code).toBe(0)
    expect(env.ms.settings(BOT.mother)).toMatchObject({ accept: 'all', dndUntil: null })
  })

  it('勿扰没设结束时间：提示会一直勿扰', async () => {
    env = await makeEnv()
    const r = await cli(env, ['settings', 'set', 'accept=dnd'])
    expect(r.out).toContain('勿扰没有结束时间')
  })

  it('写错的值：不发请求，说明可选值；母舰拒绝（400）：显示原因', async () => {
    env = await makeEnv()
    const bad = await cli(env, ['settings', 'set', 'accept=maybe'])
    expect(bad.code).toBe(2)
    expect(bad.err).toContain('只能是')
    expect(env.ms.requests.some(x => x.method === 'PATCH')).toBe(false)
    env.ms.failNext('/v1/me/settings', 400)
    const refused = await cli(env, ['settings', 'set', 'accept=none'])
    expect(refused.code).toBe(1)
    expect(refused.err).toContain('HTTP 400')
  })

  it('没登录 / 没有 get|set：报用法', async () => {
    env = await makeEnv({ login: false })
    expect((await cli(env, ['settings', 'get'])).err).toContain('还没有登录')
    expect((await cli(env, ['settings'])).err).toContain('settings get')
  })
})
