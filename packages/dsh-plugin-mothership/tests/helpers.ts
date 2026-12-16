import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startBinding } from '../src/binding.ts'
import type { Binding } from '../src/binding.ts'
import { DEFAULT_SETTINGS } from '../src/config.ts'
import type { Settings } from '../src/config.ts'
import { DsBotClient } from '../src/dsbot.ts'
import type { DiagSource } from '../src/diagnostics.ts'
import { MothershipClient } from '../src/mothership.ts'
import { PluginStore } from '../src/store.ts'
import type { Credentials } from '../src/types.ts'
import { startFakeDsBot } from './fake-dsbot.ts'
import type { FakeDsBot } from './fake-dsbot.ts'
import { startFakeMothership } from './fake-mothership.ts'
import type { FakeMothership } from './fake-mothership.ts'

export const tmp = (): string => mkdtempSync(join(tmpdir(), 'dshplug-'))

export async function waitFor(fn: () => boolean | Promise<boolean>, what = '条件', ms = 5000): Promise<void> {
  const t0 = Date.now()
  for (;;) {
    if (await fn()) return
    if (Date.now() - t0 > ms) throw new Error(`等不到：${what}（${ms} ms）`)
    await new Promise(resolve => setTimeout(resolve, 15))
  }
}

export const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

/** DS Bot 数据目录的最小 state.json（setup、status、Secret 作用域会读它）。 */
export function makeDsState(dsHome: string, bots: Array<{ id: string; name: string; role?: string; isMain?: boolean }>): void {
  mkdirSync(dsHome, { recursive: true })
  writeFileSync(join(dsHome, 'state.json'), JSON.stringify({ version: 1, mainBotIds: bots.filter(b => b.isMain).map(b => b.id), bots: Object.fromEntries(bots.map(b => [b.id, { ...b, capabilities: [] }])), capabilities: { items: {} }, revision: 1 }), { mode: 0o644 })
}

/** 测试用的快节奏设置：周期任务默认不自己跑（间隔很大），由测试调 tick() 或靠 ready 事件触发。 */
export const fastSettings = (over: { [K in keyof Settings]?: Settings[K] extends object ? Partial<Settings[K]> : Settings[K] } = {}): Settings => ({
  ...DEFAULT_SETTINGS,
  wake: { ...DEFAULT_SETTINGS.wake, coalesceMs: 20, maxPerMinute: 100, waitSeconds: 0, rewakeCooldownMs: 0, ...over.wake },
  memory: { ...DEFAULT_SETTINGS.memory, intervalMs: 3_600_000, teamPullIntervalMs: 3_600_000, ...over.memory },
  token: { ...DEFAULT_SETTINGS.token, checkIntervalMs: 3_600_000, ...over.token },
  janitor: { ...DEFAULT_SETTINGS.janitor, intervalMs: 3_600_000, ...over.janitor },
  health: { ...DEFAULT_SETTINGS.health, intervalMs: 3_600_000, ...over.health },
  push: { backoffInitialMs: 20, backoffMaxMs: 100, leaseHeldWaitMs: 60, ...over.push },
  profile: { intervalMs: 3_600_000, ...over.profile },
  promptLog: { ...DEFAULT_SETTINGS.promptLog, intervalMs: 3_600_000, ...over.promptLog },
  dsApi: { retryInitialMs: 20, retryMaxMs: 50, waitMs: 3000, ...over.dsApi },
  diagnostics: { ...DEFAULT_SETTINGS.diagnostics, ...over.diagnostics },
  credentialPollMs: over.credentialPollMs ?? 40,
  mirrorCheckMs: over.mirrorCheckMs ?? 3_600_000,
  mirrorRetryMs: over.mirrorRetryMs ?? 40
})

