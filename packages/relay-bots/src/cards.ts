import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import type { ServiceClient } from './client.ts'
import type { DeployCommandConfig, RelayConfig } from './config.ts'
import type { HandoffContext, RoleHandler } from './framework.ts'
import type { Log } from './log.ts'
import { oneLine } from './types.ts'
import { checkCardStatic } from './vendor/delivery-card.ts'
import type { DeliveryCardContent } from './vendor/delivery-card.ts'

/**
 * 仓库交付卡（母舰 0.9.1，方案 docs/plans/delivery-card.md §5）：
 *   CardSource 轮询母舰（ETag，默认 30 秒），拉到的卡存一份在 stateDir/cards.json（0600）；母舰挂了就一直用上一份，重启后从文件恢复。
 *   applyCards 把卡和主机 JSON 合成「生效配置」：有卡用卡，pin 的仓库和没过本机检查的卡退回主机 JSON；主机护栏卡改不掉。
 *   dynamicHandler 每个交接开始时取一份 handler，整个交接都用它；中途换卡不影响正在跑的交接。
 */

export interface CardEntry {
  repo: string
  rev: number
  content: DeliveryCardContent
  pipelineAck?: { pipelineId: string; by: string; at: string }
}
export interface CardSnapshot {
  /** 母舰的 ETag；没拉到过 = null。 */
  etag: string | null
  cards: CardEntry[]
}

/** 往上找 .git：在 git 工作区里就不写快照（防止本机演练时把真实配置写进仓库目录）。 */
export function insideGitWorkTree(dir: string): string | undefined {
  let d = resolve(dir)
  for (;;) {
    if (existsSync(join(d, '.git'))) return d
    const up = dirname(d)
    if (up === d) return undefined
    d = up
  }
}

/** 写一个只给本用户读的文件；目标在 git 工作区里就拒绝（抛错）。 */
export function writePrivateFile(file: string, text: string): void {
  const repo = insideGitWorkTree(dirname(file))
  if (repo) throw new Error(`${file} 在 git 工作区 ${repo} 里：交付卡的真实配置不能写进仓库目录，请换一个目录（例如 /var/lib/relay-bots/<角色>）`)
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  writeFileSync(tmp, text, { mode: 0o600 })
  chmodSync(tmp, 0o600)
  renameSync(tmp, file)
}

/** 母舰回来的原始数据 → 卡（格式不对的那张丢掉，不影响别的）。 */
export function parseCards(raw: unknown[], log?: Log): CardEntry[] {
  const out: CardEntry[] = []
  for (const r of raw) {
    const o = (r ?? {}) as { repo?: unknown; rev?: unknown; content?: unknown; pipelineAck?: unknown }
    const { content, problems } = checkCardStatic(o.content)
    if (typeof o.repo !== 'string' || !Number.isInteger(o.rev) || !content || content.repo !== o.repo) {
      log?.({ ev: 'card.bad', repo: typeof o.repo === 'string' ? o.repo : '?', why: oneLine(problems.map(p => p.text).join('；') || '格式不对', 200) })
      continue
    }
    const a = o.pipelineAck as { pipelineId?: unknown; by?: unknown; at?: unknown } | undefined
    out.push({ repo: o.repo, rev: o.rev as number, content, ...(a && typeof a.pipelineId === 'string' && typeof a.by === 'string' && typeof a.at === 'string' ? { pipelineAck: { pipelineId: a.pipelineId, by: a.by, at: a.at } } : {}) })
  }
  return out
}

export interface CardSourceOptions {
  client: Pick<ServiceClient, 'getCards'> & Partial<Pick<ServiceClient, 'serviceFeatures'>>
  /** 快照文件（stateDir/cards.json）。 */
  file: string
  log: Log
  pollMs?: number
  /** 每次轮询之后做的事（领校验任务）。母舰是旧版时不做。 */
  afterPoll?: () => Promise<void>
  /** 判定为旧母舰后多久再试（默认 10 分钟）。 */
  reprobeMs?: number
  now?: () => number
}

export class CardSource {
  private snap: CardSnapshot = { etag: null, cards: [] }
  private readonly o: CardSourceOptions
  private timer: NodeJS.Timeout | undefined
  /** 母舰回 404（旧版本，或者升级重启时代理短暂 404）：这段时间里只用主机 JSON、不领校验任务，到点再试一次。 */
  private unsupportedUntil = 0
  private readonly now: () => number
  private running: Promise<unknown> | undefined

  constructor(o: CardSourceOptions) {
    this.o = o
    this.now = o.now ?? Date.now
    try {
      const saved = JSON.parse(readFileSync(o.file, 'utf8')) as { etag?: unknown; cards?: unknown }
      if (Array.isArray(saved.cards)) this.snap = { etag: typeof saved.etag === 'string' ? saved.etag : null, cards: parseCards(saved.cards, o.log) }
      o.log({ ev: 'cards.restored', count: this.snap.cards.length })
    } catch {
      // 没有快照文件：第一次运行
    }
  }

