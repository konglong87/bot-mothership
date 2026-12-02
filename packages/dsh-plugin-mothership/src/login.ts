import type { MothershipClient } from './mothership.ts'
import { newInstance } from './store.ts'
import type { PluginStore } from './store.ts'
import type { Credentials, MemberProfile } from './types.ts'

/**
 * 设备码登录：插件打印一个短码，管理员在母舰命令行批准（device approve <短码> --bot … --owner … --role …），
 * 插件轮询拿到令牌。令牌只返回这一次，直接写进插件的凭据文件（0600）——不经过人的手，也不打印。
 */

export class LoginError extends Error {
  readonly reason: 'denied' | 'expired' | 'aborted'
  constructor(reason: 'denied' | 'expired' | 'aborted', message: string) {
    super(message)
    this.name = 'LoginError'
    this.reason = reason
  }
}

export interface LoginOptions {
  mothership: MothershipClient
  store: PluginStore
  localBotId: string
  /** 发给母舰的「本机 bot 标识」：母舰只收 [A-Za-z0-9._-]{1,64}，本机 bot 名字是中文时调用方换成 DS Bot 里的 bot id；默认就是 localBotId。 */
  remoteLocalId?: string
  displayName: string
  wantBotId?: string
  /** 名录里的「说明」。 */
  description?: string
  /** 名录资料（名字、头像、简介、想要的角色）：和 displayName / description 一起发给母舰，老母舰不认 profile 会忽略。 */
  profile?: MemberProfile
  client: { name: string; version: string }
  print: (line: string) => void
  /** 测试里换成立刻返回的。 */
  sleep?: (ms: number) => Promise<void>
  now?: () => number
  signal?: AbortSignal
}

export async function deviceLogin(o: LoginOptions): Promise<Credentials> {
  const now = o.now ?? Date.now
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)))
  const start = await o.mothership.deviceStart({ client: o.client, localBotId: o.remoteLocalId ?? o.localBotId, displayName: o.displayName, ...(o.wantBotId ? { wantBotId: o.wantBotId } : {}), ...(o.description ? { description: o.description } : {}), ...(o.profile ? { profile: o.profile } : {}) })
  o.print(`登录码：${start.userCode}（${Math.round(start.expiresIn / 60)} 分钟内有效）`)
  o.print('请让母舰管理员在母舰所在的机器上批准：')
  o.print(`  device approve ${start.userCode} --bot ${o.wantBotId ?? '<母舰 bot id>'} --owner <主人> --role <角色>`)
  o.print('等待批准……（Ctrl-C 取消）')
  const deadline = now() + start.expiresIn * 1000 + 5000
  for (;;) {
    if (o.signal?.aborted) throw new LoginError('aborted', '已取消')
    if (now() > deadline) throw new LoginError('expired', '登录码已过期，重新运行 login 拿一个新的')
    await sleep(Math.max(start.interval, 1) * 1000)
    const r = await o.mothership.deviceToken(start.deviceCode)
    if (r.kind === 'pending') continue
    if (r.kind === 'rate-limited') {
      await sleep(Math.max(r.retryAfterMs ?? 0, start.interval * 2000)) // 被限速：多等一会儿再轮询，不要越催越被限
      continue
    }
    if (r.kind === 'denied') throw new LoginError('denied', '管理员拒绝了这次登录')
    if (r.kind === 'expired') throw new LoginError('expired', '登录码已过期，或者令牌已经被领走过（令牌只返回一次，领走后没存好就只能重来）：重新运行 login 拿一个新的')
    const issuedAt = new Date(now()).toISOString()
    const cred: Credentials = {
      version: 1,
      localBotId: o.localBotId,
      motherBotId: r.botId,
      owner: r.owner,
      role: r.role,
      trust: r.trust,
      mothershipUrl: o.mothership.url,
      token: r.token,
      issuedAt,
      expiresAt: r.expiresAt,
      instance: newInstance(),
      instancePid: 0
    }
    o.store.saveCredentials(cred)
    return cred
  }
}
