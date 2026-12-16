/**
 * 假管理接口：按 `API.md` 实现 `/admin/v1/*`，带示例数据，同时把 `public/` 挂在 `/admin/`。
 * 用来在浏览器里把每个页面和操作走通，也给自动化检查当后端。数据都在内存里，重启就还原。
 *
 *   node dev/fake-admin.mjs [--port 18701] [--token <管理员令牌>] [--admin <管理员名字>] [--no-approver] [--seats] [--applications] [--relay] [--cards] [--artifacts] [--view-free] [--branding '{"name":"星河","color":"#7a5cc9"}']
 *   --seats：多造 14 个 bot（共 21 个，各种状态、5 个以上角色），看「座位」视图用
 *   --applications：多造几条「加入申请」和一条多人邀请，看「待批准」页和邀请列表用
 *   --artifacts：多造一条接力链路的共享空间文件（资料、MR 差异、审核、合并、部署、带截图的测试结论），看「看内容」卡片和列表的分组用
 *   --view-free：打开「测试期：看正文免填理由」（真母舰默认就是打开的；假接口默认关，免得老测试的理由弹窗对不上）
 *   --cards：造两个仓库的交付卡（acme/demo-app 有生效版本和待确认草稿，acme/shop-web 只有校验没过的草稿），看「仓库交付设置」页用
 *   --relay：多造接力仓库的工作项、待确认的关卡、接力设置和「接力实况」的示例链路（顺向、打回再顺向、排队、转人），看「接力实况」页和工作项详情里的实况图用
 *
 * 只监听 127.0.0.1。不传 --token 就每次启动随机生成一个并打印出来。
 */
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { deflateSync } from 'node:zlib'
import http from 'node:http'
import { dirname, extname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkDraft, clean, toDraft } from '../public/js/views/task-template-model.js'
import { addSeatDemoBots, buildApplyDemo, buildArtifactsDemo, buildPromptDemo, buildRelayGraphs, buildRelayHandoffs, buildRelayInbox, buildSampleState, buildWorkItems } from './fake-data.mjs'

const PUBLIC_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'public')
const LEGACY_ROLES = { requirement: '需求', design: '设计', dev: '开发' }
const TRUSTS = ['hosted', 'local', 'external']
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json; charset=utf-8' }

/** 示例截图（320×200 的纯色 PNG，上面一条红色「报错」横条），假接口的 GET /attachments/<id> 返回它。 */
function demoPng() {
  const w = 320
  const h = 200
  const raw = Buffer.alloc((w * 3 + 1) * h)
  for (let y = 0; y < h; y++) {
    const row = y * (w * 3 + 1)
    for (let x = 0; x < w; x++) {
      const bar = y > 70 && y < 110 && x > 30 && x < 290
      raw[row + 1 + x * 3] = bar ? 220 : 236
      raw[row + 2 + x * 3] = bar ? 70 : 240
      raw[row + 3 + x * 3] = bar ? 60 : 246
    }
  }
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    return c >>> 0
  })
  const crc = buf => {
    let c = 0xffffffff
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8)
    return (c ^ 0xffffffff) >>> 0
  }
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data])
    const out = Buffer.alloc(body.length + 8)
    out.writeUInt32BE(data.length, 0)
    body.copy(out, 4)
    out.writeUInt32BE(crc(body), body.length + 4)
    return out
  }
  const head = Buffer.alloc(13)
  head.writeUInt32BE(w, 0)
  head.writeUInt32BE(h, 4)
  head[8] = 8
  head[9] = 2
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}

class ApiError extends Error {
  constructor(status, error, message, extra = {}) {
    super(message)
    this.status = status
    this.error = error
    this.extra = extra
  }
}
const bad = message => new ApiError(400, 'bad_request', message)
const notFound = message => new ApiError(404, 'not_found', message)
const conflict = message => new ApiError(409, 'conflict', message)

const hash = text => createHash('sha256').update(text).digest()

