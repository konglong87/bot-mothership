import { h, timeEl } from '../dom.js'
import { asyncPanel, badge, dataTable, section } from '../ui.js'

const STATE = { ok: ['正常', 'ok'], degraded: ['降级', 'warn'], draining: ['退出中', 'muted'] }

/** 服务页（0.7.0）：合并 / 部署 / 测试 / 审核闸门这些主机上的服务的心跳；离线的红色排最前。 */
export default {
  id: 'services',
  title: '服务',
  autoRefresh: true,
  mount(ctx, host) {
    const body = h('div')
    const reload = asyncPanel(body, async () => {
      const { instances } = await ctx.api.get('services/health')
      const offline = instances.filter(x => !x.online).length
      return h(
        'div',
        null,
        offline ? h('p', { class: 'board-offline-note' }, badge(`${offline} 个服务离线`, 'bad')) : null,
        dataTable(
          [
            { label: '服务', render: x => h('div', null, h('strong', null, x.service), h('div', { class: 'muted' }, x.instance)) },
            { label: '角色', render: x => x.role },
            { label: '版本', render: x => x.version },
            { label: '状态', render: x => (x.online ? badge(...(STATE[x.state] ?? [x.state, 'muted'])) : badge('离线', 'bad')) },
            { label: '最后心跳', render: x => timeEl(x.lastBeatAt, ctx.now()) },
            { label: '服务的仓库', render: x => (x.repos?.length ? x.repos.join('、') : '—') },
            { label: '备注', render: x => x.note ?? '' }
          ],
          instances,
          { empty: '还没有服务报过心跳', hint: '合并、部署、测试、审核闸门每 30 秒向母舰报一次心跳（POST /v1/service/heartbeat）；超过 90 秒没有就算离线。' }
        )
      )
    })
    host.append(section('服务心跳', { intro: '主机上以系统服务运行的接力服务（合并 / 部署 / 测试 / 审核闸门）。离线超过 5 分钟，母舰会发一条紧急事件给仓库负责人。' }, body))
    return { refresh: opts => reload(opts) }
  }
}
