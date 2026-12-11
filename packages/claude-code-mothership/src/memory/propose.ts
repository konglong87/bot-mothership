import { createHash } from 'node:crypto'
import type { MothershipClient } from '../client.ts'
import type { Log } from '../home.ts'
import type { MemoryConfig } from './config.ts'
import { hasSensitive } from './redact.ts'
import { normalizeScope, stripScopePrefix } from './scope.ts'
import type { MemoryScope } from './scope.ts'
import { normalizeText, readMemoryState, textFp, updateMemoryState } from './state.ts'
import { readLocalEntries, writeProposalsFile } from './team.ts'

/** 团队记忆 本机 → 母舰：人写（source = person，母舰直接生效）和模型提议（source = bot，进待批准）共用这一个入口。 */

export type ProposeOutcome =
  | { ok: true; status: 'applied' | 'pending'; proposalId: string; duplicate: boolean; message: string }
  | { ok: false; reason: 'empty' | 'too-long' | 'topic-too-long' | 'sensitive' | 'exists' | 'already-proposed' | 'rejected' | 'bad-scope'; message: string }

const STATUS_ZH = { pending: '待批准', applied: '已生效', rejected: '已拒绝' } as const

/** 幂等键：同一个 bot、同一来源、同样正文 = 同一个键，重试和重复提交母舰只收一次。 */
export const proposalKey = (botId: string, source: 'person' | 'bot', text: string): string => `cc-${botId}-${source}-${createHash('sha256').update(normalizeText(text)).digest('hex').slice(0, 16)}`

export async function proposeTeamMemoryText(o: { client: MothershipClient; config: MemoryConfig; text: string; topic?: string | undefined; scope?: MemoryScope | undefined; source: 'person' | 'bot'; log?: Log }): Promise<ProposeOutcome> {
  const text = stripScopePrefix(o.text.trim()).trim() // 本机目录里的条目文字带「【适用：…】」前缀，复制过来的话先去掉
  const scope = normalizeScope(o.scope)
  const topic = o.topic?.trim() || undefined
  if (!text) return { ok: false, reason: 'empty', message: '内容是空的，没有提交。' }
  if (Array.from(text).length > o.config.maxTextChars) return { ok: false, reason: 'too-long', message: `正文最多 ${o.config.maxTextChars} 字（现在 ${Array.from(text).length} 字），请拆成几条短的再提交。` }
  if (topic && Array.from(topic).length > o.config.maxTopicChars) return { ok: false, reason: 'topic-too-long', message: `主题最多 ${o.config.maxTopicChars} 字。` }
  // 宁可拒绝也不悄悄改写：改了的话，人看到的和实际提交的就不一样了
  if (hasSensitive(text) || (topic && hasSensitive(topic))) return { ok: false, reason: 'sensitive', message: '内容里像有密钥、身份证号、手机号或银行卡号，没有提交。请去掉这些再试（团队记忆是全队都能看到的）。' }

  const fp = textFp(text)
  const home = o.config.home()
  if (readLocalEntries(home).some(e => textFp(stripScopePrefix(e.text)) === fp)) return { ok: false, reason: 'exists', message: '团队记忆里已经有同样的内容，没有重复提交。' }
  const prior = Object.entries(readMemoryState().proposals).find(([, r]) => r.fp === fp && r.source === o.source)
  if (prior) {
    const [id, r] = prior
    return r.status === 'rejected'
      ? { ok: false, reason: 'rejected', message: `这条之前提议过，被拒绝了（${id}${r.reason ? `，理由：${r.reason}` : ''}）。要改写后再提。` }
      : { ok: false, reason: 'already-proposed', message: `这条已经提议过了（${id}，${STATUS_ZH[r.status]}）。` }
  }

  const res = (await o.client.proposeTeamMemory({ text, ...(topic ? { topic } : {}), ...(scope ? { scope } : {}), source: o.source }, proposalKey(o.client.botId, o.source, text))) as { proposalId?: unknown; status?: unknown; reason?: unknown; duplicate?: unknown } | undefined
  const proposalId = typeof res?.proposalId === 'string' ? res.proposalId : ''
  const status = res?.status === 'applied' || res?.status === 'rejected' ? res.status : 'pending'
  const reason = typeof res?.reason === 'string' && res.reason ? res.reason : undefined
  const at = new Date().toISOString()
  const id = proposalId || `local-${fp}`
  const next = await updateMemoryState(s => {
    s.proposals[id] = { text: Array.from(text).slice(0, 300).join(''), ...(topic ? { topic } : {}), source: o.source, status, ...(reason ? { reason } : {}), at, fp }
    for (const k of Object.keys(s.proposals).sort((a, b) => s.proposals[a]!.at.localeCompare(s.proposals[b]!.at)).slice(0, -100)) delete s.proposals[k]
  })
  writeProposalsFile(home, next)
  o.log?.({ ev: 'memory.team.propose', proposalId: id, source: o.source, status, duplicate: res?.duplicate === true })
  if (status === 'rejected') return reason === 'BAD_SCOPE' ? { ok: false, reason: 'bad-scope', message: '母舰没有收：适用范围不合规（仓库名、端标签 [a-z0-9_-]、角色要在角色清单里）。改好再提。' } : { ok: false, reason: 'rejected', message: `母舰没有收：${reason ?? '被拒绝'}。` }
  return {
    ok: true,
    status,
    proposalId: id,
    duplicate: res?.duplicate === true,
    message: status === 'applied' ? `已加入团队记忆（${id}），下次同步后全队都能读到。` : `已提交（${id}），等管理员批准；结果会写进 ${home}/team-memory/proposals.md。`
  }
}
