import type { TestSpecInput } from './test-spec.ts'

export interface StepWriterInput {
  workItem: string
  repo: string
  /** 当前提交。 */
  sha: string
  env: string
  baseUrl: string
}

/**
 * 扩展点：让模型（或别的东西）根据工作项写测试步骤。仓库里没有 `relay-tests/<工作项>.json` 时才会问它。
 * 返回 undefined = 不写，回退到通用冒烟。第一期没有接模型，默认实现永远不写。
 */
export interface StepWriter {
  write(input: StepWriterInput): Promise<TestSpecInput | undefined>
}

export const noStepWriter: StepWriter = { write: async () => undefined }
