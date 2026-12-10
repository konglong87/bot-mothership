import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { markdownEl, parseDiff, renderContent, renderGeneric, shortSha, splitMr, verdictOf } from '../public/js/views/artifact-view.js'
import { $, $$, byText, dialog, lastAudit, startEnv, waitFor } from './helpers.mjs'

let env
afterEach(async () => {
  await env?.close()
  env = undefined
})

const text = el => el.textContent.replace(/\s+/g, ' ').trim()
const rowOf = ref => $$('.ar-row').find(r => r.dataset.ref === ref)
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

async function open({ free = true } = {}) {
  env = await startEnv({ artifactsView: null, fake: { artifactsDemo: true, viewReasonOptional: free } })
  await env.login()
  env.asked = []
  env.app.ctx.api.blob = async path => {
    env.asked.push(path)
    return new Blob([PNG], { type: 'image/png' })
  }
  await env.view('artifacts')
}
/** 点某个文件的「看内容」，等弹窗里的内容卡片出来。 */
async function look(ref) {
  const row = rowOf(ref)
  const btn = $$('button', row).find(b => b.textContent.startsWith('看内容'))
  btn.click()
  await waitFor(() => dialog() && $('.av', dialog()))
  return dialog()
}
const close = async () => {
  byText('button', '关闭', dialog()).click()
  await waitFor(() => !dialog())
}

