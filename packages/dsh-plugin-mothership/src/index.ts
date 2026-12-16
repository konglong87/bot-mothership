import { appendFileSync, chmodSync, mkdirSync, renameSync, statSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { dirname } from 'node:path'
import { startBinding } from './binding.ts'
import type { Binding, BindingStatus } from './binding.ts'
import { expandHome, parseConfig } from './config.ts'
import type { ResolvedConfig } from './config.ts'
import { createApprovalWatcher } from './approval.ts'
import { DiagSource, WARN } from './diagnostics.ts'
import { startAutoJoin } from './auto-join.ts'
import { applyPendingCapability, createConnector, reconcileAtStart } from './connect.ts'
import { readPreset } from './preset.ts'
import { connectHostGate } from './hostgate.ts'
import { PANEL_PREFIX, PANEL_ROUTES, PanelHost, fetchPublicInfo, panelRouteHandler } from './panel.ts'
import type { PanelSource } from './panel.ts'
import { ROUTES, ROUTE_PREFIX, routeHandler } from './web.ts'
import { DsBotClient } from './dsbot.ts'
import { MothershipClient } from './mothership.ts'
import { PluginStore } from './store.ts'
import { sessionOwner } from './dsfiles.ts'
import { createSessionMcp } from './session-mcp.ts'
import type { SessionIdentity } from './session-mcp.ts'
import { teamPromptListener } from './team-prompt.ts'
import type { Log } from './types.ts'

/**
 * DSH 母舰插件（cordis 插件）：跟着 DSH 一起启停。profile 的 cordis.patch.yml 里在 `- insert:` 下加一行（见 cordis.patch.yml 和 README）。
 * 每个绑定一个常驻运行器：推送长连接（占租约）→ 唤醒 / 通知；令牌续期；个人记忆备份；团队记忆双向同步。
 */

export const name = 'bot-team-dsh-mothership'

export interface Runtime {
  bindings: Binding[]
  status: () => BindingStatus[]
  stop: () => Promise<void>
}

export function startRuntime(cfg: ResolvedConfig, opts: { log: Log; fetch?: typeof fetch; now?: () => number; onView?: (event: { id?: unknown; rev?: unknown }) => void; diagnostics?: DiagSource }): Runtime {
  const store = new PluginStore(cfg.stateDir, opts.now ? () => new Date(opts.now!()) : undefined)
  const mothership = new MothershipClient({ url: cfg.mothershipUrl, ...(opts.fetch ? { fetch: opts.fetch } : {}) })
  const dsBot = new DsBotClient({ apiUrl: cfg.dsBot.apiUrlNow, apiToken: cfg.dsBot.apiToken, ...(opts.fetch ? { fetch: opts.fetch } : {}) })
  const bindings = cfg.bindings.map(binding =>
    startBinding({ binding, mothershipUrl: cfg.mothershipUrl, store, mothership, dsBot, dsHome: cfg.dsHome, ...(cfg.settings.promptLog.sessionsDir ? { sessionsDir: expandHome(cfg.settings.promptLog.sessionsDir) } : {}), settings: cfg.settings, teamCarrier: binding.localBotId === cfg.teamBinding, branding: cfg.branding, log: opts.log, ...(opts.now ? { now: opts.now } : {}), ...(opts.onView ? { onView: opts.onView } : {}), ...(opts.diagnostics ? { diagnostics: opts.diagnostics } : {}) })
  )
  return {
    bindings,
    status: () => bindings.map(b => b.status()),
    stop: async () => {
      await Promise.allSettled(bindings.map(b => b.stop()))
    }
  }
}

interface WebServerLike {
  register: (route: { kind: 'exact'; path: string; handler: (req: IncomingMessage, res: ServerResponse) => void }) => () => void
}

interface CordisContext {
  effect?: (fn: () => () => void, label?: string) => unknown
  logger?: (name: string) => Record<string, ((line: string) => void) | undefined>
  /** Cordis 的可选依赖：webServer 在（网页版 / 桌面版）就回调，不在（无界面的 profile）就什么也不做。 */
  inject?: (deps: string[], callback: (ctx: CordisContext) => void | (() => void)) => unknown
  get?: (name: string) => unknown
  webServer?: WebServerLike
  /** cordis 的事件监听（system-prompt/assemble 用它给会话的系统提示加一段团队协作说明）。 */
  on?: (event: string, listener: (...args: never[]) => unknown) => () => void
}

const LOG_MAX_BYTES = 2 * 1024 * 1024

/** 日志同时写 DSH 的 logger（有的话）和插件自己的文件（JSON 行，带时间；超过 2 MB 轮转成 .1）。日志里不会有令牌：各处只记 id、状态码、计数。 */
export function makeLog(ctx: CordisContext, logFile: string | null = null): Log {
  const logger = typeof ctx.logger === 'function' ? ctx.logger('mothership') : undefined
  if (logFile) mkdirSync(dirname(logFile), { recursive: true, mode: 0o700 })
  return entry => {
    const line = JSON.stringify(entry)
    const level = WARN.test(String(entry.ev)) || entry.ok === false ? 'warn' : 'info'
    const write = logger?.[level]
    if (write) write.call(logger, line)
    else if (!logFile) console.log(`${new Date().toISOString()} [mothership] ${line}`)
    if (logFile) {
      try {
        if ((statSync(logFile, { throwIfNoEntry: false })?.size ?? 0) > LOG_MAX_BYTES) renameSync(logFile, `${logFile}.1`)
        appendFileSync(logFile, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`, { mode: 0o600 })
        chmodSync(logFile, 0o600)
      } catch {
        /* 日志写不了不影响工作 */
      }
    }
  }
}

/**
 * 实际要用的配置：配置文件（cordis.patch.yml）里写的绑定，加上「接入母舰」页面 / 命令行 login 存下的接入结果（<stateDir>/connections/，每个 bot 一个）。
 * 同一个本机 bot 两边都有，以配置文件为准；运行时只连一个母舰：配置里写了地址就用它，没写就用第一个接入的（地址不同的记录不连）。都没有 = undefined（待接入）。
 */
export function effectiveConfig(cfg: ResolvedConfig, store: PluginStore): ResolvedConfig | undefined {
  const stored = store.listConnections()
  const url = cfg.configured ? cfg.mothershipUrl : stored[0]?.mothershipUrl
  if (!url) return undefined
  const extra = stored.filter(c => c.mothershipUrl === url && !cfg.bindings.some(b => b.localBotId === c.localBotId)).map(c => ({ localBotId: c.localBotId, motherBotId: c.motherBotId, tokenSecret: c.tokenSecret, capability: c.capability }))
  const bindings = [...cfg.bindings, ...extra]
  if (bindings.length === 0) return undefined
  return { ...cfg, mothershipUrl: url, bindings, teamBinding: cfg.configured ? cfg.teamBinding : bindings[0]!.localBotId }
}

export function apply(ctx: CordisContext, rawConfig: unknown): void {
  const cfg = parseConfig(rawConfig ?? {}, process.env) // 配置有误直接抛错：插件激活失败，DSH 会显示原因
  // 诊断：日志经 DiagSource 旁听（原来的日志照写），warn / error 事件由各绑定上传给母舰（见 diagnostics.ts）
  const diagnostics = new DiagSource({ logFile: cfg.logFile })
  const log = diagnostics.tee(makeLog(ctx, cfg.logFile))
  const store = new PluginStore(cfg.stateDir)
  // 趁 DS Bot 还没读它的文件（它启动后才拿 state.lock）：断开的清理；已接入的自愈（Secret、能力、本机 API 令牌缺了就补，卸载重装后自动恢复）；再补上页面记下的待挂能力
  reconcileAtStart({ cfg, store, log })
  applyPendingCapability({ store, dsHome: cfg.dsHome, log })

  let runtime: Runtime | undefined
  // 母舰公开信息（features、团队名）：两处要用，15 秒内只问一次（点面板刷新 = fresh，马上重问）
  let infoCache: { at: number; url: string; value: Promise<Awaited<ReturnType<typeof fetchPublicInfo>>> } | undefined
  const publicInfo = async (fresh = false): ReturnType<typeof fetchPublicInfo> => {
    const url = effectiveConfig(cfg, store)?.mothershipUrl
    if (!url) return { features: [] }
    if (fresh || !infoCache || infoCache.url !== url || Date.now() - infoCache.at > 15_000) infoCache = { at: Date.now(), url, value: fetchPublicInfo(url) }
    return infoCache.value
  }
  /** 右侧栏「母舰」标签页的 Host 一半（panel.ts）：用在线的第一个绑定的令牌去问母舰。 */
  const panelHost = new PanelHost({
    source: (): PanelSource | undefined => {
      const b = runtime?.bindings.find(x => x.panel.online()) ?? runtime?.bindings[0]
      if (!b) return undefined
      const st = b.status()
      return { localBotId: st.localBotId, motherBotId: st.motherBotId, online: b.panel.online(), api: b.panel.api }
    },
    features: async () => (await publicInfo()).features,
    brandName: async fresh => {
      const info = await publicInfo(fresh)
      return { ...(info.name ? { name: info.name } : {}), ...(info.failure ? { failure: info.failure } : {}) }
    },
    log
  })
  diagnostics.brand = () => panelHost.brandStatus()
  let stopping: Promise<void> = Promise.resolve()
  const launch = () => {
    const eff = effectiveConfig(cfg, store)
    if (!eff) {
      log({ ev: 'plugin.waiting', why: '还没接入：等成员在「接入母舰」页面里接入（或在配置里写 mothershipUrl 和 bindings）', stateDir: cfg.stateDir })
      return
    }
    runtime = startRuntime(eff, { log, onView: e => panelHost.onView(e), diagnostics })
    log({ ev: 'plugin.start', mothership: eff.mothershipUrl, bindings: eff.bindings.map(b => `${b.localBotId}→${b.motherBotId}`), stateDir: eff.stateDir })
  }
  const shutdown = (): Promise<void> => {
    const old = runtime
    runtime = undefined
    if (old) stopping = stopping.then(() => old.stop())
    return stopping
  }
  /** 页面接入成功后：停掉旧的、按新的接入结果起新的（不用重启 DSH）。 */
  const reload = () => {
    void shutdown().then(() => {
      if (!stoppedAll) launch()
    })
  }
  let stoppedAll = false

  // 普通会话（DSH Agent 名下）直接用母舰：身份 = 这台电脑上接入的 bot（能力名 mothership 的优先）；开关在「接入」页，默认开（见 session-mcp.ts）
  const sessionIdentity = (): SessionIdentity | undefined => {
    const eff = effectiveConfig(cfg, store)
    if (!eff) return undefined
    const ordered = [...eff.bindings].sort((a, b) => Number(b.capability === 'mothership') - Number(a.capability === 'mothership'))
    for (const b of ordered) {
      const c = store.loadCredentials(b.localBotId)
      if (c?.token && !c.revokedAt && c.mothershipUrl === eff.mothershipUrl) return { url: eff.mothershipUrl, token: c.token, capability: b.capability }
    }
    return undefined
  }
  let mcpClient: Promise<unknown> | undefined
  const loadMcp = (): Promise<unknown> => {
    mcpClient ??= (async () => {
      const loader = ctx.get?.('loader') as { import?: (name: string) => Promise<unknown>; unwrapExports?: (m: unknown) => unknown } | undefined
      if (typeof loader?.import !== 'function') throw new Error('这个 DSH 不能加载 MCP 客户端')
      const m = await loader.import('@deepseek-ai/dsh-mcp-client')
      return loader.unwrapExports?.(m) ?? (m as { default?: unknown } | undefined)?.default ?? m
    })()
    mcpClient.catch(() => {
      mcpClient = undefined // 这次没加载成：下次再试
    })
    return mcpClient
  }
  const sessionMcp = createSessionMcp({ enabled: () => store.loadSessionMcpPref() ?? true, identity: sessionIdentity, owner: id => sessionOwner(cfg.dsHome, id), loadMcp, warm: () => { if ((store.loadSessionMcpPref() ?? true) && sessionIdentity()) void loadMcp().catch(() => {}) }, log })

  let watcher: ReturnType<typeof createApprovalWatcher> | undefined
  const connector = createConnector({ cfg, store, log, reload, runtimeStatus: () => runtime?.status() ?? [], kickApproval: () => watcher?.kick(), preset: readPreset(), sessionMcp })
  const hostGate = connectHostGate(ctx)
  const routes = (webServer: WebServerLike) => {
    const disposers = [
      ...ROUTES.map(r => webServer.register({ kind: 'exact', path: `${ROUTE_PREFIX}/${r}`, handler: routeHandler(r, connector, hostGate.check) })),
      ...PANEL_ROUTES.map(r => webServer.register({ kind: 'exact', path: `${PANEL_PREFIX}/${r}`, handler: panelRouteHandler(r, panelHost, hostGate.check) }))
    ]
    return () => disposers.forEach(d => d())
  }
  if (typeof ctx.inject === 'function') {
    ctx.inject(['webServer'], c => {
      const web = c.webServer
      if (web && typeof c.effect === 'function') c.effect(() => routes(web), 'mothership: connect routes')
    })
  } else if (ctx.webServer && typeof ctx.effect === 'function') {
    const web = ctx.webServer
    ctx.effect(() => routes(web), 'mothership: connect routes')
  }

  // 团队协作说明：接入了母舰就每个会话都加（说明第一句自己交代「没有 bot_directory 就别照做」；见 team-prompt.ts）。监听永远不抛
  const registerTeamPrompt = (c: CordisContext) => {
    if (typeof c.effect !== 'function' || typeof c.on !== 'function') return
    const on = c.on.bind(c)
    c.effect(
      () => on('system-prompt/assemble', teamPromptListener({ enabled: () => effectiveConfig(cfg, store) !== undefined, log }) as never),
      'mothership: team prompt'
    )
  }
  if (typeof ctx.inject === 'function') ctx.inject(['systemPrompt'], c => registerTeamPrompt(c))
  else registerTeamPrompt(ctx)

  // 新会话出现（agent/created）：交给 sessionMcp 在后台判断、挂载；监听本身不抛、不等
  if (typeof ctx.on === 'function' && typeof ctx.effect === 'function') {
    const on = ctx.on.bind(ctx)
    ctx.effect(() => {
      const off = on('agent/created', (payload: unknown) => sessionMcp.onCreated(payload) as never)
      return () => {
        try {
          off()
        } catch {
          /* 已经没了 */
        }
        void sessionMcp.stop()
      }
    }, 'mothership: session mcp')
  }

  const start = () => {
    stoppedAll = false
    launch()
    watcher = createApprovalWatcher({ store, log, complete: (a, r) => connector.completeApproval(a, r) })
    watcher.kick() // 上次关 App 时还在等审核的，接着等
    const autoJoin = startAutoJoin({ connector, log }) // DS Bot 里新建的 bot：每分钟看一眼，替同一个人自动申请加入
    return () => {
      stoppedAll = true
      autoJoin.stop()
      hostGate.dispose()
      void watcher?.stop()
      void shutdown().then(() => log({ ev: 'plugin.stop' }))
    }
  }
  if (typeof ctx.effect === 'function') ctx.effect(start)
  else start()
}
