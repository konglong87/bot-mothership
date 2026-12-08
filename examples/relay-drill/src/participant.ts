import { oneLine } from './contracts.ts'
import type { Handoff, ServiceClient } from './mothership.ts'

/** What a handler hands back: one artifact. */
export interface Delivery {
  type: string
  content: object
  ref?: { repo: string; mrId: string; sourceSha: string }
}

export interface ParticipantOptions {
  role: string
  client: ServiceClient
  /** Called for every claimed handoff; throw to fail it. */
  handle: (handoff: Handoff) => Promise<Delivery>
  pollMs?: number
  log?: (event: Record<string, unknown>) => void
}

/**
 * A service participant (9.4): poll `role`'s routed handoffs, claim one, do the work, hand in the artifact,
 * then move the handoff to `done` (or `failed` with the reason). Same behaviour as the relay-bots framework.
 */
export class Participant {
  readonly role: string
  private readonly o: ParticipantOptions
  private paused = false
  private stopped = false
  private busy = false
  private loop: Promise<void> | undefined
  private readonly seen = new Set<string>()
  handled = 0

  constructor(o: ParticipantOptions) {
    this.o = o
    this.role = o.role
  }

  private log(event: Record<string, unknown>): void {
    this.o.log?.({ role: this.role, ...event })
  }

  /** One poll. Returns true when it handled a handoff. */
  async tick(): Promise<boolean> {
    if (this.paused || this.busy) return false
    this.busy = true
    try {
      let list: Handoff[]
      try {
        list = await this.o.client.listHandoffs(this.role)
      } catch (error) {
        this.log({ ev: 'poll.error', error: oneLine((error as Error).message) })
        return false
      }
      for (const h of list) {
        if (this.seen.has(h.id)) continue
        let claimed = false
        try {
          claimed = await this.o.client.claim(h.id)
        } catch (error) {
          this.log({ ev: 'claim.error', id: h.id, error: oneLine((error as Error).message) })
          return false
        }
        if (!claimed) continue
        this.seen.add(h.id)
        await this.process(h)
        return true
      }
      return false
    } finally {
      this.busy = false
    }
  }

  private async process(h: Handoff): Promise<void> {
    this.log({ ev: 'handoff.start', id: h.id, workItem: h.workItem })
    let to = 'done'
    let reason = `${this.role} finished`
    const refs: string[] = []
    try {
      const out = await this.o.handle(h)
      const ref = await this.o.client.putArtifact({ project: h.project, workItem: h.workItem, type: out.type, content: out.content, round: h.round, ...(out.ref ? { ref: out.ref } : {}) })
      refs.push(ref)
      this.log({ ev: 'artifact.put', id: h.id, ref })
    } catch (error) {
      to = 'failed'
      reason = oneLine((error as Error).message || String(error), 180)
      this.log({ ev: 'handoff.failed', id: h.id, reason })
    }
    try {
      await this.o.client.transition(h.id, to, reason, refs)
      this.handled++
      this.log({ ev: 'handoff.end', id: h.id, to })
    } catch (error) {
      this.log({ ev: 'transition.failed', id: h.id, to, error: oneLine((error as Error).message) })
    }
  }

  start(): void {
    if (this.loop) return
    this.stopped = false
    this.loop = (async () => {
      while (!this.stopped) {
        const worked = await this.tick()
        if (!worked) await new Promise(r => setTimeout(r, this.o.pollMs ?? 500))
      }
    })()
  }

  /** Stop answering (the bot "goes offline"). start()/resume() bring it back. */
  pause(): void {
    this.paused = true
  }

  resume(): void {
    this.paused = false
  }

  async stop(): Promise<void> {
    this.stopped = true
    await this.loop
    this.loop = undefined
  }
}
