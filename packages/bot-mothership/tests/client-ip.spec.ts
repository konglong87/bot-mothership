import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type { IncomingMessage } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { makeClientIp, normalizeIp, parseTrustProxy } from '../src/client-ip.ts'
import { loadMothershipSettings } from '../src/mothership-settings.ts'
import { api, startRig } from './helpers.ts'

const req = (peer: string | undefined, headers: Record<string, string | string[]> = {}) => ({ socket: { remoteAddress: peer }, headers }) as unknown as IncomingMessage

describe('来源地址（可信代理）', () => {
  it('normalizeIp：IPv4 映射的 IPv6 还原成 IPv4；不合法返回 undefined', () => {
    expect(normalizeIp('::ffff:127.0.0.1')).toBe('127.0.0.1')
    expect(normalizeIp('[2001:DB8::1]')).toBe('2001:db8::1')
    expect(normalizeIp(' 10.0.0.1 ')).toBe('10.0.0.1')
    expect(normalizeIp('not-an-ip')).toBeUndefined()
    expect(normalizeIp('1.2.3.4:80')).toBeUndefined()
    expect(normalizeIp(undefined)).toBeUndefined()
  })

  it('默认不信任：不管带什么头，来源就是连接的对端', () => {
    const ip = makeClientIp()
    expect(ip(req('::ffff:172.17.0.1', { 'x-forwarded-for': '1.2.3.4', 'x-real-ip': '5.6.7.8' }))).toBe('172.17.0.1')
    expect(ip(req(undefined))).toBe('unknown')
  })

  it('对端在可信列表里：取 X-Forwarded-For 从右往左第一个不可信的；伪造在最左边的不生效', () => {
    const ip = makeClientIp(['172.17.0.0/16', '127.0.0.1'])
    // 客户端自己写了 9.9.9.9，nginx 的 $proxy_add_x_forwarded_for 把真实来源 203.0.113.7 追加在右边
    expect(ip(req('::ffff:172.17.0.1', { 'x-forwarded-for': '9.9.9.9, 203.0.113.7' }))).toBe('203.0.113.7')
    // 多层可信代理：最右边的可信代理被跳过
    expect(ip(req('127.0.0.1', { 'x-forwarded-for': '9.9.9.9, 203.0.113.7, 172.17.0.5' }))).toBe('203.0.113.7')
    // 多个 X-Forwarded-For 头也按顺序拼起来
    expect(ip(req('127.0.0.1', { 'x-forwarded-for': ['9.9.9.9', '203.0.113.7'] }))).toBe('203.0.113.7')
    // IPv6 客户端
    expect(ip(req('127.0.0.1', { 'x-forwarded-for': '2001:db8::5' }))).toBe('2001:db8::5')
  })

  it('X-Forwarded-For 没有或全是可信代理：用 X-Real-IP；都没有就是对端', () => {
    const ip = makeClientIp(['127.0.0.1'])
    expect(ip(req('127.0.0.1', { 'x-real-ip': '203.0.113.7' }))).toBe('203.0.113.7')
    expect(ip(req('127.0.0.1', { 'x-forwarded-for': '127.0.0.1', 'x-real-ip': '203.0.113.7' }))).toBe('203.0.113.7')
    expect(ip(req('127.0.0.1'))).toBe('127.0.0.1')
    expect(ip(req('127.0.0.1', { 'x-real-ip': '127.0.0.1' }))).toBe('127.0.0.1')
  })

  it('伪造头不生效：对端不在列表里时，X-Forwarded-For / X-Real-IP 一律忽略', () => {
    const ip = makeClientIp(['127.0.0.1', '172.17.0.0/16'])
    expect(ip(req('198.51.100.9', { 'x-forwarded-for': '203.0.113.7', 'x-real-ip': '203.0.113.7' }))).toBe('198.51.100.9')
    expect(ip(req('172.18.0.1', { 'x-forwarded-for': '203.0.113.7' }))).toBe('172.18.0.1') // 不在 /16 里
  })

  it('链里有写坏的项：不猜，退回对端地址', () => {
    const ip = makeClientIp(['127.0.0.1'])
    expect(ip(req('127.0.0.1', { 'x-forwarded-for': 'garbage, 203.0.113.7' }))).toBe('203.0.113.7') // 坏项在左边、右边先遇到真实地址：照常
    expect(ip(req('127.0.0.1', { 'x-forwarded-for': '203.0.113.7, garbage' }))).toBe('127.0.0.1')
  })

  it('可信列表写错 = 报错（地址、CIDR 位数、多余的斜杠）', () => {
    expect(parseTrustProxy([])).toBeUndefined()
    for (const bad of ['nope', '10.0.0.0/33', '10.0.0.0/x', '10.0.0.1/8/8', '::1/129', '']) expect(() => parseTrustProxy([bad])).toThrow('可信代理不合法')
    expect(() => parseTrustProxy(['10.0.0.0/8', '::1', 'fd00::/8', '127.0.0.1'])).not.toThrow()
  })

  it('配置：mothership.trustProxy；环境变量 MOTHERSHIP_TRUST_PROXY（逗号分隔）优先；写错启动前就报错', () => {
    const dir = mkdtempSync(join(tmpdir(), 'trust-test-'))
    try {
      const cfg = join(dir, 'config.json')
      writeFileSync(cfg, JSON.stringify({ mothership: { trustProxy: ['10.0.0.0/8'] } }))
      expect(loadMothershipSettings({ configPath: cfg, env: {} }).trustProxy).toEqual(['10.0.0.0/8'])
      expect(loadMothershipSettings({ configPath: cfg, env: { MOTHERSHIP_TRUST_PROXY: '127.0.0.1, 172.17.0.0/16' } }).trustProxy).toEqual(['127.0.0.1', '172.17.0.0/16'])
      expect(loadMothershipSettings({ configPath: cfg, env: { MOTHERSHIP_TRUST_PROXY: '' } }).trustProxy).toEqual([]) // 显式置空 = 不信任
      expect(loadMothershipSettings({ env: { MOTHERSHIP_DATA_DIR: join(dir, 'empty') } }).trustProxy).toEqual([]) // 什么都没配 = 默认不信任
      expect(() => loadMothershipSettings({ configPath: cfg, env: { MOTHERSHIP_TRUST_PROXY: 'garbage' } })).toThrow('可信代理不合法')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('来源地址进入限流和审计', () => {
  const start = (rig: Awaited<ReturnType<typeof startRig>>, xff: string) => api(rig, 'POST', '/v1/device/start', { headers: { 'x-forwarded-for': xff }, body: { client: { name: 'dsh-plugin', version: '0.1.0' }, localBotId: 'local-dev', displayName: '测试' } })
  const remotes = async (rig: Awaited<ReturnType<typeof startRig>>) => {
    await rig.m.audit.flush()
    return (await rig.m.audit.read()).filter(e => e.kind === 'device.start').map(e => (e as { remote?: string }).remote)
  }

  it('配了可信代理：每个真实来源各算各的额度，审计里记的是真实来源', async () => {
    const rig = await startRig({ trustProxy: ['127.0.0.1'], deviceLimits: { startsPerMinute: 2 } })
    // 三个不同的真实来源（nginx 把它们追加在右边），各自第一次都成功
    for (const ip of ['203.0.113.1', '203.0.113.2', '203.0.113.3']) expect((await start(rig, `9.9.9.9, ${ip}`)).status).toBe(200)
    // 同一个来源第 3 次才被限（每分钟 2 次）
    expect((await start(rig, '203.0.113.1')).status).toBe(200)
    expect((await start(rig, '203.0.113.1')).status).toBe(429)
    expect(await remotes(rig)).toContain('203.0.113.2')
  })

  it('没配可信代理（默认）：伪造 X-Forwarded-For 换不来新额度，审计里记的是对端地址', async () => {
    const rig = await startRig({ deviceLimits: { startsPerMinute: 2 } })
    expect((await start(rig, '203.0.113.1')).status).toBe(200)
    expect((await start(rig, '203.0.113.2')).status).toBe(200)
    expect((await start(rig, '203.0.113.3')).status).toBe(429) // 换了「来源」也一样共用对端的额度
    expect((await remotes(rig)).every(r => r === '127.0.0.1')).toBe(true)
  })

  it('配了可信代理但对端不在列表里：伪造头同样不生效', async () => {
    const rig = await startRig({ trustProxy: ['10.99.0.0/16'], deviceLimits: { startsPerMinute: 2 } })
    await start(rig, '203.0.113.1')
    await start(rig, '203.0.113.2')
    expect((await start(rig, '203.0.113.3')).status).toBe(429)
  })
})
