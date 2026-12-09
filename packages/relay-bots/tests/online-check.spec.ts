import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { loadConfig } from '../src/config.ts'
import { onlineCheck } from '../src/online-check.ts'
import { ORG, REPO, TOKEN, startFakeYunxiao } from './fake-yunxiao.ts'
import type { FakeYunxiao } from './fake-yunxiao.ts'
import { tmp } from './helpers.ts'

let y: FakeYunxiao
let dir: string
beforeEach(async () => {
  y = await startFakeYunxiao()
  dir = tmp('relay-online-')
  writeFileSync(join(dir, 'cp.token'), `${TOKEN}\n`, { mode: 0o600 })
})
afterEach(() => y.close())

function cfg(role: 'merge' | 'deploy', branches?: Record<string, string>): { config: ReturnType<typeof loadConfig>['config']; dir: string } {
  const codeup = { baseUrl: y.url, organizationId: ORG, tokenFile: join(dir, 'cp.token') }
  const body =
    role === 'merge'
      ? { role, merge: { codeup, repos: { [REPO]: { testBranch: 'test' } } } }
      : { role, deploy: { codeup, repos: { [REPO]: { env: 'test-env' } }, envs: { 'test-env': { flow: { pipelineId: '777', ...(branches ? { branches } : {}) } } } } }
  const f = join(dir, `${role}.json`)
  writeFileSync(f, JSON.stringify({ mothership: { url: 'http://127.0.0.1:1' }, ...body }))
  return loadConfig(f)
}

describe('check --online（只读）', () => {
  it('合并：测试分支在、合并请求接口可读；全程只有 GET', async () => {
    y.branches.test = 'a'.repeat(40)
    const c = cfg('merge')
    const r = await onlineCheck(c.config, c.dir)
    expect(r.ok).toBe(true)
    expect(r.lines.join('\n')).toContain('测试分支 test 存在')
    expect(r.lines.join('\n')).toContain('合并请求接口可读')
    expect(y.requests.every(q => q.method === 'GET')).toBe(true)
  })

  it('合并：测试分支不存在 → 没过；令牌被拒（401）→ 没过并提示权限，不打印令牌', async () => {
    const c = cfg('merge')
    expect((await onlineCheck(c.config, c.dir)).lines.join('\n')).toContain('不存在')
    writeFileSync(join(dir, 'cp.token'), 'pt-wrong-token\n', { mode: 0o600 })
    const r = await onlineCheck(c.config, c.dir)
    expect(r.ok).toBe(false)
    expect(r.lines.join('\n')).toContain('令牌无效或权限不够')
    expect(r.lines.join('\n')).not.toContain('pt-wrong-token')
  })

  it('部署：读流水线最近一次运行的代码源；flow.branches 的地址对得上 / 对不上', async () => {
    const flow = `/oapi/v1/flow/organizations/${ORG}/pipelines/777`
    y.override.push(r => (r.method === 'GET' && r.path === `${flow}/runs` ? { body: [{ pipelineRunId: 31 }] } : r.method === 'GET' && r.path === `${flow}/runs/31` ? { body: { status: 'SUCCESS', sources: [{ data: { repo: 'https://codeup.example.invalid/org/app.git', branch: 'main' } }] } } : undefined))
    const good = cfg('deploy', { 'https://codeup.example.invalid/org/app.git': 'test' })
    const r1 = await onlineCheck(good.config, good.dir)
    expect(r1.ok).toBe(true)
    expect(r1.lines.join('\n')).toContain('默认分支 main')
    const bad = cfg('deploy', { 'https://codeup.example.invalid/org/other.git': 'test' })
    const r2 = await onlineCheck(bad.config, bad.dir)
    expect(r2.ok).toBe(false)
    expect(r2.lines.join('\n')).toContain('不在')
    expect(y.requests.every(q => q.method === 'GET')).toBe(true)
  })
})
