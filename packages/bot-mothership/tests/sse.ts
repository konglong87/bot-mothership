import type { Rig } from './helpers.ts'

export interface Sse {
  status: number
  events: Array<{ event: string; data: any; id?: string }>
  body: any
  closed: Promise<void>
  waitFor: (n: number, ms?: number) => Promise<void>
  close: () => void
}

/** 订阅推送通道（SSE）。status != 200 时 body 是 JSON 错误。 */
export async function openPush(rig: Rig, token: string, instance: string): Promise<Sse> {
  const ac = new AbortController()
  const res = await fetch(`${rig.url}/v1/push`, { headers: { authorization: `Bearer ${token}`, 'x-bot-instance': instance }, signal: ac.signal })
  const sse: Sse = { status: res.status, events: [], body: undefined, closed: Promise.resolve(), waitFor: async () => {}, close: () => ac.abort() }
  if (res.status !== 200) {
    sse.body = await res.json()
    return sse
  }
  const reader = res.body!.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  sse.closed = (async () => {
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) return
        buffer += decoder.decode(value, { stream: true })
        let at: number
        while ((at = buffer.indexOf('\n\n')) >= 0) {
          const block = buffer.slice(0, at)
          buffer = buffer.slice(at + 2)
          const event = /^event: (.*)$/m.exec(block)?.[1]
          const data = /^data: (.*)$/m.exec(block)?.[1]
          const id = /^id: (.*)$/m.exec(block)?.[1]
          if (event && data) sse.events.push({ event, data: JSON.parse(data), ...(id ? { id } : {}) })
        }
      }
    } catch {
      /* 被 abort 或服务器断开 */
    }
  })()
  sse.waitFor = async (n, ms = 3000) => {
    const until = Date.now() + ms
    while (sse.events.length < n && Date.now() < until) await new Promise(r => setTimeout(r, 10))
    if (sse.events.length < n) throw new Error(`等不到第 ${n} 个事件，现有 ${JSON.stringify(sse.events)}`)
  }
  return sse
}
