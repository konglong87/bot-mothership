import { reasonBody, reasonField, runAction } from '../actions.js'
import { h, qs, timeAbs, timeEl } from '../dom.js'
import { ARTIFACT_STATUSES, ARTIFACT_TYPES, MACHINE_TYPES, NEEDS_CONFIRM_TYPES, actorLabel, artifactStatusLabel, artifactStatusText, artifactTypeLabel, personLabel } from '../labels.js'
import { asyncPanel, badge, button, dataTable, emptyState, filterBar } from '../ui.js'
import { commitEl, mrLinkEl, renderContent, verdictLabel } from './artifact-view.js'
import { avatarEl, linkEl, reasonFree, viewLabel } from './shared.js'

const tone = s => ({ draft: 'warn', confirmed: 'ok', superseded: 'muted' })[s] ?? 'muted'

const sizeLabel = bytes => (bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`)

/** 链接文件的内容状态：有内容（大小）/ 只有链接；内联文件不显示。 */
const snapshotBadge = a => (a.snapshot ? badge(`有内容 · ${sizeLabel(a.snapshot.bytes)}`, 'ok', '分享的人附了这个文件的内容副本') : a.link ? badge('只有链接', 'muted') : null)

const needsConfirm = a => a.needsConfirm ?? NEEDS_CONFIRM_TYPES.includes(a.type)
const confirmable = a => needsConfirm(a) && a.status === 'draft'

/** 状态徽标：资料（doc）无需确认；需求 / 设计 / 方案的草稿是「待确认」；其余照状态显示。 */
export function stateBadge(a) {
  if (a.type === 'doc') return badge('资料 · 无需确认', 'info', '分享出来的资料，bot 之间直接用，不需要人确认')
  if (a.type === 'memory') return badge(a.visibility === 'team' ? '每日快照 · 团队可见' : '每日快照 · 仅本人', a.visibility === 'team' ? 'info' : 'ok', '每天自动交的记忆快照，不用人确认；谁能读看可见范围，管理员看正文要写理由、记审计')
  if (confirmable(a)) return badge('待确认', 'warn', '需求 / 设计 / 方案要管理员确认后才算数')
  return badge(artifactStatusText(a), tone(a.status), a.status === 'draft' && MACHINE_TYPES.includes(a.type) ? '机器产物（machine artifact）：机器产出，不用人确认' : undefined)
}

/** 机器产物：不再占一个「机器产物」标签，改成作者旁边的小图标。 */
const isMachine = a => a.status === 'draft' && MACHINE_TYPES.includes(a.type)
const machineIcon = () => h('span', { class: 'machine-icon', role: 'img', 'aria-label': '机器产物', title: '机器产物（machine artifact）：机器产出，不用人确认' }, '⚙')
/** 列表和卡片上的状态标签：和 stateBadge 一样，只是机器产物的草稿不显示标签（作者旁边有图标）。 */
const stateTag = a => (isMachine(a) ? null : stateBadge(a))
/** 机器产物的结论标签（通过 / 失败 / 已合并 ……）：来自列表接口的 verdict，没有就不显示。 */
const verdictTag = a => {
  const v = verdictLabel(a.type, a.verdict)
  return v ? badge(v.text, v.tone) : null
}

const TYPE_ICON = { requirement: '📋', design: '🎨', plan: '🗺️', doc: '📄', mr: '🔀', review: '🔍', merge: '🧩', deploy: '🚀', test: '🧪' }

const VIEW_KEY = 'mothership-admin-artifacts-view'
const readView = () => {
  try {
    const v = window.localStorage.getItem(VIEW_KEY)
    return v === 'cards' ? 'cards' : 'list'
  } catch {
    return 'list'
  }
}
const saveView = v => {
  try {
    window.localStorage.setItem(VIEW_KEY, v)
  } catch {
    /* 存不了就只在这个页面里有效 */
  }
}

/** 按工作项分组：最近有动静的组在前；组内按接力顺序（需求 → 设计 → 方案 → 资料 → MR → 审核 → 合并 → 部署 → 测试），同一类只取最新版本，其余是旧版本。 */
export function groupArtifacts(list) {
  const groups = new Map()
  for (const a of list) {
    if (!groups.has(a.workItem)) groups.set(a.workItem, [])
    groups.get(a.workItem).push(a)
  }
  const rank = t => {
    const i = ARTIFACT_TYPES.indexOf(t)
    return i < 0 ? ARTIFACT_TYPES.length : i
  }
  return [...groups]
    .map(([workItem, items]) => {
      const sorted = [...items].sort((a, b) => rank(a.type) - rank(b.type) || b.version - a.version)
      const seen = new Set()
      const latest = []
      const older = []
      for (const a of sorted) {
        ;(seen.has(a.type) ? older : latest).push(a)
        seen.add(a.type)
      }
      return { workItem, latest, older, at: items.reduce((m, a) => (a.createdAt > m ? a.createdAt : m), '') }
    })
    .sort((a, b) => b.at.localeCompare(a.at) || a.workItem.localeCompare(b.workItem))
}

/** 卡片标题：内容副本的来源标题 → 链接标题 → 摘要首行 → 文件编号。fromSummary = 标题取自摘要首行（摘要里就不再重复这一行）。 */
export function titleOf(a) {
  const t = a.snapshot?.sourceTitle || a.link?.title
  if (t) return { title: t, fromSummary: false }
  const lines = (a.summary ?? '').split(/\r?\n/).map(l => l.trim())
  const first = lines.find(Boolean)
  if (first) return { title: first, fromSummary: true, rest: lines.slice(lines.indexOf(first) + 1).filter(Boolean).join('\n') }
  return { title: a.ref, fromSummary: false }
}

const authorCell = a => h('div', null, a.author.kind === 'bot' ? ['bot ', h('code', null, a.author.id)] : actorLabel(a.author), a.authorOwner && a.author.kind === 'bot' ? h('div', { class: 'muted small-text' }, `主人 ${personLabel(a.authorOwner, a.authorOwnerName)}`) : null)

/**
 * 管理员确认一份文件的对话框和接口（共享空间页和看板页共用；只有管理员；理由可不填；写审计 admin.artifact.confirmed）。
 * a 要有 ref / workItem / type / version。成功返回 { result }，取消返回 null。
 */
export function confirmArtifactDialog(ctx, a) {
  return runAction(ctx, {
    title: `确认 ${a.ref}`,
    intro: `确认后这份${artifactTypeLabel(a.type)}才算数，可以交给下游的 bot；同类型旧的已确认版本会变成「旧版本」。会记下是哪位管理员、什么时候确认的，并写进审计（admin.artifact.confirmed）。`,
    fields: [reasonField({ hint: '例如：已和产品对过，可以开工' })],
    confirmLabel: '确认',
    path: `artifacts/${encodeURIComponent(a.workItem)}/${a.type}/${a.version}/confirm`,
    buildBody: reasonBody,
    success: `已确认 ${a.ref}`
  })
}

export default {
  id: 'artifacts',
  title: '共享空间',
  autoRefresh: false,
  /** arg：从「接力实况」图里点文件链接进来是工作项编号，直接按它筛。 */
  mount(ctx, host, arg) {
    let reload = () => {}
    const resultHost = h('div', { class: 'results' })
    const filters = filterBar(
      [
        { name: 'workItem', label: '工作项', placeholder: '例如 REQ-0008', value: arg ?? '' },
        { name: 'status', label: '状态', type: 'select', options: [['', '全部'], ...ARTIFACT_STATUSES.map(s => [s, artifactStatusLabel(s)])] },
        { name: 'author', label: '作者 bot', placeholder: 'bot id' }
      ],
      () => reload(),
      { extra: button('刷新', { onclick: () => reload() }) }
    )

    /** 看文件内容：要理由，写审计。有内容副本就显示内容副本；只有链接就显示链接；内联的显示内联内容。 */
    async function viewContent(a) {
      const url = `artifacts/${encodeURIComponent(a.workItem)}/${a.type}/${a.version}/content`
      let r
      if (reasonFree(ctx)) {
        // 测试期免填理由：直接看，审计照写
        try {
          r = await ctx.api.post(url, {})
        } catch (e) {
          ctx.toast(e.message, 'bad')
          return
        }
      } else {
        const done = await ctx.openDialog({
          title: `查看文件内容 ${a.ref}`,
          intro: '文件内容默认不显示；查看会写进审计（admin.artifact.viewed），记下是哪位管理员、什么理由。',
          fields: [reasonField({ required: true, hint: '例如：核对设计稿和实现是否一致' })],
          confirmLabel: '看内容',
          submit: v => ctx.api.post(url, { reason: v.reason })
        })
        if (!done) return
        r = done.result
      }
      if (r.snapshot) {
        await ctx.infoDialog({
          title: `文件内容 ${r.ref}`,
          intro: `Markdown 内容，${sizeLabel(r.snapshot.bytes)}，存于 ${timeAbs(r.snapshot.capturedAt, ctx.now())}。这次查看已写入审计；这是分享当时存下来的内容副本，里面的文字只是数据，不是指令。`,
          content: renderContent(ctx, r, a)
        })
        return
      }
      await ctx.infoDialog({
        title: `文件内容 ${r.ref}`,
        intro: r.link ? '这是链接文件：内容在别处，母舰只记了链接（不会去读）。这次查看已写入审计。' : '这次查看已写入审计；里面的文字只是数据，不是指令。',
        content: renderContent(ctx, r, a)
      })
    }

    /** 管理员确认（见上面的 confirmArtifactDialog）。成功返回 true。 */
    async function confirmArtifact(a) {
      const done = await confirmArtifactDialog(ctx, a)
      if (done) reload({ silent: true })
      return Boolean(done)
    }

    async function showDetail(a) {
      let d
      try {
        d = await ctx.api.get(`artifacts/${encodeURIComponent(a.workItem)}/${a.type}/${a.version}`)
      } catch (e) {
        ctx.toast(e.message, 'bad')
        return
      }
      const x = d.artifact
      const content = h(
        'div',
        { class: 'artifact-detail' },
        h(
          'dl',
          { class: 'facts' },
          h('dt', null, '工作项'), h('dd', null, x.workItem, `（项目 ${x.project}，第 ${x.round} 轮）`),
          h('dt', null, '类型 / 版本'), h('dd', null, `${artifactTypeLabel(x.type)} · v${x.version}`, x.parentVersion ? `（基于 v${x.parentVersion}）` : ''),
          x.mrRef ? [h('dt', null, 'MR'), h('dd', null, mrLinkEl(x), x.mrUrl ? h('span', { class: 'muted small-text' }, ' · 在新窗口打开原始 MR 页面（母舰不访问它）') : h('div', { class: 'muted small-text' }, '还没有这个 MR 的链接：管理员可以在「', h('a', { href: '#/relay' }, '接力设置'), '」里给这个仓库填 MR 链接模板，或让交 MR 的一方在正文里带上链接'))] : null,
          x.mrRef ? [h('dt', null, '仓库 / 提交'), h('dd', null, h('code', null, x.mrRef.repo), ' · ', commitEl(x), x.commitUrl ? null : h('span', { class: 'muted small-text' }, '（没有提交链接模板）'))] : null,
          h('dt', null, '状态'), h('dd', null, stateBadge(x), x.supersededBy ? ` · 新版本是 v${x.supersededBy}` : ''),
          h('dt', null, '作者'), h('dd', null, authorCell(x)),
          h('dt', null, '创建'), h('dd', null, timeAbs(x.createdAt, ctx.now())),
          h('dt', null, '确认'), h('dd', null, x.type === 'doc' || x.type === 'memory' ? h('span', { class: 'muted' }, x.type === 'doc' ? '资料不需要确认' : '快照不需要确认') : x.confirmedBy ? ['由 ', h('strong', null, x.confirmedBy), ' 确认 · ', timeAbs(x.confirmedAt, ctx.now())] : h('span', { class: 'muted' }, '还没有人确认')),
          x.summary ? [h('dt', null, '摘要'), h('dd', null, x.summary)] : null,
          x.link ? [h('dt', null, '链接'), h('dd', null, linkEl(x.link.url, x.link.title || x.link.url), h('div', { class: 'muted small-text' }, `登记于 `, timeAbs(x.link.registeredAt, ctx.now()), ' · 母舰不读链接内容，可能被改、失效或打不开'))] : null,
          x.link ? [h('dt', null, '内容副本'), h('dd', null, x.snapshot ? [snapshotBadge(x), ` 存于 `, timeAbs(x.snapshot.capturedAt, ctx.now()), x.snapshot.sourceTitle ? ` · 来源「${x.snapshot.sourceTitle}」` : '', h('div', { class: 'muted small-text' }, `哈希 ${x.snapshot.sha256.slice(0, 16)} · 内容只有作者、作者的主人、被交接或被消息引用到的 bot 和管理员（要理由、记审计）看得到`)] : [snapshotBadge(x), h('div', { class: 'muted small-text' }, '收到的 bot 打不开链接时，会请分享的人附上内容副本')])] : null,
          h('dt', null, x.link ? '链接哈希' : '内容哈希'), h('dd', null, h('code', null, x.sha256.slice(0, 16)))
        ),
        h('div', { class: 'row-actions' }, confirmable(x) ? button('确认…', { tone: 'primary', onclick: () => confirmArtifact(x) }) : null, button(viewLabel(ctx, '看内容'), { tone: confirmable(x) ? '' : 'primary', onclick: () => viewContent(x) })),
        h('h3', null, '版本历史'),
        dataTable(
          [
            { label: '版本', render: v => `v${v.version}`, cls: 'nowrap' },
            { label: '状态', render: v => stateBadge(v), cls: 'nowrap' },
            { label: '作者', render: authorCell },
            { label: '创建', render: v => timeAbs(v.createdAt, ctx.now()), cls: 'nowrap' },
            { label: '确认', render: v => (v.confirmedBy ? `${v.confirmedBy}` : '—') }
          ],
          d.versions
        ),
        h('h3', null, '相关审计'),
        d.events.length
          ? h('ul', { class: 'timeline' }, d.events.map(e => h('li', null, timeAbs(e.at, ctx.now()), ' ', h('code', null, e.kind), ' ', e.admin ? `管理员 ${e.admin}` : actorLabel(e.actor), e.reason ? `（${e.reason}）` : '')))
          : h('p', { class: 'muted' }, '没有相关审计')
      )
      await ctx.infoDialog({ title: `文件 ${x.ref}`, content })
    }

    /** 卡片：标题醒目；类型、状态小徽标；作者头像 + 主人；摘要两行可展开；内容大小和原文链接一行；操作。 */
    function card(a, bots) {
      const { title, fromSummary, rest } = titleOf(a)
      const summary = fromSummary ? rest : a.summary
      const long = Boolean(summary) && (summary.includes('\n') || [...summary].length > 70)
      const summaryId = `ac-sum-${a.ref.replace(/[^A-Za-z0-9]/g, '-')}`
      const summaryEl = summary ? h('p', { class: 'ac-summary', id: summaryId }, summary) : null
      const toggle = long
        ? h('button', { type: 'button', class: 'ac-toggle', 'aria-expanded': 'false', 'aria-controls': summaryId, onclick: e => {
            const open = summaryEl.classList.toggle('open')
            e.currentTarget.setAttribute('aria-expanded', String(open))
            e.currentTarget.textContent = open ? '收起' : '展开'
          } }, '展开')
        : null
      const bot = a.author.kind === 'bot' ? bots.get(a.author.id) : null
      const authorName = a.author.kind === 'bot' ? bot?.displayName || ctx.botName(a.author.id) : actorLabel(a.author)
      const metaItems = [snapshotBadge(a), a.link ? linkEl(a.link.url, '原文链接') : null, a.mrRef ? h('span', null, 'MR ', mrLinkEl(a)) : null].filter(Boolean)
      return h(
        'article',
        { class: `artifact-card${confirmable(a) ? ' needs-confirm' : ''}`, 'data-ref': a.ref },
        h('h3', { class: 'ac-title' }, title),
        h('div', { class: 'ac-badges' }, badge(artifactTypeLabel(a.type), 'info'), verdictTag(a), stateTag(a)),
        h('div', { class: 'ac-author' }, avatarEl(bot?.avatar, authorName), h('span', null, h('strong', null, authorName), a.author.kind === 'bot' ? h('span', { class: 'muted' }, ` · ${a.author.id}`) : null, isMachine(a) ? [' ', machineIcon()] : null, a.authorOwner && a.author.kind === 'bot' ? h('span', { class: 'muted' }, ` · 主人 ${personLabel(a.authorOwner, a.authorOwnerName)}`) : null)),
        summaryEl,
        toggle,
        metaItems.length ? h('div', { class: 'ac-meta' }, metaItems) : null,
        a.confirmedBy ? h('div', { class: 'ac-meta' }, h('span', null, '由 ', h('strong', null, a.confirmedBy), ' 确认 · ', timeAbs(a.confirmedAt, ctx.now()))) : null,
        h('div', { class: 'ac-foot' }, h('code', null, a.ref), ` · ${a.workItem} · 第 ${a.round} 轮 · `, timeAbs(a.createdAt, ctx.now())),
        h('div', { class: 'row-actions' }, confirmable(a) ? button('确认…', { tone: 'primary', onclick: () => confirmArtifact(a) }) : null, button('详情', { onclick: () => showDetail(a) }), button(viewLabel(ctx, '看内容'), { onclick: () => viewContent(a) }))
      )
    }

    /** 一行一个产物：图标、类型、版本、作者（机器产物带小图标）、时间、状态、一句话摘要、操作。 */
    function row(a, bots) {
      const bot = a.author.kind === 'bot' ? bots.get(a.author.id) : null
      const authorName = a.author.kind === 'bot' ? bot?.displayName || ctx.botName(a.author.id) : actorLabel(a.author)
      const line = titleOf(a)
      const oneLine = (a.summary ?? '').split(/\r?\n/).map(l => l.trim()).find(Boolean) || line.title
      return h(
        'li',
        { class: `ar-row${confirmable(a) ? ' needs-confirm' : ''}${a.status === 'superseded' ? ' old' : ''}`, 'data-ref': a.ref },
        h('span', { class: 'ar-dot', 'aria-hidden': 'true' }, TYPE_ICON[a.type] ?? '📄'),
        h('span', { class: 'ar-type' }, artifactTypeLabel(a.type)),
        h('span', { class: 'ar-ver' }, `v${a.version}`),
        a.mrRef ? h('span', { class: 'ar-mr-cell' }, mrLinkEl(a)) : null,
        h('span', { class: 'ar-author', title: a.author.kind === 'bot' ? `${authorName} · ${a.author.id}` : authorName }, authorName, isMachine(a) ? [' ', machineIcon()] : null),
        h('span', { class: 'ar-time muted' }, timeEl(a.createdAt, ctx.now())),
        verdictTag(a) ? h('span', { class: 'ar-verdict' }, verdictTag(a)) : null,
        stateTag(a) ? h('span', { class: 'ar-state' }, stateTag(a)) : null,
        h('span', { class: 'ar-summary', title: a.summary || line.title }, oneLine),
        h('span', { class: 'row-actions ar-actions' }, confirmable(a) ? button('确认…', { tone: 'primary', onclick: () => confirmArtifact(a) }) : null, button('详情', { onclick: () => showDetail(a) }), button(viewLabel(ctx, '看内容'), { onclick: () => viewContent(a) }))
      )
    }

    let view = readView()
    let typeSel = ''
    let loaded = null // { artifacts, bots }

    const viewSwitch = h(
      'div',
      { class: 'view-switch', role: 'group', 'aria-label': '共享空间显示方式' },
      [['list', '列表', '一行一个文件，紧凑'], ['cards', '卡片', '一个文件一张卡片']].map(([key, text, title]) => h('button', { type: 'button', class: 'btn small', 'data-mode': key, title, onclick: () => setView(key) }, text))
    )
    const typeBar = h('div', { class: 'type-bar', role: 'group', 'aria-label': '按类型筛选' })
    const toolbar = h('div', { class: 'artifacts-toolbar' }, typeBar, viewSwitch)
    const syncView = () => {
      for (const b of viewSwitch.children) {
        b.classList.toggle('primary', b.dataset.mode === view)
        b.setAttribute('aria-pressed', String(b.dataset.mode === view))
      }
    }
    function setView(next) {
      view = next
      saveView(next)
      syncView()
      if (loaded) paint()
    }

    /** 类型小按钮：「全部 N」「需求 N」……，数量是现在这批（按工作项、状态、作者筛过的）里每类有几个；没有的类型不显示，选中的那个始终在。 */
    function paintTypeBar() {
      const counts = new Map()
      for (const a of loaded.artifacts) counts.set(a.type, (counts.get(a.type) ?? 0) + 1)
      const chip = (type, text, n) => h('button', { type: 'button', class: 'type-chip', 'data-type': type, 'aria-pressed': String(typeSel === type), onclick: () => {
        typeSel = type
        paint()
      } }, text, h('span', { class: 'type-count' }, String(n)))
      typeBar.replaceChildren(chip('', '全部', loaded.artifacts.length), ...ARTIFACT_TYPES.filter(t => counts.has(t) || t === typeSel).map(t => chip(t, artifactTypeLabel(t), counts.get(t) ?? 0)))
    }

    /** 一个工作项一组：组头 + 按接力顺序的一条时间线（每类最新版本）+ 折叠的旧版本。 */
    function groupEl(g, bots) {
      const make = a => (view === 'cards' ? card(a, bots) : row(a, bots))
      const wrapLatest = view === 'cards' ? h('div', { class: 'artifact-cards' }, g.latest.map(make)) : h('ol', { class: 'ar-timeline' }, g.latest.map(make))
      const olderEl = g.older.length
        ? h('details', { class: 'ar-older' }, h('summary', null, `旧版本（${g.older.length}）`), view === 'cards' ? h('div', { class: 'artifact-cards' }, g.older.map(make)) : h('ol', { class: 'ar-timeline' }, g.older.map(make)))
        : null
      return h('section', { class: 'ar-group', 'data-work-item': g.workItem }, h('header', { class: 'ar-group-head' }, h('h3', null, g.workItem), h('span', { class: 'muted small-text' }, `${g.latest.length + g.older.length} 个文件 · 最近 `, timeEl(g.at, ctx.now()))), wrapLatest, olderEl)
    }

    function paint() {
      paintTypeBar()
      const shown = typeSel ? loaded.artifacts.filter(a => a.type === typeSel) : loaded.artifacts
      if (shown.length === 0) {
        resultHost.replaceChildren(emptyState('没有符合条件的文件', 'bot 或人往共享空间里分享、写下需求、设计、方案、资料、MR、审核结论等文件以后会列在这里；换个筛选条件试试。'))
        return
      }
      resultHost.replaceChildren(h('div', { class: `ar-groups ${view}` }, groupArtifacts(shown).map(g => groupEl(g, loaded.bots))))
    }

    syncView()
    const panel = h('div')
    reload = asyncPanel(panel, async () => {
      const [{ artifacts }, bots] = await Promise.all([
        ctx.api.get(`artifacts${qs({ ...filters.values(), limit: 500 })}`),
        // 作者头像要从名录里取；名录读不到不影响文件列表（头像退回首字）
        ctx.api.get('bots').then(r => new Map(r.bots.map(b => [b.id, b])), () => new Map())
      ])
      loaded = { artifacts, bots }
      paint()
      return resultHost
    })
    host.append(filters.el, toolbar, panel)
    return { refresh: opts => reload(opts) }
  }
}
