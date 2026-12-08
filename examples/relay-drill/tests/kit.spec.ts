import { execFile, spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { loadDrillConfig } from '../src/config.ts'
import { FIX_BOOK, applyFix } from '../src/fixes.ts'
import { git } from '../src/git.ts'
import { KIT, freePort } from './helpers.ts'
import { runSpec } from './fakes/spec-runner.ts'
import type { Spec } from './fakes/spec-runner.ts'

interface Out {
  code: number
  out: string
}
function sh(script: string, args: string[], env: Record<string, string> = {}): Promise<Out> {
  return new Promise(resolve => execFile('bash', [join(KIT, script), ...args], { env: { ...process.env, ...env }, maxBuffer: 5_000_000 }, (e, stdout, stderr) => resolve({ code: e ? (typeof e.code === 'number' ? e.code : 1) : 0, out: stdout + stderr })))
}

const roots: string[] = []
afterEach(async () => {
  for (const r of roots.splice(0)) await sh('teardown.sh', ['--root', r])
})

async function newRoot(): Promise<{ root: string; port: number }> {
  const port = await freePort()
  const r = await sh('setup.sh', ['--env-port', String(port)])
  expect(r.code).toBe(0)
  const root = /RELAY_DRILL_ROOT=(.+)/.exec(r.out)![1]!.trim()
  roots.push(root)
  return { root, port }
}

describe('setup.sh / teardown.sh', () => {
  it('builds the whole world inside one directory, with main and dev-test on the same commit', async () => {
    const { root } = await newRoot()
    const c = loadDrillConfig(root)
    expect(c.remote).toBe(join(root, 'remote.git'))
    expect(await git(c.remote, ['rev-parse', 'refs/heads/main'])).toBe(await git(c.remote, ['rev-parse', 'refs/heads/dev-test']))
    expect(await git(c.remote, ['show', 'main:relay-tests/TOY-2.json'])).toContain('TOY-2')
    expect(existsSync(join(root, 'inject'))).toBe(true)
  })

  it('refuses a non-empty --root and a teardown of a directory it did not make', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'relay-drill-test-'))
    await writeFile(join(dir, 'precious.txt'), 'keep me')
    expect((await sh('setup.sh', ['--root', dir])).code).toBe(2)
    const t = await sh('teardown.sh', ['--root', dir])
    expect(t.code).toBe(2)
    expect(t.out).toMatch(/marker/)
    expect(await readFile(join(dir, 'precious.txt'), 'utf8')).toBe('keep me')
    await rm(dir, { recursive: true })
  })

  it('teardown removes the root and stops the test environment', async () => {
    const { root, port } = await newRoot()
    expect((await sh('pipeline.sh', ['--root', root])).code).toBe(0)
    expect((await fetch(`http://127.0.0.1:${port}/healthz`)).status).toBe(200)
    expect((await sh('teardown.sh', ['--root', root])).code).toBe(0)
    expect(existsSync(root)).toBe(false)
    await expect(fetch(`http://127.0.0.1:${port}/healthz`)).rejects.toThrow()
    roots.pop()
  })
})

