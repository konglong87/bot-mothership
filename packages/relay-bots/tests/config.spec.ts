import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ConfigError, loadConfig, readToken } from '../src/config.ts'
import { runCli } from '../src/cli.ts'
import { tmp } from './helpers.ts'

function write(cfg: unknown): string {
  const p = join(tmp('relay-cfg-'), 'relay-bot.json')
  writeFileSync(p, JSON.stringify(cfg))
  return p
}
const base = { mothership: { url: 'http://127.0.0.1:18700', tokenFile: 'merge.token' }, role: 'merge' }
const mergeCfg = (testBranch: string, extra: object = {}) => ({ ...base, merge: { repos: { toy: { path: '/tmp/toy.git', testBranch } }, ...extra } })

describe('配置', () => {
  it('正常配置能读；默认 15 秒轮询', () => {
    const { config } = loadConfig(write(mergeCfg('dev-test')))
    expect(config.pollMs).toBe(15_000)
    expect(config.merge?.repos.toy?.testBranch).toBe('dev-test')
  })

  it.each(['main', 'master', 'release/1.0', 'prod', 'production', 'hotfix/x'])('测试分支写成 %s：直接拒绝', b => {
    expect(() => loadConfig(write(mergeCfg(b)))).toThrow(/正式分支/)
  })

  it('配置里额外加的正式分支也拒绝', () => {
    expect(() => loadConfig(write(mergeCfg('dev-test', { protectedBranches: ['dev-*'] })))).toThrow(/正式分支/)
  })

  it('role 对应的段缺失 / 环境名像正式环境：拒绝', () => {
    expect(() => loadConfig(write({ ...base, role: 'deploy' }))).toThrow(ConfigError)
    expect(() => loadConfig(write({ ...base, role: 'deploy', deploy: { repos: { toy: { env: 'production' } }, envs: { production: { command: ['true'] } } } }))).toThrow(/正式环境/)
    expect(() => loadConfig(write({ ...base, role: 'test', test: { repos: { toy: { env: 'prod' } }, envs: { prod: { baseUrl: 'http://example.com' } } } }))).toThrow(/正式环境/)
  })

  it('配置文件里不许写令牌', () => {
    expect(() => loadConfig(write({ ...mergeCfg('dev-test'), mothership: { url: 'http://127.0.0.1:1', token: 'mss_abcdef' } }))).toThrow(/不能写令牌/)
  })

  it('令牌：环境变量优先，其次文件；必须是 mss_ 服务令牌', () => {
    const p = write(mergeCfg('dev-test'))
    const { config, dir } = loadConfig(p)
    writeFileSync(join(dir, 'merge.token'), 'mss_from_file_value\n')
    expect(readToken(config, dir, {})).toBe('mss_from_file_value')
    expect(readToken(config, dir, { RELAY_BOT_TOKEN: 'mss_from_env_value' })).toBe('mss_from_env_value')
    expect(() => readToken(config, dir, { RELAY_BOT_TOKEN: 'mst_bot_token_value' })).toThrow(/服务令牌/)
    writeFileSync(join(dir, 'merge.token'), '')
    expect(() => readToken(config, dir, {})).toThrow(/没有令牌/)
  })

  it('CLI check：配置对 → 0；错 → 2；缺参数 → 1', async () => {
    const out: string[] = []
    const err: string[] = []
    const io = { out: (s: string) => void out.push(s), err: (s: string) => void err.push(s) }
    process.env.RELAY_BOT_TOKEN = 'mss_cli_token_value'
    try {
      expect(await runCli(['check', '--config', write(mergeCfg('dev-test'))], io)).toBe(0)
      expect(out.join()).toContain('role=merge')
      expect(await runCli(['check', '--config', write(mergeCfg('main'))], io)).toBe(2)
      expect(await runCli(['check'], io)).toBe(1)
      expect(await runCli(['help'], io)).toBe(0)
      expect(err.join()).not.toContain('mss_cli_token_value')
    } finally {
      delete process.env.RELAY_BOT_TOKEN
    }
  })
})
