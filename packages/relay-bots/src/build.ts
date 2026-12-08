import { join } from 'node:path'
import { LocalGitHost } from './adapters/local-git-host.ts'
import { PlaywrightDriver } from './adapters/playwright-driver.ts'
import { ScriptPipeline } from './adapters/script-pipeline.ts'
import { resolveIn } from './config.ts'
import type { RelayConfig } from './config.ts'
import type { RoleHandler } from './framework.ts'
import { deployRole } from './roles/deploy.ts'
import { mergeRole } from './roles/merge.ts'
import { testRole } from './roles/test.ts'
import type { Pipeline } from './adapters/pipeline.ts'
import { ConfigError } from './config.ts'

/** 按配置组装角色（第一期的适配器：本机 git / 本机脚本 / Playwright）。 */
export function buildHandler(config: RelayConfig, dir: string): RoleHandler {
  const state = resolveIn(dir, config.stateDir)
  switch (config.role) {
    case 'merge': {
      const m = config.merge!
      const repos = Object.fromEntries(Object.entries(m.repos).map(([k, v]) => [k, { path: resolveIn(dir, v.path) }]))
      const host = new LocalGitHost({ repos, protectedBranches: m.protectedBranches, ...(m.committer ? { committer: m.committer } : {}) })
      return mergeRole({ serviceName: config.serviceName ?? 'relay-merge', host, repos: Object.fromEntries(Object.entries(m.repos).map(([k, v]) => [k, { testBranch: v.testBranch }])), protectedBranches: m.protectedBranches })
    }
    case 'deploy': {
      const d = config.deploy!
      const pipeline: Pipeline = {
        run: req => {
          const e = d.envs[req.env]
          if (!e) throw new ConfigError(`没有配置环境 ${req.env} 的部署命令`)
          return new ScriptPipeline({ ...e, ...(e.cwd ? { cwd: resolveIn(dir, e.cwd) } : {}), logDir: join(state, 'logs') }).run(req)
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
