// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
const require_ = createRequire(import.meta.url)
const source = readFileSync(join(import.meta.dirname, '..', 'client.js'), 'utf8')

const PENDING = { mode: 'pending', bindings: [], mothershipUrl: '', hasApiToken: false, apiUrl: 'http://127.0.0.1:17830', ready: true }
const binding = (over = {}) => ({ localBotId: 'bot-main', localBotName: '主助手', motherBotId: 'zhang-san-bot', owner: 'zhang', ownerName: '张三', role: 'dev', phase: 'online', tokenDaysLeft: 29, capability: 'ready', ...over })
const CONNECTED = (over = {}) => ({ mode: 'connected', bindings: [binding(over)], mothershipUrl: 'https://ms.example.com', hasApiToken: true, apiUrl: 'http://127.0.0.1:17830', ready: true })

/** 假的 Host 一半：按路由名回答，记下收到的请求。 */
function fakeRoutes(handlers) {
  const calls = []
  globalThis.fetch = vi.fn(async (input, init = {}) => {
    const name = String(input).split('/mothership-connect/')[1]
    const body = init.body ? JSON.parse(init.body) : undefined
    calls.push({ name, method: init.method ?? 'GET', body })
    const reply = await handlers[name](body)
    return { ok: true, json: async () => reply }
  })
  return calls
}

function load(lang = 'zh-CN') {
  Object.defineProperty(navigator, 'language', { value: lang, configurable: true })
  let definition
  window.__ModuleLoader__ = { load: def => (definition = def) }
  new Function(source)() // 经典脚本：不能有 import / export
  const plugin = definition.factory(id => require_(id))
  const slots = []
  const registered = []
  plugin.apply({ slots: { inject: (name, make) => slots.push([name, make]), register: (opts, component) => (registered.push({ opts, component }), opts) } })
  for (const [, make] of slots) make()
  return { definition, registered }
}

let root
let container
beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
})
afterEach(async () => {
  if (root) await act(async () => root.unmount())
  root = undefined
  container.remove()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

/** 页面上看得见的字（不含 <style> 里的 CSS）。 */
const visible = () => {
  const copy = container.cloneNode(true)
  copy.querySelectorAll('style').forEach(n => n.remove())
  return copy.textContent
}
const settle = async () => act(async () => { await new Promise(r => setTimeout(r, 0)) })
const render = async component => {
  root = createRoot(container)
  await act(async () => root.render((await import('react')).createElement(component)))
  await settle()
}
const click = async el => act(async () => el.dispatchEvent(new MouseEvent('click', { bubbles: true })))
const buttons = () => [...container.querySelectorAll('button')]
const byText = text => buttons().find(b => b.textContent === text)
const type = async (el, value) => act(async () => {
  Object.getOwnPropertyDescriptor(el.constructor.prototype, 'value').set.call(el, value)
  el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }))
})
const submit = async () => act(async () => container.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))

