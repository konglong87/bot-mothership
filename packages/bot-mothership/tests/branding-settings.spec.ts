import { describe, expect, it } from 'vitest'
import { api, startRig } from './helpers.ts'
import type { Rig } from './helpers.ts'

const adm = (rig: Rig, token: string, method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown) => api(rig, method, `/admin/v1/${path}`, { token, ...(body !== undefined ? { body } : {}) })

async function setup(over: Parameters<typeof startRig>[0] = {}) {
  const rig = await startRig(over)
  const botToken = await rig.add('wang-pm', 'product', 'local', 'lilei')
  const admin = (await rig.m.adminTokens.create('lilei')).token
  return { rig, botToken, admin }
}

describe('后台「设置 → 品牌名」', () => {
  it('没改过：看到配置文件里的名字（没配置就是默认「母舰」），overridden = false', async () => {
    const { rig, admin } = await setup({ branding: { name: '配置里的名字', botTerm: '数字员工' } })
    const r = await adm(rig, admin, 'GET', 'settings/branding')
    expect(r.status).toBe(200)
    expect(r.body.settings).toEqual([{ key: 'name', label: expect.any(String), value: '配置里的名字', default: '配置里的名字', overridden: false }])
    const bare = await setup()
    expect((await adm(bare.rig, bare.admin, 'GET', 'settings/branding')).body.settings[0]).toMatchObject({ value: '母舰', default: '母舰', overridden: false })
  })

  it('改名后马上生效：/v1/branding、/v1/public/info、/admin/branding.json 都是新名字；配置里的其它项（botTerm 等）原样保留', async () => {
    const { rig, botToken, admin } = await setup({ branding: { name: '老名字', botTerm: '数字员工', color: '#7a5cc9' } })
    const r = await adm(rig, admin, 'PATCH', 'settings/branding', { values: { name: ' 星河协作台 ' }, reason: '改名' })
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ ok: true, changed: ['name'] })
    expect(r.body.settings[0]).toMatchObject({ value: '星河协作台', default: '老名字', overridden: true })
    expect((await api(rig, 'GET', '/v1/branding', { token: botToken })).body).toEqual({ name: '星河协作台', botTerm: '数字员工', color: '#7a5cc9' })
    expect((await api(rig, 'GET', '/v1/public/info')).body.name).toBe('星河协作台')
    expect((await api(rig, 'GET', '/admin/branding.json')).body).toEqual({ name: '星河协作台', botTerm: '数字员工', color: '#7a5cc9' })
  })

  it('没有配置文件也能改（空对象 + 改的名字）；恢复默认（reset）回到配置值；null 也是恢复默认', async () => {
    const { rig, botToken, admin } = await setup()
    expect((await api(rig, 'GET', '/v1/branding', { token: botToken })).body).toEqual({})
    await adm(rig, admin, 'PATCH', 'settings/branding', { values: { name: '星河协作台' } })
    expect((await api(rig, 'GET', '/v1/branding', { token: botToken })).body).toEqual({ name: '星河协作台' })
    const reset = await adm(rig, admin, 'POST', 'settings/branding/reset', {})
    expect(reset.body).toMatchObject({ ok: true, changed: ['name'] })
    expect((await api(rig, 'GET', '/v1/branding', { token: botToken })).body).toEqual({})
    expect((await api(rig, 'GET', '/v1/public/info')).body.name).toBe('母舰')
    await adm(rig, admin, 'PATCH', 'settings/branding', { values: { name: '星河协作台' } })
    expect((await adm(rig, admin, 'PATCH', 'settings/branding', { values: { name: null } })).body.changed).toEqual(['name'])
    expect((await api(rig, 'GET', '/v1/branding', { token: botToken })).body).toEqual({})
  })

  it('不合法的拒绝：空名字、超过 40 字、控制字符、不认识的项（botTerm / logoUrl / color 第一期不放界面）；写审计（带前后值和理由）', async () => {
    const { rig, admin } = await setup()
    for (const values of [{ name: '   ' }, { name: 'x'.repeat(41) }, { name: '星河\n协作台' }, { name: '星河\u200b协作台' }, { name: '\u202e星河协作台' }, { name: '星河\u2066协作台' }, { name: '星河\ufeff协作台' }, { name: 5 }, { botTerm: '数字员工' }, { color: '#fff' }, {}]) {
      const r = await adm(rig, admin, 'PATCH', 'settings/branding', { values })
      expect(r.status, JSON.stringify(values)).toBe(400)
    }
    expect((await adm(rig, admin, 'GET', 'settings/branding')).body.settings[0].overridden).toBe(false)
    await adm(rig, admin, 'PATCH', 'settings/branding', { values: { name: '星河协作台' }, reason: '统一叫法' })
    const rows = (await rig.m.audit.read()) as unknown as Array<Record<string, any>>
    expect(rows.find(e => e.kind === 'admin.settings.updated' && e.section === 'branding')).toMatchObject({ admin: 'lilei', reason: '统一叫法', after: { name: '星河协作台' } })
  })

  it('不是管理员不能改（bot 令牌 401 / 403）；没改时再保存同一个名字 changed 为空', async () => {
    const { rig, botToken, admin } = await setup()
    expect([401, 403]).toContain((await api(rig, 'PATCH', '/admin/v1/settings/branding', { token: botToken, body: { values: { name: '偷偷改' } } })).status)
    await adm(rig, admin, 'PATCH', 'settings/branding', { values: { name: '星河协作台' } })
    expect((await adm(rig, admin, 'PATCH', 'settings/branding', { values: { name: '星河协作台' } })).body.changed).toEqual([])
  })

  it('改名在重启后还在（存在 system_settings 的 branding 键）', async () => {
    const { rig, admin } = await setup()
    await adm(rig, admin, 'PATCH', 'settings/branding', { values: { name: '星河协作台' } })
    expect((await rig.m.store.systemSettings.get('branding'))?.value).toEqual({ name: '星河协作台' })
  })
})

describe('配置文件里的品牌名也不能带方向符 / 零宽字符', () => {
  it('mothership.branding.name 含不可见字符：启动前就报错', async () => {
    const { parseBranding } = await import('../src/branding.ts')
    expect(() => parseBranding({ name: '星河\u200b协作台' })).toThrow()
    expect(() => parseBranding({ name: '\u202e星河' })).toThrow()
    expect(() => parseBranding({ botTerm: '数字\u2063员工' })).toThrow()
    expect(parseBranding({ name: '星河协作台' })).toEqual({ name: '星河协作台' })
  })
})
