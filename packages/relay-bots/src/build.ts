import { join } from 'node:path'
import { CodeupFlowPipeline } from './adapters/codeup-flow-pipeline.ts'
import { CodeupGitHost } from './adapters/codeup-git-host.ts'
import { LocalGitHost } from './adapters/local-git-host.ts'
import { PlaywrightDriver } from './adapters/playwright-driver.ts'
import { ScriptPipeline } from './adapters/script-pipeline.ts'
import { YunxiaoClient } from './adapters/yunxiao-http.ts'
import { readCodeupToken, resolveIn } from './config.ts'
import type { CodeupConfig } from './config.ts'
import type { RelayConfig } from './config.ts'
import type { RoleHandler } from './framework.ts'
import { deployRole } from './roles/deploy.ts'
import { mergeRole } from './roles/merge.ts'
import { testRole } from './roles/test.ts'
import type { Pipeline } from './adapters/pipeline.ts'
import { ConfigError } from './config.ts'

/** 云效客户端：令牌每次请求现读（0600 文件 / 环境变量），换令牌不用重启。 */
const yunxiaoClient = (c: CodeupConfig, dir: string): YunxiaoClient => new YunxiaoClient({ ...(c.baseUrl ? { baseUrl: c.baseUrl } : {}), ...(c.timeoutMs ? { timeoutMs: c.timeoutMs } : {}), token: () => readCodeupToken(c, dir) })

/** 按配置组装角色（适配器：本机 git 或云效 Codeup / 本机脚本或云效 Flow / Playwright）。 */
export function buildHandler(config: RelayConfig, dir: string): RoleHandler {
  const state = resolveIn(dir, config.stateDir)
  switch (config.role) {
    case 'merge': {
      const m = config.merge!
      const host = m.codeup
        ? new CodeupGitHost({ client: yunxiaoClient(m.codeup, dir), organizationId: m.codeup.organizationId!, repos: Object.fromEntries(Object.entries(m.repos).map(([k, v]) => [k, { repositoryId: v.repositoryId, projectId: v.projectId }])), protectedBranches: m.protectedBranches })
        : new LocalGitHost({ repos: Object.fromEntries(Object.entries(m.repos).map(([k, v]) => [k, v.url ? { url: v.url } : { path: resolveIn(dir, v.path!) }])), protectedBranches: m.protectedBranches, ...(m.committer ? { committer: m.committer } : {}) })
      return mergeRole({ serviceName: config.serviceName ?? 'relay-merge', host, repos: Object.fromEntries(Object.entries(m.repos).map(([k, v]) => [k, { testBranch: v.testBranch }])), protectedBranches: m.protectedBranches })
    }
    case 'deploy': {
      const d = config.deploy!
      const flowClient = d.codeup ? yunxiaoClient(d.codeup, dir) : undefined
      const pipeline: Pipeline = {
        run: req => {
          const e = d.envs[req.env]
          if (!e) throw new ConfigError(`没有配置环境 ${req.env} 的部署命令`)
          if (e.flow) return new CodeupFlowPipeline({ ...e.flow, client: flowClient!, organizationId: d.codeup?.organizationId }).run(req)
          const { flow: _flow, ...script } = e
          return new ScriptPipeline({ ...script, command: script.command!, ...(e.cwd ? { cwd: resolveIn(dir, e.cwd) } : {}), logDir: join(state, 'logs') }).run(req)
        }
      }
      return deployRole({ pipeline, repos: d.repos, lockDir: join(state, 'locks'), ...(d.lockWaitMs !== undefined ? { lockWaitMs: d.lockWaitMs } : {}) })
    }
    case 'test': {
      const t = config.test!
      return testRole({
        driver: new PlaywrightDriver({ headless: t.browser.headless, ...(t.browser.executablePath ? { executablePath: t.browser.executablePath } : {}) }),
        repos: Object.fromEntries(Object.entries(t.repos).map(([k, v]) => [k, { env: v.env, ...(v.specRoot ? { specRoot: resolveIn(dir, v.specRoot) } : {}) }])),
        envs: t.envs,
        artifactsDir: t.artifactsDir ? resolveIn(dir, t.artifactsDir) : join(state, 'artifacts'),
        ...(t.publicBaseUrl ? { publicBaseUrl: t.publicBaseUrl } : {}),
        ...(t.stepTimeoutMs ? { stepTimeoutMs: t.stepTimeoutMs } : {})
      })
    }
  }
}
