import type { DrillConfig } from './config.ts'
import { parseRef } from './contracts.ts'
import type { MrContent, ReviewContent, ReviewItem, ReviewVerdict } from './contracts.ts'
import type { Handoff, ServiceClient } from './mothership.ts'
import { Participant } from './participant.ts'
import type { Delivery } from './participant.ts'

export interface ReviewerOptions {
  client: ServiceClient
  config?: DrillConfig
  /** Verdicts to give, in order, for any work item without its own script. The last one repeats. Default: always pass. */
  verdicts?: ReviewVerdict[]
  pollMs?: number
  log?: (event: Record<string, unknown>) => void
}

const ITEMS: Record<Exclude<ReviewVerdict, 'pass'>, ReviewItem[]> = {
  changes: [{ level: 'must', file: 'server.js', line: 28, text: 'The range check can never be true; please fix the condition and add a case for 150.' }],
  human: [{ level: 'suggest', text: 'The change touches behaviour I am not sure about; a person should look.' }]
}

/** The scripted reviewer (role `review`, service channel): gives pass / changes / human from a script, never looks at the code. */
export class Reviewer {
  readonly participant: Participant
  private readonly o: ReviewerOptions
  private readonly scripts = new Map<string, ReviewVerdict[]>()
  private readonly given = new Map<string, number>()
  private defaultVerdicts: ReviewVerdict[]
  /** Pause between claiming and answering (milliseconds), to make slow reviews. */
  delayMs = 0

  constructor(o: ReviewerOptions) {
    this.o = o
    this.defaultVerdicts = o.verdicts ?? ['pass']
    this.participant = new Participant({ role: 'review', client: o.client, handle: h => this.handle(h), ...(o.pollMs ? { pollMs: o.pollMs } : {}), ...(o.log ? { log: o.log } : {}) })
  }

  /** Verdicts for one work item (or for all others when `workItem` is omitted). The last verdict repeats. */
  script(verdicts: ReviewVerdict[], workItem?: string): void {
    if (verdicts.length === 0) throw new Error('empty review script')
    if (workItem) this.scripts.set(workItem, verdicts)
    else this.defaultVerdicts = verdicts
  }

  reset(): void {
    this.scripts.clear()
    this.given.clear()
    this.defaultVerdicts = this.o.verdicts ?? ['pass']
    this.delayMs = 0
  }

  private next(workItem: string): ReviewVerdict {
    const script = this.scripts.get(workItem) ?? this.defaultVerdicts
    const n = this.given.get(workItem) ?? 0
    this.given.set(workItem, n + 1)
    return script[Math.min(n, script.length - 1)]!
  }

  private async handle(h: Handoff): Promise<Delivery> {
    const ref = h.artifactRefs.map(parseRef).find(r => r?.type === 'mr')
    if (!ref) throw new Error(`handoff ${h.id} has no mr to review`)
    const mr = (await this.o.client.getArtifact<MrContent>(ref, h.project)).content
    if (this.delayMs > 0) await new Promise(r => setTimeout(r, this.delayMs))
    const verdict = this.next(h.workItem)
    const content: ReviewContent = {
      mr: mr.mr,
      sourceSha: mr.sha,
      verdict,
      findings: verdict === 'pass' ? [] : ITEMS[verdict],
      summary: verdict === 'pass' ? 'Looks fine (scripted).' : verdict === 'changes' ? 'Changes requested (scripted).' : 'Needs a person (scripted).'
    }
    return { type: 'review', content, ref: { repo: mr.repo, mrId: mr.mr, sourceSha: mr.sha } }
  }
}
