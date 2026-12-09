import { writeFile } from 'node:fs/promises'
import type { BrowserSession, StepDriver, StepOutcome } from '../src/adapters/driver.ts'
import type { UiStep } from '../src/adapters/test-spec.ts'

/** 假浏览器：按 respond 回答每个 ui 步骤；截图写一个占位文件。 */
export class FakeDriver implements StepDriver {
  readonly ran: { step: UiStep; baseUrl: string }[] = []
  opened = 0
  closed = 0
  openError: Error | undefined
  /** 截图文件的内容（默认是个假的 'png' 文字；上传测试要用真 PNG 文件头）。 */
  shot: Buffer | string = 'png'
  private readonly respond: (step: UiStep, index: number) => StepOutcome
  constructor(respond: (step: UiStep, index: number) => StepOutcome = () => ({ ok: true })) {
    this.respond = respond
  }

  async open(): Promise<BrowserSession> {
    if (this.openError) throw this.openError
    this.opened++
    return {
      runUi: async (step, baseUrl) => {
        this.ran.push({ step, baseUrl })
        return this.respond(step, this.ran.length - 1)
      },
      screenshot: async path => {
        await writeFile(path, this.shot)
      },
      close: async () => {
        this.closed++
      }
    }
  }
}