export interface Env {
  dir: string
  stateDir: string
  dsHome: string
  /** DS Bot 的对话记录目录（会话日志读它）。 */
  sessionsDir: string
  ms: FakeMothership
  ds: FakeDsBot
  store: PluginStore
  mothership: MothershipClient
  dsClient: DsBotClient
  creds: Credentials
  logs: Array<Record<string, unknown>>
  binding?: Binding
  start: (o?: { settings?: Settings; teamCarrier?: boolean; dsBot?: DsBotClient; /** 绑定里的本机 bot（缺省 = 名字 BOT.local）；「接入母舰」页接入的绑定存的是 bot id。 */ localBotId?: string; /** 诊断：日志经它旁听，绑定用它上传。 */ diagnostics?: DiagSource }) => Binding
  close: () => Promise<void>
}

export const BOT = { local: '审核员', localId: 'bot-1', role: '审查 MR 的本机 bot', mother: 'review-alice', secret: 'MOTHERSHIP_TOKEN_REVIEW_ALICE', capability: 'mothership' }

/** 起一个假母舰 + 假 DS Bot + 已登录的凭据；start() 才真正启动绑定。 */
export async function makeEnv(o: { ttlMs?: number | null; settings?: Settings; login?: boolean; extraBots?: Array<{ id: string; name: string; role?: string; isMain?: boolean }>; /** 假 DS Bot 自报的版本（会话日志只在验证过的版本上开）。 */ dsVersion?: string } = {}): Promise<Env> {
  const dir = tmp()
  const stateDir = join(dir, 'plugin')
  const dsHome = join(dir, 'dsbot-home')
  const sessionsDir = join(dir, 'sessions')
  const bots = [{ id: BOT.localId, name: BOT.local, role: BOT.role }, ...(o.extraBots ?? [])]
  makeDsState(dsHome, bots)
  const ms = await startFakeMothership()
  const ds = await startFakeDsBot({ home: dsHome, bots, sessionsDir, ...(o.dsVersion ? { version: o.dsVersion } : {}) })
  const store = new PluginStore(stateDir)
  const token = ms.issue(BOT.mother, { owner: 'alice', ttlMs: o.ttlMs === undefined ? 30 * 86_400_000 : o.ttlMs })
  const now = Date.now()
  const creds: Credentials = {
    version: 1,
    localBotId: BOT.local,
    motherBotId: BOT.mother,
    owner: 'alice',
    role: 'review',
    trust: 'local',
    mothershipUrl: ms.url,
    token,
    issuedAt: new Date(now).toISOString(),
    expiresAt: o.ttlMs === null ? null : new Date(now + (o.ttlMs ?? 30 * 86_400_000)).toISOString(),
    instance: 'inst-test',
    instancePid: 0
  }
  if (o.login !== false) store.saveCredentials(creds)
  const logs: Array<Record<string, unknown>> = []
  const mothership = new MothershipClient({ url: ms.url })
  const dsClient = new DsBotClient({ apiUrl: ds.url, apiToken: () => ds.token })
  const env: Env = {
    dir,
    stateDir,
    dsHome,
    sessionsDir,
    ms,
    ds,
    store,
    mothership,
    dsClient,
    creds,
    logs,
    start: opts => {
      env.binding = startBinding({
        binding: { localBotId: opts?.localBotId ?? BOT.local, motherBotId: BOT.mother, tokenSecret: BOT.secret, capability: BOT.capability },
        mothershipUrl: ms.url,
        store,
        mothership,
        dsBot: opts?.dsBot ?? dsClient,
        dsHome,
        sessionsDir,
        settings: opts?.settings ?? o.settings ?? fastSettings(),
        teamCarrier: opts?.teamCarrier ?? true,
        log: opts?.diagnostics ? opts.diagnostics.tee(e => logs.push(e)) : e => logs.push(e),
        ...(opts?.diagnostics ? { diagnostics: opts.diagnostics } : {})
      })
      return env.binding
    },
    close: async () => {
      await env.binding?.stop()
      await ms.close()
      await ds.close()
    }
  }
  return env
}
