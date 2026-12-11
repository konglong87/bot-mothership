import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { BrowserSession, StepDriver } from '../adapters/driver.ts'
import { noStepWriter } from '../adapters/step-writer.ts'
import type { StepWriter } from '../adapters/step-writer.ts'
import { resolveUrl, runApiStep } from '../adapters/api-step.ts'
import { probeVersion } from '../adapters/version-probe.ts'
import { BUILTIN_SMOKE, TestSpecSchema, loadSpecs, newRand, substitute } from '../adapters/test-spec.ts'
import type { Step, TestSpec } from '../adapters/test-spec.ts'
import type { HandoffContext, RoleHandler } from '../framework.ts'
import { DeployContentSchema, MrContentSchema, oneLine, sameSha } from '../types.ts'
import type { ArtifactOut, TestContent, TestStepResult } from '../types.ts'
import { looksLikeProd } from './deploy.ts'
import { loadLatest, staleRef } from './common.ts'

export interface TestRoleOptions {
  driver: StepDriver
  /** 仓库名 → 测试环境名，和（可选）放 `relay-tests/` 的目录。 */
  repos: Record<string, { env: string; specRoot?: string; /** 交付卡：按仓库的测试地址（优先于 envs）。 */ baseUrl?: string; versionPath?: string }>
  /** 环境名 → 访问地址；versionPath 写了就先 GET 它（返回 {"sha": ...}），不等于部署产物的 version 就交 human（部署错版本）。 */
  envs: Record<string, { baseUrl: string; versionPath?: string }>
  /** 截图 / 附件存放目录。 */
  artifactsDir: string
  /** 截图链接的对外前缀；不填就是 file:// 链接。有 uploader 时不用。 */
  publicBaseUrl?: string
  /**
   * 把截图交给母舰存（契约 7.9），返回写进测试产物的引用（`att:<附件 id>`）。上传失败就抛：这张截图不挂链接（只记日志、写进 unverified），不影响测试结论。
   * 没有 uploader（本机演练）时仍用 file:// / publicBaseUrl 链接。
   */
  uploader?: (a: { workItem: string; name: string; file: string }) => Promise<string>
  stepWriter?: StepWriter
  /** 单步超时（默认 10 秒；ui 的 expect 自己有 timeoutMs，默认 2 秒）。 */
  stepTimeoutMs?: number
  fetch?: typeof fetch
}

const slug = (s: string): string => s.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'step'

