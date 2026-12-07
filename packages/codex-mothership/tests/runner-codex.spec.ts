import { describe, expect, it } from 'vitest'
import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { createCodexAdapter } from '../src/runner-codex.ts'
import type { AppServerProcess } from '../src/runner-codex.ts'
import type { RunTask, RunnerAdapter } from '../src/runner-types.ts'
import { at, tmp } from './helpers/tmp.ts'

const FAKE = fileURLToPath(new URL('./helpers/fake-app-server.mjs', import.meta.url))

interface Harness {
  adapter: RunnerAdapter
  spawned: Array<{ bin: string; args: string[]; cwd: string }>
  received(): Array<Record<string, any>>
}

function harness(scenario: string, extra: Partial<Parameters<typeof createCodexAdapter>[0]> = {}): Harness {
  const logFile = at(tmp(), 'received.jsonl')
  const spawned: Harness['spawned'] = []
  const adapter = createCodexAdapter({
    bin: '/fake/codex',
    rpcTimeoutMs: 5000,
    spawn: (bin, args, opts) => {
      spawned.push({ bin, args, cwd: opts.cwd })
      return spawn(process.execPath, [FAKE], { cwd: opts.cwd, env: { ...process.env, FAKE_SCENARIO: scenario, FAKE_LOG: logFile }, stdio: ['pipe', 'pipe', 'pipe'] }) as unknown as AppServerProcess
    },
    ...extra
  })
  const received = () => (existsSync(logFile) ? readFileSync(logFile, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : [])
  return { adapter, spawned, received }
}

const task = (over: Partial<RunTask> = {}): RunTask => ({ prompt: '处理母舰收件箱', cwd: tmp(), timeoutMs: 20_000, allowWrites: false, signal: new AbortController().signal, log: () => {}, ...over })
const methods = (h: Harness) => h.received().filter(m => m.method).map(m => m.method)

describe('createCodexAdapter.run', () => {
  it('runs one turn read-only and returns the thread id and the final answer', async () => {
    const h = harness('ok')
    const t = task()
    const r = await h.adapter.run(t)
    expect(r).toEqual({ status: 'done', sessionId: 'thr_1', summary: '已回复张三，交接完成。' })
    expect(h.spawned[0]).toMatchObject({ bin: '/fake/codex', args: ['app-server'] })
    const msgs = h.received()
    expect(methods(h).slice(0, 4)).toEqual(['initialize', 'initialized', 'thread/start', 'thread/name/set'])
    expect(msgs[0]!.params.clientInfo).toMatchObject({ name: 'mothership_runner' })
    const start = msgs.find(m => m.method === 'thread/start')!
    expect(start.params).toMatchObject({ cwd: expect.stringContaining('cxm-'), approvalPolicy: 'on-request', sandbox: 'read-only' })
    const turn = msgs.find(m => m.method === 'turn/start')!
    expect(turn.params).toMatchObject({ threadId: 'thr_1', input: [{ type: 'text', text: '处理母舰收件箱' }], approvalPolicy: 'on-request', sandboxPolicy: { type: 'readOnly', networkAccess: false } })
  })

  it('never asks for danger-full-access, never turns approvals off and never accepts anything', async () => {
    for (const scenario of ['ok', 'approval-command', 'approval-mcp']) {
      const h = harness(scenario)
      await h.adapter.run(task({ allowWrites: scenario === 'ok' }))
      const wire = JSON.stringify(h.received())
      expect(wire).not.toMatch(/danger|dangerFullAccess|"approvalPolicy":"never"|"accept"|acceptForSession|"approved"|"allow"/i)
    }
  })

  it('allowWrites opens workspace-write with only the working directory writable', async () => {
    const h = harness('ok')
    const t = task({ allowWrites: true })
    expect((await h.adapter.run(t)).status).toBe('done')
    const msgs = h.received()
    expect(msgs.find(m => m.method === 'thread/start')!.params.sandbox).toBe('workspace-write')
    const policy = msgs.find(m => m.method === 'turn/start')!.params.sandboxPolicy
    expect(policy).toMatchObject({ type: 'workspaceWrite', writableRoots: [t.cwd], networkAccess: false, excludeSlashTmp: true, excludeTmpdirEnvVar: true })
  })

  it('refuses to open writes on the filesystem root or the home directory', async () => {
    const h = harness('ok')
    for (const cwd of ['/', homedir()]) {
      const r = await h.adapter.run(task({ cwd, allowWrites: true }))
      expect(r.status).toBe('failed')
      expect(r.summary).toContain('拒绝')
    }
    expect(h.spawned).toHaveLength(0)
  })

  it('resumes the same thread for a follow-up message', async () => {
    const h = harness('ok')
    const r = await h.adapter.run(task({ resumeId: 'thr_old' }))
    expect(r).toMatchObject({ status: 'done', sessionId: 'thr_old' })
    expect(methods(h)).not.toContain('thread/start')
    expect(h.received().find(m => m.method === 'thread/resume')!.params).toMatchObject({ threadId: 'thr_old', approvalPolicy: 'on-request', sandbox: 'read-only' })
    expect(h.received().find(m => m.method === 'turn/start')!.params.threadId).toBe('thr_old')
  })

  it('returns waiting_approval, refuses the command and interrupts the turn', async () => {
    const h = harness('approval-command')
    const r = await h.adapter.run(task())
    expect(r.status).toBe('waiting_approval')
    expect(r.sessionId).toBe('thr_1')
    expect(r.summary).toContain('rm -rf build')
    const msgs = h.received()
    expect(msgs.find(m => m.id === 'srv1')).toMatchObject({ result: { decision: 'cancel' } })
    expect(methods(h)).toContain('turn/interrupt')
  })

  it('treats an MCP approval prompt the same way', async () => {
    const h = harness('approval-mcp')
    const r = await h.adapter.run(task())
    expect(r.status).toBe('waiting_approval')
    expect(h.received().find(m => m.id === 'srv2')).toMatchObject({ result: { action: 'decline', content: null } })
  })

  it('reports a failed turn with its error message', async () => {
    const r = await harness('failed').adapter.run(task())
    expect(r).toEqual({ status: 'failed', sessionId: 'thr_1', summary: 'usage limit exceeded' })
  })

  it('reports JSON-RPC errors from thread/start and thread/resume', async () => {
    expect(await harness('start-error').adapter.run(task())).toMatchObject({ status: 'failed', summary: 'bad cwd' })
    const r = await harness('resume-error').adapter.run(task({ resumeId: 'thr_x' }))
    expect(r).toMatchObject({ status: 'failed', summary: 'modelProviderMismatch' })
    expect(r.sessionId).toBeUndefined()
  })

  it('reports an app-server that dies, with the end of its stderr', async () => {
    const r = await harness('crash').adapter.run(task())
    expect(r.status).toBe('failed')
    expect(r.summary).toContain('boom: cannot read auth')
  })

  it('times out, interrupts the turn and still returns the thread id', async () => {
    const h = harness('hang')
    const t0 = Date.now()
    const r = await h.adapter.run(task({ timeoutMs: 300 }))
    expect(r.status).toBe('timeout')
    expect(r.sessionId).toBe('thr_1')
    expect(methods(h)).toContain('turn/interrupt')
    expect(Date.now() - t0).toBeLessThan(5000)
  })

  it('stops when the runner aborts', async () => {
    const abort = new AbortController()
    const h = harness('hang')
    const p = h.adapter.run(task({ signal: abort.signal }))
    setTimeout(() => abort.abort(), 300)
    expect(await p).toMatchObject({ status: 'failed', summary: '已取消' })
    expect(methods(h)).toContain('turn/interrupt')
  })

  it('does not put the prompt into the log', async () => {
    const logged: Array<Record<string, unknown>> = []
    await harness('approval-command').adapter.run(task({ prompt: 'SECRET-PROMPT-TEXT', log: e => logged.push(e) }))
    expect(JSON.stringify(logged)).not.toContain('SECRET-PROMPT-TEXT')
  })
})

describe('createCodexAdapter.available', () => {
  it('is false when there is no codex', async () => {
    const a = createCodexAdapter({ env: { PATH: '' }, spawn: () => { throw new Error('should not spawn') } })
    const r = await a.available()
    // 本机有桌面端时 findCodexBinary 会找到它；这里用一个明确不存在的覆盖值
    expect(typeof r.ok).toBe('boolean')
    const none = createCodexAdapter({ env: { MOTHERSHIP_CODEX_BIN: '/nonexistent/codex', PATH: '' } })
    expect(await none.available()).toMatchObject({ ok: false, reason: expect.stringContaining('找不到 Codex') })
  })

  it('is false when the binary cannot run, true when it reports a version', async () => {
    expect(await createCodexAdapter({ bin: '/x/codex', runVersion: async () => null }).available()).toMatchObject({ ok: false, reason: expect.stringContaining('跑不起来') })
    expect(await createCodexAdapter({ bin: '/x/codex', runVersion: async () => 'codex-cli 0.171.0-alpha.13.2' }).available()).toEqual({ ok: true })
    const odd = await createCodexAdapter({ bin: '/x/codex', runVersion: async () => 'codex-cli 0.116.0' }).available()
    expect(odd.ok).toBe(true)
    expect(odd.reason).toContain('不在核实过的范围')
  })

  it('has kind codex', () => {
    expect(createCodexAdapter({ bin: '/x' }).kind).toBe('codex')
  })
})
