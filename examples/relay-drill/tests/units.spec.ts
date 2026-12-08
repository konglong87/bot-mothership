import { describe, expect, it } from 'vitest'
import { FIX_BOOK, FixError, applyFix } from '../src/fixes.ts'
import { formatRef, parseRef, sameSha } from '../src/contracts.ts'
import { describeReason } from '../src/dev-bot.ts'
import { renderReport } from '../src/report.ts'
import { Reviewer } from '../src/reviewer.ts'
import { ServiceClient } from '../src/mothership.ts'
import type { Handoff } from '../src/mothership.ts'
import { Participant } from '../src/participant.ts'
import { FAKE_TOKENS, FakeMothership, reviewProblem } from './fakes/fake-mothership.ts'

const code = "function f() {\n  if (a) return 1\n  msg.textContent = 'x'\n}\n"
const fix = { bug: 'T', file: 'f.js', search: "  msg.textContent = 'x'", replace: "  msg.textContent = 'x'\n  done()", title: 't' }

describe('fix book', () => {
  it('right: replaces the buggy line once, and is idempotent', () => {
    const once = applyFix(code, fix, 'right', '')
    expect(once.changed).toBe(true)
    expect(once.text).toContain('  done()')
    expect(applyFix(once.text, fix, 'right', '').changed).toBe(false)
  })

  it('wrong: only adds a comment line above (with the same indent), the buggy line stays', () => {
    const r = applyFix(code, fix, 'wrong', 'attempt 1')
    expect(r.text).toContain("// attempt 1\n  msg.textContent = 'x'")
    expect(r.text).toContain(fix.search)
    // a wrong attempt followed by the right one still works
    expect(applyFix(r.text, fix, 'right', '').text).toContain('done()')
  })

  it('refuses code it does not know, or finds twice', () => {
    expect(() => applyFix('nothing', fix, 'right', '')).toThrow(FixError)
    expect(() => applyFix(code + code, fix, 'right', '')).toThrow(/twice/)
  })

  it('has an entry for TOY-1 and TOY-2 whose search text is really in the toy app', async () => {
    const { readFile } = await import('node:fs/promises')
    for (const f of Object.values(FIX_BOOK)) expect(await readFile(new URL(`../toy-app/${f.file}`, import.meta.url), 'utf8')).toContain(f.search)
  })
})

describe('contracts', () => {
  it('parses and formats artifact refs, including work items with dots', () => {
    expect(parseRef('TOY-1.a.k3f9/review@v2')).toEqual({ workItem: 'TOY-1.a.k3f9', type: 'review', version: 2 })
    expect(formatRef('TOY-1', 'mr', 3)).toBe('TOY-1/mr@v3')
    expect(parseRef('nonsense')).toBeUndefined()
  })
  it('compares short and long shas by prefix', () => {
    expect(sameSha('abcdef1', 'abcdef1234')).toBe(true)
    expect(sameSha('abcdef1', 'abcdef2234')).toBe(false)
    expect(sameSha('abc', 'abc')).toBe(false)
  })
  it('turns the artifact that sent the work back into a readable reason', () => {
    expect(describeReason('review', { verdict: 'changes', findings: [{ text: 'fix the check' }] })).toContain('fix the check')
    expect(describeReason('test', { verdict: 'fail', steps: [{ name: 'save', ok: false, detail: 'list stale' }, { name: 'smoke', ok: true }] })).toBe('test fail: save (list stale)')
    expect(describeReason('merge', { verdict: 'conflict', reason: 'server.js' })).toContain('server.js')
  })
})

describe('review format (the existing ReviewContentSchema of the mothership)', () => {
  const good = { mr: '!101', sourceSha: 'abcdef1', verdict: 'changes', findings: [{ level: 'must', text: 'fix it' }], summary: 's' }
  it('accepts the existing format and a matching ref', () => {
    expect(reviewProblem(good, undefined)).toBeUndefined()
    expect(reviewProblem(good, { repo: 'toy-app', mrId: '101', sourceSha: 'ABCDEF1' })).toBeUndefined()
  })
  it('refuses the old {sha, items} shape, a bad level, and a ref that disagrees with the content', () => {
    expect(reviewProblem({ mr: '!101', sha: 'abcdef1', verdict: 'pass', items: [], summary: 's' }, undefined)).toMatch(/sourceSha/)
    expect(reviewProblem({ ...good, findings: [{ level: 'info', text: 'x' }] }, undefined)).toMatch(/level/)
    expect(reviewProblem(good, { repo: 'toy-app', mrId: '!102', sourceSha: 'abcdef1' })).toMatch(/does not match/)
  })
  it('what the scripted reviewer produces passes that check (pass, changes and human)', async () => {
    const r = new Reviewer({ client: new ServiceClient('http://127.0.0.1:1', 'x') })
    const handle = (r as unknown as { handle(h: Handoff): Promise<{ content: Record<string, unknown>; ref: unknown }> }).handle.bind(r)
    const client = (r as unknown as { o: { client: ServiceClient } }).o.client
    client.getArtifact = (async () => ({ ref: 'W/mr@v1', content: { mr: '!101', sha: 'abcdef12', repo: 'toy-app' } })) as typeof client.getArtifact
    for (const verdicts of [['pass'], ['changes'], ['human']] as const) {
      r.reset()
      r.script([...verdicts])
      const out = await handle({ id: 'H', project: 'toy', workItem: 'W', round: 1, state: 'in_progress', assignee: { kind: 'service', id: 'x' }, artifactRefs: ['W/mr@v1'], history: [], createdAt: '', updatedAt: '' })
      expect(reviewProblem(out.content, out.ref)).toBeUndefined()
      expect(out.content.verdict).toBe(verdicts[0])
    }
  })
})

