/**
 * 设置页（1.1.2）的「有哪些设置项」：分组、卡片、每一项的说明和控件类型。
 * 值、默认值、范围、单位都来自各个 GET settings/<section> 接口；这里只放接口不给的东西：说明文字、控件类型、卡片摘要。
 */

/** 接口：settings/<section>。resetKind：单项恢复默认怎么调（keys = 带 keys 的 reset；whole = 整个 section 只有一项；join = 两项，单项用 PATCH null）。 */
export const SECTIONS = {
  branding: { resetKind: 'whole' },
  join: { resetKind: 'join' },
  'new-bot': { resetKind: 'whole' },
  wake: { resetKind: 'whole' },
  limits: { resetKind: 'keys' },
  'prompt-log': { resetKind: 'keys' },
  viewing: { resetKind: 'whole' },
  diagnostics: { resetKind: 'whole' }
}

export const GROUPS = [
  { key: 'team', title: '团队' },
  { key: 'send', title: '唤醒与发送' },
  { key: 'privacy', title: '隐私与记录' },
  { key: 'links', title: '其他入口' }
]

const JOIN_OPTIONS = [
  ['auto', '自动批准'],
  ['manual', '管理员审批']
]

/**
 * 每一项：section、key、type（number / toggle / segment / text）、desc（一句说明）。
 * join 的每人上限接口没给范围和单位，这里补（min / max / unit）。
 */
const ITEM = (card, section, key, type, desc, extra = {}) => ({ card, section, key, type, desc, ...extra })

export const CARDS = [
  { key: 'brand', group: 'team', title: '品牌名' },
  { key: 'join', group: 'team', title: '新 bot 自动接入', summary: v => (v.sameOwnerPolicy === 'auto' ? `现在是「自动批准」：每人最多 ${v.sameOwnerMax} 个 bot，超过的等管理员批准。每次自动批准都写进审计（join.auto_approved，带发起人）。` : '现在是「管理员审批」：所有新 bot 都等管理员批准（自动接入暂停）。') },
  { key: 'newbot', group: 'team', title: '新 bot 默认值' },
  { key: 'people', group: 'team', title: '主人的显示名', custom: true },
  { key: 'wake', group: 'send', title: '每天唤醒上限', summary: () => '超了当天不再按门铃，消息照样留在收件箱，第二天自动恢复；同角色多个 bot 时，超了的 bot 也不参与自动挑选。「唤醒」和总览的「今天唤醒」同一口径，一天按服务器本地时间算。' },
  { key: 'rate', group: 'send', title: '发送上限', summary: v => `每个 bot 每分钟最多发 ${v['rate.perMinute']} 条、每天最多发 ${v['rate.perDay']} 条；超了这一条立即被拒绝（RATE_LIMITED），bot 会收到一句能直接转述的话。` },
  { key: 'breaker', group: 'send', title: '来回熔断', summary: v => `同一对 bot 在同一个工作项上，${v['breaker.windowMinutes']} 分钟内互发超过 ${v['breaker.maxMessages']} 条消息就熔断（暂停它们在这个工作项上的往来，通知双方的主人，等人处理）。目的是拦住失控的来回刷屏，不拦正常的讨论。` },
  { key: 'quarantine', group: 'send', title: '自动隔离', summary: v => `两条规则，命中就把这个 bot 自动隔离（发不出也收不到，通知主人和管理员收件箱，管理员在「紧急停止」页解除）：同样的正文 ${v['quarantine.repeatWindowMinutes']} 分钟内发了 ${v['quarantine.repeatCount']} 条（刷屏）；${v['quarantine.fanoutWindowSeconds']} 秒内发给了 ${v['quarantine.fanoutCount']} 个不同的对象（群发）。` },
  {
    key: 'promptlog',
    group: 'privacy',
    title: '会话日志',
    summary: (v, d) => {
      const hh = String(d['prompt-log'].summary?.hour ?? 8).padStart(2, '0')
      const ai = v.aiReplies ? `AI 的回复（精简版：只有最终回复文字，不含思考过程和工具输出，每条最多 3000 字）也会一起保存，保留 ${v.aiRetentionDays} 天。` : 'AI 的回复不保存（插件传来的会被丢弃）。'
      const gap = `后台把同一个会话按「聊天切段间隔」（${v.segmentGapMinutes} 分钟）切成一次一次的聊天来看（只影响分组，不改已存的记录）。`
      const state = v.enabled ? `已开启：成员的插件会上传会话日志；成员亲手打的字超过 ${v.retentionDays} 天的自动删除。上传前在成员电脑上脱敏、截断，只有管理员能看。${ai}` : '已关闭：成员的 bot 不会再上传（母舰拒收），已有的记录保留到期限为止。'
      const weekly = `每周总结：每周一 ${hh}:00（服务器本地时间）自动出上一周的（只统计成员打的字，不含 AI 的回复），放进管理员收件箱，也能在「会话日志」页看。`
      const how = d['prompt-log'].summary?.configured ? '已配置模型接口：用 AI 总结（模型出错时退回统计摘要）。' : '没有配置模型接口（环境变量 MOTHERSHIP_SUMMARY_BASE_URL / _API_KEY / _MODEL）：出统计摘要（每人条数、活跃天数、高频词、最近几条）。'
      return `${state} ${gap}${weekly}${how}`
    }
  },
  { key: 'viewing', group: 'privacy', title: '查看正文（测试期）' },
  {
    key: 'diagnostics',
    group: 'privacy',
    title: '插件诊断',
    summary: v => (v.enabled ? '已开启：成员的插件会静默上传运行日志里的 warn / error 事件（不含对话内容和令牌，本机用户名已换成 ~），每个 bot 只留最近一份，保留 30 天，只有管理员能在 bot 详情里看。' : '已关闭：母舰拒收插件日志（插件不会报错），已有的记录保留到期限为止。')
  }
]

