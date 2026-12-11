/** 页面上用的中文名。接口返回的是英文代号，这里统一翻译；不认识的原样显示。 */

const table = map => value => map[value] ?? String(value ?? '—')

/** 角色清单（管理员在「角色」页维护）：外壳登录后和刷新名录时从 /roles 读进来；没读到时用旧版写死的名字兜底。 */
let roleCatalog = []
export const setRoleCatalog = roles => {
  roleCatalog = Array.isArray(roles) ? roles : []
}
const LEGACY_ROLES = { requirement: '需求', design: '设计', dev: '开发', review: '评审', assistant: '个人助手' }
export const roleLabel = key => roleCatalog.find(r => r.key === key)?.label ?? LEGACY_ROLES[key] ?? String(key ?? '—')
/** 下拉框用的选项：清单里的所有角色（没读到清单时用旧版的）。 */
export const roleOptions = () => (roleCatalog.length ? roleCatalog.map(r => [r.key, r.label]) : Object.entries(LEGACY_ROLES))
export const stepLabel = table({ requirement: '需求环节', design: '设计环节', dev: '开发环节', review: '审核环节', req_review: '需求检查环节' })
export const trustLabel = table({ hosted: '托管', local: '本地', external: '外部' })
/** 客户端类型（设备码登录时自报）：DS Bot 插件 / Claude Code 接入包 / 其他。 */
export const clientKindLabel = table({ 'ds-bot': 'DS Bot', 'claude-code': 'Claude Code', codex: 'Codex', other: '其他客户端' })
export const kindLabel = table({ handoff: '交接', ask: '问询', answer: '回答', notify: '通知', broadcast: '周知', contact_request: '联系请求' })
export const messageStatusLabel = table({ pending: '待投递', claimed: '处理中', acked: '已确认', dead: '死信', expired: '已过期', withdrawn: '已撤回' })
export const handoffStateLabel = table({
  new: '新建', routed: '已路由', in_progress: '进行中', needs_review: '待评审', in_review: '评审中', done: '完成', blocked: '受阻', failed: '失败', cancelled: '已取消'
})
export const opLabel = table({ add: '新增', replace: '修改', remove: '删除' })
export const proposalStatusLabel = table({ pending: '待批准', applied: '已生效', rejected: '已拒绝' })
export const deviceStatusLabel = table({ pending: '待批准', approved: '已批准', denied: '已拒绝', expired: '已过期' })
export const bindingLabel = table({ bound: '已绑定', unbound: '未绑定', error: '绑定异常' })
/**
 * bot 的母舰工具状态（插件健康上报里的 capability）：就绪、或旧版插件没报，就不显示；
 * pending-restart = 等主人重开 App；missing / error = 一句原因（插件给的 capabilityNote，没有就用默认）。
 */
export function toolsNotice(hl) {
  if (!hl || !hl.capability || hl.capability === 'ready') return null
  if (hl.capability === 'pending-restart') return 'bot 工具未就绪：等主人重开 App'
  return `bot 工具未就绪：${hl.capabilityNote || (hl.capability === 'missing' ? 'bot 里还没有母舰的工具' : 'bot 的母舰工具出错了（例如令牌缺失）')}`
}
export const priorityLabel = table({ normal: '普通', important: '重要' })
/** 周知里每个 bot 的状态。 */
export const recipientStatusLabel = table({ queued: '排队中', delivered: '已送达', read: '已读', expired: '已过期', dead: '死信', skipped: '因紧急停止跳过' })
export const scopeLabel = table({ global: '全局', owner: '按人', bot: '按 bot' })
/** 收发设置（18.2）。 */
export const directoryModeLabel = table({ team: '团队可见', role: '仅同角色可见', hidden: '隐藏（只有主人和管理员看得到）' })
export const presenceLabel = table({ show: '显示在线状态', invisible: '隐身（名录里显示离线）' })
export const acceptLabel = table({ all: '接收所有人的消息', allowlist: '只收白名单', dnd: '勿扰（只收公告和系统消息）', none: '不接收' })
export const pickupLabel = table({ auto: '自动开干（交接一到就按门铃唤醒）', manual: '手动（母舰不按门铃，通知主人决定）' })
export const contactRequestsLabel = table({ on: '允许', off: '关闭' })
export const roleRequestStatusLabel = table({ pending: '待批准', approved: '已批准', rejected: '已拒绝' })

