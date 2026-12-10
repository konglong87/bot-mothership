/** 管理后台的外壳：登录、侧栏（品牌、分组导航、管理员信息）、页面切换、定时刷新、提示。每个页面在 views/ 里。 */
import { createApi } from './api.js'
import { append, clear, fmtClock, h } from './dom.js'
import { navIcon } from './icons.js'
import { personLabel, setOwnerNames, setRoleCatalog } from './labels.js'
import { watchSelects } from './select.js'
import { infoDialog, isDialogOpen, onPanelLoaded, openDialog, button } from './ui.js'
import { navGroups, views } from './views/index.js'

const TOKEN_KEY = 'mothership-admin-token'
/** 侧栏里折叠起来的分组（组名数组）：只是每个人自己的浏览习惯，记在本机浏览器里，读写失败就当没有。 */
const NAV_FOLDED_KEY = 'mothership-admin-nav-folded'

/**
 * @param {{ root: HTMLElement, apiBase: string, storage?: Storage, fetchImpl?: typeof fetch, pollMs?: number, livePollMs?: number, now?: () => number }} options
 *   pollMs：总览和需要盯着的页面多久自动刷新一次（毫秒）；0 = 不自动刷新。
 *   livePollMs：接力实况的两个地方（「接力实况」页、工作项详情弹窗里的实况图）多久刷新一次（默认 3 秒；pollMs 是 0 时默认也不刷），只在页面看得见时刷；0 = 不自动刷新。
 */