describe('pipeline.sh exit codes', () => {
  it('0: builds dev-test, serves it, and reports its sha on /version', async () => {
    const { root, port } = await newRoot()
    const r = await sh('pipeline.sh', ['--root', root])
    expect(r.code).toBe(0)
    const sha = await git(loadDrillConfig(root).remote, ['rev-parse', 'refs/heads/dev-test'])
    expect(await (await fetch(`http://127.0.0.1:${port}/version`)).json()).toEqual({ sha })
    expect(r.out).toContain(`DEPLOYED sha=${sha}`)
  })

  it('can deploy a given sha instead of the branch head', async () => {
    const { root, port } = await newRoot()
    const c = loadDrillConfig(root)
    const first = await git(c.remote, ['rev-parse', 'refs/heads/main'])
    await git(c.seedDir, ['commit', '-q', '--allow-empty', '-m', 'later'])
    await git(c.seedDir, ['push', '-q', 'origin', 'main:dev-test'])
    expect((await sh('pipeline.sh', ['--root', root, '--ref', first])).code).toBe(0)
    expect(await (await fetch(`http://127.0.0.1:${port}/version`)).json()).toEqual({ sha: first })
  })

  it('deploys RELAY_VERSION, not the branch head — even when the test branch moves on while it runs', async () => {
    const { root, port } = await newRoot()
    const c = loadDrillConfig(root)
    const wanted = await git(c.remote, ['rev-parse', 'refs/heads/dev-test'])
    await writeFile(join(c.injectDir, 'delay-sec'), '2')
    const running = sh('pipeline.sh', ['--root', root], { RELAY_VERSION: wanted })
    await new Promise(r => setTimeout(r, 700))
    await git(c.seedDir, ['commit', '-q', '--allow-empty', '-m', 'somebody else merged meanwhile'])
    await git(c.seedDir, ['push', '-q', 'origin', 'main:dev-test'])
    const later = await git(c.remote, ['rev-parse', 'refs/heads/dev-test'])
    expect(later).not.toBe(wanted)
    expect((await running).code).toBe(0)
    expect(await (await fetch(`http://127.0.0.1:${port}/version`)).json()).toEqual({ sha: wanted })
  })

  it('RELAY_VERSION wins over --ref; without either the test branch head is deployed', async () => {
    const { root, port } = await newRoot()
    const c = loadDrillConfig(root)
    const first = await git(c.remote, ['rev-parse', 'refs/heads/main'])
    await git(c.seedDir, ['commit', '-q', '--allow-empty', '-m', 'later'])
    await git(c.seedDir, ['push', '-q', 'origin', 'main:dev-test'])
    const head = await git(c.remote, ['rev-parse', 'refs/heads/dev-test'])
    expect((await sh('pipeline.sh', ['--root', root, '--ref', head], { RELAY_VERSION: first })).code).toBe(0)
    expect(await (await fetch(`http://127.0.0.1:${port}/version`)).json()).toEqual({ sha: first })
    expect((await sh('pipeline.sh', ['--root', root], { RELAY_VERSION: '' })).code).toBe(0)
    expect(await (await fetch(`http://127.0.0.1:${port}/version`)).json()).toEqual({ sha: head })
  })

  it('10: code that does not compile', async () => {
    const { root } = await newRoot()
    const c = loadDrillConfig(root)
    await writeFile(join(c.seedDir, 'server.js'), 'this is not javascript (')
    await git(c.seedDir, ['commit', '-q', '-am', 'break it'])
    await git(c.seedDir, ['push', '-q', 'origin', 'main:dev-test'])
    const r = await sh('pipeline.sh', ['--root', root])
    expect(r.code).toBe(10)
    expect(r.out).toMatch(/BUILD FAILED/)
  })

  it('20: injected environment failure, unknown ref, and a port that is already taken', async () => {
    const { root } = await newRoot()
    const c = loadDrillConfig(root)
    await writeFile(join(c.injectDir, 'infra-fail'), '')
    expect((await sh('pipeline.sh', ['--root', root])).code).toBe(20)
    await rm(join(c.injectDir, 'infra-fail'))
    expect((await sh('pipeline.sh', ['--root', root, '--ref', 'no-such-branch'])).code).toBe(20)

    const squatter: ChildProcess = spawn(process.execPath, ['-e', `require('http').createServer((q,r)=>r.end('{}')).listen(${c.envPort},'127.0.0.1')`], { stdio: 'ignore' })
    await new Promise(r => setTimeout(r, 400))
    try {
      expect((await sh('pipeline.sh', ['--root', root])).code).toBe(20)
    } finally {
      squatter.kill()
    }
  })

  it('30: two pipeline runs at the same time (the lock is the proof that deployments never overlap)', async () => {
    const { root } = await newRoot()
    const c = loadDrillConfig(root)
    await writeFile(join(c.injectDir, 'delay-sec'), '2')
    const [a, b] = await Promise.all([sh('pipeline.sh', ['--root', root]), new Promise<Out>(r => setTimeout(() => void sh('pipeline.sh', ['--root', root]).then(r), 600))])
    expect([a.code, b.code].sort()).toEqual([0, 30])
    const log = (await readFile(join(c.deployDir, 'history.log'), 'utf8')).trim().split('\n')
    expect(log.filter(l => l.startsWith('start')).length).toBe(2)
    expect(log.filter(l => l.startsWith('end') && l.endsWith(' 30')).length).toBe(1)
  })
})

describe('the toy app and its test specs', () => {
  async function serve(patch?: (dir: string) => Promise<void>): Promise<{ base: string; stop: () => Promise<void> }> {
    const dir = await mkdtemp(join(tmpdir(), 'toy-copy-'))
    await cp(join(KIT, 'toy-app'), dir, { recursive: true })
    await patch?.(dir)
    const port = await freePort()
    const child = spawn(process.execPath, ['server.js'], { cwd: dir, env: { ...process.env, PORT: String(port) }, stdio: 'ignore' })
    for (let i = 0; i < 50; i++) {
      if (await fetch(`http://127.0.0.1:${port}/healthz`).then(r => r.ok, () => false)) break
      await new Promise(r => setTimeout(r, 100))
    }
    return { base: `http://127.0.0.1:${port}`, stop: async () => void child.kill() }
  }
  const spec = async (name: string): Promise<Spec> => JSON.parse(await readFile(join(KIT, 'toy-app', 'relay-tests', `${name}.json`), 'utf8')) as Spec
  const fix = (bug: string) => async (dir: string) => {
    const f = FIX_BOOK[bug]!
    const path = join(dir, f.file)
    await writeFile(path, applyFix(await readFile(path, 'utf8'), f, 'right', '').text)
  }
  const failing = (r: Array<{ name: string; ok: boolean }>) => r.filter(s => !s.ok).map(s => s.name)

  it('with both bugs in: smoke passes, TOY-1 fails on the range checks only, TOY-2 fails on the list only', async () => {
    const app = await serve()
    try {
      expect(failing(await runSpec(await spec('_smoke'), app.base))).toEqual([])
      expect(failing(await runSpec(await spec('TOY-1'), app.base))).toEqual(['reading 150 is rejected', 'reading -5 is rejected'])
      expect(failing(await runSpec(await spec('TOY-2'), app.base))).toEqual(['save a reading and see it in the list'])
    } finally {
      await app.stop()
    }
  })

  it('fixing TOY-1 makes only the TOY-1 spec pass; fixing TOY-2 makes only the TOY-2 spec pass', async () => {
    const one = await serve(fix('TOY-1'))
    const two = await serve(fix('TOY-2'))
    try {
      expect(failing(await runSpec(await spec('TOY-1'), one.base))).toEqual([])
      expect(failing(await runSpec(await spec('TOY-2'), one.base)).length).toBe(1)
      expect(failing(await runSpec(await spec('TOY-2'), two.base))).toEqual([])
      expect(failing(await runSpec(await spec('TOY-1'), two.base)).length).toBe(2)
    } finally {
      await one.stop()
      await two.stop()
    }
  })

  it('a spec file exists for each planted bug and every placeholder-free step has a name', async () => {
    for (const bug of Object.keys(FIX_BOOK)) {
      const s = await spec(bug)
      expect(s.steps.length).toBeGreaterThan(0)
      for (const step of s.steps) expect(step.name).toBeTruthy()
    }
  })
})