  /** 现在用的卡。判定为旧母舰的那段时间里是空的（= 只用主机 JSON），快照文件留着。 */
  current(): CardSnapshot {
    return this.unsupportedUntil > this.now() ? { etag: 'unsupported', cards: [] } : this.snap
  }

  /** 母舰是不是旧版（没有交付卡接口）。 */
  unsupported(): boolean {
    return this.unsupportedUntil > this.now()
  }

  /** 拉一次。母舰出错 = 保持上一份（error）；404 = unsupported：只用主机 JSON，10 分钟后再试。 */
  async refresh(): Promise<'changed' | 'same' | 'error' | 'unsupported'> {
    if (this.unsupported()) return 'unsupported'
    let r
    try {
      r = await this.o.client.getCards(this.snap.etag ?? undefined)
    } catch (error) {
      this.o.log({ ev: 'cards.error', error: oneLine((error as Error).message, 200), keep: this.snap.cards.length })
      return 'error'
    }
    if (r.status === 'unsupported') {
      // 404 不一定是旧母舰（升级重启时代理也可能短暂回 404）：问一下母舰的 features，确实没有交付卡才退回主机 JSON；问不到或者有 = 当作出错，继续用快照
      let features: string[] | undefined
      try {
        features = await this.o.client.serviceFeatures?.()
      } catch {
        features = undefined
      }
      if (!features || features.includes('delivery-cards')) {
        this.o.log({ ev: 'cards.error', error: '交付卡接口回 404，但母舰可能只是在重启：继续用上一份', keep: this.snap.cards.length })
        return 'error'
      }
      this.unsupportedUntil = this.now() + (this.o.reprobeMs ?? 10 * 60_000)
      this.o.log({ ev: 'cards.unsupported', note: '母舰没有交付卡接口（旧版本，或者正在重启）：只用本机配置，10 分钟后再试' })
      return 'unsupported'
    }
    if (this.unsupportedUntil) {
      this.unsupportedUntil = 0
      this.o.log({ ev: 'cards.supported_again' })
    }
    if (r.status === 'same') return 'same'
    const cards = parseCards(r.cards, this.o.log)
    this.snap = { etag: r.etag || null, cards }
    try {
      writePrivateFile(this.o.file, JSON.stringify(this.snap, null, 2))
    } catch (error) {
      this.o.log({ ev: 'cards.persist_failed', error: oneLine((error as Error).message, 200) })
    }
    this.o.log({ ev: 'cards.updated', cards: cards.map(c => `${c.repo}@r${c.rev}`) })
    return 'changed'
  }

  private async tick(): Promise<void> {
    if ((await this.refresh()) === 'unsupported') return
    if (this.o.afterPoll) await this.o.afterPoll().catch(error => this.o.log({ ev: 'cards.check_error', error: oneLine((error as Error).message, 200) }))
  }

  start(): void {
    if (this.timer) return
    const loop = (): void => {
      this.running = this.tick().finally(() => {
        if (this.timer !== undefined) this.timer = setTimeout(loop, this.o.pollMs ?? 30_000)
      })
    }
    this.timer = setTimeout(loop, 0)
  }

  async stop(): Promise<void> {
    const t = this.timer
    this.timer = undefined
    if (t) clearTimeout(t)
    await this.running
  }
}

/** 主机 deploy.json 里所有 Flow 流水线的编号（「已知流水线」，方案 §5.3.1）。 */
export const hostPipelineIds = (config: RelayConfig): Set<string> => new Set(Object.values(config.deploy?.envs ?? {}).flatMap(e => (e.flow ? [e.flow.pipelineId] : [])))

/** 生效配置：主机 JSON + 卡。byRepo 里是只有卡才有的「按仓库」设置。 */
export interface Effective {
  config: RelayConfig
  /** 部署：仓库 → 用哪个流水线 / 命令、怎么核对。 */
  deployByRepo: Record<string, { flow?: NonNullable<NonNullable<RelayConfig['deploy']>['envs'][string]['flow']>; command?: DeployCommandConfig; verify: { url: string; waitMs?: number } | null }>
  /** 测试：仓库 → 地址。 */
  testByRepo: Record<string, { baseUrl: string; versionPath?: string }>
  /** 仓库 → 测试分支（部署时核对合并产物）。 */
  testBranches: Record<string, string>
  used: Record<string, number>
  rejected: Array<{ repo: string; rev: number; why: string }>
}

