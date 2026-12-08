import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { withEnvLock, EnvBusyError } from '../src/adapters/env-lock.ts'
import { ScriptPipeline } from '../src/adapters/script-pipeline.ts'
import type { Pipeline } from '../src/adapters/pipeline.ts'
import { ServiceClient } from '../src/client.ts'
import { createBot } from '../src/framework.ts'
import { deployRole, looksLikeProd } from '../src/roles/deploy.ts'
import { startFakeMothership } from './fake-mothership.ts'
import type { FakeMothership } from './fake-mothership.ts'
import { TOKEN, collectLog, mrArtifact, setupMothership, tmp } from './helpers.ts'

const SHA = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2'
const MERGED = '9f8e7d6c5b4a9f8e7d6c5b4a9f8e7d6c5b4a9f8e'
let m: FakeMothership
let dir: string
beforeEach(async () => {
  m = await startFakeMothership()
  setupMothership(m)
  dir = tmp('relay-deploy-')
})
afterEach(() => m.close())

const node = (code: string): string[] => [process.execPath, '-e', code]

function mergedArtifact(o: { outcome?: string; sourceSha?: string; mergedSha?: string | undefined } = {}): string {
  return m.putArtifact({ workItem: 'WI-1', type: 'merge', content: { outcome: o.outcome ?? 'merged', reason: 'ok', mr: 'mr-7', by: 'relay-merge', sourceSha: o.sourceSha ?? SHA, targetBranch: 'dev-test', ...(o.mergedSha === undefined && 'mergedSha' in o ? {} : { mergedSha: o.mergedSha ?? MERGED }) } }).ref
}

function bot(pipeline: Pipeline, repos: Record<string, { env: string }> = { toy: { env: 'test' } }, timeoutMs = 20_000) {
  const { log, lines } = collectLog()
  return { bot: createBot({ client: new ServiceClient({ url: m.url, token: TOKEN }), handler: deployRole({ pipeline, repos, lockDir: join(dir, 'locks'), lockWaitMs: 2000 }), log, tuning: { retryMs: 1, timeoutMs } }), lines }
}
const script = (command: string[] | string, extra: Partial<ConstructorParameters<typeof ScriptPipeline>[0]> = {}): ScriptPipeline => new ScriptPipeline({ command, logDir: join(dir, 'logs'), ...extra })
const deployOut = (): Record<string, unknown> => m.latest('WI-1', 'deploy')!.content as Record<string, unknown>

