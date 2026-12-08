import { execFile } from 'node:child_process'

export class GitError extends Error {
  readonly code: number | undefined
  readonly stderr: string
  constructor(args: string[], code: number | undefined, stderr: string) {
    super(`git ${args.join(' ')} failed${code === undefined ? '' : ` (${code})`}: ${stderr.trim().slice(0, 300)}`)
    this.name = 'GitError'
    this.code = code
    this.stderr = stderr
  }
}

const IDENTITY = { GIT_AUTHOR_NAME: 'drill-dev', GIT_AUTHOR_EMAIL: 'drill-dev@example.com', GIT_COMMITTER_NAME: 'drill-dev', GIT_COMMITTER_EMAIL: 'drill-dev@example.com' }

/** Run git in `cwd`; resolves with trimmed stdout. Never opens an editor or a prompt. */
export function git(cwd: string, args: string[], env: Record<string, string> = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('git', args, { cwd, env: { ...process.env, ...IDENTITY, GIT_TERMINAL_PROMPT: '0', GIT_EDITOR: 'true', ...env }, maxBuffer: 10 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) reject(new GitError(args, typeof error.code === 'number' ? error.code : undefined, stderr || error.message))
      else resolve(stdout.trim())
    })
  })
}

/** Does `ancestor` appear in the history of `descendant`? */
export async function isAncestor(cwd: string, ancestor: string, descendant: string): Promise<boolean> {
  try {
    await git(cwd, ['merge-base', '--is-ancestor', ancestor, descendant])
    return true
  } catch (error) {
    if (error instanceof GitError && error.code === 1) return false
    throw error
  }
}

/** SHA of a branch on the remote, or undefined when it does not exist. */
export async function remoteBranchSha(remote: string, branch: string): Promise<string | undefined> {
  const out = await git(remote, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]).catch(() => '')
  return out || undefined
}
