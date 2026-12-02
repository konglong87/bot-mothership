import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ConfigError } from '../src/config.ts'
import { apply, makeLog } from '../src/index.ts'
import { BOT, makeEnv, tmp, waitFor } from './helpers.ts'
import type { Env } from './helpers.ts'

let env: Env | undefined
afterEach(async () => {
  await env?.close()
  env = undefined
})

const config = (e: Env) => ({
  mothershipUrl: e.ms.url,
  stateDir: e.stateDir,
  dsBot: { home: e.dsHome, apiUrl: e.ds.url, apiTokenEnv: 'PLUGIN_TEST_DS_TOKEN' },
  bindings: [{ localBotId: BOT.local, motherBotId: BOT.mother }],
  wake: { coalesceMs: 20, waitSeconds: 0 },
  memory: { team: false },
  push: { backoffInitialMs: 20, backoffMaxMs: 100 },
  credentialPollMs: 40
})

describe('cordis 插件入口 apply()', () => {
  it('跟着宿主启动：连上母舰；宿主卸载（dispose）时停止，关掉长连接；日志写进文件', async () => {
    env = await makeEnv()
    process.env.PLUGIN_TEST_DS_TOKEN = env.ds.token
    const disposers: Array<() => void> = []
    apply({ effect: fn => void disposers.push(fn()) }, config(env))
    await waitFor(() => env!.ms.pushConnections(BOT.mother) === 1, '插件连上母舰')
    env.ms.ring(BOT.mother, { id: 'm1', kind: 'ask' })
    await waitFor(() => env!.ds.sent.length === 1, '唤醒')
    expect(disposers).toHaveLength(1)
    disposers[0]!()
    await waitFor(() => env!.ms.pushConnections(BOT.mother) === 0, '卸载后连接关闭')
    const logFile = join(env.stateDir, 'plugin.log')
    await waitFor(() => readFileSync(logFile, 'utf8').includes('"plugin.stop"'), '写了停止日志')
    const lines = readFileSync(logFile, 'utf8').trim().split('\n').map(l => JSON.parse(l) as Record<string, unknown>)
    expect(lines.map(l => l.ev)).toEqual(expect.arrayContaining(['plugin.start', 'connected', 'ready', 'wake', 'plugin.stop']))
    expect(lines.every(l => typeof l.at === 'string')).toBe(true)
    expect(statSync(logFile).mode & 0o777).toBe(0o600)
    expect(readFileSync(logFile, 'utf8')).not.toContain(env.creds.token) // 日志里没有令牌
  })

  it('没有 effect（不在 cordis 里）也能直接启动', async () => {
    env = await makeEnv()
    process.env.PLUGIN_TEST_DS_TOKEN = env.ds.token
    apply({}, config(env))
    await waitFor(() => env!.ms.pushConnections(BOT.mother) === 1, '插件连上母舰')
  })

  it('配置有误：激活失败并说明原因（DSH 会显示）', () => {
    expect(() => apply({}, { bindings: [] })).toThrow(ConfigError)
    expect(() => apply({}, { bindings: [{ localBotId: 'a', motherBotId: 'b' }] })).toThrow(/mothershipUrl/) // 只写了一项
    expect(() => apply({}, { mothershipUrl: 'http://x' })).toThrow(/bindings/)
  })
})

describe('日志文件', () => {
  it('超过 2 MB 轮转成 .1；logFile=null 只走 DSH 的 logger', () => {
    const dir = tmp()
    const file = join(dir, 'p.log')
    writeFileSync(file, 'x'.repeat(2 * 1024 * 1024 + 10))
    makeLog({}, file)({ ev: 'hello' })
    expect(existsSync(`${file}.1`)).toBe(true)
    expect(readFileSync(file, 'utf8')).toContain('"hello"')
    const seen: string[] = []
    makeLog({ logger: () => ({ info: l => void seen.push(l), warn: l => void seen.push(`W ${l}`) }) }, null)({ ev: 'x' })
    makeLog({ logger: () => ({ info: l => void seen.push(l), warn: l => void seen.push(`W ${l}`) }) }, null)({ ev: 'wake', ok: false })
    expect(seen).toEqual(['{"ev":"x"}', 'W {"ev":"wake","ok":false}'])
  })
})