describe('部署 bot', () => {
  it('顺利：触发脚本，拿到环境变量，交 ok 产物（带日志链接），交接 done', async () => {
    mrArtifact(m, { sha: SHA })
    mergedArtifact()
    const h = m.addHandoff({ role: 'deploy', workItem: 'WI-1' })
    const out = join(dir, 'seen.txt')
    const pipe = script(node(`require('fs').writeFileSync(${JSON.stringify(out)}, [process.env.RELAY_ENV, process.env.RELAY_VERSION, process.env.RELAY_WORK_ITEMS].join('|')); console.log('deployed')`), { pipelineUrl: 'https://example.com/flow/1' })
    expect(await bot(pipe).bot.tick()).toBe('handled')
    expect(readFileSync(out, 'utf8')).toBe(`test|${MERGED}|WI-1`)
    expect(deployOut()).toMatchObject({ verdict: 'ok', env: 'test', version: MERGED, workItems: ['WI-1'], repo: 'toy', sha: SHA, pipelineUrl: 'https://example.com/flow/1' })
    expect(String(deployOut().logUrl)).toMatch(/^file:\/\/.*\.log$/)
    expect(deployOut().failureKind).toBeUndefined()
    expect(h.state).toBe('done')
    expect(m.latest('WI-1', 'deploy')!.mrRef).toEqual({ repo: 'toy', mrId: 'mr-7', sourceSha: SHA })
    expect(readFileSync(new URL(String(deployOut().logUrl)), 'utf8')).toContain('deployed')
  })

  it.each([
    ['退出码 10 = 构建失败', 'process.exit(10)', 'build'],
    ['输出里有编译错误 = 构建失败', "console.error('src/a.ts(3,1): error TS2322: bad'); process.exit(1)", 'build'],
    ['退出码 20 = 环境问题', 'process.exit(20)', 'infra'],
    ['输出里连不上 = 环境问题', "console.error('connect ECONNREFUSED 192.0.2.1:22'); process.exit(1)", 'infra'],
    ['看不出来 = unknown', "console.error('boom'); process.exit(3)", 'unknown']
  ])('失败：%s → failureKind=%s', async (_n, code, kind) => {
    mrArtifact(m, { sha: SHA })
    mergedArtifact()
    const h = m.addHandoff({ role: 'deploy', workItem: 'WI-1' })
    await bot(script(node(code))).bot.tick()
    expect(deployOut()).toMatchObject({ verdict: 'failed', failureKind: kind, version: MERGED })
    expect(String(deployOut().reason)).toContain('退出码')
    expect(h.state).toBe('done') // 失败是正常的业务结论，走产物；母舰按 failureKind 路由
  })

  it('命令里的 {version} / {env} / {workItems} 占位符换成本次部署的值（脚本部署的是指定的提交，不是分支头）', async () => {
    mrArtifact(m, { sha: SHA })
    mergedArtifact()
    m.addHandoff({ role: 'deploy', workItem: 'WI-1' })
    const out = join(dir, 'args.txt')
    const pipe = script(node(`require('fs').writeFileSync(${JSON.stringify(out)}, process.argv.slice(1).join(' '))`).concat(['--', '--ref', '{version}', '--env={env}', 'for-{workItems}']))
    await bot(pipe).bot.tick()
    expect(readFileSync(out, 'utf8')).toBe(`--ref ${MERGED} --env=test for-WI-1`)
    expect(deployOut().verdict).toBe('ok')
  })

  it('mergedSha 或工作项编号含不安全字符：不跑部署命令', async () => {
    mrArtifact(m, { sha: SHA })
    mergedArtifact({ mergedSha: 'abc1234; rm -rf /' })
    m.addHandoff({ role: 'deploy', workItem: 'WI-1' })
    let called = 0
    await bot({ run: async () => (called++, { ok: true }) }).bot.tick()
    expect(called).toBe(0)
    expect(deployOut()).toMatchObject({ verdict: 'failed', failureKind: 'unknown' })
    expect(String(deployOut().reason)).toContain('提交号')
  })

  it('脚本超时：终止脚本，交 failed / infra', async () => {
    mrArtifact(m, { sha: SHA })
    mergedArtifact()
    m.addHandoff({ role: 'deploy', workItem: 'WI-1' })
    const marker = join(dir, 'late.txt')
    const pipe = script(node(`setTimeout(() => require('fs').writeFileSync(${JSON.stringify(marker)}, 'x'), 3000)`), { timeoutMs: 300 })
    await bot(pipe).bot.tick()
    expect(deployOut()).toMatchObject({ verdict: 'failed', failureKind: 'infra' })
    expect(String(deployOut().reason)).toContain('超时')
    await new Promise(r => setTimeout(r, 3500))
    expect(existsSync(marker)).toBe(false) // 子进程确实被杀了
  })

  it('bot 整体超时（流水线适配器卡住）：交 failed 产物，交接 failed，原因含「超时」', async () => {
    mrArtifact(m, { sha: SHA })
    mergedArtifact()
    const h = m.addHandoff({ role: 'deploy', workItem: 'WI-1' })
    const stuck: Pipeline = { run: () => new Promise(() => {}) }
    await bot(stuck, undefined, 200).bot.tick()
    expect(deployOut()).toMatchObject({ verdict: 'failed', failureKind: 'infra' })
    expect(h.state).toBe('failed')
    expect(h.history.at(-1)?.reason).toContain('超时')
    expect(h.history.at(-1)?.artifactRefs).toEqual(['WI-1/deploy@v1'])
    expect(m.latest('WI-1', 'deploy')!.mrRef).toEqual({ repo: 'toy', mrId: 'mr-7', sourceSha: SHA }) // 失败产物也带 ref
  })

  it('适配器抛错：交 failed / unknown 产物，交接 failed', async () => {
    mrArtifact(m, { sha: SHA })
    mergedArtifact()
    const h = m.addHandoff({ role: 'deploy', workItem: 'WI-1' })
    await bot({ run: async () => { throw new Error('adapter exploded') } }).bot.tick()
    expect(deployOut()).toMatchObject({ verdict: 'failed', failureKind: 'unknown' })
    expect(String(deployOut().reason)).toContain('adapter exploded')
    expect(h.state).toBe('failed')
  })

  it('合并产物不是 merged：不部署', async () => {
    mrArtifact(m, { sha: SHA })
    mergedArtifact({ outcome: 'conflict', mergedSha: undefined })
    m.addHandoff({ role: 'deploy', workItem: 'WI-1' })
    let called = 0
    await bot({ run: async () => (called++, { ok: true }) }).bot.tick()
    expect(called).toBe(0)
    expect(deployOut()).toMatchObject({ verdict: 'failed', failureKind: 'unknown' })
  })

  it('合并产物针对旧提交（开发又推了新提交）：不部署旧版本', async () => {
    mergedArtifact()
    mrArtifact(m, { sha: 'ffffffffffffffffffffffffffffffffffffffff' })
    m.addHandoff({ role: 'deploy', workItem: 'WI-1' })
    let called = 0
    await bot({ run: async () => (called++, { ok: true }) }).bot.tick()
    expect(called).toBe(0)
    expect(String(deployOut().reason)).toContain('不是当前提交')
  })

  it('环境名像正式环境：拒绝（配置里写了也不碰）', async () => {
    mrArtifact(m, { sha: SHA })
    mergedArtifact()
    m.addHandoff({ role: 'deploy', workItem: 'WI-1' })
    let called = 0
    await bot({ run: async () => (called++, { ok: true }) }, { toy: { env: 'prod' } }).bot.tick()
    expect(called).toBe(0)
    expect(String(deployOut().reason)).toContain('正式环境')
    expect(looksLikeProd('production')).toBe(true)
    expect(looksLikeProd('test')).toBe(false)
    expect(looksLikeProd('staging-prod-mirror')).toBe(true)
    expect(looksLikeProd('dev-test')).toBe(false)
  })

  it('同一环境不并发：两个部署排队一个一个跑', async () => {
    const events: string[] = []
    const slow: Pipeline = {
      run: async req => {
        events.push(`start ${req.workItems[0]}`)
        await new Promise(r => setTimeout(r, 200))
        events.push(`end ${req.workItems[0]}`)
        return { ok: true }
      }
    }
    for (const wi of ['WI-1', 'WI-2']) {
      m.putArtifact({ workItem: wi, type: 'mr', content: { workItem: wi, repo: 'toy', mr: 'mr', sourceBranch: 'f', sha: SHA } })
      m.putArtifact({ workItem: wi, type: 'merge', content: { outcome: 'merged', reason: 'ok', mr: 'mr', by: 'relay-merge', sourceSha: SHA, targetBranch: 'dev-test', mergedSha: MERGED } })
      m.addHandoff({ role: 'deploy', workItem: wi })
    }
    // 两个 bot 进程（共用锁目录）同时抢
    const a = bot(slow).bot
    const b = bot(slow).bot
    await Promise.all([a.tick(), b.tick()])
    expect(events).toEqual(['start WI-1', 'end WI-1', 'start WI-2', 'end WI-2'])
  })

  it('环境锁：持有者进程已不在 = 过期，接手；等太久 = 报忙', async () => {
    const d = join(dir, 'lk')
    // 造一个死 pid 的锁
    const { mkdirSync, writeFileSync } = await import('node:fs')
    mkdirSync(d, { recursive: true })
    writeFileSync(join(d, 'env-test.lock'), JSON.stringify({ pid: 2_147_000_000 }))
    expect(await withEnvLock(d, 'test', { waitMs: 500 }, async () => 'ok')).toBe('ok')

    let release!: () => void
    const held = withEnvLock(d, 'test', { waitMs: 500 }, () => new Promise<void>(r => (release = r)))
    await new Promise(r => setTimeout(r, 50))
    await expect(withEnvLock(d, 'test', { waitMs: 150, pollMs: 20 }, async () => 1)).rejects.toBeInstanceOf(EnvBusyError)
    release()
    await held
  })

  it('日志里没有令牌', async () => {
    mrArtifact(m, { sha: SHA })
    mergedArtifact()
    m.addHandoff({ role: 'deploy', workItem: 'WI-1' })
    const { bot: b, lines } = bot({ run: async () => ({ ok: false, failureKind: 'unknown', reason: 'x' }) })
    await b.tick()
    expect(lines.length).toBeGreaterThan(0)
    expect(lines.join('\n')).not.toContain(TOKEN)
  })
})