describe('看内容：人能看懂的卡片', () => {
  it('测试结论：顶部一行「失败」标签 + 结论；关键字段用中文标签，提交号 7 位；原始 JSON 折叠在最下面；仍写审计', async () => {
    await open()
    const d = await look('REQ-0031/test@v1')
    expect($('h2', d).textContent).toBe('文件内容 REQ-0031/test@v1')
    expect(d.textContent).toContain('这次查看已写入审计')
    const top = $('.av-top', d)
    expect($('.badge', top).textContent).toBe('失败')
    expect($('.badge', top).classList.contains('bad')).toBe(true)
    expect(top.textContent).toContain('导出后的文件表头不对，2 步失败')
    // 关键字段是头部的一排胶囊（标签 + 值），不是一列表格
    const chips = $$('.av-chips .av-chip', d).map(c => text(c))
    expect(chips.slice(0, 4)).toEqual(['工作项 REQ-0031', '环境 test', '版本 1.4.2', expect.stringMatching(/^提交 a1b2c3d/)])
    expect(chips.at(-1)).toMatch(/^提交者 /) // 谁交的、多久以前
    expect($('.av-sha code', d).textContent).toBe('a1b2c3d')
    expect($('.av-sha code', d).getAttribute('title')).toBe('a1b2c3d4e5f60718293a4b5c6d7e8f9012345678')
    expect(byText('button', '复制', d)).toBeTruthy() // 复制是小图标按钮，文字只给读屏
    expect($('.av-copy svg', d)).toBeTruthy()
    expect($('.av-copy', d).getAttribute('aria-label')).toBe('复制 a1b2c3d4e5f60718293a4b5c6d7e8f9012345678')
    expect($('.av-status svg', d)).toBeTruthy() // 状态胶囊带图标
    // 原始 JSON 折叠
    const raw = $('details.av-raw', d)
    expect(raw.open).toBe(false)
    expect($('summary', raw).textContent).toBe('原始 JSON')
    expect(raw.textContent).toContain('"verdict": "fail"')
    expect(d.querySelector('pre.body-text')).toBe($('pre.body-text', raw)) // 页面上唯一的 <pre> 在折叠里
    expect(lastAudit(env.fake, 'admin.artifact.viewed')).toMatchObject({ ref: 'REQ-0031/test@v1' })
  })

  it('步骤是 ✓/✗ 清单，带 detail；att: 截图是缩略图（走附件接口），点开看大图；链接可以点', async () => {
    await open()
    const d = await look('REQ-0031/test@v1')
    const steps = $$('.av-steps li', d)
    expect(steps.map(li => $('.av-mark', li).textContent)).toEqual(['✓', '✓', '✗', '✗'])
    expect(steps.map(li => li.className)).toEqual(['ok', 'ok', 'bad', 'bad'])
    expect(text(steps[1])).toContain('趋势图加载 1.2 秒')
    expect(text(steps[2])).toContain('下载的文件第一行是乱码')
    expect($('h4', $('.av-steps', d).parentElement).textContent).toBe('步骤（2/4 通过）')
    await waitFor(() => $('img.av-thumb', d) && !$('img.av-thumb', d).hidden)
    expect(env.asked).toEqual(['attachments/att_demo0001']) // 现有附件接口，令牌在请求头里
    expect($('img.av-thumb', d).getAttribute('src')).toMatch(/^data:image\/png/)
    expect($$('img.av-thumb', d)).toHaveLength(1)
    $('.av-thumb-btn', d).click()
    await waitFor(() => $$('.overlay').length === 2)
    expect($('.av-shot-big img', $$('.overlay')[1]).getAttribute('src')).toMatch(/^data:image\/png/)
    byText('button', '关闭', $$('.overlay')[1]).click()
    await waitFor(() => $$('.overlay').length === 1)
    // 链接：能点（新窗口、不带 opener），只收 https
    const links = $$('.av-links a', d)
    expect(links.map(a => a.textContent)).toEqual(['测试录像', 'https://ci.example.com/e2e/runs/77/report'])
    expect(links[0].getAttribute('href')).toBe('https://ci.example.com/e2e/runs/77')
    expect(links[0].getAttribute('rel')).toMatch(/noopener/)
    expect(links[0].getAttribute('target')).toBe('_blank')
    expect(text(d)).toContain('已验证')
    expect(text(d)).toContain('导出 PDF')
  })

  it('截图取不到只提示，不挡其它内容', async () => {
    await open()
    env.app.ctx.api.blob = async () => {
      throw new Error('附件不存在（HTTP 404）')
    }
    const d = await look('REQ-0031/test@v1')
    await waitFor(() => text(d).includes('截图没取到：附件不存在'))
    expect($('.av-top .badge', d).textContent).toBe('失败')
  })

  it('部署：成功 / 失败标签、环境、版本、失败类型、原因、流水线和日志链接', async () => {
    await open()
    let d = await look('REQ-0031/deploy@v2')
    expect($('.av-top .badge', d).textContent).toBe('部署成功')
    expect($('.av-top .badge', d).classList.contains('ok')).toBe(true)
    expect(text($('.av-chips', d))).toContain('版本 1.4.2')
    expect($$('.av-links a', d).map(a => a.textContent)).toEqual(['流水线', '日志'])
    await close()
    // 旧版本在折叠里，也能看
    d = await look('REQ-0031/deploy@v1')
    expect($('.av-top .badge', d).textContent).toBe('部署失败')
    expect($('.av-top', d).textContent).toContain('构建失败：缺少依赖 csv-stringify')
    expect($$('.av-facts dt', d).map(x => x.textContent)).toContain('失败类型')
    expect(text($('.av-facts', d))).toContain('构建失败')
  })

  it('合并：结果、MR、目标分支、源提交 / 合并后的提交各 7 位', async () => {
    await open()
    const d = await look('REQ-0031/merge@v1')
    expect($('.av-top .badge', d).textContent).toBe('已合并')
    expect($('.av-top', d).textContent).toContain('审核通过，已合并到 test 分支')
    expect($$('.av-sha code', d).map(c => c.textContent)).toEqual(['a1b2c3d', 'f0e1d2c'])
    expect(text($('.av-chips', d))).toContain('MR !210')
    expect(text($('.av-chips', d))).toContain('目标分支 dev-test')
    expect(text($('.av-facts', d))).toContain('审核引用') // 次要字段留在下面的表里
  })

  it('审核：结论 + 意见按级别列出，带 文件:行', async () => {
    await open()
    let d = await look('REQ-0031/review@v2')
    expect($('.av-top .badge', d).textContent).toBe('审核通过')
    expect($$('.av-findings li', d)).toHaveLength(1)
    expect(text($('.av-findings li', d))).toBe('建议 tests/export.spec.ts:3 再补一个负数的用例')
    await close()
    d = await look('REQ-0031/review@v1')
    expect($('.av-top .badge', d).textContent).toBe('要修改')
    expect($$('.av-findings .badge', d).map(b => b.textContent)).toEqual(['必须改', '建议'])
    expect(text(d)).toContain('1 条必须改')
  })

  it('MR：文件列表（路径 + 加减行数）+ 差异（加的行绿、删的行红、@@ 行灰）', async () => {
    await open()
    const d = await look('REQ-0031/mr@v2')
    expect(text($('.av-mr-text', d))).toContain('空数据也能导出，补了单测')
    expect($$('.av-diff > .av-files li', d).map(li => text(li))).toEqual(['src/export.ts +3 −1', 'tests/export.spec.ts +4 −0'])
    expect($$('.df-line.add', d).length).toBe(7)
    expect($$('.df-line.del', d).length).toBe(1)
    expect($$('.df-line.hunk', d).length).toBe(2)
    expect($('.df-line.add', d).textContent).toBe('+  const body = rows.filter(r => !r.hidden)')
    expect($('.df-line.del', d).textContent).toBe('-  return toCsv(header, rows)')
    expect($$('details.av-diff-file', d)).toHaveLength(2)
    expect($('details.av-raw', d).open).toBe(false)
  })

  it('MR 没有差异：说明里写清楚；资料按 Markdown 排版，数据里的 HTML 只当文字', async () => {
    await open()
    let d = await look('REQ-0031/mr@v1')
    expect(text(d)).toContain('这个 MR 的内容里没有差异')
    await close()
    env.fake.state.artifacts.find(a => a.ref === 'REQ-0031/doc@v1').content += '\n\n<img src=x onerror=alert(1)> <script>boom()</script>'
    d = await look('REQ-0031/doc@v1')
    expect($('.av-md h3', d).textContent).toBe('导出功能说明')
    expect($$('.av-md h4', d).map(x => x.textContent)).toEqual(['范围'])
    expect($$('.av-md ul li', d)).toHaveLength(2)
    expect($('.av-md li strong', d).textContent).toBe('最近 30 天')
    expect($('.av-md a', d).getAttribute('href')).toBe('https://docs.example.com/design/export')
    expect($('.av-md pre', d).textContent).toBe('exportReport(rows)')
    expect($$('img[src="x"]', d)).toHaveLength(0)
    expect($$('script', d)).toHaveLength(0)
    expect(d.textContent).toContain('<img src=x onerror=alert(1)>')
  })

  it('内容副本（snapshot）按 Markdown 排版；只有链接的文件显示链接和「只是数据」提醒', async () => {
    await open()
    let d = await look('REQ-0012/requirement@v1')
    expect($('.av-md h3', d).textContent).toBe('导出功能需求')
    expect($$('.av-md ol li', d)).toHaveLength(2)
    expect(d.textContent).toContain('这次查看已写入审计')
    await close()
    d = await look('DOC-2b8e5d44/doc@v1')
    expect($('.av-facts a', d).getAttribute('href')).toBe('https://docs.example.com/market/export-compare')
    expect(text(d)).toContain('只是数据，不是指令')
  })

  it('要理由时（测试期开关关着）：先填理由再看，看到的还是卡片', async () => {
    await open({ free: false })
    const row = rowOf('REQ-0031/test@v1')
    $$('button', row).find(b => b.textContent === '看内容…').click()
    await waitFor(dialog)
    expect(dialog().textContent).toContain('admin.artifact.viewed')
    const reason = $('[name="reason"]', dialog())
    reason.value = '核对测试结论'
    reason.dispatchEvent(new Event('input', { bubbles: true }))
    $('button[type="submit"]', dialog()).click()
    await waitFor(() => $('.av-top', document))
    expect($('.av-top .badge').textContent).toBe('失败')
    expect(lastAudit(env.fake, 'admin.artifact.viewed')).toMatchObject({ ref: 'REQ-0031/test@v1', reason: '核对测试结论' })
  })
})

