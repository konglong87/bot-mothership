import { describe, expect, it } from 'vitest'
import { loadMothershipSettings } from '../src/mothership-settings.ts'
import { startRig } from './helpers.ts'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const csp = async (rig: Awaited<ReturnType<typeof startRig>>) => (await fetch(`${rig.url}/admin/`)).headers.get('content-security-policy')

describe('管理页面能不能被嵌进别的网页', () => {
  it('默认谁都不能嵌（frame-ancestors none）', async () => {
    const rig = await startRig()
    expect(await csp(rig)).toContain("frame-ancestors 'none'")
  })

  it('配置了来源才允许，而且只允许这些来源；JSON 接口的头不变', async () => {
    const rig = await startRig({ adminFrameAncestors: ['http://127.0.0.1:3911'] })
    expect(await csp(rig)).toContain('frame-ancestors http://127.0.0.1:3911')
    expect((await fetch(`${rig.url}/admin/v1/overview`)).headers.get('content-security-policy')).toContain("frame-ancestors 'none'")
  })

  it('设置文件里写 adminFrameAncestors，写得不像来源（带分号、空格）会被拒绝', () => {
    const dir = mkdtempSync(join(tmpdir(), 'frame-test-'))
    const ok = join(dir, 'ok.json')
    writeFileSync(ok, JSON.stringify({ mothership: { adminFrameAncestors: ['http://127.0.0.1:3911'] } }))
    expect(loadMothershipSettings({ configPath: ok }).adminFrameAncestors).toEqual(['http://127.0.0.1:3911'])
    const bad = join(dir, 'bad.json')
    writeFileSync(bad, JSON.stringify({ mothership: { adminFrameAncestors: ["* ; script-src 'unsafe-inline'"] } }))
    expect(() => loadMothershipSettings({ configPath: bad })).toThrow(/不合法/)
  })
})
