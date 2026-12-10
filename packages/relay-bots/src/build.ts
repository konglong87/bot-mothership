import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ServiceClient } from './client.ts'
import { CodeupFlowPipeline } from './adapters/codeup-flow-pipeline.ts'
import { CodeupGitHost } from './adapters/codeup-git-host.ts'
import { LocalGitHost } from './adapters/local-git-host.ts'
import { mothershipStepWriter } from './adapters/mothership-step-writer.ts'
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
import type { Effective } from './cards.ts'

/** 云效客户端：令牌每次请求现读（0600 文件 / 环境变量），换令牌不用重启。 */
const yunxiaoClient = (c: CodeupConfig, dir: string): YunxiaoClient => new YunxiaoClient({ ...(c.baseUrl ? { baseUrl: c.baseUrl } : {}), ...(c.timeoutMs ? { timeoutMs: c.timeoutMs } : {}), token: () => readCodeupToken(c, dir) })

/** 按配置组装角色（适配器：本机 git 或云效 Codeup / 本机脚本或云效 Flow / Playwright）。 */
/** eff = 交付卡合成后的按仓库设置（没有 = 只用主机 JSON）；config 传 eff.config。 */
export function buildHandler(config: RelayConfig, dir: string, deps: { client?: ServiceClient; eff?: Pick<Effective, 'deployByRepo' | 'testByRepo' | 'testBranches'> } = {}): RoleHandler {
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
      const byRepo = deps.eff?.deployByRepo ?? {}
      const pipeline: Pipeline = {
        run: req => {
          const card = req.repo ? byRepo[req.repo] : undefined
          if (card?.flow) {
            if (!flowClient) throw new ConfigError('交付卡用 Flow 部署，但本机没有 deploy.codeup 段')
            const { branches, ...flow } = card.flow
            return new CodeupFlowPipeline({ ...flow, runningBranches: branches, client: flowClient, organizationId: d.codeup?.organizationId }).run(req)
          }
          if (card?.command) return new ScriptPipeline({ ...card.command, ...(card.command.cwd ? { cwd: resolveIn(dir, card.command.cwd) } : {}), logDir: join(state, 'logs') }).run(req)
          const e = d.envs[req.env]
          if (!e) throw new ConfigError(`没有配置环境 ${req.env} 的部署命令`)
          if (e.flow) {
            const { branches, ...flow } = e.flow
            return new CodeupFlowPipeline({ ...flow, runningBranches: branches, client: flowClient!, organizationId: d.codeup?.organizationId }).run(req)
          }
          const { flow: _flow, ...script } = e
          return new ScriptPipeline({ ...script, command: script.command!, ...(e.cwd ? { cwd: resolveIn(dir, e.cwd) } : {}), logDir: join(state, 'logs') }).run(req)
        }
      }
      const verify = Object.fromEntries(Object.entries(d.envs).flatMap(([env, e]) => (e.verify ? [[env, e.verify]] : [])))
      const verifyByRepo = Object.fromEntries(Object.entries(byRepo).flatMap(([repo, b]) => (b.verify ? [[repo, b.verify]] : [])))
      const testBranches = deps.eff?.testBranches ?? {}
      return deployRole({ pipeline, repos: d.repos, lockDir: join(state, 'locks'), ...(Object.keys(verify).length > 0 ? { verify } : {}), ...(Object.keys(verifyByRepo).length > 0 ? { verifyByRepo } : {}), ...(Object.keys(testBranches).length > 0 ? { testBranches } : {}), ...(d.lockWaitMs !== undefined ? { lockWaitMs: d.lockWaitMs } : {}) })
    }
    case 'test': {
      const t = config.test!
      return testRole({
        driver: new PlaywrightDriver({ headless: t.browser.headless, ...(t.browser.noSandbox ? { noSandbox: true } : {}), ...(t.browser.executablePath ? { executablePath: t.browser.executablePath } : {}) }),
        repos: Object.fromEntries(Object.entries(t.repos).map(([k, v]) => [k, { env: v.env, ...(v.specRoot ? { specRoot: resolveIn(dir, v.specRoot) } : {}), ...(deps.eff?.testByRepo[k] ?? {}) }])),
        envs: t.envs,
        artifactsDir: t.artifactsDir ? resolveIn(dir, t.artifactsDir) : join(state, 'artifacts'),
        ...(t.publicBaseUrl ? { publicBaseUrl: t.publicBaseUrl } : {}),
        ...(deps.client && t.specFromMothership ? { stepWriter: mothershipStepWriter({ client: deps.client, authors: t.specFromMothership.authors }) } : {}),
        ...(deps.client && t.uploadScreenshots ? { uploader: screenshotUploader(deps.client) } : {}),
        ...(t.stepTimeoutMs ? { stepTimeoutMs: t.stepTimeoutMs } : {})
      })
    }
  }
}

const SHOT_MAX = 2 * 1024 * 1024
/** 按文件头判断图片真实类型（母舰也按魔数核对，声明不符会 400）。 */
export function sniffImage(b: Uint8Array): { contentType: 'image/png' | 'image/jpeg' | 'image/webp'; ext: string } | undefined {
  if (b.length > 12 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return { contentType: 'image/png', ext: 'png' }
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { contentType: 'image/jpeg', ext: 'jpg' }
  if (b.length > 12 && String.fromCharCode(...b.subarray(0, 4)) === 'RIFF' && String.fromCharCode(...b.subarray(8, 12)) === 'WEBP') return { contentType: 'image/webp', ext: 'webp' }
  return undefined
}

/** 截图上传到母舰（契约 7.9），返回 `att:<附件 id>`。 */
export function screenshotUploader(client: ServiceClient): (a: { workItem: string; name: string; file: string }) => Promise<string> {
  return async a => {
    const bytes = await readFile(a.file)
    const kind = sniffImage(bytes)
    if (!kind) throw new Error('截图文件不是 png / jpeg / webp')
    if (bytes.length > SHOT_MAX) throw new Error(`截图 ${bytes.length} 字节，超过母舰的 2 MiB 上限`)
    const id = await client.putAttachment({ workItem: a.workItem, name: a.name.replace(/\.[A-Za-z0-9]+$/, '') + `.${kind.ext}`, bytes, contentType: kind.contentType })
    return `att:${id}`
  }
}
