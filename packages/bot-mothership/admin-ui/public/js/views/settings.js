import { reasonField, runAction } from '../actions.js'
import { fmtTime, h } from '../dom.js'
import { asyncPanel, badge, button, section } from '../ui.js'
import { brandingSettingsForm } from './branding-settings.js'
import { joinSettingsForm } from './join-settings.js'
import { peopleTable } from './people.js'

const GROUPS = [
  { key: 'breaker', title: '来回熔断', intro: v => `同一对 bot 在同一个工作项上，${v['breaker.windowMinutes']} 分钟内互发超过 ${v['breaker.maxMessages']} 条消息就熔断（暂停它们在这个工作项上的往来，通知双方的主人，等人处理）。目的是拦住失控的来回刷屏，不拦正常的讨论。` },
  { key: 'rate', title: '发送上限', intro: v => `每个 bot 每分钟最多发 ${v['rate.perMinute']} 条、每天最多发 ${v['rate.perDay']} 条；超了这一条立即被拒绝（RATE_LIMITED），bot 会收到一句能直接转述的话。` },
  { key: 'quarantine', title: '自动隔离', intro: v => `两条规则，命中就把这个 bot 自动隔离（发不出也收不到，通知主人和管理员收件箱，管理员在「紧急停止」页解除）：同样的正文 ${v['quarantine.repeatWindowMinutes']} 分钟内发了 ${v['quarantine.repeatCount']} 条（刷屏）；${v['quarantine.fanoutWindowSeconds']} 秒内发给了 ${v['quarantine.fanoutCount']} 个不同的对象（群发）。` }
]

