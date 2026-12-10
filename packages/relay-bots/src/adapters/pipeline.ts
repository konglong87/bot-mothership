/** 部署 bot 的适配器：本机脚本（ScriptPipeline）和云效 Flow（CodeupFlowPipeline）。 */
export interface PipelineRequest {
  env: string
  /** 哪个仓库（交付卡按仓库配部署方式；没有 = 只按环境找）。 */
  repo?: string
  /** 要部署的版本（合并后的提交）。 */
  version: string
  workItems: string[]
  signal?: AbortSignal
  log: (entry: Record<string, unknown>) => void
}

export type FailureKind = 'build' | 'infra' | 'unknown'

export type PipelineResult =
  | { ok: true; pipelineUrl?: string; logUrl?: string }
  | { ok: false; failureKind: FailureKind; reason: string; pipelineUrl?: string; logUrl?: string }

export interface Pipeline {
  /** 触发流水线并等到有结果。不抛业务失败（失败也是返回值）；只在程序自己出错时抛。 */
  run(req: PipelineRequest): Promise<PipelineResult>
}

