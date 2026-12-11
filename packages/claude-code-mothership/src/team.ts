import { z } from 'zod'
import type { MothershipClient } from './client.ts'
import type { LocalTool } from './extensions.ts'

/**
 * 团队的文字版：成员（谁在线、谁在忙）和任务（看板各列）。数据来自母舰的 GET /v1/panel/views/<视图>，
 * 和 DS Bot 右侧栏「母舰」标签页是同一份；只有元数据（标题、状态、标签），没有正文。给 /team 命令用。
 */

interface PanelItem {
  id: string
  title: string
  subtitle?: string
  column?: string
  status: { kind: string; label: string }
  badges: Array<{ text: string }>
}
interface PanelView {
  columns?: Array<{ id: string; title: string }>
  items: PanelItem[]
}

type Fetched = { ok: true; view: PanelView } | { ok: false; status: number }

async function fetchView(client: MothershipClient, id: 'members' | 'tasks', filter: string, q: string | undefined): Promise<Fetched> {
  const query = new URLSearchParams({ filter })
  if (q) query.set('q', q)
  try {
    const res = await client.authedFetch(`${client.url}/v1/panel/views/${id}?${query}`, { signal: AbortSignal.timeout(10_000) })
    if (!res.ok) return { ok: false, status: res.status }
    const body = (await res.json().catch(() => undefined)) as { items?: unknown } | undefined
    return body && Array.isArray(body.items) ? { ok: true, view: body as unknown as PanelView } : { ok: false, status: 502 }
  } catch {
    return { ok: false, status: 0 }
  }
}

const tags = (item: PanelItem): string => (item.badges.length ? ` · [${item.badges.map(b => b.text).join(' / ')}]` : '')

function membersText(v: PanelView): string {
  if (!v.items.length) return '成员：现在没有。'
  const count = (kind: string) => v.items.filter(i => i.status.kind === kind).length
  const lines = v.items.map(i => `- ${i.title} · ${i.status.label}${i.subtitle ? ` · ${i.subtitle}` : ''}${tags(i)}`)
  return [`成员（${v.items.length} 个：在线 ${count('online')}，忙 ${count('busy')}，离线 ${count('offline')}）`, ...lines].join('\n')
}

function tasksText(v: PanelView): string {
  if (!v.items.length) return '任务：现在没有。'
  const groups = (v.columns ?? []).map(c => ({ title: c.title, items: v.items.filter(i => i.column === c.id) })).filter(g => g.items.length)
  const lines = groups.flatMap(g => [`${g.title}（${g.items.length}）`, ...g.items.map(i => `- ${i.title}（${i.id}）${i.subtitle ? ` · ${i.subtitle}` : ` · ${i.status.label}`}${tags(i)}`)])
  return [`任务（${v.items.length} 个）`, ...lines].join('\n')
}

export async function teamReport(client: MothershipClient, args: { view?: 'members' | 'tasks' | 'all'; filter?: 'mine' | 'all'; q?: string }): Promise<string> {
  const want = args.view ?? 'all'
  const parts: string[] = []
  for (const id of ['members', 'tasks'] as const) {
    if (want !== 'all' && want !== id) continue
    const name = id === 'members' ? '成员' : '任务'
    const r = await fetchView(client, id, args.filter ?? (id === 'tasks' ? 'mine' : 'all'), args.q)
    if (r.ok) parts.push(id === 'members' ? membersText(r.view) : tasksText(r.view))
    else if (r.status === 404 || r.status === 405) return '这个母舰还不支持团队视图（需要升级到带右侧栏视图的版本）。请管理员升级母舰。'
    else parts.push(`${name}：读不到（HTTP ${r.status}），用 mothership_status 看看连接。`)
  }
  return parts.join('\n\n')
}

export function teamTools(): LocalTool[] {
  return [
    {
      name: 'mothership_team',
      description: '看团队：成员（谁在线、谁在忙、在做什么）和任务看板（待办 / 进行中 / 等人 / 完成 / 失败）的文字版，和 DS Bot 右侧栏「母舰」标签页是同一份数据，只有元数据没有正文。 / Who is online or busy, and the task board, as text.',
      inputSchema: {
        view: z.enum(['members', 'tasks', 'all']).optional().describe('看哪一部分，默认 all（成员和任务都看）'),
        filter: z.enum(['mine', 'all']).optional().describe('mine = 只看和我有关的，all = 全部；默认：成员看全部，任务只看和我有关的'),
        q: z.string().max(100).optional().describe('关键词（名字、编号、标题、标签）')
      },
      async handler(args: { view?: 'members' | 'tasks' | 'all'; filter?: 'mine' | 'all'; q?: string }, ctx: { client: MothershipClient }) {
        return { text: await teamReport(ctx.client, args ?? {}) }
      }
    }
  ]
}
