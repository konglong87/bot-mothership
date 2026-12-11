import { fmtTime, h } from '../dom.js'
import { tagsInput } from '../scope.js'
import { asyncPanel, badge, button, section } from '../ui.js'

const ENVS_NOT_PROD = /^(prod|production|prd|live|release|online)$/i

/** 一个仓库一张卡：开关、测试分支、环境、两个关卡、两个轮数。改了点「保存」，马上生效，写审计。 */
function repoCard(ctx, r, reload) {
  const error = h('p', { class: 'form-error', role: 'alert' })
  const id = key => `relay-${r.repo.replace(/[^A-Za-z0-9]/g, '-')}-${key}`
  const field = (key, label, input, hint) => h('label', { class: 'relay-field', for: id(key) }, h('span', { class: 'relay-field-label' }, label), input, hint ? h('span', { class: 'relay-field-hint' }, hint) : null)
  const enabled = h('input', { id: id('enabled'), name: 'enabled', type: 'checkbox' })
  enabled.checked = r.enabled
  const testBranch = h('input', { id: id('testBranch'), name: 'testBranch', type: 'text', value: r.testBranch, autocomplete: 'off' })
  const env = h('input', { id: id('env'), name: 'env', type: 'text', value: r.env, autocomplete: 'off' })
  // 有交付卡的仓库：测试分支和测试环境以卡为准，这里只读，保存时也不再提交这两项
  if (r.card) testBranch.readOnly = env.readOnly = true
  const fromCard = () => h('span', null, `来自交付卡 r${r.card?.rev}　`, h('a', { href: `#/delivery-cards/${encodeURIComponent(r.repo)}` }, '去仓库交付设置修改'))
  const select = (key, value, options) => {
    const el = h('select', { id: id(key), name: key }, options.map(([v, t]) => h('option', { value: v }, t)))
    el.value = value
    return el
  }
  const gateMerge = select('gateMerge', r.gates.merge, [['human', '要人确认（默认）'], ['auto', '自动放行']])
  const gateDeploy = select('gateDeploy', r.gates.deploy, [['auto', '自动（默认）'], ['human', '要人确认']])
  const roundsReview = h('input', { id: id('roundsReview'), name: 'roundsReview', type: 'number', min: 1, step: 1, value: r.rounds.review ?? '', placeholder: '不填 = 沿用全局审核轮数' })
  const roundsTest = h('input', { id: id('roundsTest'), name: 'roundsTest', type: 'number', min: 1, step: 1, value: r.rounds.test })
  const timeoutSec = h('input', { id: id('routedTimeoutSec'), name: 'routedTimeoutSec', type: 'number', min: 1, step: 1, value: r.routedTimeoutSec ?? '', placeholder: '不填 = 全局超时' })
  const mrTpl = h('input', { id: id('mrUrlTemplate'), name: 'mrUrlTemplate', type: 'text', value: r.mrUrlTemplate ?? '', autocomplete: 'off', placeholder: 'https://…/{repo}/merge_requests/{mrId}' })
  const commitTpl = h('input', { id: id('commitUrlTemplate'), name: 'commitUrlTemplate', type: 'text', value: r.commitUrlTemplate ?? '', autocomplete: 'off', placeholder: 'https://…/{repo}/commit/{sha}' })
  const tags = tagsInput(r.tags ?? [], `tags-${r.repo}`)
  const reason = h('input', { id: id('reason'), name: 'reason', type: 'text', maxlength: 300, autocomplete: 'off', placeholder: '例如：先在测试仓库试跑' })

  async function save() {
    error.textContent = ''
    if (!r.card && !testBranch.value.trim()) return void (error.textContent = '测试分支不能是空的')
    if (!r.card && ENVS_NOT_PROD.test(env.value.trim())) return void (error.textContent = '生产环境永远不在接力链路里，请填测试环境的名字')
    const rt = Number(roundsTest.value)
    if (!Number.isInteger(rt) || rt < 1) return void (error.textContent = '测试轮数要是不小于 1 的整数')
    const rr = roundsReview.value.trim() === '' ? null : Number(roundsReview.value)
    if (rr !== null && (!Number.isInteger(rr) || rr < 1)) return void (error.textContent = '审核轮数要是不小于 1 的整数（或留空）')
    const ts = timeoutSec.value.trim() === '' ? null : Number(timeoutSec.value)
    if (ts !== null && (!Number.isInteger(ts) || ts < 1)) return void (error.textContent = '交接超时要是不小于 1 的整数秒（或留空）')
    const mt = mrTpl.value.trim()
    const ct = commitTpl.value.trim()
    if (mt && !/^https:\/\/\S+$/.test(mt)) return void (error.textContent = 'MR 链接模板要以 https:// 开头，不能有空格')
    if (ct && !/^https:\/\/\S+$/.test(ct)) return void (error.textContent = '提交链接模板要以 https:// 开头，不能有空格')
    try {
      await ctx.api.patch('settings/relay', { repo: r.repo, settings: { tags: tags.values().length ? tags.values() : null, mrUrlTemplate: mt || null, commitUrlTemplate: ct || null, routedTimeoutSec: ts, enabled: enabled.checked, ...(r.card ? {} : { testBranch: testBranch.value.trim(), env: env.value.trim() }), gates: { merge: gateMerge.value, deploy: gateDeploy.value }, rounds: { review: rr, test: rt } }, ...(reason.value.trim() ? { reason: reason.value.trim() } : {}) })
      ctx.toast(`${r.repo} 已保存，马上生效`)
      reload({ silent: true })
    } catch (e) {
      error.textContent = e.message
    }
  }
  async function reset() {
    const done = await ctx.openDialog({ title: `${r.repo} 恢复默认`, intro: '删掉后台改的设置，回到配置文件里的值（配置文件里没有这个仓库，它就从列表里消失）。', confirmLabel: '恢复默认', danger: true, submit: () => ctx.api.post('settings/relay/reset', { repo: r.repo }) })
    if (done) reload({ silent: true })
  }

  return h(
    'article',
    { class: 'panel relay-repo', 'data-repo': r.repo },
    h('div', { class: 'panel-head' }, h('h2', null, r.repo), h('div', { class: 'panel-actions' }, r.enabled ? badge('已启用', 'ok') : badge('未启用', 'muted', '没启用的仓库完全按原来的规则走'), r.source === 'admin' ? badge('后台改过', 'info', '覆盖配置文件') : null)),
    h(
      'div',
      { class: 'relay-fields' },
      h('label', { class: 'relay-field relay-enabled', for: id('enabled') }, enabled, h('span', null, h('span', { class: 'relay-field-label' }, '启用接力'), h('span', { class: 'relay-field-hint' }, '关着 = 这个仓库的 mr / review 完全按原来的规则走'))),
      field('testBranch', '测试分支', testBranch, r.card ? fromCard() : '合并到哪个分支'),
      field('env', '测试环境', env, r.card ? fromCard() : '部署到哪个环境；同一个环境一次只部署一个工作项。生产环境不能填'),
      field('gateMerge', '合并关卡', gateMerge, '审核通过之后、合并之前'),
      field('gateDeploy', '部署关卡', gateDeploy, '合并之后、部署之前'),
      field('roundsReview', '审核最多退回几轮', roundsReview, '超了交给人'),
      field('roundsTest', '测试最多退回几轮', roundsTest, '第 N 次失败转人，默认 3'),
      h('div', { class: 'relay-field relay-tags' }, h('span', { class: 'relay-field-label' }, '端标签'), tags.el, h('span', { class: 'relay-field-hint' }, '这个仓库是哪一端（后端 / Web / App / 客户端……，也可以自己写）。团队记忆的适用范围可以按「端」选，给仓库加标签以后相关记忆自动同步给做这个仓库的 bot')),
      field('mrUrlTemplate', 'MR 链接模板', mrTpl, '后台把 MR 号变成可点的链接用：{repo} 是仓库名、{mrId} 是 MR 号。例：https://codeup.example.com/{repo}/merge_requests/{mrId}。不填 = 只显示 MR 号'),
      field('commitUrlTemplate', '提交链接模板', commitTpl, '{repo} 仓库名、{sha} 提交。例：https://codeup.example.com/{repo}/commit/{sha}。母舰不访问这些链接'),
      field('routedTimeoutSec', '交接超时（秒）', timeoutSec, '没人领取 / 没做完多久算超时；超时扫描每 5 秒一次，所以精度约 5 秒（填 1 秒也要等下一次扫描）')
    ),
    h('div', { class: 'relay-save' }, field('reason', '理由（可不填）', reason), h('div', { class: 'filter-actions' }, button('保存', { tone: 'primary', small: false, onclick: save }), r.source === 'admin' ? button('恢复默认', { small: false, onclick: reset }) : null)),
    error
  )
}

