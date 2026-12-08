import { chmodSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { buildHandler } from '../src/build.ts'
import { runCli } from '../src/cli.ts'
import { ConfigError, loadConfig, readCodeupToken } from '../src/config.ts'
import { ServiceClient } from '../src/client.ts'
import { createBot } from '../src/framework.ts'
import { startFakeMothership } from './fake-mothership.ts'
import type { FakeMothership } from './fake-mothership.ts'
import { ORG, REPO, TOKEN as YX_TOKEN, startFakeYunxiao } from './fake-yunxiao.ts'
import type { FakeYunxiao } from './fake-yunxiao.ts'
import { TOKEN as MS_TOKEN, collectLog, mrArtifact, reviewArtifact, setupMothership, tmp } from './helpers.ts'

function write(cfg: unknown, dir = tmp('relay-cfg-')): string {
  const p = join(dir, 'relay-bot.json')
  writeFileSync(p, JSON.stringify(cfg))
  return p
}
const ms = { url: 'http://127.0.0.1:18700', tokenFile: 'ms.token' }
const mergeCfg = (extra: object = {}, repo: object = { testBranch: 'dev-test' }) => ({ mothership: ms, role: 'merge', merge: { codeup: { organizationId: ORG, tokenFile: 'codeup.token' }, repos: { [REPO]: repo }, ...extra } })
const deployCfg = (env: object, codeup: object | null = { organizationId: ORG, tokenFile: 'codeup.token' }) => ({ mothership: ms, role: 'deploy', deploy: { repos: { [REPO]: { env: 'test' } }, envs: { test: env }, ...(codeup ? { codeup } : {}) } })

describe('Codeup 配置', () => {
  it('合并：配了 codeup 段就不要求 path；没配就要求 path', () => {
    expect(loadConfig(write(mergeCfg())).config.merge?.codeup?.organizationId).toBe(ORG)
    expect(() => loadConfig(write({ mothership: ms, role: 'merge', merge: { repos: { [REPO]: { testBranch: 'dev-test' } } } }))).toThrow(/path/)
    expect(() => loadConfig(write(mergeCfg({ codeup: { tokenFile: 'x' } })))).toThrow(/organizationId/)
  })

  it('合并：测试分支是正式分支 → 拒绝；写了令牌 → 配置校验不认多余字段，令牌只能来自环境变量 / 文件', () => {
    for (const b of ['main', 'master', 'release/1.0']) expect(() => loadConfig(write(mergeCfg({}, { testBranch: b })))).toThrow(/正式分支/)
    const { config } = loadConfig(write(mergeCfg({ codeup: { organizationId: ORG, token: 'pt-inline-secret-1234567' } })))
    expect(JSON.stringify(config)).not.toContain('pt-inline-secret') // zod 丢掉未知字段，不会被当成令牌用
  })

  it('部署：command 和 flow 要且只要一个；用 flow 必须配 codeup 段；pipelineId 是数字', () => {
    expect(loadConfig(write(deployCfg({ flow: { pipelineId: '777' } }))).config.deploy?.envs.test?.flow?.pipelineId).toBe('777')
    expect(() => loadConfig(write(deployCfg({})))).toThrow(/command.*flow/)
    expect(() => loadConfig(write(deployCfg({ command: ['true'], flow: { pipelineId: '777' } })))).toThrow(/command.*flow/)
    expect(() => loadConfig(write(deployCfg({ flow: { pipelineId: '777' } }, null)))).toThrow(/deploy\.codeup/)
    expect(() => loadConfig(write(deployCfg({ flow: { pipelineId: 'abc' } })))).toThrow(ConfigError)
    expect(loadConfig(write(deployCfg({ command: ['true'] }, null))).config.deploy?.envs.test?.command).toEqual(['true']) // 旧配置照常
  })

  it('接入点不是 https（非本机）：配置能读，建客户端时拒绝', () => {
    const p = write(mergeCfg({ codeup: { organizationId: ORG, baseUrl: 'http://example.com' } }))
    const { config, dir } = loadConfig(p)
    process.env.CODEUP_TOKEN = 'pt-x-1234567890'
    try {
      expect(() => buildHandler(config, dir)).toThrow(/https/)
    } finally {
      delete process.env.CODEUP_TOKEN
    }
  })

  it('令牌文件权限太宽：CLI check 失败（退出码 2），不泄露令牌', async () => {
    const dir = tmp('relay-cfg-')
    const p = write(mergeCfg(), dir)
    writeFileSync(join(dir, 'codeup.token'), 'pt-secret-token-1234567\n')
    chmodSync(join(dir, 'codeup.token'), 0o644)
    const out: string[] = []
    const err: string[] = []
    const io = { out: (s: string) => void out.push(s), err: (s: string) => void err.push(s) }
    process.env.RELAY_BOT_TOKEN = 'mss_cli_token_value'
    try {
      expect(await runCli(['check', '--config', p], io)).toBe(2)
      expect(err.join()).toContain('0600')
      expect(err.join()).not.toContain('pt-secret-token')
      chmodSync(join(dir, 'codeup.token'), 0o600)
      expect(await runCli(['check', '--config', p], io)).toBe(0)
    } finally {
      delete process.env.RELAY_BOT_TOKEN
    }
  })

  it('readCodeupToken：缺令牌 → ConfigError', () => {
    expect(() => readCodeupToken({ organizationId: ORG }, tmp(), {})).toThrow(ConfigError)
  })
})

describe('按配置装配：合并 bot 用 Codeup、部署 bot 用 Flow（假母舰 + 假云效，令牌来自 0600 文件）', () => {
  let m: FakeMothership
  let y: FakeYunxiao
  beforeEach(async () => {
    m = await startFakeMothership()
    setupMothership(m)
    y = await startFakeYunxiao()
    y.branches['feature/x'] = 'f1a2b3c4d5e6f1a2b3c4d5e6f1a2b3c4d5e6f1a2'
    y.branches['dev-test'] = '1111111111111111111111111111111111111111'
  })
  afterEach(async () => {
    await m.close()
    await y.close()
  })

  const botFor = (cfgObj: object) => {
    const dir = tmp('relay-cfg-')
    writeFileSync(join(dir, 'codeup.token'), `${YX_TOKEN}\n`)
    chmodSync(join(dir, 'codeup.token'), 0o600)
    const { config } = loadConfig(write(cfgObj, dir))
    const { log, lines } = collectLog()
    return { lines, bot: createBot({ client: new ServiceClient({ url: m.url, token: MS_TOKEN }), handler: buildHandler(config, dir), log, tuning: { retryMs: 1, timeoutMs: 20_000 } }) }
  }

  it('合并', async () => {
    const sha = y.branches['feature/x']!
    mrArtifact(m, { sha, repo: REPO, branch: 'feature/x' })
    reviewArtifact(m, { sha })
    m.addHandoff({ role: 'merge', workItem: 'WI-1' })
    const { bot, lines } = botFor(mergeCfg({ codeup: { organizationId: ORG, tokenFile: 'codeup.token', baseUrl: y.url, timeoutMs: 5000 } }))
    expect(await bot.tick()).toBe('handled')
    expect(m.latest('WI-1', 'merge')!.content).toMatchObject({ outcome: 'merged', mergedSha: y.mergeSha })
    expect(lines.join('\n')).not.toContain(YX_TOKEN)
  })

  it('部署（Flow）', async () => {
    const SHA = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2'
    const MERGED = '9f8e7d6c5b4a9f8e7d6c5b4a9f8e7d6c5b4a9f8e'
    mrArtifact(m, { sha: SHA, repo: REPO })
    m.putArtifact({ workItem: 'WI-1', type: 'merge', content: { outcome: 'merged', reason: 'ok', mr: 'mr-7', by: 'relay-merge', sourceSha: SHA, targetBranch: 'dev-test', mergedSha: MERGED } })
    m.addHandoff({ role: 'deploy', workItem: 'WI-1' })
    const { bot } = botFor(deployCfg({ flow: { pipelineId: '777', pollMs: 100 } }, { organizationId: ORG, tokenFile: 'codeup.token', baseUrl: y.url }))
    expect(await bot.tick()).toBe('handled')
    expect(m.latest('WI-1', 'deploy')!.content).toMatchObject({ verdict: 'ok', version: MERGED })
    expect(JSON.parse(y.requests.find(r => r.method === 'POST')!.body.params).envs.RELAY_VERSION).toBe(MERGED)
  })
})