/** 这张卡在本机能不能用（本服务的角色）：不能用返回原因。所有角色都要过的：静态检查（含主机加的正式分支）。 */
export function localCardProblem(config: RelayConfig, card: CardEntry): string | undefined {
  const { problems } = checkCardStatic(card.content, config.merge?.protectedBranches ?? [])
  if (problems.length) return problems.map(p => p.text).join('；')
  const c = card.content
  if (config.role === 'merge' && !config.merge?.codeup) {
    const host = config.merge?.repos[c.repo]
    if (!host?.path && !host?.url) return `纯 git 合并：仓库 ${c.repo} 的地址只能写在本机 merge.json 里（卡里没有地址）`
  }
  if (config.role === 'deploy') {
    if (c.deploy.kind === 'flow') {
      if (!config.deploy?.codeup) return '卡用 Flow 流水线部署，但本机 deploy.json 没有 codeup 段（令牌、接入点）'
      if (!c.deploy.sourceUrl) return 'Flow 部署的卡要写 sourceUrl（运行时把它切到测试分支）；没写就会跑流水线的默认分支'
      if (config.cards.denyPipelineIds.includes(c.deploy.pipelineId)) return `流水线 ${c.deploy.pipelineId} 在本机的正式流水线禁用清单里`
      if (!hostPipelineIds(config).has(c.deploy.pipelineId) && card.pipelineAck?.pipelineId !== c.deploy.pipelineId) return `流水线 ${c.deploy.pipelineId} 不在本机 deploy.json 已知的流水线里，也没有人逐个确认过（方案 §5.3.1）`
    } else if (!config.deploy?.commands[c.deploy.name]) return `部署命令 ${c.deploy.name} 没有在本机 deploy.json 的 deploy.commands 里登记`
  }
  return undefined
}

/** 合成生效配置（只改本服务角色那一段）。卡不能用的仓库退回主机 JSON（主机 JSON 里也没有 = 这个仓库没配置）。 */
export function applyCards(config: RelayConfig, snap: CardSnapshot, log?: Log): Effective {
  const eff: Effective = { config, deployByRepo: {}, testByRepo: {}, testBranches: {}, used: {}, rejected: [] }
  if (!config.cards.enabled) return eff
  const merge = config.merge ? { ...config.merge, repos: { ...config.merge.repos } } : undefined
  const deploy = config.deploy ? { ...config.deploy, repos: { ...config.deploy.repos } } : undefined
  const test = config.test ? { ...config.test, repos: { ...config.test.repos } } : undefined
  for (const card of snap.cards) {
    const c = card.content
    if (config.cards.pin.includes(c.repo)) continue
    const why = localCardProblem(config, card)
    if (why) {
      eff.rejected.push({ repo: c.repo, rev: card.rev, why })
      log?.({ ev: 'card.rejected_local', repo: c.repo, rev: card.rev, why: oneLine(why, 200) })
      continue
    }
    if (merge) {
      const host = merge.repos[c.repo]
      merge.repos[c.repo] = merge.codeup ? { testBranch: c.testBranch, ...(c.codeup?.repositoryId ? { repositoryId: c.codeup.repositoryId } : {}), ...(c.codeup?.projectId ? { projectId: c.codeup.projectId } : {}) } : { ...host!, testBranch: c.testBranch }
    }
    if (deploy) {
      deploy.repos[c.repo] = { env: c.env }
      eff.deployByRepo[c.repo] = {
        ...(c.deploy.kind === 'flow' ? { flow: { pipelineId: c.deploy.pipelineId, ...(c.deploy.versionVar ? { versionVar: c.deploy.versionVar } : {}), ...(c.deploy.timeoutMs ? { timeoutMs: c.deploy.timeoutMs } : {}), ...(c.deploy.sourceUrl ? { branches: { [c.deploy.sourceUrl]: c.testBranch } } : {}) } } : { command: deploy.commands[c.deploy.name]! }),
        // 卡上没写 verify = 这个仓库不核对版本（整份替换，不退回主机同名环境的 verify）
        verify: c.verify ? { url: c.verify.url, ...(c.verify.waitMs !== undefined ? { waitMs: c.verify.waitMs } : {}) } : null
      }
      eff.testBranches[c.repo] = c.testBranch
    }
    if (test) {
      test.repos[c.repo] = { env: c.env, ...(test.repos[c.repo]?.specRoot ? { specRoot: test.repos[c.repo]!.specRoot } : test.cardSpecRoot ? { specRoot: test.cardSpecRoot } : {}) }
      eff.testByRepo[c.repo] = { baseUrl: c.test.baseUrl, ...(c.test.versionPath ? { versionPath: c.test.versionPath } : {}) }
    }
    eff.used[c.repo] = card.rev
  }
  eff.config = { ...config, ...(merge ? { merge } : {}), ...(deploy ? { deploy } : {}), ...(test ? { test } : {}) }
  return eff
}

/**
 * 每个交接开始时取一份 handler（current()），整个交接（包括出错后交失败产物）都用这一份；
 * 卡在中途变了不影响它，下一个交接才用新的。
 */
export function dynamicHandler(role: string, current: () => RoleHandler): RoleHandler {
  const inFlight = new Map<string, RoleHandler>()
  return {
    role,
    async handle(ctx: HandoffContext) {
      const h = current()
      inFlight.set(ctx.handoff.id, h)
      if (inFlight.size > 100) inFlight.delete(inFlight.keys().next().value!)
      const out = await h.handle(ctx)
      inFlight.delete(ctx.handoff.id)
      return out
    },
    async failureArtifact(ctx, reason, kind) {
      const h = inFlight.get(ctx.handoff.id) ?? current()
      inFlight.delete(ctx.handoff.id)
      return h.failureArtifact ? h.failureArtifact(ctx, reason, kind) : undefined
    }
  }
}
