import { readFileSync } from 'node:fs'
import { userInfo } from 'node:os'
import { createInterface } from 'node:readline/promises'
import { parseArgs } from 'node:util'
import type { ParseArgsOptionsConfig } from 'node:util'
import { confirmAndRoute, createCollab, listArtifacts, readArtifact, routeAfterPut } from './collab.ts'
import type { Collab } from './collab.ts'
import { loadConfig } from './config.ts'
import type { CollabConfig, LoadConfigOptions } from './config.ts'
import { isMain } from './is-main.ts'
import { relayAfterCancel } from './relay.ts'
import { ArtifactTypeSchema, CollabError, HandoffStateSchema, ArtifactStatusSchema, SAFE_ID, formatRef, parseRef, tryParseRef } from './types.ts'
import type { Ctx } from './types.ts'

export interface CliIo {
  out: (line: string) => void
  err: (line: string) => void
  /** 交互式读一行（二次确认用）。 */
  ask: (prompt: string) => Promise<string>
}

/** 触发接力的产物类型：命令行写它们会绕过母舰运行时（见 relayBypass）。 */
const RELAY_TYPES: readonly string[] = ['mr', 'review', 'merge', 'deploy', 'test']

/**
 * 命令行的协作层是它自己的一份实例，没有母舰运行时装的钩子：按注册表派 bot（在线 / hosted / 能不能派）、后台改的接力设置、
 * 「需要人」的事件流、收件箱通知都没有。所以写接力产物（或确认开了接力的仓库的文件）会按静态配置派单，
 * 比如派给 config.services 里没人跑的服务，而不是在线的审核 bot。默认拒绝；明知故犯加 --local。
 */
function relayBypass(c: Collab, values: { local?: boolean | undefined }, what: string, repo?: string): void {
  if (values.local) return
  const enabled = repo ? !!c.config.relay.repos[repo]?.enabled : false
  if (!enabled && !RELAY_TYPES.includes(what)) return
  const confirming = what === '确认这份文件'
  throw new CollabError('USE_REST', confirming
    ? `确认开了接力的仓库的文件会触发接力，而命令行绕过母舰运行时（按注册表派 bot、后台里改的接力设置、事件流、收件箱都不生效），派单会按静态配置走，可能派错。请在管理后台「共享空间」或「看板」里点确认按钮（后台走母舰运行时）；只在本机演练、明知后果时才加 --local`
    : `${what} 会触发接力，而命令行绕过母舰运行时（按注册表派 bot、后台里改的接力设置、事件流、收件箱都不生效），派单会按静态配置走，可能派错。请用服务令牌走 REST：POST /v1/service/artifacts（令牌要能写 ${what}）；只在本机演练、明知后果时才加 --local`)
}

export const USAGE = `用法：bot-mothership <命令> [参数]   （协作层命令；母舰自己的命令见 bot-mothership --help）

全局参数：--config <文件>  --root <共享空间目录>  --by <你的名字>

命令（给人用；确认只在这里，不开放给 bot）：
  artifact put --project <项目> --work-item <工作项> --type <类型> (--file <文件|-> | --link <https 链接> [--title <标题>]) [--summary <≤500 字摘要>]
               [--format md|json] [--round n] [--mr-repo <仓库> --mr-id <编号> --mr-sha <SHA>] [--repo <仓库>（仅 requirement / design / plan：开了接力的仓库，确认后按接力路由）]
                                                                  以 --by 的身份写一个新版本（草稿）。内容二选一：--file 内联（≤ 64 KB）或 --link 链接（大内容用这个；review / merge / deploy / test 必须内联）
  artifact get <引用|工作项/类型> [--latest | --latest-confirmed]   读文件（默认：给引用读该版本，否则读最新已确认版本）
  artifact list [--work-item <工作项>] [--type <类型>] [--status draft|confirmed|superseded]
  artifact confirm <引用> --by <人>                                  确认一个草稿（旧的已确认版本变成 superseded）
  （写 mr / review / merge / deploy / test、或写 / 确认开了接力的仓库的文件，会绕过母舰运行时，默认拒绝；明知故犯加 --local。正式做法是服务令牌走 REST）
  handoff get <交接编号>
  handoff list [--work-item <工作项>] [--state <状态>] [--active]
  handoff move <交接编号> <状态> --reason <理由> [--ref <文件引用>]... --by <人>   人推进一个交接（取消、关闭、改派等）
  route <文件引用>                                                   问规则表这个文件之后交给谁（只看，不创建交接）
  audit [--tail n]                                                   看审计日志
`

/** 上层（业务）可以挂自己的命令、参数和配置读法，核心的命令行不用知道。 */
export interface CommandContext {
  values: Record<string, string | boolean | Array<string | boolean> | undefined>
  /** 命令名之后的位置参数（第一个是子命令）。 */
  args: string[]
  c: Collab
  ctx: Ctx
  by: string
  io: CliIo
  json: (value: unknown) => void
  need: (value: string | undefined, name: string) => string
}

