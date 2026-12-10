import { execFileSync } from 'node:child_process'

/** git 自己列出的「本地」环境变量（GIT_DIR、GIT_WORK_TREE、GIT_INDEX_FILE、GIT_OBJECT_DIRECTORY ……）：每个都会让子 git 去操作别的仓库。 */
export const gitLocalEnvVars = (): string[] => execFileSync('git', ['rev-parse', '--local-env-vars'], { encoding: 'utf8' }).split('\n').filter(Boolean)

/** 复制一份环境变量，把 git 列出的本地变量全部去掉（不是只去几个）。 */
export function cleanGitEnv(env: NodeJS.ProcessEnv = process.env, vars: readonly string[] = gitLocalEnvVars()): NodeJS.ProcessEnv {
  const out = { ...env }
  for (const k of vars) delete out[k]
  return out
}
