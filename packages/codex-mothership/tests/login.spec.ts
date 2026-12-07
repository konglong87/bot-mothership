import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { join } from 'node:path'
import { readCredentials } from 'claude-code-mothership/src/credentials.ts'
import { startFakeMothership } from 'claude-code-mothership/tests/helpers/fake-mothership.ts'
import type { FakeMothership } from 'claude-code-mothership/tests/helpers/fake-mothership.ts'
import { CLIENT_KIND, codexLogin, defaultCodexBotId } from '../src/login.ts'
import { tmp } from './helpers/tmp.ts'

let ms: FakeMothership
let saved: string | undefined
beforeEach(async () => {
  ms = await startFakeMothership()
  saved = process.env.MOTHERSHIP_CC_HOME
  process.env.MOTHERSHIP_CC_HOME = join(tmp(), 'codex-home')
})
afterEach(async () => {
  await ms.close()
  if (saved === undefined) delete process.env.MOTHERSHIP_CC_HOME
  else process.env.MOTHERSHIP_CC_HOME = saved
})

describe('codexLogin', () => {
  it('registers the bot as clientKind codex and saves credentials in the Codex data dir', async () => {
    let polls = 0
    const cred = await codexLogin({
      url: ms.url,
      role: 'dev',
      print: () => {},
      sleep: async () => {
        polls += 1
        if (polls === 1) ms.approveDevice(ms.pendingUserCodes()[0]!, 'zs-codex')
      }
    })
    expect(CLIENT_KIND).toBe('codex')
    expect(ms.deviceStarts[0]).toMatchObject({ clientKind: 'codex', client: { name: 'codex-mothership' }, profile: { role: 'dev' } })
    expect(String((ms.deviceStarts[0] as any).profile.displayName)).toContain('Codex')
    expect(String(ms.deviceStarts[0]?.localBotId)).toMatch(/^codex-[A-Za-z0-9._-]+$/)
    expect(cred.botId).toBe('zs-codex')
    expect(readCredentials()).toMatchObject({ botId: 'zs-codex', token: cred.token })
    expect(process.env.MOTHERSHIP_CC_HOME).toContain('codex-home')
  })

  it('default bot id is valid for the mothership', () => {
    expect(defaultCodexBotId()).toMatch(/^codex-[A-Za-z0-9._-]{1,58}$/)
  })
})
