import { z } from 'zod'
import type { ServiceClient } from '../client.ts'
import { resolveUrl } from './api-step.ts'
import type { StepWriter, StepWriterInput } from './step-writer.ts'
import type { TestSpecInput } from './test-spec.ts'

/**
 * 「测试用例助手」写好、负责人确认过的测试步骤，放在母舰里的一份 doc 产物：
 *   { kind: "test-spec", workItem, confirmed: true, confirmedBy: "<负责人>", spec: { steps: [...], expectation?, verified?, unverified? } }
 * 测试 bot 只在这些条件都满足时才用它：
 *   1. 作者是母舰记的 bot，并且在配置的 `authors` 名单里（不信内容里的自称）；
 *   2. `kind` / `workItem` 对得上，`confirmed` 是 true 且写了 `confirmedBy`（助手只在负责人明确回复「确认」之后才这样写）；
 *   3. 规格里每一步访问的地址都在被测环境同一个来源（协议 + 域名 + 端口）：规格是别人写的数据，不能让测试 bot 去访问别的地址。
 * 不满足时：没有这份产物 / 没确认 → 返回 undefined（回到内置冒烟）；有但不合格 → 抛错（测试 bot 交 human，写明原因）。
 */
export class SpecFromMothershipError extends Error {}

const DocSchema = z.looseObject({
  kind: z.literal('test-spec'),
  workItem: z.string(),
  confirmed: z.boolean().optional(),
  confirmedBy: z.string().min(1).max(100).optional(),
  spec: z.looseObject({ steps: z.array(z.looseObject({ type: z.string() })).min(1) })
})

export function mothershipStepWriter(o: { client: ServiceClient; authors: string[]; project?: string }): StepWriter {
  return {
    async write(input: StepWriterInput): Promise<TestSpecInput | undefined> {
      const art = await o.client.getArtifact(input.workItem, 'doc', { latest: true }, o.project)
      if (!art) return undefined
      let content = art.content
      if (typeof content === 'string') {
        try {
          content = JSON.parse(content)
        } catch {
          return undefined
        }
      }
      if (!content || typeof content !== 'object' || (content as { kind?: unknown }).kind !== 'test-spec') return undefined // 最新的 doc 不是测试步骤（比如审核意见）
      if (art.author?.kind !== 'bot' || !o.authors.includes(art.author.id)) throw new SpecFromMothershipError(`测试步骤（${art.ref}）的作者不是配置里的测试用例助手`)
      const parsed = DocSchema.safeParse(content)
      if (!parsed.success) throw new SpecFromMothershipError(`测试步骤（${art.ref}）格式不对：${parsed.error.issues[0]?.path.join('.') || '(根)'} ${parsed.error.issues[0]?.message ?? ''}`.slice(0, 200))
      const d = parsed.data
      if (d.workItem !== input.workItem) throw new SpecFromMothershipError(`测试步骤（${art.ref}）写的工作项是 ${d.workItem}，不是 ${input.workItem}`)
      if (d.confirmed !== true || !d.confirmedBy) return undefined // 还没有负责人确认：不跑
      const origin = new URL(input.baseUrl).origin
      for (const [i, s] of (d.spec.steps as Array<Record<string, unknown>>).entries()) {
        const urls: string[] = []
        if (s.type === 'api') urls.push(String((s.request as { path?: unknown } | undefined)?.path ?? ''))
        if (s.type === 'ui') for (const a of (Array.isArray(s.do) ? s.do : []) as Array<Record<string, unknown>>) if (typeof a.goto === 'string') urls.push(a.goto)
        for (const u of urls) {
          let resolved: URL
          try {
            resolved = new URL(resolveUrl(input.baseUrl, u))
          } catch {
            throw new SpecFromMothershipError(`测试步骤第 ${i + 1} 步的地址不合法`)
          }
          if (resolved.origin !== origin) throw new SpecFromMothershipError(`测试步骤第 ${i + 1} 步要访问被测环境以外的地址（${resolved.origin}），不执行`)
        }
      }
      return d.spec as TestSpecInput
    }
  }
}
