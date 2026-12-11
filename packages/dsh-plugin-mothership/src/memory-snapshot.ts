import { createHash } from 'node:crypto'
import type { DsBotClient } from './dsbot.ts'
import type { MothershipClient } from './mothership.ts'
import type { PluginStore } from './store.ts'
import { HttpFailure } from './types.ts'
import type { DsMemoryEntry, Log, MemberSettings } from './types.ts'

/**
 * 每日记忆快照：每天到设定时间（默认 21:00，本机时区），把 bot 的个人记忆整理成一份 Markdown 交给母舰。
 *   不调模型：整理（合并重复）是 ds-bot 自己的每日整理，这里只是把现在的记忆原样排版；
 *   当天没变化（内容和上一份一样）就跳过；错过了时间（电脑关着）就在下次启动时补交那一天的；
 *   同一天重复交，母舰只留最新的一份。
 * 谁能看（private 默认 / team）和几点交由母舰上这个 bot 的设置管（GET /v1/me/settings 的 snapshot）；母舰太旧没有这个字段就什么都不做。
 */

const pad = (n: number) => String(n).padStart(2, '0')

/** 本机时区的日期 YYYY-MM-DD。 */
export const localDate = (d: Date): string => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`

/**
 * 现在该交哪一天的快照（没有 = 现在不用交）。「那一天的点」= 当天的 at（HH:MM）：
 *   过了今天的点 → 今天那一份；还没到今天的点 → 昨天那一份（昨天的点错过了才会补）；
 *   lastDate（上次处理到哪一天）已经 ≥ 那一天就不用交。
 *   第一次启用（没有 lastDate）：只认今天的点，不回头补昨天。
 */
export function dueSlot(now: Date, at: string, lastDate: string | undefined): string | undefined {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(at)
  if (!m) return undefined
  const passed = now.getHours() * 60 + now.getMinutes() >= Number(m[1]) * 60 + Number(m[2])
  const today = localDate(now)
  if (lastDate === undefined) return passed ? today : undefined
  const slot = passed ? today : localDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1))
  return lastDate < slot ? slot : undefined
}

/** 母舰收的快照正文最多 64 KB；留一点余量给 JSON 转义和「已截断」那句话。 */
export const MAX_SNAPSHOT_BYTES = 60 * 1024

const render = (date: string, entries: readonly DsMemoryEntry[], total: number, note: string): string => {
  const groups = new Map<string, string[]>()
  for (const e of entries) {
    const topic = e.topic?.trim() || '未分类'
    groups.set(topic, [...(groups.get(topic) ?? []), e.text.trim()])
  }
  const body = [...groups].map(([topic, texts]) => `## ${topic}\n\n${texts.map(t => `- ${t.replace(/\n/g, '\n  ')}`).join('\n')}\n`).join('\n')
  return `# 记忆快照 · ${date}\n\n共 ${total} 条\n\n${note}${body}`
}

/**
 * 个人记忆 → Markdown：按主题分组（没主题的放「未分类」），多行条目缩进。
 * 超过 maxBytes 就从后面整条整条去掉，并写明「已截断」和总条数（母舰收不下太大的，收不下会反复重试）。
 * 指纹只看内容（和日期、条目 id 无关；按全部条目算，截断不影响），用来判断「没变化」。
 */
export function buildSnapshot(date: string, entries: readonly DsMemoryEntry[], maxBytes = MAX_SNAPSHOT_BYTES): { markdown: string; entries: number; hash: string } {
  const total = entries.length
  const bytes = (md: string) => Buffer.byteLength(md, 'utf8')
  let markdown = render(date, entries, total, '')
  if (bytes(markdown) > maxBytes) {
    const withNote = (k: number) => render(date, entries.slice(0, k), total, `> 已截断：快照太大，只显示前 ${k} 条，共 ${total} 条。\n\n`)
    let lo = 0
    let hi = total
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2)
      if (bytes(withNote(mid)) <= maxBytes) lo = mid
      else hi = mid - 1
    }
    markdown = withNote(lo)
  }
  const hash = createHash('sha256')
    .update(JSON.stringify(entries.map(e => [e.topic?.trim() || '', e.text.trim()]).sort((a, b) => (a[0]! + '\0' + a[1]!).localeCompare(b[0]! + '\0' + b[1]!))))
    .digest('hex')
  return { markdown, entries: total, hash }
}

