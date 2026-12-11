import { MothershipClient } from '../client.ts'
import { readCredentials, writeCredentials } from '../credentials.ts'
import { createLog } from '../home.ts'
import { listBackupFiles, restoreMemory } from './backup.ts'
import { defaultMemoryConfig } from './config.ts'
import type { MemoryConfig } from './config.ts'
import { proposeTeamMemoryText } from './propose.ts'
import { normalizeScope } from './scope.ts'
import { readMemoryState, updateMemoryState } from './state.ts'
import { pullTeamMemory, readLocalEntries, refreshProposals } from './team.ts'
import { cliName, identity } from '../identity.ts'

/** `mothership-cc memory …` 子命令。总控把 registerMemoryCommands（或直接 runMemoryCommand）接到 C1 的 cli.ts。 */

export interface MemoryCliIo {
  out: (line: string) => void
  err: (line: string) => void
}

/** 接到命令行程序上用的最小接口（C1 的 cli.ts 是自己写的解析，没有第三方框架，所以这里只要求一个 command 方法）。 */
export interface CommandProgram {
  command(name: string, run: (args: string[], io: MemoryCliIo) => Promise<number>, description?: string): void
}

export interface MemoryCliDeps {
  client?: MothershipClient
  config?: MemoryConfig
}

export const memoryHelp = (): string => `用法：${cliName()} memory <子命令>
  add <内容> [--topic <主题>] [--repo a,b] [--tag backend,web] [--role dev]
                                把一条团队规则提交给母舰（人写的，直接生效）。--repo / --tag / --role 限定适用范围（同类取「或」，类之间取「并且」；都不写 = 全队）。斜杠命令 /mothership:remember 就是调它。
  backup on|off|status          个人记忆备份（默认关）。开了以后会把 ${identity().product} 的记忆文件脱敏后备份到母舰，只有你自己能取回。
  restore                       从母舰取回个人记忆备份：只写空位置；已有同名文件就另存 .restored.md，不覆盖。
  sync                          马上同步一次团队记忆（拉新条目、更新提议结果）。
  status                        看团队记忆和备份的状态。
`

function parseArgs(args: string[]): { rest: string[]; flags: Map<string, string | true> } {
  const flags = new Map<string, string | true>()
  const rest: string[] = []
  let literal = false
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i]!
    if (literal) rest.push(a)
    else if (a === '--') literal = true
    else if (a.startsWith('--')) {
      const eq = a.indexOf('=')
      if (eq > 0) flags.set(a.slice(2, eq), a.slice(eq + 1))
      else if (args[i + 1] !== undefined && !args[i + 1]!.startsWith('--')) flags.set(a.slice(2), args[++i]!)
      else flags.set(a.slice(2), true)
    } else rest.push(a)
  }
  return { rest, flags }
}

function makeClient(): MothershipClient | null {
  const credentials = readCredentials()
  if (!credentials) return null
  return new MothershipClient({ credentials, onTokenRefreshed: writeCredentials, reloadCredentials: readCredentials })
}

export async function runMemoryCommand(args: string[], io: MemoryCliIo, deps: MemoryCliDeps = {}): Promise<number> {
  const config = deps.config ?? defaultMemoryConfig()
  const { rest, flags } = parseArgs(args)
  const sub = rest.shift()
  const log = createLog('memory-cli')
  const needClient = (): MothershipClient | null => {
    const c = deps.client ?? makeClient()
    if (!c) io.err(`还没登录母舰：先运行 ${cliName()} login`)
    return c
  }
  try {
    if (!sub || sub === 'help') {
      io.out(memoryHelp())
      return 0
    }
    if (sub === 'add') {
      const client = needClient()
      if (!client) return 1
      const topic = typeof flags.get('topic') === 'string' ? (flags.get('topic') as string) : undefined
      const list = (name: string): string[] | undefined => {
        const v = flags.get(name)
        return typeof v === 'string' ? v.split(/[,，\s]+/).filter(Boolean) : undefined
      }
      const scope = normalizeScope({ repos: list('repo'), tags: list('tag'), roles: list('role') })
      const r = await proposeTeamMemoryText({ client, config, text: rest.join(' '), topic, scope, source: 'person', log })
      ;(r.ok ? io.out : io.err)(r.message)
      return r.ok ? 0 : 1
    }
    if (sub === 'backup') {
      const mode = rest[0]
      if (mode === 'on') {
        await updateMemoryState(s => {
          s.backup = true
        })
        const files = listBackupFiles(config.backupSources())
        io.out(`个人记忆备份已开启。\n- 备份的文件：${config.backupSources().map(s => s.label).join('、')}（现在找到 ${files.length} 个）\n- 上传前先在本机脱敏（密钥、身份证号、手机号、银行卡号会换成 [已隐藏]）；单个文件最大 ${Math.floor(config.maxFileBytes / 1024)} KB，超了的会跳过。\n- 只有你自己的这个 bot 能取回。关掉：${cliName()} memory backup off`)
        return 0
      }
      if (mode === 'off') {
        await updateMemoryState(s => {
          s.backup = false
        })
        io.out('个人记忆备份已关闭（母舰上已有的备份不会被删除）。')
        return 0
      }
      if (mode === 'status' || mode === undefined) {
        const st = readMemoryState()
        io.out(`个人记忆备份：${st.backup ? '开' : '关'}（默认关）；备份清单：${config.backupSources().map(s => s.label).join('、')}`)
        return 0
      }
      io.err(`用法：${cliName()} memory backup on|off|status`)
      return 1
    }
    if (sub === 'restore') {
      const client = needClient()
      if (!client) return 1
      const r = await restoreMemory({ client, config, log })
      io.out(`恢复完成：写回原位置 ${r.restored.length} 个；原位置已有不同文件、另存成 .restored 的 ${r.savedAsCopy.length} 个；内容一样不用写的 ${r.same.length} 个；不在本机清单里、跳过的 ${r.skipped.length} 个。`)
      for (const f of r.savedAsCopy) io.out(`  另存：${f}`)
      return 0
    }
    if (sub === 'sync') {
      const client = needClient()
      if (!client) return 1
      const r = await pullTeamMemory({ client, config, log })
      await refreshProposals({ client, config, log })
      io.out(`团队记忆已同步：新写 ${r.applied} 条，删除 ${r.removed} 条（游标 ${r.cursor}）。目录：${config.home()}/team-memory/`)
      return 0
    }
    if (sub === 'status') {
      const st = readMemoryState()
      const props = Object.values(st.proposals)
      io.out(`团队记忆：本机 ${readLocalEntries(config.home()).length} 条（游标 ${st.cursor}）；本机提议 ${props.length} 条（待批准 ${props.filter(p => p.status === 'pending').length}、已拒绝 ${props.filter(p => p.status === 'rejected').length}）\n个人记忆备份：${st.backup ? '开' : '关'}`)
      return 0
    }
    io.err(`不认识的子命令：memory ${sub}\n${memoryHelp()}`)
    return 1
  } catch (error) {
    io.err(`出错了：${error instanceof Error ? error.message : String(error)}`)
    return 1
  }
}

export function registerMemoryCommands(program: CommandProgram): void {
  program.command('memory', (args, io) => runMemoryCommand(args, io), '团队记忆和个人记忆备份')
}
