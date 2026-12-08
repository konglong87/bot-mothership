import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

/** 假的云效开放接口（Codeup 代码管理 + Flow 流水线），只实现适配器用到的几个端点。路径形状照官方文档。 */
export const ORG = 'org123'
export const REPO = 'Server/toy'
export const PROJECT_ID = 4242
export const TOKEN = 'pt-fake-token-0123456789'

export interface Req {
  method: string
  path: string
  query: URLSearchParams
  token: string | undefined
  body: any
}
export interface Reply {
  status?: number
  body?: unknown
  /** 原样当响应体（不再 JSON 序列化）。 */
  raw?: string
  /** 延迟多久才回（测超时）。 */
  delayMs?: number
}

export interface MrState {
  localId: number
  status: 'TO_BE_MERGED' | 'MERGED' | 'CLOSED'
  sourceBranch: string
  targetBranch: string
  sourceProjectId: number
  targetProjectId: number
  title: string
  mergedRevision?: string
  /** 被 GET 几次之后才给出冲突检测结果。 */
  checking: number
}

export interface FakeYunxiao {
  url: string
  requests: Req[]
  /** 仓库分支 → 头。 */
  branches: Record<string, string>
  mrs: Map<number, MrState>
  /** 有冲突：冲突检测给 HAS_CONFLICT。 */
  conflict: boolean
  /** 新建合并请求后，冲突检测要被问几次才出结果（0 = 马上有）。 */
  checkingPolls: number
  /** 新建合并请求时的 ahead 值（默认 2）。 */
  ahead: number
  /** 合并后产生的合并提交号。 */
  mergeSha: string
  /** 对匹配的请求（如 `POST /merge`、`GET /branches`）直接返回指定响应；返回 undefined 走默认。 */
  override: Array<(r: Req) => Reply | undefined>
  /** Flow：每次轮询运行状态时调用（n 从 1 开始），返回运行详情。 */
  runState: (n: number) => Record<string, unknown>
  /** Flow：日志内容。 */
  jobLog: string
  runIdCounter: number
  runPolls: Record<string, number>
  stopped: string[]
  close(): Promise<void>
}

const send = (res: ServerResponse, r: Reply): void => {
  res.statusCode = r.status ?? 200
  res.setHeader('content-type', 'application/json')
  res.end(r.raw ?? (r.body === undefined ? '' : JSON.stringify(r.body)))
}