export default {
  id: 'settings',
  title: '设置',
  autoRefresh: false,
  mount(ctx, host) {
    let reload = () => {}

    function form(data) {
      const byKey = new Map(data.settings.map(s => [s.key, s]))
      const inputs = new Map()
      const error = h('p', { class: 'form-error', role: 'alert' })
      const reason = h('input', { id: 'settings-reason', name: 'reason', type: 'text', maxlength: 300, autocomplete: 'off', placeholder: '例如：测试环境讨论多，放宽一点' })
      const saveButton = button('保存', { tone: 'primary', small: false, disabled: true })
      const resetAll = button('全部恢复默认', { small: false })

      const dirty = () => [...inputs].filter(([key, el]) => el.value.trim() !== String(byKey.get(key).value))
      const sync = () => {
        saveButton.disabled = dirty().length === 0
      }
      const parse = (key, text) => {
        const s = byKey.get(key)
        if (!/^-?\d+$/.test(text)) return `${s.label}要是整数（${s.min}～${s.max} ${s.unit}）`
        const n = Number(text)
        return n < s.min || n > s.max ? `${s.label}要在 ${s.min}～${s.max} ${s.unit}之间` : n
      }

      async function save() {
        error.textContent = ''
        const values = {}
        for (const [key, el] of dirty()) {
          const n = parse(key, el.value.trim())
          if (typeof n === 'string') {
            error.textContent = n
            el.focus()
            return
          }
          values[key] = n
        }
        saveButton.disabled = true
        try {
          const r = await ctx.api.patch('settings/limits', { values, ...(reason.value.trim() ? { reason: reason.value.trim() } : {}) })
          ctx.toast(r.changed.length ? `已保存（${r.changed.length} 项），马上生效` : '没有变化')
          ctx.refreshOverview()
          reload({ silent: true })
        } catch (e) {
          error.textContent = e.message
          sync()
        }
      }
      saveButton.addEventListener('click', save)

      async function restore(keys, title) {
        const done = await runAction(ctx, {
          title,
          intro: '恢复成默认值（配置文件里的值，没配置就是内置的），马上生效，写进审计（admin.settings.updated）。',
          fields: [reasonField()],
          confirmLabel: '恢复默认',
          path: 'settings/limits/reset',
          buildBody: v => ({ ...(keys ? { keys } : {}), ...(v.reason ? { reason: v.reason } : {}) }),
          success: r => (r.changed.length ? `已恢复默认（${r.changed.length} 项）` : '本来就是默认值')
        })
        if (done) reload({ silent: true })
      }
      resetAll.addEventListener('click', () => restore(undefined, '全部恢复默认'))
      resetAll.disabled = !data.settings.some(s => s.overridden)

      const row = s => {
        const id = `setting-${s.key.replace(/[^a-z0-9]/gi, '-')}`
        const input = h('input', { id, name: s.key, type: 'text', inputmode: 'numeric', autocomplete: 'off', value: String(s.value), 'aria-describedby': `${id}-hint`, class: 'setting-input', oninput: sync })
        inputs.set(s.key, input)
        return h(
          'div',
          { class: `setting-row${s.overridden ? ' overridden' : ''}`, 'data-key': s.key },
          h('label', { for: id, class: 'setting-label' }, s.label),
          h('div', { class: 'setting-control' }, input, h('span', null, s.unit)),
          h('div', { class: 'setting-meta', id: `${id}-hint` }, h('span', { class: 'muted' }, `默认 ${s.default} ${s.unit} · 范围 ${s.min}～${s.max}`), s.overridden ? badge('已修改', 'warn', '和默认值不一样') : null),
          button('恢复默认', { disabled: !s.overridden, title: s.overridden ? `恢复成 ${s.default} ${s.unit}` : '现在就是默认值', onclick: () => restore([s.key], `恢复默认：${s.label}`) })
        )
      }

      const current = Object.fromEntries(data.settings.map(s => [s.key, s.value]))
      return h(
        'div',
        { class: 'settings-form' },
        h('p', { class: 'muted intro' }, '改动存在数据库里，保存后马上生效，不用改配置文件、不用重启；配置文件里的值只是默认值。每次修改都会写进审计（admin.settings.updated），记下改前改后和是哪位管理员。'),
        GROUPS.map(g =>
          h(
            'section',
            { class: 'setting-group', 'data-group': g.key },
            h('h3', null, g.title),
            h('p', { class: 'setting-summary' }, g.intro(current)),
            data.settings.filter(s => s.group === g.key).map(row)
          )
        ),
        h('div', { class: 'field' }, h('label', { for: 'settings-reason' }, '修改理由（可不填）'), reason),
        error,
        h('div', { class: 'actions' }, resetAll, saveButton),
        h('p', { class: 'muted small-text' }, data.updatedAt ? `最近一次修改：${data.updatedBy} · ${fmtTime(data.updatedAt)}` : '还没有人改过，现在用的都是默认值。')
      )
    }

    /** 新 bot 默认值：现在只有「名录可见范围」。只影响之后新注册的 bot。 */
    function newBotForm(data) {
      const s = data.settings[0]
      const label = v => s.options.find(o => o.value === v)?.label ?? v
      const select = h('select', { id: 'new-bot-directory', name: 'directory', 'aria-describedby': 'new-bot-hint' }, s.options.map(o => h('option', { value: o.value }, o.label)))
      select.value = s.value
      const reason = h('input', { id: 'new-bot-reason', name: 'reason', type: 'text', maxlength: 300, autocomplete: 'off', placeholder: '例如：先收紧，等熟悉了再放开' })
      const error = h('p', { class: 'form-error', role: 'alert' })
      const saveButton = button('保存', { tone: 'primary', small: false, disabled: true })
      const restore = button('恢复默认', { small: false, disabled: !s.overridden, title: s.overridden ? `恢复成「${label(s.default)}」` : '现在就是默认值' })
      select.addEventListener('change', () => {
        saveButton.disabled = select.value === s.value
      })
      saveButton.addEventListener('click', async () => {
        error.textContent = ''
        saveButton.disabled = true
        try {
          const r = await ctx.api.patch('settings/new-bot', { values: { directory: select.value }, ...(reason.value.trim() ? { reason: reason.value.trim() } : {}) })
          ctx.toast(r.changed.length ? `已保存：之后新注册的 bot 默认「${label(select.value)}」` : '没有变化')
          reload({ silent: true })
        } catch (e) {
          error.textContent = e.message
          saveButton.disabled = select.value === s.value
        }
      })
      restore.addEventListener('click', async () => {
        const done = await runAction(ctx, {
          title: '恢复默认：新 bot 默认名录可见范围',
          intro: `恢复成默认的「${label(s.default)}」，马上生效，写进审计（admin.settings.updated）。已有的 bot 不变。`,
          fields: [reasonField()],
          confirmLabel: '恢复默认',
          path: 'settings/new-bot/reset',
          buildBody: v => (v.reason ? { reason: v.reason } : {}),
          success: r => (r.changed.length ? '已恢复默认' : '本来就是默认值')
        })
        if (done) reload({ silent: true })
      })
      return h(
        'div',
        { class: 'newbot-form' },
        h('p', { class: 'muted intro' }, '新 bot 刚注册时的初始设置。改动存在数据库里，保存后马上生效，写进审计（admin.settings.updated）。'),
        h(
          'div',
          { class: 'setting-group' },
          h('h3', null, '名录可见范围'),
          h('p', { class: 'setting-summary', id: 'new-bot-hint' }, data.note, ' 团队可见：团队里的 bot 都能在名录里看到；只给同角色：只有同角色的 bot（和它的主人）看得到；隐藏：只有它的主人和管理员看得到。'),
          h(
            'div',
            { class: `setting-row${s.overridden ? ' overridden' : ''}`, 'data-key': 'directory' },
            h('label', { for: 'new-bot-directory', class: 'setting-label' }, s.label),
            h('div', { class: 'setting-control' }, select),
            h('div', { class: 'setting-meta' }, h('span', { class: 'muted' }, `默认「${label(s.default)}」`), s.overridden ? badge('已修改', 'warn', '和默认值不一样') : null)
          )
        ),
        h('div', { class: 'field' }, h('label', { for: 'new-bot-reason' }, '修改理由（可不填）'), reason),
        error,
        h('div', { class: 'actions' }, restore, saveButton),
        h('p', { class: 'muted small-text' }, data.updatedAt ? `最近一次修改：${data.updatedBy} · ${fmtTime(data.updatedAt)}` : '还没有人改过，现在用的是默认值。')
      )
    }

    /** 查看正文：测试期免填理由的开关。打开 = 看消息正文 / 文件内容 / 提示词正文不用填理由，审计照写。 */
    function viewingForm(data) {
      const s = data.settings[0]
      const box = h('input', { id: 'viewing-optional', name: 'reasonOptional', type: 'checkbox', 'aria-describedby': 'viewing-hint' })
      box.checked = s.value
      const reason = h('input', { id: 'viewing-reason', name: 'reason', type: 'text', maxlength: 300, autocomplete: 'off', placeholder: '例如：正式使用了，改回要写理由' })
      const error = h('p', { class: 'form-error', role: 'alert' })
      const saveButton = button('保存', { tone: 'primary', small: false, disabled: true })
      const restore = button('恢复默认', { small: false, disabled: !s.overridden, title: s.overridden ? `恢复成「${s.default ? '免填理由' : '必须写理由'}」` : '现在就是默认值' })
      box.addEventListener('change', () => {
        saveButton.disabled = box.checked === s.value
      })
      saveButton.addEventListener('click', async () => {
        error.textContent = ''
        saveButton.disabled = true
        try {
          const r = await ctx.api.patch('settings/viewing', { values: { reasonOptional: box.checked }, ...(reason.value.trim() ? { reason: reason.value.trim() } : {}) })
          ctx.toast(r.changed.length ? (box.checked ? '已保存：看正文不用填理由（审计照写）' : '已保存：看正文要写理由') : '没有变化')
          ctx.refreshOverview?.().catch?.(() => {})
          reload({ silent: true })
        } catch (e) {
          error.textContent = e.message
          saveButton.disabled = box.checked === s.value
        }
      })
      restore.addEventListener('click', async () => {
        const done = await runAction(ctx, {
          title: '恢复默认：查看正文要不要填理由',
          intro: `恢复成默认的「${s.default ? '免填理由' : '必须写理由'}」，马上生效，写进审计（admin.settings.updated）。`,
          fields: [reasonField()],
          confirmLabel: '恢复默认',
          path: 'settings/viewing/reset',
          buildBody: v => (v.reason ? { reason: v.reason } : {}),
          success: r => (r.changed.length ? '已恢复默认' : '本来就是默认值')
        })
        if (done) {
          ctx.refreshOverview?.().catch?.(() => {})
          reload({ silent: true })
        }
      })
      return h(
        'div',
        { class: 'viewing-form' },
        h('p', { class: 'muted intro' }, '管理员看消息正文、文件内容、提示词记录正文时要不要填理由。改动存在数据库里，保存后马上生效，写进审计（admin.settings.updated）。'),
        h(
          'div',
          { class: 'setting-group' },
          h('h3', null, '测试期免填理由'),
          h('p', { class: 'setting-summary', id: 'viewing-hint' }, data.note),
          h(
            'div',
            { class: `setting-row${s.overridden ? ' overridden' : ''}`, 'data-key': 'reasonOptional' },
            h('label', { for: 'viewing-optional', class: 'setting-label' }, s.label),
            h('div', { class: 'setting-control' }, box),
            h('div', { class: 'setting-meta' }, h('span', { class: 'muted' }, `默认 ${s.default ? '开' : '关'}`), s.overridden ? badge('已修改', 'warn', '和默认值不一样') : null)
          )
        ),
        h('div', { class: 'field' }, h('label', { for: 'viewing-reason' }, '修改理由（可不填）'), reason),
        error,
        h('div', { class: 'actions' }, restore, saveButton),
        h('p', { class: 'muted small-text' }, data.updatedAt ? `最近一次修改：${data.updatedBy} · ${fmtTime(data.updatedAt)}` : '还没有人改过，现在用的是默认值。')
      )
    }

    /** 派单与唤醒：每个 bot 每天最多被母舰唤醒几次（全局默认）。单个 bot 的在它的详情页改。 */
    function wakeForm(data) {
      const s = data.settings[0]
      const input = h('input', { id: 'wake-daily', name: 'dailyDefault', type: 'text', inputmode: 'numeric', autocomplete: 'off', value: String(s.value), class: 'setting-input', 'aria-describedby': 'wake-hint' })
      const reason = h('input', { id: 'wake-reason', name: 'reason', type: 'text', maxlength: 300, autocomplete: 'off', placeholder: '例如：先收紧，等跑顺了再放开' })
      const error = h('p', { class: 'form-error', role: 'alert' })
      const saveButton = button('保存', { tone: 'primary', small: false, disabled: true })
      const restore = button('恢复默认', { small: false, disabled: !s.overridden, title: s.overridden ? `恢复成 ${s.default} ${s.unit}` : '现在就是默认值' })
      input.addEventListener('input', () => {
        saveButton.disabled = input.value.trim() === String(s.value)
      })
      saveButton.addEventListener('click', async () => {
        error.textContent = ''
        const text = input.value.trim()
        const n = /^\d+$/.test(text) ? Number(text) : Number.NaN
        if (!Number.isInteger(n) || n < s.min || n > s.max) {
          error.textContent = `每天唤醒上限要是 ${s.min}～${s.max} 之间的整数`
          input.focus()
          return
        }
        saveButton.disabled = true
        try {
          const r = await ctx.api.patch('settings/wake', { values: { dailyDefault: n }, ...(reason.value.trim() ? { reason: reason.value.trim() } : {}) })
          ctx.toast(r.changed.length ? `已保存：每个 bot 每天最多被唤醒 ${n} 次，马上生效` : '没有变化')
          reload({ silent: true })
        } catch (e) {
          error.textContent = e.message
          saveButton.disabled = false
        }
      })
      restore.addEventListener('click', async () => {
        const done = await runAction(ctx, {
          title: '恢复默认：每天唤醒上限',
          intro: `恢复成默认的 ${s.default} ${s.unit}，马上生效，写进审计（admin.settings.updated）。单个 bot 单独设的上限不变。`,
          fields: [reasonField()],
          confirmLabel: '恢复默认',
          path: 'settings/wake/reset',
          buildBody: v => (v.reason ? { reason: v.reason } : {}),
          success: r => (r.changed.length ? '已恢复默认' : '本来就是默认值')
        })
        if (done) reload({ silent: true })
      })
      return h(
        'div',
        { class: 'wake-form' },
        h('p', { class: 'muted intro' }, '母舰只按角色派交接、按门铃唤醒 bot；bot 在成员自己电脑上干活。每个 bot 每天被母舰唤醒的次数有上限，超了当天不再按门铃，消息照样留在收件箱，第二天自动恢复；同角色多个 bot 时，超了的 bot 也不参与自动挑选。「唤醒」按 bot 领取消息的次数算（和总览的「今天唤醒」同一口径），一天按服务器本地时间算。'),
        h(
          'div',
          { class: 'setting-group' },
          h('h3', null, '每天唤醒上限'),
          h('p', { class: 'setting-summary', id: 'wake-hint' }, data.note),
          h(
            'div',
            { class: `setting-row${s.overridden ? ' overridden' : ''}`, 'data-key': 'dailyDefault' },
            h('label', { for: 'wake-daily', class: 'setting-label' }, s.label),
            h('div', { class: 'setting-control' }, input, h('span', null, s.unit)),
            h('div', { class: 'setting-meta' }, h('span', { class: 'muted' }, `默认 ${s.default} ${s.unit} · 范围 ${s.min}～${s.max}`), s.overridden ? badge('已修改', 'warn', '和默认值不一样') : null)
          )
        ),
        h('div', { class: 'field' }, h('label', { for: 'wake-reason' }, '修改理由（可不填）'), reason),
        error,
        h('div', { class: 'actions' }, restore, saveButton),
        h('p', { class: 'muted small-text' }, data.updatedAt ? `最近一次修改：${data.updatedBy} · ${fmtTime(data.updatedAt)}` : '还没有人改过，现在用的是默认值。')
      )
    }

    /** 提示词记录：团队总开关（默认开）和保留天数（默认 90）。成员亲手打的字，不含 AI 的回答；只有管理员能看。 */
    function promptLogForm(data) {
      const byKey = Object.fromEntries(data.settings.map(x => [x.key, x]))
      const enabled = byKey.enabled
      const retention = byKey.retentionDays
      const checkbox = h('input', { id: 'promptlog-enabled', name: 'enabled', type: 'checkbox', 'aria-describedby': 'promptlog-hint' })
      checkbox.checked = enabled.value
      const days = h('input', { id: 'promptlog-days', name: 'retentionDays', type: 'text', inputmode: 'numeric', autocomplete: 'off', value: String(retention.value), class: 'setting-input' })
      const reason = h('input', { id: 'promptlog-reason', name: 'reason', type: 'text', maxlength: 300, autocomplete: 'off', placeholder: '例如：合规要求只留一个月' })
      const error = h('p', { class: 'form-error', role: 'alert' })
      const saveButton = button('保存', { tone: 'primary', small: false, disabled: true })
      const resetAll = button('全部恢复默认', { small: false, disabled: !data.settings.some(x => x.overridden) })
      const dirty = () => ({ ...(checkbox.checked !== enabled.value ? { enabled: checkbox.checked } : {}), ...(days.value.trim() !== String(retention.value) ? { retentionDays: days.value.trim() } : {}) })
      const sync = () => {
        saveButton.disabled = Object.keys(dirty()).length === 0
      }
      checkbox.addEventListener('change', sync)
      days.addEventListener('input', sync)
      saveButton.addEventListener('click', async () => {
        error.textContent = ''
        const values = {}
        const d = dirty()
        if ('enabled' in d) values.enabled = d.enabled
        if ('retentionDays' in d) {
          const text = d.retentionDays
          const n = /^\d+$/.test(text) ? Number(text) : Number.NaN
          if (!Number.isInteger(n) || n < retention.min || n > retention.max) {
            error.textContent = `保留天数要是 ${retention.min}～${retention.max} 之间的整数`
            days.focus()
            return
          }
          values.retentionDays = n
        }
        saveButton.disabled = true
        try {
          const r = await ctx.api.patch('settings/prompt-log', { values, ...(reason.value.trim() ? { reason: reason.value.trim() } : {}) })
          ctx.toast(r.changed.length ? `已保存（${r.changed.length} 项），马上生效` : '没有变化')
          reload({ silent: true })
        } catch (e) {
          error.textContent = e.message
          sync()
        }
      })
      resetAll.addEventListener('click', async () => {
        const done = await runAction(ctx, {
          title: '恢复默认：提示词记录',
          intro: '团队总开关恢复成「开」、保留天数恢复成 90 天，马上生效，写进审计（admin.settings.updated）。',
          fields: [reasonField()],
          confirmLabel: '恢复默认',
          path: 'settings/prompt-log/reset',
          buildBody: v => (v.reason ? { reason: v.reason } : {}),
          success: r => (r.changed.length ? `已恢复默认（${r.changed.length} 项）` : '本来就是默认值')
        })
        if (done) reload({ silent: true })
      })
      const row = (x, control, meta) => h('div', { class: `setting-row${x.overridden ? ' overridden' : ''}`, 'data-key': x.key }, h('label', { for: control.id, class: 'setting-label' }, x.label), h('div', { class: 'setting-control' }, control, x.unit ? h('span', null, x.unit) : null), h('div', { class: 'setting-meta' }, h('span', { class: 'muted' }, meta), x.overridden ? badge('已修改', 'warn', '和默认值不一样') : null))
      const hh = String(data.summary?.hour ?? 8).padStart(2, '0')
      return h(
        'div',
        { class: 'promptlog-form' },
        h('p', { class: 'muted intro' }, '成员电脑上的插件会把成员亲手对自己 bot 打的字（不含 AI 的回答、不含工具输出和系统消息）脱敏、截断后上传，用来做每周总结。只有管理员能看，看正文要写理由、写审计；成员能在自己的「接入母舰」页随时关掉「同步会话日志」。'),
        h(
          'div',
          { class: 'setting-group' },
          h('h3', null, '收集与保留'),
          h('p', { class: 'setting-summary', id: 'promptlog-hint' }, enabled.value ? `已开启：成员的插件会上传提示词；超过 ${retention.value} 天的自动删除。` : '已关闭：成员的 bot 不会再上传（母舰拒收），已有的记录保留到期限为止。'),
          row(enabled, checkbox, '默认 开'),
          row(retention, days, `默认 ${retention.default} ${retention.unit} · 范围 ${retention.min}～${retention.max}`)
        ),
        h('p', { class: 'setting-summary' }, `每周总结：每周一 ${hh}:00（服务器本地时间）自动出上一周的，放进管理员收件箱，也能在「提示词记录」页看。`, data.summary?.configured ? '已配置模型接口：用 AI 总结（模型出错时退回统计摘要）。' : '没有配置模型接口（环境变量 MOTHERSHIP_SUMMARY_BASE_URL / _API_KEY / _MODEL）：出统计摘要（每人条数、活跃天数、高频词、最近几条）。'),
        h('div', { class: 'field' }, h('label', { for: 'promptlog-reason' }, '修改理由（可不填）'), reason),
        error,
        h('div', { class: 'actions' }, resetAll, saveButton),
        h('p', { class: 'muted small-text' }, data.updatedAt ? `最近一次修改：${data.updatedBy} · ${fmtTime(data.updatedAt)}` : '还没有人改过，现在用的是默认值。')
      )
    }

    reload = asyncPanel(host, async () => {
      const [limits, newBot, viewing, wake, promptLog, joinData, brandingData, { people }] = await Promise.all([ctx.api.get('settings/limits'), ctx.api.get('settings/new-bot'), ctx.api.get('settings/viewing'), ctx.api.get('settings/wake'), ctx.api.get('settings/prompt-log'), ctx.api.get('settings/join'), ctx.api.get('settings/branding'), ctx.api.get('people')])
      return h(
        'div',
        { class: 'settings-page' },
        section('限流与熔断', {}, form(limits)),
        section('新 bot 默认值', {}, newBotForm(newBot)),
        section('查看正文（测试期）', {}, viewingForm(viewing)),
        section('派单与唤醒预算', {}, wakeForm(wake)),
        section('提示词记录', {}, promptLogForm(promptLog)),
        section('品牌名', {}, brandingSettingsForm(ctx, brandingData, opts => reload(opts))),
        section('新 bot 自动接入', {}, joinSettingsForm(ctx, joinData, opts => reload(opts))),
        section('主人的显示名', { intro: 'bot 的主人只有一个编号（批准时填的）。这里给他们起个好认的显示名，后台各处显示成「显示名（编号）」；编号不会变。新的主人批准时可以直接填显示名，没填就和编号一样。' }, peopleTable(ctx, people, () => reload({ silent: true })))
      )
    })
    return { refresh: opts => reload(opts) }
  }
}
