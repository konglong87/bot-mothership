import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { join } from 'node:path'
import { readCredentials } from '../src/credentials.ts'
import { LoginError, deviceLogin, fetchRoles } from '../src/login.ts'
import { startFakeMothership, tmp } from './helpers/fake-mothership.ts'
import type { FakeMothership } from './helpers/fake-mothership.ts'

let ms: FakeMothership
let saved: string | undefined
beforeEach(async () => {
  ms = await startFakeMothership()
  saved = process.env.MOTHERSHIP_CC_HOME
  process.env.MOTHERSHIP_CC_HOME = join(tmp(), 'home')
})
afterEach(async () => {
  await ms.close()
  if (saved === undefined) delete process.env.MOTHERSHIP_CC_HOME
  else process.env.MOTHERSHIP_CC_HOME = saved
})

const base = () => ({ url: ms.url, displayName: '张三的 Claude Code', print: () => {}, sleep: async () => {} })

describe('deviceLogin', () => {
  it('sends clientKind claude-code, waits for approval, saves credentials without printing the token', async () => {
    const lines: string[] = []
    let polls = 0
    const done = deviceLogin({
      ...base(),
      role: 'dev',
      print: l => lines.push(l),
      sleep: async () => {
        polls += 1
        if (polls === 2) ms.approveDevice(ms.pendingUserCodes()[0]!, 'zhangsan-cc')
      }
    })
    const cred = await done
    expect(ms.deviceStarts[0]).toMatchObject({ clientKind: 'claude-code', client: { name: 'claude-code-mothership' }, profile: { displayName: '张三的 Claude Code', role: 'dev' } })
    expect(String(ms.deviceStarts[0]?.localBotId)).toMatch(/^[A-Za-z0-9._-]{1,64}$/)
    expect(cred.botId).toBe('zhangsan-cc')
    expect(readCredentials()).toMatchObject({ url: ms.url, botId: 'zhangsan-cc', token: cred.token, instance: cred.instance })
    expect(lines.join('\n')).toContain('ABCD-')
    expect(lines.join('\n')).not.toContain(cred.token)
  })

  it('lets another client (the Codex package) choose clientKind and client name', async () => {
    await deviceLogin({ ...base(), clientKind: 'codex', clientName: 'codex-mothership', sleep: async () => ms.approveDevice(ms.pendingUserCodes()[0]!, 'b-codex') })
    expect(ms.deviceStarts[0]).toMatchObject({ clientKind: 'codex', client: { name: 'codex-mothership' } })
  })

  it('strips a trailing /mcp from the url', async () => {
    const cred = await deviceLogin({ ...base(), url: `${ms.url}/mcp/`, sleep: async () => ms.approveDevice(ms.pendingUserCodes()[0]!, 'b1') })
    expect(cred.url).toBe(ms.url)
  })

  it('reports a denial with the reason', async () => {
    const p = deviceLogin({ ...base(), sleep: async () => ms.denyDevice(ms.pendingUserCodes()[0]!, '不认识你') })
    await expect(p).rejects.toMatchObject({ reason: 'denied', message: expect.stringContaining('不认识你') })
    expect(readCredentials()).toBeNull()
  })

  it('stops when aborted', async () => {
    const abort = new AbortController()
    abort.abort()
    await expect(deviceLogin({ ...base(), signal: abort.signal })).rejects.toBeInstanceOf(LoginError)
  })

  it('gives up when the code expires', async () => {
    let t = 0
    await expect(deviceLogin({ ...base(), now: () => (t += 400_000) })).rejects.toMatchObject({ reason: 'expired' })
  })
})

describe('fetchRoles', () => {
  it('lists roles; unreachable mothership = empty', async () => {
    expect((await fetchRoles(ms.url)).map(r => r.key)).toEqual(['dev', 'qa'])
    expect(await fetchRoles('http://127.0.0.1:1')).toEqual([])
  })
})
