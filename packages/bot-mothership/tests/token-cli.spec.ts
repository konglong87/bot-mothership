import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { runCli } from '../src/cli.ts'
import { ServiceTokens } from '../src/service-auth.ts'
import { tokenFile } from '../src/token-file.ts'
import { StoreConflictError } from '../src/store/types.ts'
import { api, startRig } from './helpers.ts'
import type { Rig } from './helpers.ts'

/** 0.8.0：令牌命令行——先确认能写文件再入库；rotate；已吊销的名字不能复用。 */
const cli = async (rig: Rig, ...args: string[]) => {
  const out: string[] = []
  const cfg = join(rig.dir, 'cli.json')
  writeFileSync(cfg, JSON.stringify({ root: join(rig.dir, 'artifacts'), auditPath: join(rig.dir, 'audit.jsonl') }))
  const spy = vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => void out.push(a.join(' ')))
  const code = await runCli([...args, '--db', join(rig.dir, 'mothership.db'), '--config', cfg, '--by', 'ops'], l => out.push(l)).finally(() => spy.mockRestore())
  return { code, text: out.join('\n') }
}
const info = (rig: Rig, token: string) => api(rig, 'GET', '/v1/service/info', { token })

describe('service token create：先确认能写令牌文件，再入库', () => {
  it('目录不存在 / 不可写：退出码非 0，库里没有这条记录，同名可以再建', async () => {
    const rig = await startRig()
    const bad = await cli(rig, 'service', 'token', 'create', '--name', 'afb', '--bridge', '--token-file', join(rig.dir, 'no-such-dir', 'afb.token'))
    expect(bad.code).not.toBe(0)
    expect(bad.text).toContain('什么都没有创建')
    expect((await rig.m.serviceTokens.list()).map(s => s.name)).toEqual([])
    const ro = join(rig.dir, 'ro')
    mkdirSync(ro)
    chmodSync(ro, 0o500)
    const bad2 = await cli(rig, 'service', 'token', 'create', '--name', 'afb', '--bridge', '--token-file', join(ro, 'afb.token'))
    chmodSync(ro, 0o700)
    if (process.getuid?.() !== 0) expect(bad2.code).not.toBe(0)
    if (process.getuid?.() !== 0) expect((await rig.m.serviceTokens.list()).length).toBe(0)
    const ok = await cli(rig, 'service', 'token', 'create', '--name', 'afb', '--bridge', '--token-file', join(rig.dir, 'afb.token'))
    expect(ok.code).toBe(0)
    const token = readFileSync(join(rig.dir, 'afb.token'), 'utf8').trim()
    expect(statSync(join(rig.dir, 'afb.token')).mode & 0o777).toBe(0o600)
    expect((await info(rig, token)).body.caps).toEqual(['bridge'])
    expect(ok.text).not.toContain(token)
  })

  it('文件已经存在：不覆盖，什么都不建', async () => {
    const rig = await startRig()
    writeFileSync(join(rig.dir, 'x.token'), 'keep me')
    const r = await cli(rig, 'service', 'token', 'create', '--name', 'x', '--bridge', '--token-file', join(rig.dir, 'x.token'))
    expect(r.code).not.toBe(0)
    expect(readFileSync(join(rig.dir, 'x.token'), 'utf8')).toBe('keep me')
    expect(await rig.m.serviceTokens.list()).toEqual([])
  })

  it('名字被占（含已吊销的）：报 ALREADY_EXISTS，并且不写令牌文件', async () => {
    const rig = await startRig()
    await rig.m.serviceTokens.create('dup', [], undefined, ['bridge'])
    await rig.m.serviceTokens.revoke('dup')
    const r = await cli(rig, 'service', 'token', 'create', '--name', 'dup', '--bridge', '--token-file', join(rig.dir, 'dup.token'))
    expect(r.code).not.toBe(0)
    expect(r.text).toContain('ALREADY_EXISTS')
    expect(existsSync(join(rig.dir, 'dup.token'))).toBe(false)
  })

  it('admin token create / register：令牌文件写不进去时也先报错，不建管理员、不注册 bot', async () => {
    const rig = await startRig()
    const a = await cli(rig, 'admin', 'token', 'create', '--name', 'boss', '--token-file', join(rig.dir, 'nodir', 'a.token'))
    expect(a.code).not.toBe(0)
    expect(await rig.m.adminTokens.list()).toEqual([])
    const r = await cli(rig, 'register', '--id', 'bot-a', '--owner', 'ops', '--role', 'dev', '--trust', 'local', '--token-file', join(rig.dir, 'nodir', 'b.token'))
    expect(r.code).not.toBe(0)
    expect(await rig.m.registry.list()).toEqual([])
  })
})