describe('接入母舰页面（浏览器那一半）', () => {
  it('包 id 和插槽：侧栏一个入口 + 一个主面板；入口标签跟随语言', () => {
    const zh = load('zh-CN')
    expect(zh.definition.id).toBe('dsh-plugin-mothership')
    expect(zh.registered.map(r => [r.opts.name, r.opts.id ?? r.opts.key])).toEqual([['sidebar.panellist', 'mothership-connect'], ['main', 'mothership-connect']])
    expect(zh.registered[0].opts.label()).toBe('接入母舰')
    expect(load('en').registered[0].opts.label()).toBe('Connect to Mothership')
  })

  it('还没接入：三样输入（邀请链接、令牌密码框、bot 下拉）；令牌框是密码框；写明在 DS Bot 哪里建令牌；没有技术词', async () => {
    fakeRoutes({ status: () => PENDING })
    const { registered } = load()
    await render(registered[1].component)
    expect(container.textContent).toContain('1. 母舰邀请链接')
    expect(container.querySelector('#msc-invite').type).toBe('text')
    expect(container.querySelector('#msc-token').type).toBe('password')
    expect(container.querySelector('#msc-bot').tagName).toBe('SELECT')
    const text = visible()
    expect(text).toContain('设置 → Connect → API')
    expect(text).toContain('名字填「母舰」')
    expect(text).toContain('read、message、memory:write')
    expect(text).not.toMatch(/YAML|命令行|cordis|json|webServer|终端|配置文件|stateDir/i)
    expect(byText('接入').disabled).toBe(true) // 没填完不能点
  })

  it('填好令牌 → 检查 → 列出 bot，默认选主 bot → 填链接 → 接入：POST 的内容对；成功后显示状态；令牌框清空', async () => {
    let state = PENDING
    const calls = fakeRoutes({
      status: () => state,
      check: () => ({ ok: true, message: '令牌可用。', bots: [{ id: 'bot-1', name: '审核员', isMain: false }, { id: 'bot-main', name: '主助手', isMain: true }] }),
      connect: () => ((state = CONNECTED()), { ok: true, message: '已接入。', status: state })
    })
    const { registered } = load()
    await render(registered[1].component)
    await type(container.querySelector('#msc-token'), 'dsb_secret_token')
    await click(byText('检查令牌'))
    await settle()
    const select = container.querySelector('#msc-bot')
    expect(select.value).toBe('bot-main')
    expect([...select.options].map(o => o.textContent)).toEqual(['审核员', '主助手（主 bot）'])
    expect(calls.find(c => c.name === 'check').body).toEqual({ apiToken: 'dsb_secret_token' })
    await type(container.querySelector('#msc-invite'), '  https://ms.example.com/join/msi_abcdef123456 ')
    await submit()
    await settle()
    const post = calls.find(c => c.name === 'connect')
    expect(post).toMatchObject({ method: 'POST', body: { invite: 'https://ms.example.com/join/msi_abcdef123456', apiToken: 'dsb_secret_token', botId: 'bot-main' } })
    expect(container.textContent).toContain('已接入母舰')
    expect(container.textContent).toContain('https://ms.example.com')
    expect(container.textContent).not.toContain('dsb_secret_token') // 令牌不再显示
    expect(container.querySelector('input[type=password]')).toBeNull()
  })

  it('出错：一句人话放在 role=alert 里，表单还在，可以改了重试', async () => {
    fakeRoutes({ status: () => PENDING, check: () => ({ ok: false, message: 'DS Bot 的令牌不对，或者权限不够。' }), connect: () => ({ ok: false, message: '这个邀请码已经用过了。' }) })
    const { registered } = load()
    await render(registered[1].component)
    await type(container.querySelector('#msc-token'), 'bad')
    await click(byText('检查令牌'))
    await settle()
    expect(container.querySelector('[role=alert]').textContent).toContain('令牌不对')
    expect(container.querySelector('#msc-bot').disabled).toBe(true)
  })

  it('已存过 DS Bot 令牌：框里写「已保存」，不回显，自动列出 bot；不用再填就能接入', async () => {
    const calls = fakeRoutes({
      status: () => ({ ...PENDING, hasApiToken: true }),
      check: () => ({ ok: true, bots: [{ id: 'bot-main', name: '主助手', isMain: true }] }),
      connect: () => ({ ok: false, message: '这个邀请码无效。' })
    })
    const { registered } = load()
    await render(registered[1].component)
    expect(container.querySelector('#msc-token').placeholder).toContain('已保存')
    expect(calls.find(c => c.name === 'check').body).toEqual({ apiToken: undefined })
    await type(container.querySelector('#msc-invite'), 'https://ms.example.com/join/msi_abcdef123456')
    expect(byText('接入').disabled).toBe(false)
    await submit()
    await settle()
    expect(calls.find(c => c.name === 'connect').body.apiToken).toBeUndefined()
    expect(container.querySelector('[role=alert]').textContent).toContain('无效')
  })

  it('工具就绪：标签「已接入 · 在线」，母舰地址、bot、主人、令牌还剩几天；有「重新接入」；没有多余的说明', async () => {
    fakeRoutes({ status: () => CONNECTED() })
    const { registered } = load()
    await render(registered[1].component)
    const t = visible()
    for (const want of ['已接入母舰', '已接入 · 在线', 'https://ms.example.com', '主助手', 'zhang-san-bot', '张三', '还剩 29 天']) expect(t).toContain(want)
    expect(container.querySelector('[role=status]')).toBeNull()
    expect(t).not.toContain('重开')
    expect(byText('重新接入')).toBeDefined()
    expect(container.querySelector('input')).toBeNull()
  })

  it('重开 App 之前：标签「插件已连上 · 等你重开 App」，不写「在线」；那句说明只出现一次', async () => {
    fakeRoutes({ status: () => CONNECTED({ capability: 'pending-restart' }) })
    const { registered } = load()
    await render(registered[1].component)
    const t = visible()
    expect(t).toContain('插件已连上 · 等你重开 App')
    expect(t).toContain('重开一次 App 后，你的 bot 才能收发母舰的消息。')
    expect(t).not.toContain('在线')
    expect(t).not.toContain('还差最后一步')
    expect(t.match(/重开/g)).toHaveLength(2) // 标签里一次、说明里一次
    expect(t.match(/才能收发母舰的消息/g)).toHaveLength(1)
    expect(container.querySelector('[role=status]')).not.toBeNull()
    expect(byText('再试一次')).toBeUndefined()
  })

  it('接入成功后也不再另外说一遍「已接入 / 还差最后一步」（状态标签已经说了）', async () => {
    let state = PENDING
    fakeRoutes({
      status: () => state,
      check: () => ({ ok: true, bots: [{ id: 'bot-main', name: '主助手', isMain: true }] }),
      connect: () => ((state = CONNECTED({ capability: 'pending-restart' })), { ok: true, message: '接入基本完成，还差最后一步：请退出并重新打开一次 App。', status: state })
    })
    const { registered } = load()
    await render(registered[1].component)
    await type(container.querySelector('#msc-token'), 'tok')
    await click(byText('检查令牌'))
    await settle()
    await type(container.querySelector('#msc-invite'), 'https://ms.example.com/join/msi_abcdef123456')
    await submit()
    await settle()
    const t = visible()
    expect(t).not.toContain('还差最后一步')
    expect(t).not.toContain('接入基本完成，')
    expect(t).toContain('插件已连上 · 等你重开 App')
    expect(container.querySelector('.msc-ok')).toBeNull()
  })

  it('工具没就绪（缺失 / 出错）：一句人话 + 怎么办 + 「再试一次」；出错带原因', async () => {
    const show = async over => {
      fakeRoutes({ status: () => CONNECTED(over) })
      const { registered } = load()
      if (root) await act(async () => root.unmount())
      root = undefined
      container.replaceChildren()
      await render(registered[1].component)
      return visible()
    }
    const missing = await show({ capability: 'missing', capabilityNote: 'bot 里还没有母舰的工具' })
    expect(missing).toContain('已接入 · bot 工具未就绪')
    expect(missing).toContain('你的 bot 还没有母舰的工具。点「再试一次」，然后重开一次 App。')
    expect(missing).not.toContain('在线')
    expect(byText('再试一次')).toBeDefined()
    const error = await show({ capability: 'error', capabilityNote: '令牌不在 DS Bot 的保险箱（Secrets）里' })
    expect(error).toContain('你的 bot 的母舰工具有问题：令牌不在 DS Bot 的保险箱（Secrets）里。点「再试一次」，然后重开一次 App；还不行请联系管理员。')
    expect(byText('再试一次')).toBeDefined()
    expect(error).not.toMatch(/Secrets 里 \)|undefined/)
    const unknown = await show({ capability: 'unknown' })
    expect(unknown).toContain('插件已连上')
    expect(unknown).toContain('暂时无法确认')
    expect(unknown).not.toContain('已接入 · 在线')
  })

  it('令牌不过期、停用、连接中：各有各的说法', async () => {
    const show = async over => {
      fakeRoutes({ status: () => CONNECTED(over) })
      const { registered } = load()
      if (root) await act(async () => root.unmount())
      root = undefined
      container.replaceChildren()
      await render(registered[1].component)
      return visible()
    }
    expect(await show({ tokenDaysLeft: null })).toContain('不会过期')
    expect(await show({ phase: 'revoked' })).toContain('已被停用，请重新接入')
    const connecting = await show({ phase: 'connecting' })
    expect(connecting).toContain('已接入 · 正在连接')
    expect(connecting).not.toContain('已接入 · 在线')
  })

  it('「再试一次」调 finish；「重新接入」回到表单，可取消', async () => {
    let state = CONNECTED({ capability: 'missing' })
    const calls = fakeRoutes({ status: () => state, finish: () => ((state = CONNECTED({ capability: 'pending-restart' })), { ok: true, message: '接入基本完成。', status: state }), check: () => ({ ok: true, bots: [{ id: 'bot-main', name: '主助手', isMain: true }] }) })
    const { registered } = load()
    await render(registered[1].component)
    await click(byText('再试一次'))
    await settle()
    expect(calls.some(c => c.name === 'finish' && c.method === 'POST')).toBe(true)
    expect(visible()).toContain('插件已连上 · 等你重开 App')
    await click(byText('重新接入'))
    expect(container.querySelector('#msc-invite')).not.toBeNull()
    expect(container.textContent).toContain('新的邀请链接')
    await click(byText('取消'))
    expect(container.textContent).toContain('接入基本完成')
  })

  it('配置文件管理的：只显示状态，没有「重新接入」', async () => {
    fakeRoutes({ status: () => ({ ...CONNECTED(), mode: 'managed' }) })
    const { registered } = load()
    await render(registered[1].component)
    expect(container.textContent).toContain('由配置文件管理')
    expect(byText('重新接入')).toBeUndefined()
  })

  it('读不到状态：说一句人话；英文界面用英文', async () => {
    globalThis.fetch = vi.fn(async () => Promise.reject(new Error('down')))
    const { registered } = load('en')
    await render(registered[1].component)
    expect(container.textContent).toContain('Cannot read the status')
    fakeRoutes({ status: () => PENDING })
    if (root) await act(async () => root.unmount())
    root = undefined
    container.replaceChildren()
    await render(registered[1].component)
    expect(container.textContent).toContain('1. Mothership invite link')
    expect(container.textContent).toContain('named "Mothership"')
  })

  it('请求的是相对路径 plugins-config/mothership-connect/…（跟着页面的基础地址，桌面版会转发）', async () => {
    fakeRoutes({ status: () => PENDING })
    const { registered } = load()
    await render(registered[1].component)
    expect(String(globalThis.fetch.mock.calls[0][0])).toMatch(/\/plugins-config\/mothership-connect\/status$/)
  })

  it('入口图标是一个 svg，随 size 变化', async () => {
    const { registered } = load()
    await render(() => registered[0].component({ size: 28 }))
    expect(container.querySelector('svg').getAttribute('width')).toBe('28')
  })
})
