/** 合并 bot 的适配器：本机裸仓库（LocalGitHost）；云效 Codeup（CodeupGitHost）以后再做。 */
export interface MergeRequest {
  repo: string
  sourceBranch: string
  /** 要合进去的提交（MR 产物里的 sha，已核对过等于源分支当前头）。 */
  sourceSha: string
  targetBranch: string
  message: string
  signal?: AbortSignal
}

export type MergeOutcome =
  | { kind: 'merged'; mergedSha: string; note?: string }
  | { kind: 'conflict'; files: string[]; detail: string }
  | { kind: 'blocked'; reason: string }

export interface GitHost {
  /** 分支当前头；仓库或分支不存在返回 undefined。 */
  branchHead(repo: string, branch: string): Promise<string | undefined>
  /** 把 sourceSha 合进 targetBranch 并推送。永远不会收到正式分支（调用方和实现各挡一次）。 */
  merge(req: MergeRequest): Promise<MergeOutcome>
}

// TODO(CodeupGitHost): 用云效 Codeup 的开放接口实现 GitHost：按 MR 编号取源分支头、调用「合并分支」接口把源分支合进测试分支、
// 冲突时取冲突文件列表；令牌从环境变量读，不进配置文件。第一期只留接口。

/** 永远不允许当合并目标的分支（精确名或 glob，`*` 匹配除 `/` 外的任意字符，`**` 匹配任意字符）。 */
export const DEFAULT_PROTECTED_BRANCHES = ['main', 'master', 'trunk', 'prod', 'production', 'stable', 'release', 'release/**', 'releases/**', 'hotfix/**', 'online', 'live']

const globToRegExp = (g: string): RegExp =>
  new RegExp('^' + g.split('**').map(part => part.split('*').map(x => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*')).join('.*') + '$', 'i')

/** 内置清单一直生效，配置里的 `protectedBranches` 只能往里加，不能删。 */
export function protectedMatcher(extra: readonly string[] = []): (branch: string) => boolean {
  const res = [...DEFAULT_PROTECTED_BRANCHES, ...extra].map(globToRegExp)
  return branch => {
    const b = branch.trim().replace(/^refs\/heads\//, '')
    return res.some(r => r.test(b))
  }
}

/** 分支名只允许常规字符，不能以 `-` 开头（防止被当成 git 命令行选项）。 */
export const isSafeBranchName = (b: string): boolean => /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/.test(b) && !b.includes('..') && !b.endsWith('/') && !b.endsWith('.lock')