describe('service token rotate：同一个名字换新令牌', () => {
  it('旧令牌立刻失效、新令牌可用，types / roles / caps / 创建时间不变；写审计，审计里没有令牌', async () => {
    const rig = await startRig()
    const created = await rig.m.serviceTokens.create('auto-fix', ['mr'], ['dev'], ['report'])
    const r = await cli(rig, 'service', 'token', 'rotate', '--name', 'auto-fix', '--token-file', join(rig.dir, 'new.token'))
    expect(r.code).toBe(0)
    const fresh = readFileSync(join(rig.dir, 'new.token'), 'utf8').trim()
    expect(fresh).not.toBe(created.token)
    expect((await info(rig, created.token)).status).toBe(401)
    expect((await info(rig, fresh)).body.caps).toEqual(['report'])
    const row = (await rig.m.serviceTokens.list())[0]!
    expect(row).toMatchObject({ name: 'auto-fix', types: ['mr'], roles: ['dev'], caps: ['report'], createdAt: created.service.createdAt, revokedAt: null })
    const audit = JSON.stringify(await rig.m.audit.read())
    expect(audit).toContain('service.token.rotate')
    expect(audit).not.toContain(fresh)
    expect(audit).not.toContain(created.token)
  })

  it('可以覆盖原来的令牌文件（轮换的正常用法）；不给 --token-file 就只显示一次', async () => {
    const rig = await startRig()
    await rig.m.serviceTokens.create('svc', ['review'])
    writeFileSync(join(rig.dir, 'svc.token'), 'old')
    const r = await cli(rig, 'service', 'token', 'rotate', '--name', 'svc', '--token-file', join(rig.dir, 'svc.token'))
    expect(r.code).toBe(0)
    expect(readFileSync(join(rig.dir, 'svc.token'), 'utf8')).toMatch(/^mss_/)
    const shown = await cli(rig, 'service', 'token', 'rotate', '--name', 'svc')
    expect(shown.text).toMatch(/mss_[A-Za-z0-9_-]+/)
  })

  it('写文件失败：旧令牌继续有效；服务不存在 / 已吊销：报错', async () => {
    const rig = await startRig()
    const { token } = await rig.m.serviceTokens.create('svc', ['review'])
    const bad = await cli(rig, 'service', 'token', 'rotate', '--name', 'svc', '--token-file', join(rig.dir, 'nodir', 's.token'))
    expect(bad.code).not.toBe(0)
    expect((await info(rig, token)).status).toBe(200)
    expect((await cli(rig, 'service', 'token', 'rotate', '--name', 'ghost')).code).not.toBe(0)
    await rig.m.serviceTokens.revoke('svc')
    const revoked = await cli(rig, 'service', 'token', 'rotate', '--name', 'svc')
    expect(revoked.code).not.toBe(0)
    expect(revoked.text).toContain('REVOKED')
  })
})

/** 只替换 store.admin 的几个方法，其余照旧（类实例不能直接展开）。 */
const withAdmin = (store: object, over: Record<string, unknown>) =>
  new Proxy(store, {
    get: (t, k) => (k === 'admin' ? new Proxy((t as { admin: object }).admin, { get: (a, m) => (m in over ? over[m as string] : ((a as Record<string | symbol, unknown>)[m] as { bind: (x: unknown) => unknown }).bind(a)) }) : (t as Record<string | symbol, unknown>)[k])
  })

describe('数据库那一步失败时令牌文件还原（审查意见）', () => {
  const leftovers = (dir: string) => readdirSync(dir).filter(n => n.includes('.tmp-') || n.includes('.bak-'))

  it('rotate：数据库抛错（比如 SQLITE_BUSY）→ 令牌文件恢复成旧内容，旧令牌继续有效，没有备份残留', async () => {
    const rig = await startRig()
    const { token: old } = await rig.m.serviceTokens.create('svc', ['review'])
    const file = join(rig.dir, 'svc.token')
    writeFileSync(file, `${old}\n`, { mode: 0o600 })
    const failing = new ServiceTokens(withAdmin(rig.m.store, { rotateService: async () => { throw new Error('SQLITE_BUSY: database is locked') } }) as never)
    const tf = tokenFile(file, { overwrite: true })
    await expect(failing.rotate('svc', { persist: t => tf.write(t), undo: () => tf.undo(), done: () => tf.done() })).rejects.toThrow('SQLITE_BUSY')
    expect(readFileSync(file, 'utf8').trim()).toBe(old)
    expect((await info(rig, old)).status).toBe(200)
    expect(leftovers(rig.dir)).toEqual([])
  })

  it('rotate 成功：文件是新令牌，备份被清掉；返回 false（服务刚被吊销）也还原', async () => {
    const rig = await startRig()
    const { token: old } = await rig.m.serviceTokens.create('svc', ['review'])
    const file = join(rig.dir, 'svc.token')
    writeFileSync(file, `${old}\n`, { mode: 0o600 })
    const tf = tokenFile(file, { overwrite: true })
    const { token } = await rig.m.serviceTokens.rotate('svc', { persist: t => tf.write(t), undo: () => tf.undo(), done: () => tf.done() })
    expect(readFileSync(file, 'utf8').trim()).toBe(token)
    expect(statSync(file).mode & 0o777).toBe(0o600)
    expect(leftovers(rig.dir)).toEqual([])
    const gone = new ServiceTokens(withAdmin(rig.m.store, { rotateService: async () => false }) as never)
    const tf2 = tokenFile(file, { overwrite: true })
    await expect(gone.rotate('svc', { persist: t => tf2.write(t), undo: () => tf2.undo(), done: () => tf2.done() })).rejects.toMatchObject({ code: 'UNKNOWN_SERVICE' })
    expect(readFileSync(file, 'utf8').trim()).toBe(token)
    expect(leftovers(rig.dir)).toEqual([])
  })

  it('create：入库失败 → 刚写的令牌文件被删掉', async () => {
    const rig = await startRig()
    const file = join(rig.dir, 'new.token')
    const failing = new ServiceTokens(withAdmin(rig.m.store, { insertService: async () => { throw new StoreConflictError('services') } }) as never)
    const tf = tokenFile(file)
    await expect(failing.create('fresh', ['review'], undefined, [], { persist: t => tf.write(t), undo: () => tf.undo(), done: () => tf.done() })).rejects.toMatchObject({ code: 'ALREADY_EXISTS' })
    expect(existsSync(file)).toBe(false)
    expect(leftovers(rig.dir)).toEqual([])
  })
})
