import type { DispatchFacts } from './collab/handoffs.ts'
import { ROLES } from './collab/types.ts'
import { pausedIn } from './kill.ts'
import type { Mailbox } from './mailbox.ts'
import type { Registry } from './registry.ts'
import type { MothershipStore } from './store/types.ts'

/**
 * 路由挑 bot 要的事实：每个环节里「现在注册表里」担任它的 bot（已排除吊销、停用、令牌过期的），
 * 以及它们在线与否、能不能自动派。每次现读，不依赖配置文件里的静态名单，也不依赖 refreshRoles 刷没刷过。
 * 不能自动派的原因：被紧急停止（全局 / 按人 / 按 bot，自动隔离也是这一路）、手动接单、今天的唤醒预算用完。
 */
export function dispatchFacts(deps: { store: MothershipStore; registry: Registry; mailbox: Mailbox }): DispatchFacts {
  const { store, registry, mailbox } = deps
  return {
    async roster() {
      const bots = new Map((await registry.list()).map(b => [b.id, b]))
      const kills = await store.admin.listKill()
      const out: Awaited<ReturnType<DispatchFacts['roster']>> = {}
      for (const role of ROLES) {
        const list = []
        for (const id of await registry.botsInStep(role)) {
          const bot = bots.get(id)
          if (!bot) continue
          const block = (await mailbox.wake.verdict(id))('handoff')
          list.push({ id, online: await registry.isOnline(bot), hosted: bot.trust === 'hosted', ...(pausedIn(kills, bot) ? { blocked: 'paused' as const } : block ? { blocked: block } : {}) })
        }
        out[role] = list
      }
      return out
    }
  }
}