/** rejected = 母舰拒收这一份（太大 413 / 不合法 400）：当天算处理过了，不再重试。 */
export type SnapshotOutcome = 'unsupported' | 'disabled' | 'not-due' | 'unchanged' | 'submitted' | 'rejected'

export interface SnapshotJobDeps {
  store: PluginStore
  /** 状态文件的键（本机 bot 的配置名）。 */
  stateKey: string
  ds: Pick<DsBotClient, 'botMemory'>
  mothership: Pick<MothershipClient, 'settingsGet' | 'snapshotPut'>
  getToken: () => string
  now?: () => Date
  log?: Log
  /** 母舰上的设置缓存多久（毫秒，默认 10 分钟）：不用每个周期都问一次。 */
  settingsTtlMs?: number
}

export function createSnapshotJob(d: SnapshotJobDeps): { tick: (dsBotId: string) => Promise<SnapshotOutcome> } {
  const now = d.now ?? (() => new Date())
  const log = d.log ?? (() => {})
  const ttl = d.settingsTtlMs ?? 600_000
  let cached: { at: number; value: MemberSettings['snapshot'] } | undefined

  async function settings(): Promise<MemberSettings['snapshot']> {
    if (cached && now().getTime() - cached.at < ttl) return cached.value
    const value = (await d.mothership.settingsGet(d.getToken())).snapshot
    cached = { at: now().getTime(), value }
    return value
  }

  /** 同时只跑一次：周期任务和「上线」触发的那次撞在一起时，后来的等前一次的结果（不然两次都看到「还没交」，各交一份）。 */
  let running: Promise<SnapshotOutcome> | undefined
  const run = async (dsBotId: string): Promise<SnapshotOutcome> => {
    const cfg = await settings()
    if (!cfg) return 'unsupported' // 母舰太旧：没有这个功能
    if (!cfg.enabled) return 'disabled'
    const state = d.store.loadSnapshotState(d.stateKey)
    const date = dueSlot(now(), cfg.at, state.lastDate)
    if (!date) return 'not-due'
    const snap = buildSnapshot(date, await d.ds.botMemory(dsBotId))
    // 和上一份一样：不交，只记下这一天处理过了（今天不会再算一遍）。记忆清空了（0 条）也交一份空的，母舰那边才看得出来是清空而不是没交
    if (snap.hash === state.lastHash) {
      d.store.saveSnapshotState(d.stateKey, { ...state, lastDate: date })
      return 'unchanged'
    }
    try {
      await d.mothership.snapshotPut(d.getToken(), date, { markdown: snap.markdown, entries: snap.entries })
    } catch (error) {
      if (error instanceof HttpFailure && error.status === 404) {
        cached = undefined // 母舰升级后马上重新问
        log({ ev: 'memory.snapshot.unsupported', hint: '母舰没有记忆快照接口（404），暂不交快照' })
        return 'unsupported'
      }
      if (error instanceof HttpFailure && (error.status === 413 || error.status === 400)) {
        // 母舰拒收这一份：重试也不会好。当天算处理过了，下一天再来；记一条日志让人知道
        d.store.saveSnapshotState(d.stateKey, { ...state, lastDate: date })
        log({ ev: 'memory.snapshot.rejected', date, status: error.status, bytes: Buffer.byteLength(snap.markdown, 'utf8') })
        return 'rejected'
      }
      throw error
    }
    d.store.saveSnapshotState(d.stateKey, { lastDate: date, lastHash: snap.hash })
    log({ ev: 'memory.snapshot.submitted', date, entries: snap.entries })
    return 'submitted'
  }

  return {
    tick(dsBotId) {
      running ??= run(dsBotId).finally(() => {
        running = undefined
      })
      return running
    }
  }
}
