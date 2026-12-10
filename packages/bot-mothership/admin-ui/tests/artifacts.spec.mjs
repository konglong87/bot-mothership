import { afterEach, describe, expect, it } from 'vitest'
import { $, $$, byText, dialog, dialogOk, lastAudit, startEnv, type, waitFor } from './helpers.mjs'

let env
afterEach(async () => {
  await env?.close()
  env = undefined
  document.documentElement.removeAttribute('data-brand')
  document.documentElement.style.removeProperty('--brand')
  document.documentElement.style.removeProperty('--brand-on')
})

async function open(options = {}) {
  env = await startEnv(options)
  await env.login()
  await env.view('artifacts')
}
const cards = () => $$('article.artifact-card')
const cardOf = ref => cards().find(c => $('.ac-foot code', c)?.textContent === ref)
const field = name => $(`[name="${name}"]`, dialog())
const closed = () => waitFor(() => !dialog())
const text = el => el.textContent.replace(/\s+/g, ' ')

describe('共享空间：文件卡片', () => {
  it('每个文件一张卡片：标题醒目（内容副本的来源标题 → 链接标题 → 摘要首行 → 编号），类型和状态是小徽标', async () => {
    await open()
    expect(cards()).toHaveLength(10)
    expect($('.ac-title', cardOf('REQ-0012/requirement@v1')).textContent).toBe('导出功能需求') // 快照的 sourceTitle
    expect($('.ac-title', cardOf('REQ-0011/design@v1')).textContent).toBe('报告页改版设计稿（在线文档）') // 链接标题
    expect($('.ac-title', cardOf('DOC-2b8e5d44/doc@v1')).textContent).toBe('竞品的导出功能对比表。') // 没有任何标题：摘要首行
    expect($('.ac-title', cardOf('REQ-0008/design@v1')).textContent).toBe('REQ-0008/design@v1') // 什么都没有：编号
    expect($('h3.ac-title', cardOf('REQ-0012/requirement@v1'))).toBeTruthy()
    const badges = ref => $$('.ac-badges .badge', cardOf(ref)).map(b => b.textContent)
    expect(badges('REQ-0012/requirement@v1')).toEqual(['需求', '待确认'])
    expect(badges('BUG-3454/plan@v1')).toEqual(['方案', '待确认'])
    expect(badges('REQ-0008/design@v1')).toEqual(['设计', '已确认'])
    expect(badges('REQ-0008/requirement@v1')).toEqual(['需求', '旧版本'])
    expect(badges('REQ-0008/mr@v1')).toEqual(['MR']) // 机器产出，不用确认，不叫草稿（9.7 ⑧）；「机器产物」改成作者旁边的小图标
    expect($('.ac-author .machine-icon', cardOf('REQ-0008/mr@v1')).getAttribute('title')).toContain('机器产物')
    expect($('.machine-icon', cardOf('REQ-0008/design@v1'))).toBeNull()
    expect(badges('DOC-7f3a9c01/doc@v1')).toEqual(['资料', '资料 · 无需确认'])
  })

  it('作者：头像 + 显示名 + id + 主人；有头像的显示图片，没有的显示首字', async () => {
    await open()
    const mr = cardOf('REQ-0008/mr@v1') // li-dev，有头像
    expect($('.ac-author img.avatar', mr).getAttribute('src')).toMatch(/^data:image\//)
    expect(text($('.ac-author', mr))).toContain('李雷的开发 bot')
    expect(text($('.ac-author', mr))).toContain('li-dev')
    expect(text($('.ac-author', mr))).toContain('主人 lilei')
    const doc = cardOf('DOC-7f3a9c01/doc@v1') // zhang-design，没有头像
    expect($('.ac-author .avatar-text', doc).textContent).toBe('张')
    expect(text($('.ac-author', doc))).toContain('主人 zhangsan')
    const person = cardOf('BUG-3454/plan@v1') // 人写的
    expect(text($('.ac-author', person))).toContain('lilei')
  })

  it('摘要最多两行，长的可以展开 / 收起（aria-expanded）；短的没有展开按钮；取自摘要首行做标题时，摘要里不重复这一行', async () => {
    await open()
    const doc = cardOf('DOC-7f3a9c01/doc@v1') // 摘要有两行
    const summary = $('.ac-summary', doc)
    const toggle = $('.ac-toggle', doc)
    expect(summary.classList.contains('open')).toBe(false)
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(toggle.getAttribute('aria-controls')).toBe(summary.id)
    expect(toggle.textContent).toBe('展开')
    toggle.click()
    expect(summary.classList.contains('open')).toBe(true)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(toggle.textContent).toBe('收起')
    toggle.click()
    expect(summary.classList.contains('open')).toBe(false)
    const short = cardOf('REQ-0012/requirement@v1') // 一句话
    expect($('.ac-summary', short).textContent).toContain('导出功能的需求说明')
    expect($('.ac-toggle', short)).toBeNull()
    const fromSummary = cardOf('DOC-2b8e5d44/doc@v1') // 标题就是摘要的唯一一行
    expect($('.ac-summary', fromSummary)).toBeNull()
  })

  it('内容大小和原文链接放在一行（新窗口、不带 opener）；只有链接的标「只有链接」；内联的两样都没有', async () => {
    await open()
    const meta = $('.ac-meta', cardOf('DOC-7f3a9c01/doc@v1'))
    expect(text(meta)).toContain('有内容 · 18.0 KB')
    const a = $('a', meta)
    expect(a.textContent).toBe('原文链接')
    expect(a.getAttribute('href')).toBe('https://docs.example.com/research/login-2026')
    expect(a.getAttribute('target')).toBe('_blank')
    expect(a.getAttribute('rel')).toMatch(/noopener/)
    expect(text($('.ac-meta', cardOf('DOC-2b8e5d44/doc@v1')))).toContain('只有链接')
    expect($('.ac-meta a, .ac-meta .badge', cardOf('REQ-0008/mr@v1'))).toBeNull()
  })

  it('确认信息、编号、工作项、创建时间在卡片底部；类型按钮里有「资料」和数量，点一下只留这一类', async () => {
    await open()
    expect(text(cardOf('REQ-0008/design@v1'))).toContain('由 lilei 确认')
    expect(text($('.ac-foot', cardOf('DOC-7f3a9c01/doc@v1')))).toContain('DOC-7f3a9c01')
    const chips = $$('.type-chip').map(b => text(b))
    expect(chips[0]).toBe('全部10')
    expect(chips).toEqual(expect.arrayContaining(['资料2', '方案1']))
    $('.type-chip[data-type="doc"]').click()
    await waitFor(() => cards().length === 2)
    expect(cards().every(c => text(c).includes('资料'))).toBe(true)
    expect($('.type-chip[data-type="doc"]').getAttribute('aria-pressed')).toBe('true')
  })

  it('没有符合条件的文件：空状态和引导', async () => {
    await open()
    $('input[name="workItem"]').value = 'NOPE-9'
    $('.filter-bar button[type="submit"]').click()
    await waitFor(() => $('.empty'))
    expect($('.empty').textContent).toContain('没有符合条件的文件')
    expect(cards()).toHaveLength(0)
  })

  it('名录读不到也不影响文件列表（头像退回首字）', async () => {
    await open()
    env.fake.inject.failNext = null
    const real = env.fake.state.bots.splice(0, env.fake.state.bots.length)
    $('.filter-bar button.btn:not(.primary)').click()
    await waitFor(() => cards().length === 10)
    expect($('.avatar', cardOf('REQ-0008/mr@v1'))).toBeTruthy()
    env.fake.state.bots.push(...real)
  })
})

describe('共享空间：管理员确认', () => {
  it('只有需求 / 设计 / 方案的草稿有「确认…」；资料、已确认、旧版本、MR 没有', async () => {
    await open()
    const has = ref => Boolean(byText('button', '确认…', cardOf(ref)))
    expect(has('REQ-0012/requirement@v1')).toBe(true)
    expect(has('REQ-0011/design@v1')).toBe(true)
    expect(has('BUG-3454/plan@v1')).toBe(true)
    expect(has('DOC-7f3a9c01/doc@v1')).toBe(false)
    expect(has('REQ-0008/design@v1')).toBe(false)
    expect(has('REQ-0008/requirement@v1')).toBe(false)
    expect(has('REQ-0008/mr@v1')).toBe(false)
    expect(cardOf('REQ-0012/requirement@v1').classList.contains('needs-confirm')).toBe(true)
  })

  it('确认：理由可不填；成功后卡片变成已确认、显示确认人，审计 admin.artifact.confirmed 里没有理由', async () => {
    await open()
    byText('button', '确认…', cardOf('REQ-0011/design@v1')).click()
    await waitFor(dialog)
    expect(dialog().textContent).toContain('REQ-0011/design@v1')
    expect(dialog().textContent).toContain('admin.artifact.confirmed')
    expect(dialogOk().disabled).toBe(false) // 理由可选
    dialogOk().click()
    await closed()
    await waitFor(() => text(cardOf('REQ-0011/design@v1')).includes('由 demo-admin 确认'))
    expect($('.toasts').textContent).toContain('已确认 REQ-0011/design@v1')
    expect($$('.ac-badges .badge', cardOf('REQ-0011/design@v1')).map(b => b.textContent)).toEqual(['设计', '已确认'])
    expect(byText('button', '确认…', cardOf('REQ-0011/design@v1'))).toBeUndefined()
    const audit = lastAudit(env.fake, 'admin.artifact.confirmed')
    expect(audit).toMatchObject({ admin: 'demo-admin', ref: 'REQ-0011/design@v1' })
    expect('reason' in audit).toBe(false)
    expect(env.fake.state.artifacts.find(a => a.ref === 'REQ-0011/design@v1')).toMatchObject({ status: 'confirmed', confirmedBy: 'demo-admin' })
  })

  it('带理由确认：理由记进审计；同类型旧的已确认版本变旧版本', async () => {
    await open()
    // REQ-0012 是需求的第 1 版；先造一个更早已确认的版本让它取代
    const first = env.fake.state.artifacts.find(a => a.ref === 'REQ-0012/requirement@v1')
    env.fake.state.artifacts.push({ ...first, ref: 'REQ-0012/requirement@v0', version: 0, status: 'confirmed', confirmedBy: 'lilei', confirmedAt: new Date().toISOString() })
    byText('button', '确认…', cardOf('REQ-0012/requirement@v1')).click()
    await waitFor(dialog)
    type(field('reason'), '已和产品对过')
    dialogOk().click()
    await closed()
    await waitFor(() => text(cardOf('REQ-0012/requirement@v1')).includes('由 demo-admin 确认'))
    expect(lastAudit(env.fake, 'admin.artifact.confirmed')).toMatchObject({ ref: 'REQ-0012/requirement@v1', reason: '已和产品对过' })
    expect(env.fake.state.artifacts.find(a => a.ref === 'REQ-0012/requirement@v0').status).toBe('superseded')
  })

  it('取消不发请求；别人先确认了（409）弹窗里显示原因，弹窗不关', async () => {
    await open()
    byText('button', '确认…', cardOf('BUG-3454/plan@v1')).click()
    await waitFor(dialog)
    byText('button', '取消', dialog()).click()
    await closed()
    expect(env.fake.requests.some(r => r.method === 'POST' && r.path.includes('/confirm'))).toBe(false)
    byText('button', '确认…', cardOf('BUG-3454/plan@v1')).click()
    await waitFor(dialog)
    env.fake.state.artifacts.find(a => a.ref === 'BUG-3454/plan@v1').status = 'confirmed' // 另一位管理员刚确认
    dialogOk().click()
    await waitFor(() => $('.form-error', dialog())?.textContent)
    expect($('.form-error', dialog()).textContent).toContain('只有草稿能确认')
    expect(dialog()).toBeTruthy()
    byText('button', '取消', dialog()).click()
  })

  it('详情里：草稿有「确认…」，状态显示待确认；资料显示「资料 · 无需确认」，没有确认按钮；确认后列表刷新', async () => {
    await open()
    byText('button', '详情', cardOf('DOC-7f3a9c01/doc@v1')).click()
    await waitFor(() => dialog() && dialog().textContent.includes('版本历史'))
    expect(dialog().textContent).toContain('资料 · 无需确认')
    expect(dialog().textContent).toContain('资料不需要确认')
    expect(byText('button', '确认…', dialog())).toBeUndefined()
    byText('button', '关闭', dialog()).click()
    await closed()
    byText('button', '详情', cardOf('REQ-0012/requirement@v1')).click()
    await waitFor(() => dialog() && dialog().textContent.includes('版本历史'))
    expect(dialog().textContent).toContain('待确认')
    byText('button', '确认…', dialog()).click()
    await waitFor(() => $$('.overlay').length === 2)
    $('button[type="submit"]', $$('.overlay')[1]).click()
    await waitFor(() => $$('.overlay').length === 1)
    await waitFor(() => text(cardOf('REQ-0012/requirement@v1')).includes('由 demo-admin 确认'))
  })
})

describe('品牌：名字、logo、主色调', () => {
  const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
  const login = () => env.app.start().then(() => $('.login-card h1'))

  it('没配置：和以前一样（名字、标题、没有 logo、不改主色）', async () => {
    env = await startEnv()
    expect((await login()).textContent).toBe('母舰管理后台')
    expect(document.title).toBe('登录 · 母舰管理后台')
    expect($('.brand-logo')).toBeNull()
    expect(document.documentElement.hasAttribute('data-brand')).toBe(false)
    type($('input[name="token"]'), env.fake.token)
    $('.login-card button[type="submit"]').click()
    await waitFor(() => $('.topbar'))
    expect($('.topbar .brand strong').textContent).toBe('母舰管理后台')
    await env.view('bots')
    expect(document.title).toBe('bot 名录 · 母舰管理后台')
  })

  it('配置了：登录页、左上角、浏览器标题都用它的名字；logo 显示在名字前面；主色调生效', async () => {
    env = await startEnv({ fake: { branding: { name: '星河协作台', logoUrl: PNG, color: '#7a5cc9' } } })
    expect((await login()).textContent).toBe('星河协作台')
    expect(document.title).toBe('登录 · 星河协作台')
    expect($('.login-card h1 img.brand-logo').getAttribute('src')).toBe(PNG)
    expect(document.documentElement.dataset.brand).toBe('on')
    expect(document.documentElement.style.getPropertyValue('--brand')).toBe('#7a5cc9')
    expect(document.documentElement.style.getPropertyValue('--brand-on')).toBe('#ffffff') // 深色底配白字
    type($('input[name="token"]'), env.fake.token)
    $('.login-card button[type="submit"]').click()
    await waitFor(() => $('.topbar'))
    expect($('.topbar .brand strong').textContent).toBe('星河协作台')
    expect($('.topbar .brand img.brand-logo').getAttribute('src')).toBe(PNG)
    await env.view('artifacts')
    expect(document.title).toBe('共享空间 · 星河协作台')
  })

  it('浅色的主色用深色字（按亮度挑）；#abc 三位写法也行', async () => {
    env = await startEnv({ fake: { branding: { color: '#ffe066' } } })
    await login()
    expect(document.documentElement.style.getPropertyValue('--brand-on')).toBe('#101418')
    await env.close()
    env = await startEnv({ fake: { branding: { color: '#036' } } })
    await login()
    expect(document.documentElement.style.getPropertyValue('--brand')).toBe('#036')
    expect(document.documentElement.style.getPropertyValue('--brand-on')).toBe('#ffffff')
  })

  it('不靠谱的值一律忽略：颜色不是十六进制、logo 不是 https / data:image，页面还是原来的样子', async () => {
    env = await startEnv({ fake: { branding: { name: '安全测试', color: 'red; background:url(x)', logoUrl: 'javascript:alert(1)' } } })
    expect((await login()).textContent).toBe('安全测试')
    expect($('.brand-logo')).toBeNull()
    expect(document.documentElement.hasAttribute('data-brand')).toBe(false)
    await env.close()
    env = await startEnv({ fake: { branding: { logoUrl: 'http://example.com/logo.png' } } })
    await login()
    expect($('.brand-logo')).toBeNull()
  })

  it('名字里的 HTML 只当文字', async () => {
    env = await startEnv({ fake: { branding: { name: '<img src=x onerror=alert(1)>' } } })
    expect((await login()).textContent).toBe('<img src=x onerror=alert(1)>')
    expect($$('img[src="x"]')).toHaveLength(0)
  })

  it('读不到品牌（接口出错、返回的不是对象）：用默认，不挡登录', async () => {
    env = await startEnv({ app: { fetchImpl: (url, init) => (String(url).endsWith('/branding.json') ? Promise.resolve(new Response('boom', { status: 500 })) : fetch(url, { ...init, signal: undefined })) } })
    expect((await login()).textContent).toBe('母舰管理后台')
    await env.close()
    env = await startEnv({ app: { fetchImpl: (url, init) => (String(url).endsWith('/branding.json') ? Promise.resolve(new Response('[1,2]', { status: 200 })) : fetch(url, { ...init, signal: undefined })) } })
    expect((await login()).textContent).toBe('母舰管理后台')
  })

  it('logo 是 https 链接时，假接口和母舰一样把它的来源加进内容安全策略（页面里的 meta 和响应头）', async () => {
    env = await startEnv({ fake: { branding: { logoUrl: 'https://cdn.example.com/logo.png' } } })
    const res = await fetch(`${env.fake.url}/admin/`)
    expect(res.headers.get('content-security-policy')).toContain("img-src 'self' data: https://cdn.example.com;")
    expect(await res.text()).toContain("img-src 'self' data: https://cdn.example.com;")
    expect(res.headers.get('content-security-policy')).not.toContain('unsafe')
  })
})
