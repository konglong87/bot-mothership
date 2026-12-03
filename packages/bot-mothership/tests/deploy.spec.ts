import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { bootstrapAdminFromEnv } from '../src/admin-auth.ts'
import { dataDir, defaultConfigPath, loadConfig } from '../src/collab/config.ts'
import { loadMothershipSettings } from '../src/mothership-settings.ts'
import { DEFAULT_HEARTBEAT_MS } from '../src/server.ts'
import { api, startRig } from './helpers.ts'

const dirs: string[] = []
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'deploy-test-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true })
})

const TOKEN = `msa_${'x'.repeat(43)}`

/** 带指定 Host 头请求（fetch 不让改 Host）。 */
const withHost = (url: string, host: string, path = '/v1/public/info') =>
  new Promise<number>((resolve, reject) => {
    const u = new URL(url)
    const req = request({ host: u.hostname, port: u.port, path, headers: { host } }, res => {
      res.resume()
      resolve(res.statusCode ?? 0)
    })
    req.on('error', reject)
    req.end()
  })

describe('首次启动建管理员', () => {
  it('库里没有管理员：用环境变量给的令牌建一个，能登录管理接口；库里只有哈希；写审计', async () => {
    const rig = await startRig({ bootstrapAdmin: { name: 'boss', token: TOKEN } })
    expect((await api(rig, 'GET', '/admin/v1/overview', { token: TOKEN })).status).toBe(200)
    expect((await rig.m.adminTokens.list()).map(a => a.name)).toEqual(['boss'])
    const db = new DatabaseSync(join(rig.dir, 'mothership.db'))
    const rows = db.prepare('SELECT * FROM admins').all()
    db.close()
    expect(rows).toHaveLength(1)
    expect(JSON.stringify(rows)).not.toContain(TOKEN)
    await rig.m.audit.flush()
    expect(readFileSync(join(rig.dir, 'audit.jsonl'), 'utf8')).toMatch(/"kind":"admin.bootstrap".*"admin":"boss"/)
    expect(readFileSync(join(rig.dir, 'audit.jsonl'), 'utf8')).not.toContain(TOKEN)
  })

  it('库里已经有管理员：不再建，日志里说明忽略；吊销过的也算有', async () => {
    const lines: string[] = []
    const rig = await startRig({ bootstrapAdmin: { name: 'boss', token: TOKEN }, log: l => lines.push(l) })
    expect(lines.join('\n')).toContain('建出第一个管理员 boss')
    expect(lines.join('\n')).not.toContain(TOKEN)
    expect(await rig.m.adminTokens.bootstrap({ name: 'other', token: `msa_${'y'.repeat(43)}` })).toBe(false)
    await rig.m.adminTokens.revoke('boss')
    expect(await rig.m.adminTokens.bootstrap({ name: 'boss2', token: `msa_${'z'.repeat(43)}` })).toBe(false)
    expect((await rig.m.adminTokens.list()).map(a => a.name)).toEqual(['boss'])
  })

  it('环境变量：两个都没给 = 不用；只给一个、不是 msa_ 开头、太短都报错，报错里没有令牌', () => {
    expect(bootstrapAdminFromEnv({})).toBeUndefined()
    expect(bootstrapAdminFromEnv({ MOTHERSHIP_BOOTSTRAP_ADMIN_NAME: 'boss', MOTHERSHIP_BOOTSTRAP_ADMIN_TOKEN: TOKEN })).toEqual({ name: 'boss', token: TOKEN })
    expect(() => bootstrapAdminFromEnv({ MOTHERSHIP_BOOTSTRAP_ADMIN_NAME: 'boss' })).toThrow('要同时给')
    expect(() => bootstrapAdminFromEnv({ MOTHERSHIP_BOOTSTRAP_ADMIN_TOKEN: TOKEN })).toThrow('要同时给')
    expect(() => bootstrapAdminFromEnv({ MOTHERSHIP_BOOTSTRAP_ADMIN_NAME: 'boss', MOTHERSHIP_BOOTSTRAP_ADMIN_TOKEN: 'mst_secretvaluesecretvaluesecretvalue12' })).toThrow('msa_')
    try {
      bootstrapAdminFromEnv({ MOTHERSHIP_BOOTSTRAP_ADMIN_NAME: 'boss', MOTHERSHIP_BOOTSTRAP_ADMIN_TOKEN: 'msa_short' })
      expect.unreachable()
    } catch (e) {
      expect((e as Error).message).not.toContain('msa_short')
    }
    expect(() => bootstrapAdminFromEnv({ MOTHERSHIP_BOOTSTRAP_ADMIN_NAME: 'bad name', MOTHERSHIP_BOOTSTRAP_ADMIN_TOKEN: TOKEN })).toThrow('不合法')
  })
})

