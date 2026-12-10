import { chmodSync, writeFileSync } from 'node:fs'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { runCli as runCollabCli, terminalIo } from './collab/cli.ts'
import { createCollab } from './collab/collab.ts'
import { dataDir, loadConfig } from './collab/config.ts'
import { CollabError, SAFE_ID } from './collab/types.ts'
import type { Ctx } from './collab/types.ts'
import { isMain } from './collab/is-main.ts'
import { AdminTokens, bootstrapAdminFromEnv } from './admin-auth.ts'
import { ServiceTokens } from './service-auth.ts'
import { tokenFile } from './token-file.ts'
import { MothershipAudit } from './audit.ts'
import { DeviceLogin } from './device-login.ts'
import { Invites } from './invites.ts'
import { Mailbox } from './mailbox.ts'
import { TRUST_LEVELS } from './model.ts'
import type { BotRole, Trust } from './model.ts'
import { loadMothershipSettings } from './mothership-settings.ts'
import { People, personLabel } from './people.ts'
import { Registry } from './registry.ts'
import { SqliteStore } from './store/sqlite.ts'
import { startMothership } from './server.ts'
import { TeamMemory } from './team-memory.ts'

export const USAGE = `用法：bot-mothership <命令> [参数]

全局参数：--db <SQLite 文件>（默认 $MOTHERSHIP_DB 或 <数据目录>/mothership.db）  --config <配置文件>（默认 $MOTHERSHIP_CONFIG 或 <数据目录>/config.json）；数据目录默认 $MOTHERSHIP_DATA_DIR 或 ~/.bot-mothership  --by <你的名字>（默认 $MOTHERSHIP_USER 或系统用户名）

母舰：
  serve [--port 18700] [--host 127.0.0.1] [--trace]             启动母舰（默认只监听 127.0.0.1，也可用环境变量 PORT / HOST；端点 /mcp、/v1/*、/admin/ 管理页面）
                                                        还没有管理员时，环境变量 MOTHERSHIP_BOOTSTRAP_ADMIN_TOKEN（msa_ 开头）+ MOTHERSHIP_BOOTSTRAP_ADMIN_NAME 会建出第一个管理员
  register --id <bot id> --owner <主人> --role <角色> --trust hosted|local|external [--ttl-days n] [--token-file <文件>] [--display-name <名字>] [--description <说明>]
                                                        注册一个 bot，令牌只打印一次（或写进 0600 文件）；external 默认 30 天有效；名字和说明显示在名录里
  revoke <bot id>                                       吊销（立即生效，也释放租约）
  list                                                  列出所有 bot（不含令牌）
  device list [--all]                                   看设备码登录请求（默认只列待批准的；--all 连已批准 / 已拒绝 / 已过期的也列）
  device approve <短码> --bot <id> --owner <人> [--owner-name <主人的显示名>] [--role <角色清单里的 key>] [--trust local]
                                                        批准：新 bot 当场注册；已有 bot 换发令牌（旧令牌立即作废，主人 / 角色 / 信任等级要和现有的一致）。令牌不在这里显示，设备下一次轮询时领走
  device deny <短码> [--reason <理由>]                  拒绝（理由可不写，申请的人在插件里能看到）
  invite create --owner <主人编号> --role <角色> [--owner-name <显示名>] [--bot <bot 编号，默认 <主人>-bot>] [--trust local] [--ttl-hours 72] [--note <备注>] [--url <母舰地址>] [--require-approval]
                                                        给同事生成一个一次性邀请链接 <母舰地址>/join/<code>（默认 72 小时有效，最长 720）；链接只打印这一次，库里只存哈希
  invite create --max-uses <人数 2～100> --role <角色> [--require-approval] [--ttl-hours 72] [--note <备注>] [--url <母舰地址>]
                                                        多人邀请：同一个链接最多这么多人用，每个人兑换时自己填名字，编号自动生成；--require-approval = 兑换后还要管理员在「待批准」里批准
  invite list                                           看邀请（待使用 / 已使用 / 已过期 / 已作废）
  invite revoke <邀请 id>                               作废一个还没用的邀请
  memory proposals [--status pending|applied|rejected|all]
                                                        看团队记忆提议（默认待审批的）
  memory approve <提议 id> | memory reject <提议 id> [--reason <理由>]
                                                        批准 / 拒绝 bot 写的团队记忆提议（--by 要是配置里 mothership.memoryApprovers 的人）；决定后通知提议 bot 的主人
  admin token create --name <人> [--token-file <文件>] | admin token revoke <人> | admin token list
                                                        管理后台的管理员令牌（只存哈希，和 bot 令牌分开；明文只显示一次）
  service token create --name <服务名> --types review[,mr,...] [--roles merge[,...]] [--report] [--bridge] [--token-file <文件>] | service token caps --name <服务名> [--add report[,bridge]] [--remove …] | service token rotate --name <服务名> [--token-file <文件>] | service token revoke <服务名> | service token list
                                                        服务身份令牌（给审核服务这类后端用，和 bot、管理员令牌都分开）；--types 是它可以写的文件类型；--roles 是它能领哪类接力交接（merge / deploy / test / dev，不给 = 等于 --types）。配置里 serviceWriters 列了名单的类型，还必须在名单里。--report = 能上报工作项 / 节点 / 附件 / 心跳，--bridge = 能读「需要人」的事件流并回写动作（给了这两个之一可以不写 --types）；caps 子命令给已有令牌加 / 去能力，不换令牌；rotate 给同一个服务换新令牌（旧的立刻失效）。已吊销的名字不能复用，只能用新名字创建。--token-file 会先确认能写再创建，写不进去什么都不建
  lease release <bot id>                                强制释放这个 bot 的租约（例如旧实例死了又不想等到期）
  inbox <人> [--ack]                                    看发给某个人的消息（熔断、问询到期都会发到主人这里）
  breaker list | breaker reset <配对> <工作项>             看熔断 / 人处理完以后重置
  dead list | dead requeue <消息 id>                    看死信（多次投递都没处理成功的消息）/ 人处理完以后重新投递
  queue                                                 各状态的消息数（pending / claimed / acked / dead / expired）

协作层（文件、交接、审计；确认只能在这里由人做）：
  artifact put|get|list|confirm  handoff get|list|move  route <文件引用>  audit [--tail n]
                                                        详细用法：bot-mothership artifact --help
`

