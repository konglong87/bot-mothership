import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isSafeBranchName, protectedMatcher } from './githost.ts'
import type { GitHost, MergeOutcome, MergeRequest } from './githost.ts'
import { oneLine } from '../types.ts'

export interface LocalGitHostOptions {
  /**
   * 仓库名（MR 产物里的 repo）→ 本机裸仓库路径（`path`），或远端 git 地址（`url`，如 Codeup 的 https / ssh 地址，二选一）。
   * 用 `url` 时每次合并都从远端克隆到临时目录，合并后**只把测试分支**推回远端；凭据由 git 自己的凭据助手 / ssh 提供，本程序不读、不打印。
   */
  repos: Record<string, { path?: string; url?: string }>
  /** 在内置清单之外再加的正式分支。 */
  protectedBranches?: string[]
  /** 合并提交的署名。 */
  committer?: { name: string; email: string }
}

const RETRY = 'RETRY:push-rejected'

interface GitResult {
  code: number
  stdout: string
  stderr: string
}

function git(args: string[], opts: { cwd?: string; signal?: AbortSignal } = {}): Promise<GitResult> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      'git',
      args,
      { cwd: opts.cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' }, maxBuffer: 16 * 1024 * 1024, ...(opts.signal ? { signal: opts.signal } : {}) },
      (error, stdout, stderr) => {
        if (error && (error as NodeJS.ErrnoException).code === 'ENOENT') return reject(new Error('找不到 git 命令'))
        if (error && error.name === 'AbortError') return reject(error)
        const code = error ? (typeof (error as { code?: unknown }).code === 'number' ? (error as unknown as { code: number }).code : 1) : 0
        resolve({ code, stdout: stdout.toString(), stderr: stderr.toString() })
      }
    )
    child.on('error', () => {})
  })
}

/** 第一期的合并适配器：在本机裸仓库上用 git 命令合并。每次在临时克隆里做，做完删掉，裸仓库只会被 push。 */
export class LocalGitHost implements GitHost {
  private readonly isProtected: (b: string) => boolean
  private readonly committer: { name: string; email: string }

  private readonly o: LocalGitHostOptions

  constructor(o: LocalGitHostOptions) {
    this.o = o
    this.isProtected = protectedMatcher(o.protectedBranches)
    this.committer = o.committer ?? { name: 'relay-bot', email: 'relay-bot@example.invalid' }
  }

  async branchHead(repo: string, branch: string): Promise<string | undefined> {
    const cfg = this.o.repos[repo]
    if (!cfg || !isSafeBranchName(branch)) return undefined
    if (cfg.url) {
      const l = await git(['ls-remote', '--heads', cfg.url, `refs/heads/${branch}`])
      if (l.code !== 0) throw new Error(`读不了远端仓库 ${repo}：${oneLine(l.stderr, 160)}`)
      const sha = l.stdout.split('\n').map(x => x.trim().split(/\s+/)).find(c => c[1] === `refs/heads/${branch}`)?.[0]
      return sha && /^[0-9a-f]{7,64}$/i.test(sha) ? sha : undefined
    }
    if (!cfg.path) return undefined
    const r = await git(['--git-dir', cfg.path, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`])
    return r.code === 0 ? r.stdout.trim() : undefined
  }

  async merge(req: MergeRequest): Promise<MergeOutcome> {
    const cfg = this.o.repos[req.repo]
    if (!cfg) return { kind: 'blocked', reason: `本机没有配置仓库 ${req.repo}` }
    // 第二道防线：就算调用方漏了，这里也不会往正式分支推
    if (this.isProtected(req.targetBranch)) return { kind: 'blocked', reason: `${req.targetBranch} 是正式分支，不允许合并` }
    if (!isSafeBranchName(req.targetBranch)) return { kind: 'blocked', reason: `分支名不合法：${oneLine(req.targetBranch, 60)}` }
    if (!/^[0-9a-f]{7,64}$/i.test(req.sourceSha)) return { kind: 'blocked', reason: 'sha 格式不对' }

    const origin = cfg.url ?? cfg.path
    if (!origin) return { kind: 'blocked', reason: `仓库 ${req.repo} 没有配置 path 或 url` }
    const work = await mkdtemp(join(tmpdir(), 'relay-merge-'))
    try {
      for (let attempt = 1; attempt <= 2; attempt++) {
        const r = await this.attempt(origin, work, req)
        if (!(r.kind === 'blocked' && r.reason.startsWith(RETRY))) return r
      }
      return { kind: 'blocked', reason: '推送被拒绝（测试分支同时被别人更新，重试一次仍然冲突）' }
    } finally {
      await rm(work, { recursive: true, force: true })
    }
  }

  private async attempt(barePath: string, work: string, req: MergeRequest): Promise<MergeOutcome> {
    const sig = req.signal
    const dir = join(work, 'clone')
    await rm(dir, { recursive: true, force: true })
    const clone = await git(['clone', '--quiet', '--no-checkout', barePath, dir], { ...(sig ? { signal: sig } : {}) })
    if (clone.code !== 0) return { kind: 'blocked', reason: `克隆失败：${oneLine(clone.stderr, 160)}` }
    const run = (args: string[]): Promise<GitResult> => git(['-C', dir, '-c', `user.name=${this.committer.name}`, '-c', `user.email=${this.committer.email}`, '-c', 'commit.gpgsign=false', ...args], { ...(sig ? { signal: sig } : {}) })

    const co = await run(['checkout', '--quiet', '-B', req.targetBranch, `origin/${req.targetBranch}`])
    if (co.code !== 0) return { kind: 'blocked', reason: `测试分支 ${req.targetBranch} 不存在或无法检出` }
    const has = await run(['cat-file', '-e', `${req.sourceSha}^{commit}`])
    if (has.code !== 0) return { kind: 'blocked', reason: `仓库里找不到提交 ${req.sourceSha.slice(0, 12)}` }

    // 已经合过（例如上次合进去了但没来得及交产物）：不重复合，直接报现有头
    const contained = await run(['merge-base', '--is-ancestor', req.sourceSha, 'HEAD'])
    if (contained.code === 0) {
      const head = (await run(['rev-parse', 'HEAD'])).stdout.trim()
      return { kind: 'merged', mergedSha: head, note: '该提交已在测试分支里，没有新增合并提交' }
    }

    const m = await run(['merge', '--no-ff', '--no-edit', '-m', req.message, req.sourceSha])
    if (m.code !== 0) {
      const files = (await run(['diff', '--name-only', '--diff-filter=U'])).stdout.split('\n').map(s => s.trim()).filter(Boolean)
      await run(['merge', '--abort'])
      if (files.length > 0) return { kind: 'conflict', files, detail: `合并 ${req.sourceSha.slice(0, 12)} 到 ${req.targetBranch} 有冲突：${files.slice(0, 10).join('、')}` }
      return { kind: 'blocked', reason: `合并失败：${oneLine(m.stderr || m.stdout, 160)}` }
    }
    const mergedSha = (await run(['rev-parse', 'HEAD'])).stdout.trim()
    const push = await run(['push', '--quiet', 'origin', `HEAD:refs/heads/${req.targetBranch}`])
    if (push.code !== 0) {
      if (/non-fast-forward|fetch first|rejected/i.test(push.stderr) && !/hook declined|pre-receive|protected/i.test(push.stderr)) return { kind: 'blocked', reason: RETRY }
      return { kind: 'blocked', reason: `推送被拒绝：${oneLine(push.stderr, 160)}` }
    }
    return { kind: 'merged', mergedSha }
  }
}