export function createApp({ root, apiBase, storage, fetchImpl, pollMs = 12000, livePollMs = pollMs ? 3000 : 0, now = () => Date.now() }) {
  let token = null
  let overview = null
  /** 页面上所有单选的下拉框都换成自绘的（弹窗里的也算）；原生 <select> 还在，仍然是值的来源。 */
  const stopSelects = watchSelects(document.body)
  let current = null // { view, controller }
  let shell = null
  let pollTimer = null
  let loggingIn = false
  /** 品牌（名字、logo、主色调）：启动时从 /admin/branding.json 读（不用登录）；没配置、读不到就是原来的样子。 */
  let brand = {}
  const brandName = () => brand.name || '母舰管理后台'
  /** bot id → 显示名（名录里的）；页面里到处「显示名为主、id 为辅」靠它。 */
  const botNames = new Map()

  const store = {
    get() {
      try {
        return (storage ?? window.sessionStorage).getItem(TOKEN_KEY)
      } catch {
        return null
      }
    },
    set(value) {
      try {
        ;(storage ?? window.sessionStorage).setItem(TOKEN_KEY, value)
      } catch {
        /* 存不了就只在这个页面里有效 */
      }
    },
    remove() {
      try {
        ;(storage ?? window.sessionStorage).removeItem(TOKEN_KEY)
      } catch {
        /* 没关系 */
      }
    }
  }

  const api = createApi({
    base: apiBase,
    getToken: () => token,
    fetchImpl,
    onUnauthorized: () => {
      if (token && !loggingIn) logout('登录已失效（令牌不对或已被吊销），请重新登录')
    }
  })

  // ---------- 品牌 ----------
  const HEX = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i
  /** 文字该用黑还是白：按颜色的亮度挑。 */
  function onColor(hex) {
    const full = hex.length === 4 ? `#${[...hex.slice(1)].map(c => c + c).join('')}` : hex
    const [r, g, b] = [1, 3, 5].map(i => Number.parseInt(full.slice(i, i + 2), 16) / 255).map(v => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
    return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.4 ? '#101418' : '#ffffff'
  }
  /** logo：只认 https 链接和 data:image（接口已经校验过，这里再挡一次）。 */
  function logoEl() {
    const url = brand.logoUrl
    if (typeof url !== 'string' || !(/^https:\/\/\S+$/i.test(url) || /^data:image\//i.test(url))) return null
    return h('img', { class: 'brand-logo', src: url, alt: '', height: 28 })
  }
  function applyBrand() {
    const root = document.documentElement
    if (typeof brand.color === 'string' && HEX.test(brand.color)) {
      root.dataset.brand = 'on'
      root.style.setProperty('--brand', brand.color)
      root.style.setProperty('--brand-on', onColor(brand.color))
    } else {
      delete root.dataset.brand
      root.style.removeProperty('--brand')
      root.style.removeProperty('--brand-on')
    }
  }
  /** 读品牌：最多等 3 秒，读不到就用默认（品牌不是必须的，不能挡住登录）。 */
  async function loadBranding() {
    try {
      const get = (fetchImpl ?? fetch)(new URL('../branding.json', new URL(apiBase, location.href)).href, { headers: { accept: 'application/json' }, cache: 'no-store' })
      const res = await Promise.race([get, new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 3000))])
      const data = res.ok ? await res.json() : {}
      brand = data && typeof data === 'object' && !Array.isArray(data) ? data : {}
    } catch {
      brand = {}
    }
    applyBrand()
  }

  // ---------- 提示 ----------
  function toast(message, tone = 'ok') {
    if (!shell) return
    const el = h('div', { class: `toast ${tone}`, role: tone === 'bad' ? 'alert' : 'status' }, message)
    shell.toasts.append(el)
    setTimeout(() => el.remove(), tone === 'bad' ? 8000 : 4000)
  }

  // ---------- 登录 / 退出 ----------
  function stopPolling() {
    if (pollTimer) clearInterval(pollTimer)
    pollTimer = null
  }

  function logout(message) {
    stopPolling()
    botNames.clear()
    roles = []
    setRoleCatalog([])
    token = null
    overview = null
    current = null
    shell = null
    store.remove()
    showLogin(message)
  }

  function showLogin(message) {
    clear(root)
    document.title = `登录 · ${brandName()}`
    const error = h('p', { class: 'form-error', role: 'alert' }, message ?? '')
    const input = h('input', { id: 'token', name: 'token', type: 'password', autocomplete: 'off', spellcheck: 'false', placeholder: '管理员令牌' })
    const submitButton = h('button', { type: 'submit', class: 'btn primary' }, '登录')
    const form = h(
      'form',
      {
        class: 'login-card',
        onsubmit: async e => {
          e.preventDefault()
          const value = input.value.trim()
          if (!value) {
            error.textContent = '请输入管理员令牌'
            return
          }
          submitButton.disabled = true
          submitButton.textContent = '登录中…'
          error.textContent = ''
          loggingIn = true
          token = value
          try {
            overview = await api.get('overview')
            store.set(value)
            loggingIn = false
            showShell()
          } catch (err) {
            loggingIn = false
            token = null
            error.textContent = err.status === 401 ? '令牌不对，或者已被吊销。请检查后重试。' : err.message
            submitButton.disabled = false
            submitButton.textContent = '登录'
            input.focus()
          }
        }
      },
      h('h1', { class: 'brand-title' }, logoEl(), brandName()),
      h('p', { class: 'muted' }, '请输入管理员令牌。令牌只保存在这个浏览器标签页里，关掉标签页就没了。'),
      h('label', { for: 'token' }, '管理员令牌'),
      input,
      error,
      submitButton
    )
    root.append(h('main', { class: 'login' }, form))
    input.focus()
  }

  // ---------- 外壳 ----------
  /** 待批准的总数：设备码登录 + 团队记忆提议 + 改角色申请。 */
  const pendingTotal = o => (o.pending?.devices ?? 0) + (o.pending?.proposals ?? 0) + (o.pending?.roleRequests ?? 0)
  const hasKill = k => Boolean(k && (k.global || k.owners?.length || k.bots?.length))

  function readFolded() {
    try {
      const v = JSON.parse(window.localStorage.getItem(NAV_FOLDED_KEY) ?? '[]')
      return Array.isArray(v) ? v.filter(x => typeof x === 'string') : []
    } catch {
      return []
    }
  }
  function writeFolded(list) {
    try {
      window.localStorage.setItem(NAV_FOLDED_KEY, JSON.stringify(list))
    } catch {
      /* 存不了就只在这个页面里有效 */
    }
  }

  function showShell() {
    clear(root)
    const adminLabel = h('span', { class: 'admin-name' })
    const updated = h('span', { class: 'updated muted', title: '总览、名录、待批准、广播详情每隔十几秒自动刷新；页面不可见时暂停' })
    const banner = h('div', { class: 'kill-banner-host' })
    const status = h('div', { class: 'status-host' })
    const nav = h('nav', { class: 'nav', 'aria-label': '页面' })
    const main = h('main', { class: 'main', id: 'view' })
    const toasts = h('div', { class: 'toasts', 'aria-live': 'polite' })
    // header.topbar 在宽屏里用 CSS 摊开（display: contents），品牌在侧栏顶、管理员信息在侧栏底；窄屏还是顶上一行
    const header = h(
      'header',
      { class: 'topbar' },
      h('div', { class: 'brand' }, logoEl() ?? h('span', { class: 'brand-mark', 'aria-hidden': 'true' }, [...brandName()][0]), h('strong', null, brandName()), h('span', { class: 'muted local-note' }, '只在本机')),
      h('div', { class: 'who' }, updated, adminLabel, button('退出', { onclick: () => logout() }))
    )
    const layout = h('div', { class: 'layout' }, h('div', { class: 'sidebar' }, header, nav), h('div', { class: 'content' }, status, main))
    root.append(banner, layout, toasts)
    shell = { adminLabel, updated, banner, status, nav, main, toasts, links: new Map() }
    // 紧急停止横幅在宽屏里吸在最上面，侧栏要让出它的高度
    if (typeof ResizeObserver !== 'undefined') new ResizeObserver(() => layout.style.setProperty('--banner-h', `${banner.offsetHeight}px`)).observe(banner)
    // 侧栏高度会在页面载入后变化（紧急停止横幅晚到、窗口变矮）：导航区尺寸一变，就把选中项重新滚到露出来，不然它会被压在底部渐隐区里
    if (typeof ResizeObserver !== 'undefined')
      new ResizeObserver(() => {
        const active = nav.querySelector('a.active')
        if (active) revealInNav(active)
      }).observe(nav)
    const folded = new Set(readFolded())
    for (const group of navGroups()) {
      const box = h('div', { class: `nav-group${folded.has(group.title) ? ' folded' : ''}`, role: 'group', 'aria-label': group.title })
      // 分组小标题（宽屏）：点一下折叠 / 展开这一组；当前页所在的条目折叠了也照样露着（CSS 里 .folded 不藏 .active）
      const title = h('button', { type: 'button', class: 'nav-group-title', 'aria-expanded': String(!folded.has(group.title)) }, group.title)
      title.addEventListener('click', () => {
        const now = box.classList.toggle('folded')
        title.setAttribute('aria-expanded', String(!now))
        if (now) folded.add(group.title)
        else folded.delete(group.title)
        writeFolded([...folded])
      })
      box.append(title)
      for (const view of group.views) {
        // 文字在前、徽标在后、图标最后：DOM 里条目的第一个子节点还是名字；图标靠 CSS 排到最左（order: -1）
        const a = h('a', { href: `#/${view.id}`, 'data-view': view.id }, view.title, h('span', { class: 'nav-badge', hidden: true }), navIcon(view.id))
        shell.links.set(view.id, a)
        box.append(a)
      }
      nav.append(box)
    }
    paintOverview()
    markUpdated()
    startPolling()
    route(true)
    // 显示名晚一点到：到了以后静默刷新一次当前页面，把 id 换成「显示名 + id」
    void refreshNames().then(changed => {
      if (changed && shell && !isDialogOpen()) current?.controller?.refresh?.({ silent: true })
    })
  }

  function markUpdated() {
    if (shell) shell.updated.textContent = `已更新于 ${fmtClock(now())}`
  }
  onPanelLoaded(markUpdated)

  /** 角色清单（给页面里的下拉框和中文名用）；管理员在「角色」页改了以后会重新读。 */
  let roles = []
  async function loadRoles(force = false) {
    if (force || roles.length === 0) {
      try {
        roles = (await api.get('roles')).roles
        setRoleCatalog(roles)
      } catch {
        /* 读不到就用旧版写死的名字 */
      }
    }
    return roles
  }

  async function refreshNames() {
    void loadRoles()
    try {
      const { bots } = await api.get('bots')
      setOwnerNames(new Map(bots.filter(b => b.ownerName).map(b => [b.owner, b.ownerName])))
      const next = new Map(bots.filter(b => b.displayName).map(b => [b.id, b.displayName]))
      const changed = next.size !== botNames.size || [...next].some(([id, name]) => botNames.get(id) !== name)
      botNames.clear()
      for (const [id, name] of next) botNames.set(id, name)
      return changed
    } catch {
      return false /* 拿不到就只显示 id */
    }
  }

  function paintOverview() {
    if (!shell || !overview) return
    const admin = overview.admin
    shell.adminLabel.textContent = ''
    append(shell.adminLabel, [`管理员：${admin?.name ?? '?'}`, admin?.canApproveMemory ? ' · 记忆审批人' : ''])
    shell.adminLabel.title = shell.adminLabel.textContent // 侧栏里名字单行省略，悬停看全名

    const k = overview.kill
    clear(shell.banner)
    clear(shell.status)
    if (hasKill(k)) {
      const parts = []
      if (k.global) parts.push('全局停止（所有 bot 之间的消息都已暂停）')
      if (k.owners?.length) parts.push(`按人停止 ${k.owners.length} 个：${k.owners.map(x => personLabel(x.target, x.targetName)).join('、')}`)
      if (k.bots?.length) parts.push(`按 bot 停止 ${k.bots.length} 个：${k.bots.map(x => x.target).join('、')}`)
      shell.banner.append(h('div', { class: 'kill-banner', role: 'status' }, h('strong', null, '⚠ 紧急停止生效中：'), parts.join('；'), ' ', h('a', { href: '#/kill' }, '去处理')))
    }
    // 全局状态条：有要处理的事就列出来，点一下直达
    const chips = []
    const pendingN = pendingTotal(overview)
    if (pendingN) chips.push(h('a', { class: 'chip warn', href: '#/pending' }, `${pendingN} 项待批准`))
    if (overview.pending?.workItemsWaiting > 0) chips.push(h('a', { class: 'chip warn', href: '#/board/waiting_human' }, `${overview.pending.workItemsWaiting} 个需求等你确认`))
    if (overview.pending?.workItemsWaitingMerge > 0) chips.push(h('a', { class: 'chip warn', href: '#/board/waiting_human' }, `${overview.pending.workItemsWaitingMerge} 个等你下合并命令`))
    if (overview.pending?.gates > 0) chips.push(h('a', { class: 'chip warn', href: '#/gates' }, `${overview.pending.gates} 个关卡等你确认`))
    if (overview.deadLetters) chips.push(h('a', { class: 'chip warn', href: '#/dead' }, `${overview.deadLetters} 条死信`))
    if (overview.breakers) chips.push(h('a', { class: 'chip warn', href: '#/dead' }, `${overview.breakers} 个熔断`))
    if (overview.inbox?.unread) chips.push(h('a', { class: 'chip info', href: '#/inbox' }, `${overview.inbox.unread} 条收件箱未读`))
    if (hasKill(k)) chips.unshift(h('a', { class: 'chip bad', href: '#/kill' }, '紧急停止中'))
    if (chips.length) shell.status.append(h('div', { class: 'status-bar', role: 'status', 'aria-label': '需要处理' }, h('span', { class: 'muted' }, '需要处理：'), chips))
    const counts = {
      pending: pendingTotal(overview),
      dead: (overview.deadLetters ?? 0) + (overview.breakers ?? 0),
      inbox: overview.inbox?.unread ?? 0,
      gates: overview.pending?.gates ?? 0,
      kill: hasKill(k) ? '!' : 0
    }
    for (const view of views) {
      const badgeEl = shell.links.get(view.id)?.querySelector('.nav-badge')
      if (!badgeEl) continue
      const n = view.badge ? counts[view.badge] : 0
      badgeEl.textContent = n ? String(n) : ''
      badgeEl.hidden = !n
      badgeEl.className = `nav-badge ${view.badge === 'kill' ? 'bad' : ''}`.trim()
    }
  }

  async function refreshOverview() {
    try {
      overview = await api.get('overview')
      paintOverview()
      markUpdated()
    } catch {
      /* 登录失效会在 api 里处理；其他错误等下一次 */
    }
    return overview
  }

  function startPolling() {
    stopPolling()
    if (!pollMs) return
    pollTimer = setInterval(() => void tick(), pollMs)
  }

  /** 定时刷新一次：页面看不见（切到别的标签页）时不打扰母舰；看得见了立刻补一次。 */
  async function tick() {
    if (!shell || document.hidden) return
    await Promise.all([refreshOverview(), refreshNames()])
    if (current?.view.autoRefresh && !isDialogOpen()) current.controller?.refresh?.({ silent: true })
  }
  const onVisible = () => {
    if (!document.hidden && pollTimer) void tick()
  }
  document.addEventListener('visibilitychange', onVisible)

  // ---------- 页面切换 ----------
  const ctx = {
    api,
    now,
    livePollMs,
    openDialog,
    infoDialog,
    toast,
    refreshOverview,
    loadRoles,
    get overview() {
      return overview
    },
    /** bot 的显示名（没有就是 id）。 */
    botName: id => botNames.get(id) ?? id,
    hasBotName: id => botNames.has(id),
    get admin() {
      return overview?.admin ?? { name: '?', canApproveMemory: false }
    },
    navigate: id => navigate(id)
  }

  /** 当前页的导航项在侧栏（竖着滚）或窄屏标签（横着滚）的可见范围外时，把导航自己滚到能看见它；不带动整个页面滚。 */
  const FADE = 28
  function revealInNav(link) {
    const box = shell.nav
    const a = link.getBoundingClientRect()
    const b = box.getBoundingClientRect()
    const above = (link.previousElementSibling?.matches('.nav-group-title') ? link.previousElementSibling : link).getBoundingClientRect() // 组里第一项：连小标题一起露出来
    if (a.bottom > b.bottom - FADE) box.scrollTop += a.bottom - (b.bottom - FADE) // 侧栏导航上下有渐隐区，露出来的位置要在渐隐区之外
    else if (above.top < b.top + FADE) box.scrollTop -= b.top + FADE - above.top
    if (a.right > b.right) box.scrollLeft += a.right - b.right + 8
    else if (a.left < b.left) box.scrollLeft -= b.left - a.left + 8
  }

  /** force：重新挂载当前页面（刚登录、点了当前页面的导航）；否则同一个页面不重复挂载（hashchange 可能连着来两次）。 */
  function route(force = false) {
    if (!shell) return
    const [id = 'overview', rawArg] = (location.hash.replace(/^#\/?/, '') || 'overview').split('/')
    const view = views.find(v => v.id === id) ?? views[0]
    let arg
    try {
      arg = rawArg === undefined ? undefined : decodeURIComponent(rawArg)
    } catch {
      arg = rawArg
    }
    if (force !== true && current?.view === view && current.arg === arg && shell.main.contains(current.host)) return
    for (const [vid, link] of shell.links) {
      const on = vid === view.id || Boolean(view.hidden && vid === ({ bot: 'bots', conversation: 'conversations', broadcast: 'broadcasts' })[view.id])
      link.classList.toggle('active', on)
      if (on) {
        link.setAttribute('aria-current', 'page')
        revealInNav(link)
      } else link.removeAttribute('aria-current')
    }
    document.title = `${view.title} · ${brandName()}`
    document.documentElement.scrollTop = 0 // 侧栏一直在，不用先滚回顶部就能点导航：换了页就从顶部看起
    clear(shell.main)
    shell.main.append(h('h1', { class: 'view-title' }, view.hidden && arg ? `${view.title}：${arg}` : view.title))
    const host = h('div', { class: 'view-body', 'data-view': view.id })
    shell.main.append(host)
    current = { view, arg, host, controller: view.mount(ctx, host, arg) }
  }

  function navigate(id) {
    const target = `#/${id}`
    if (location.hash === target) route(true)
    else location.hash = target
  }

  const onHashChange = () => route()
  window.addEventListener('hashchange', onHashChange)

  return {
    api,
    ctx,
    navigate,
    /** 页面加载时调用：有令牌就先试一下，没有就显示登录。 */
    async start() {
      await loadBranding()
      token = store.get()
      if (!token) return showLogin()
      clear(root).append(h('p', { class: 'loading boot', role: 'status' }, '正在连接母舰…'))
      loggingIn = true
      try {
        overview = await api.get('overview')
        loggingIn = false
        showShell()
      } catch (err) {
        loggingIn = false
        if (err.status === 401) return logout('登录已失效，请重新登录')
        clear(root).append(
          h('main', { class: 'login' }, h('div', { class: 'login-card' }, h('h1', { class: 'brand-title' }, logoEl(), brandName()), h('p', { class: 'form-error', role: 'alert' }, err.message), h('div', { class: 'actions' }, button('退出', { onclick: () => logout() }), button('重试', { tone: 'primary', onclick: () => this.start() }))))
        )
      }
    },
    stop() {
      stopPolling()
      stopSelects()
      window.removeEventListener('hashchange', onHashChange)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }
}