const defaultDb = () => process.env.MOTHERSHIP_DB ?? join(dataDir(), 'mothership.db')

export async function runCli(argv: string[], out: (line: string) => void = console.log): Promise<number> {
  if (['artifact', 'handoff', 'route', 'audit'].includes(argv[0] ?? '')) {
    // 协作层命令交给协作层的命令行（它有自己的一套参数；这里多出来的 --db 它不认识，先去掉）
    const rest = argv.filter((a, i) => a !== '--db' && argv[i - 1] !== '--db' && !a.startsWith('--db='))
    return runCollabCli(rest, { ...terminalIo(), out })
  }
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      db: { type: 'string' },
      config: { type: 'string' },
      by: { type: 'string' },
      port: { type: 'string' },
      id: { type: 'string' },
      owner: { type: 'string' },
      'owner-name': { type: 'string' },
      note: { type: 'string' },
      url: { type: 'string' },
      'ttl-hours': { type: 'string' },
      'max-uses': { type: 'string' },
      'require-approval': { type: 'boolean' },
      role: { type: 'string' },
      trust: { type: 'string' },
      'ttl-days': { type: 'string' },
      host: { type: 'string' },
      types: { type: 'string' },
      roles: { type: 'string' },
      report: { type: 'boolean' },
      bridge: { type: 'boolean' },
      add: { type: 'string' },
      remove: { type: 'string' },
      'token-file': { type: 'string' },
      'display-name': { type: 'string' },
      description: { type: 'string' },
      bot: { type: 'string' },
      name: { type: 'string' },
      reason: { type: 'string' },
      status: { type: 'string' },
      all: { type: 'boolean' },
      ack: { type: 'boolean' },
      trace: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' }
    }
  })
  const [cmd, sub, ...rest] = positionals
  if (values.help || !cmd) {
    out(USAGE)
    return cmd || values.help ? 0 : 2
  }
  try {
    const by = values.by ?? process.env.MOTHERSHIP_USER ?? userInfo().username
    if (!SAFE_ID.test(by)) throw new CollabError('BAD_ID', `--by 不合法：${by}`)
    const ctx: Ctx = { actor: { kind: 'person', id: by } }
    const config = loadConfig(values.config ? { configPath: values.config } : {})
    const dbPath = values.db ?? defaultDb()
    const need = (v: string | undefined, name: string): string => {
      if (!v) throw new CollabError('USAGE', `缺少参数 ${name}`)
      return v
    }

    if (cmd === 'serve') {
      const settings = loadMothershipSettings(values.config ? { configPath: values.config } : {})
      const host = values.host ?? (process.env.HOST || undefined)
      const bootstrapAdmin = bootstrapAdminFromEnv()
      const m = await startMothership({ dbPath, collab: config, port: Number(values.port ?? process.env.PORT ?? 18700), ...(host ? { host } : {}), adminFrameAncestors: settings.adminFrameAncestors, adminInbox: settings.adminInbox, promptSummaryHour: settings.promptSummaryHour, branding: settings.branding, newBotDirectory: settings.newBotDirectory, viewReasonOptional: settings.viewReasonOptional, ...(settings.publicUrl ? { publicUrl: settings.publicUrl } : {}), ...(settings.pluginPackagePath ? { pluginPackagePath: settings.pluginPackagePath } : {}), deviceLimits: { applyEnabled: settings.applyEnabled, applyTtlMs: settings.applyTtlHours * 3_600_000, applyMaxPending: settings.applyMaxPending, applyPerIpPerHour: settings.applyPerIpPerHour, applyPerIpPerMinute: settings.applyPerIpPerMinute }, limits: settings.limits, extraHosts: [...settings.extraHosts, ...(process.env.MOTHERSHIP_EXTRA_HOSTS ?? '').split(',').map(h => h.trim()).filter(Boolean)], memoryApprovers: settings.memoryApprovers, teamMemory: settings.teamMemory, trustProxy: settings.trustProxy, ...(bootstrapAdmin ? { bootstrapAdmin } : {}), log: out, ...(values.trace ? { trace: line => console.error(line) } : {}) })
      out(`母舰已启动：${m.url}/mcp（监听 ${host ?? '127.0.0.1'}）  db=${dbPath}  audit=${config.auditPath}`)
      const stop = async () => {
        await m.close()
        process.exit(0)
      }
      process.on('SIGINT', () => void stop())
      process.on('SIGTERM', () => void stop())
      return await new Promise<number>(() => {}) // 一直运行
    }

    const store = new SqliteStore(dbPath)
    const registry = new Registry(store)
    const audit = new MothershipAudit(createCollab(config).audit)
    const mustBeRole = async (role: string) => {
      if (!(await registry.roles.has(role))) throw new CollabError('USAGE', `--role 应为角色清单里的 key：${(await registry.roles.list()).map(r => r.key).join(' | ')}`)
    }
    try {
      if (cmd === 'register') {
        const role = need(values.role, '--role') as BotRole
        const trust = need(values.trust, '--trust') as Trust
        if (!TRUST_LEVELS.includes(trust)) throw new CollabError('USAGE', `--trust 应为 ${TRUST_LEVELS.join(' | ')}`)
        await mustBeRole(role)
        if (values['token-file']) tokenFile(values['token-file']).check() // 写不进去就先报错，不注册
        registry.baseNewBotDirectory = loadMothershipSettings(values.config ? { configPath: values.config } : {}).newBotDirectory // 新 bot 默认名录可见范围：数据库里管理员改的优先，没改过用配置里的
        const { bot, token } = await registry.register({
          id: need(values.id, '--id'),
          owner: need(values.owner, '--owner'),
          role,
          trust,
          ...(values['ttl-days'] ? { ttlDays: Number(values['ttl-days']) } : {}),
          ...(values['display-name'] ? { displayName: values['display-name'] } : {}),
          ...(values.description ? { description: values.description } : {})
        })
        await audit.append('bot.register', ctx, { bot: bot.id, owner: bot.owner, role: bot.role, trust: bot.trust, expiresAt: bot.expiresAt })
        out(`已注册 ${bot.id}（主人 ${bot.owner}，角色 ${bot.role}，信任等级 ${bot.trust}，有效期 ${bot.expiresAt ?? '不过期'}）`)
        if (values['token-file']) {
          writeFileSync(values['token-file'], `${token}\n`, { mode: 0o600 })
          chmodSync(values['token-file'], 0o600)
          out(`令牌已写入 ${values['token-file']}（0600）。母舰里只存哈希，丢了只能吊销重注册。`)
        } else {
          out('令牌（只显示这一次，请立刻保存；母舰里只存哈希）：')
          out(token)
        }
        return 0
      }
      if (cmd === 'invite') {
        const people = new People(store, audit, () => new Date())
        const invites = new Invites(store, registry, audit, () => new Date(), new DeviceLogin(store, registry, audit))
        const label = async (owner: string, fallback: string | null) => personLabel(owner, (await people.names()).get(owner) ?? fallback ?? undefined)
        if (sub === 'create') {
          const settings = loadMothershipSettings(values.config ? { configPath: values.config } : {})
          const { invite, code } = await invites.create(
            by,
            { ...(values.owner !== undefined || values['max-uses'] === undefined ? { owner: need(values.owner, '--owner') } : {}), ...(values['owner-name'] !== undefined ? { ownerName: values['owner-name'] } : {}), ...(values.bot !== undefined ? { botId: values.bot } : {}), ...(values['max-uses'] !== undefined ? { maxUses: Number(values['max-uses']) } : {}), ...(values['require-approval'] ? { requireApproval: true } : {}), role: need(values.role, '--role'), ...(values.trust !== undefined ? { trust: values.trust } : {}), ...(values['ttl-hours'] !== undefined ? { ttlHours: Number(values['ttl-hours']) } : {}), ...(values.note !== undefined ? { note: values.note } : {}) },
            ctx
          )
          const base = (values.url ?? settings.publicUrl ?? 'http://127.0.0.1:18700').replace(/\/+$/, '')
          out(invite.maxUses > 1 ? `已生成多人邀请 ${invite.id}（最多 ${invite.maxUses} 人，角色 ${invite.role}，${invite.trust}${invite.requireApproval ? '，兑换后要管理员批准' : ''}），${invite.expiresAt} 前有效` : `已生成邀请 ${invite.id}（给 ${invite.owner}，bot ${invite.botId}，角色 ${invite.role}，${invite.trust}${invite.requireApproval ? '，兑换后要管理员批准' : ''}），${invite.expiresAt} 前有效，只能用一次`)
          out(`链接（只显示这一次，关掉就看不到了）：${base}/join/${code}`)
          return 0
        }
        if (sub === 'list') {
          const list = await invites.list()
          const names = { pending: '待使用', used: '已使用', expired: '已过期', revoked: '已作废' } as const
          for (const i of list) out([i.id, names[i.status], i.owner ? await label(i.owner, i.ownerName) : `多人邀请 ${i.useCount}/${i.maxUses}`, ...(i.owner ? [`bot=${i.botId}`] : []), `角色=${i.role}`, `创建=${i.createdAt}`, `到期=${i.expiresAt}`, ...(i.usedAt ? [`使用=${i.usedAt}${i.maxUses === 1 ? `（${i.usedBotId}）` : ''}`] : []), ...(i.revokedAt ? [`作废=${i.revokedAt}（${i.revokedBy}）`] : [])].join('  '))
          if (list.length === 0) out('（没有邀请）')
          return 0
        }
        if (sub === 'revoke') {
          await invites.revoke(need(rest[0], '<邀请 id>'), by, ctx)
          out(`已作废 ${rest[0]}`)
          return 0
        }
        throw new CollabError('USAGE', 'invite create|list|revoke')
      }
      if (cmd === 'device') {
        registry.baseNewBotDirectory = loadMothershipSettings(values.config ? { configPath: values.config } : {}).newBotDirectory // 批准设备码也是注册新 bot
        const devices = new DeviceLogin(store, registry, audit)
        if (sub === 'list') {
          const views = await devices.list(!!values.all)
          for (const { request: r, state, existingBot } of views) {
            out(
              [
                r.userCode,
                { pending: '待批准', approved: '已批准', denied: '已拒绝', expired: '已过期' }[state],
                `显示名=${r.displayName}`,
                `本机bot=${r.localBotId}`,
                `想要的id=${r.wantBotId ?? '-'}${existingBot ? '（已存在：批准 = 换发令牌）' : ''}`,
                `客户端=${r.clientName ?? '-'}/${r.clientVersion ?? '-'}`,
                `来源=${r.remote ?? '-'}`,
                `发起=${r.createdAt}`,
                `期限=${r.expiresAt}`,
                `想要的角色=${r.role ?? '-'}`,
                `说明=${r.description ?? '-'}`,
                ...(r.mode === 'apply' ? [`申请人=${r.applicantName}${r.machine ? `（电脑 ${r.machine}）` : ''}`, ...(r.inviteId ? [`群邀请=${r.inviteId}`] : [])] : [])
              ].join('  ')
            )
          }
          if (views.length === 0) out('（没有待批准的登录请求）')
          return 0
        }
        if (sub === 'approve') {
          const role = values.role as BotRole | undefined // 不给 = 用申请里带来的角色
          const trust = (values.trust ?? 'local') as Trust
          if (!TRUST_LEVELS.includes(trust)) throw new CollabError('USAGE', `--trust 应为 ${TRUST_LEVELS.join(' | ')}`)
          if (role) await mustBeRole(role)
          const { bot, rotated } = await devices.approve(need(rest[0], '<短码>'), { botId: need(values.bot, '--bot'), owner: need(values.owner, '--owner'), ...(values['owner-name'] !== undefined ? { ownerName: values['owner-name'] } : {}), ...(role ? { role } : {}), trust, by }, ctx)
          out(rotated ? `已批准：${bot.id} 已经注册，令牌已换发，旧令牌已作废。设备下一次轮询时领走新令牌（不在这里显示）。` : `已批准：新注册 ${bot.id}（主人 ${bot.owner}，角色 ${bot.role}，信任等级 ${bot.trust}，有效期 ${bot.expiresAt ?? '不过期'}）。令牌在设备下一次轮询时交给它（不在这里显示）。`)
          return 0
        }
        if (sub === 'deny') {
          const r = await devices.deny(need(rest[0], '<短码>'), by, ctx, values.reason)
          out(`已拒绝 ${r.userCode}（${r.displayName}）`)
          return 0
        }
      }
      if (cmd === 'memory') {
        const settings = loadMothershipSettings(values.config ? { configPath: values.config } : {})
        const team = new TeamMemory(store, registry, audit, new Mailbox(store, registry, audit), { approvers: settings.memoryApprovers, limits: settings.teamMemory })
        if (sub === 'proposals') {
          const status = values.status ?? 'pending'
          if (!['pending', 'applied', 'rejected', 'all'].includes(status)) throw new CollabError('USAGE', '--status 应为 pending | applied | rejected | all')
          const list = await team.list(status as 'pending' | 'applied' | 'rejected' | 'all')
          for (const p of list) {
            out([p.id, p.status, p.createdAt, `by=${p.by}`, `via=${p.via}`, p.op, p.key ?? '-', `[${p.topic ?? '-'}]`, p.text === null ? '（无正文）' : p.text, ...(p.reason ? [`原因=${p.reason}`] : []), ...(p.seq !== null ? [`seq=${p.seq}`] : [])].join('  '))
          }
          if (list.length === 0) out('（没有提议）')
          return 0
        }
        if (sub === 'approve') {
          const { entry } = await team.approve(need(rest[0], '<提议 id>'), by, ctx)
          out(`已批准，进入团队记忆：seq=${entry.seq}  ${entry.op}  ${entry.key}  [${entry.topic}]  ${entry.text}`)
          return 0
        }
        if (sub === 'reject') {
          const p = await team.reject(need(rest[0], '<提议 id>'), by, values.reason, ctx)
          out(`已拒绝 ${p.id}${p.reason ? `（${p.reason}）` : ''}`)
          return 0
        }
      }
      if (cmd === 'admin' && sub === 'token') {
        const admins = new AdminTokens(store)
        const action = rest[0]
        if (action === 'create') {
          if (values['token-file']) tokenFile(values['token-file']).check() // 写不进去就先报错，不建管理员
          const { admin, token } = await admins.create(need(values.name, '--name'))
          await audit.append('admin.token.create', ctx, { admin: admin.name })
          out(`已创建管理员 ${admin.name}`)
          if (values['token-file']) {
            writeFileSync(values['token-file'], `${token}\n`, { mode: 0o600 })
            chmodSync(values['token-file'], 0o600)
            out(`令牌已写入 ${values['token-file']}（0600）。母舰里只存哈希，丢了只能吊销后换个名字重建。`)
          } else {
            out('管理员令牌（只显示这一次，请立刻保存；母舰里只存哈希）：')
            out(token)
          }
          return 0
        }
        if (action === 'revoke') {
          const name = need(rest[1], '<管理员名字>')
          await admins.revoke(name)
          await audit.append('admin.token.revoke', ctx, { admin: name })
          out(`已吊销管理员 ${name} 的令牌`)
          return 0
        }
        if (action === 'list') {
          const list = await admins.list()
          for (const a of list) out(`${a.name}  创建于 ${a.createdAt}  ${a.revokedAt ? `已吊销 ${a.revokedAt}` : '有效'}`)
          if (list.length === 0) out('（还没有管理员）')
          return 0
        }
      }
      if (cmd === 'service' && sub === 'token') {
        const services = new ServiceTokens(store)
        const action = rest[0]
        if (action === 'create') {
          const name = need(values.name, '--name')
          const caps = [...(values.report ? ['report'] : []), ...(values.bridge ? ['bridge'] : [])]
          const types = (caps.length > 0 && !values.types ? '' : need(values.types, '--types')).split(',').map(t => t.trim()).filter(Boolean)
          const roles = values.roles ? values.roles.split(',').map(t => t.trim()).filter(Boolean) : undefined
          const tf = values['token-file'] ? tokenFile(values['token-file']) : undefined
          tf?.check() // 令牌文件写不进去就在这里报错，什么都不创建（令牌值只在创建时有，丢了只能换名字重建）
          const { service, token } = await services.create(name, types, roles, caps, tf ? { persist: t => tf.write(t), undo: () => tf.undo(), done: () => tf.done() } : {})
          await audit.append('service.token.create', ctx, { service: service.name, types: service.types, roles: service.roles, caps: service.caps })
          out(`已创建服务身份 ${service.name}（可写：${service.types.join('、') || '无'}；能领交接：${service.roles.join('、') || '无'}${service.caps.length ? `；能力：${service.caps.join('、')}` : ''}）`)
          if (service.caps.includes('bridge') && (service.caps.length > 1 || service.types.length > 0)) out('提示：bridge 令牌建议只做桥这一件事（最小权限），不要同时给它别的能力或文件类型。')
          for (const t of service.types) {
            const listed = (config.serviceWriters as Record<string, string[] | undefined>)[t]
            if (!listed) out(`提示：配置里没有把 ${t} 列为「只能由服务写」，所以 bot 和人仍然能写它。要让 ${service.name} 成为唯一写入方，在配置里加 "serviceWriters": { "${t}": ["${service.name}"] }。`)
            else if (!listed.includes(service.name)) out(`提示：配置里 serviceWriters.${t} 的名单是 ${listed.join('、')}，不包含 ${service.name}，它写 ${t} 会被拒绝。`)
          }
          if (values['token-file']) out(`令牌已写入 ${values['token-file']}（0600）。母舰里只存哈希；丢了用 service token rotate 换新令牌。`)
          else {
            out('服务令牌（只显示这一次，请立刻保存；母舰里只存哈希）：')
            out(token)
          }
          return 0
        }
        if (action === 'rotate') {
          const name = need(values.name ?? rest[1], '--name')
          const tf = values['token-file'] ? tokenFile(values['token-file'], { overwrite: true }) : undefined
          tf?.check()
          const { token } = await services.rotate(name, tf ? { persist: t => tf.write(t), undo: () => tf.undo(), done: () => tf.done() } : {})
          await audit.append('service.token.rotate', ctx, { service: name })
          out(`服务 ${name} 已换新令牌（旧令牌立刻失效；可写类型、能领的交接、能力都没变）`)
          if (values['token-file']) out(`新令牌已写入 ${values['token-file']}（0600）。`)
          else {
            out('服务令牌（只显示这一次，请立刻保存；母舰里只存哈希）：')
            out(token)
          }
          return 0
        }
        if (action === 'caps') {
          const name = need(values.name ?? rest[1], '--name')
          const split = (v: string | undefined) => (v ? v.split(',').map(t => t.trim()).filter(Boolean) : [])
          const next = await services.changeCaps(name, split(values.add), split(values.remove))
          await audit.append('service.token.caps', ctx, { service: name, caps: next, added: split(values.add), removed: split(values.remove) })
          out(`服务 ${name} 现在的能力：${next.join('、') || '（无）'}（令牌没有变）`)
          return 0
        }
        if (action === 'revoke') {
          const name = need(rest[1], '<服务名>')
          await services.revoke(name)
          await audit.append('service.token.revoke', ctx, { service: name })
          out(`已吊销服务 ${name} 的令牌`)
          return 0
        }
        if (action === 'list') {
          const list = await services.list()
          for (const x of list) out(`${x.name}  可写：${x.types.join('、')}  能领交接：${x.roles.join('、')}  能力：${x.caps.join('、') || '无'}  创建于 ${x.createdAt}  ${x.revokedAt ? `已吊销 ${x.revokedAt}` : '有效'}`)
          if (list.length === 0) out('（还没有服务身份）')
          return 0
        }
      }
      if (cmd === 'revoke') {
        const bot = await registry.revoke(need(sub, '<bot id>'))
        await audit.append('bot.revoke', ctx, { bot: bot.id })
        out(`已吊销 ${bot.id}`)
        return 0
      }
      if (cmd === 'list') {
        for (const b of await registry.list()) {
          const lease = await registry.leaseOf(b.id)
          out([b.id, `主人=${b.owner}`, `角色=${b.role}`, `信任=${b.trust}`, b.status, `到期=${b.expiresAt ?? '-'}`, `最后在线=${b.lastSeenAt ?? '-'}`, `客户端=${b.clientName ? `${b.clientName}/${b.clientVersion ?? '?'}` : '-'}`, `协议=${b.protocolVersion ?? '-'}`, `租约=${lease ? lease.instance : '-'}`].join('  '))
        }
        return 0
      }
      if (cmd === 'lease' && sub === 'release') {
        const id = need(rest[0], '<bot id>')
        const released = await registry.releaseLease(id)
        if (released) await audit.append('lease.release', ctx, { bot: id, via: 'cli' })
        out(released ? `已释放 ${id} 的租约` : `${id} 没有有效的租约`)
        return 0
      }
      if (cmd === 'inbox') {
        const mailbox = new Mailbox(store, registry, audit)
        const person = need(sub, '<人>')
        const list = await mailbox.personInbox(person)
        for (const e of list) out(`${e.id}  ${e.createdAt}  ${e.from} → ${e.to}  [${e.kind}]  ${e.workItem ?? '-'}  ${e.refs.length ? `引用=${e.refs.join(',')}  ` : ''}${e.body}`)
        if (list.length === 0) out('（没有消息）')
        if (values.ack) out(`已确认 ${await mailbox.ackPerson(person, list.map(e => e.id))} 条`)
        return 0
      }
      if (cmd === 'dead') {
        const mailbox = new Mailbox(store, registry, audit)
        if (sub === 'list') {
          const list = await mailbox.deadLetters()
          for (const e of list) out(`${e.id}  ${e.createdAt}  ${e.from} → ${e.to}  [${e.kind}]  ${e.workItem ?? '-'}  已领取 ${e.attempt} 次  原因：${(e as { lastError?: string }).lastError ?? '-'}`)
          if (list.length === 0) out('（没有死信）')
          return 0
        }
        if (sub === 'requeue') {
          const e = await mailbox.requeue(need(rest[0], '<消息 id>'), ctx)
          out(`已重新放回队列：${e.id} → ${e.to}`)
          return 0
        }
      }
      if (cmd === 'queue') {
        out(JSON.stringify(await new Mailbox(store, registry, audit).stats()))
        return 0
      }
      if (cmd === 'breaker') {
        const mailbox = new Mailbox(store, registry, audit)
        if (sub === 'list') {
          for (const b of await mailbox.openBreakers()) out(`${b.pairKey}  工作项=${b.workItem}  熔断于 ${b.openedAt}`)
          return 0
        }
        if (sub === 'reset') {
          const ok = await mailbox.resetBreaker(need(rest[0], '<配对>'), need(rest[1], '<工作项>'), ctx)
          out(ok ? '已重置' : '没有这个熔断')
          return ok ? 0 : 1
        }
      }
    } finally {
      await audit.flush()
      await registry.close()
    }
    out(`未知命令：${[cmd, sub].filter(Boolean).join(' ')}\n\n${USAGE}`)
    return 2
  } catch (error) {
    const e = error as Error & { code?: string }
    console.error(`错误${e.code ? `（${e.code}）` : ''}：${e.message}`)
    return e.code === 'USAGE' ? 2 : 1
  }
}

if (isMain(import.meta.url)) {
  runCli(process.argv.slice(2)).then(code => process.exit(code))
}
