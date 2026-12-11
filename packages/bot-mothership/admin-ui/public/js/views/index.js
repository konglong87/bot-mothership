import artifacts from './artifacts.js'
import audit from './audit.js'
import board from './board.js'
import botDetail from './bot-detail.js'
import broadcast from './broadcast.js'
import broadcasts from './broadcasts.js'
import bots from './bots.js'
import { conversation, conversations } from './conversations.js'
import dead from './dead.js'
import deliveryCards from './delivery-cards.js'
import gates from './gates.js'
import handoffs from './handoffs.js'
import inbox from './inbox.js'
import kill from './kill.js'
import memory from './memory.js'
import messages from './messages.js'
import overview from './overview.js'
import pending from './pending.js'
import prompts from './prompts.js'
import relay from './relay.js'
import relayLive from './relay-live.js'
import roles from './roles.js'
import services from './services.js'
import settings from './settings.js'
import taskTemplates from './task-templates.js'
import tasks from './tasks.js'

/** 页面清单。hidden 的页面不进导航，从别的页面点进去，地址是 #/页面名/参数；导航里怎么分组、什么顺序看下面的 NAV_GROUPS。badge：导航上显示哪个数字（pending 待批准、dead 死信和熔断、kill 紧急停止）。 */
export const views = [overview, bots, roles, pending, inbox, broadcasts, messages, prompts, conversations, board, gates, relayLive, relay, deliveryCards, services, artifacts, handoffs, dead, memory, audit, kill, settings, tasks, taskTemplates, botDetail, conversation, broadcast]

/** 侧栏导航的分组：小标题和每组里的页面（按这里的顺序排）。新页面没登记在这里也行，会落到最后的「其他」组。 */
export const NAV_GROUPS = [
  { title: '总览', ids: ['overview'] },
  { title: '协作', ids: ['board', 'artifacts', 'tasks', 'task-templates', 'gates', 'relay-live', 'relay', 'delivery-cards', 'services', 'handoffs', 'conversations', 'messages'] },
  { title: '成员', ids: ['bots', 'roles', 'pending', 'inbox'] },
  { title: '运营', ids: ['broadcasts', 'prompts', 'memory'] },
  { title: '安全与系统', ids: ['dead', 'audit', 'kill', 'settings'] }
]

/** 把可见页面按 NAV_GROUPS 排好：[{ title, views }]；hidden 的页面不进来，没登记的可见页面放进最后的「其他」组，空组不出现。 */
export function navGroups(list = views) {
  const visible = list.filter(v => !v.hidden)
  const groups = NAV_GROUPS.map(g => ({ title: g.title, views: g.ids.map(id => visible.find(v => v.id === id)).filter(Boolean) }))
  const placed = new Set(groups.flatMap(g => g.views))
  groups.push({ title: '其他', views: visible.filter(v => !placed.has(v)) })
  return groups.filter(g => g.views.length > 0)
}