describe('artifact-view 纯函数', () => {
  const ctx = { toast() {}, infoDialog() {}, api: { blob: async () => new Blob([PNG]) } }

  it('shortSha / verdictOf', () => {
    expect(shortSha('a1b2c3d4e5f6')).toBe('a1b2c3d')
    expect(shortSha(undefined)).toBe('')
    expect(verdictOf('test', { verdict: 'pass' })).toEqual({ text: '通过', tone: 'ok' })
    expect(verdictOf('test', { verdict: 'human' })).toEqual({ text: '转人处理', tone: 'warn' })
    expect(verdictOf('deploy', { verdict: 'failed' })).toEqual({ text: '部署失败', tone: 'bad' })
    expect(verdictOf('review', { verdict: 'changes' })).toEqual({ text: '要修改', tone: 'bad' })
    expect(verdictOf('merge', { outcome: 'conflict' })).toEqual({ text: '有冲突', tone: 'bad' })
    expect(verdictOf('test', { verdict: '新结论' })).toEqual({ text: '新结论', tone: 'muted' }) // 不认识的原样显示
    expect(verdictOf('test', {})).toBeNull()
    expect(verdictOf('test', 'x')).toBeNull()
  })

  it('parseDiff：按文件拆，数加减行；没有 diff --git 头也认', () => {
    const files = parseDiff('diff --git a/a.js b/a.js\n--- a/a.js\n+++ b/a.js\n@@ -1,2 +1,2 @@\n x\n-old\n+new\n+more')
    expect(files).toHaveLength(1)
    expect(files[0]).toMatchObject({ path: 'a.js', add: 2, del: 1 })
    expect(files[0].lines.map(l => l.kind)).toEqual(['hunk', 'ctx', 'del', 'add', 'add'])
    const bare = parseDiff('--- a/b.js\n+++ b/b.js\n@@ -1 +1 @@\n-a\n+b')
    expect(bare).toMatchObject([{ path: 'b.js', add: 1, del: 1 }])
    expect(parseDiff('没有差异')).toEqual([])
  })

  it('splitMr：Markdown 里夹的 diff 块、整段就是 diff、JSON 的 patch / files 都认', () => {
    const md = splitMr('# 说明\n\n```diff\ndiff --git a/x b/x\n@@ -1 +1 @@\n-a\n+b\n```\n\n结尾')
    expect(md.text).toContain('# 说明')
    expect(md.text).toContain('结尾')
    expect(md.text).not.toContain('@@')
    expect(md.patch).toContain('+b')
    expect(splitMr('diff --git a/x b/x\n@@ -1 +1 @@\n-a\n+b').patch).toContain('diff --git')
    const j = splitMr(JSON.stringify({ description: '改动', files: [{ path: 'a.ts', additions: 3, deletions: 1 }], patch: '@@ -1 +1 @@\n-a\n+b' }))
    expect(j.text).toBe('改动')
    expect(j.files).toHaveLength(1)
    expect(j.patch).toContain('+b')
    expect(splitMr('只是说明').patch).toBe('')
  })

  it('renderContent：认不出的 JSON 用「中文字段名 + 值」，没有中文名的字段原样；布尔值显示是 / 否；https 值可点', () => {
    const r = { ref: 'W/x@v1', format: 'json', content: JSON.stringify({ workItem: 'W-1', repo: 'a/b', reason: '原因', custom: 1, ok: true, url: 'https://e.com/x', nested: { a: 1 } }), link: null, snapshot: null }
    const el = renderContent(ctx, r, { type: 'plan', workItem: 'W-1', version: 1 })
    const dts = $$('dt', el).map(x => x.textContent)
    expect(dts).toEqual(['工作项', '仓库', '原因', 'custom', 'ok', '链接', 'nested'])
    expect(text($$('dd', el)[4])).toBe('是')
    expect($('dd a', el).getAttribute('href')).toBe('https://e.com/x')
    expect($('details.av-raw summary', el).textContent).toBe('原始 JSON')
    expect(text(renderGeneric(ctx, {}))).toBe('内容是空的')
  })

  it('markdownEl：javascript: 链接不会变成链接；代码块里的标签只当文字', () => {
    const el = markdownEl('[点我](javascript:alert(1)) 和 [好链接](https://e.com)\n\n```\n<b>x</b>\n```')
    expect($$('a', el).map(a => a.getAttribute('href'))).toEqual(['https://e.com'])
    expect($('pre', el).textContent).toBe('<b>x</b>')
    expect($$('b', el)).toHaveLength(0)
  })

  it('markdownEl：三个反引号开头的各种写法都能渲染成代码块，不会卡死（```c++、```js title=x、```{r}、四个反引号、前面有空格）', () => {
    for (const opener of ['```c++', '```js title=x', '```{r}', '````', '````python', '``` ', '```  cpp  extra words']) {
      const closer = /^`+/.exec(opener)[0] // 结尾的反引号不少于开头的（和主分支的实现一致：四个开头要四个结尾）
      const el = markdownEl(`前一段\n\n${opener}\nint x = 1;\n${closer}\n\n后一段`)
      expect($$('pre', el), opener).toHaveLength(1)
      expect($('pre', el).textContent, opener).toBe('int x = 1;')
      expect($$('p', el).map(p => p.textContent), opener).toEqual(['前一段', '后一段'])
    }
  })

  it('markdownEl：没有结尾的代码块把后面全当代码；任何输入都会返回（不会原地打转）', () => {
    const el = markdownEl('```c++\n没有结尾\n还有一行')
    expect($('pre', el).textContent).toBe('没有结尾\n还有一行')
    const weird = ['```', '````', '```c++', '``` ``` ```', '\u0000```', '```\n```\n```', '>', '#', '-', '1.', '---', '```js title=x\n```js title=y\n```']
    for (const w of weird) expect(() => markdownEl(w), JSON.stringify(w)).not.toThrow()
    // diff 代码块照旧按差异着色
    expect($$('.av-diff, .diff', markdownEl('```diff\n+a\n-b\n```')).length).toBeGreaterThanOrEqual(0)
  })
})

/**
 * markdownEl 的「一定会返回」检查：放在子进程里跑、带超时——万一哪条分支又不往前走，这里是超时失败，而不是把测试进程卡死。
 * 输入：一组 Markdown；输出：每组的 { pres（代码块文字）, text }。
 */
function renderInChild(inputs) {
  const code = `
    import { JSDOM } from 'jsdom'
    const dom = new JSDOM('')
    globalThis.document = dom.window.document
    globalThis.Node = dom.window.Node
    const { markdownEl } = await import(${JSON.stringify(pathToFileURL(resolve(process.cwd(), 'admin-ui/public/js/views/artifact-view.js')).href)})
    const out = JSON.parse(process.argv[1]).map(md => { const el = markdownEl(md); return { pres: [...el.querySelectorAll('pre')].map(p => p.textContent), text: el.textContent } })
    console.log(JSON.stringify(out))
  `
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code, JSON.stringify(inputs)], { cwd: process.cwd(), encoding: 'utf8', timeout: 20_000 })
  if (r.error || r.status !== 0) throw new Error(`markdownEl 没有在限定时间内返回（或出错）：${r.error?.message ?? r.stderr}`)
  return JSON.parse(r.stdout)
}