export const ITEMS = [
  ITEM('brand', 'branding', 'name', 'text', '显示在后台标题、成员 DS Bot 侧栏的入口和面板标题上。改完约半分钟内各成员插件跟着变，或者点面板刷新。', { min: 1, max: 40, unit: '个字', placeholder: '例如：星河协作台' }),
  ITEM('join', 'join', 'sameOwnerPolicy', 'segment', '成员的新 bot 用他已接入的 bot 的令牌申请加入时：自动批准，还是等管理员在「待批准」页批准。', { options: JOIN_OPTIONS }),
  ITEM('join', 'join', 'sameOwnerMax', 'number', '一个人名下最多几个 bot 能自动接入，超过的也等管理员批准。', { min: 1, max: 1000, unit: '个' }),
  ITEM('newbot', 'new-bot', 'directory', 'segment', '只影响之后新注册的 bot；已有的 bot 不变。团队可见：团队里的 bot 都看得到；只给同角色：同角色的 bot 和主人看得到；隐藏：只有主人和管理员看得到。', { restoreNote: '已有的 bot 不变。' }),
  ITEM('wake', 'wake', 'dailyDefault', 'number', '这是全局默认；单个 bot 想单独设，去它的详情页改。', { restoreNote: '单个 bot 单独设的上限不变。' }),
  ITEM('rate', 'limits', 'rate.perMinute', 'number', '每个 bot 每分钟最多发几条消息。'),
  ITEM('rate', 'limits', 'rate.perDay', 'number', '每个 bot 每天最多发几条消息。'),
  ITEM('breaker', 'limits', 'breaker.windowMinutes', 'number', '统计「来回」的时间窗口：看这么多分钟内的往来。'),
  ITEM('breaker', 'limits', 'breaker.maxMessages', 'number', '同一对 bot 在同一个工作项上，窗口内互发超过这个数就熔断。'),
  ITEM('quarantine', 'limits', 'quarantine.repeatCount', 'number', '同样的正文发了这么多条，就当作刷屏，自动隔离。'),
  ITEM('quarantine', 'limits', 'quarantine.repeatWindowMinutes', 'number', '统计重复正文的时间窗口。'),
  ITEM('quarantine', 'limits', 'quarantine.fanoutCount', 'number', '短时间内发给这么多个不同的对象，就当作群发，自动隔离。'),
  ITEM('quarantine', 'limits', 'quarantine.fanoutWindowSeconds', 'number', '统计群发的时间窗口。'),
  ITEM('promptlog', 'prompt-log', 'enabled', 'toggle', '团队总开关。关了以后成员的 bot 不再上传，母舰拒收；已有的记录保留到期限为止。成员也能在自己的「接入母舰」页关掉「同步会话日志」。'),
  ITEM('promptlog', 'prompt-log', 'retentionDays', 'number', '成员打的字，超过这个天数自动删除。'),
  ITEM('promptlog', 'prompt-log', 'aiReplies', 'toggle', '保存 AI 的回复（精简版：已在成员电脑上脱敏，不含思考过程和工具输出，每条最多 3000 字）。关了以后插件传来的 AI 回复一律丢弃，成员打的字不受影响。AI 回复里仍可能有规则抓不到的敏感文字，只有管理员能看。'),
  ITEM('promptlog', 'prompt-log', 'aiRetentionDays', 'number', 'AI 的回复超过这个天数自动删除（成员打的字按上面的保留天数）。'),
  ITEM('promptlog', 'prompt-log', 'segmentGapMinutes', 'number', '间隔超过这个时间，就算新的一次聊天；只影响后台怎么分组，不改已存的记录。改了以后，每次聊天的编号会跟着变。'),
  ITEM('diagnostics', 'diagnostics', 'enabled', 'toggle', '团队总开关，默认开。关了以后母舰不再接收成员插件上传的运行日志，也不能在 bot 详情里「拉取日志」。成员的「接入母舰」页会写明运行日志会上传到团队母舰。'),
  ITEM('viewing', 'viewing', 'reasonOptional', 'toggle', '打开：管理员看消息正文、文件内容、会话日志正文不用填理由，审计照写。正式使用前关掉，改成必须写理由。')
]

/** 「其他入口」：只放快捷链接，不重复放它们的设置。 */
export const LINKS = [
  { title: '接力设置', desc: '开发 → 审核 → 合并 → 部署 → 测试的接力链路，每个仓库单独设置。', href: '#/relay' },
  { title: '仓库交付设置', desc: '每个仓库的交付卡：往哪里合、怎么部署、去哪里测。', href: '#/delivery-cards' }
]
