import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { afterEach } from 'vitest'
import { ConfigSchema } from '../src/collab/config.ts'
import { startMothership } from '../src/server.ts'
import type { Mothership, MothershipOptions } from '../src/server.ts'
import type { BotRole, Trust } from '../src/model.ts'

export interface Rig {
  m: Mothership
  url: string
  dir: string
  /** 可控的时钟：改 clock.ms 就能快进（令牌过期、租约到期、问询到期都靠它）。 */
  clock: { ms: number }
  tokens: Map<string, string>
  repo?: { repo: string; sha: string; git: (...args: string[]) => string }
  add: (id: string, role: BotRole, trust?: Trust, owner?: string) => Promise<string>
}

const rigs: Rig[] = []
const clients: Client[] = []

afterEach(async () => {
  while (clients.length) await clients.pop()!.close().catch(() => {})
  while (rigs.length) {
    const rig = rigs.pop()!
    await rig.m.close().catch(() => {})
    rmSync(rig.dir, { recursive: true, force: true })
  }
})

const git = (repo: string, ...args: string[]) =>
  execFileSync('git', ['-C', repo, '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], {
    encoding: 'utf8',
    env: { ...process.env, GIT_AUTHOR_NAME: 'tester', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 'tester', GIT_COMMITTER_EMAIL: 't@t' }
  }).trim()

/** 本地测试仓库：main 上一个提交，mr/<mrId> 分支上再一个。 */
export function makeRepo(dir: string, mrId = 'mr-1'): { repo: string; sha: string; git: (...args: string[]) => string } {
  const repo = join(dir, 'repo')
  execFileSync('mkdir', ['-p', repo])
  git(repo, 'init', '-q', '-b', 'main')
  writeFileSync(join(repo, 'README.md'), 'hello\n')
  git(repo, 'add', '.')
  git(repo, 'commit', '-q', '-m', 'init')
  git(repo, 'checkout', '-q', '-b', `mr/${mrId}`)
  writeFileSync(join(repo, 'feature.txt'), 'feature\n')
  git(repo, 'add', '.')
  git(repo, 'commit', '-q', '-m', 'feature')
  const sha = git(repo, 'rev-parse', 'HEAD')
  git(repo, 'checkout', '-q', 'main')
  return { repo, sha, git: (...args) => git(repo, ...args) }
}

export async function startRig(over: Partial<MothershipOptions> & { withRepo?: boolean; config?: Record<string, unknown> } = {}): Promise<Rig> {
  const dir = mkdtempSync(join(tmpdir(), 'mothership-test-'))
  const clock = { ms: Date.parse('2026-12-01T00:00:00.000Z') }
  const repo = over.withRepo ? makeRepo(dir) : undefined
  const parsed = ConfigSchema.parse({ root: join(dir, 'artifacts'), owners: { 'REQ-M001': 'lilei' }, mergers: ['lilei'], defaultPerson: 'lead', ...(repo ? { repoPath: repo.repo } : {}), ...over.config })
  const m = await startMothership({
    dbPath: join(dir, 'mothership.db'),
    collab: { ...parsed, auditPath: join(dir, 'audit.jsonl') },
    now: () => new Date(clock.ms),
    scanIntervalMs: 20,
    sweepIntervalMs: 20,
    ...over
  })
  const tokens = new Map<string, string>()
  const rig: Rig = {
    m,
    url: m.url,
    dir,
    clock,
    tokens,
    ...(repo ? { repo } : {}),
    add: async (id, role, trust = 'local', owner = 'lilei') => {
      const { token } = await m.registry.register({ id, owner, role, trust })
      tokens.set(id, token)
      return token
    }
  }
  rigs.push(rig)
  return rig
}

export interface Connected {
  client: Client
  /** 调工具并解析 JSON 结果；错误（工具返回 isError，或协议层报错）都折成 { isError: true, data: { code, message } }。 */
  call: (name: string, args?: Record<string, unknown>) => Promise<{ isError: boolean; data: any }>
}

export async function connect(rig: Rig, token: string, clientName = 'test-client', extraHeaders: Record<string, string> = {}): Promise<Connected> {
  const client = new Client({ name: clientName, version: '1.2.3' })
  const transport = new StreamableHTTPClientTransport(new URL(`${rig.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}`, ...extraHeaders } } })
  await client.connect(transport)
  clients.push(client)
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    try {
      const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: Array<{ text: string }> }
      const raw = r.content[0]!.text
      let data: any
      try {
        data = JSON.parse(raw)
      } catch {
        data = { code: 'TEXT', message: raw } // 协议层的错误（例如 Tool not found）不是 JSON
      }
      return { isError: !!r.isError, data }
    } catch (error) {
      return { isError: true, data: { code: 'PROTOCOL_ERROR', message: (error as Error).message } }
    }
  }
  return { client, call }
}

export const bots = async (rig: Rig, specs: Array<[string, BotRole, Trust?, string?]>): Promise<Record<string, Connected>> => {
  const out: Record<string, Connected> = {}
  for (const [id, role, trust, owner] of specs) out[id] = await connect(rig, await rig.add(id, role, trust, owner), `${id}-client`)
  return out
}

export const reviewJson = (over: Record<string, unknown> = {}): string => JSON.stringify({ mr: 'mr-1', sourceSha: 'abcdef1234567', verdict: 'pass', findings: [], summary: 'ok', ...over })

export interface ApiResult {
  status: number
  body: any
  headers: Headers
}

/** 直接打 REST 接口（不经过 MCP）。token 不给就不带 Authorization。 */
export async function api(rig: Rig, method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, opts: { token?: string; body?: unknown; rawBody?: string; headers?: Record<string, string> } = {}): Promise<ApiResult> {
  const res = await fetch(`${rig.url}${path}`, {
    method,
    headers: { ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}), ...(opts.body !== undefined || opts.rawBody !== undefined ? { 'content-type': 'application/json' } : {}), ...opts.headers },
    ...(opts.rawBody !== undefined ? { body: opts.rawBody } : opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {})
  })
  const raw = await res.text()
  let body: any
  try {
    body = JSON.parse(raw)
  } catch {
    body = raw
  }
  return { status: res.status, body, headers: res.headers }
}