/** 周知的对象一句话：全部 / 角色：开发、设计 / 主人：lilei / 指定 3 个 bot。 */
export function targetLabel(t) {
  if (!t) return '—'
  if (t.all) return '全部 bot'
  if (t.roles) return `角色：${t.roles.map(roleLabel).join('、')}`
  if (t.owners) return `主人：${t.owners.map(o => personLabel(o)).join('、')}`
  if (t.bots) return t.bots.length === 1 ? `指定 bot：${t.bots[0]}` : `指定 ${t.bots.length} 个 bot`
  return '—'
}

/** 主人（人）的显示名：从名录里读进来（每个 bot 带 ownerName）；页面上到处只有编号的地方用它补上。没设过 = 等于编号。 */
let ownerNames = new Map()
export const setOwnerNames = map => {
  ownerNames = map instanceof Map ? map : new Map()
}
export const setOwnerName = (id, name) => ownerNames.set(id, name)
/** 「显示名（编号）」；显示名和编号相同、或不知道显示名，只显示一个（编号）。name 不给就用读进来的缓存。 */
export function personLabel(id, name) {
  if (id === undefined || id === null || id === '') return '—'
  const shown = name ?? ownerNames.get(id)
  return shown && shown !== id ? `${shown}（${id}）` : String(id)
}

export const TRUSTS = ['hosted', 'local', 'external']
export const KINDS = ['handoff', 'ask', 'answer', 'notify', 'broadcast', 'contact_request']
export const MESSAGE_STATUSES = ['pending', 'claimed', 'acked', 'dead', 'expired', 'withdrawn']
export const HANDOFF_STATES = ['new', 'routed', 'in_progress', 'needs_review', 'in_review', 'done', 'blocked', 'failed', 'cancelled']

/** actor：{kind, id} → 「bot li-dev」/「人 lilei」。 */
export function actorLabel(actor) {
  if (!actor) return '—'
  if (typeof actor === 'string') return actor
  if (actor.id === '-') return '母舰（系统）'
  return `${actor.kind === 'person' ? '人' : actor.kind === 'bot' ? 'bot' : actor.kind} ${actor.id}`
}

/** 记忆的作者：person:lilei / bot:li-dev。 */
export function authorLabel(by) {
  const m = /^(person|bot):(.+)$/.exec(by ?? '')
  return m ? `${m[1] === 'person' ? '人' : 'bot'} ${m[2]}` : String(by ?? '—')
}

export const artifactTypeLabel = table({ requirement: '需求', design: '设计', plan: '方案', doc: '资料', mr: 'MR', review: '审核结论', merge: '合并记录', deploy: '部署记录', test: '测试结论', memory: '记忆快照' })
export const artifactStatusLabel = table({ draft: '草稿', confirmed: '已确认', superseded: '旧版本' })
/** 机器产出的类型：不用人确认，状态叫「机器产物」（machine artifact），不叫草稿。 */
export const MACHINE_TYPES = ['mr', 'review', 'merge', 'deploy', 'test']
export const artifactStatusText = a => (a.status === 'draft' && MACHINE_TYPES.includes(a.type) ? '机器产物' : artifactStatusLabel(a.status))
export const ARTIFACT_TYPES = ['requirement', 'design', 'plan', 'doc', 'mr', 'review', 'merge', 'deploy', 'test', 'memory']
/** 要人确认才算数的类型（接口的 needsConfirm 是同一件事；老接口没有这个字段时用它兜底）。 */
export const NEEDS_CONFIRM_TYPES = ['requirement', 'design', 'plan']
export const ARTIFACT_STATUSES = ['draft', 'confirmed', 'superseded']
export const endReasonLabel = table({
  closed: '对方关闭连接', replaced: '同一实例重连', 'revoked-or-disabled': '令牌被吊销或停用', 'mothership-restart': '母舰重启', 'mothership-stop': '母舰停止', superseded: '被新连接取代'
})