describe('MOTHERSHIP_PUBLIC_URL', () => {
  it('等价于配置里的 mothership.publicUrl，同时给了以环境变量为准', () => {
    const dir = tmp()
    const cfg = join(dir, 'config.json')
    writeFileSync(cfg, JSON.stringify({ mothership: { publicUrl: 'https://from-file.example.com' } }))
    expect(loadMothershipSettings({ configPath: cfg, env: {} }).publicUrl).toBe('https://from-file.example.com')
    expect(loadMothershipSettings({ configPath: cfg, env: { MOTHERSHIP_PUBLIC_URL: 'https://mothership.example.com' } }).publicUrl).toBe('https://mothership.example.com')
    expect(() => loadMothershipSettings({ configPath: cfg, env: { MOTHERSHIP_PUBLIC_URL: 'mothership.example.com' } })).toThrow('mothership 配置不合法')
  })

  it('publicUrl 的 host 自动进允许的 Host：用域名访问不再 403，别的域名仍然 403', async () => {
    const rig = await startRig({ publicUrl: 'https://mothership.example.com' })
    expect(await withHost(rig.url, 'mothership.example.com')).toBe(200)
    expect(await withHost(rig.url, 'evil.example.org')).toBe(403)
    const withPort = await startRig({ publicUrl: 'https://mothership.example.com:8443/' })
    expect(await withHost(withPort.url, 'mothership.example.com:8443')).toBe(200)
    expect(await withHost(withPort.url, 'mothership.example.com')).toBe(403)
  })
})

describe('数据目录 MOTHERSHIP_DATA_DIR', () => {
  it('配置文件、产物、审计日志默认都放进去；MOTHERSHIP_ROOT 和配置里写的照旧优先', () => {
    const dir = tmp()
    const env = { MOTHERSHIP_DATA_DIR: join(dir, 'data') }
    expect(dataDir(env)).toBe(join(dir, 'data'))
    const c = loadConfig({ env })
    expect(c.root).toBe(join(dir, 'data', 'artifacts'))
    expect(c.auditPath).toBe(join(dir, 'data', 'audit.jsonl'))
    expect(loadConfig({ env: { ...env, MOTHERSHIP_ROOT: join(dir, 'other') } }).root).toBe(join(dir, 'other'))
    // 数据目录下的 config.json 是默认配置文件
    mkdirSync(join(dir, 'data'), { recursive: true })
    writeFileSync(join(dir, 'data', 'config.json'), JSON.stringify({ defaultPerson: 'ops-lead' }))
    expect(loadConfig({ env }).defaultPerson).toBe('ops-lead')
    expect(defaultConfigPath(env)).toBe(join(dir, 'data', 'config.json'))
  })
})

describe('门铃（SSE）经过反向代理', () => {
  it('响应带 X-Accel-Buffering: no（nginx 不缓冲）；默认心跳间隔小于常见代理的 60 秒读超时', async () => {
    expect(DEFAULT_HEARTBEAT_MS).toBeLessThan(60_000)
    const rig = await startRig()
    const token = await rig.add('rev-1', 'review', 'hosted')
    const ac = new AbortController()
    const res = await fetch(`${rig.url}/v1/push`, { headers: { authorization: `Bearer ${token}`, 'x-bot-instance': 'i-1' }, signal: ac.signal })
    expect(res.status).toBe(200)
    expect(res.headers.get('x-accel-buffering')).toBe('no')
    expect(res.headers.get('content-type')).toBe('text/event-stream')
    ac.abort()
  })
})