/** 测试 bot（role `test`）：读测试规格 → 对测试环境跑 Playwright 步骤 → 交 test 产物（pass / fail / human + 每一步结果 + 失败截图链接）。 */
export function testRole(o: TestRoleOptions): RoleHandler {
  const writer = o.stepWriter ?? noStepWriter

  const out = (ctx: HandoffContext, head: { repo: string; sha: string; mr: string }, env: string, version: string, c: Pick<TestContent, 'verdict' | 'summary'> & Partial<TestContent>): ArtifactOut => ({
    type: 'test',
    ref: { repo: head.repo, mrId: head.mr, sourceSha: head.sha },
    content: {
      workItem: ctx.handoff.workItem,
      repo: head.repo,
      sha: head.sha,
      env,
      version,
      verified: [],
      unverified: [],
      steps: [],
      links: [],
      ...c,
      summary: oneLine(c.summary, 500)
    }
  })

  return {
    role: 'test',

    async handle(ctx) {
      const { handoff, client, log } = ctx
      const mrL = await loadLatest(client, handoff, 'mr', MrContentSchema)
      if (!mrL.ok) throw new Error(mrL.why)
      const mr = mrL.data
      const head = { repo: mr.repo, sha: mr.sha, mr: mr.mr }
      const repoCfg = o.repos[mr.repo]
      const human = (summary: string, env = repoCfg?.env ?? '(unknown)', version = '(none)', extra: Partial<TestContent> = {}): ArtifactOut => {
        log({ ev: 'test.human', workItem: handoff.workItem, summary })
        return out(ctx, head, env, version, { verdict: 'human', summary, unverified: ['本次改动的端到端行为（测试没能跑起来）'], ...extra })
      }

      if (!repoCfg) return human(`本机没有配置仓库 ${mr.repo} 的测试环境`)
      if (looksLikeProd(repoCfg.env)) return human(`环境 ${repoCfg.env} 看起来是正式环境，bot 不测正式环境`)
      if (handoff.env && handoff.env !== repoCfg.env) return human(`交接里的环境 ${handoff.env} 和本机配置的 ${repoCfg.env} 不一致`)
      const baseUrl = repoCfg.baseUrl ?? o.envs[repoCfg.env]?.baseUrl
      if (!baseUrl) return human(`本机没有配置环境 ${repoCfg.env} 的访问地址`)

      const dp = await loadLatest(client, handoff, 'deploy', DeployContentSchema)
      if (!dp.ok) return human(`找不到部署产物：${dp.why}`)
      const stale = staleRef(handoff, 'deploy', dp.version)
      if (stale) return human(`这份交接已过时：${stale}`)
      const version = dp.data.version
      if (dp.data.verdict !== 'ok') return human(`部署产物的结论是 ${dp.data.verdict}，没有可测的版本`, repoCfg.env, version)
      if (!sameSha(dp.data.sha, mr.sha)) return human(`部署产物针对旧提交 ${dp.data.sha.slice(0, 12)}，当前提交是 ${mr.sha.slice(0, 12)}，不拿它测`, repoCfg.env, version)
      if (dp.data.env !== repoCfg.env) return human(`部署在 ${dp.data.env}，本机配置要测的是 ${repoCfg.env}`, repoCfg.env, version)

      // 版本核对：环境自己报告的版本必须是刚部署的那个
      const vp = repoCfg.baseUrl ? repoCfg.versionPath : o.envs[repoCfg.env]?.versionPath
      if (vp) {
        const probe = await probeVersion(resolveUrl(baseUrl, vp), version, { timeoutMs: o.stepTimeoutMs ?? 10_000, ...(o.fetch ? { fetch: o.fetch } : {}) })
        if (!probe.ok) return human(probe.sha ? `${probe.reason}（部署错版本或被别人覆盖），不测` : `测试环境的版本接口 ${vp} 有问题：${probe.reason}，没法确认部署的是不是 ${version.slice(0, 12)}`, repoCfg.env, version)
      }

      // 测试规格：仓库里的 `_smoke.json`（每次先跑）+ 工作项自己的规格；工作项没有规格时问 StepWriter；都没有就内置冒烟
      let smoke: TestSpec | undefined
      let item: TestSpec | undefined
      const sources: string[] = []
      if (repoCfg.specRoot) {
        const l = await loadSpecs(repoCfg.specRoot, handoff.workItem)
        if (l.smoke.ok === false) return human(`测试规格有问题：${l.smoke.reason}`, repoCfg.env, version)
        if (l.item.ok === false) return human(`测试规格有问题：${l.item.reason}`, repoCfg.env, version)
        if (l.smoke.ok === true) (smoke = l.smoke.spec), sources.push(l.smoke.source)
        if (l.item.ok === true) (item = l.item.spec), sources.push(l.item.source)
      }
      if (!item) {
        const w = await writer.write({ workItem: handoff.workItem, repo: mr.repo, sha: mr.sha, env: repoCfg.env, baseUrl })
        if (w) {
          const p = TestSpecSchema.safeParse(w)
          if (!p.success) return human(`StepWriter 写的步骤格式不对：${p.error.issues.slice(0, 2).map(i => `${i.path.join('.')} ${i.message}`).join('；')}`, repoCfg.env, version)
          item = p.data
          sources.push('StepWriter')
        }
      }
      if (!smoke && !item) {
        item = BUILTIN_SMOKE
        sources.push('内置通用冒烟')
      }
      const rand = newRand()
      const plan: { step: Step; smoke: boolean }[] = [...(smoke?.steps ?? []).map(step => ({ step: substitute(step, rand), smoke: true })), ...(item?.steps ?? []).map(step => ({ step: substitute(step, rand), smoke: false }))]
      const specSource = sources.join(' + ')
      log({ ev: 'test.spec', workItem: handoff.workItem, source: specSource, steps: plan.length })

      let session: BrowserSession | undefined
      const steps: TestStepResult[] = []
      const links: string[] = []
      let failed: { index: number; unreachable: boolean } | undefined
      const shotDir = join(o.artifactsDir, slug(handoff.workItem))
      const shoot = async (sess: BrowserSession, i: number, stepName: string, tag: string): Promise<string | undefined> => {
        const file = join(shotDir, `${mr.sha.slice(0, 7)}-${String(i + 1).padStart(2, '0')}-${slug(stepName)}-${tag}.png`)
        try {
          await sess.screenshot(file)
        } catch (error) {
          log({ ev: 'test.screenshot-failed', error: oneLine((error as Error).message, 120) })
          return undefined
        }
        let ref: string
        if (o.uploader) {
          try {
            ref = await o.uploader({ workItem: handoff.workItem, name: file.split('/').pop()!, file })
          } catch (error) {
            log({ ev: 'test.screenshot-upload-failed', error: oneLine((error as Error).message, 160) })
            uploadFailed = true
            return undefined
          }
        } else ref = o.publicBaseUrl ? `${o.publicBaseUrl.replace(/\/+$/, '')}/${slug(handoff.workItem)}/${file.split('/').pop()}` : pathToFileURL(file).href
        links.push(ref)
        return ref
      }
      let uploadFailed = false
      const timeoutMs = o.stepTimeoutMs ?? 10_000
      try {
        await mkdir(shotDir, { recursive: true })
        for (const [i, { step }] of plan.entries()) {
          if (ctx.signal.aborted) throw new Error('被中止')
          let r
          if (step.type === 'api') r = await runApiStep(step, baseUrl, timeoutMs, o.fetch)
          else {
            try {
              session ??= await o.driver.open() // 有 ui 步骤才起浏览器
            } catch (error) {
              return human(`浏览器启动失败：${oneLine((error as Error).message, 160)}`, repoCfg.env, version)
            }
            r = await session.runUi(step, baseUrl, 2000)
          }
          if (r.ok) {
            const keep = session && step.type === 'ui' && step.screenshot === true ? await shoot(session, i, step.name, 'ok') : undefined
            steps.push({ name: step.name, ok: true, ...(r.detail ? { detail: r.detail } : {}), ...(keep ? { screenshot: keep } : {}) })
            continue
          }
          let screenshot: string | undefined
          if (session && step.type === 'ui') screenshot = await shoot(session, i, step.name, 'fail')
          steps.push({ name: step.name, ok: false, detail: r.detail.trim() ? r.detail : '（没有说明）', ...(screenshot ? { screenshot } : {}) })
          failed = { index: i, unreachable: r.unreachable === true }
          break
        }
        // 整套通过：开过浏览器就再留一张最终页面的截图（验收证据），挂在最后一步上
        if (!failed && session && steps.length > 0) {
          const fin = await shoot(session, steps.length - 1, 'final', 'final')
          const lastStep = steps[steps.length - 1]!
          if (fin && !lastStep.screenshot) steps[steps.length - 1] = { ...lastStep, screenshot: fin }
        }
      } finally {
        await session?.close()
      }

      const skipped = failed ? plan.slice(failed.index + 1).map(p => `未执行：${p.step.name}`) : []
      const passedNames = steps.filter(s => s.ok).map(s => s.name)
      const verified = item?.verified ?? (item?.expectation ? [item.expectation] : passedNames)
      const unverified = [...(item?.unverified ?? []), ...skipped]
      if (!failed) {
        return out(ctx, head, repoCfg.env, version, { verdict: 'pass', summary: `${steps.length} 步全部通过（规格：${specSource}）`, steps, links, verified, unverified: uploadFailed ? [...unverified, '验收截图没能上传到母舰'] : unverified })
      }

      const bad = steps[steps.length - 1]!
      if (failed.unreachable) return out(ctx, head, repoCfg.env, version, { verdict: 'human', summary: `测试环境连不上（${bad.detail ?? ''}），需要人看环境`, steps, links, verified: passedNames, unverified: [...unverified, '本次改动的端到端行为（环境不通）'] })
      const suspect = plan[failed.index]!.smoke
      // 母舰打回必须带证据（契约 7.5-5）：失败步骤有截图，或测试内容有 links。接口步骤没有截图时，把请求和响应摘录当证据放进 links
      if (!bad.screenshot && links.length === 0) links.push(`evidence: 第 ${failed.index + 1} 步「${oneLine(bad.name, 60)}」${oneLine(bad.detail ?? '', 220)}`)
      return out(ctx, head, repoCfg.env, version, {
        verdict: 'fail',
        summary: `第 ${failed.index + 1} 步「${bad.name}」失败：${bad.detail ?? ''}${suspect ? '（这是通用冒烟步骤，可能不是本次改动引起的）' : ''}`,
        steps,
        links,
        verified: passedNames,
        unverified,
        ...(suspect ? { suspectUnrelated: true } : {})
      })
    },

    async failureArtifact(ctx, reason, kind) {
      const mrL = await loadLatest(ctx.client, ctx.handoff, 'mr', MrContentSchema).catch(() => undefined)
      if (!mrL?.ok) return undefined
      const env = o.repos[mrL.data.repo]?.env ?? '(unknown)'
      return out(ctx, { repo: mrL.data.repo, sha: mrL.data.sha, mr: mrL.data.mr }, env, '(none)', { verdict: 'human', summary: `测试 bot ${kind === 'timeout' ? '超时' : '出错'}：${reason}`, unverified: ['本次改动的端到端行为（测试没能跑完）'] })
    }
  }
}
