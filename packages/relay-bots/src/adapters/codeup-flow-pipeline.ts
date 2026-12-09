import type { FailureKind, Pipeline, PipelineRequest, PipelineResult } from './pipeline.ts'
import { DEFAULT_BUILD, DEFAULT_INFRA } from './script-pipeline.ts'
import { YunxiaoError, sleep, withRetry } from './yunxiao-http.ts'
import type { YunxiaoClient } from './yunxiao-http.ts'
import { oneLine } from '../types.ts'

export interface CodeupFlowPipelineOptions {
  client: YunxiaoClient
  /** 流水线 ID（数字）。 */
  pipelineId: string
  /** 组织 ID：中心版必填；Region 版不写。 */
  organizationId?: string | undefined
  /**
   * 运行变量名，值 = 合并后的提交号。默认 RELAY_VERSION。
   * **流水线里必须先声明这个运行变量，并让第一步检出这个提交（git checkout $RELAY_VERSION），不能部署分支头。**
   * 另外传 RELAY_ENV、RELAY_WORK_ITEMS。
   */
  versionVar?: string
  /**
   * 运行时选分支：流水线代码源的仓库地址 → 分支（云效 `runningBranchs`）。试点只部署测试分支，**不能是正式分支**（调用方负责检查）。
   * 不写 = 用流水线里配置的默认分支。
   */
  runningBranches?: Record<string, string> | undefined
  /** 每次运行都带的固定运行变量（别放密钥）。 */
  extraEnvs?: Record<string, string> | undefined
  /** 给人看的运行页地址，`{pipelineId}` / `{runId}` 会被替换。默认 `https://flow.aliyun.com/pipelines/{pipelineId}/builds/{runId}`。 */
  runUrlTemplate?: string | undefined
  /** 轮询间隔（默认 10 秒）、总超时（默认 15 分钟）。 */
  pollMs?: number | undefined
  timeoutMs?: number | undefined
  /** 按失败的任务 / 阶段名分类（先于日志）；默认见下。命中 build 的先判。 */
  buildNamePattern?: string | undefined
  infraNamePattern?: string | undefined
  /** 名字看不出来时，按失败任务日志末尾的文字分类。默认和 ScriptPipeline 一样。 */
  buildPattern?: string | undefined
  infraPattern?: string | undefined
}

const DEFAULT_BUILD_NAME = '构建|编译|打包|单测|测试|build|compile|package|lint|test'
const DEFAULT_INFRA_NAME = '部署|发布|主机|上传|发送|推送|重启|deploy|release|host|upload|restart|k8s'
const DEFAULT_RUN_URL = 'https://flow.aliyun.com/pipelines/{pipelineId}/builds/{runId}'
const LOG_TAIL = 64 * 1024
const MAX_POLL_ERRORS = 5

interface FlowJob {
  id?: number | string
  name?: string
  status?: string
}
interface FlowRun {
  status?: string
  stages?: Array<{ name?: string; status?: string; stageInfo?: { name?: string; status?: string; jobs?: FlowJob[] } }>
}

const isFailed = (s: string | undefined): boolean => /^(FAIL|CANCEL|STOP|ERROR|TIMEOUT)/i.test(s ?? '')

/**
 * 云效 Flow 的部署适配器（`Pipeline`）：带运行变量触发流水线 → 轮询运行状态 → 失败时按失败的任务名 / 日志归类（build / infra / unknown）。
 *   触发：POST   /oapi/v1/flow/[organizations/{org}/]pipelines/{id}/runs   body { params: '{"envs":{...}}' }，返回运行 ID
 *   状态：GET    .../runs/{runId}      status = SUCCESS / FAIL / RUNNING …，stages[].jobs[]
 *   日志：GET    .../runs/{runId}/job/{jobId}/log   失败任务的日志（只用来归类和写原因，尽力而为）
 *   超时：PUT    .../runs/{runId}      终止这次运行
 * 业务失败都是返回值；403 / 连不上这类「触发不了」也当 infra 失败返回，不抛（让母舰转人，而不是卡到超时）。
 */
export class CodeupFlowPipeline implements Pipeline {
  private readonly o: CodeupFlowPipelineOptions

  constructor(o: CodeupFlowPipelineOptions) {
    this.o = o
  }

  private base(): string {
    const org = this.o.organizationId
    return `/oapi/v1/flow/${org ? `organizations/${encodeURIComponent(org)}/` : ''}pipelines/${encodeURIComponent(this.o.pipelineId)}`
  }

  private runUrl(runId: string): string {
    return (this.o.runUrlTemplate ?? DEFAULT_RUN_URL).replaceAll('{pipelineId}', this.o.pipelineId).replaceAll('{runId}', runId)
  }

