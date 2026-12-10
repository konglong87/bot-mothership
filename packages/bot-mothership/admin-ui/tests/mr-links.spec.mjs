import { afterEach, describe, expect, it } from 'vitest'
import { $, $$, byText, dialog, startEnv, waitFor } from './helpers.mjs'

let env
afterEach(async () => {
  await env?.close()
  env = undefined
})

const TPL = { enabled: true, testBranch: 'dev-test', env: 'test', gates: { merge: 'human', deploy: 'auto' }, rounds: { test: 3 }, source: 'config', mrUrlTemplate: 'https://code.example.com/{repo}/merge_requests/{mrId}', commitUrlTemplate: 'https://code.example.com/{repo}/commit/{sha}' }
const SHA = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678'

async function open({ templates = true } = {}) {
  env = await startEnv({ artifactsView: null, fake: { artifactsDemo: true, viewReasonOptional: true } })
  if (templates) env.fake.state.relayRepos = { 'Toy/relay-toy': { ...TPL } }
  await env.login()
  await env.view('artifacts')
}
const rowOf = ref => $$('.ar-row').find(r => r.dataset.ref === ref)
const look = async ref => {
  $$('button', rowOf(ref)).find(b => b.textContent.startsWith('看内容')).click()
  await waitFor(() => dialog() && $('.av', dialog()))
  return dialog()
}

describe('MR 链接：列表、详情、看内容', () => {
  it('列表里带 MR 的行有「!210 ↗」可点链接（新窗口、不带来源）：正文自带的优先，其余按仓库的链接模板拼', async () => {
    await open()
    const v1 = $('.ar-mr-cell a', rowOf('REQ-0031/mr@v1')) // 正文里自己带了 MR 链接
    expect(v1.textContent).toBe('!210 ↗')
    expect(v1.getAttribute('href')).toBe('https://git.example.com/Toy/relay-toy/merge_requests/210')
    const v2 = $('.ar-mr-cell a', rowOf('REQ-0031/mr@v2')) // 按模板拼
    expect(v2.getAttribute('href')).toBe('https://code.example.com/Toy/relay-toy/merge_requests/210')
    expect(v2.getAttribute('target')).toBe('_blank')
    expect(v2.getAttribute('rel')).toMatch(/noopener/)
    expect($('.ar-mr-cell a', rowOf('REQ-0031/test@v1'))).toBeTruthy() // 审核 / 合并 / 部署 / 测试也带
    expect($('.ar-mr-cell', rowOf('REQ-0031/doc@v1'))).toBeNull() // 没有 ref 的没有
  })

  it('没配链接模板、正文也没带：只显示 !210，鼠标放上去说明怎么配；详情里有提示和「接力设置」的链接', async () => {
    await open({ templates: false })
    const cell = $('.ar-mr-cell .av-mr-plain', rowOf('REQ-0031/mr@v2'))
    expect(cell.textContent).toBe('!210')
    expect(cell.title).toContain('MR 链接模板')
    $$('button', rowOf('REQ-0031/mr@v2')).find(b => b.textContent === '详情').click()
    await waitFor(() => dialog() && dialog().textContent.includes('版本历史'))
    expect(dialog().textContent).toContain('还没有这个 MR 的链接')
    expect($('a[href="#/relay"]', dialog()).textContent).toBe('接力设置')
    expect(dialog().textContent).toContain('（没有提交链接模板）')
  })

  it('详情里多三行：MR（可点）、仓库 / 提交（提交 7 位，有模板就可点）', async () => {
    await open()
    $$('button', rowOf('REQ-0031/mr@v2')).find(b => b.textContent === '详情').click()
    await waitFor(() => dialog() && dialog().textContent.includes('版本历史'))
    const labels = $$('dt', dialog()).map(d => d.textContent)
    expect(labels).toEqual(expect.arrayContaining(['MR', '仓库 / 提交']))
    const dl = $('dl.facts', dialog())
    expect($('a[href="https://code.example.com/Toy/relay-toy/merge_requests/210"]', dl).textContent).toBe('!210 ↗')
    expect(dl.textContent).toContain('Toy/relay-toy')
    const commit = $('a[href^="https://code.example.com/Toy/relay-toy/commit/"]', dl)
    expect(commit.textContent).toBe('a1b2c3d ↗')
    expect(commit.getAttribute('href')).toBe(`https://code.example.com/Toy/relay-toy/commit/${SHA}`)
  })

  it('看内容的头部：MR 胶囊是链接，提交胶囊的提交号也是链接（带复制图标）；MR 文件的头部有 工作项 / MR / 仓库 / 提交', async () => {
    await open()
    const d = await look('REQ-0031/mr@v2')
    const chips = $$('.av-chips .av-chip', d).map(c => c.textContent.replace(/\s+/g, ' ').trim())
    expect(chips.slice(0, 4)).toEqual(['工作项 REQ-0031', 'MR !210 ↗', '仓库 Toy/relay-toy', expect.stringMatching(/^提交 a1b2c3d ↗/)])
    expect($('.av-mr a', d).getAttribute('href')).toBe('https://code.example.com/Toy/relay-toy/merge_requests/210')
    expect($('.av-sha a', d).getAttribute('href')).toBe(`https://code.example.com/Toy/relay-toy/commit/${SHA}`)
    expect($('.av-sha .av-copy', d)).toBeTruthy()
  })

  it('审核 / 合并的头部也一样；链接只收 https（接口给了别的就当文字）', async () => {
    await open()
    let d = await look('REQ-0031/review@v2')
    expect($('.av-mr a', d).textContent).toBe('!210 ↗')
    // 接口里混进一个不是 https 的地址：页面不当链接
    env.fake.state.artifacts.find(a => a.ref === 'REQ-0031/merge@v1').mrRef = { repo: 'Toy/relay-toy', mrId: '!210', sourceSha: SHA }
    env.fake.state.relayRepos['Toy/relay-toy'].mrUrlTemplate = 'http://insecure.example.com/{repo}/{mrId}'
    byText('button', '关闭', d).click()
    await waitFor(() => !dialog())
    $('.filter-bar button.btn:not(.primary)').click() // 刷新：重新读列表
    await waitFor(() => !$('a', $('.ar-mr-cell', rowOf('REQ-0031/merge@v1'))))
    d = await look('REQ-0031/merge@v1')
    expect($('.av-mr a', d)).toBeNull()
    expect($('.av-mr', d).textContent).toBe('!210')
  })
})