export async function startFakeYunxiao(): Promise<FakeYunxiao> {
  const f: FakeYunxiao = {
    url: '',
    requests: [],
    branches: {},
    mrs: new Map(),
    conflict: false,
    checkingPolls: 0,
    ahead: 2,
    mergeSha: 'c0ffee0123456789c0ffee0123456789c0ffee01',
    override: [],
    runState: () => ({ status: 'SUCCESS' }),
    jobLog: '',
    runIdCounter: 100,
    runPolls: {},
    stopped: [],
    close: () => new Promise<void>(r => server.close(() => r()))
  }
  let nextMr = 1

  const mrJson = (m: MrState): Record<string, unknown> => ({
    localId: m.localId,
    status: m.status,
    sourceBranch: m.sourceBranch,
    targetBranch: m.targetBranch,
    sourceProjectId: m.sourceProjectId,
    targetProjectId: m.targetProjectId,
    title: m.title,
    ahead: f.ahead,
    webUrl: `https://codeup.example.invalid/${REPO}/change/${m.localId}`,
    allRequirementsPass: true,
    ...(m.mergedRevision ? { mergedRevision: m.mergedRevision } : {}),
    ...(m.checking > 0 ? { conflictCheckStatus: 'CHECKING' } : { conflictCheckStatus: f.conflict ? 'HAS_CONFLICT' : 'NO_CONFLICT' })
  })

  const route = (r: Req): Reply => {
    const p = r.path
    const code = `/oapi/v1/codeup/organizations/${ORG}`
    const repo = `${code}/repositories/${encodeURIComponent(`${ORG}/${REPO}`)}`
    const flow = `/oapi/v1/flow/organizations/${ORG}/pipelines/777`
    if (r.method === 'GET' && p === repo) return { body: { id: PROJECT_ID, pathWithNamespace: REPO } }
    let m = /^\/branches\/(.+)$/.exec(p.slice(repo.length))
    if (r.method === 'GET' && p.startsWith(repo) && m) {
      const sha = f.branches[decodeURIComponent(m[1]!)]
      return sha ? { body: { commit: { id: sha }, name: decodeURIComponent(m[1]!) } } : { status: 404, body: { errorCode: 'BranchNotFound', errorMessage: 'branch not found' } }
    }
    if (r.method === 'GET' && p === `${code}/changeRequests`) return { body: [...f.mrs.values()].filter(x => x.status === 'TO_BE_MERGED').map(mrJson) }
    if (r.method === 'POST' && p === `${repo}/changeRequests`) {
      const m2: MrState = { localId: nextMr++, status: 'TO_BE_MERGED', sourceBranch: r.body.sourceBranch, targetBranch: r.body.targetBranch, sourceProjectId: r.body.sourceProjectId, targetProjectId: r.body.targetProjectId, title: r.body.title, checking: f.checkingPolls }
      f.mrs.set(m2.localId, m2)
      return { body: mrJson(m2) }
    }
    m = new RegExp(`^${repo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/changeRequests/(\\d+)(/merge|/close)?$`).exec(p)
    if (m) {
      const mr = f.mrs.get(Number(m[1]))
      if (!mr) return { status: 404, body: { errorCode: 'NotFound', errorMessage: 'no such change request' } }
      if (r.method === 'GET' && !m[2]) {
        const out = mrJson(mr)
        if (mr.checking > 0) mr.checking--
        return { body: out }
      }
      if (r.method === 'POST' && m[2] === '/merge') {
        if (f.conflict) return { status: 400, body: { errorCode: 'MergeConflict', errorMessage: 'merge conflict' } }
        mr.status = 'MERGED'
        mr.mergedRevision = f.mergeSha
        f.branches[mr.targetBranch] = f.mergeSha
        return { body: mrJson(mr) }
      }
      if (r.method === 'POST' && m[2] === '/close') {
        mr.status = 'CLOSED'
        return { body: true }
      }
    }
    if (r.method === 'POST' && p === `${flow}/runs`) return { body: ++f.runIdCounter }
    m = /^\/runs\/(\d+)$/.exec(p.slice(flow.length))
    if (p.startsWith(flow) && m) {
      if (r.method === 'GET') {
        const n = (f.runPolls[m[1]!] = (f.runPolls[m[1]!] ?? 0) + 1)
        return { body: f.runState(n) }
      }
      if (r.method === 'PUT') {
        f.stopped.push(m[1]!)
        return { body: true }
      }
    }
    if (r.method === 'GET' && p.startsWith(flow) && /\/runs\/\d+\/job\/\d+\/log$/.test(p)) return { body: { content: f.jobLog, more: false, last: 1 } }
    return { status: 404, body: { errorCode: 'NotFound', errorMessage: `no route ${r.method} ${p}` } }
  }

  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = []
    req.on('data', c => chunks.push(c as Buffer))
    req.on('end', () => {
      const u = new URL(req.url ?? '/', 'http://x')
      const text = Buffer.concat(chunks).toString('utf8')
      const r: Req = { method: req.method ?? 'GET', path: u.pathname, query: u.searchParams, token: req.headers['x-yunxiao-token'] as string | undefined, body: text ? JSON.parse(text) : undefined }
      f.requests.push(r)
      let reply: Reply | undefined
      if (r.token !== TOKEN) reply = { status: 401, body: { errorCode: 'Unauthorized', errorMessage: 'bad token' } }
      for (const o of f.override) reply ??= o(r)
      reply ??= route(r)
      setTimeout(() => send(res, reply), reply.delayMs ?? 0)
    })
  })
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
  f.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return f
}
