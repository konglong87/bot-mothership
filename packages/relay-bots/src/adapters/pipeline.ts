/** 部署 bot 的适配器：本机脚本（ScriptPipeline）；云效 Flow（CodeupFlowPipeline）以后再做。 */
export interface PipelineRequest {
  env: string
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

// TODO(CodeupFlowPipeline): 用云效 Flow 的开放接口实现 Pipeline：按环境找到流水线、带上版本触发、轮询运行状态；
// 失败时看失败的是「构建」阶段（build）还是「部署 / 主机」阶段（infra）。令牌从环境变量读。第一期只留接口。