/** 新增仓库：只填仓库名，其余用默认值（默认不启用），再在卡片里改。 */
function addRepo(ctx, reload) {
  const name = h('input', { id: 'relay-add-repo', name: 'repo', type: 'text', autocomplete: 'off', placeholder: '例如 group/example-app' })
  const error = h('p', { class: 'form-error', role: 'alert' })
  return h(
    'div',
    { class: 'filter-bar' },
    h('label', { class: 'filter', for: 'relay-add-repo' }, h('span', null, '添加仓库'), name),
    h('div', { class: 'filter-actions' }, button('添加', { small: false, onclick: async () => {
      error.textContent = ''
      if (!name.value.trim()) return void (error.textContent = '请填仓库名')
      try {
        await ctx.api.patch('settings/relay', { repo: name.value.trim(), settings: {} })
        name.value = ''
        reload({ silent: true })
      } catch (e) {
        error.textContent = e.message
      }
    } })),
    error
  )
}

export default {
  id: 'relay',
  title: '接力设置',
  autoRefresh: false,
  mount(ctx, host) {
    const listHost = h('div')
    const reload = asyncPanel(listHost, async () => {
      const data = await ctx.api.get('settings/relay')
      return h(
        'div',
        null,
        h('p', { class: 'muted small-text' }, `改动马上生效、写审计。环节超时：${data.timeoutMinutes} 分钟没人领取或没做完，bot 改派、服务转人（配置文件里的 relay.timeoutMinutes；仓库里填了「交接超时（秒）」就用它）。超时扫描每 5 秒一次，超时的精度约 5 秒。${data.updatedAt ? `最近一次后台修改：${data.updatedBy ?? ''} · ${fmtTime(data.updatedAt)}` : ''}`),
        data.repos.length ? data.repos.map(r => repoCard(ctx, r, reload)) : h('p', { class: 'empty' }, '还没有设置过任何仓库', h('span', { class: 'empty-hint' }, '先在下面添加一个仓库（Codeup 路径），再启用接力。')),
        addRepo(ctx, reload)
      )
    })
    host.append(section('接力设置', { intro: '开发 → 审核 →【合并关卡】→ 合并 → 部署（可设关卡）→ 端到端测试 → 通过后通知负责人，结束。每个仓库单独设置，没启用的仓库完全按原来的规则走；正式环境永远不在链路里。' }, listHost))
    return { refresh: opts => reload(opts) }
  }
}