describe('participant and reviewer on the service channel', () => {
  async function setup() {
    const ms = new FakeMothership()
    const url = await ms.start()
    return { ms, url }
  }
  const handoffOf = async (ms: FakeMothership, wi: string): Promise<Handoff> => ms.handoffs.find(h => h.workItem === wi)!

  it('a handler that throws fails the handoff with the reason; it is not retried', async () => {
    const { ms, url } = await setup()
    try {
      await new ServiceClient(url, FAKE_TOKENS.dev).putArtifact({ project: 'toy', workItem: 'W-1', type: 'plan', content: { x: 1 } })
      await fetch(`${url}/admin/v1/artifacts/W-1/plan/1/confirm`, { method: 'POST', headers: { authorization: 'Bearer msa_fake', 'content-type': 'application/json' }, body: '{}' })
      const p = new Participant({ role: 'dev', client: new ServiceClient(url, FAKE_TOKENS.dev), handle: async () => Promise.reject(new Error('boom')) })
      expect(await p.tick()).toBe(true)
      expect(await p.tick()).toBe(false)
      const h = await handoffOf(ms, 'W-1')
      expect(h.state).toBe('failed')
      expect(h.history.at(-1)!.reason).toBe('boom')
    } finally {
      await ms.stop()
    }
  })

  it('a paused participant does not claim anything; resume brings it back', async () => {
    const { ms, url } = await setup()
    try {
      await new ServiceClient(url, FAKE_TOKENS.dev).putArtifact({ project: 'toy', workItem: 'W-2', type: 'plan', content: {} })
      await fetch(`${url}/admin/v1/artifacts/W-2/plan/1/confirm`, { method: 'POST', headers: { authorization: 'Bearer msa_fake', 'content-type': 'application/json' }, body: '{}' })
      const p = new Participant({ role: 'dev', client: new ServiceClient(url, FAKE_TOKENS.dev), handle: async () => ({ type: 'doc', content: {} }) })
      p.pause()
      expect(await p.tick()).toBe(false)
      p.resume()
      expect(await p.tick()).toBe(true)
    } finally {
      await ms.stop()
    }
  })

  it('the reviewer follows its script per work item and repeats the last verdict', () => {
    const r = new Reviewer({ client: new ServiceClient('http://127.0.0.1:1', 'x') })
    r.script(['changes', 'pass'], 'W-1')
    const next = (wi: string) => (r as unknown as { next(w: string): string }).next(wi)
    expect([next('W-1'), next('W-1'), next('W-1')]).toEqual(['changes', 'pass', 'pass'])
    expect(next('W-9')).toBe('pass')
    r.reset()
    expect(next('W-1')).toBe('pass')
    expect(() => r.script([])).toThrow()
  })
})

describe('report', () => {
  it('lists every scenario with its result, steps, warnings and timeline', () => {
    const md = renderReport(
      [
        { id: 'A', title: 'Forward', status: 'pass', ms: 3000, steps: [{ name: 'open', ok: true, ms: 10 }], warnings: ['no screenshot'], timeline: [{ at: '2026-12-07T10:00:00.000Z', who: 'human', text: 'opened' }], workItems: ['TOY-1.A.x'] },
        { id: 'B', title: 'Back | again', status: 'fail', ms: 1000, steps: [{ name: 'wait', ok: false, ms: 5, error: 'timed out' }], warnings: [], timeline: [], workItems: [], error: 'timed out' }
      ],
      { mothershipUrl: 'http://127.0.0.1:1', repo: 'toy-app', testBranch: 'dev-test', envUrl: 'http://127.0.0.1:2', startedAt: 'now', tag: 'x' }
    )
    expect(md).toContain('1/2 通过 passed')
    expect(md).toContain('| A. Forward | ✅ 通过 pass | 3.0s |')
    expect(md).toContain('❌ 失败 FAIL')
    expect(md).toContain('Back \\| again')
    expect(md).toContain('⚠️ no screenshot')
    expect(md).toContain('opened')
  })
})