  async run(req: PipelineRequest): Promise<PipelineResult> {
    const { client } = this.o
    // 版本号会变成运行变量：只放行提交号
    if (!/^[0-9a-f]{7,64}$/i.test(req.version)) return { ok: false, failureKind: 'unknown', reason: `版本不是合法的提交号：${oneLine(req.version, 40)}` }
    const envs = { ...this.o.extraEnvs, [this.o.versionVar ?? 'RELAY_VERSION']: req.version, RELAY_ENV: req.env, RELAY_WORK_ITEMS: req.workItems.join(',') }

    // 1. 触发（不重试：重试可能触发两次）
    let runId: string
    try {
      const r = await client.request<unknown>('POST', `${this.base()}/runs`, { signal: req.signal, body: { params: JSON.stringify({ ...(this.o.runningBranches && Object.keys(this.o.runningBranches).length > 0 ? { runningBranchs: this.o.runningBranches } : {}), envs }) } })
      const id = typeof r === 'number' || typeof r === 'string' ? String(r) : r && typeof r === 'object' && 'pipelineRunId' in r ? String((r as { pipelineRunId: unknown }).pipelineRunId) : ''
      if (!/^\d+$/.test(id)) return { ok: false, failureKind: 'infra', reason: `云效触发流水线后没有返回运行 ID（返回：${oneLine(JSON.stringify(r) ?? '', 80)}）` }
      runId = id
    } catch (error) {
      if (req.signal?.aborted) return { ok: false, failureKind: 'unknown', reason: '部署被中止' }
      if (error instanceof YunxiaoError) {
        const hint = error.isAuth ? '（令牌无效，或没有这条流水线的「流水线运行实例」读写权限）' : error.isNotFound ? '（找不到这条流水线：检查 pipelineId / organizationId）' : ''
        return { ok: false, failureKind: 'infra', reason: `触发流水线失败${hint}：${error.message}` }
      }
      throw error
    }
    const pipelineUrl = this.runUrl(runId)
    req.log({ ev: 'flow.triggered', pipelineId: this.o.pipelineId, runId, version: req.version.slice(0, 12) })

    // 2. 轮询，直到有结果或超时
    const timeoutMs = this.o.timeoutMs ?? 15 * 60_000
    const pollMs = this.o.pollMs ?? 10_000
    const deadline = Date.now() + timeoutMs
    let errors = 0
    let last: FlowRun = {}
    for (;;) {
      if (req.signal?.aborted) {
        await this.stop(runId)
        return { ok: false, failureKind: 'unknown', reason: '部署被中止，已请求终止流水线运行', pipelineUrl, logUrl: pipelineUrl }
      }
      try {
        last = await client.request<FlowRun>('GET', `${this.base()}/runs/${runId}`, { signal: req.signal })
        errors = 0
        if (last.status === 'SUCCESS') return { ok: true, pipelineUrl, logUrl: pipelineUrl }
        if (isFailed(last.status)) return this.failure(runId, last, pipelineUrl, req)
      } catch (error) {
        if (req.signal?.aborted) continue
        if (!(error instanceof YunxiaoError)) throw error
        if (error.isAuth) return { ok: false, failureKind: 'infra', reason: `查询流水线运行状态被拒绝（${error.status}）：令牌权限不够`, pipelineUrl, logUrl: pipelineUrl }
        if (++errors >= MAX_POLL_ERRORS) return { ok: false, failureKind: 'infra', reason: `连续 ${MAX_POLL_ERRORS} 次查不到流水线运行状态：${error.message}`, pipelineUrl, logUrl: pipelineUrl }
      }
      if (Date.now() >= deadline) {
        await this.stop(runId)
        return { ok: false, failureKind: 'infra', reason: `流水线 ${Math.round(timeoutMs / 1000)} 秒内没有结束（最后状态 ${last.status ?? '未知'}），已请求终止这次运行`, pipelineUrl, logUrl: pipelineUrl }
      }
      await sleep(pollMs, req.signal).catch(() => {})
    }
  }

  /** 尽力终止运行（失败不影响结果）。 */
  private async stop(runId: string): Promise<void> {
    try {
      await this.o.client.request('PUT', `${this.base()}/runs/${runId}`)
    } catch {
      // 终止不了就留给人在页面上处理
    }
  }

  private async failure(runId: string, run: FlowRun, pipelineUrl: string, req: PipelineRequest): Promise<PipelineResult> {
    const links = { pipelineUrl, logUrl: pipelineUrl }
    const stages = run.stages ?? []
    let failedJob: FlowJob | undefined
    let failedStage = ''
    for (const s of stages) {
      const info = s.stageInfo ?? s
      const job = (s.stageInfo?.jobs ?? []).find(j => isFailed(j.status))
      if (job) {
        failedJob = job
        failedStage = info.name ?? s.name ?? ''
        break
      }
    }
    if (!failedJob) return { ok: false, failureKind: 'unknown', reason: `流水线运行状态是 ${run.status}，看不出是哪个任务失败`, ...links }

    // 失败任务的日志末尾（尽力而为，用于归类和写原因）
    let tail = ''
    if (failedJob.id !== undefined) {
      try {
        const lg = await withRetry(() => this.o.client.request<{ content?: string }>('GET', `${this.base()}/runs/${runId}/job/${encodeURIComponent(String(failedJob.id))}/log`, { signal: req.signal }), { retries: 1 })
        tail = typeof lg?.content === 'string' ? lg.content.slice(-LOG_TAIL) : ''
      } catch {
        // 日志取不到不影响结果
      }
    }
    const names = `${failedJob.name ?? ''} ${failedStage}`
    const kind = this.classify(names, tail)
    const lines = tail.trim().split('\n').filter(Boolean).slice(-3).join(' | ')
    return { ok: false, failureKind: kind, reason: `流水线任务「${oneLine(failedJob.name ?? failedJob.id?.toString() ?? '未知', 60)}」（阶段「${oneLine(failedStage || '未知', 40)}」）失败${lines ? `；日志末尾：${oneLine(lines, 240)}` : ''}`, ...links }
  }

  private classify(names: string, log: string): FailureKind {
    const nameBuild = new RegExp(this.o.buildNamePattern ?? DEFAULT_BUILD_NAME, 'i').test(names)
    const nameInfra = new RegExp(this.o.infraNamePattern ?? DEFAULT_INFRA_NAME, 'i').test(names)
    if (nameBuild !== nameInfra) return nameBuild ? 'build' : 'infra' // 只命中一边：名字最可靠
    if (new RegExp(this.o.buildPattern ?? DEFAULT_BUILD, 'i').test(log)) return 'build'
    if (new RegExp(this.o.infraPattern ?? DEFAULT_INFRA, 'i').test(log)) return 'infra'
    return 'unknown'
  }
}