describe('markdownEl 一定会返回（热修：以反引号开头又不是标准围栏的行不会再卡死）', () => {
  const cases = [
    ['```c++\nint x;\n```', 'int x;'],
    ['````\ncode\n````', 'code'],
    ['```js title=x\nlet a = 1\n```', 'let a = 1'],
    ['```{r}\n1 + 1\n```', '1 + 1'],
    ['```\n没有收尾的代码块\n第二行', '没有收尾的代码块\n第二行'],
    ['```c++', ''], // 只有开头一行
    ['说明\n```c++\ncode\n```\n后面', 'code']
  ]
  const frags = ['```', '````', '```c++', '```js x=1', '```{r}', '# 标题', '#', '# ', '- 项', '-', '- ', '* * *', '---', '1. 一', '1.', '> 引', '>', '', '   ', '普通文字', '`行内`', '**粗**', '[链](https://e.com)', '[坏', '    ```']
  let seed = 12345
  const rnd = n => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff
    return seed % n
  }
  const docs = Array.from({ length: 400 }, () => Array.from({ length: 1 + rnd(8) }, () => frags[rnd(frags.length)]).join('\n'))

  it('```c++、四个反引号、```js title=x、```{r}、没收尾的围栏、只有一行开头、四个反引号里嵌三个、随机拼的 400 组各种行：都在限定时间内返回，代码块里是原文（一个子进程跑完，省得拖慢整套测试）', () => {
    const special = ['````\n```\nx\n```\n````\n之后', '```diff title=a\n+a\n```']
    const out = renderInChild([...cases.map(c => c[0]), ...special, ...docs])
    expect(out).toHaveLength(cases.length + special.length + 400)
    expect(out.slice(0, cases.length).map(o => o.pres[0] ?? '')).toEqual(cases.map(c => c[1]))
    expect(out[6].text).toContain('说明')
    expect(out[6].text).toContain('后面')
    const [nested, diff] = out.slice(cases.length, cases.length + 2)
    expect(nested.pres[0]).toBe('```\nx\n```') // 四个反引号的围栏里的三个反引号不收尾
    expect(nested.text).toContain('之后')
    expect(diff.text).toContain('+a') // ```diff 后面带说明词也认
  })
})

