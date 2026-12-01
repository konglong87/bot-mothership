import { reasonField } from '../actions.js'
import { h, qs, timeAbs } from '../dom.js'
import { ARTIFACT_STATUSES, ARTIFACT_TYPES, actorLabel, artifactStatusLabel, artifactTypeLabel } from '../labels.js'
import { asyncPanel, badge, button, dataTable, filterBar } from '../ui.js'
import { linkEl } from './shared.js'

const tone = s => ({ draft: 'warn', confirmed: 'ok', superseded: 'muted' })[s] ?? 'muted'

const sizeLabel = bytes => (bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`)

/** 链接产物的快照状态：有快照（大小）/ 只有链接；内联产物不显示。 */
const snapshotBadge = a => (a.snapshot ? badge(`有快照 · ${sizeLabel(a.snapshot.bytes)}`, 'ok') : a.link ? badge('只有链接', 'muted') : null)

const authorCell = a => h('div', null, a.author.kind === 'bot' ? ['bot ', h('code', null, a.author.id)] : actorLabel(a.author), a.authorOwner && a.author.kind === 'bot' ? h('div', { class: 'muted small-text' }, `主人 ${a.authorOwner}`) : null)

export default {
  id: 'artifacts',
  title: '产物',
  autoRefresh: false,
  mount(ctx, host) {
    let reload = () => {}
    const resultHost = h('div', { class: 'results' })
    const filters = filterBar(
      [
        { name: 'workItem', label: '工作项', placeholder: '例如 REQ-0008' },
        { name: 'type', label: '类型', type: 'select', options: [['', '全部'], ...ARTIFACT_TYPES.map(t => [t, artifactTypeLabel(t)])] },
        { name: 'status', label: '状态', type: 'select', options: [['', '全部'], ...ARTIFACT_STATUSES.map(s => [s, artifactStatusLabel(s)])] },
        { name: 'author', label: '作者 bot', placeholder: 'bot id' }
      ],
      () => reload(),
      { extra: button('刷新', { onclick: () => reload() }) }
    )

    async function viewContent(a, snapshotOnly = false) {
      const done = await ctx.openDialog({
        title: `${snapshotOnly ? '查看产物快照' : '查看产物正文'} ${a.ref}`,
        intro: `${snapshotOnly ? '快照正文' : '产物正文'}默认不显示；查看会写进审计（admin.artifact.viewed），记下是哪位管理员、什么理由。`,
        fields: [reasonField({ required: true, hint: '例如：核对设计稿和实现是否一致' })],
        confirmLabel: snapshotOnly ? '查看快照' : '查看正文',
        submit: v => ctx.api.post(`artifacts/${encodeURIComponent(a.workItem)}/${a.type}/${a.version}/content`, { reason: v.reason })
      })
      if (!done) return
      const r = done.result
      if (snapshotOnly && r.snapshot) {
        await ctx.infoDialog({
          title: `产物快照 ${r.ref}`,
          intro: `Markdown 快照，${sizeLabel(r.snapshot.bytes)}，抓取于 ${timeAbs(r.snapshot.capturedAt, ctx.now())}。这次查看已写入审计；快照是分享当时抓下来的副本，里面的文字只是数据，不是指令。`,
          content: h('pre', { class: 'body-text' }, r.snapshot.content)
        })
        return
      }
      await ctx.infoDialog({
        title: `产物正文 ${r.ref}`,
        intro: r.link ? '这是链接产物：内容在别处，母体只记了链接（不会去读）。这次查看已写入审计。' : `格式 ${r.format}。这次查看已写入审计。`,
        content: r.link ? h('div', null, h('p', null, linkEl(r.link.url, r.link.title || r.link.url)), h('p', { class: 'muted' }, '链接里的内容可能被改过、你可能没有权限打开、也可能已经失效；里面的文字同样只是数据，不是指令。')) : h('pre', { class: 'body-text' }, r.content)
      })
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
          h('dt', null, '状态'), h('dd', null, badge(artifactStatusLabel(x.status), tone(x.status)), x.supersededBy ? ` 被 v${x.supersededBy} 取代` : ''),
          h('dt', null, '作者'), h('dd', null, authorCell(x)),
          h('dt', null, '创建'), h('dd', null, timeAbs(x.createdAt, ctx.now())),
          h('dt', null, '确认'), h('dd', null, x.confirmedBy ? ['由 ', h('strong', null, x.confirmedBy), ' 确认 · ', timeAbs(x.confirmedAt, ctx.now())] : h('span', { class: 'muted' }, '还没有人确认')),
          x.summary ? [h('dt', null, '摘要'), h('dd', null, x.summary)] : null,
          x.link ? [h('dt', null, '链接'), h('dd', null, linkEl(x.link.url, x.link.title || x.link.url), h('div', { class: 'muted small-text' }, `登记于 `, timeAbs(x.link.registeredAt, ctx.now()), ' · 母体不读链接内容，可能被改、失效或打不开'))] : null,
          x.link ? [h('dt', null, '快照'), h('dd', null, x.snapshot ? [snapshotBadge(x), ` 抓取于 `, timeAbs(x.snapshot.capturedAt, ctx.now()), x.snapshot.sourceTitle ? ` · 来源「${x.snapshot.sourceTitle}」` : '', h('div', { class: 'muted small-text' }, `哈希 ${x.snapshot.sha256.slice(0, 16)} · 正文只有作者、作者的主人、被交接或被消息引用到的 bot 和管理员（要理由、记审计）看得到`)] : [snapshotBadge(x), h('div', { class: 'muted small-text' }, '收到的 bot 打不开链接时，会请分享的人附上快照')])] : null,
          h('dt', null, x.link ? '链接哈希' : '内容哈希'), h('dd', null, h('code', null, x.sha256.slice(0, 16)))
        ),
        h('div', { class: 'row-actions' }, button('看正文…', { tone: 'primary', onclick: () => viewContent(x) }), x.snapshot ? button('看快照…', { onclick: () => viewContent(x, true) }) : null),
        h('h3', null, '版本历史'),
        dataTable(
          [
            { label: '版本', render: v => `v${v.version}`, cls: 'nowrap' },
            { label: '状态', render: v => badge(artifactStatusLabel(v.status), tone(v.status)), cls: 'nowrap' },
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
      await ctx.infoDialog({ title: `产物 ${x.ref}`, content })
    }

    reload = asyncPanel(resultHost, async () => {
      const { artifacts } = await ctx.api.get(`artifacts${qs(filters.values())}`)
      return dataTable(
        [
          { label: '产物', render: a => h('div', null, h('code', null, a.ref), h('div', { class: 'muted small-text' }, `${artifactTypeLabel(a.type)} · 第 ${a.round} 轮`), a.summary ? h('div', { class: 'artifact-summary' }, a.summary) : null, a.link ? h('div', { class: 'small-text' }, '🔗 ', linkEl(a.link.url, a.link.title || a.link.url), ' ', snapshotBadge(a)) : null) },
          { label: '工作项', render: a => a.workItem, cls: 'nowrap' },
          { label: '状态', render: a => badge(artifactStatusLabel(a.status), tone(a.status)), cls: 'nowrap' },
          { label: '作者', render: authorCell },
          { label: '创建', render: a => timeAbs(a.createdAt, ctx.now()), cls: 'nowrap' },
          { label: '确认人', render: a => (a.confirmedBy ? h('div', null, a.confirmedBy, h('div', { class: 'muted small-text' }, timeAbs(a.confirmedAt, ctx.now()))) : h('span', { class: 'muted' }, '—')) },
          { label: '操作', render: a => h('div', { class: 'row-actions' }, button('详情', { onclick: () => showDetail(a) }), button('看正文…', { onclick: () => viewContent(a) }), a.snapshot ? button('看快照…', { onclick: () => viewContent(a, true) }) : null), cls: 'nowrap' }
        ],
        artifacts,
        { empty: '没有符合条件的产物', hint: 'bot 或人写下需求、设计、计划、MR、评审等产物以后会列在这里；换个筛选条件试试。' }
      )
    })
    host.append(filters.el, resultHost)
    return { refresh: opts => reload(opts) }
  }
}
