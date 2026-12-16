import { afterEach, describe, expect, it } from 'vitest'
import { parseConfig } from '../src/config.ts'
import { DiagSource } from '../src/diagnostics.ts'
import { PLUGIN_VERSION } from '../src/version.ts'
import { BOT, fastSettings, makeEnv, sleep, waitFor } from './helpers.ts'
import type { Env } from './helpers.ts'

let env: Env | undefined
afterEach(async () => {
  await env?.close()
  env = undefined
})
const phase = (e: Env) => e.binding!.status().phase
const reports = (e: Env) => e.ms.diagnosticsReports(BOT.mother)
const quick = (minIntervalMs = 60) => fastSettings({ diagnostics: { minIntervalMs } })

describe('诊断上报（绑定 ↔ 母舰 POST /v1/diagnostics）', () => {
  it('连上母舰就传一份 snapshot：带插件版本、绑定状态、团队名状态；用 bot 令牌；上传体里没有令牌', async () => {
    env = await makeEnv({ settings: quick() })
    const diag = new DiagSource()
    diag.brand = async () => ({ ok: false, reason: 'timeout' })
    env.start({ diagnostics: diag })
    await waitFor(() => phase(env!) === 'online', '上线')
    await waitFor(() => reports(env!).length >= 1, '第一次上传')
    const first = reports(env).at(0) as Record<string, unknown>
    expect(first).toMatchObject({ pluginVersion: PLUGIN_VERSION, kind: 'snapshot', binding: 'online', brand: { ok: false, reason: 'timeout' } })
    expect(Array.isArray(first.events)).toBe(true)
    const req = env.ms.requests.find(r => r.path === '/v1/diagnostics')!
    expect(req.method).toBe('POST')
    expect(req.token).toBe(env.creds.token)
    expect(JSON.stringify(reports(env))).not.toContain(env.creds.token)
  })

  it('之后出现 warn 再传（受间隔限制）：同一间隔里多个 warn 只传一次，内容带上这些事件', async () => {
    env = await makeEnv({ settings: quick(300) })
    const diag = new DiagSource()
    const b = env.start({ diagnostics: diag })
    await waitFor(() => reports(env!).length >= 1, '启动上传')
    // 直接经过 tee 写几条 warn（和插件里各处 log({ ev }) 一样）
    const log = diag.tee(() => {})
    for (let i = 0; i < 5; i += 1) log({ ev: 'health.failed', http: 500 + i })
    await sleep(100)
    expect(reports(env).length).toBe(1) // 间隔没到
    await waitFor(() => reports(env!).length >= 2, '间隔到了再传', 3000)
    const last = reports(env).at(-1) as { events: Array<{ ev: string }> }
    expect(last.events.filter(e => e.ev === 'health.failed').length).toBe(5)
    await sleep(500)
    expect(reports(env).length).toBe(2)
    await b.stop()
  })

  it('老母舰（404）：只记一次 diagnostics.unsupported，之后再出 warn 也不传；其它工作照常', async () => {
    env = await makeEnv({ settings: quick(40) })
    env.ms.failNext('/v1/diagnostics', 404, 100)
    const diag = new DiagSource()
    env.start({ diagnostics: diag })
    await waitFor(() => phase(env!) === 'online', '上线')
    await waitFor(() => env!.logs.some(l => l.ev === 'diagnostics.unsupported'), '记下不支持')
    const n = env.ms.requests.filter(r => r.path === '/v1/diagnostics').length
    const log = diag.tee(() => {})
    log({ ev: 'x.failed' })
    await sleep(250)
    expect(env.ms.requests.filter(r => r.path === '/v1/diagnostics').length).toBe(n)
    expect(env.logs.filter(l => l.ev === 'diagnostics.unsupported')).toHaveLength(1)
    expect(phase(env)).toBe('online')
  })

  it('后台全局开关关了（enabled:false）：记一次，不再传', async () => {
    env = await makeEnv({ settings: quick(40) })
    env.ms.setDiagnosticsEnabled(false)
    const diag = new DiagSource()
    env.start({ diagnostics: diag })
    await waitFor(() => env!.logs.some(l => l.ev === 'diagnostics.disabled'), '记下关闭')
    const n = env.ms.requests.filter(r => r.path === '/v1/diagnostics').length
    diag.tee(() => {})({ ev: 'x.failed' })
    await sleep(200)
    expect(env.ms.requests.filter(r => r.path === '/v1/diagnostics').length).toBe(n)
    expect(reports(env)).toHaveLength(0)
  })

  it('母舰 5xx：只记日志，绑定照常在线、唤醒照常工作', async () => {
    env = await makeEnv({ settings: quick(40) })
    env.ms.failNext('/v1/diagnostics', 503, 100)
    env.start({ diagnostics: new DiagSource() })
    await waitFor(() => phase(env!) === 'online', '上线')
    await waitFor(() => env!.logs.some(l => l.ev === 'diagnostics.upload-failed'), '记下失败')
    expect(env.logs.find(l => l.ev === 'diagnostics.upload-failed')).toMatchObject({ http: 503 })
    env.ms.ring(BOT.mother, { id: 'm1', kind: 'ask' })
    await waitFor(() => env!.ds.sent.length === 1, '唤醒照常')
    expect(phase(env)).toBe('online')
  })

  it('管理员「拉取日志」（门铃 event: admin，action: diagnostics-pull）：传一份 tail；不会被当成暂停 / 恢复，成员对话里不会多出话', async () => {
    env = await makeEnv({ settings: quick(3_600_000) })
    const diag = new DiagSource()
    env.start({ diagnostics: diag })
    await waitFor(() => reports(env!).length >= 1, '启动上传')
    const before = env.ds.sent.length
    diag.tee(() => {})({ ev: 'connected', n: 1 })
    env.ms.emit(BOT.mother, 'admin', { action: 'diagnostics-pull', by: 'alice' })
    await waitFor(() => reports(env!).some(r => r.kind === 'tail'), '拉取后传 tail')
    const tail = reports(env).find(r => r.kind === 'tail') as { events: Array<{ ev: string }> }
    expect(tail.events.some(e => e.ev === 'connected')).toBe(true)
    expect(env.logs.some(l => String(l.ev).startsWith('bell.'))).toBe(false)
    expect(env.ds.sent.length).toBe(before)
    expect(env.binding!.status().paused).toBeUndefined()
  })

  it('没传 diagnostics（老用法）：什么都不上传', async () => {
    env = await makeEnv({ settings: quick(40) })
    env.start()
    await waitFor(() => phase(env!) === 'online', '上线')
    await sleep(200)
    expect(env.ms.requests.some(r => r.path === '/v1/diagnostics')).toBe(false)
  })
})

describe('配置', () => {
  it('diagnostics.minIntervalMs 默认 10 分钟，可以在配置里改；没有「关闭」开关（关闭由母舰管理员在后台统一设）', () => {
    expect(parseConfig({}, {}).settings.diagnostics).toEqual({ minIntervalMs: 600_000 })
    expect(parseConfig({ diagnostics: { minIntervalMs: 1234 } }, {}).settings.diagnostics.minIntervalMs).toBe(1234)
  })
})
