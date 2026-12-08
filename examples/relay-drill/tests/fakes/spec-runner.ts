/** Runs a relay-tests spec (see toy-app/relay-tests/FORMAT.md) against a base URL: api steps with fetch, ui steps in a simulated DOM. Stand-in for the real test bot's browser runner. */
import { JSDOM } from 'jsdom'

export interface SpecStep {
  name: string
  type: 'api' | 'ui'
  request?: { method: string; path: string; json?: unknown }
  expect?: unknown
  do?: Array<Record<string, unknown>>
}
export interface Spec {
  steps: SpecStep[]
}
export interface StepResult {
  name: string
  ok: boolean
  detail?: string
}

const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))

function fill<T>(value: T, rand: string): T {
  return JSON.parse(JSON.stringify(value).replaceAll('{{rand}}', rand)) as T
}

export async function runSpec(spec: Spec, baseUrl: string): Promise<StepResult[]> {
  const rand = Math.random().toString(36).slice(2, 10)
  const out: StepResult[] = []
  for (const raw of spec.steps) {
    const step = fill(raw, rand)
    try {
      out.push({ name: step.name, ok: true, ...(await runStep(step, baseUrl)) })
    } catch (error) {
      out.push({ name: step.name, ok: false, detail: (error as Error).message })
    }
  }
  return out
}

async function runStep(step: SpecStep, base: string): Promise<{ detail?: string }> {
  if (step.type === 'api') {
    const r = step.request!
    const res = await fetch(base + r.path, { method: r.method, ...(r.json !== undefined ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(r.json) } : {}) })
    const text = await res.text()
    const e = (step.expect ?? {}) as { status?: number; bodyContains?: string }
    if (e.status !== undefined && res.status !== e.status) throw new Error(`expected status ${e.status}, got ${res.status}`)
    if (e.bodyContains && !text.includes(e.bodyContains)) throw new Error(`body does not contain "${e.bodyContains}"`)
    return {}
  }
  const dom = await JSDOM.fromURL(base + '/', {
    runScripts: 'dangerously',
    resources: 'usable',
    pretendToBeVisual: true,
    beforeParse(window) {
      window.fetch = ((u: string, init?: RequestInit) => fetch(new URL(u, base), init)) as typeof fetch
    }
  })
  try {
    const doc = dom.window.document
    await sleep(300) // let the page script run its first load
    for (const action of step.do ?? []) {
      if (typeof action.goto === 'string') {
        // single-page toy: only "/" is supported by this stand-in
        continue
      }
      if (action.fill) {
        const f = action.fill as { selector: string; text: string }
        const el = doc.querySelector(f.selector)
        if (!el) throw new Error(`no element ${f.selector}`)
        el.value = f.text
        el.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
      }
      if (typeof action.click === 'string') {
        const el = doc.querySelector(action.click)
        if (!el) throw new Error(`no element ${action.click}`)
        el.click()
      }
      if (typeof action.wait === 'number') await sleep(action.wait)
    }
    for (const e of (step.expect ?? []) as Array<{ selector: string; text?: string; containsText?: string; count?: number; timeoutMs?: number }>) {
      const deadline = Date.now() + (e.timeoutMs ?? 2000)
      for (;;) {
        const els = [...doc.querySelectorAll(e.selector)]
        const ok = (e.text === undefined || els.some(x => x.textContent?.trim() === e.text)) && (e.containsText === undefined || els.some(x => x.textContent?.includes(e.containsText!))) && (e.count === undefined || els.length === e.count)
        if (ok) break
        if (Date.now() > deadline) throw new Error(`${e.selector}: expected ${JSON.stringify({ text: e.text, containsText: e.containsText, count: e.count })}; found ${els.length} element(s)${els[0] ? ` e.g. "${els[0].textContent?.trim().slice(0, 60)}"` : ''}`)
        await sleep(100)
      }
    }
    return {}
  } finally {
    dom.window.close()
  }
}
