import type { UiStep } from './test-spec.ts'

export type StepOutcome = { ok: true; detail?: string } | { ok: false; detail: string; /** true = 测试环境连不上（不是页面行为不对） */ unreachable?: boolean }

export interface BrowserSession {
  /** 跑一个 ui 步骤：先做 do 动作，再逐条等 expect 成立。 */
  runUi(step: UiStep, baseUrl: string, defaultTimeoutMs: number): Promise<StepOutcome>
  screenshot(path: string): Promise<void>
  close(): Promise<void>
}

/** 浏览器驱动；真实现是 PlaywrightDriver，测试里用假的。`open` 在浏览器起不来时抛错；只有规格里有 ui 步骤时才会调用。 */
export interface StepDriver {
  open(): Promise<BrowserSession>
}