describe('接力设置：MR 链接模板和提交链接模板', () => {
  const open2 = async () => {
    env = await startEnv({ fake: { relay: true } })
    await env.login()
    await env.view('relay')
  }

  it('每个仓库卡片多两个模板输入；填了保存发 mrUrlTemplate / commitUrlTemplate，清空发 null', async () => {
    await open2()
    const mr = $('input[name="mrUrlTemplate"]')
    const cm = $('input[name="commitUrlTemplate"]')
    expect(mr).toBeTruthy()
    expect(cm).toBeTruthy()
    expect(mr.placeholder).toContain('{mrId}')
    mr.value = 'https://code.example.com/{repo}/merge_requests/{mrId}'
    cm.value = ''
    byText('button', '保存').click()
    await waitFor(() => env.fake.requests.some(r => r.method === 'PATCH' && r.path.endsWith('/settings/relay')))
    const body = JSON.parse(env.fake.requests.filter(r => r.method === 'PATCH').at(-1).body)
    expect(body.settings.mrUrlTemplate).toBe('https://code.example.com/{repo}/merge_requests/{mrId}')
    expect(body.settings.commitUrlTemplate).toBeNull()
  })

  it('不是 https 的模板在页面上就拦住，不发请求', async () => {
    await open2()
    const before = env.fake.requests.filter(r => r.method === 'PATCH').length
    $('input[name="mrUrlTemplate"]').value = 'http://code.example.com/{repo}'
    byText('button', '保存').click()
    expect($('.form-error').textContent).toContain('https://')
    expect(env.fake.requests.filter(r => r.method === 'PATCH').length).toBe(before)
  })
})
