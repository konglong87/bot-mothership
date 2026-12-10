import { describe, expect, it } from 'vitest'
import { cleanGitEnv, gitLocalEnvVars } from './git-env.ts'

describe('测试里清 git 环境变量：把 git rev-parse --local-env-vars 列出的全部清掉', () => {
  it('列出的变量不止 GIT_DIR / GIT_WORK_TREE / GIT_INDEX_FILE 三个', () => {
    const vars = gitLocalEnvVars()
    for (const v of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_COMMON_DIR']) expect(vars).toContain(v)
  })

  it('每一个都被清掉，别的变量原样留着', () => {
    const poisoned: NodeJS.ProcessEnv = { KEEP_ME: '1', PATH: '/usr/bin' }
    for (const v of gitLocalEnvVars()) poisoned[v] = '/poison'
    const clean = cleanGitEnv(poisoned)
    for (const v of gitLocalEnvVars()) expect(clean[v], v).toBeUndefined()
    expect(clean).toMatchObject({ KEEP_ME: '1', PATH: '/usr/bin' })
  })
})