export interface CliExtension {
  /** 追加到帮助末尾的用法说明。 */
  usage?: string
  /** 整段替换帮助文字（给想用自己标题的上层）。 */
  usageText?: string
  /** 额外的命令行参数声明（node:util parseArgs 的格式）。 */
  options?: ParseArgsOptionsConfig
  /** 额外的命令：命令名 → 处理函数，返回退出码。 */
  commands?: Record<string, (x: CommandContext) => Promise<number>>
  /** 换一种读配置的办法（例如补默认值、把额外的参数映射成设置）。 */
  loadConfig?: (base: LoadConfigOptions, values: CommandContext['values']) => CollabConfig
}

/** 返回进程退出码：0 成功，1 业务失败（被拒绝等），2 用法错误。 */
export async function runCli(argv: string[], io: CliIo, preset?: { config?: CollabConfig; env?: NodeJS.ProcessEnv }, ext: CliExtension = {}): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      config: { type: 'string' },
      root: { type: 'string' },
      by: { type: 'string' },
      project: { type: 'string' },
      'work-item': { type: 'string' },
      type: { type: 'string' },
      file: { type: 'string' },
      link: { type: 'string' },
      title: { type: 'string' },
      summary: { type: 'string' },
      format: { type: 'string' },
      round: { type: 'string' },
      'mr-repo': { type: 'string' },
      repo: { type: 'string' },
      'mr-id': { type: 'string' },
      'mr-sha': { type: 'string' },
      status: { type: 'string' },
      state: { type: 'string' },
      active: { type: 'boolean' },
      local: { type: 'boolean' },
      latest: { type: 'boolean' },
      'latest-confirmed': { type: 'boolean' },
      tail: { type: 'string' },
      reason: { type: 'string' },
      ref: { type: 'string', multiple: true },
      help: { type: 'boolean', short: 'h' },
      ...ext.options
    }
  })
  const [cmd, sub, ...rest] = positionals
  if (values.help || !cmd) {
    io.out(ext.usageText ?? USAGE + (ext.usage ?? ''))
    return cmd || values.help ? 0 : 2
  }

  try {
    const env = preset?.env ?? process.env
    const base: LoadConfigOptions = { ...(values.config ? { configPath: values.config } : {}), env, overrides: values.root ? { root: values.root } : {} }
    const config = preset?.config ?? (ext.loadConfig ?? loadConfig)(base, values as CommandContext['values'])
    const c = createCollab(config)
    const by = values.by ?? env.MOTHERSHIP_USER ?? userInfo().username
    if (!SAFE_ID.test(by)) throw new CollabError('BAD_ID', `--by 不合法：${by}`)
    const ctx: Ctx = { actor: { kind: 'person', id: by } }
    const json = (v: unknown) => io.out(JSON.stringify(v, null, 2))
    const need = (value: string | undefined, name: string): string => {
      if (!value) throw new CollabError('USAGE', `缺少参数 ${name}`)
      return value
    }

    if (cmd === 'artifact') {
      if (sub === 'put') {
        const type = ArtifactTypeSchema.parse(need(values.type, '--type'))
        if (!values.file === !values.link) throw new CollabError('USAGE', '内容二选一：--file（内联）或 --link（链接）')
        const content = values.file ? (values.file === '-' ? readFileSync(0, 'utf8') : readFileSync(values.file, 'utf8')) : undefined
        const ref = values['mr-id'] ? { repo: need(values['mr-repo'], '--mr-repo'), mrId: values['mr-id'], sourceSha: need(values['mr-sha'], '--mr-sha') } : undefined
        relayBypass(c, values, type, ref?.repo ?? values.repo)
        const m = await c.store.put(ctx, {
          project: need(values.project, '--project'),
          workItem: need(values['work-item'], '--work-item'),
          type,
          ...(content !== undefined ? { content } : {}),
          ...(values.link ? { link: { url: values.link, ...(values.title ? { title: values.title } : {}) } } : {}),
          ...(values.summary ? { summary: values.summary } : {}),
          ...(values.format ? { format: values.format as 'md' | 'json' } : {}),
          ...(values.round ? { round: Number(values.round) } : {}),
          ...(ref ? { ref } : {}),
          ...(values.repo ? { repo: values.repo } : {})
        })
        // 接力仓库：人在命令行写的 mr / review 也交给接力引擎（命令行里没有后台收件箱，通知只写审计）
        const route = await routeAfterPut(c, ctx, m, { legacy: false })
        json({ ref: formatRef(m.workItem, m.type, m.version), manifest: m, ...(route ? { route } : {}) })
        return 0
      }
      if (sub === 'get') {
        const target = need(rest[0], '<引用|工作项/类型>')
        const parsed = tryParseRef(target)
        if (parsed) json(await readArtifact(c, ctx, parsed.workItem, parsed.type, { version: parsed.version }, values.project))
        else {
          const [workItem, type] = target.split('/')
          json(await readArtifact(c, ctx, need(workItem, '工作项'), ArtifactTypeSchema.parse(type), values.latest ? { latest: true } : { latestConfirmed: true }, values.project))
        }
        return 0
      }
      if (sub === 'list') {
        const list = await listArtifacts(c, ctx, {
          ...(values.project ? { project: values.project } : {}),
          ...(values['work-item'] ? { workItem: values['work-item'] } : {}),
          ...(values.type ? { type: ArtifactTypeSchema.parse(values.type) } : {}),
          ...(values.status ? { status: ArtifactStatusSchema.parse(values.status) } : {})
        })
        json(list.map(m => ({ ref: formatRef(m.workItem, m.type, m.version), status: m.status, round: m.round, author: `${m.author.kind}:${m.author.id}`, confirmedBy: m.confirmedBy })))
        return 0
      }
      if (sub === 'confirm') {
        if (!values.by) throw new CollabError('USAGE', '确认必须用 --by 写明是谁确认的')
        const refText = need(rest[0], '<引用>')
        parseRef(refText)
        const target = await c.store.findByRef(refText)
        if (target) relayBypass(c, values, target.type === 'requirement' || target.type === 'design' || target.type === 'plan' ? '确认这份文件' : target.type, target.repo ?? target.ref?.repo)
        const { manifest: m, route } = await confirmAndRoute(c, ctx, refText)
        json({ ref: refText, status: m.status, confirmedBy: m.confirmedBy, ...(route ? { route } : {}) })
        return 0
      }
    }

    if (cmd === 'handoff') {
      if (sub === 'get') {
        json(await c.handoffs.get(need(rest[0], '<交接编号>')))
        return 0
      }
      if (sub === 'move') {
        if (!values.by) throw new CollabError('USAGE', '推进交接必须用 --by 写明是谁')
        const h = await c.handoffs.transition(ctx, need(rest[0], '<交接编号>'), HandoffStateSchema.parse(need(rest[1], '<状态>')), need(values.reason, '--reason'), values.ref ?? [])
        // 取消占着测试环境的接力交接：放环境锁、拉起排队的。命令行没有母舰的后台设置，只在本配置文件里启用了这个仓库时才动手；
        // 其余情况留给母舰的维护扫描补上（它按后台设置判断，不会误取消排队的）
        if (h.state === 'cancelled' && h.relay && c.config.relay.repos[h.relay.repo]?.enabled) await relayAfterCancel(c, ctx, h)
        json({ id: h.id, state: h.state, assignee: h.assignee })
        return 0
      }
      if (sub === 'list') {
        json(
          await c.handoffs.list({
            ...(values['work-item'] ? { workItem: values['work-item'] } : {}),
            ...(values.state ? { state: HandoffStateSchema.parse(values.state) } : {}),
            ...(values.active ? { active: true } : {})
          })
        )
        return 0
      }
    }

    if (cmd === 'route') {
      json((await c.handoffs.decide(ctx, need(sub, '<文件引用>'), 'instant')).decision)
      return 0
    }

    const extra = ext.commands?.[cmd]
    if (extra) return await extra({ values: values as CommandContext['values'], args: [sub, ...rest].filter((x): x is string => x !== undefined), c, ctx, by, io, json, need })

    if (cmd === 'audit') {
      const entries = await c.audit.read()
      const n = values.tail ? Number(values.tail) : entries.length
      for (const e of entries.slice(-n)) io.out(JSON.stringify(e))
      return 0
    }

    io.err(`未知命令：${[cmd, sub].filter(Boolean).join(' ')}\n\n${ext.usageText ?? USAGE + (ext.usage ?? '')}`)
    return 2
  } catch (error) {
    const e = error as Error & { code?: string }
    io.err(`错误${e.code ? `（${e.code}）` : ''}：${e.message}`)
    return e.code === 'USAGE' ? 2 : 1
  }
}

/** 接在终端上的输入输出（二次确认从标准输入读一行）。 */
export function terminalIo(): CliIo {
  return {
    out: line => console.log(line),
    err: line => console.error(line),
    ask: async prompt => {
      const r = createInterface({ input: process.stdin, output: process.stdout })
      try {
        const answer = await r.question(prompt)
        if (!process.stdin.isTTY) console.log(answer) // 管道输入不会回显，补一行，输出才不会粘在一起
        return answer
      } finally {
        r.close()
      }
    }
  }
}

if (isMain(import.meta.url)) {
  runCli(process.argv.slice(2), terminalIo()).then(code => process.exit(code))
}
