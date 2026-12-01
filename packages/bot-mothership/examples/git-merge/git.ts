import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)

export interface GitResult {
  ok: boolean
  stdout: string
  stderr: string
}

/** 在 repo 里跑一条 git 命令；失败不抛错，由调用方决定怎么报。 */
export async function git(repo: string, args: string[], env: Record<string, string> = {}): Promise<GitResult> {
  try {
    const { stdout, stderr } = await run('git', ['-C', repo, ...args], { env: { ...process.env, ...env, LC_ALL: 'C' }, maxBuffer: 10 * 1024 * 1024 })
    return { ok: true, stdout: stdout.trim(), stderr: stderr.trim() }
  } catch (error) {
    const e = error as { stdout?: string; stderr?: string; message: string }
    return { ok: false, stdout: (e.stdout ?? '').trim(), stderr: (e.stderr ?? e.message).trim() }
  }
}