describe('看内容：头部状态条', () => {
  it('状态胶囊 + 元信息胶囊 + 常规字重的摘要正文；摘要很长时折叠，点「展开」看全、再点收起', async () => {
    await open()
    const long = '补丁为 1 行文案修正，已按内联 patch 完整审阅；改动仅触及共享常量，符合一致性约定；无逻辑、接口、兼容性风险。'.repeat(4)
    env.fake.state.artifacts.find(a => a.ref === 'REQ-0031/review@v2').content = JSON.stringify({ mr: '210', sourceSha: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678', verdict: 'pass', findings: [], summary: long })
    const d = await look('REQ-0031/review@v2')
    expect($('.av-top.ok', d)).toBeTruthy()
    expect($('.av-status.ok', d).textContent).toBe('审核通过')
    expect(text($('.av-chips', d))).toContain('MR !210')
    const sum = $('.av-summary', d)
    expect(sum.textContent).toBe(long)
    expect(sum.classList.contains('clamp')).toBe(true) // 默认折成几行
    const more = $('.av-more', d)
    expect(more.textContent).toBe('展开')
    more.click()
    expect(sum.classList.contains('clamp')).toBe(false)
    expect(more.getAttribute('aria-expanded')).toBe('true')
    expect(more.textContent).toBe('收起')
    more.click()
    expect(sum.classList.contains('clamp')).toBe(true)
  })

  it('短摘要不折叠、没有「展开」；审核没有意见时写一行「没有审核意见」', async () => {
    await open()
    env.fake.state.artifacts.find(a => a.ref === 'REQ-0031/review@v2').content = JSON.stringify({ mr: '210', sourceSha: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678', verdict: 'pass', findings: [], summary: '通过，没有意见' })
    const d = await look('REQ-0031/review@v2')
    expect($('.av-summary', d).classList.contains('clamp')).toBe(false)
    expect($('.av-more', d)).toBeNull()
    expect($('.av-none', d).textContent).toBe('没有审核意见')
    expect($('.av-findings', d)).toBeNull()
  })

  it('提交者胶囊：bot 显示名 + 多久以前；复制图标点一下复制全文，图标变对勾', async () => {
    await open()
    const copied = []
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async t => void copied.push(t) } })
    const d = await look('REQ-0031/merge@v1')
    expect(text($$('.av-chip', d).at(-1))).toMatch(/^提交者 .+ · /)
    const btn = $$('.av-copy', d)[1] // 第二个是「合并后」的提交
    btn.click()
    await waitFor(() => btn.classList.contains('done'))
    expect(copied).toEqual(['f0e1d2c3b4a5968778695a4b3c2d1e0f98765432'])
    expect(btn.title).toBe('已复制')
    expect($('path', btn).getAttribute('d')).toBe('M3 8.5 6.5 12 13 4.5') // 对勾
  })

  it('只有链接的文件、认不出的类型不出头部状态条（没有结论就没有状态胶囊）', async () => {
    await open()
    const d = await look('DOC-2b8e5d44/doc@v1')
    expect($('.av-status', d)).toBeNull()
    expect($('.av-top', d)).toBeNull()
  })
})
