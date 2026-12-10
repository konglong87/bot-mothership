import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { runCli } from '../src/cli.ts'

/** 0.7.3：命令行的协作层绕过母舰运行时（派单看静态配置、没有事件和后台设置），写接力产物默认拒绝，明知故犯加 --local。 */
const REPO = 'group/app'
const SHA = 'ca00eeedee84c06fda440d8ec17985c1cb119cc9'
afterEach(() => vi.restoreAllMocks())

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'cli-guard-'))
  const cfg = join(dir, 'c.json')
  writeFileSync(cfg, JSON.stringify({ root: join(dir, 'artifacts'), auditPath: join(dir, 'audit.jsonl'), relay: { repos: { [REPO]: { enabled: true } } }, services: { review: ['sbx-review'] } }))
  writeFileSync(join(dir, 'body.txt'), 'body')
  const run = async (...args: string[]) => {
    const out: string[] = []
    vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => void out.push(a.join(' ')))
    const code = await runCli([...args, '--config', cfg, '--by', 'ops'], l => out.push(l))
    vi.restoreAllMocks()
    return { code, text: out.join('\n') }
  }
  const put = (type: string, item: string, ...extra: string[]) => run('artifact', 'put', '--project', 'p', '--work-item', item, '--type', type, '--file', join(dir, 'body.txt'), ...extra)
  return { dir, run, put }
}

describe('命令行写接力产物', () => {
  it('mr / review / merge / deploy / test 默认拒绝，说明为什么、怎么办；什么都没写', async () => {
    const { run, put } = setup()
    for (const type of ['mr', 'review', 'merge', 'deploy', 'test']) {
      const r = await put(type, 'W-1', ...(type === 'mr' ? ['--mr-repo', REPO, '--mr-id', 'm1', '--mr-sha', SHA] : []))
      expect(r.code, type).not.toBe(0)
      expect(r.text).toContain('USE_REST')
      expect(r.text).toContain('REST')
    }
    expect((await run('artifact', 'list')).text).not.toContain('W-1')
  })

  it('--local 明知故犯：照常写（按静态配置派单）', async () => {
    const { run, put } = setup()
    const r = await put('mr', 'W-2', '--mr-repo', REPO, '--mr-id', 'm1', '--mr-sha', SHA, '--local')
    expect(r.code).toBe(0)
    expect((await run('artifact', 'list')).text).toContain('W-2')
  })

  it('不触发接力的写法不受影响：没有 repo 的 plan、没开接力的仓库的 plan', async () => {
    const { put } = setup()
    expect((await put('plan', 'W-3')).code).toBe(0)
    expect((await put('plan', 'W-4', '--repo', 'other/repo')).code).toBe(0)
  })

  it('写 / 确认开了接力的仓库的 plan：默认拒绝，--local 放行', async () => {
    const { run, put } = setup()
    expect((await put('plan', 'W-5', '--repo', REPO)).code).not.toBe(0)
    expect((await put('plan', 'W-5', '--repo', REPO, '--local')).code).toBe(0)
    const refused = await run('artifact', 'confirm', 'W-5/plan@v1', '--by', 'ops')
    expect(refused.code).not.toBe(0)
    expect(refused.text).toContain('USE_REST')
    expect((await run('artifact', 'confirm', 'W-5/plan@v1', '--by', 'ops', '--local')).code).toBe(0)
  })
})