export async function startFakeAdmin(options = {}) {
  const token = options.token ?? randomBytes(18).toString('base64url')
  const adminName = options.admin ?? 'demo-admin'
  const approvers = options.approvers ?? [adminName]
  const now = options.now ?? (() => new Date())
  const state = buildSampleState(now().getTime())
  if (options.seats) addSeatDemoBots(state, now().getTime())
  if (options.artifactsDemo) state.artifacts.push(...buildArtifactsDemo(now().getTime()))
  const applyDemo = options.applications ? buildApplyDemo(now().getTime()) : null
  if (applyDemo) state.devices.push(...applyDemo.devices)
  const tokenHash = hash(token)
  /** 测试用：让下一个（或接下来 N 个）管理接口请求直接失败 / 变慢。 */
  const inject = { failNext: null, delayMs: 0 }
  /** 测试用：收到过的请求（方法、路径、鉴权头是否对），断言页面的调用用。 */
  const requests = []

  const iso = () => now().toISOString()
  const writeAudit = (kind, data = {}) => state.audit.push({ at: iso(), kind, actor: { kind: 'person', id: adminName }, admin: adminName, ...data })

  // ---------- 派生 ----------
  const pausedOf = bot => {
    const k = state.kill
    const b = k.bots.find(x => x.target === bot.id)
    if (b) return { scope: 'bot', reason: b.reason, by: b.by, at: b.at }
    const o = k.owners.find(x => x.target === bot.owner)
    if (o) return { scope: 'owner', reason: o.reason, by: o.by, at: o.at }
    if (k.global) return { scope: 'global', reason: k.global.reason, by: k.global.by, at: k.global.at }
    return null
  }
  // ---------- 人（bot 的主人）：编号 = bot 上的 owner，显示名默认等于编号 ----------
  const peopleStore = new Map()
  let publicBase = () => 'http://127.0.0.1'
  const ensurePerson = (id, displayName) => {
    const at = iso()
    const cur = peopleStore.get(id)
    if (!cur) peopleStore.set(id, { id, displayName: displayName ?? id, createdAt: at, updatedAt: at })
    else if (displayName !== undefined && displayName !== cur.displayName) Object.assign(cur, { displayName, updatedAt: at })
    return peopleStore.get(id)
  }
  for (const b of [...state.bots].sort((x, y) => x.createdAt.localeCompare(y.createdAt))) if (!peopleStore.has(b.owner)) peopleStore.set(b.owner, { id: b.owner, displayName: b.owner, createdAt: b.createdAt, updatedAt: b.createdAt })
  const nameOf = id => peopleStore.get(id)?.displayName ?? id
  const personName = raw => {
    if (typeof raw !== 'string') throw bad('显示名要是文字')
    const name = raw.trim()
    const n = [...name].length
    if (n < 1 || n > 32) throw bad(`显示名要 1～32 个字（去掉首尾空格后），现在是 ${n} 个`)
    if (/[\u0000-\u001f\u007f-\u009f]/.test(name)) throw bad('显示名里不能有控制字符')
    return name
  }
  const view = bot => {
    const online = bot.status === 'active' && bot.lease !== null
    const open = (state.presence[bot.id] ?? []).find(x => x.to === null)
    const pending = {
      devices: state.devices.filter(d => effectiveDevice(d).status === 'pending' && d.wantBotId === bot.id).length,
      roleRequests: state.roleRequests.filter(r => r.status === 'pending' && r.botId === bot.id).length,
      proposals: state.proposals.filter(p => p.status === 'pending' && p.via === bot.id).length
    }
    const set = settingsOf(bot.id)
    const dispatch = { pickup: set.pickup, wakeBudget: set.wakeBudget ?? null, limit: set.wakeBudget ?? wakeDefault.value, wakesToday: state.wakes?.[bot.id] ?? 0 }
    return { ...bot, clientKind: bot.clientKind ?? 'ds-bot', ownerName: nameOf(bot.owner), avatar: bot.avatar ?? null, roleLabel: roleLabelOf(bot.role), online, connectedSince: online ? (open?.from ?? null) : null, paused: pausedOf(bot), pending, dispatch }
  }
  const roleLabelOf = key => state.roles.find(r => r.key === key)?.label ?? LEGACY_ROLES[key] ?? key
  const roleKnown = key => state.roles.some(r => r.key === key) || key in LEGACY_ROLES
  const isCritical = key => key === 'review' || state.roles.find(r => r.key === key)?.step === 'review'
  const effectiveDevice = d => (d.status === 'pending' && Date.parse(d.expiresAt) < now().getTime() ? { ...d, status: 'expired' } : d)
  // 加入申请的建议编号：和母舰一样（ASCII 名字 → 小写连字符；有汉字 → m-xxxx；撞了加后缀）
  const slugOwner = name => {
    const t = name.trim()
    if (!/^[\x20-\x7e]+$/.test(t)) return null
    const slug = t.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/g, '')
    return slug || null
  }
  const shortId = seed => `m-${(createHash('sha256').update(seed).digest().readUInt32BE(0) % 36 ** 4).toString(36).padStart(4, '0')}`
  const ownerTaken = id => peopleStore.has(id) || state.bots.some(b => b.owner === id)
  const suggestFor = d => {
    const invite = d.inviteId ? state.invites.find(i => i.id === d.inviteId) : undefined
    let owner = invite?.owner || ''
    if (!owner) {
      const slug = slugOwner(d.applicantName)
      if (slug) owner = !ownerTaken(slug) ? slug : (Array.from({ length: 998 }, (_, n) => `${slug}-${n + 2}`).find(id => !ownerTaken(id)) ?? slug)
      else owner = Array.from({ length: 1000 }, (_, n) => shortId(n === 0 ? d.userCode : `${d.userCode}#${n}`)).find(id => !ownerTaken(id))
    }
    let botId = invite?.botId || d.wantBotId || `${owner}-bot`
    if (!invite?.botId && !d.wantBotId) for (let n = 2; state.bots.some(b => b.id === botId); n += 1) botId = `${owner}-bot-${n}`
    return { owner, ownerName: d.applicantName, botId, role: d.role ?? invite?.role ?? null, sameNameOwners: [...peopleStore.values()].filter(p => p.displayName === d.applicantName).map(p => p.id) }
  }
  const defaultRoleKey = () => (state.roles.find(r => r.step !== 'review') ?? state.roles[0])?.key ?? null
  const deviceView = d => {
    const e = effectiveDevice(d)
    const apply = e.mode === 'apply' && !!e.applicantName
    return {
      mode: 'cli', applicantName: null, machine: null, inviteId: null, denyReason: null, clientKind: 'ds-bot', ...e,
      inviteNote: e.inviteId ? (state.invites.find(i => i.id === e.inviteId)?.note ?? null) : null,
      suggested: apply && e.status === 'pending' ? suggestFor(e) : null,
      defaultRole: defaultRoleKey(),
      wantBotExists: e.wantBotId ? state.bots.some(b => b.id === e.wantBotId && b.status !== 'revoked') : false
    }
  }
  /** 同母舰：整理范围（去重、排序、空 = null），不合法 400。 */
  const parseScope = raw => {
    if (raw === undefined || raw === null) return null
    if (typeof raw !== 'object' || Array.isArray(raw)) throw bad('scope 要是对象：{ repos?, tags?, roles? }')
    const out = {}
    for (const [k, re] of [['repos', /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/], ['tags', /^[a-z0-9][a-z0-9_-]{0,19}$/], ['roles', /^[A-Za-z0-9_-]{1,64}$/]]) {
      const v = raw[k]
      if (v === undefined || v === null) continue
      if (!Array.isArray(v) || v.length > 10 || v.some(x => typeof x !== 'string' || !re.test(x) || x.includes('..'))) throw bad(`scope.${k} 不合法`)
      if (k === 'roles' && v.some(x => !roleKnown(x))) throw bad(`scope.roles 里有不认识的角色`)
      if (v.length) out[k] = [...new Set(v)].sort()
    }
    for (const k of Object.keys(raw)) if (!['repos', 'tags', 'roles'].includes(k)) throw bad(`scope 里不认识的项：${k}`)
    return Object.keys(out).length ? out : null
  }
  const currentEntries = () => {
    const map = new Map()
    for (const e of [...state.entries].sort((a, b) => a.seq - b.seq)) {
      if (e.op === 'remove') map.delete(e.key)
      else map.set(e.key, { key: e.key, topic: e.topic, text: e.text, by: e.by, approvedBy: e.approvedBy, seq: e.seq, at: e.at, scope: e.scope ?? null })
    }
    return [...map.values()].sort((a, b) => a.key.localeCompare(b.key, 'en', { numeric: true }))
  }
  const proposalView = p => {
    const cur = p.op === 'add' ? undefined : currentEntries().find(e => e.key === p.key)
    return { ...p, ...(cur ? { current: { topic: cur.topic, text: cur.text } } : {}) }
  }
  const startOfToday = () => {
    const d = now()
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).toISOString()
  }
  const killView = () => ({ global: state.kill.global, owners: state.kill.owners.map(o => ({ ...o, targetName: nameOf(o.target) })), bots: [...state.kill.bots] })
  /** 假的「自动推」：从交接里取这个 bot 做过的仓库（假数据里交接没带仓库，就用看板卡片的 repo）。 */
  const botReposView = id => {
    const auto = []
    for (const c of workItems()) if (c.repo && c.assignee?.id === id && !auto.some(a => a.repo === c.repo)) auto.push({ repo: c.repo, lastAt: c.updatedAt, active: c.stage !== 'done' && c.stage !== 'live' })
    const manual = state.botRepos[id] ?? {}
    const added = Object.keys(manual).filter(r => manual[r] === 'add').sort()
    const excluded = Object.keys(manual).filter(r => manual[r] === 'exclude').sort()
    return { auto, added, excluded, effective: [...new Set([...auto.map(a => a.repo), ...added])].filter(r => !excluded.includes(r)).sort() }
  }
  const botOrThrow = id => state.bots.find(b => b.id === id) ?? (() => { throw notFound(`没有这个 bot：${id}`) })()
  const reasonOf = body => (typeof body?.reason === 'string' && body.reason.trim() ? { reason: body.reason.trim() } : {})


  // ---------- 看板（工作项）：卡片是固定的示例；「等人确认」的卡在对应文件被确认以后转成「进行中」 ----------
  const workItemData = (state.workItems = buildWorkItems(now().getTime(), { relay: !!options.relay }))
  // 接力：关卡和后台「接力设置」（假数据：一个待确认的合并关卡、一个自动放行的部署关卡、一个测试仓库）
  state.gates = !options.relay ? [] : [
    { id: 'GT-REQ-0030-1', project: 'pilot', workItem: 'REQ-0030', kind: 'merge', state: 'pending', auto: false, repo: 'Toy/relay-toy', mr: '!204', sha: 'a1b2c3d4e5f60718', reviewRef: 'REQ-0030/review@v1', env: 'test', testBranch: 'dev-test', createdAt: iso(now().getTime() - 4 * 60_000), updatedAt: iso(now().getTime() - 4 * 60_000) },
    { id: 'GT-REQ-0031-2', project: 'pilot', workItem: 'REQ-0031', kind: 'deploy', state: 'confirmed', auto: true, repo: 'Toy/relay-toy', mr: '!205', sha: 'f6e5d4c3b2a10987', mergeRef: 'REQ-0031/merge@v2', mergedSha: 'c0ffee1234567890', env: 'test', testBranch: 'dev-test', createdAt: iso(now().getTime() - 30 * 60_000), decidedAt: iso(now().getTime() - 30 * 60_000), decidedBy: 'auto', updatedAt: iso(now().getTime() - 30 * 60_000) }
  ]
  state.botRepos = { 'li-dev': { 'Toy/web-admin': 'add' } }
  state.deliveryCards = {}
  state.relayRepos = !options.relay ? {} : { 'Toy/relay-toy': { enabled: true, testBranch: 'dev-test', env: 'test', gates: { merge: 'human', deploy: 'auto' }, rounds: { test: 3 }, source: 'config' } }
  // 接力实况图：顺向（REQ-0030、0032）、打回再顺向（REQ-0031）、排队（0033）、3 轮后转人（0034）；测试可以直接改 state.relayGraphs 看图跟着变
  state.relayGraphs = !options.relay ? [] : buildRelayGraphs(now().getTime())
  if (options.relay) state.handoffs.push(...buildRelayHandoffs(now().getTime()))
  if (options.relay) state.inbox.push(...buildRelayInbox(now().getTime()))
  const TYPE_NAME = { requirement: '需求', design: '设计', plan: '方案' }
  const workItemView = card => {
    const ref = card.status.action?.type === 'confirm' ? card.status.action.ref : null
    const art = ref ? state.artifacts.find(a => a.ref === ref) : null
    if (!art || art.status === 'draft') return card
    const since = art.confirmedAt ?? iso()
    return { ...card, status: { kind: 'active', label: `${TYPE_NAME[art.type] ?? art.type} v${art.version} 已确认`, reason: '已确认，等下游 bot 接手', since, action: null, waitingFor: null }, updatedAt: since }
  }
  const workItems = () => workItemData.cards.map(workItemView)

  // ---------- 路由 ----------
  const routes = []
  const route = (method, pattern, handler) => routes.push({ method, re: new RegExp(`^${pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)')}$`), handler })

  route('GET', '/overview', () => {
    const since = startOfToday()
    const today = state.messages.filter(m => m.createdAt >= since)
    return {
      now: iso(),
      admin: { name: adminName, canApproveMemory: approvers.includes(adminName) },
      bots: {
        total: state.bots.length,
        active: state.bots.filter(b => b.status === 'active').length,
        online: state.bots.filter(b => view(b).online).length,
        disabled: state.bots.filter(b => b.status === 'disabled').length,
        revoked: state.bots.filter(b => b.status === 'revoked').length
      },
      today: { since, messages: today.length, wakeups: today.reduce((n, m) => n + m.attempts, 0) },
      deadLetters: state.messages.filter(m => m.status === 'dead').length,
      breakers: state.breakers.length,
      inbox: { unread: state.inbox.filter(m => !m.read).length },
      pending: {
        devices: state.devices.filter(d => effectiveDevice(d).status === 'pending').length,
        proposals: state.proposals.filter(p => p.status === 'pending').length,
        roleRequests: state.roleRequests.filter(r => r.status === 'pending').length,
        workItemsWaiting: workItems().filter(c => c.status.waitingFor === 'confirm').length,
        workItemsWaitingMerge: workItems().filter(c => c.status.waitingFor === 'merge').length,
        gates: state.gates.filter(g => g.state === 'pending').length
      },
      kill: killView(),
      viewing: { reasonOptional: viewing.value }
    }
  })

  route('GET', '/bots', ({ query }) => {
    let list = state.bots.map(view)
    for (const key of ['owner', 'role', 'trust', 'status']) if (query.get(key)) list = list.filter(b => b[key] === query.get(key))
    return { bots: list }
  })
  const botAction = (name, apply) =>
    route('POST', name === 'lease/release' ? '/bots/:id/lease/release' : `/bots/:id/${name}`, ({ params, body }) => {
      const bot = botOrThrow(params.id)
      apply(bot)
      writeAudit(`admin.bot.${name.replace('/', '.')}`, { botId: bot.id, ...reasonOf(body) })
      return { ok: true, bot: view(bot) }
    })
  botAction('disable', bot => {
    if (bot.status === 'revoked') throw conflict(`${bot.id} 的令牌已经吊销，不能再停用`)
    bot.status = 'disabled'
    bot.lease = null
  })
  botAction('enable', bot => {
    if (bot.status !== 'disabled') throw conflict(`${bot.id} 现在不是停用状态`)
    bot.status = 'active'
  })
  botAction('revoke', bot => {
    if (bot.status === 'revoked') throw conflict(`${bot.id} 已经吊销过了`)
    bot.status = 'revoked'
    bot.lease = null
  })
  botAction('lease/release', bot => {
    if (!bot.lease) throw conflict(`${bot.id} 现在没有租约`)
    bot.lease = null
  })

  // ---------- 周知（广播）和管理员收件箱 ----------
  const stateTone = r => r.status
  const statsOf = b => {
    const byStatus = { queued: 0, delivered: 0, read: 0, expired: 0, dead: 0, skipped: 0 }
    for (const r of b.recipients) byStatus[r.status] += 1
    const delivered = byStatus.delivered + byStatus.read
    return { recipients: b.recipients.length, delivered, read: byStatus.read, undelivered: b.recipients.length - delivered, byStatus }
  }
  const bcHead = b => ({ id: b.id, title: b.title || null, priority: b.priority, requireAck: b.requireAck, target: b.target, createdBy: b.createdBy, createdAt: b.createdAt, bodyChars: [...b.body].length, preview: [...b.body].slice(0, 80).join('') })
  const usableBots = () => state.bots.filter(b => b.status === 'active')
  const parseTarget = t => {
    if (!t || typeof t !== 'object' || Array.isArray(t)) throw bad('target 要是对象：{ all: true } | { roles: [] } | { owners: [] } | { bots: [] }')
    const keys = ['all', 'roles', 'owners', 'bots'].filter(k => t[k] !== undefined)
    if (keys.length !== 1) throw bad('target 只能给一种：all / roles / owners / bots')
    if (keys[0] === 'all') {
      if (t.all !== true) throw bad('target.all 只能是 true')
      return { all: true }
    }
    const list = t[keys[0]]
    if (!Array.isArray(list) || list.length === 0 || list.some(x => typeof x !== 'string' || !x.trim())) throw bad(`target.${keys[0]} 要是非空的文字数组`)
    const items = [...new Set(list.map(x => x.trim()))]
    if (keys[0] === 'roles') for (const r of items) if (!roleKnown(r)) throw bad(`没有这个角色：${r}`)
    return { [keys[0]]: items }
  }
  const resolveTarget = t => {
    const bots = usableBots()
    if (t.all) return bots
    if (t.roles) return bots.filter(b => t.roles.includes(b.role))
    if (t.owners) return bots.filter(b => t.owners.includes(b.owner))
    return t.bots.map(id => bots.find(b => b.id === id) ?? (() => { throw bad(`没有这个可用的 bot：${id}（不存在、已吊销、已停用或令牌已过期）`) })())
  }
  route('POST', '/broadcasts/preview', ({ body }) => {
    const bots = resolveTarget(parseTarget(body?.target))
    const recipients = bots.map(b => ({ id: b.id, displayName: b.displayName, owner: b.owner, ownerName: nameOf(b.owner), role: b.role, paused: pausedOf(b) !== null }))
    return { count: recipients.length, willSkip: recipients.filter(r => r.paused).length, recipients }
  })
  route('POST', '/broadcasts', ({ body }) => {
    const text = String(body?.body ?? '').trim()
    if (!text) throw bad('周知正文不能为空')
    if ([...text].length > 1000) throw bad('周知正文最多 1000 字')
    const title = String(body?.title ?? '').trim()
    if ([...title].length > 60) throw bad('标题最多 60 字')
    const priority = body?.priority ?? 'normal'
    if (!['normal', 'important'].includes(priority)) throw bad('priority 要是 normal 或 important')
    if (body?.requireAck !== undefined && typeof body.requireAck !== 'boolean') throw bad('requireAck 要是 true 或 false')
    const target = parseTarget(body?.target)
    const bots = resolveTarget(target)
    if (bots.length === 0) throw bad('没有符合条件的 bot，没有发出')
    const b = { id: `BC-${randomBytes(4).toString('hex')}`, title, body: text, priority, requireAck: body?.requireAck === true, target, createdBy: adminName, createdAt: iso(), recipients: [] }
    for (const bot of bots) {
      const paused = pausedOf(bot) !== null
      b.recipients.push({ botId: bot.id, status: paused ? 'skipped' : 'queued', messageId: paused ? null : `M-${b.id}-${bot.id}`, skippedReason: paused ? 'paused' : null, attempts: 0, deliveredAt: null, ackedAt: null, lastError: null })
    }
    state.broadcasts.push(b)
    const skipped = b.recipients.filter(r => r.status === 'skipped').length
    writeAudit('admin.broadcast.send', { broadcastId: b.id, target, recipients: bots.length, skipped, requireAck: b.requireAck, priority, bodyChars: [...text].length })
    return { broadcastId: b.id, recipients: bots.length, queued: bots.length - skipped, skipped }
  })
  route('GET', '/broadcasts', () => ({ broadcasts: [...state.broadcasts].reverse().map(b => ({ ...bcHead(b), stats: statsOf(b) })) }))
  const broadcastOrThrow = id => state.broadcasts.find(b => b.id === id) ?? (() => { throw notFound(`没有这次广播：${id}`) })()
  const detailOf = b => ({
    broadcast: { ...bcHead(b), body: b.body },
    stats: statsOf(b),
    recipients: b.recipients.map(r => ({ ...r, displayName: state.bots.find(x => x.id === r.botId)?.displayName ?? '', owner: state.bots.find(x => x.id === r.botId)?.owner ?? '', ownerName: nameOf(state.bots.find(x => x.id === r.botId)?.owner ?? ''), status: stateTone(r) })).sort((x, y) => x.botId.localeCompare(y.botId))
  })
  route('GET', '/broadcasts/:id', ({ params }) => detailOf(broadcastOrThrow(params.id)))
  route('POST', '/broadcasts/:id/resend', ({ params }) => {
    const b = broadcastOrThrow(params.id)
    let resent = 0
    let stillPaused = 0
    for (const r of b.recipients) {
      const bot = state.bots.find(x => x.id === r.botId)
      if (r.status === 'skipped') {
        if (!bot || bot.status !== 'active') continue
        if (pausedOf(bot)) { stillPaused += 1; continue }
        Object.assign(r, { status: 'queued', skippedReason: null, messageId: `M-${b.id}-${r.botId}` })
        resent += 1
      } else if (r.status === 'queued') resent += 1
      else if (r.status === 'expired' || r.status === 'dead') {
        Object.assign(r, { status: 'queued', attempts: 0, lastError: null })
        resent += 1
      }
    }
    writeAudit('admin.broadcast.resend', { broadcastId: b.id, resent, stillPaused })
    return { ok: true, resent, stillPaused, ...detailOf(b) }
  })

  route('GET', '/inbox', ({ query }) => {
    const person = query.get('person') || ''
    const unread = query.get('unread') === '1' || query.get('unread') === 'true'
    const limit = Math.min(Math.max(Number(query.get('limit') ?? 200) || 200, 1), 500)
    const rows = [...state.inbox].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).filter(m => (!person || m.person === person) && (!unread || !m.read))
    const tally = new Map()
    for (const m of state.inbox) {
      const t = tally.get(m.person) ?? { person: m.person, personName: nameOf(m.person), unread: 0, total: 0 }
      t.total += 1
      if (!m.read) t.unread += 1
      tally.set(m.person, t)
    }
    writeAudit('admin.inbox.viewed', { ...(person ? { person } : {}), ...(unread ? { unreadOnly: true } : {}), count: rows.length })
    return { messages: rows.slice(0, limit), unread: [...tally.values()].reduce((n, t) => n + t.unread, 0), people: [...tally.values()].sort((a, b) => b.unread - a.unread || a.person.localeCompare(b.person)) }
  })
  route('POST', '/inbox/read', ({ body }) => {
    let marked = 0
    const mark = m => { if (!m.read) { m.read = true; m.readAt = iso(); marked += 1 } }
    if (Array.isArray(body?.ids)) {
      if (body.ids.length === 0 || body.ids.some(x => typeof x !== 'string')) throw bad('ids 要是 1～500 个消息编号')
      for (const m of state.inbox) if (body.ids.includes(m.id)) mark(m)
      writeAudit('admin.inbox.read', { ids: body.ids, marked })
    } else if (typeof body?.person === 'string' && body.person.trim()) {
      for (const m of state.inbox) if (m.person === body.person.trim()) mark(m)
      writeAudit('admin.inbox.read', { person: body.person.trim(), all: true, marked })
    } else throw bad('要给 ids（消息编号数组），或 person（把这个人的未读全部标成已读）')
    return { ok: true, marked }
  })

  // ---------- 角色清单、改角色申请 ----------
  route('GET', '/roles', () => ({ roles: state.roles.map(r => ({ ...r, bots: state.bots.filter(b => b.status !== 'revoked' && b.role === r.key).length })) }))
  const STEPS = ['requirement', 'design', 'dev', 'review']
  const roleFields = (body, create) => {
    const out = {}
    if (create) {
      if (typeof body?.key !== 'string' || !/^[a-z][a-z0-9-]{0,31}$/.test(body.key)) throw bad('key 要是小写字母开头、只含小写字母 / 数字 / 连字符、最长 32 的英文标识')
      out.key = body.key
    }
    if (create || body?.label !== undefined) {
      const label = String(body?.label ?? '').trim()
      if (!label || [...label].length > 30) throw bad('label（显示名）要是 1～30 个字')
      out.label = label
    }
    if (body?.description !== undefined) out.description = String(body.description).trim()
    if (body?.step !== undefined) {
      if (body.step !== null && !STEPS.includes(body.step)) throw bad(`step 要是 ${STEPS.join(' | ')} 或 null`)
      out.step = body.step
    }
    return out
  }
  route('POST', '/roles', ({ body }) => {
    const f = roleFields(body, true)
    if (f.key in LEGACY_ROLES) throw conflict(`${f.key} 是旧版保留的角色名，请换一个 key`)
    if (state.roles.some(r => r.key === f.key)) throw conflict(`角色 ${f.key} 已经在清单里了`)
    const role = { key: f.key, label: f.label, description: f.description ?? '', step: f.step ?? null }
    state.roles.push(role)
    writeAudit('admin.role.create', { key: role.key, label: role.label, step: role.step })
    return { ok: true, role }
  })
  route('PATCH', '/roles/:key', ({ params, body }) => {
    const role = state.roles.find(r => r.key === params.key) ?? (() => { throw notFound(`清单里没有角色：${params.key}`) })()
    Object.assign(role, roleFields(body, false))
    writeAudit('admin.role.update', { key: role.key, label: role.label, step: role.step })
    return { ok: true, role }
  })
  route('DELETE', '/roles/:key', ({ params }) => {
    const i = state.roles.findIndex(r => r.key === params.key)
    if (i < 0) throw notFound(`清单里没有角色：${params.key}`)
    const users = state.bots.filter(b => b.status !== 'revoked' && b.role === params.key)
    if (users.length) throw conflict(`还有 ${users.length} 个 bot 是「${params.key}」：先把它们改到别的角色再删`)
    state.roles.splice(i, 1)
    writeAudit('admin.role.delete', { key: params.key })
    return { ok: true }
  })
  const requestView = r => {
    const bot = state.bots.find(b => b.id === r.botId)
    return { id: r.id, botId: r.botId, displayName: bot?.displayName ?? '', owner: bot?.owner ?? '', ownerName: nameOf(bot?.owner ?? ''), trust: bot?.trust ?? null, fromRole: bot?.role ?? '', toRole: r.toRole, toRoleLabel: roleLabelOf(r.toRole), reason: r.reason, status: r.status, createdAt: r.createdAt, decidedBy: r.decidedBy, decidedAt: r.decidedAt, decisionReason: r.decisionReason }
  }
  route('GET', '/role-requests', ({ query }) => {
    const status = query.get('status') || 'pending'
    if (!['pending', 'approved', 'rejected', 'all'].includes(status)) throw bad('status 应为 pending / approved / rejected / all')
    return { requests: state.roleRequests.filter(r => status === 'all' || r.status === status).map(requestView).sort((a, b) => b.createdAt.localeCompare(a.createdAt)) }
  })
  const decideRole = (id, accept, body) => {
    const r = state.roleRequests.find(x => x.id === id) ?? (() => { throw notFound(`没有这条改角色申请：${id}`) })()
    if (r.status !== 'pending') throw conflict(`${id} 已经处理过了（${r.status}）`)
    const bot = botOrThrow(r.botId)
    const reason = String(body?.reason ?? body?.note ?? '').trim()
    if (!accept && !reason) throw bad('拒绝要写理由')
    if (accept) {
      if (isCritical(r.toRole) && bot.trust !== 'hosted') throw bad(`${r.toRole} 是关键链路角色，只能由 hosted（托管）bot 担任`)
      writeAudit('admin.role.approve', { request: r.id, bot: bot.id, from: bot.role, to: r.toRole })
      bot.role = r.toRole
    } else writeAudit('admin.role.reject', { request: r.id, bot: bot.id, reason })
    Object.assign(r, { status: accept ? 'approved' : 'rejected', decidedBy: adminName, decidedAt: iso(), decisionReason: reason || null })
    return { ok: true, botId: bot.id, ...(accept ? { role: r.toRole } : {}) }
  }
  route('POST', '/role-requests/:id/approve', ({ params, body }) => decideRole(params.id, true, body))
  route('POST', '/role-requests/:id/reject', ({ params, body }) => decideRole(params.id, false, body))

  // ---------- 收发设置（管理员覆盖）和强制下线 ----------
  const DEFAULTS = { directory: 'team', presence: 'show', accept: 'all', allowlist: [], contactRequests: 'on', blocked: [], pickup: 'auto' }
  const settingsOf = id => ({ ...DEFAULTS, ...(state.settings[id] ?? {}) })
  route('GET', '/bots/:id/settings', ({ params }) => settingsOf(botOrThrow(params.id).id))
  route('PATCH', '/bots/:id/settings', ({ params, body }) => {
    const bot = botOrThrow(params.id)
    const { reason, ...patch } = body ?? {}
    const enums = { directory: ['team', 'role', 'hidden'], presence: ['show', 'invisible'], accept: ['all', 'allowlist', 'dnd', 'none'], contactRequests: ['on', 'off'], pickup: ['auto', 'manual'] }
    const next = settingsOf(bot.id)
    if (Object.keys(patch).length === 0) throw bad('至少要改一项')
    for (const [k, v] of Object.entries(patch)) {
      if (k in enums) {
        if (!enums[k].includes(v)) throw bad(`${k} 应为 ${enums[k].join(' | ')}`)
        next[k] = v
      } else if (k === 'allowlist' || k === 'blocked') {
        if (!Array.isArray(v) || v.some(x => typeof x !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(x))) throw bad(`${k} 要是 bot id 的数组`)
        next[k] = [...new Set(v)]
      } else if (k === 'wakeBudget') {
        if (v === null) delete next.wakeBudget
        else if (!Number.isInteger(v) || v < 1 || v > 10000) throw bad('wakeBudget 要是 1～10000 之间的整数（每个 bot 每天最多被唤醒几次）')
        else next.wakeBudget = v
      } else if (k === 'dndUntil') {
        if (v === null) delete next.dndUntil
        else if (typeof v !== 'string' || Number.isNaN(Date.parse(v))) throw bad('dndUntil 要是 ISO 时间，或 null')
        else next.dndUntil = new Date(v).toISOString()
      } else throw bad(`不认识的设置项：${k}`)
    }
    if (next.accept !== 'dnd') delete next.dndUntil
    state.settings[bot.id] = next
    writeAudit('admin.bot.settings', { botId: bot.id, fields: Object.keys(patch), ...reasonOf({ reason }) })
    return { ok: true, settings: next }
  })
  route('POST', '/bots/:id/force-offline', ({ params, body }) => {
    const bot = botOrThrow(params.id)
    const reason = String(body?.reason ?? '').trim()
    if ([...reason].length < 2) throw bad('强制下线要写理由（至少 2 个字）')
    if (body?.withdraw !== undefined && typeof body.withdraw !== 'boolean') throw bad('withdraw 要是 true 或 false')
    if (bot.status === 'revoked') throw conflict(`${bot.id} 的令牌已经吊销了`)
    bot.status = 'disabled'
    bot.lease = null
    let withdrawn = 0
    if (body?.withdraw === true) {
      for (const m of state.messages) if (m.sender === bot.id && m.status === 'pending') {
        m.status = 'withdrawn'
        withdrawn += 1
      }
    }
    writeAudit('admin.bot.force-offline', { botId: bot.id, reason, withdraw: body?.withdraw === true, withdrawn })
    return { ok: true, withdrawn, bot: view(bot) }
  })

  route('GET', '/devices', ({ query }) => {
    const status = query.get('status') || 'pending'
    const list = state.devices.map(deviceView).filter(d => status === 'all' || d.status === status)
    return { devices: list.sort((a, b) => b.createdAt.localeCompare(a.createdAt)) }
  })
  const deviceOrThrow = code => state.devices.find(d => d.userCode === code.toUpperCase()) ?? (() => { throw notFound(`没有这个短码：${code}`) })()
  route('POST', '/devices/:code/approve', ({ params, body }) => {
    const device = deviceOrThrow(params.code)
    const status = effectiveDevice(device).status
    if (status !== 'pending') throw conflict(`这个申请已经是「${status}」，不能再批准`)
    const botId = String(body?.botId ?? '').trim()
    const owner = String(body?.owner ?? '').trim()
    const ownerNameGiven = typeof body?.ownerName === 'string' && body.ownerName.trim() !== '' ? personName(body.ownerName) : undefined
    const existingBot = state.bots.find(b => b.id === String(body?.botId ?? '').trim())
    const role = String(body?.role ?? '') || (existingBot ? existingBot.role : (device.role ?? ''))
    const trust = String(body?.trust ?? 'local')
    if (!/^[a-z0-9][a-z0-9-]{1,31}$/.test(botId)) throw bad('bot id 只能用小写字母、数字和短横线，2～32 位')
    if (!owner) throw bad('必须填主人')
    if (!role) throw bad('要选一个角色（申请里没带角色，批准时必须指定）')
    if (!roleKnown(role)) throw bad(`角色必须是清单里的：${state.roles.map(r => r.key).join(' / ')}`)
    if (!TRUSTS.includes(trust)) throw bad(`信任等级必须是：${TRUSTS.join(' / ')}`)
    if (isCritical(role) && trust !== 'hosted') throw bad('审核（review）角色只能由托管（hosted）bot 担任')
    const existing = state.bots.find(b => b.id === botId)
    if (existing?.status === 'revoked') throw bad(`${botId} 吊销过，id 不能复用`)
    if (existing && (existing.owner !== owner || existing.role !== role || existing.trust !== trust))
      throw bad(`${botId} 已经存在：设备码只换令牌，主人、角色、信任等级必须和现有的一致（${existing.owner} / ${existing.role} / ${existing.trust}）`)
    const before = peopleStore.get(owner)?.displayName
    ensurePerson(owner, ownerNameGiven) // 新的人：显示名 = 给的名字或编号；已存在又给了不同的名字 = 改名
    if (before !== undefined && ownerNameGiven !== undefined && before !== ownerNameGiven) writeAudit('admin.person.renamed', { person: owner, before, after: ownerNameGiven, via: 'device-approve' })
    if (!existing) {
      state.bots.push({
        id: botId, displayName: device.displayName, description: device.description ?? '', avatar: device.avatar ?? null, owner, role, trust, clientKind: device.clientKind ?? 'ds-bot', status: 'active',
        lastSeenAt: null, createdAt: iso(), expiresAt: null, lease: null, client: { name: device.clientName, version: device.clientVersion }, health: null
      })
      // 新 bot 的名录可见范围按「新 bot 默认值」设（只影响这一个新 bot）；默认的团队可见不用存
      if (newBotDirectory.value !== 'team') state.settings[botId] = { ...DEFAULTS, directory: newBotDirectory.value }
    }
    device.status = 'approved'
    device.decidedBy = adminName
    device.decidedAt = iso()
    device.botId = botId
    if (device.inviteId) {
      const use = state.invites.flatMap(i => i.uses ?? []).find(u => u.deviceRequestId === device.userCode)
      if (use) use.botId = botId
      const invite = state.invites.find(i => i.id === device.inviteId)
      if (invite && invite.maxUses === 1) invite.usedBotId = botId
    }
    writeAudit('admin.device.approve', { userCode: device.userCode, botId, owner, ...(ownerNameGiven !== undefined ? { ownerName: ownerNameGiven } : {}), role, ...(device.role && device.role !== role ? { requestedRole: device.role } : {}), trust, replaced: Boolean(existing) })
    return { ok: true, botId, replaced: Boolean(existing) }
  })
  route('POST', '/devices/:code/deny', ({ params, body }) => {
    const device = deviceOrThrow(params.code)
    const status = effectiveDevice(device).status
    if (status !== 'pending') throw conflict(`这个申请已经是「${status}」，不能再拒绝`)
    const reason = typeof body?.reason === 'string' ? body.reason.trim() : ''
    if ([...reason].length > 200) throw bad('拒绝理由最多 200 个字，不能有控制字符')
    device.status = 'denied'
    device.decidedBy = adminName
    device.decidedAt = iso()
    device.denyReason = reason || null
    if (device.inviteId) {
      const invite = state.invites.find(i => i.id === device.inviteId)
      if (invite?.uses) {
        const at = invite.uses.findIndex(u => u.deviceRequestId === device.userCode)
        if (at >= 0) {
          invite.uses.splice(at, 1)
          invite.useCount = Math.max(0, invite.useCount - 1)
          if (invite.useCount === 0) invite.usedAt = null
          if (invite.maxUses === 1) invite.usedBotId = null
        }
      }
    }
    writeAudit('admin.device.deny', { userCode: device.userCode, ...(device.inviteId ? { invite: device.inviteId } : {}), ...reasonOf(body) })
    return { ok: true }
  })

  route('GET', '/memory/proposals', ({ query }) => {
    const status = query.get('status') || 'pending'
    const list = state.proposals.filter(p => status === 'all' || p.status === status)
    return { proposals: list.map(proposalView).sort((a, b) => b.createdAt.localeCompare(a.createdAt)) }
  })
  const decide = (id, action, body) => {
    if (!approvers.includes(adminName)) throw new ApiError(403, 'not_approver', '你不在团队记忆审批人名单里，不能批准或拒绝')
    const p = state.proposals.find(x => x.id === id) ?? (() => { throw notFound(`没有这个提议：${id}`) })()
    if (p.status !== 'pending') throw conflict(`这个提议已经处理过了（${p.status}）`)
    if (action === 'reject') {
      const reason = String(body?.reason ?? '').trim()
      if (!reason) throw bad('拒绝要写理由')
      p.status = 'rejected'
      p.reason = reason
    } else {
      const seq = Math.max(0, ...state.entries.map(e => e.seq)) + 1
      let key = p.key
      if (p.op === 'add') {
        const n = Math.max(0, ...state.entries.map(e => Number(e.key.slice(3)))) + 1
        key = `TM-${n}`
      } else if (!currentEntries().some(e => e.key === p.key)) {
        throw conflict(`要${p.op === 'replace' ? '改' : '删'}的条目 ${p.key} 已经不存在了`)
      }
      const scope = p.op === 'remove' ? (currentEntries().find(e => e.key === key)?.scope ?? null) : body && 'scope' in body ? parseScope(body.scope) : (p.scope ?? null)
      state.entries.push({ seq, op: p.op, key, topic: p.topic ?? '', text: p.op === 'remove' ? '' : p.text ?? '', by: p.by, approvedBy: adminName, at: iso(), proposalId: p.id, via: p.via, scope })
      if (p.op !== 'remove') p.scope = scope
      p.status = 'applied'
      p.seq = seq
      p.key = key
    }
    p.decidedBy = adminName
    p.decidedAt = iso()
    writeAudit(`admin.memory.${action}`, { proposalId: p.id, op: p.op, key: p.key, ...(action === 'approve' ? { scope: p.scope ?? null } : {}), ...(action === 'reject' ? { reason: p.reason } : reasonOf({ reason: body?.note })) })
    return { ok: true, proposal: proposalView(p) }
  }
  route('POST', '/memory/proposals/:id/approve', ({ params, body }) => decide(params.id, 'approve', body))
  route('POST', '/memory/proposals/:id/reject', ({ params, body }) => decide(params.id, 'reject', body))
  route('PATCH', '/memory/entries/:key', ({ params, body }) => {
    if (!approvers.includes(adminName)) throw new ApiError(403, 'not_approver', '你不在团队记忆审批人名单里，不能改范围')
    if (!body || !('scope' in body)) throw bad('要带 scope：{ repos?, tags?, roles? }；null 或 {} = 全队')
    const cur = currentEntries().find(e => e.key === params.key)
    if (!cur) throw conflict(`${params.key} 不存在或已经被删除`)
    const scope = parseScope(body.scope)
    const seq = Math.max(0, ...state.entries.map(e => e.seq)) + 1
    state.entries.push({ seq, op: 'replace', key: cur.key, topic: cur.topic, text: cur.text, by: `person:${adminName}`, approvedBy: adminName, at: iso(), proposalId: `TMP-s${seq}`, via: 'admin', scope })
    writeAudit('admin.memory.scope', { key: cur.key, before: cur.scope ?? null, scope, seq })
    return { ok: true, entry: { key: cur.key, seq, scope } }
  })
  route('GET', '/memory/team', () => ({ current: currentEntries(), history: [...state.entries].sort((a, b) => b.seq - a.seq).slice(0, 200) }))

  route('GET', '/messages', ({ query }) => {
    const limit = Math.min(Math.max(Number(query.get('limit') ?? 50) || 50, 1), 200)
    const before = query.get('before') ? Number(query.get('before')) : Infinity
    if (Number.isNaN(before)) throw bad('before 要是消息序号（数字）')
    let list = [...state.messages].sort((a, b) => b.seq - a.seq).filter(m => m.seq < before)
    const bot = query.get('bot')
    if (bot) list = list.filter(m => m.sender === bot || m.recipient === bot)
    if (bot && query.get('with')) list = list.filter(m => (m.sender === bot && m.recipient === query.get('with')) || (m.sender === query.get('with') && m.recipient === bot))
    if (query.get('workItem')) list = list.filter(m => m.workItem === query.get('workItem'))
    if (query.get('kind')) list = list.filter(m => m.kind === query.get('kind'))
    if (query.get('status')) list = list.filter(m => m.status === query.get('status'))
    if (query.get('since')) list = list.filter(m => m.createdAt >= query.get('since'))
    const page = list.slice(0, limit)
    const metas = page.map(({ body, refs, ...meta }) => ({ ...meta, bodyChars: [...body].length }))
    return { messages: metas, next: list.length > limit ? page[page.length - 1].seq : null }
  })
  route('POST', '/messages/:id/body', ({ params, body }) => {
    const { reason, free } = viewReason(body?.reason, '看正文')
    const m = state.messages.find(x => x.id === params.id) ?? (() => { throw notFound(`没有这条消息：${params.id}`) })()
    writeAudit('admin.body.viewed', { messageId: m.id, sender: m.sender, recipient: m.recipient, reason, ...(free ? { reasonFree: true } : {}) })
    return { id: m.id, sender: m.sender, recipient: m.recipient, kind: m.kind, workItem: m.workItem, body: m.body, refs: m.refs }
  })

  route('POST', '/handoffs/:id/cancel', ({ params, body }) => {
    const h = state.handoffs.find(x => x.id === params.id) ?? (() => { throw notFound(`没有这个交接：${params.id}`) })()
    if (!String(body?.reason ?? '').trim()) throw bad('取消交接必须写理由')
    if (h.state === 'cancelled' || h.state === 'done') throw conflict(`交接 ${h.id} 已经是 ${h.state}，不用取消`)
    h.history.push({ from: h.state, to: 'cancelled', by: { kind: 'person', id: adminName }, reason: `${adminName} 在后台取消：${body.reason}`, at: iso(), artifactRefs: [] })
    h.state = 'cancelled'
    h.updatedAt = iso()
    writeAudit('admin.handoff.cancel', { handoffId: h.id, workItem: h.workItem, reason: body.reason })
    return { ok: true, handoff: h }
  })
  route('GET', '/handoffs', ({ query }) => {
    let list = [...state.handoffs]
    if (query.get('workItem')) list = list.filter(h => h.workItem === query.get('workItem'))
    if (query.get('state')) list = list.filter(h => h.state === query.get('state'))
    // 领取时母舰附上的团队记忆（假数据：li-dev 手上那个待评审的交接附了 2 条、读了 1 条）
    const attached = state.handoffs.find(x => x.assignee.id === 'li-dev' && x.state === 'needs_review')?.id
    return { handoffs: list.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).map(x => (x.id === attached ? { ...x, memories: { keys: ['TM-2', 'TM-3'], read: 1, attachedAt: x.createdAt } } : x)) }
  })

  route('GET', '/dead-letters', () => ({
    deadLetters: state.messages
      .filter(m => m.status === 'dead')
      .sort((a, b) => b.deadAt.localeCompare(a.deadAt))
      .map(m => ({ id: m.id, sender: m.sender, recipient: m.recipient, kind: m.kind, workItem: m.workItem, attempts: m.attempts, lastError: m.lastError, createdAt: m.createdAt, deadAt: m.deadAt }))
  }))
  route('POST', '/dead-letters/:id/redeliver', ({ params }) => {
    const m = state.messages.find(x => x.id === params.id) ?? (() => { throw notFound(`没有这条消息：${params.id}`) })()
    if (m.status !== 'dead') throw conflict(`${m.id} 现在不是死信（${m.status}）`)
    m.status = 'pending'
    m.attempts = 0
    m.lastError = null
    m.deadAt = null
    writeAudit('admin.dead.redeliver', { messageId: m.id })
    return { ok: true, message: { id: m.id, status: m.status } }
  })

  route('GET', '/breakers', () => ({ breakers: [...state.breakers].sort((a, b) => b.openedAt.localeCompare(a.openedAt)) }))
  route('POST', '/breakers/:id/reset', ({ params }) => {
    const i = state.breakers.findIndex(b => b.id === decodeURIComponent(params.id))
    if (i < 0) throw notFound('这个熔断已经不存在了')
    const [b] = state.breakers.splice(i, 1)
    writeAudit('admin.breaker.reset', { pairKey: b.pairKey, workItem: b.workItem })
    return { ok: true }
  })

  route('GET', '/audit', ({ query }) => {
    const limit = Math.min(Math.max(Number(query.get('limit') ?? 100) || 100, 1), 500)
    let list = [...state.audit].reverse()
    const actor = query.get('actor')
    if (actor) list = list.filter(e => e.actor?.id === actor || e.admin === actor)
    if (query.get('kind')) list = list.filter(e => e.kind === query.get('kind'))
    if (query.get('since')) list = list.filter(e => e.at >= query.get('since'))
    return { entries: list.slice(0, limit), kinds: [...new Set(state.audit.map(e => e.kind))].sort() }
  })

  // ---------- 文件（共享空间）、bot 详情、对话（方案 16.5） ----------
  const NEED_CONFIRM = ['requirement', 'design', 'plan']
  const VERDICT_KEYS = { review: 'verdict', merge: 'outcome', deploy: 'verdict', test: 'verdict' }
  const verdictOf = a => {
    if (!VERDICT_KEYS[a.type] || a.link) return null
    try {
      const v = JSON.parse(a.content)[VERDICT_KEYS[a.type]]
      return typeof v === 'string' ? v : null
    } catch {
      return null
    }
  }
  const fillTpl = (tpl, vars) => {
    if (!tpl) return null
    let ok = true
    const out = tpl.replace(/\{(repo|mrId|sha)\}/g, (_all, k) => {
      const v = vars[k]
      if (!v) ok = false
      return v ?? ''
    })
    return ok ? out : null
  }
  const mrLinks = a => {
    if (!a.mrRef) return { mrUrl: null, commitUrl: null }
    const cfg = state.relayRepos[a.mrRef.repo] ?? {}
    const explicit = a.type === 'mr' && typeof a.content === 'string' ? (/https:\/\/[^\s)]+merge_requests\/[^\s)]+/.exec(a.content)?.[0] ?? null) : null
    return { mrUrl: explicit ?? fillTpl(cfg.mrUrlTemplate, { repo: a.mrRef.repo, mrId: String(a.mrRef.mrId).replace(/^!/, '') }), commitUrl: fillTpl(cfg.commitUrlTemplate, { repo: a.mrRef.repo, sha: a.mrRef.sourceSha }) }
  }
  const artifactView = ({ content: _c, snapshotContent: _s, ...a }) => ({ ...a, mrRef: a.mrRef ?? null, ...mrLinks({ ...a, content: _c }), verdict: verdictOf({ ...a, content: _c }), needsConfirm: NEED_CONFIRM.includes(a.type), summary: a.summary ?? null, link: a.link ?? null, snapshot: a.snapshot ?? null, authorOwner: a.author.kind === 'bot' ? (state.bots.find(b => b.id === a.author.id)?.owner ?? null) : a.author.id, authorOwnerName: nameOf(a.author.kind === 'bot' ? (state.bots.find(b => b.id === a.author.id)?.owner ?? '') : a.author.id) })
  const findArtifact = (workItem, type, version) => (['requirement', 'design', 'plan', 'mr', 'review', 'merge', 'deploy', 'test', 'doc'].includes(type) && /^[1-9][0-9]*$/.test(version) ? undefined : (() => { throw bad('文件编号不合法') })()) ?? state.artifacts.find(a => a.workItem === workItem && a.type === type && String(a.version) === version) ?? (() => { throw notFound(`没有这个文件：${workItem}/${type}@v${version}`) })()
  // ---------- 设置：限流与熔断（和母舰一样：只存改过的，改了马上生效，改动写审计） ----------
  const TUNABLES = [
    ['breaker.windowMinutes', 'breaker', '熔断窗口', '分钟', 1, 1440, 10],
    ['breaker.maxMessages', 'breaker', '窗口内最多互发', '条', 2, 1000, 20],
    ['rate.perMinute', 'rate', '每个 bot 每分钟最多发', '条', 1, 1000, 20],
    ['rate.perDay', 'rate', '每个 bot 每天最多发', '条', 1, 100000, 500],
    ['quarantine.repeatCount', 'quarantine', '重复正文：达到几条就隔离', '条', 2, 100, 3],
    ['quarantine.repeatWindowMinutes', 'quarantine', '重复正文：统计多长时间内的', '分钟', 1, 1440, 10],
    ['quarantine.fanoutCount', 'quarantine', '群发：发给几个不同对象就隔离', '个', 2, 100, 5],
    ['quarantine.fanoutWindowSeconds', 'quarantine', '群发：统计多长时间内的', '秒', 5, 3600, 60]
  ].map(([key, group, label, unit, min, max, def]) => ({ key, group, label, unit, min, max, def }))
  const limitOverrides = {}
  let limitsMeta = { updatedAt: null, updatedBy: null }
  const limitsView = () => ({
    settings: TUNABLES.map(t => ({ key: t.key, group: t.group, label: t.label, unit: t.unit, min: t.min, max: t.max, value: limitOverrides[t.key] ?? t.def, default: t.def, overridden: limitOverrides[t.key] !== undefined })),
    ...limitsMeta
  })
  const limitReason = body => {
    const reason = String(body?.reason ?? '').trim()
    if ([...reason].length > 300) throw bad('理由最多 300 个字')
    return reason
  }
  function commitLimits(next, touched, reason) {
    const eff = (o, t) => o[t.key] ?? t.def
    const changed = [...new Set(touched)].filter(k => eff(limitOverrides, TUNABLES.find(t => t.key === k)) !== eff(next, TUNABLES.find(t => t.key === k)))
    if (changed.length) {
      const pick = o => Object.fromEntries(changed.map(k => [k, eff(o, TUNABLES.find(t => t.key === k))]))
      const before = pick(limitOverrides)
      const after = pick(next)
      for (const k of Object.keys(limitOverrides)) delete limitOverrides[k]
      Object.assign(limitOverrides, next)
      limitsMeta = Object.keys(next).length ? { updatedAt: iso(), updatedBy: adminName } : { updatedAt: null, updatedBy: null }
      writeAudit('admin.settings.updated', { section: 'limits', before, after, ...(reason ? { reason } : {}) })
    }
    return { ok: true, ...limitsView(), changed }
  }
  route('GET', '/settings/limits', () => limitsView())
  route('PATCH', '/settings/limits', ({ body }) => {
    const reason = limitReason(body)
    const patch = body?.values
    if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) throw bad('values 要是对象：{ "breaker.maxMessages": 30, "rate.perDay": null }（null = 恢复默认）')
    const entries = Object.entries(patch)
    if (entries.length === 0) throw bad('没有要改的项')
    const next = { ...limitOverrides }
    for (const [key, raw] of entries) {
      const t = TUNABLES.find(x => x.key === key) ?? (() => { throw bad(`不认识的设置项：${key}`) })()
      if (raw === null) { delete next[key]; continue }
      if (typeof raw !== 'number' || !Number.isInteger(raw)) throw bad(`${t.label}要是整数（${t.min}～${t.max} ${t.unit}），收到：${JSON.stringify(raw)}`)
      if (raw < t.min || raw > t.max) throw bad(`${t.label}要在 ${t.min}～${t.max} ${t.unit}之间，收到：${raw}`)
      if (raw === t.def) delete next[key]
      else next[key] = raw
    }
    return commitLimits(next, entries.map(([k]) => k), reason)
  })
  route('POST', '/settings/limits/reset', ({ body }) => {
    const reason = limitReason(body)
    if (body?.keys !== undefined && (!Array.isArray(body.keys) || body.keys.some(k => typeof k !== 'string'))) throw bad('keys 要是设置项名字的数组；不给 = 全部恢复默认')
    const keys = body?.keys ?? TUNABLES.map(t => t.key)
    for (const k of keys) if (!TUNABLES.some(t => t.key === k)) throw bad(`不认识的设置项：${k}`)
    const next = { ...limitOverrides }
    for (const k of keys) delete next[k]
    return commitLimits(next, keys, reason)
  })

  // ---------- 设置：每个 bot 每天最多被唤醒几次（全局默认） ----------
  const wakeDefault = { value: 30, updatedAt: null, updatedBy: null }
  const wakeView = () => ({
    settings: [{ key: 'dailyDefault', label: '每个 bot 每天最多被唤醒几次（全局默认）', unit: '次', min: 1, max: 10000, value: wakeDefault.value, default: 30, overridden: wakeDefault.value !== 30 }],
    note: '超出后当天不再给这个 bot 按门铃，消息照样留在收件箱，第二天自动恢复。单个 bot 的上限可以在它的详情页单独改（优先于这里）。',
    updatedAt: wakeDefault.updatedAt,
    updatedBy: wakeDefault.updatedBy
  })
  function setWake(next, reason) {
    const before = wakeDefault.value
    const changed = before === next ? [] : ['dailyDefault']
    if (changed.length) {
      wakeDefault.value = next
      Object.assign(wakeDefault, next === 30 ? { updatedAt: null, updatedBy: null } : { updatedAt: iso(), updatedBy: adminName })
      writeAudit('admin.settings.updated', { section: 'wake-budget', before: { dailyDefault: before }, after: { dailyDefault: next }, ...(reason ? { reason } : {}) })
    }
    return { ok: true, ...wakeView(), changed }
  }
  route('GET', '/settings/wake', () => wakeView())
  route('PATCH', '/settings/wake', ({ body }) => {
    const reason = limitReason(body)
    const v = body?.values
    if (v === null || typeof v !== 'object' || Array.isArray(v)) throw bad('values 要是对象：{ "dailyDefault": 30 }（null = 恢复默认）')
    const entries = Object.entries(v)
    if (entries.length === 0) throw bad('没有要改的项')
    let next = null
    for (const [key, raw] of entries) {
      if (key !== 'dailyDefault') throw bad(`不认识的设置项：${key}`)
      if (raw !== null && (!Number.isInteger(raw) || raw < 1 || raw > 10000)) throw bad('dailyDefault 要是 1～10000 之间的整数（每个 bot 每天最多被唤醒几次）')
      next = raw
    }
    return setWake(next ?? 30, reason)
  })
  route('POST', '/settings/wake/reset', ({ body }) => setWake(30, limitReason(body)))

  // ---------- 设置：新 bot 默认值（只影响之后新注册的 bot） ----------
  const DIRECTORY_CHOICES = [['team', '团队可见'], ['role', '只给同角色'], ['hidden', '隐藏']]
  const newBotDirectory = { value: 'team', updatedAt: null, updatedBy: null }
  const newBotView = () => ({
    settings: [{ key: 'directory', label: '新 bot 默认名录可见范围', options: DIRECTORY_CHOICES.map(([value, label]) => ({ value, label })), value: newBotDirectory.value, default: 'team', overridden: newBotDirectory.value !== 'team' }],
    note: '只影响之后新注册的 bot；已有的 bot 不变（它们的主人和管理员还是能单独改）。',
    updatedAt: newBotDirectory.updatedAt,
    updatedBy: newBotDirectory.updatedBy
  })
  function setNewBot(next, reason) {
    const before = newBotDirectory.value
    const changed = before === next ? [] : ['directory']
    if (changed.length) {
      newBotDirectory.value = next
      Object.assign(newBotDirectory, next === 'team' ? { updatedAt: null, updatedBy: null } : { updatedAt: iso(), updatedBy: adminName })
      writeAudit('admin.settings.updated', { section: 'new-bot', before: { directory: before }, after: { directory: next }, ...(reason ? { reason } : {}) })
    }
    return { ok: true, ...newBotView(), changed }
  }
  // ---------- 查看正文要不要填理由（测试期开关；真母舰默认 true，假接口默认 false，用 options.viewReasonOptional / --view-free 打开） ----------
  const VIEW_BASE = options.viewReasonOptional ?? false
  const viewing = { value: VIEW_BASE, updatedAt: null, updatedBy: null }
  const viewingView = () => ({
    settings: [{ key: 'reasonOptional', label: '测试期：管理员看正文免填理由', value: viewing.value, default: VIEW_BASE, overridden: viewing.value !== VIEW_BASE }],
    note: '打开后：看消息正文、文件内容、会话日志正文不用填理由，审计照写（理由记成「免理由（测试期）」，填了就记填的）。正式使用前请关掉。',
    updatedAt: viewing.updatedAt,
    updatedBy: viewing.updatedBy
  })
  function setViewing(next, reason) {
    const before = viewing.value
    const after = next ?? VIEW_BASE
    const changed = before === after ? [] : ['reasonOptional']
    if (changed.length) {
      viewing.value = after
      Object.assign(viewing, after === VIEW_BASE ? { updatedAt: null, updatedBy: null } : { updatedAt: iso(), updatedBy: adminName })
      writeAudit('admin.settings.updated', { section: 'viewing', before: { reasonOptional: before }, after: { reasonOptional: after }, ...(reason ? { reason } : {}) })
    }
    return { ok: true, ...viewingView(), changed }
  }
  route('GET', '/settings/viewing', () => viewingView())
  route('PATCH', '/settings/viewing', ({ body }) => {
    const reason = limitReason(body)
    const v = body?.values
    if (v === null || typeof v !== 'object' || Array.isArray(v)) throw bad('values 要是对象：{ "reasonOptional": true }（null = 恢复默认）')
    const entries = Object.entries(v)
    if (entries.length === 0) throw bad('没有要改的项')
    let next = null
    for (const [key, raw] of entries) {
      if (key !== 'reasonOptional') throw bad(`不认识的设置项：${key}`)
      if (raw !== null && typeof raw !== 'boolean') throw bad('reasonOptional 应为 true | false（或 null 恢复默认）')
      next = raw
    }
    return setViewing(next, reason)
  })
  route('POST', '/settings/viewing/reset', ({ body }) => setViewing(null, limitReason(body)))
  // ---------- 插件诊断（1.4.0）：全局开关 + 每个 bot 最近一份上报 + 拉取日志门铃 ----------
  const diag = { enabled: true, updatedAt: null, updatedBy: null, reports: {}, pulls: [] }
  const diagCounts = events => ({ warn: events.filter(e => e.level === 'warn').length, error: events.filter(e => e.level === 'error').length, total: events.length })
  const diagSeed = (botId, brand, events) => ({ botId, reportedAt: iso(), pluginVersion: '1.4.0', kind: 'snapshot', brand, events, counts: diagCounts(events) })
  const diagBot = id => state.bots.find(b => b.id === id)
  if (diagBot('li-dev')) diag.reports['li-dev'] = diagSeed('li-dev', { ok: false, reason: 'timeout' }, [{ at: iso(), ev: 'brand.fetch-failed', level: 'warn', reason: 'timeout' }, { at: iso(), ev: 'health.failed', level: 'error', http: 503 }])
  const diagView = () => ({
    settings: [{ key: 'enabled', label: '插件诊断：接收成员插件上传的运行日志', value: diag.enabled, default: true, overridden: diag.enabled !== true }],
    note: '打开后：成员的插件会上传运行日志里的 warn / error 事件（不含对话内容和令牌，本机用户名已换成 ~），每个 bot 只留最近一份，保留 30 天，只有管理员能看。',
    updatedAt: diag.updatedAt,
    updatedBy: diag.updatedBy
  })
  function setDiag(next, reason) {
    const before = diag.enabled
    const after = next ?? true
    const changed = before === after ? [] : ['enabled']
    if (changed.length) {
      diag.enabled = after
      Object.assign(diag, after ? { updatedAt: null, updatedBy: null } : { updatedAt: iso(), updatedBy: adminName })
      writeAudit('admin.settings.updated', { section: 'diagnostics', before: { enabled: before }, after: { enabled: after }, ...(reason ? { reason } : {}) })
    }
    return { ok: true, ...diagView(), changed }
  }
  route('GET', '/settings/diagnostics', () => diagView())
  route('PATCH', '/settings/diagnostics', ({ body }) => {
    const reason = limitReason(body)
    const v = body?.values
    if (v === null || typeof v !== 'object' || Array.isArray(v)) throw bad('values 要是对象：{ "enabled": false }（null = 恢复默认）')
    const entries = Object.entries(v)
    if (entries.length === 0) throw bad('没有要改的项')
    let next = null
    for (const [key, raw] of entries) {
      if (key !== 'enabled') throw bad(`不认识的设置项：${key}`)
      if (raw !== null && typeof raw !== 'boolean') throw bad('enabled 应为 true | false（或 null 恢复默认）')
      next = raw
    }
    return setDiag(next, reason)
  })
  route('POST', '/settings/diagnostics/reset', ({ body }) => setDiag(null, limitReason(body)))
  route('GET', '/diagnostics', () => ({
    enabled: diag.enabled,
    retentionDays: 30,
    bots: Object.values(diag.reports).map(({ events: _e, ...r }) => ({ ...r, displayName: diagBot(r.botId)?.displayName ?? r.botId, owner: diagBot(r.botId)?.owner ?? null, ownerName: diagBot(r.botId)?.ownerName ?? null }))
  }))
  route('GET', '/bots/:id/diagnostics', ({ params }) => {
    const id = botOrThrow(params.id).id
    return { enabled: diag.enabled, botId: id, report: diag.reports[id] ?? null }
  })
  route('POST', '/bots/:id/diagnostics/pull', ({ params }) => {
    const id = botOrThrow(params.id).id
    if (!diag.enabled) throw new ApiError(409, 'diagnostics_disabled', '插件诊断的全局开关关着：母舰不收插件日志，请先在「设置」里打开')
    const delivered = Boolean(diagBot(id)?.lease)
    diag.pulls.push({ botId: id, at: iso(), delivered })
    if (delivered) diag.reports[id] = { ...diagSeed(id, diag.reports[id]?.brand ?? { ok: true }, diag.reports[id]?.events ?? []), kind: 'tail' }
    writeAudit('admin.diagnostics.pull', { botId: id, delivered })
    return { ok: true, delivered }
  })
  // ---------- 新 bot 自动接入（同一个人的新 bot 自动批准吗、每人最多几个） ----------
  const JOIN_DEFAULT = { sameOwnerPolicy: 'auto', sameOwnerMax: 10 }
  const joinCfg = { ...JOIN_DEFAULT, updatedAt: null, updatedBy: null }
  const joinView = () => ({
    settings: [
      { key: 'sameOwnerPolicy', label: '同一个人的新 bot', value: joinCfg.sameOwnerPolicy, default: JOIN_DEFAULT.sameOwnerPolicy, overridden: joinCfg.sameOwnerPolicy !== JOIN_DEFAULT.sameOwnerPolicy },
      { key: 'sameOwnerMax', label: '每人最多几个 bot', value: joinCfg.sameOwnerMax, default: JOIN_DEFAULT.sameOwnerMax, overridden: joinCfg.sameOwnerMax !== JOIN_DEFAULT.sameOwnerMax }
    ],
    note: '自动：成员的新 bot 用已接入的 bot 的令牌申请、而且主人对得上时，直接批准。人工：一律等管理员批准。超过上限的也等管理员批准。',
    updatedAt: joinCfg.updatedAt,
    updatedBy: joinCfg.updatedBy
  })
  function setJoin(patch, reason) {
    const before = { sameOwnerPolicy: joinCfg.sameOwnerPolicy, sameOwnerMax: joinCfg.sameOwnerMax }
    const after = { ...before }
    for (const [key, raw] of Object.entries(patch)) after[key] = raw === null ? JOIN_DEFAULT[key] : raw
    const changed = Object.keys(after).filter(k => after[k] !== before[k])
    if (changed.length) {
      Object.assign(joinCfg, after, { updatedAt: iso(), updatedBy: adminName })
      writeAudit('admin.settings.updated', { section: 'join', before, after, ...(reason ? { reason } : {}) })
    }
    return { ok: true, ...joinView(), changed }
  }
  route('GET', '/settings/join', () => joinView())
  route('PATCH', '/settings/join', ({ body }) => {
    const reason = limitReason(body)
    const v = body?.values
    if (v === null || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).length === 0) throw bad('values 要是对象：{ "sameOwnerPolicy": "manual", "sameOwnerMax": 10 }（null = 恢复默认）')
    for (const [key, raw] of Object.entries(v)) {
      if (key === 'sameOwnerPolicy') {
        if (raw !== null && raw !== 'auto' && raw !== 'manual') throw bad('sameOwnerPolicy 应为 auto | manual（或 null 恢复默认）')
      } else if (key === 'sameOwnerMax') {
        if (raw !== null && !(Number.isInteger(raw) && raw >= 1 && raw <= 1000)) throw bad('sameOwnerMax 应为 1～1000 的整数（或 null 恢复默认）')
      } else throw bad(`不认识的设置项：${key}`)
    }
    return setJoin(v, reason)
  })
  route('POST', '/settings/join/reset', ({ body }) => setJoin({ sameOwnerPolicy: null, sameOwnerMax: null }, limitReason(body)))
  // ---------- 品牌名（团队名；存起来优先于配置文件） ----------
  const BRAND_DEFAULT = (options.branding ?? {}).name ?? '母舰'
  const brandCfg = { name: BRAND_DEFAULT, updatedAt: null, updatedBy: null }
  const brandView = () => ({
    settings: [{ key: 'name', label: '团队名（品牌名）', value: brandCfg.name, default: BRAND_DEFAULT, overridden: brandCfg.name !== BRAND_DEFAULT }],
    note: '会显示在管理后台标题、成员侧栏的入口和面板标题上。改完马上生效，成员的插件下次刷新时跟着变。',
    updatedAt: brandCfg.updatedAt,
    updatedBy: brandCfg.updatedBy
  })
  function setBrand(next, reason) {
    const before = brandCfg.name
    const after = next ?? BRAND_DEFAULT
    const changed = before === after ? [] : ['name']
    if (changed.length) {
      Object.assign(brandCfg, { name: after, updatedAt: iso(), updatedBy: adminName })
      writeAudit('admin.settings.updated', { section: 'branding', before: { name: before }, after: { name: after }, ...(reason ? { reason } : {}) })
    }
    return { ok: true, ...brandView(), changed }
  }
  route('GET', '/settings/branding', () => brandView())
  route('PATCH', '/settings/branding', ({ body }) => {
    const reason = limitReason(body)
    const v = body?.values
    if (v === null || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).length === 0) throw bad('values 要是对象：{ "name": "星河协作台" }（null = 恢复默认）')
    let next = null
    for (const [key, raw] of Object.entries(v)) {
      if (key !== 'name') throw bad(`不认识的设置项：${key}（现在只能改 name）`)
      if (raw === null) continue
      if (typeof raw !== 'string' || [...raw.trim()].length < 1 || [...raw.trim()].length > 40 || /[\p{Cc}\p{Cf}\u2028\u2029]/u.test(raw)) throw bad('name：1～40 个字，不含控制字符')
      next = raw.trim()
    }
    return setBrand(next, reason)
  })
  route('POST', '/settings/branding/reset', ({ body }) => setBrand(null, limitReason(body)))

  // ---------- 流程模板（任务页的流程模板：内置四个，能改、停用、恢复，自建的能建能删；校验和母舰一样） ----------
  const stp = (id, title, role, artifact, required, gate, extra = {}) => ({ id, title, role, artifact, required, gate, ...extra })
  const BUILTIN_TPL = [
    { id: 'b-feature', name: 'B 端需求', steps: [stp('cases', '测试用例', 'dev', 'doc', true, 'auto'), stp('tech', '技术方案', 'design', 'plan', true, 'human'), stp('eval', '方案评审', 'review', 'doc', true, 'human', { after: ['tech'] }), stp('dev', '按仓库开发', 'dev', 'mr', true, 'auto', { perRepo: true, after: ['cases', 'tech', 'eval'] })] },
    { id: 'c-feature', name: 'C 端需求', steps: [stp('cases', '测试用例', 'dev', 'doc', true, 'auto'), stp('tech', '技术方案', 'design', 'plan', true, 'human'), stp('ui', '界面审查', 'design', 'doc', true, 'human', { after: ['tech'] }), stp('eval', '方案评审', 'review', 'doc', true, 'human', { after: ['tech', 'ui'] }), stp('dev', '按仓库开发', 'dev', 'mr', true, 'auto', { perRepo: true, after: ['cases', 'tech', 'ui', 'eval'] })] },
    { id: 'bugfix', name: 'Bug 修复', steps: [stp('analysis', '定位分析', 'dev', 'doc', false, 'auto'), stp('fix', '按仓库修复', 'dev', 'mr', true, 'auto', { perRepo: true, after: ['analysis'] })] },
    { id: 'research', name: '调研评估', steps: [stp('collect', '资料收集', 'dev', 'doc', true, 'auto'), stp('analyze', '分析评估', 'design', 'doc', true, 'auto', { after: ['collect'] }), stp('conclude', '结论评审', 'review', 'doc', true, 'human', { after: ['analyze'] })] }
  ]
  const TPL_ROLES = ['requirement', 'design', 'dev', 'review']
  const TPL_ARTIFACTS = ['requirement', 'design', 'plan', 'mr', 'review', 'merge', 'deploy', 'test', 'doc', 'memory']
  state.templates = BUILTIN_TPL.map(t => ({ ...structuredClone(t), builtin: true, enabled: true, updatedAt: null, updatedBy: null }))
  const tplUsage = { 'b-feature': 3, bugfix: 1, research: 2 }
  const tplContent = t => JSON.stringify({ id: t.id, name: t.name, description: t.description ?? '', steps: t.steps })
  const tplView = t => {
    const orig = BUILTIN_TPL.find(b => b.id === t.id)
    return { id: t.id, name: t.name, ...(t.description ? { description: t.description } : {}), steps: t.steps, builtin: !!orig, modified: !!orig && tplContent(t) !== tplContent({ ...orig, description: '' }), enabled: t.enabled, usedBy: tplUsage[t.id] ?? 0, updatedAt: t.updatedAt, updatedBy: t.updatedBy }
  }
  const tplFind = id => state.templates.find(t => t.id === id) ?? (() => { throw notFound(`没有流程模板 ${id}`) })()
  const tplAudit = (action, id, before, after, reason) => {
    const sum = t => (t ? { name: t.name, steps: t.steps.length, enabled: t.enabled } : null)
    writeAudit('admin.settings.updated', { section: 'task-templates', action, id, before: sum(before), after: sum(after), ...(reason ? { reason } : {}) })
  }
  route('GET', '/task-templates', () => ({ templates: state.templates.map(tplView), roles: TPL_ROLES, artifacts: TPL_ARTIFACTS, limits: { nameMax: 40, descriptionMax: 200, stepsMax: 20, stepIdMax: 40, titleMax: 40 } }))
  route('PUT', '/task-templates/:id', ({ params, body }) => {
    const draft = toDraft({ ...body, id: params.id, steps: Array.isArray(body?.steps) ? body.steps : [] })
    const problems = checkDraft(draft, { roles: TPL_ROLES, artifacts: TPL_ARTIFACTS })
    if (problems.length) throw new ApiError(400, 'bad_request', `模板不合法：${problems.map(p => `${p.path}：${p.message}`).join('；')}`, { problems })
    const cur = state.templates.find(t => t.id === params.id)
    const base = body.baseUpdatedAt
    if (body.create === true && cur) throw conflict(`编号 ${params.id} 已经被占用，请换一个编号；要改它请去编辑`)
    if (cur ? base === undefined || (base ?? null) !== (cur.updatedAt ?? null) : base !== undefined && base !== null) throw conflict('别人刚改过这份模板，请刷新页面再改（你这次的修改没有保存）')
    const next = { id: params.id, name: clean(body.name), ...(clean(body.description) ? { description: clean(body.description) } : {}), steps: draft.steps.map(({ uid, ...s }) => ({ id: s.id, title: clean(s.title), role: s.role, artifact: s.artifact, required: s.required, gate: s.gate, ...(s.perRepo ? { perRepo: true } : {}), ...(s.after.length ? { after: s.after } : {}) })) }
    const reason = typeof body.reason === 'string' ? body.reason.trim() : ''
    if (cur) {
      const before = structuredClone(cur)
      Object.assign(cur, next, { description: next.description, updatedAt: iso(), updatedBy: adminName })
      tplAudit('save', cur.id, before, cur, reason)
    } else {
      const t = { ...next, builtin: false, enabled: true, updatedAt: iso(), updatedBy: adminName }
      state.templates.push(t)
      tplAudit('create', t.id, null, t, reason)
    }
    return { ok: true, changed: true, created: !cur, template: tplView(tplFind(params.id)) }
  })
  for (const [action, on] of [['enable', true], ['disable', false]]) {
    route('POST', `/task-templates/:id/${action}`, ({ params, body }) => {
      const t = tplFind(params.id)
      if (t.enabled === on) return { ok: true, changed: false, template: tplView(t) }
      const before = structuredClone(t)
      Object.assign(t, { enabled: on, updatedAt: iso(), updatedBy: adminName })
      tplAudit(action, t.id, before, t, typeof body?.reason === 'string' ? body.reason.trim() : '')
      return { ok: true, changed: true, template: tplView(t) }
    })
  }
  route('POST', '/task-templates/:id/restore', ({ params, body }) => {
    const t = tplFind(params.id)
    const orig = BUILTIN_TPL.find(b => b.id === t.id)
    if (!orig) throw conflict(`${t.id} 是自建模板，没有可以恢复的内置版本；不要了可以删除`)
    const before = structuredClone(t)
    Object.assign(t, structuredClone(orig), { description: undefined, updatedAt: iso(), updatedBy: adminName })
    tplAudit('restore', t.id, before, t, typeof body?.reason === 'string' ? body.reason.trim() : '')
    return { ok: true, changed: true, template: tplView(t) }
  })
  route('DELETE', '/task-templates/:id', ({ params }) => {
    const t = tplFind(params.id)
    if (BUILTIN_TPL.some(b => b.id === t.id)) throw conflict(`${t.id} 是内置模板，不能删除（改乱了可以「恢复内置」，不想用可以停用）`)
    state.templates = state.templates.filter(x => x !== t)
    tplAudit('delete', t.id, t, null, '')
    return { ok: true, removed: t.id }
  })
  const FREE_REASON = '免理由（测试期）'
  /** 看正文类操作的理由：开关打开时可以不填（少于 2 个字当没填），审计记「免理由（测试期）」。 */
  const viewReason = (raw, what) => {
    const reason = String(raw ?? '').trim()
    if ([...reason].length > 300) throw bad('理由最多 300 个字')
    if ([...reason].length >= 2) return { reason }
    if (viewing.value) return { reason: FREE_REASON, free: true }
    throw bad(`${what}要写理由（至少 2 个字）`)
  }
  route('GET', '/settings/new-bot', () => newBotView())
  route('PATCH', '/settings/new-bot', ({ body }) => {
    const reason = limitReason(body)
    const v = body?.values
    if (v === null || typeof v !== 'object' || Array.isArray(v)) throw bad('values 要是对象：{ "directory": "role" }（null = 恢复默认）')
    const entries = Object.entries(v)
    if (entries.length === 0) throw bad('没有要改的项')
    let next
    for (const [key, raw] of entries) {
      if (key !== 'directory') throw bad(`不认识的设置项：${key}`)
      if (raw !== null && !DIRECTORY_CHOICES.some(([value]) => value === raw)) throw bad('directory 应为 team | role | hidden（或 null 恢复默认）')
      next = raw
    }
    return setNewBot(next ?? 'team', reason)
  })
  route('POST', '/settings/new-bot/reset', ({ body }) => setNewBot('team', limitReason(body)))

  // ---------- 会话日志（成员亲手对自己 bot 打的字）：列表只有元数据，看正文要写理由、写审计（审计里没有正文） ----------
  const promptDemo = buildPromptDemo(now().getTime())
  const prompts = promptDemo.prompts
  const summaries = promptDemo.summaries
  const PROMPT_DEFAULTS = { enabled: true, retentionDays: 90, aiReplies: true, aiRetentionDays: 30, segmentGapMinutes: 30 }
  const promptSettings = { ...PROMPT_DEFAULTS, updatedAt: null, updatedBy: null }
  const promptSettingsView = () => ({
    settings: [
      { key: 'enabled', label: '收集成员的会话日志（团队总开关）', type: 'boolean', value: promptSettings.enabled, default: true, overridden: promptSettings.enabled !== true },
      { key: 'retentionDays', label: '会话日志保留天数（成员打的字）', type: 'number', unit: '天', min: 1, max: 3650, value: promptSettings.retentionDays, default: 90, overridden: promptSettings.retentionDays !== 90 },
      { key: 'aiReplies', label: '保存 AI 的回复（精简版：已脱敏，不含思考过程和工具输出）', type: 'boolean', value: promptSettings.aiReplies, default: true, overridden: promptSettings.aiReplies !== true },
      { key: 'aiRetentionDays', label: 'AI 回复保留天数', type: 'number', unit: '天', min: 1, max: 3650, value: promptSettings.aiRetentionDays, default: 30, overridden: promptSettings.aiRetentionDays !== 30 },
      { key: 'segmentGapMinutes', label: '聊天切段间隔（分钟）：间隔超过这个时间，就算新的一次聊天；只影响后台怎么分组，不改已存的记录', type: 'number', unit: '分钟', min: 5, max: 720, value: promptSettings.segmentGapMinutes, default: 30, overridden: promptSettings.segmentGapMinutes !== 30 }
    ],
    summary: { configured: options.summaryConfigured === true, hour: 8 },
    updatedAt: promptSettings.updatedAt,
    updatedBy: promptSettings.updatedBy
  })
  function commitPromptSettings(next, touched, reason) {
    const changed = [...new Set(touched)].filter(k => promptSettings[k] !== next[k])
    if (changed.length) {
      const pick = o => Object.fromEntries(changed.map(k => [k, o[k]]))
      const before = pick(promptSettings)
      Object.assign(promptSettings, next)
      const overridden = Object.keys(PROMPT_DEFAULTS).some(k => promptSettings[k] !== PROMPT_DEFAULTS[k])
      Object.assign(promptSettings, overridden ? { updatedAt: iso(), updatedBy: adminName } : { updatedAt: null, updatedBy: null })
      writeAudit('admin.settings.updated', { section: 'prompt-log', before, after: pick(promptSettings), ...(reason ? { reason } : {}) })
    }
    return { ok: true, ...promptSettingsView(), changed }
  }
  route('GET', '/settings/prompt-log', () => promptSettingsView())
  route('PATCH', '/settings/prompt-log', ({ body }) => {
    const reason = limitReason(body)
    const v = body?.values
    if (v === null || typeof v !== 'object' || Array.isArray(v)) throw bad('values 要是对象：{ "enabled": false, "retentionDays": 30, "aiReplies": false, "aiRetentionDays": 7, "segmentGapMinutes": 45 }（null = 恢复默认）')
    const entries = Object.entries(v)
    if (entries.length === 0) throw bad('没有要改的项')
    const next = Object.fromEntries(Object.keys(PROMPT_DEFAULTS).map(k => [k, promptSettings[k]]))
    for (const [key, raw] of entries) {
      if (!(key in PROMPT_DEFAULTS)) throw bad(`不认识的设置项：${key}`)
      if (raw === null) next[key] = PROMPT_DEFAULTS[key]
      else if (key === 'enabled' || key === 'aiReplies') {
        if (typeof raw !== 'boolean') throw bad(`${key} 要是 true 或 false`)
        next[key] = raw
      } else {
        const label = key === 'aiRetentionDays' ? 'AI 回复保留天数' : key === 'segmentGapMinutes' ? '聊天切段间隔' : '保留天数'
        const [min, max, unit] = key === 'segmentGapMinutes' ? [5, 720, '分钟'] : [1, 3650, '天']
        if (typeof raw !== 'number' || !Number.isInteger(raw)) throw bad(`${label}要是整数（${min}～${max} ${unit}），收到：${JSON.stringify(raw)}`)
        if (raw < min || raw > max) throw bad(`${label}要在 ${min}～${max} ${unit}之间，收到：${raw}`)
        next[key] = raw
      }
    }
    return commitPromptSettings(next, entries.map(([k]) => k), reason)
  })
  route('POST', '/settings/prompt-log/reset', ({ body }) => {
    const reason = limitReason(body)
    if (body?.keys !== undefined && (!Array.isArray(body.keys) || body.keys.some(k => typeof k !== 'string'))) throw bad('keys 要是设置项名字的数组；不给 = 全部恢复默认')
    const keys = body?.keys ?? Object.keys(PROMPT_DEFAULTS)
    for (const k of keys) if (!(k in PROMPT_DEFAULTS)) throw bad(`不认识的设置项：${k}`)
    return commitPromptSettings({ ...promptSettings, ...Object.fromEntries(keys.map(k => [k, PROMPT_DEFAULTS[k]])) }, keys, reason)
  })

  const promptFilter = src => {
    const read = key => (typeof src.get === 'function' ? (src.get(key) ?? undefined) : src[key])
    const f = { limit: 50, offset: 0 }
    const owner = read('owner')
    if (owner) f.owner = String(owner)
    const botFilter = read('bot')
    if (botFilter) f.bot = String(botFilter)
    const role = read('role')
    if (role) {
      if (role !== 'user' && role !== 'assistant') throw bad('role 要是 user（人的话）或 assistant（AI 的回复）')
      f.role = role
    }
    const session = read('session')
    if (session) {
      if (!SESSION_ID.test(String(session))) throw bad('session 要是会话编号')
      f.session = String(session)
    }
    for (const key of ['since', 'until']) {
      const v = read(key)
      if (!v) continue
      if (Number.isNaN(Date.parse(v))) throw bad(`${key} 要是时间（ISO 格式，例如 2026-12-01T00:00:00Z）`)
      f[key] = new Date(Date.parse(v)).toISOString()
    }
    for (const [key, min, max] of [['limit', 1, 200], ['offset', 0, 1_000_000], ['id', 1, Number.MAX_SAFE_INTEGER]]) {
      const v = read(key)
      if (v === undefined || v === null || v === '') continue
      const n = typeof v === 'number' ? v : /^\d+$/.test(String(v)) ? Number(v) : NaN
      if (!Number.isInteger(n) || n < min || n > max) throw bad(`${key} 要是 ${min}～${max} 的整数`)
      f[key] = n
    }
    const q = read('q')
    if (q) f.q = String(q)
    return f
  }
  const SESSION_ID = /^[A-Za-z0-9._:@#-]{1,200}$/
  const sessionOf = r => r.sessionId ?? r.conversation
  const promptRows = f => {
    // 平铺列表默认只有人的话；指定了某个会话就两种都看
    const role = f.role ?? (f.session ? undefined : 'user')
    let list = [...prompts].sort((a, b) => b.at.localeCompare(a.at) || b.id - a.id)
    if (f.id !== undefined) list = list.filter(r => r.id === f.id)
    if (f.owner) list = list.filter(r => r.owner === f.owner)
    if (f.bot) list = list.filter(r => r.botId === f.bot)
    if (role) list = list.filter(r => r.role === role)
    if (f.session) list = list.filter(r => sessionOf(r) === f.session)
    if (f.since) list = list.filter(r => r.at >= f.since)
    if (f.until) list = list.filter(r => r.at < f.until)
    if (f.q) list = list.filter(r => r.text.toLowerCase().includes(f.q.toLowerCase()))
    const page = list.slice(f.offset, f.offset + f.limit)
    return { page, next: list.length > f.offset + f.limit ? f.offset + f.limit : null }
  }
  route('GET', '/prompts', ({ query }) => {
    const f = promptFilter(query)
    if (f.q || f.id) throw bad('列表只给元数据，不能按关键词或编号查；要搜正文请用「查看正文」（要写理由）')
    const { page, next } = promptRows(f)
    const range = prompts.filter(r => r.role === 'user' && (!f.since || r.at >= f.since) && (!f.until || r.at < f.until))
    const people = [...new Set(range.map(r => r.owner))].map(owner => ({ owner, ownerName: nameOf(owner), count: range.filter(r => r.owner === owner).length, lastAt: range.filter(r => r.owner === owner).map(r => r.at).sort().at(-1) })).sort((a, b) => b.count - a.count || a.owner.localeCompare(b.owner))
    return { prompts: page.map(({ text, tools, sessionId, ...meta }) => ({ ...meta, sessionId: sessionId ?? meta.conversation, ownerName: nameOf(meta.owner), chars: [...text].length })), people, next }
  })
  route('POST', '/prompts/view', ({ body }) => {
    const { reason, free } = viewReason(body?.reason, '看会话日志正文')
    const f = promptFilter(body ?? {})
    const { page, next } = promptRows(f)
    writeAudit('admin.prompts.viewed', { reason, ...(free ? { reasonFree: true } : {}), ...(f.owner ? { owner: f.owner } : {}), ...(f.bot ? { bot: f.bot } : {}), ...(f.role ? { role: f.role } : {}), ...(f.session ? { sessionId: f.session } : {}), ...(f.since ? { since: f.since } : {}), ...(f.until ? { until: f.until } : {}), ...(f.q ? { hasKeyword: true, keywordChars: [...f.q].length } : {}), ...(f.id ? { promptId: f.id } : {}), ...(f.offset ? { offset: f.offset } : {}), count: page.length })
    return { prompts: page.map(({ tools, sessionId, ...r }) => ({ ...r, sessionId: sessionId ?? r.conversation, ...(tools ? { tools } : {}), ownerName: nameOf(r.owner), chars: [...r.text].length })), count: page.length, next }
  })
  // 按会话聚合：列表免理由、不含正文（带 q 要理由、写审计）；详情要理由、写审计
  route('GET', '/prompts/sessions', ({ query }) => {
    const f = promptFilter(query)
    if (f.id || f.role || f.session) throw bad('会话列表不支持 id / role / session 筛选')
    const searched = f.q ? viewReason(query.get('reason'), '按关键词搜会话') : undefined
    const hit = prompts.filter(r => (!f.owner || r.owner === f.owner) && (!f.bot || r.botId === f.bot) && (!f.since || r.at >= f.since) && (!f.until || r.at < f.until) && (!f.q || r.text.toLowerCase().includes(f.q.toLowerCase())))
    const keys = [...new Set(hit.map(r => `${r.botId}\u0000${sessionOf(r)}`))]
    const all = keys.map(k => {
      const [botId, sessionId] = k.split('\u0000')
      const rs = prompts.filter(r => r.botId === botId && sessionOf(r) === sessionId)
      const times = rs.map(r => r.at).sort()
      return { sessionId, botId, owner: rs[0].owner, ownerName: nameOf(rs[0].owner), firstAt: times[0], lastAt: times.at(-1), userCount: rs.filter(r => r.role === 'user').length, assistantCount: rs.filter(r => r.role === 'assistant').length }
    }).sort((a, b) => b.lastAt.localeCompare(a.lastAt) || a.sessionId.localeCompare(b.sessionId))
    const sessions = all.slice(f.offset, f.offset + f.limit)
    if (searched) writeAudit('admin.prompts.sessions.searched', { reason: searched.reason, ...(searched.free ? { reasonFree: true } : {}), hasKeyword: true, keywordChars: [...f.q].length, ...(f.owner ? { owner: f.owner } : {}), ...(f.bot ? { bot: f.bot } : {}), ...(f.since ? { since: f.since } : {}), ...(f.until ? { until: f.until } : {}), count: sessions.length })
    return { sessions, next: all.length > f.offset + f.limit ? f.offset + f.limit : null }
  })
  route('POST', '/prompts/sessions/:sessionId/view', ({ params, body }) => {
    if (!SESSION_ID.test(params.sessionId)) throw bad('会话编号不对')
    const { reason, free } = viewReason(body?.reason, '看会话详情')
    const botFilter = body?.bot ? String(body.bot) : undefined
    const intOf = (key, min, max, dflt) => {
      const v = body?.[key]
      if (v === undefined || v === null || v === '') return dflt
      if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) throw bad(`${key} 要是 ${min}～${max} 的整数`)
      return v
    }
    const limit = intOf('limit', 1, 500, 200)
    const f = { offset: intOf('offset', 0, 1_000_000, 0) }
    const all = segmentize(prompts.filter(r => sessionOf(r) === params.sessionId && (!botFilter || r.botId === botFilter)))
    const page = all.slice(f.offset, f.offset + limit)
    if (page.length === 0 && !f.offset) throw notFound(`没有这个会话：${params.sessionId}`)
    writeAudit('admin.prompts.session.viewed', { reason, ...(free ? { reasonFree: true } : {}), sessionId: params.sessionId, ...(botFilter ? { bot: botFilter } : {}), ...(f.offset ? { offset: f.offset } : {}), count: page.length })
    const first = page[0]
    const segs = []
    for (const r of all) {
      const last = segs.at(-1)
      if (last && last.segmentId === r.segmentId) (last.lastAt = r.at, last.count += 1)
      else segs.push({ segmentId: r.segmentId, firstAt: r.at, lastAt: r.at, count: 1 })
    }
    return { sessionId: params.sessionId, botId: first?.botId ?? botFilter ?? null, owner: first?.owner ?? null, ownerName: first ? nameOf(first.owner) : null, records: page.map(({ sessionId, tools, ...r }) => ({ ...r, ...(tools ? { tools } : {}), chars: [...r.text].length })), segments: segs, count: page.length, next: all.length > f.offset + limit ? f.offset + limit : null }
  })
  // 「一次聊天」：同一个会话里相邻两条记录间隔不超过「聊天切段间隔」的连续记录；segmentId = <会话编号>#<这一段第一条记录的 id>
  function segmentize(rows) {
    const rank = r => (r.role === 'user' ? 0 : 1)
    const sorted = [...rows].sort((a, b) => a.botId.localeCompare(b.botId) || a.at.localeCompare(b.at) || rank(a) - rank(b) || a.seq - b.seq || a.id - b.id)
    const gap = promptSettings.segmentGapMinutes * 60_000
    let segFirst = null
    let prev = null
    return sorted.map(r => {
      if (!prev || prev.botId !== r.botId || sessionOf(prev) !== sessionOf(r) || Date.parse(r.at) - Date.parse(prev.at) > gap) segFirst = r.id
      prev = r
      return { ...r, segmentId: `${sessionOf(r)}#${segFirst}` }
    })
  }
  route('GET', '/prompts/segments', ({ query }) => {
    const f = promptFilter(query)
    if (f.id || f.role || f.session) throw bad('列表不支持 id / role / session 筛选')
    const searched = f.q ? viewReason(query.get('reason'), '按关键词搜聊天') : undefined
    const match = r => (!f.owner || r.owner === f.owner) && (!f.bot || r.botId === f.bot) && (!f.since || r.at >= f.since) && (!f.until || r.at < f.until) && (!f.q || r.text.toLowerCase().includes(f.q.toLowerCase()))
    const keys = new Set(prompts.filter(match).map(r => `${r.botId}\u0000${sessionOf(r)}`))
    const rows = segmentize(prompts.filter(r => keys.has(`${r.botId}\u0000${sessionOf(r)}`)))
    const bySeg = new Map()
    for (const r of rows) {
      const k = `${r.botId}\u0000${r.segmentId}`
      if (!bySeg.has(k)) bySeg.set(k, { rows: [], hit: false })
      const e = bySeg.get(k)
      e.rows.push(r)
      if (match(r)) e.hit = true
    }
    const all = [...bySeg.values()].filter(e => e.hit).map(({ rows: rs }) => {
      const times = rs.map(r => r.at).sort()
      return { segmentId: rs[0].segmentId, sessionId: sessionOf(rs[0]), botId: rs[0].botId, owner: rs[0].owner, ownerName: nameOf(rs[0].owner), firstAt: times[0], lastAt: times.at(-1), durationMinutes: Math.round((Date.parse(times.at(-1)) - Date.parse(times[0])) / 60_000), userCount: rs.filter(r => r.role === 'user').length, assistantCount: rs.filter(r => r.role === 'assistant').length }
    }).sort((a, b) => b.lastAt.localeCompare(a.lastAt) || a.segmentId.localeCompare(b.segmentId))
    const segments = all.slice(f.offset, f.offset + f.limit)
    if (searched) writeAudit('admin.prompts.segments.searched', { reason: searched.reason, ...(searched.free ? { reasonFree: true } : {}), hasKeyword: true, keywordChars: [...f.q].length, ...(f.owner ? { owner: f.owner } : {}), ...(f.bot ? { bot: f.bot } : {}), ...(f.since ? { since: f.since } : {}), ...(f.until ? { until: f.until } : {}), count: segments.length })
    return { segments, next: all.length > f.offset + f.limit ? f.offset + f.limit : null }
  })
  route('POST', '/prompts/segments/:segmentId/view', ({ params: raw, body }) => {
    const params = { segmentId: decodeURIComponent(raw.segmentId) } // 编号里有 #，客户端会编码成 %23
    if (!SESSION_ID.test(params.segmentId)) throw bad('聊天编号不对')
    const { reason, free } = viewReason(body?.reason, '看聊天详情')
    const intOf = (key, min, max, dflt) => {
      const v = body?.[key]
      if (v === undefined || v === null || v === '') return dflt
      if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) throw bad(`${key} 要是 ${min}～${max} 的整数`)
      return v
    }
    const limit = intOf('limit', 1, 500, 200)
    const offset = intOf('offset', 0, 1_000_000, 0)
    const m = /^(.+)#(\d+)$/.exec(params.segmentId)
    const all = m ? segmentize(prompts.filter(r => sessionOf(r) === m[1])).filter(r => r.segmentId === params.segmentId) : []
    const page = all.slice(offset, offset + limit)
    if (page.length === 0 && !offset) throw notFound(`没有这次聊天：${params.segmentId}（改过切段间隔的话，聊天编号会变，请重新从列表进入）`)
    writeAudit('admin.prompts.segment.viewed', { reason, ...(free ? { reasonFree: true } : {}), sessionId: m[1], segmentId: params.segmentId, ...(offset ? { offset } : {}), count: page.length })
    const first = page[0]
    return { segmentId: params.segmentId, sessionId: m[1], botId: first?.botId ?? null, owner: first?.owner ?? null, ownerName: first ? nameOf(first.owner) : null, records: page.map(({ sessionId, tools, ...r }) => ({ ...r, ...(tools ? { tools } : {}), chars: [...r.text].length })), count: page.length, next: all.length > offset + limit ? offset + limit : null }
  })
  route('GET', '/prompts/summaries', () => ({ summaries: [...summaries].sort((a, b) => b.week.localeCompare(a.week)).map(({ overview, people, ...meta }) => ({ ...meta, people: people.length })) }))
  route('GET', '/prompts/summaries/:week', ({ params }) => ({ summary: summaries.find(s => s.week === params.week) ?? (() => { throw notFound(`没有这一周的总结：${params.week}`) })() }))
  route('POST', '/prompts/summaries/generate', ({ body }) => {
    const week = String(body?.week ?? '').trim()
    if (week && !/^\d{4}-\d{2}-\d{2}$/.test(week)) throw bad('week 要是某一周周一的日期，例如 2026-11-23')
    const existing = week ? summaries.find(s => s.week === week) : [...summaries].sort((a, b) => b.week.localeCompare(a.week))[0]
    writeAudit('admin.prompts.summary.generate', { ...(week ? { week } : {}), created: false, ...(existing ? { resultWeek: existing.week, method: existing.method } : {}) })
    return { created: false, summary: existing ?? null }
  })

  // 管理员直接改 bot 的角色
  route('POST', '/bots/:id/role', ({ params, body }) => {
    const bot = botOrThrow(params.id)
    const reason = limitReason(body)
    if (bot.status === 'revoked') throw conflict(`${bot.id} 的令牌已经吊销，不能改角色`)
    const role = body?.role
    if (typeof role !== 'string' || !role) throw bad('要给 role（角色清单里的 key）')
    if (!roleKnown(role)) throw bad(`角色必须是清单里的：${state.roles.map(r => r.key).join(' / ')}`)
    if (role === bot.role) throw bad(`${bot.id} 现在就是 ${role}，没有变化`)
    if (isCritical(role) && bot.trust !== 'hosted') throw bad(`${role} 是关键链路角色，只能由 hosted（托管）bot 担任，不能是 ${bot.trust}`)
    const from = bot.role
    bot.role = role
    // 这个 bot 正在等的改角色申请一起关掉：改成的正好是它想要的 = approved，否则 = rejected；都写「已被管理员直接处理」
    const pending = state.roleRequests.find(r => r.botId === bot.id && r.status === 'pending')
    if (pending) {
      Object.assign(pending, { status: pending.toRole === role ? 'approved' : 'rejected', decidedBy: adminName, decidedAt: iso(), decisionReason: `已被管理员直接处理（直接改成了 ${role}）` })
      writeAudit('role.request.closed', { request: pending.id, bot: bot.id, wanted: pending.toRole, status: pending.status, via: 'admin-direct' })
    }
    writeAudit('admin.bot.role_changed', { botId: bot.id, from, to: role, ...(reason ? { reason } : {}), ...(pending ? { closedRequest: pending.id } : {}) })
    state.inbox.push({ id: `P-r${state.inbox.length + 1}`, person: bot.owner, from: 'system', kind: 'notify', workItem: null, body: `你名下的 bot ${bot.id} 的角色已由管理员 ${adminName} 从「${roleLabelOf(from)}」改为「${roleLabelOf(role)}」${reason ? `：${reason}` : ''}。${pending ? `你的申请（想改成「${roleLabelOf(pending.toRole)}」）已由管理员直接处理。` : ''}`, createdAt: iso(), read: false, readAt: null })
    return { ok: true, bot: view(bot) }
  })

  // ---------- 邀请码（一次性链接）：和母舰一样，库里只存哈希，code 只在创建时返回一次 ----------
  state.invites = applyDemo ? applyDemo.invites : []
  const SAFE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
  // 一次性邀请（maxUses = 1）：usedAt 有值就是已使用；多人邀请：名额用满才是已使用（usedAt 是最近一次使用的时间）
  const inviteStatus = i => ((i.maxUses > 1 ? (i.useCount ?? 0) >= i.maxUses : i.usedAt) ? 'used' : i.revokedAt ? 'revoked' : Date.parse(i.expiresAt) <= now().getTime() ? 'expired' : 'pending')
  const inviteView = i => ({ id: i.id, status: inviteStatus(i), owner: i.owner || null, ownerName: i.owner ? ((n) => (n && n !== i.owner ? n : (i.ownerName ?? n ?? i.owner)))(peopleStore.get(i.owner)?.displayName) : null, botId: i.botId || null, maxUses: i.maxUses ?? 1, useCount: i.useCount ?? (i.usedAt ? 1 : 0), requireApproval: i.requireApproval === true, uses: (i.uses ?? []).map(u => ({ personName: u.personName ?? null, botId: u.botId ?? null, usedAt: u.usedAt, pending: u.deviceRequestId != null && u.botId == null })), role: i.role, roleLabel: roleLabelOf(i.role), trust: i.trust, note: i.note, createdBy: i.createdBy, createdAt: i.createdAt, expiresAt: i.expiresAt, usedAt: i.usedAt, usedBotId: i.usedBotId, revokedAt: i.revokedAt, revokedBy: i.revokedBy })
  route('GET', '/invites', () => ({ invites: [...state.invites].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id)).map(inviteView) }))
  route('POST', '/invites', ({ body }) => {
    const b = body ?? {}
    const blank = v => v === undefined || v === null || v === ''
    const maxUses = blank(b.maxUses) ? 1 : b.maxUses
    if (typeof maxUses !== 'number' || !Number.isInteger(maxUses) || maxUses < 1 || maxUses > 100) throw bad('最多几个人要是 1～100 的整数，默认 1（一次性邀请）')
    if (!blank(b.requireApproval) && typeof b.requireApproval !== 'boolean') throw bad('requireApproval 要是 true 或 false')
    const group = maxUses > 1
    if (group && (!blank(b.owner) || !blank(b.ownerName) || !blank(b.botId))) throw bad('多人邀请不用填主人编号、显示名和 bot 编号：每个人兑换时自己填名字，编号自动生成')
    const owner = group ? '' : typeof b.owner === 'string' ? b.owner.trim() : ''
    if (!group && (!SAFE.test(owner) || owner.length > 64)) throw bad('要填主人编号（字母、数字、点、下划线、连字符，最多 64 个）')
    const ownerName = !group && typeof b.ownerName === 'string' && b.ownerName.trim() !== '' ? personName(b.ownerName) : null
    const botId = group ? '' : typeof b.botId === 'string' && b.botId.trim() !== '' ? b.botId.trim() : `${owner}-bot`
    if (!group && (!SAFE.test(botId) || botId.length > 64)) throw bad(`bot 编号不合法：${botId}`)
    if (typeof b.role !== 'string' || !roleKnown(b.role)) throw bad(`角色必须是清单里的：${state.roles.map(r => r.key).join(' / ')}`)
    const trust = b.trust === undefined || b.trust === '' ? 'local' : b.trust
    if (!TRUSTS.includes(trust)) throw bad(`信任等级应为 ${TRUSTS.join(' | ')}`)
    if (isCritical(b.role) && trust !== 'hosted') throw bad(`${b.role} 是关键链路角色，只能由 hosted（托管）bot 担任，不能是 ${trust}`)
    const ttl = b.ttlHours === undefined || b.ttlHours === null || b.ttlHours === '' ? 72 : b.ttlHours
    if (typeof ttl !== 'number' || !Number.isInteger(ttl) || ttl < 1 || ttl > 720) throw bad('有效期要是 1～720 小时的整数，默认 72')
    if (b.note !== undefined && b.note !== null && (typeof b.note !== 'string' || [...b.note.trim()].length > 100)) throw bad('备注最多 100 个字')
    const existing = group ? undefined : state.bots.find(x => x.id === botId)
    if (existing && (existing.status === 'revoked' || existing.owner !== owner)) throw conflict(`bot 编号 ${botId} 已经被占用，换一个`)
    const code = `msi_${randomBytes(24).toString('base64url')}`
    const at = now().getTime()
    const invite = { id: `INV-${randomUUID().slice(0, 8)}`, codeHash: hash(code).toString('hex'), owner, ownerName, botId, role: b.role, trust, note: typeof b.note === 'string' && b.note.trim() ? b.note.trim() : null, createdBy: adminName, createdAt: new Date(at).toISOString(), expiresAt: new Date(at + ttl * 3_600_000).toISOString(), usedAt: null, usedBotId: null, revokedAt: null, revokedBy: null, maxUses, useCount: 0, requireApproval: b.requireApproval === true, uses: [] }
    state.invites.push(invite)
    writeAudit('admin.invite.created', { invite: invite.id, ...(group ? {} : { owner, botId }), ...(ownerName ? { ownerName } : {}), role: b.role, trust, ttlHours: ttl, expiresAt: invite.expiresAt, ...(group ? { maxUses } : {}), ...(b.requireApproval === true ? { requireApproval: true } : {}) })
    return { __created: { id: invite.id, link: `${publicBase()}/join/${code}`, code, expiresAt: invite.expiresAt } }
  })
  route('DELETE', '/invites/:id', ({ params }) => {
    const i = state.invites.find(x => x.id === params.id) ?? (() => { throw notFound(`没有这个邀请：${params.id}`) })()
    const status = inviteStatus(i)
    if (status !== 'pending') throw conflict(`这个邀请已经${status === 'used' ? '被使用了' : status === 'expired' ? '过期了' : '作废过了'}，不用再作废`)
    Object.assign(i, { revokedAt: iso(), revokedBy: adminName })
    writeAudit('admin.invite.revoked', { invite: i.id, ...(i.owner ? { owner: i.owner, botId: i.botId } : { maxUses: i.maxUses, useCount: i.useCount ?? 0 }) })
    return { ok: true }
  })

  // ---------- 人 ----------
  const personView = p => ({ id: p.id, displayName: p.displayName, createdAt: p.createdAt, updatedAt: p.updatedAt, bots: state.bots.filter(b => b.status === 'active' && b.owner === p.id).length })
  route('GET', '/people', () => ({ people: [...peopleStore.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)).map(personView) }))
  route('PATCH', '/people/:id', ({ params, body }) => {
    const p = peopleStore.get(params.id) ?? (() => { throw notFound(`没有这个人：${params.id}`) })()
    const name = personName(body?.displayName)
    const changed = name !== p.displayName
    if (changed) {
      writeAudit('admin.person.renamed', { person: p.id, before: p.displayName, after: name })
      Object.assign(p, { displayName: name, updatedAt: iso() })
    }
    return { ok: true, changed, person: personView(p) }
  })

  // ---------- 接力：关卡、接力设置 ----------
  const GATE_STATES = ['pending', 'confirmed', 'rejected', 'superseded']
  route('GET', '/gates', ({ query }) => {
    const st = query.get('state') || ''
    if (st && !GATE_STATES.includes(st)) throw bad(`state 应为 ${GATE_STATES.join(' / ')}`)
    return { gates: state.gates.filter(g => (!st || g.state === st) && (!query.get('workItem') || g.workItem === query.get('workItem'))).sort((a, b) => b.createdAt.localeCompare(a.createdAt)) }
  })
  route('GET', '/gates/:id', ({ params }) => state.gates.find(g => g.id === params.id) ?? (() => { throw notFound(`找不到关卡：${params.id}`) })())
  const decideGate = (id, decision, body) => {
    const g = state.gates.find(x => x.id === id) ?? (() => { throw notFound(`找不到关卡：${id}`) })()
    const reason = String(body?.reason ?? '').trim()
    if (decision === 'reject' && !reason) throw bad('驳回关卡必须写理由')
    if (g.state === 'superseded') throw new ApiError(409, 'stale_sha', `${id} 针对的提交已经被新提交取代，结论作废，不能确认`)
    if (g.state !== 'pending') throw conflict(`${id} 当前是 ${g.state}，只有待确认的关卡能确认或驳回`)
    Object.assign(g, { state: decision === 'approve' ? 'confirmed' : 'rejected', decidedBy: adminName, decidedAt: iso(), updatedAt: iso(), ...(reason ? { reason } : {}) })
    const card = workItemData.cards.find(c => c.workItem === g.workItem)
    if (card) Object.assign(card, { relay: { ...(card.relay ?? {}), step: decision === 'approve' ? 'merge' : 'human', label: decision === 'approve' ? '合并中' : '转人处理', gate: null }, status: { kind: decision === 'approve' ? 'active' : 'waiting_human', label: decision === 'approve' ? '合并服务 · 已派发' : `等人处理：${reason}`, reason: '', since: iso(), action: null, waitingFor: decision === 'approve' ? null : 'human' }, updatedAt: iso() })
    writeAudit(`admin.gate.${decision}`, { gateId: id, workItem: g.workItem, ...(reason ? { reason } : {}) })
    return { ok: true, gate: g, next: decision === 'approve' ? { result: 'created', step: 'merge' } : { result: 'human', step: g.kind } }
  }
  route('POST', '/gates/:id/approve', ({ params, body }) => decideGate(params.id, 'approve', body))
  route('POST', '/gates/:id/confirm', ({ params, body }) => decideGate(params.id, 'approve', body))
  route('POST', '/gates/:id/reject', ({ params, body }) => decideGate(params.id, 'reject', body))
  const relayView = () => ({ repos: Object.entries(state.relayRepos).sort(([a], [b]) => a.localeCompare(b)).map(([repo, cfg]) => { const a = cardRows(repo).find(r => r.status === 'active'); return { repo, ...cfg, card: a ? { rev: a.rev } : null } }), timeoutMinutes: 30, updatedAt: state.relayUpdatedAt ?? null, updatedBy: state.relayUpdatedAt ? adminName : null })
  // ---------- 仓库交付卡（方案 docs/plans/delivery-card.md） ----------
  // state.deliveryCards：{ 仓库: [行] }；行 = { rev, status, baseRev, content, meta, createdAt, updatedAt }。测试可以直接改。
  const CARD_OPEN = ['checking', 'ready', 'failed']
  const HIGH_RISK = ['testBranch', 'env', 'deploy.kind', 'deploy.pipelineId', 'deploy.name', 'deploy.sourceUrl']
  const cardRows = repo => state.deliveryCards[repo] ?? []
  const flatCard = (v, path = '', out = {}) => {
    if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) flatCard(x, path ? `${path}.${k}` : k, out)
    else if (v !== undefined) out[path] = String(v)
    return out
  }
  const mkChecks = (ok, at) => [
    { id: 'D1', level: 'block', ok, text: ok ? '流水线 123456 可读' : '流水线读不到：编号不对，或者没有权限', role: 'deploy', at },
    { id: 'D2', level: 'block', ok: true, text: '名字不像正式环境', role: 'deploy', at },
    { id: 'D5', level: 'warn', ok: false, text: '能不能运行：只读检查做不到，第一次真跑时才知道', role: 'deploy', at }
  ]
  const cardBrief = r => ({ rev: r.rev, status: r.status, at: r.updatedAt, via: r.meta.via, author: r.meta.author, blocked: r.meta.checks.filter(c => c.level === 'block' && !c.ok).length, ...(r.meta.postCheckFailed ? { postCheckFailed: true } : {}) })
  const cardOwner = repo => { const rows = cardRows(repo); return ((rows.find(r => r.status === 'active') ?? rows.find(r => CARD_OPEN.includes(r.status)) ?? rows[0])?.content.owner) ?? null }
  const needsAck = r => {
    if (r.content.deploy.kind !== 'flow') return false
    if (r.meta.checks.some(c => c.id === 'D8' && c.ok)) return false
    const base = cardRows(r.repo ?? r.content.repo).find(x => x.rev === r.baseRev)
    return !(base?.meta.pipelineAck?.pipelineId === r.content.deploy.pipelineId)
  }
  const cardFull = r => {
    const base = cardRows(r.content.repo).find(x => x.rev === r.baseRev)
    const a = base ? flatCard(base.content) : {}
    const b = flatCard(r.content)
    const diff = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort().filter(k => a[k] !== b[k]).map(k => ({ field: k, before: a[k] ?? null, after: b[k] ?? null, highRisk: HIGH_RISK.includes(k) }))
    return { repo: r.content.repo, rev: r.rev, status: r.status, baseRev: r.baseRev, content: r.content, meta: r.meta, createdAt: r.createdAt, updatedAt: r.updatedAt, diff, needsPipelineAck: needsAck(r) }
  }
  const staticCardProblems = c => {
    const problems = []
    const put = (id, field, text) => problems.push({ id, field, text })
    if (typeof c?.repo !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/.test(c.repo)) put('S1', 'repo', 'repo：仓库名只含字母、数字、点、下划线、斜杠、连字符')
    if (!c?.testBranch) put('S1', 'testBranch', 'testBranch：要写测试分支')
    else if (/^(main|master|trunk|prod|production|stable|release|online|live)$/i.test(c.testBranch) || /^(release|releases|hotfix)\//i.test(c.testBranch)) put('S2', 'testBranch', `测试分支 ${c.testBranch} 是正式分支（main / master / 发布分支…），接力链路永远不合进去`)
    if (!c?.env) put('S1', 'env', 'env：要写测试环境')
    else if (/^(prod|production|online|live|release|master|main)(\b|[-_.]|$)/i.test(c.env)) put('S3', 'env', `环境 ${c.env} 看起来是正式环境，接力链路不碰正式环境`)
    if (c?.deploy?.kind === 'flow' && !/^\d{1,20}$/.test(c.deploy.pipelineId ?? '')) put('S1', 'deploy.pipelineId', 'deploy.pipelineId：流水线编号是数字')
    for (const [f, u] of [['test.baseUrl', c?.test?.baseUrl], ['verify.url', c?.verify?.url]]) if (u !== undefined && !/^https?:\/\//.test(u)) put('S4', f, `${f} 只能是 http(s) 网址`)
    else if (u !== undefined && /^https?:\/\/(169\.254\.|100\.100\.100\.200)/.test(u)) put('S4', f, `${f} 不能指向云服务器元数据地址或链路本地地址`)
    if (JSON.stringify(c ?? {}).match(/(mss_|mst_|msa_|[?&](token|secret)=)/i)) put('S1', undefined, '有值看起来像令牌或密钥：令牌只放在主机文件里，不能写进卡')
    return problems
  }
  const newCardDraft = (body, admin, via) => {
    const c = body?.content
    const problems = staticCardProblems(c)
    if (problems.length) throw new ApiError(400, 'card_bad_content', `卡的内容不合格：${problems.map(p => p.text).join('；')}`, { problems })
    const rows = (state.deliveryCards[c.repo] ??= [])
    const active = rows.find(r => r.status === 'active')
    if ((body.baseRev ?? null) !== (active?.rev ?? null)) throw new ApiError(409, 'card_conflict', `草稿是在 r${String(body.baseRev ?? '（没有）')} 上改的，但现在生效的是 ${active ? `r${active.rev}` : '（没有）'}，请刷新后再试`)
    for (const r of rows) if (CARD_OPEN.includes(r.status)) Object.assign(r, { status: 'superseded', updatedAt: iso() })
    const at = iso()
    const row = { rev: Math.max(0, ...rows.map(r => r.rev)) + 1, status: 'ready', baseRev: active?.rev ?? null, content: c, meta: { author: { kind: 'admin', id: admin }, via, ...(body.reason ? { reason: body.reason } : {}), checks: mkChecks(true, at), check: { startedAt: at, done: {}, pending: false } }, createdAt: at, updatedAt: at }
    rows.push(row)
    writeAudit('card.draft', { repo: c.repo, rev: row.rev, via })
    return row
  }
  if (options.cards) {
    const t = now().getTime()
    const at = n => iso(t - n * 60_000)
    const checksOk = n => [...mkChecks(true, at(n)), { id: 'D8', level: 'block', ok: true, text: '流水线 123456 在主机已知的流水线里', role: 'deploy', at: at(n) }]
    state.deliveryCards['acme/demo-app'] = [
      { rev: 1, status: 'retired', baseRev: null, content: { repo: 'acme/demo-app', testBranch: 'dev-test', env: 'acme-test', deploy: { kind: 'command', name: 'deploy-demo' }, test: { baseUrl: 'https://test.example.com' }, owner: 'alice' }, meta: { author: { kind: 'admin', id: 'bob' }, via: 'admin_form', checks: [], check: { startedAt: at(900), done: {}, pending: false } }, createdAt: at(900), updatedAt: at(600) },
      { rev: 3, status: 'active', baseRev: 1, content: { repo: 'acme/demo-app', testBranch: 'dev-test', env: 'acme-test', deploy: { kind: 'flow', pipelineId: '123456', sourceUrl: 'https://git.example.com/acme/demo-app.git' }, verify: { url: 'https://test.example.com/version' }, test: { baseUrl: 'https://test.example.com', versionPath: '/version' }, owner: 'alice' }, meta: { author: { kind: 'admin', id: 'bob' }, via: 'admin_form', checks: checksOk(300), check: { startedAt: at(300), done: {}, pending: false }, decided: { by: 'alice', at: at(290) }, pipelineAck: { pipelineId: '123456', by: 'alice', at: at(290) } }, createdAt: at(300), updatedAt: at(290) },
      { rev: 4, status: 'ready', baseRev: 3, content: { repo: 'acme/demo-app', testBranch: 'dev-test', env: 'acme-test', deploy: { kind: 'flow', pipelineId: '123457', sourceUrl: 'https://git.example.com/acme/demo-app.git' }, verify: { url: 'https://test.example.com/version' }, test: { baseUrl: 'https://test.example.com', versionPath: '/version' }, owner: 'alice' }, meta: { author: { kind: 'bot', id: 'delivery-bot' }, via: 'mcp', instructor: 'alice', sources: { 'deploy.pipelineId': '流水线换成 123457' }, checks: mkChecks(true, at(5)).map(c => ({ ...c, text: c.text.replace('123456', '123457') })), check: { startedAt: at(6), done: {}, pending: false } }, createdAt: at(6), updatedAt: at(5) }
    ]
    state.deliveryCards['acme/shop-web'] = [
      { rev: 1, status: 'failed', baseRev: null, content: { repo: 'acme/shop-web', testBranch: 'dev-test', env: 'acme-shop-test', deploy: { kind: 'flow', pipelineId: '123458' }, test: { baseUrl: 'https://shop-test.example.com' } }, meta: { author: { kind: 'admin', id: 'bob' }, via: 'import', checks: mkChecks(false, at(20)), check: { startedAt: at(21), done: {}, pending: false } }, createdAt: at(21), updatedAt: at(20) }
    ]
  }
  route('GET', '/delivery-cards', () => ({ repos: Object.keys(state.deliveryCards).sort().map(repo => { const rows = cardRows(repo); const a = rows.find(r => r.status === 'active'); const o = rows.find(r => CARD_OPEN.includes(r.status)); return { repo, active: a ? cardBrief(a) : null, open: o ? cardBrief(o) : null, owner: cardOwner(repo) } }) }))
  route('GET', '/delivery-cards/repo', ({ query }) => {
    const repo = query.get('repo') ?? ''
    const rows = cardRows(repo)
    if (!rows.length) throw new ApiError(404, 'card_not_found', `仓库 ${repo} 还没有交付卡`)
    const a = rows.find(r => r.status === 'active')
    const o = rows.find(r => CARD_OPEN.includes(r.status))
    return { repo, owner: cardOwner(repo), active: a ? cardFull(a) : null, open: o ? cardFull(o) : null, history: rows.map(cardBrief) }
  })
  route('GET', '/delivery-cards/rev', ({ query }) => {
    const r = cardRows(query.get('repo') ?? '').find(x => x.rev === Number(query.get('rev')))
    if (!r) throw new ApiError(404, 'card_not_found', `找不到交付卡 ${query.get('repo')} r${query.get('rev')}`)
    return cardFull(r)
  })
  route('POST', '/delivery-cards/drafts', ({ body }) => {
    const row = newCardDraft(body, adminName, 'admin_form')
    return { repo: row.content.repo, rev: row.rev, status: row.status, warnings: row.meta.checks.filter(c => !c.ok) }
  })
  const cardOf = body => cardRows(body?.repo ?? '').find(r => r.rev === body?.rev) ?? (() => { throw new ApiError(404, 'card_not_found', `找不到交付卡 ${body?.repo} r${body?.rev}`) })()
  route('POST', '/delivery-cards/recheck', ({ body }) => {
    const r = cardOf(body)
    if (!['ready', 'failed'].includes(r.status)) throw new ApiError(409, 'not_checkable', `r${r.rev} 现在是 ${r.status}，只有校验过的草稿能重新校验`)
    Object.assign(r, { status: 'checking', updatedAt: iso() })
    r.meta.check = { startedAt: iso(), done: {}, pending: true }
    writeAudit('card.recheck', { repo: body.repo, rev: r.rev })
    return { ok: true, status: 'checking' }
  })
  route('POST', '/delivery-cards/confirm', ({ body }) => {
    const r = cardOf(body)
    if (r.status !== 'ready') throw new ApiError(409, 'card_not_ready', `r${r.rev} 现在是 ${r.status}，不能确认`)
    const owner = cardOwner(body.repo)
    const reason = String(body.reason ?? '').trim()
    if (owner && owner !== adminName && [...reason].length < 5) throw new ApiError(400, 'reason_required', `这张卡的负责人是 ${owner}：替他确认要写理由（至少 5 个字，写清楚怎么联系上他的）`)
    let ack = r.meta.pipelineAck
    if (needsAck(r)) {
      if (String(body.ackPipelineId ?? '').trim() !== r.content.deploy.pipelineId) throw new ApiError(409, 'pipeline_ack_required', `流水线 ${r.content.deploy.pipelineId} 是新流水线：确认前请把流水线编号再输入一遍（ackPipelineId）`)
      ack = { pipelineId: r.content.deploy.pipelineId, by: adminName, at: iso() }
    }
    const old = cardRows(body.repo).find(x => x.status === 'active')
    if (old) Object.assign(old, { status: 'retired', updatedAt: iso() })
    r.meta = { ...r.meta, decided: { by: adminName, at: iso(), ...(owner && owner !== adminName ? { onBehalfOf: owner } : {}), ...(reason ? { reason } : {}) }, ...(ack ? { pipelineAck: ack } : {}) }
    Object.assign(r, { status: 'active', updatedAt: iso() })
    writeAudit('card.confirm', { repo: body.repo, rev: r.rev, ...(reason ? { reason } : {}), ...(ack ? { ackPipelineId: ack.pipelineId } : {}) })
    return { ok: true, repo: body.repo, rev: r.rev, retired: old?.rev ?? null }
  })
  route('POST', '/delivery-cards/reject', ({ body }) => {
    const r = cardOf(body)
    const reason = String(body.reason ?? '').trim()
    if ([...reason].length < 2) throw new ApiError(400, 'reason_required', '驳回要写理由（至少 2 个字）')
    if (!CARD_OPEN.includes(r.status)) throw new ApiError(409, 'card_not_ready', `r${r.rev} 现在是 ${r.status}，不能驳回`)
    r.meta = { ...r.meta, decided: { by: adminName, at: iso(), reason } }
    Object.assign(r, { status: 'rejected', updatedAt: iso() })
    writeAudit('card.reject', { repo: body.repo, rev: r.rev, reason })
    return { ok: true }
  })
  route('POST', '/delivery-cards/rollback', ({ body }) => {
    const rows = cardRows(body?.repo ?? '')
    const active = rows.find(r => r.status === 'active')
    if (!active) throw new ApiError(404, 'card_not_found', `仓库 ${body?.repo} 没有生效的卡，没有可回滚的`)
    const target = body.toRev == null ? [...rows].reverse().find(r => r.status === 'retired') : rows.find(r => r.rev === body.toRev)
    if (!target || target.status !== 'retired') throw new ApiError(404, 'card_not_found', '没有可回滚到的版本')
    const reason = String(body.reason ?? '').trim()
    if ([...reason].length < 2) throw new ApiError(400, 'reason_required', '回滚要写理由（至少 2 个字）')
    for (const r of rows) if (CARD_OPEN.includes(r.status)) Object.assign(r, { status: 'superseded', updatedAt: iso() })
    Object.assign(active, { status: 'retired', updatedAt: iso() })
    const at = iso()
    const row = { rev: Math.max(...rows.map(r => r.rev)) + 1, status: 'active', baseRev: active.rev, content: target.content, meta: { author: { kind: 'admin', id: adminName }, via: 'rollback', reason, rolledBackFrom: target.rev, checks: [], check: { startedAt: at, done: {}, pending: true, post: true }, decided: { by: adminName, at, reason } }, createdAt: at, updatedAt: at }
    rows.push(row)
    writeAudit('card.rollback', { repo: body.repo, rev: row.rev, from: target.rev, reason })
    return { ok: true, repo: body.repo, rev: row.rev, from: target.rev }
  })
  route('POST', '/delivery-cards/import', ({ body }) => {
    const list = Array.isArray(body?.cards) ? body.cards : null
    if (!list || !list.length || list.length > 50) throw bad('cards 要是 1～50 张卡（relay-bot card export 的输出）')
    return { results: list.map(c => {
      const repo = typeof c?.repo === 'string' ? c.repo : '(没写 repo)'
      try {
        const rows = cardRows(repo)
        const row = newCardDraft({ content: c, baseRev: rows.find(r => r.status === 'active')?.rev ?? null }, adminName, 'import')
        return { repo, ok: true, rev: row.rev }
      } catch (e) {
        if (!(e instanceof ApiError)) throw e
        return { repo, ok: false, error: e.message, ...(e.extra.problems ? { problems: e.extra.problems } : {}) }
      }
    }) }
  })
  route('GET', '/settings/relay', () => relayView())
  route('PATCH', '/settings/relay', ({ body }) => {
    if (typeof body?.repo !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/.test(body.repo) || body.repo.includes('..')) throw bad('repo 要写仓库名（Codeup 路径）')
    const p = body.settings ?? {}
    const cur = state.relayRepos[body.repo] ?? { enabled: false, testBranch: 'dev-test', env: 'test', gates: { merge: 'human', deploy: 'auto' }, rounds: { test: 3 } }
    if (p.env !== undefined && /^(prod|production|prd|live|release|online)$/i.test(String(p.env))) throw bad('生产环境永远不在接力链路里，请填测试环境的名字')
    const next = { ...cur, ...p, gates: { ...cur.gates, ...(p.gates ?? {}) }, rounds: { ...cur.rounds, ...(p.rounds ?? {}) }, source: 'admin' }
    if (next.rounds.review === null) delete next.rounds.review
    for (const k of ['mrUrlTemplate', 'commitUrlTemplate', 'tags']) if (next[k] === null) delete next[k]
    if (next.tags && (!Array.isArray(next.tags) || next.tags.length > 10 || next.tags.some(t => !/^[a-z0-9][a-z0-9_-]{0,19}$/.test(t)))) throw bad('设置不合法：tags：标签只含小写字母、数字、下划线、连字符，最长 20')
    state.relayRepos[body.repo] = next
    state.relayUpdatedAt = iso()
    writeAudit('admin.relay.update', { repo: body.repo, after: next, ...(body.reason ? { reason: body.reason } : {}) })
    return { ok: true, repo: { repo: body.repo, ...next } }
  })
  route('POST', '/settings/relay/reset', ({ body }) => {
    if (!state.relayRepos[body?.repo] || state.relayRepos[body.repo].source !== 'admin') throw notFound(`后台没有改过仓库 ${body?.repo} 的接力设置`)
    delete state.relayRepos[body.repo]
    writeAudit('admin.relay.reset', { repo: body.repo })
    return { ok: true, ...relayView() }
  })

  route('GET', '/work-items', ({ query }) => {
    const all = workItems().sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')))
    const q = (query.get('q') ?? '').trim().toLowerCase()
    let list = all
    if (q) list = list.filter(c => String(c.title ?? '').toLowerCase().includes(q) || c.workItem.toLowerCase().includes(q))
    if (query.get('bot')) list = list.filter(c => c.assignee?.id === query.get('bot'))
    const source = query.get('source')
    if (source) list = list.filter(c => (source === 'none' ? !c.source : c.source === source))
    if (query.get('kind')) list = list.filter(c => c.kind === query.get('kind'))
    if (query.get('repo')) list = list.filter(c => c.repo === query.get('repo'))
    if (query.get('waiting')) list = list.filter(c => (c.waitingOn ?? []).includes(query.get('waiting')))
    const ended = c => c.stage === 'done' || c.stage === 'live' || c.status.kind === 'cancelled'
    const fin = query.get('finished')
    list = list.filter(c => !ended(c) || fin === '1' || (fin !== '0' && (!c.finishedAt || now().getTime() - Date.parse(c.finishedAt) <= 7 * 86_400_000)))
    const count = key => list.reduce((m, c) => ({ ...m, [key(c)]: (m[key(c)] ?? 0) + 1 }), {})
    const counts = { byStage: count(c => c.stage), byStatus: count(c => c.status.kind) }
    if (query.get('stage')) list = list.filter(c => c.stage === query.get('stage'))
    if (query.get('status')) list = list.filter(c => c.status.kind === query.get('status'))
    const limit = Math.min(Math.max(Number.parseInt(query.get('limit') ?? '200', 10) || 200, 1), 500)
    return { items: list.slice(0, limit), counts, attention: { waitingHuman: all.filter(c => c.status.waitingFor === 'confirm').length, waitingMerge: all.filter(c => c.status.waitingFor === 'merge').length, waitingGate: all.filter(c => c.status.waitingFor === 'gate').length, stuck: all.filter(c => c.status.kind === 'stuck').length } }
  })
  route('GET', '/work-items/:id', ({ params, query }) => {
    const item = workItems().find(c => c.workItem === params.id) ?? (() => { throw notFound(`没有这个工作项：${params.id}`) })()
    const timeline = [...(workItemData.timelines[item.workItem] ?? [{ at: item.updatedAt, kind: 'handoff.transition', actor: item.assignee ? { kind: item.assignee.kind, id: item.assignee.id } : { kind: 'bot', id: '-' }, summary: item.status.label }])]
    const ref = item.status.action?.type === 'confirm' ? null : workItemData.cards.find(c => c.workItem === item.workItem)?.status.action?.ref
    const art = ref ? state.artifacts.find(a => a.ref === ref) : null
    if (art?.confirmedAt) timeline.push({ at: art.confirmedAt, kind: 'artifact.confirm', actor: { kind: 'person', id: art.confirmedBy }, summary: `确认 ${TYPE_NAME[art.type] ?? art.type} v${art.version}`, ref: art.ref })
    const graph = state.relayGraphs.find(g => g.workItem === item.workItem) ?? null
    if (query.get('only') === 'graph') return { relayGraph: graph }
    return { item, timeline, gate: state.gates.filter(g => g.workItem === item.workItem && g.state === 'pending').at(-1) ?? null, gates: state.gates.filter(g => g.workItem === item.workItem), relayGraph: graph, attachments: state.attachments?.[item.workItem] ?? [] }
  })
  route('GET', '/services/health', () => ({ instances: state.serviceHealth ?? [] }))
  route('POST', '/work-items/:id/live', ({ params }) => {
    const c = workItemData.cards.find(x => x.workItem === params.id) ?? (() => { throw notFound(`没有这个工作项：${params.id}`) })()
    Object.assign(c, { stage: 'live', liveAt: iso(), liveBy: adminName, waitingOn: [], status: { kind: 'done', label: '已上线', reason: '', since: iso(), action: null, waitingFor: null } })
    return { ok: true, live: { at: c.liveAt, by: adminName } }
  })
  route('GET', '/relay/live', () => {
    const DAY = 24 * 3_600_000
    const items = state.relayGraphs.filter(g => g.state !== 'done' || now().getTime() - Date.parse(g.finishedAt) <= DAY).sort((a, b) => Number(a.state === 'done') - Number(b.state === 'done') || b.updatedAt.localeCompare(a.updatedAt))
    const since = startOfToday()
    const bounces = items.flatMap(g => [...g.edges, ...g.earlier.flatMap(r => r.edges)]).filter(e => e.kind === 'bounce')
    const holder = items.map(g => g.lock).find(l => l.heldBy)
    const queue = items.filter(g => g.lock.queuePosition).sort((a, b) => a.lock.queuePosition - b.lock.queuePosition).map(g => ({ workItem: g.workItem, since: g.updatedAt }))
    const locks = Object.values(state.relayRepos).filter(r => r.enabled).map(r => r.env).filter((e, i, a) => a.indexOf(e) === i).map(env => ({ env, heldBy: holder?.env === env ? holder.heldBy : null, step: holder?.env === env ? holder.step : null, since: holder?.env === env ? holder.since : null, queue: holder?.env === env ? queue : [] }))
    return {
      now: iso(),
      items,
      locks,
      summary: {
        active: items.filter(g => g.state !== 'done').length,
        done24h: items.filter(g => g.state === 'done').length,
        waitingGates: items.filter(g => g.nodes.some(n => n.kind === 'gate' && n.state === 'waiting_human')).length,
        waitingHuman: items.filter(g => g.human).length,
        bouncesToday: new Set(bounces.filter(e => e.at >= since).map(e => `${e.at}|${e.from}|${e.reason}`)).size
      }
    }
  })
  route('GET', '/artifacts', ({ query }) => {
    let list = [...state.artifacts]
    for (const k of ['workItem', 'type', 'status']) if (query.get(k)) list = list.filter(a => a[k] === query.get(k))
    if (query.get('author')) list = list.filter(a => a.author.id === query.get('author'))
    list.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.version - a.version)
    return { artifacts: list.slice(0, 200).map(artifactView) }
  })
  route('GET', '/artifacts/:workItem/:type/:version', ({ params }) => {
    const a = findArtifact(params.workItem, params.type, params.version)
    const versions = state.artifacts.filter(x => x.workItem === a.workItem && x.type === a.type).sort((x, y) => x.version - y.version)
    const refs = new Set(versions.map(v => v.ref))
    const events = state.audit.filter(e => e.ref && refs.has(e.ref)).reverse()
    for (const v of versions) {
      events.push({ at: v.createdAt, kind: 'artifact.put', actor: v.author, ref: v.ref })
      if (v.confirmedAt) events.push({ at: v.confirmedAt, kind: 'artifact.confirm', actor: { kind: 'person', id: v.confirmedBy }, ref: v.ref, confirmedBy: v.confirmedBy })
    }
    events.sort((x, y) => y.at.localeCompare(x.at))
    return { artifact: artifactView(a), versions: versions.map(artifactView), events }
  })
  route('POST', '/artifacts/:workItem/:type/:version/confirm', ({ params, body }) => {
    const reason = String(body?.reason ?? '').trim()
    if ([...reason].length > 300) throw bad('理由最多 300 个字')
    const a = findArtifact(params.workItem, params.type, params.version)
    if (!NEED_CONFIRM.includes(a.type)) throw bad(`${a.type} 不需要确认（只有 ${NEED_CONFIRM.join(' / ')} 要人确认）`)
    if (a.status !== 'draft') throw conflict(`${a.ref} 当前是 ${a.status}，只有草稿能确认`)
    const same = state.artifacts.filter(x => x.workItem === a.workItem && x.type === a.type)
    const newer = same.find(x => x.status === 'confirmed' && x.version > a.version)
    if (newer) throw conflict(`已有更新的已确认版本 v${newer.version}，不能确认旧版本 v${a.version}`)
    for (const old of same.filter(x => x.status === 'confirmed')) Object.assign(old, { status: 'superseded', supersededBy: a.version })
    Object.assign(a, { status: 'confirmed', confirmedBy: adminName, confirmedAt: iso() })
    writeAudit('admin.artifact.confirmed', { ref: a.ref, ...(reason ? { reason } : {}) })
    return { ok: true, artifact: artifactView(a) }
  })
  route('POST', '/artifacts/:workItem/:type/:version/content', ({ params, body }) => {
    const { reason, free } = viewReason(body?.reason, '看文件内容')
    const a = findArtifact(params.workItem, params.type, params.version)
    writeAudit('admin.artifact.viewed', { ref: a.ref, reason, ...(free ? { reasonFree: true } : {}), ...(a.snapshot ? { snapshot: true, snapshotBytes: a.snapshot.bytes } : {}) })
    return { ref: a.ref, format: a.format, content: a.link ? '' : a.content, link: a.link ?? null, snapshot: a.snapshot ? { ...a.snapshot, content: a.snapshotContent } : null }
  })

  const DAYMS = 86_400_000
  const sessionsOf = botId => (state.presence[botId] ?? []).map(s => ({ ...s, seconds: Math.round(((s.to ? Date.parse(s.to) : now().getTime()) - Date.parse(s.from)) / 1000) }))
  const dailyOf = sessions => {
    const t = now()
    const start0 = new Date(t.getFullYear(), t.getMonth(), t.getDate()).getTime()
    return Array.from({ length: 14 }, (_, i) => {
      const d0 = new Date(start0 - (13 - i) * DAYMS)
      const a = new Date(d0.getFullYear(), d0.getMonth(), d0.getDate()).getTime()
      const b = new Date(d0.getFullYear(), d0.getMonth(), d0.getDate() + 1).getTime()
      let ms = 0
      for (const s of sessions) ms += Math.max(0, Math.min(s.to ? Date.parse(s.to) : now().getTime(), b) - Math.max(Date.parse(s.from), a))
      return { date: `${d0.getFullYear()}-${String(d0.getMonth() + 1).padStart(2, '0')}-${String(d0.getDate()).padStart(2, '0')}`, activeSeconds: Math.round(ms / 1000) }
    })
  }
  route('GET', '/bots/:id', ({ params }) => {
    const b = botOrThrow(params.id)
    const v = view(b)
    const sessions = sessionsOf(b.id)
    const open = sessions.find(s => s.to === null)
    const mine = state.messages.filter(m => m.sender === b.id || m.recipient === b.id)
    return {
      bot: v,
      repos: botReposView(b.id),
      token: { createdAt: b.createdAt, expiresAt: b.expiresAt, status: v.status === 'active' && b.status === 'disabled' ? 'disabled' : b.status, revokedAt: b.status === 'revoked' ? b.createdAt : null, disabledAt: b.status === 'disabled' ? iso() : null },
      presence: {
        online: v.online, connectedSince: open?.from ?? null, lastDisconnectAt: [...sessions].reverse().find(s => s.to)?.to ?? null,
        sessions: [...sessions].reverse().slice(0, 20), daily: dailyOf(sessions)
      },
      stats: { sent: mine.filter(m => m.sender === b.id).length, received: mine.filter(m => m.recipient === b.id).length, dead: mine.filter(m => m.status === 'dead').length }
    }
  })
  route('PUT', '/bots/:id/repos', ({ params, body }) => {
    const b = botOrThrow(params.id)
    if (typeof body?.repo !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/.test(body.repo) || body.repo.includes('..')) throw bad('repo 要写仓库名（例如 group/example-app）')
    if (body.mode !== null && body.mode !== 'add' && body.mode !== 'exclude') throw bad('mode 要是 add / exclude，或 null（去掉手动设置）')
    const mine = (state.botRepos[b.id] ??= {})
    if (body.mode === null) delete mine[body.repo]
    else mine[body.repo] = body.mode
    writeAudit('admin.bot.repos', { bot: b.id, repo: body.repo, mode: body.mode })
    return { ok: true, repos: botReposView(b.id) }
  })
  route('GET', '/bots/:id/activity', ({ params, query }) => {
    const id = botOrThrow(params.id).id
    const ev = []
    for (const m of state.messages) {
      if (m.sender === id) ev.push({ at: m.createdAt, type: 'message.send', summary: `发出${m.kind} → ${m.recipient}${m.workItem ? ` · ${m.workItem}` : ''}`, data: { messageId: m.id, to: m.recipient, workItem: m.workItem } })
      if (m.recipient === id) {
        ev.push({ at: m.createdAt, type: 'message.incoming', summary: `${m.sender} 发来${m.kind}（待领取）${m.workItem ? ` · ${m.workItem}` : ''}`, data: { messageId: m.id, from: m.sender, workItem: m.workItem } })
        if (m.deliveredAt) ev.push({ at: m.deliveredAt, type: 'message.deliver', summary: `领取 ${m.sender} 的${m.kind}（第 1 次投递；通常是被唤醒后来拉）`, data: { messageId: m.id, from: m.sender } })
        if (m.ackedAt) ev.push({ at: m.ackedAt, type: 'message.ack', summary: '确认处理完一条消息', data: { messageId: m.id } })
      }
    }
    for (const h of state.handoffs) for (const t of h.history) if (t.by.id === id) ev.push({ at: t.at, type: t.from ? 'handoff.transition' : 'handoff.create', summary: t.from ? `交接 ${h.id}：${t.from} → ${t.to}` : `创建交接 ${h.id}`, data: { handoffId: h.id } })
    for (const a of state.artifacts) if (a.author.id === id) ev.push({ at: a.createdAt, type: 'artifact.put', summary: `写文件 ${a.ref}`, data: { ref: a.ref } })
    for (const p of state.proposals) if (p.via === id) ev.push({ at: p.createdAt, type: 'memory.propose', summary: `提议团队记忆（${p.op}）`, data: { proposalId: p.id } })
    for (const s of state.presence[id] ?? []) {
      ev.push({ at: s.from, type: 'presence.connect', summary: `连上母舰（实例 ${s.instance}）`, data: { instance: s.instance } })
      if (s.to) ev.push({ at: s.to, type: 'presence.disconnect', summary: `断开（${({ closed: '对方关闭连接', 'mothership-restart': '母舰重启', 'revoked-or-disabled': '令牌被吊销或停用' })[s.endReason] ?? s.endReason}）`, data: { instance: s.instance } })
    }
    for (const e of state.audit) if (e.kind.startsWith('admin.') && e.botId === id) ev.push({ at: e.at, type: e.kind, summary: `管理员 ${e.admin}：${e.kind}${e.reason ? `（${e.reason}）` : ''}`, data: {} })
    let list = ev.sort((a, b) => b.at.localeCompare(a.at))
    if (query.get('type')) list = list.filter(e => e.type === query.get('type') || e.type.startsWith(`${query.get('type')}.`))
    if (query.get('before')) list = list.filter(e => e.at < query.get('before'))
    const limit = Math.min(Math.max(Number(query.get('limit') ?? 100) || 100, 1), 500)
    const page = list.slice(0, limit)
    return { events: page, next: list.length > limit ? page[page.length - 1].at : null }
  })

  const convsOf = group => {
    const map = new Map()
    for (const m of [...state.messages].sort((a, b) => a.seq - b.seq)) {
      const pair = [m.sender, m.recipient].sort()
      const key = group === 'workItem' ? `w~${m.workItem ?? '-'}` : `p~${pair[0]}~${pair[1]}`
      let c = map.get(key)
      if (!c) { c = { id: key, group, workItem: group === 'workItem' ? m.workItem : null, bots: [], workItems: [], messageCount: 0, firstAt: m.createdAt, lastAt: m.createdAt, deadCount: 0, pendingCount: 0, messages: [] }; map.set(key, c) }
      for (const x of pair) if (!c.bots.includes(x)) c.bots.push(x)
      if (m.workItem && !c.workItems.includes(m.workItem)) c.workItems.push(m.workItem)
      c.messageCount += 1; c.lastAt = m.createdAt
      if (m.status === 'dead') c.deadCount += 1
      if (m.status === 'pending' || m.status === 'claimed') c.pendingCount += 1
      c.messages.push(m)
    }
    for (const c of map.values()) c.bots.sort()
    return [...map.values()]
  }
  const convMeta = ({ messages, ...c }) => {
    const last = messages.at(-1)
    return last ? { ...c, lastMessageId: last.id, lastSender: last.sender, lastKind: last.kind, lastBodyChars: [...last.body].length } : c
  }
  const metaOf = ({ body, refs, ...meta }) => ({ ...meta, bodyChars: [...body].length })
  route('GET', '/conversations', ({ query }) => {
    let list = convsOf(query.get('group') === 'pair' ? 'pair' : 'workItem')
    if (query.get('bot')) list = list.filter(c => c.bots.includes(query.get('bot')))
    if (query.get('workItem')) list = list.filter(c => c.workItems.includes(query.get('workItem')))
    return { conversations: list.map(convMeta).sort((a, b) => b.lastAt.localeCompare(a.lastAt)).slice(0, 200) }
  })
  route('GET', '/conversations/:id', ({ params }) => {
    const id = decodeURIComponent(params.id)
    const c = convsOf(id.startsWith('p~') ? 'pair' : 'workItem').find(x => x.id === id)
    if (!c) throw notFound('没有这个对话')
    return { conversation: convMeta(c), messages: c.messages.map(metaOf) }
  })

  route('POST', '/kill', ({ body }) => {
    const scope = body?.scope
    const on = body?.on
    const reason = String(body?.reason ?? '').trim()
    if (!['global', 'owner', 'bot'].includes(scope)) throw bad('scope 必须是 global / owner / bot')
    if (typeof on !== 'boolean') throw bad('on 必须是 true（停止）或 false（恢复）')
    if (!reason) throw bad('紧急停止和恢复都要写理由')
    const target = scope === 'global' ? null : String(body?.target ?? '').trim()
    if (scope !== 'global' && !target) throw bad(`scope 是 ${scope} 时必须带 target`)
    if (scope === 'bot') botOrThrow(target)
    if (scope === 'owner' && !state.bots.some(b => b.owner === target)) throw notFound(`没有这个主人：${target}`)
    const entry = { reason, by: adminName, at: iso() }
    if (scope === 'global') state.kill.global = on ? entry : null
    else {
      const list = scope === 'owner' ? state.kill.owners : state.kill.bots
      const rest = list.filter(x => x.target !== target)
      const next = on ? [...rest, { target, ...entry }] : rest
      if (scope === 'owner') state.kill.owners = next
      else state.kill.bots = next
    }
    writeAudit('admin.kill', { scope, ...(target ? { target } : {}), on, reason })
    return { ok: true, kill: killView() }
  })

  // ---------- HTTP ----------
  const securityHeaders = {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
  }
  const sendJson = (res, status, payload) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...securityHeaders })
    res.end(JSON.stringify(payload))
  }
  const readBody = req =>
    new Promise((resolveBody, reject) => {
      const chunks = []
      let size = 0
      req.on('data', chunk => {
        size += chunk.length
        if (size > 64 * 1024) reject(new ApiError(413, 'payload_too_large', '请求体太大'))
        else chunks.push(chunk)
      })
      req.on('end', () => {
        if (chunks.length === 0) return resolveBody(undefined)
        try {
          resolveBody(JSON.parse(Buffer.concat(chunks).toString('utf8')))
        } catch {
          reject(bad('请求体不是合法的 JSON'))
        }
      })
      req.on('error', reject)
    })
  const authorized = req => {
    const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')
    return m !== null && timingSafeEqual(hash(m[1]), tokenHash)
  }

  /** 品牌：和母舰一样，管理页面启动时从 /admin/branding.json 读（不用登录）；logo 是 https 时，页面的内容安全策略放行它的来源。 */
  const branding = options.branding ?? {}
  let listenPort = 0
  publicBase = () => (options.publicUrl ?? `http://127.0.0.1:${listenPort}`).replace(/\/+$/, '')
  const logoOrigin = /^https:/i.test(branding.logoUrl ?? '') ? new URL(branding.logoUrl).origin : undefined
  async function serveStatic(res, pathname) {
    if (pathname === '/admin/branding.json') return sendJson(res, 200, { ...branding, ...(brandCfg.name !== BRAND_DEFAULT ? { name: brandCfg.name } : {}) })
    const rel = pathname === '/admin' || pathname === '/admin/' ? 'index.html' : decodeURIComponent(pathname.slice('/admin/'.length))
    const file = resolve(join(PUBLIC_DIR, rel))
    if (file !== PUBLIC_DIR && !file.startsWith(PUBLIC_DIR + sep)) return sendJson(res, 404, { error: 'not_found', message: '没有这个页面' })
    try {
      let data = await readFile(file)
      let headers = securityHeaders
      if (logoOrigin && file === join(PUBLIC_DIR, 'index.html')) {
        data = data.toString('utf8').replace("img-src 'self' data:", `img-src 'self' data: ${logoOrigin}`)
        headers = { ...securityHeaders, 'Content-Security-Policy': String(securityHeaders['Content-Security-Policy']).replace("img-src 'self' data:", `img-src 'self' data: ${logoOrigin}`) }
      }
      res.writeHead(200, { 'Content-Type': MIME[extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-store', ...headers })
      res.end(data)
    } catch {
      sendJson(res, 404, { error: 'not_found', message: '没有这个页面' })
    }
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      if (url.pathname === '/') {
        res.writeHead(302, { Location: '/admin/' })
        return void res.end()
      }
      if (url.pathname === '/admin' || (url.pathname.startsWith('/admin/') && !url.pathname.startsWith('/admin/v1/'))) {
        if (url.pathname === '/admin') {
          res.writeHead(302, { Location: '/admin/' })
          return void res.end()
        }
        return await serveStatic(res, url.pathname)
      }
      if (!url.pathname.startsWith('/admin/v1/')) return sendJson(res, 404, { error: 'not_found', message: '没有这个接口' })

      const logged = { method: req.method, path: url.pathname + url.search, authorized: authorized(req) }
      requests.push(logged)
      if (!authorized(req)) return sendJson(res, 401, { error: 'unauthorized', message: '管理员令牌不对，或者已经被吊销' })
      if (inject.delayMs) await new Promise(r => setTimeout(r, inject.delayMs))
      if (inject.failNext) {
        const f = inject.failNext
        inject.failNext = null
        if (f.drop) return void req.socket.destroy()
        return sendJson(res, f.status, { error: f.error ?? 'internal_error', message: f.message ?? '母舰出错了', ...(f.problems ? { problems: f.problems } : {}) })
      }
      const path = url.pathname.slice('/admin/v1'.length)
      if (req.method === 'GET' && path === '/attachments/att_demo0001') {
        res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store', ...securityHeaders })
        return void res.end(demoPng())
      }
      for (const r of routes) {
        if (r.method !== req.method) continue
        const match = r.re.exec(path)
        if (!match) continue
        const body = req.method === 'POST' || req.method === 'PATCH' || req.method === 'PUT' || req.method === 'DELETE' ? await readBody(req) : undefined
        if (body !== undefined) logged.body = JSON.stringify(body) // 测试里看「发出去的请求体是什么」
        const out = r.handler({ params: match.groups ?? {}, query: url.searchParams, body })
        return out && typeof out === 'object' && '__created' in out ? sendJson(res, 201, out.__created) : sendJson(res, 200, out)
      }
      const methods = routes.filter(r => r.re.test(path)).map(r => r.method)
      if (methods.length > 0) return sendJson(res, 405, { error: 'method_not_allowed', message: `这个接口不支持 ${req.method}` })
      sendJson(res, 404, { error: 'not_found', message: '没有这个接口' })
    } catch (error) {
      if (error instanceof ApiError) return sendJson(res, error.status, { error: error.error, message: error.message, ...error.extra })
      console.error('[fake-admin]', error)
      sendJson(res, 500, { error: 'internal_error', message: '假接口出错了' })
    }
  })

  await new Promise((ok, fail) => {
    server.once('error', fail)
    server.listen(options.port ?? 0, '127.0.0.1', ok)
  })
  const port = server.address().port
  listenPort = port
  return {
    port,
    url: `http://127.0.0.1:${port}`,
    adminUrl: `http://127.0.0.1:${port}/admin/`,
    token,
    adminName,
    state,
    inject,
    requests,
    close: () => new Promise(done => { server.closeAllConnections(); server.close(() => done()) })
  }
}

// ---------- 命令行 ----------
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = name => {
    const i = process.argv.indexOf(`--${name}`)
    return i >= 0 ? process.argv[i + 1] : undefined
  }
  const fake = await startFakeAdmin({
    port: arg('port') ? Number(arg('port')) : 18701,
    token: arg('token') ?? process.env.FAKE_ADMIN_TOKEN,
    admin: arg('admin'),
    seats: process.argv.includes('--seats'),
    artifactsDemo: process.argv.includes('--artifacts'),
    applications: process.argv.includes('--applications'),
    relay: process.argv.includes('--relay'),
    cards: process.argv.includes('--cards'),
    viewReasonOptional: process.argv.includes('--view-free'),
    ...(arg('branding') ? { branding: JSON.parse(arg('branding')) } : {}),
    ...(process.argv.includes('--no-approver') ? { approvers: [] } : {})
  })
  console.log(`假管理接口已启动（只在本机）：${fake.adminUrl}`)
  console.log(`管理员令牌：${fake.token}`)
  console.log(`管理员：${fake.adminName}${process.argv.includes('--no-approver') ? '（不在团队记忆审批人名单里）' : ''}`)
  const stop = () => fake.close().then(() => process.exit(0))
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
}
