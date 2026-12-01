import artifacts from './artifacts.js'
import audit from './audit.js'
import botDetail from './bot-detail.js'
import broadcast from './broadcast.js'
import broadcasts from './broadcasts.js'
import bots from './bots.js'
import { conversation, conversations } from './conversations.js'
import dead from './dead.js'
import handoffs from './handoffs.js'
import inbox from './inbox.js'
import kill from './kill.js'
import memory from './memory.js'
import messages from './messages.js'
import overview from './overview.js'
import pending from './pending.js'
import roles from './roles.js'

/** 导航里的顺序（hidden 的页面不进导航，从别的页面点进去，地址是 #/页面名/参数）。badge：导航上显示哪个数字（pending 待批准、dead 死信和熔断、kill 紧急停止）。 */
export const views = [overview, bots, roles, pending, inbox, broadcasts, messages, conversations, artifacts, handoffs, dead, memory, audit, kill, botDetail, conversation, broadcast]