/** 秒数 → 「3 小时 20 分」。 */
export function fmtDuration(seconds) {
  const s = Math.max(0, Math.round(seconds))
  if (s < 60) return `${s} 秒`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m} 分`
  const h = Math.floor(m / 60)
  return m % 60 ? `${h} 小时 ${m % 60} 分` : `${h} 小时`
}

/** 看板：7 个阶段（左到右）和 7 种状态。接口返回英文代号，这里翻译；不认识的原样显示。合并和部署一列，卡片上标出具体哪一步（relay.label）。 */
export const BOARD_STAGES = ['intake', 'requirement', 'design', 'dev', 'review', 'merge_deploy', 'test', 'done', 'live']
export const boardStageLabel = table({ intake: '接单', requirement: '需求', design: '设计', dev: '开发', review: '审核', merge_deploy: '合并部署', test: '测试', done: '完成', live: '已上线' })
/** 工作项的来源系统（来源系统上报的）；null = 母舰内的工作项。 */
export const sourceLabel = table({ 'auto-fix': '自动修复', wish: '需求机器人', team: '新团队' })
export const reportStageLabel = table({ intake: '接单', clarify: '澄清', locate: '定位', confirm: '待确认', dev: '开发', verify: '验证', mr: '提 MR', done: '完成', dropped: '放弃' })
export const reportStateLabel = table({ in_progress: '进行中', waiting_human: '等人', done: '完成', failed: '失败' })
/** 接力：关卡种类、状态、环节。 */
export const gateKindLabel = table({ merge: '合并关卡', deploy: '部署关卡', requirement: '需求关卡' })
export const gateStateLabel = table({ pending: '待确认', confirmed: '已确认', rejected: '已驳回', superseded: '已作废' })
export const relayStepLabel = table({ dev: '开发返工', review: '审核', merge_gate: '合并关卡', merge: '合并', deploy_gate: '部署关卡', deploy: '部署', test: '测试', human: '转人处理', done: '已验收' })
export const BOARD_KINDS = ['active', 'waiting_human', 'clarifying', 'stuck', 'done', 'failed', 'cancelled']
/** 卡片上的状态标签。 */
export const boardKindLabel = table({ active: '进行中', waiting_human: '等人确认', clarifying: '等澄清', stuck: '卡住', done: '已完成', failed: '失败', cancelled: '已取消' })
/** 等人的卡：只有「确认草稿」叫等人确认；等人下合并命令、等人开下一棒的卡不是等确认，状态标签写「等人处理」。 */
export const boardBadgeLabel = status => (status?.kind === 'waiting_human' && status.waitingFor && status.waitingFor !== 'confirm' ? '等人处理' : boardKindLabel(status?.kind))
/** 这三种卡上多一行提示：人该去哪里做（短句在卡上，全文在悬停提示里）。 */
const WAIT_HINTS = {
  merge: ['合并命令只能在命令行下', '合并命令（examples/git-merge 的 mergeCommand）只能由合并人名单里的人在命令行执行；后台没有合并按钮。'],
  gate: ['请在「待处理关卡」里确认或驳回', '接力链路在这里等人拍板：确认后母舰接着派下一棒；驳回必须写理由，驳回后交给负责人，不会自动退回开发。'],
  human: ['接力停下了，等负责人处理', '轮数超过上限、关卡被驳回、合并或部署做不了……接力不再自动往下走，负责人的收件箱里有原因。'],
  pickup: ['主人决定要不要让 bot 接', '这个 bot 设成了手动接单：母舰没有唤醒它，交接留在它的收件箱里，主人已收到通知；主人让 bot 去读收件箱，或把它改回「自动开干」。'],
  route: ['请用命令行开下一棒的交接', '已确认的文件还没有交接给下一环节：用命令行 route / handoff 开交接，或在配置里打开 autoRoute 让母舰自动开。']
}
export const boardWaitHint = waitingFor => WAIT_HINTS[waitingFor] ?? null
/** 顶部筛选条上的短名。 */
export const boardKindFilterLabel = table({ active: '进行中', waiting_human: '等人', clarifying: '等澄清', stuck: '卡住', done: '完成', failed: '失败', cancelled: '已取消' })
/** 接口没给「卡点」文字时的兜底。 */
export const boardKindFallbackReason = table({ active: '', waiting_human: '等你确认', clarifying: '等对方回答问询', stuck: '卡住了，原因接口没有给出', done: '', failed: '交接失败', cancelled: '已取消' })
/** 时间线里每条记录的类型（审计和消息元数据来的）。 */
export const timelineKindLabel = table({
  'artifact.put': '提交文件', 'artifact.confirm': '确认文件', 'artifact.supersede': '文件被取代',
  'relay.gate.open': '接力关卡', 'relay.gate.approve': '关卡确认', 'relay.gate.reject': '关卡驳回', 'relay.gate.superseded': '关卡作废', 'relay.invalidate': '旧提交作废', 'relay.stale.denied': '拒绝旧结论',
  'relay.rework': '退回开发', 'relay.human': '转人', 'relay.done': '接力完成', 'relay.env.queued': '环境排队', 'relay.env.promote': '环境放行', 'relay.timeout': '环节超时', 'relay.failed': '接力出错',
  report: '来源上报', live: '已上线', 'handoff.create': '发起交接', 'handoff.transition': '交接推进', 'route.decision': '路由决定', 'breaker.open': '熔断', 'wake.reported': '唤醒上报', message: '消息'
})
