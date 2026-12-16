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

const BOTS = [{ id: 'bot-main', name: '主助手', isMain: true }, { id: 'bot-1', name: '审核员', isMain: false }]
const PENDING = { canAdd: false, mode: 'pending', bindings: [], mothershipUrl: '', versions: { plugin: '0.4.1', dsh: '0.2.3-alpha.2', dsBot: '0.4.3' }, bots: BOTS, defaultBotId: 'bot-main', needsApiToken: false, supportedDsBot: ['0.4.3', '0.4.5', '0.4.6', '0.4.7', '0.4.9'], disconnecting: false, apiUrl: 'http://127.0.0.1:17830', ready: true }
const binding = (over = {}) => ({ source: 'page', localBotId: 'bot-main', localBotName: '主助手', motherBotId: 'zhang-san-bot', owner: 'zhang', ownerName: '张三', role: 'dev', phase: 'online', tokenDaysLeft: 29, capability: 'ready', ...over })
const CONNECTED = (over = {}) => ({ ...PENDING, canAdd: true, mode: 'connected', bindings: [binding(over)], mothershipUrl: 'https://ms.example.com' })
const AWAITING = (approval = {}) => ({ ...PENDING, mode: 'awaiting', mothershipUrl: 'https://ms.example.com', approval: { kind: 'apply', state: 'waiting', personName: '王小明', submittedAt: new Date().toISOString(), mothershipUrl: 'https://ms.example.com', ...approval } })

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

/** 新版 Node 自带一个坏的实验性 localStorage（没给文件路径），会盖住 jsdom 的：换一个内存版，页面的「列表 / 卡片」偏好才读写得了。 */
function memoryStorage() {
  const data = new Map()
  return { getItem: k => (data.has(String(k)) ? data.get(String(k)) : null), setItem: (k, v) => void data.set(String(k), String(v)), removeItem: k => void data.delete(String(k)), clear: () => data.clear() }
}

let root
let container
beforeEach(() => {
  Object.defineProperty(window, 'localStorage', { value: memoryStorage(), configurable: true })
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
/** 按按钮上的字找（大按钮里有标题和说明两段字，取标题）。 */
const $btn = text => buttons().find(b => b.textContent === text || b.querySelector('strong')?.textContent === text)
/** 「⋯」菜单里的「断开母舰」：先点这一行（或这张卡）的「更多操作」。 */
const openMenu = async (scope = container) => click(scope.querySelector('[aria-label="更多操作"]'))
/** 点「详情」展开不常看的字段（令牌到期等）。 */
const openDetails = async (scope = container) => click([...scope.querySelectorAll('button')].find(b => b.textContent === '详情'))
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

  describe('底部小字：插件版本（没有信息表的状态）', () => {
    it('待接入首页、申请表单、等审核、重新接入：底部都写「插件版本 0.4.1」', async () => {
      fakeRoutes({ status: () => PENDING })
      const { registered } = load()
      await render(registered[1].component)
      expect(visible()).toContain('插件版本 0.4.1')
      expect(container.querySelector('.msc-footer')).not.toBeNull()
      await click($btn('申请加入'))
      expect(visible()).toContain('插件版本 0.4.1')
      if (root) await act(async () => root.unmount())
      root = undefined
      container.replaceChildren()
      fakeRoutes({ status: () => AWAITING() })
      const w = load()
      await render(w.registered[1].component)
      expect(visible()).toContain('插件版本 0.4.1')
      if (root) await act(async () => root.unmount())
      root = undefined
      container.replaceChildren()
      fakeRoutes({ status: () => CONNECTED() })
      const c = load()
      await render(c.registered[1].component)
      expect(container.querySelector('.msc-footer')).toBeNull() // 已接入有信息表，不重复
      await click($btn('接入另一个 bot'))
      expect(visible()).toContain('插件版本 0.4.1')
    })

    it('英文界面：Plugin version', async () => {
      fakeRoutes({ status: () => PENDING })
      const { registered } = load('en')
      await render(registered[1].component)
      expect(visible()).toContain('Plugin version 0.4.1')
    })
  })

  describe('首页：两个大按钮', () => {
    it('「我有邀请链接」「申请加入」；没有令牌栏，也没有技术词', async () => {
      fakeRoutes({ status: () => PENDING })
      const { registered } = load()
      await render(registered[1].component)
      const t = visible().replace(container.querySelector('[data-testid="diag-notice"]').textContent, '') // 运行日志的告知里要写「不含……令牌」，单独去掉再查技术词
      expect(byText('我有邀请链接', '.msc-bigbtn') ?? $btn('我有邀请链接')).toBeTruthy()
      expect($btn('申请加入')).toBeTruthy()
      expect(container.querySelector('input')).toBeNull()
      expect(t).not.toMatch(/YAML|命令行|cordis|json|webServer|终端|配置文件|stateDir|令牌/i)
    })
  })

  describe('邀请链接', () => {
    it('不用填 DS Bot 令牌（只一句说明）；多个 bot 才显示选择，默认主 bot；POST 的内容对；成功后显示状态', async () => {
      let state = PENDING
      const calls = fakeRoutes({ status: () => state, connect: () => ((state = CONNECTED({ capability: 'pending-restart' })), { ok: true, message: '接入基本完成。', status: state }) })
      const { registered } = load()
      await render(registered[1].component)
      await click($btn('我有邀请链接'))
      expect(container.querySelector('#msc-token')).toBeNull()
      expect(visible()).toContain('插件会在 DS Bot 里开启本机 API、建一个叫「母舰」的令牌，在设置里能看到和删除。')
      expect(container.querySelector('#msc-bot').value).toBe('bot-main')
      expect($btn('接入').disabled).toBe(true)
      await type(container.querySelector('#msc-invite'), '  https://ms.example.com/join/msi_abcdef123456 ')
      await submit()
      await settle()
      expect(calls.find(c => c.name === 'connect')).toMatchObject({ method: 'POST', body: { invite: 'https://ms.example.com/join/msi_abcdef123456', botId: 'bot-main' } })
      expect(calls.find(c => c.name === 'connect').body.apiToken).toBeUndefined()
      expect(visible()).toContain('插件已连上 · 等你重开 App')
    })

    it('只有一个 bot：不显示选择', async () => {
      fakeRoutes({ status: () => ({ ...PENDING, bots: [BOTS[0]] }) })
      const { registered } = load()
      await render(registered[1].component)
      await click($btn('我有邀请链接'))
      expect(container.querySelector('#msc-bot')).toBeNull()
    })

    it('群邀请：返回 person_name_required 时，页面让填「你的名字」再提交，带上 personName', async () => {
      let state = PENDING
      const calls = fakeRoutes({
        status: () => state,
        connect: (body) => (body.personName ? ((state = CONNECTED()), { ok: true, message: '', status: state }) : { ok: false, code: 'person_name_required', message: '这是一个群邀请，请填你的名字（同事们看到的就是它）。' })
      })
      const { registered } = load()
      await render(registered[1].component)
      await click($btn('我有邀请链接'))
      expect(container.querySelector('#msc-person')).toBeNull()
      await type(container.querySelector('#msc-invite'), 'https://ms.example.com/join/msi_group00000001')
      await submit()
      await settle()
      expect(container.querySelector('#msc-person')).not.toBeNull()
      expect(container.querySelector('[role=alert]').textContent).toContain('你的名字')
      expect($btn('接入').disabled).toBe(true) // 名字没填
      await type(container.querySelector('#msc-person'), '张三')
      await submit()
      await settle()
      expect(calls.filter(c => c.name === 'connect').map(c => c.body.personName)).toEqual([undefined, '张三'])
      expect(visible()).toContain('已接入 · 在线')
    })

    it('错误：一句人话放在 role=alert 里，表单还在，可以改了重试', async () => {
      fakeRoutes({ status: () => PENDING, connect: () => ({ ok: false, message: '这个邀请码无效。请向管理员要一个新的邀请链接。' }) })
      const { registered } = load()
      await render(registered[1].component)
      await click($btn('我有邀请链接'))
      await type(container.querySelector('#msc-invite'), 'https://ms.example.com/join/msi_x1234567')
      await submit()
      await settle()
      expect(container.querySelector('[role=alert]').textContent).toContain('无效')
      expect(container.querySelector('#msc-invite')).not.toBeNull()
    })

    it('不能自动建令牌（DS Bot 版本没验证过）：才出现令牌栏（密码框）和怎么建的说明（写明当前版本和验证过的版本）；没填不能提交', async () => {
      const calls = fakeRoutes({ status: () => ({ ...PENDING, versions: { ...PENDING.versions, dsBot: '0.4.8' }, needsApiToken: true }), connect: () => ({ ok: true, message: '', status: CONNECTED() }) })
      const { registered } = load()
      await render(registered[1].component)
      await click($btn('我有邀请链接'))
      expect(container.querySelector('#msc-token').type).toBe('password')
      const t = visible()
      expect(t).toContain('这个版本的 DS Bot（0.4.8）插件还没验证过')
      expect(t).toContain('已验证的版本：0.4.3、0.4.5、0.4.6、0.4.7、0.4.9')
      expect(t).toContain('设置 → Connect → API')
      expect(t).toContain('名字填「母舰」')
      expect(t).toContain('read、message、memory:write')
      expect(t).not.toContain('插件会在 DS Bot 里开启本机 API')
      await type(container.querySelector('#msc-invite'), 'https://ms.example.com/join/msi_abcdef123456')
      expect($btn('接入').disabled).toBe(true)
      await type(container.querySelector('#msc-token'), 'dsb_secret_token')
      await submit()
      await settle()
      expect(calls.find(c => c.name === 'connect').body.apiToken).toBe('dsb_secret_token')
      expect(visible()).not.toContain('dsb_secret_token')
    })
  })

  describe('申请加入', () => {
    it('没有预置地址：要填母舰地址；填名字；角色下拉来自母舰公开信息（可不选）；POST 的内容对；提交后显示等审核', async () => {
      let state = PENDING
      const calls = fakeRoutes({
        status: () => state,
        info: () => ({ ok: true, message: '', roles: [{ key: 'dev', label: '开发' }, { key: 'ui', label: 'UI 设计' }] }),
        apply: () => ((state = AWAITING()), { ok: true, message: '已提交，等管理员审核。', status: state })
      })
      const { registered } = load()
      await render(registered[1].component)
      await click($btn('申请加入'))
      expect(container.querySelector('#msc-ms')).not.toBeNull()
      expect(container.querySelector('#msc-role')).toBeNull() // 还不知道地址，没有角色
      await type(container.querySelector('#msc-person'), '王小明')
      expect($btn('申请').disabled).toBe(true) // 地址没填
      await type(container.querySelector('#msc-ms'), 'https://ms.example.com')
      await act(async () => container.querySelector('#msc-ms').dispatchEvent(new FocusEvent('focusout', { bubbles: true })))
      await settle()
      expect(calls.find(c => c.name === 'info').body).toEqual({ mothershipUrl: 'https://ms.example.com' })
      expect([...container.querySelector('#msc-role').options].map(o => o.textContent)).toEqual(['（不选）', '开发', 'UI 设计'])
      await type(container.querySelector('#msc-role'), 'dev')
      await submit()
      await settle()
      expect(calls.find(c => c.name === 'apply').body).toEqual({ mothershipUrl: 'https://ms.example.com', personName: '王小明', role: 'dev', botId: 'bot-main' })
      expect(visible()).toContain('已提交，等管理员审核')
    })

    it('有预置地址：地址不显示（「高级」里能改）；角色自动加载；不选角色就不带 role', async () => {
      const calls = fakeRoutes({
        status: () => ({ ...PENDING, presetUrl: 'https://preset.example.com' }),
        info: () => ({ ok: true, message: '', roles: [{ key: 'dev', label: '开发' }] }),
        apply: () => ({ ok: true, message: '', status: AWAITING() })
      })
      const { registered } = load()
      await render(registered[1].component)
      await click($btn('申请加入'))
      await settle()
      expect(visible()).not.toContain('preset.example.com') // 预置的地址不显示
      expect(container.querySelector('details.msc-adv input').placeholder).toBe('https://preset.example.com') // 「高级」里能改
      expect(calls.find(c => c.name === 'info').body).toEqual({ mothershipUrl: 'https://preset.example.com' })
      await type(container.querySelector('#msc-person'), '王小明')
      await submit()
      await settle()
      const body = calls.find(c => c.name === 'apply').body
      expect(body).toMatchObject({ personName: '王小明', botId: 'bot-main' })
      expect(body.mothershipUrl).toBeUndefined() // 没改就让插件用预置的
      expect(body.role).toBeUndefined()
    })

    it('母舰不开放申请（applyEnabled=false）：预置地址时首页不显示「申请加入」；手填地址时表单里说一句并且不能提交', async () => {
      fakeRoutes({ status: () => ({ ...PENDING, presetUrl: 'https://preset.example.com' }), info: () => ({ ok: true, message: '这个母舰不开放申请加入。', roles: [], applyEnabled: false }) })
      const { registered } = load()
      await render(registered[1].component)
      await settle()
      expect($btn('我有邀请链接')).toBeTruthy()
      expect($btn('申请加入')).toBeUndefined()

      if (root) await act(async () => root.unmount())
      root = undefined
      container.replaceChildren()
      fakeRoutes({ status: () => PENDING, info: () => ({ ok: true, message: '', roles: [], applyEnabled: false }) })
      const again = load()
      await render(again.registered[1].component)
      await click($btn('申请加入'))
      await type(container.querySelector('#msc-person'), '王小明')
      await type(container.querySelector('#msc-ms'), 'https://ms.example.com')
      await act(async () => container.querySelector('#msc-ms').dispatchEvent(new FocusEvent('focusout', { bubbles: true })))
      await settle()
      expect(visible()).toContain('这个母舰不开放申请加入。请向管理员要一个邀请链接。')
      expect($btn('申请').disabled).toBe(true)
    })

    it('取不到角色清单（info 失败）：不显示角色栏，不挡申请', async () => {
      fakeRoutes({ status: () => ({ ...PENDING, presetUrl: 'https://preset.example.com' }), info: () => ({ ok: false, message: '暂时取不到角色清单，可以不选。', roles: [] }) })
      const { registered } = load()
      await render(registered[1].component)
      await click($btn('申请加入'))
      await settle()
      expect(container.querySelector('#msc-role')).toBeNull()
      await type(container.querySelector('#msc-person'), '王小明')
      expect($btn('申请').disabled).toBe(false)
    })
  })

  describe('等管理员审核', () => {
    it('已提交：说清楚在等，关了页面 / 退出 App 也继续等；可以取消申请', async () => {
      const calls = fakeRoutes({ status: () => AWAITING(), cancel: () => ({ ok: true, message: '', status: PENDING }) })
      const { registered } = load()
      await render(registered[1].component)
      const t = visible()
      expect(t).toContain('已提交，等管理员审核')
      expect(t).toContain('管理员批准后会自动完成')
      expect(t).toContain('王小明')
      await click($btn('取消申请'))
      await settle()
      expect(calls.some(c => c.name === 'cancel' && c.method === 'POST')).toBe(true)
      expect(visible()).toContain('我有邀请链接')
    })

    it('被拒绝：给理由 + 「重新申请」；过期：给人话 + 「重新申请」', async () => {
      let state = AWAITING({ state: 'denied', reason: '名字对不上，请用真名重新申请' })
      fakeRoutes({ status: () => state, cancel: () => ((state = PENDING), { ok: true, message: '', status: state }) })
      const { registered } = load()
      await render(registered[1].component)
      expect(visible()).toContain('管理员没有批准这次申请')
      expect(visible()).toContain('理由：名字对不上，请用真名重新申请')
      await click($btn('重新申请'))
      await settle()
      expect(visible()).toContain('申请加入') // 回到首页

      const expired = AWAITING({ state: 'expired' })
      fakeRoutes({ status: () => expired, cancel: () => ({ ok: true, message: '', status: PENDING }) })
      if (root) await act(async () => root.unmount())
      root = undefined
      container.replaceChildren()
      const again = load()
      await render(again.registered[1].component)
      expect(visible()).toContain('这次申请已过期')
      expect($btn('重新申请')).toBeTruthy()
    })

    it('令牌已经领走过（delivered）：和过期分开说，也能重新申请', async () => {
      fakeRoutes({ status: () => AWAITING({ state: 'delivered' }) })
      const { registered } = load()
      await render(registered[1].component)
      expect(visible()).toContain('这次申请已经办完了')
      expect(visible()).toContain('令牌已经领走过，不会再给第二次')
      expect($btn('重新申请')).toBeTruthy()
    })

    it('拒绝没写理由：不显示「理由」一行', async () => {
      fakeRoutes({ status: () => AWAITING({ state: 'denied' }) })
      const { registered } = load()
      await render(registered[1].component)
      expect(visible()).not.toContain('理由：')
    })
  })

  describe('已接入的状态', () => {
    it('工具就绪：标签「已接入 · 在线」，母舰地址、bot、主人、令牌还剩几天；有「接入另一个 bot」「断开母舰」；没有多余的说明', async () => {
      fakeRoutes({ status: () => CONNECTED() })
      const { registered } = load()
      await render(registered[1].component)
      for (const want of ['已接入 · 在线', 'https://ms.example.com', '主助手', 'zhang-san-bot', '张三']) expect(visible()).toContain(want)
      expect(visible()).not.toContain('还剩 29 天') // 令牌到期在「详情」里，默认收起
      await openDetails()
      expect(visible()).toContain('还剩 29 天')
      expect(container.querySelector('[role=status]')).toBeNull()
      expect(visible()).not.toContain('等你重开') // 没有「等你重开 App」的状态提示（新 bot 的小提示「重开一次 App 就能用了」是另一回事）
      expect(visible()).not.toContain('才能收发母舰的消息')
      expect($btn('接入另一个 bot')).toBeTruthy()
      expect($btn('断开母舰')).toBeUndefined() // 在「⋯」菜单里，点开才有
      await openMenu()
      expect($btn('断开母舰')).toBeTruthy()
    })

    it('信息表里有「插件版本」和「DSH / DS Bot」；拿不准的写「未知」', async () => {
      fakeRoutes({ status: () => CONNECTED() })
      const { registered } = load()
      await render(registered[1].component)
      const t = visible()
      expect(t).toContain('插件版本')
      expect(t).toContain('0.4.1')
      expect(t).toContain('DSH / DS Bot')
      expect(t).toContain('0.2.3-alpha.2 / 0.4.3')
      fakeRoutes({ status: () => ({ ...CONNECTED(), versions: { plugin: '0.4.1', dsh: null, dsBot: null } }) })
      if (root) await act(async () => root.unmount())
      root = undefined
      container.replaceChildren()
      const again = load()
      await render(again.registered[1].component)
      expect(visible()).toContain('未知 / 未知')
    })

    it('重开 App 之前（已接入）：信息表里也有插件版本', async () => {
      fakeRoutes({ status: () => CONNECTED({ capability: 'pending-restart' }) })
      const { registered } = load()
      await render(registered[1].component)
      expect(visible()).toContain('插件版本')
    })

    it('重开 App 之前：标签「插件已连上 · 等你重开 App」，不写「在线」；那句说明只出现一次（运行时还没起也一样）', async () => {
      fakeRoutes({ status: () => CONNECTED({ capability: 'pending-restart', phase: 'starting' }) })
      const { registered } = load()
      await render(registered[1].component)
      const t = visible()
      expect(t).toContain('插件已连上 · 等你重开 App')
      expect(t).not.toContain('在线')
      expect(t.match(/才能收发母舰的消息/g)).toHaveLength(1)
      expect($btn('再试一次')).toBeUndefined()
    })

    it('网页版（经代理的网址，status.remote）：没有 App 可以重开，改成「重启 DSH 服务」；本机打开还是「重开 App」', async () => {
      fakeRoutes({ status: () => ({ ...CONNECTED({ capability: 'pending-restart', phase: 'starting' }), remote: true }) })
      const { registered } = load()
      await render(registered[1].component)
      let t = visible()
      expect(t).toContain('插件已连上 · 等管理员重启 DSH')
      expect(t).toContain('重启一次 DSH 服务 后，你的 bot 才能收发母舰的消息。')
      expect(t).not.toContain('App')
      await act(async () => root.unmount())
      root = undefined
      fakeRoutes({ status: () => ({ ...CONNECTED({ capability: 'missing' }), remote: true }) })
      await render(load().registered[1].component)
      t = visible()
      expect(t).toContain('点「再试一次」，然后重启一次 DSH 服务。')
      expect(t).not.toContain('重开')
    })

    it('工具没就绪（缺失 / 出错 / 无法确认）：一句人话 + 怎么办 + 「再试一次」', async () => {
      const show = async over => {
        fakeRoutes({ status: () => CONNECTED(over) })
        const { registered } = load()
        if (root) await act(async () => root.unmount())
        root = undefined
        container.replaceChildren()
        await render(registered[1].component)
        return visible()
      }
      expect(await show({ capability: 'missing' })).toContain('你的 bot 还没有母舰的工具。点「再试一次」，然后重开一次 App。')
      expect($btn('再试一次')).toBeTruthy()
      const error = await show({ capability: 'error', capabilityNote: '令牌不在 DS Bot 的保险箱（Secrets）里' })
      expect(error).toContain('你的 bot 的母舰工具有问题：令牌不在 DS Bot 的保险箱（Secrets）里。点「再试一次」，然后重开一次 App；还不行请联系管理员。')
      const unknown = await show({ capability: 'unknown' })
      expect(unknown).toContain('暂时无法确认')
      expect(unknown).not.toContain('已接入 · 在线')
      await show({ tokenDaysLeft: null })
      await openDetails()
      expect(visible()).toContain('不会过期')
      expect(await show({ phase: 'revoked' })).toContain('已被停用，请重新接入')
      expect(await show({ phase: 'connecting' })).toContain('已接入 · 正在连接')
    })

    it('「再试一次」调 finish；「接入另一个 bot」回到首页，可取消', async () => {
      let state = CONNECTED({ capability: 'missing' })
      const calls = fakeRoutes({ status: () => state, finish: () => ((state = CONNECTED({ capability: 'pending-restart' })), { ok: true, message: '接入基本完成。', status: state }) })
      const { registered } = load()
      await render(registered[1].component)
      await click($btn('再试一次'))
      await settle()
      expect(calls.some(c => c.name === 'finish' && c.method === 'POST')).toBe(true)
      expect(visible()).toContain('插件已连上 · 等你重开 App')
      await click($btn('接入另一个 bot'))
      expect(visible()).toContain('我有邀请链接')
      expect(visible()).toContain('接入另一个 bot：先选要接入的 bot')
      expect(visible()).not.toContain('重新接入需要') // 不再是「重新接入」的说法
      await click($btn('取消'))
      expect(visible()).toContain('插件已连上 · 等你重开 App')
    })

    it('断开母舰：要确认；确认后调 disconnect，回到首页并说明重开 App 后清理', async () => {
      let state = CONNECTED()
      const calls = fakeRoutes({ status: () => state, disconnect: () => ((state = { ...PENDING, disconnecting: true }), { ok: true, message: '已断开。', status: state }) })
      const { registered } = load()
      await render(registered[1].component)
      await openMenu()
      await click($btn('断开母舰'))
      expect(visible()).toContain('确定要断开吗')
      expect(calls.some(c => c.name === 'disconnect')).toBe(false) // 还没确认
      await click($btn('取消'))
      expect(calls.some(c => c.name === 'disconnect')).toBe(false)
      expect(visible()).toContain('已接入 · 在线')
      await openMenu()
      await click($btn('断开母舰'))
      await click($btn('确定断开'))
      await settle()
      expect(calls.filter(c => c.name === 'disconnect' && c.method === 'POST')).toHaveLength(1)
      expect(visible()).toContain('已断开。重开一次 App 后，插件会清理干净。')
      expect(visible()).toContain('我有邀请链接')
    })

    it('配置文件管理的：只显示状态，没有「重新接入」「断开母舰」', async () => {
      fakeRoutes({ status: () => ({ ...CONNECTED({ source: 'config' }), mode: 'managed' }) })
      const { registered } = load()
      await render(registered[1].component)
      expect(container.textContent).toContain('写在配置文件里') // 说明
      expect(container.querySelector('.msc-tag').textContent).toBe('配置文件') // 标签
      expect(container.querySelector('[aria-label="更多操作"]')).toBeNull() // 没有「⋯」菜单，不能断开
      expect($btn('断开母舰')).toBeUndefined()
    })
  })

  describe('一个 DS Bot 里接入多个 bot', () => {
    const TWO = (over = {}) => ({ ...CONNECTED(), bots: [{ id: 'bot-main', name: '主助手', isMain: true, bound: true }, { id: 'bot-1', name: '审核员', isMain: false, bound: true }, { id: 'bot-dev', name: '开发助手', isMain: false, bound: false }], defaultBotId: 'bot-dev', bindings: [binding({ localBotId: 'bot-main', localBotName: '主助手', motherBotId: 'main-alice' }), binding({ localBotId: 'bot-1', localBotName: '审核员', motherBotId: 'review-alice', capability: 'pending-restart' })], ...over })
    const cards = () => [...container.querySelectorAll('[data-testid="binding-card"]')]

    it('每个 bot 一张卡（各自的状态、标题带 bot 名），下面有「接入另一个 bot」；点开只能选还没接入的 bot', async () => {
      fakeRoutes({ status: () => TWO() })
      const { registered } = load()
      await render(registered[1].component)
      expect(cards().map(c => c.dataset.bot)).toEqual(['bot-main', 'bot-1'])
      expect(cards()[0].textContent).toContain('主助手')
      expect(cards()[0].textContent).toContain('已接入 · 在线')
      expect(cards()[1].textContent).toContain('审核员')
      expect(cards()[1].textContent).toContain('插件已连上 · 等你重开 App')
      expect(cards()[0].textContent).not.toContain('等你重开 App')
      await click($btn('接入另一个 bot'))
      await click($btn('我有邀请链接'))
      // 只剩一个没接入的 bot：不用选，也不会出现已接入的
      expect(container.querySelector('#msc-bot')).toBeNull()
      expect(visible()).not.toContain('主助手')
    })

    it('接入另一个 bot：专门的说明；选 bot 的一块排在最前面，只剩一个也显示它的名字（只读）；选了方式之后它还留在上面；第一次接入时没有这一块', async () => {
      fakeRoutes({ status: () => TWO() })
      const { registered } = load()
      await render(registered[1].component)
      await click($btn('接入另一个 bot'))
      expect(container.querySelector('[data-testid="intro"]').textContent).toBe('接入另一个 bot：先选要接入的 bot，再选用邀请链接还是申请加入。')
      const fixed = container.querySelector('[data-testid="bot-fixed"]')
      expect(fixed.textContent).toContain('开发助手')
      expect(fixed.textContent).not.toContain('主助手')
      expect(container.querySelector('select')).toBeNull() // 只读，不是下拉
      expect(container.querySelector('.msc-root').textContent.indexOf('开发助手')).toBeLessThan(container.querySelector('.msc-root').textContent.indexOf('我有邀请链接')) // 排在两个选项前面
      await click($btn('申请加入'))
      expect(container.querySelector('[data-testid="bot-fixed"]').textContent).toContain('开发助手') // 选了方式之后还在
      // 第一次接入（还没有任何接入的）：没有这一块
      await act(async () => root.unmount())
      root = undefined
      fakeRoutes({ status: () => PENDING })
      await render(load().registered[1].component)
      expect(container.querySelector('[data-testid="bot-fixed"]')).toBeNull()
      expect(container.querySelector('[data-testid="intro"]').textContent).not.toContain('接入另一个')
    })

    it('接入另一个 bot，还有好几个没接入：下拉框只列没接入的，选了哪个，请求里就带哪个', async () => {
      const bots = [{ id: 'bot-main', name: '主助手', isMain: true, bound: false }, { id: 'bot-1', name: '审核员', isMain: false, bound: true }, { id: 'bot-ui', name: 'UI走查', isMain: false, bound: false }, { id: 'bot-dev', name: '开发助手', isMain: false, bound: false }]
      const calls = fakeRoutes({ status: () => TWO({ bots, defaultBotId: 'bot-main' }), info: () => ({ ok: true, message: '', roles: [] }), apply: () => ({ ok: true, message: '', status: TWO() }) })
      const { registered } = load()
      await render(registered[1].component)
      await click($btn('接入另一个 bot'))
      const select = container.querySelector('select#msc-bot')
      expect([...select.options].map(o => o.textContent)).toEqual(['主助手', 'UI走查', '开发助手'])
      expect(container.querySelectorAll('select#msc-bot')).toHaveLength(1)
      await click($btn('申请加入'))
      expect(container.querySelectorAll('select#msc-bot')).toHaveLength(1) // 表单里不再重复一个
      await act(async () => { select.value = 'bot-ui'; select.dispatchEvent(new Event('change', { bubbles: true })) })
      await type(container.querySelector('#msc-person'), '张三')
      await submit()
      await settle()
      expect(calls.find(c => c.name === 'apply').body).toMatchObject({ botId: 'bot-ui', personName: '张三' })
    })

    it('经代理的网址（remote）：「申请加入」排在前面、带「推荐」和一句说明；本机打开没有', async () => {
      fakeRoutes({ status: () => ({ ...TWO(), remote: true }) })
      const { registered } = load()
      await render(registered[1].component)
      await click($btn('接入另一个 bot'))
      const big = [...container.querySelectorAll('.msc-bigbtn')]
      expect(big.map(b => b.querySelector('strong').textContent.replace('推荐', ''))).toEqual(['申请加入', '我有邀请链接'])
      expect(big[0].textContent).toContain('推荐')
      expect(container.querySelector('[data-testid="remote-hint"]').textContent).toContain('邀请链接里写的是对外地址')
      await act(async () => root.unmount())
      root = undefined
      fakeRoutes({ status: () => TWO() })
      await render(load().registered[1].component)
      await click($btn('接入另一个 bot'))
      expect([...container.querySelectorAll('.msc-bigbtn')].map(b => b.querySelector('strong').textContent)).toEqual(['我有邀请链接', '申请加入'])
      expect(container.querySelector('[data-testid="remote-hint"]')).toBeNull()
      expect(visible()).not.toContain('推荐')
    })

    it('申请加入表单：「你的名字」默认用已接入的 bot 的主人名字（同一个人的 DS Bot）；还没接入过就留空', async () => {
      fakeRoutes({ status: () => TWO(), info: () => ({ ok: true, message: '', roles: [] }) })
      const { registered } = load()
      await render(registered[1].component)
      await click($btn('接入另一个 bot'))
      await click($btn('申请加入'))
      expect(container.querySelector('#msc-person').value).toBe('张三')
      await act(async () => root.unmount())
      root = undefined
      fakeRoutes({ status: () => PENDING, info: () => ({ ok: true, message: '', roles: [] }) })
      await render(load().registered[1].component)
      await click($btn('申请加入'))
      expect(container.querySelector('#msc-person').value).toBe('')
    })

    it('「高级」里的母舰地址：再接入另一个 bot 时显示已接入的那个地址（只能接到同一个母舰）；是内部地址就说明「是同一个母舰」；公网地址不说', async () => {
      fakeRoutes({ status: () => ({ ...TWO(), mothershipUrl: 'http://127.0.0.1:18700', presetUrl: 'http://10.0.0.5:18700' }), info: () => ({ ok: true, message: '', roles: [] }) })
      const { registered } = load()
      await render(registered[1].component)
      await click($btn('接入另一个 bot'))
      await click($btn('申请加入'))
      expect(container.querySelector('[data-testid="addr-using"]').textContent).toBe('现在用的母舰地址：http://127.0.0.1:18700')
      expect(container.querySelector('details.msc-adv input').placeholder).toBe('http://127.0.0.1:18700')
      expect(container.querySelector('[data-testid="internal-hint"]').textContent).toContain('内部地址')
      expect(container.querySelector('[data-testid="internal-hint"]').textContent).toContain('同一个母舰')
      await act(async () => root.unmount())
      root = undefined
      fakeRoutes({ status: () => ({ ...TWO(), mothershipUrl: 'https://ms.example.com' }), info: () => ({ ok: true, message: '', roles: [] }) })
      await render(load().registered[1].component)
      await click($btn('接入另一个 bot'))
      await click($btn('申请加入'))
      expect(container.querySelector('[data-testid="addr-using"]').textContent).toContain('https://ms.example.com')
      expect(container.querySelector('[data-testid="internal-hint"]')).toBeNull()
      // 第一次接入、预置的是内部地址：地址不显示，但说明一句
      await act(async () => root.unmount())
      root = undefined
      fakeRoutes({ status: () => ({ ...PENDING, presetUrl: 'http://192.168.1.8:18700' }), info: () => ({ ok: true, message: '', roles: [] }) })
      await render(load().registered[1].component)
      await click($btn('申请加入'))
      expect(container.querySelector('[data-testid="addr-using"]')).toBeNull()
      expect(container.querySelector('[data-testid="internal-hint"]')).not.toBeNull()
      expect(visible()).not.toContain('192.168.1.8')
    })

    it('页头只写一次共用信息（母舰地址、插件版本、DSH / DS Bot 版本）；每个 bot 那一行里没有这些，只有自己的名字、状态、母舰里的名字、主人和角色', async () => {
      fakeRoutes({ status: () => TWO({ promptLog: { configEnabled: true, enabled: true, dsBotVersion: '0.4.3' } }) })
      const { registered } = load()
      await render(registered[1].component)
      const meta = container.querySelector('[data-testid="meta"]').textContent
      expect(meta).toBe('https://ms.example.com · 插件版本 0.4.1 · DSH / DS Bot 0.2.3-alpha.2 / 0.4.3')
      expect(visible().match(/https:\/\/ms\.example\.com/g)).toHaveLength(1)
      expect(visible().match(/0\.2\.3-alpha\.2/g)).toHaveLength(1)
      for (const c of cards()) {
        expect(c.textContent).not.toContain('ms.example.com')
        expect(c.textContent).not.toContain('0.4.1')
      }
      expect(cards()[0].textContent).toContain('主助手')
      expect(cards()[0].textContent).toContain('main-alice')
      expect(cards()[0].textContent).toContain('张三')
      expect(container.querySelectorAll('[data-testid="prompt-log-row"]')).toHaveLength(0) // 「同步会话日志」平时不显示，在每张卡片的「详情」里（同一个开关）
    })

    it('显示方式「列表 / 卡片」可以切换：默认列表（一个圆角面板里一行一个 bot），切到卡片是网格；选择记在浏览器里，下次进来沿用；存坏了回到列表', async () => {
      fakeRoutes({ status: () => TWO() })
      window.localStorage.removeItem('mothership-connect-view')
      let { registered } = load()
      await render(registered[1].component)
      expect(container.querySelector('[data-testid="bots"]').className).toBe('msc-panel')
      expect(cards().every(c => c.classList.contains('msc-lrow'))).toBe(true)
      const seg = [...container.querySelectorAll('.msc-seg-btn')]
      expect(seg.map(b => [b.textContent, b.getAttribute('aria-pressed')])).toEqual([['列表', 'true'], ['卡片', 'false']])
      await click(seg[1])
      expect(container.querySelector('[data-testid="bots"]').className).toBe('msc-cards')
      expect(cards().every(c => c.classList.contains('msc-bcard'))).toBe(true)
      expect(cards().map(c => c.dataset.bot)).toEqual(['bot-main', 'bot-1']) // 两种显示的内容一样
      expect(cards()[1].textContent).toContain('插件已连上 · 等你重开 App')
      expect(window.localStorage.getItem('mothership-connect-view')).toBe('cards')
      // 重新进来：沿用卡片
      await act(async () => root.unmount())
      root = undefined
      fakeRoutes({ status: () => TWO() })
      await render(load().registered[1].component)
      expect(container.querySelector('[data-testid="bots"]').className).toBe('msc-cards')
      await click([...container.querySelectorAll('.msc-seg-btn')][0])
      expect(window.localStorage.getItem('mothership-connect-view')).toBe('list')
      // 存坏了（不是 list / cards）：当列表
      await act(async () => root.unmount())
      root = undefined
      window.localStorage.setItem('mothership-connect-view', '乱写的')
      fakeRoutes({ status: () => TWO() })
      await render(load().registered[1].component)
      expect(container.querySelector('[data-testid="bots"]').className).toBe('msc-panel')
    })

    it('「⋯」菜单：点开出「断开母舰」，Esc 或点别处收起；卡片里一样；「详情」点开 / 收起', async () => {
      fakeRoutes({ status: () => TWO() })
      window.localStorage.setItem('mothership-connect-view', 'cards')
      const { registered } = load()
      await render(registered[1].component)
      const more = cards()[0].querySelector('[aria-label="更多操作"]')
      expect(more.getAttribute('aria-expanded')).toBe('false')
      await click(more)
      expect(more.getAttribute('aria-expanded')).toBe('true')
      expect(cards()[0].querySelector('[role="menuitem"]').textContent).toBe('断开母舰')
      await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })))
      expect(cards()[0].querySelector('[role="menu"]')).toBeNull()
      await click(more)
      await act(async () => document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })))
      expect(cards()[0].querySelector('[role="menu"]')).toBeNull()
      const detail = [...cards()[0].querySelectorAll('button')].find(b => b.textContent === '详情')
      expect(cards()[0].textContent).not.toContain('还剩 29 天')
      await click(detail)
      expect(cards()[0].textContent).toContain('还剩 29 天')
      expect([...cards()[0].querySelectorAll('button')].some(b => b.textContent === '收起')).toBe(true)
      await click([...cards()[0].querySelectorAll('button')].find(b => b.textContent === '收起'))
      expect(cards()[0].textContent).not.toContain('还剩 29 天')
      window.localStorage.removeItem('mothership-connect-view')
    })

    it('样式：一套圆角（面板 / 卡片 12px、按钮 8px）、窄宽度时一行折成两行、颜色来自宿主主题变量', () => {
      expect(source).toMatch(/\.msc-panel \{[^}]*border-radius: 12px/)
      expect(source).toMatch(/\.msc-bcard \{[^}]*border-radius: 12px/)
      expect(source).toMatch(/\.msc-card \{[^}]*border-radius: 12px/)
      expect(source).toMatch(/\.msc-btn \{[^}]*border-radius: 8px/)
      expect(source).toMatch(/@media \(max-width: 640px\) \{[^}]*\.msc-lrow-main \{ grid-template-columns: 32px minmax\(0, 1fr\) auto/)
      expect(source).toContain('--msc-border: var(--dsw-alias-color-border')
      expect(source).not.toMatch(/\.msc-(panel|bcard|lrow)[^{]*\{[^}]*#[0-9a-fA-F]{3,6}/) // 面板和卡片的颜色不写死
    })

    it('不能再加（bot 都接完了 / 有申请在等）：没有「接入另一个 bot」；等审核的申请显示在卡片上面', async () => {
      fakeRoutes({ status: () => TWO({ canAdd: false, approval: { kind: 'apply', state: 'waiting', personName: '王小明', submittedAt: new Date().toISOString(), mothershipUrl: 'https://ms.example.com' } }) })
      const { registered } = load()
      await render(registered[1].component)
      expect($btn('接入另一个 bot')).toBeUndefined()
      expect(visible()).toContain('王小明')
      expect(cards()).toHaveLength(2)
    })

    it('断开 / 再试一次：请求里带这个 bot 的 id，别的 bot 不受影响', async () => {
      let state = TWO({ bindings: [binding({ localBotId: 'bot-main', localBotName: '主助手', motherBotId: 'main-alice', capability: 'missing' }), binding({ localBotId: 'bot-1', localBotName: '审核员', motherBotId: 'review-alice' })] })
      const calls = fakeRoutes({ status: () => state, finish: () => ({ ok: true, message: '', status: state }), disconnect: () => ((state = { ...state, bindings: state.bindings.filter(b => b.localBotId !== 'bot-1') }), { ok: true, message: '已断开。', status: state }) })
      const { registered } = load()
      await render(registered[1].component)
      await click([...cards()[0].querySelectorAll('button')].find(b => b.textContent === '再试一次'))
      await settle()
      expect(calls.find(c => c.name === 'finish')?.body).toEqual({ botId: 'bot-main' })
      await openMenu(cards()[1])
      await click([...cards()[1].querySelectorAll('button')].find(b => b.textContent === '断开母舰'))
      await click($btn('确定断开'))
      await settle()
      expect(calls.find(c => c.name === 'disconnect')?.body).toEqual({ botId: 'bot-1' })
      expect(cards().map(c => c.dataset.bot)).toEqual(['bot-main'])
    })

    it('配置文件里写的那个只看状态，页面接入的可以断开；两种并存', async () => {
      fakeRoutes({ status: () => TWO({ bindings: [binding({ source: 'config', localBotId: 'bot-1', localBotName: '审核员' }), binding({ localBotId: 'bot-dev', localBotName: '开发助手', motherBotId: 'dev-alice' })] }) })
      const { registered } = load()
      await render(registered[1].component)
      expect(cards()[0].textContent).toContain('写在配置文件里')
      expect(cards()[0].querySelector('[aria-label="更多操作"]')).toBeNull()
      expect(cards()[1].querySelector('[aria-label="更多操作"]')).not.toBeNull()
      await openMenu(cards()[1])
      expect([...cards()[1].querySelectorAll('button')].some(b => b.textContent === '断开母舰')).toBe(true)
    })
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
    expect(visible()).toContain('I have an invite link')
    expect(visible()).toContain('Apply to join')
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
  describe('同步会话日志（卡片「详情」里的一行，平时不显示）', () => {
    const PL = (over = {}) => ({ configEnabled: true, enabled: true, dsBotVersion: '0.4.5', ...over })
    const connected = (pl = {}) => ({ ...CONNECTED(), promptLog: PL(pl) })
    const TEAM = { ok: true, supported: true, teamEnabled: true }
    const row = () => container.querySelector('[data-testid="prompt-log-row"]')
    const sw = () => container.querySelector('[data-testid="prompt-log-switch"]')
    const isOn = () => sw().getAttribute('aria-checked')
    /** 点开第一张卡片的「详情」/ Details。 */
    const openDetails = async () => click(container.querySelector('[data-testid="binding-card"] button[aria-expanded]'))

    it('平时不显示；点卡片的「详情」才出现一行「同步会话日志」加一个开关（在卡片里面，不单独占一块）；默认开；正常时没有说明小字', async () => {
      const calls = fakeRoutes({ status: () => connected(), prompts: () => TEAM })
      await render(load().registered[1].component)
      expect(row()).toBeNull()
      expect(visible()).not.toContain('同步会话日志')
      expect(container.querySelector('.msc-settings')).toBeNull()
      expect(calls.some(c => c.name === 'prompts')).toBe(false)
      await openDetails()
      const card = container.querySelector('[data-testid="binding-card"]')
      expect(card.querySelector('dl.msc-kv-sm').contains(row())).toBe(true)
      expect(row().previousElementSibling.textContent).toBe('同步会话日志')
      expect(sw().getAttribute('role')).toBe('switch')
      expect(isOn()).toBe('true')
      expect(container.querySelector('[data-testid="prompt-log-note"]')).toBeNull()
      expect(visible()).not.toContain('上传到母舰')
    })

    it('「⋯」菜单是绝对定位往下弹的：列表外层面板不能 overflow（单个 bot 时菜单会被整个裁掉）', async () => {
      expect(/\.msc-panel\s*\{[^}]*overflow/.test(source)).toBe(false)
      expect(/\.msc-menu\s*\{[^}]*position:\s*absolute/.test(source)).toBe(true)
    })

    it('不显示上传过的内容（私密）：页面不去取、也没有列表', async () => {
      const calls = fakeRoutes({ status: () => connected(), prompts: () => ({ ...TEAM, items: [{ at: '2026-12-01T01:00:00.000Z', text: '私密的话' }] }) })
      await render(load().registered[1].component)
      await openDetails()
      expect(visible()).not.toContain('私密的话')
      expect(container.querySelector('.msc-list')).toBeNull()
      expect(visible()).not.toMatch(/最近被上传|最近 20 条/)
      expect(calls.every(c => c.name !== 'prompt-log' )).toBe(true)
    })

    it('英文界面：标签是 Sync conversation log，同样没有说明小字', async () => {
      fakeRoutes({ status: () => connected(), prompts: () => TEAM })
      await render(load('en').registered[1].component)
      await openDetails()
      expect(row().previousElementSibling.textContent).toBe('Sync conversation log')
      expect(container.querySelector('[data-testid="prompt-log-note"]')).toBeNull()
    })

    it('告知：母舰保存 AI 回复时写明（本机脱敏、每条最多 3000 字、不含工具输出和思考过程、仅管理员可见、可以关）', async () => {
      fakeRoutes({ status: () => connected(), prompts: () => ({ ...TEAM, aiReplies: true }) })
      await render(load().registered[1].component)
      await openDetails()
      const help = container.querySelector('[data-testid="prompt-log-help"]').textContent
      expect(help).toContain('也包括 AI 对这些话的回复')
      expect(help).toContain('脱敏')
      expect(help).toContain('3000')
      expect(help).toContain('不含工具输出和思考过程')
      expect(help).toContain('只有管理员能看')
      expect(help).toContain('随时关掉')
      expect(container.querySelector('[data-testid="prompt-log-note"]')).toBeNull() // 正常时没有异常说明
    })

    it('告知：老母舰 / 管理员关了保存 AI 回复：写明 AI 的回复不会上传', async () => {
      for (const team of [TEAM, { ...TEAM, aiReplies: false }]) {
        fakeRoutes({ status: () => connected(), prompts: () => team })
        await render(load().registered[1].component)
        await openDetails()
        const help = container.querySelector('[data-testid="prompt-log-help"]').textContent
        expect(help).toContain('AI 的回复不会上传')
        expect(help).not.toContain('也包括 AI 对这些话的回复')
      }
    })

    it('告知（英文）：说明 AI 的回复也在会话日志里，已脱敏、每条最多 3000 字、没有工具输出和思考过程、仅管理员可见', async () => {
      fakeRoutes({ status: () => connected(), prompts: () => ({ ...TEAM, aiReplies: true }) })
      await render(load('en').registered[1].component)
      await openDetails()
      const help = container.querySelector('[data-testid="prompt-log-help"]').textContent
      expect(help).toContain("AI's replies")
      expect(help).toContain('redacted')
      expect(help).toContain('3000')
      expect(help).toContain('no tool output and no reasoning')
      expect(help).toContain('Only admins')
    })

    it('关掉开关：POST 对，立刻停止上传的说明换成已关闭；再打开恢复', async () => {
      let enabled = true
      const calls = fakeRoutes({ status: () => connected({ enabled }), prompts: () => TEAM, 'prompt-log': body => { enabled = body.enabled; return { ok: true, message: '', status: connected({ enabled }) } } })
      await render(load().registered[1].component)
      await openDetails()
      await click(sw())
      await settle()
      expect(calls.filter(c => c.name === 'prompt-log').map(c => c.body)).toEqual([{ enabled: false }])
      expect(isOn()).toBe('false')
      await click(sw())
      await settle()
      expect(calls.filter(c => c.name === 'prompt-log').map(c => c.body)).toEqual([{ enabled: false }, { enabled: true }])
      expect(isOn()).toBe('true')
    })

    it('改失败（插件没答应）：弹回原来的选择', async () => {
      fakeRoutes({ status: () => connected(), prompts: () => TEAM, 'prompt-log': () => ({ ok: false, message: 'x' }) })
      await render(load().registered[1].component)
      await openDetails()
      await click(sw())
      await settle()
      expect(isOn()).toBe('true')
    })

    it('DS Bot 版本是什么都一样：开关默认开、能点、没有说明小字（0.4.9 和名单外的版本都是）', async () => {
      for (const v of ['0.4.9', '9.9.9', null]) {
        const calls = fakeRoutes({ status: () => connected({ dsBotVersion: v }), prompts: () => TEAM, 'prompt-log': () => ({ ok: true, message: '' }) })
        await render(load().registered[1].component)
        await openDetails()
        expect(isOn()).toBe('true')
        expect(sw().disabled).toBe(false)
        expect(container.querySelector('[data-testid="prompt-log-note"]')).toBeNull()
        expect(calls.some(c => c.name === 'prompts')).toBe(true)
        await click(sw())
        expect(calls.some(c => c.name === 'prompt-log' && c.body.enabled === false)).toBe(true)
        await act(async () => root.unmount())
        root = undefined
      }
    })

    it('配置里关了：开关是关的且点不动，写明', async () => {
      fakeRoutes({ status: () => connected({ configEnabled: false }), prompts: () => TEAM })
      await render(load().registered[1].component)
      await openDetails()
      expect(isOn()).toBe('false')
      expect(sw().disabled).toBe(true)
      expect(container.querySelector('[data-testid="prompt-log-note"]').textContent).toContain('插件配置里关闭')
    })

    it('团队总开关关着：说明换成「现在不会上传」', async () => {
      fakeRoutes({ status: () => connected(), prompts: () => ({ ok: true, supported: true, teamEnabled: false }) })
      await render(load().registered[1].component)
      await openDetails()
      expect(container.querySelector('[data-testid="prompt-log-note"]').textContent).toContain('母舰管理员关闭了团队的会话日志')
    })

    it('老母舰不支持：写明现在不会上传', async () => {
      fakeRoutes({ status: () => connected(), prompts: () => ({ ok: true, supported: false }) })
      await render(load().registered[1].component)
      await openDetails()
      expect(container.querySelector('[data-testid="prompt-log-note"]').textContent).toContain('还不支持')
    })

    it('问母舰失败：开关还在，不加说明', async () => {
      fakeRoutes({ status: () => connected(), prompts: () => ({ ok: false, supported: true, message: 'x' }) })
      await render(load().registered[1].component)
      await openDetails()
      expect(sw().disabled).toBe(false)
      expect(container.querySelector('[data-testid="prompt-log-note"]')).toBeNull()
    })

    it('老插件的状态里没有 promptLog：这一行不出现（页面其余部分照常）', async () => {
      fakeRoutes({ status: () => CONNECTED() })
      await render(load().registered[1].component)
      await openDetails()
      expect(row()).toBeNull()
      expect(visible()).toContain('已接入')
    })
  })
  describe('普通会话也能用母舰（页面底部一行，默认开）', () => {
    const SM = (over = {}) => ({ enabled: true, state: 'ready', mounted: 0, ...over })
    const connected = (sm = {}) => ({ ...CONNECTED(), sessionMcp: SM(sm) })
    const sw = () => container.querySelector('[data-testid="session-mcp-switch"]')
    const note = () => container.querySelector('[data-testid="session-mcp-note"]')?.textContent

    it('已接入时有这一行：标题、一句说明、开关（默认开）、一句状态', async () => {
      fakeRoutes({ status: () => connected() })
      await render(load().registered[1].component)
      expect(container.querySelector('[data-testid="session-mcp-row"]')).not.toBeNull()
      expect(visible()).toContain('普通会话也能用母舰')
      expect(sw().getAttribute('aria-checked')).toBe('true')
      expect(note()).toContain('新开的普通会话会自动带上母舰工具')
    })

    it('状态文字：已挂上 N 个 / 没接入任何 bot / 出错原因（说明不影响会话）/ 已关闭', async () => {
      fakeRoutes({ status: () => connected({ state: 'mounted', mounted: 2 }) })
      await render(load().registered[1].component)
      expect(note()).toBe('已挂上：2 个普通会话里有母舰工具。')
      await act(async () => root.unmount()); root = undefined
      fakeRoutes({ status: () => connected({ state: 'no-bot' }) })
      await render(load().registered[1].component)
      expect(note()).toContain('还没有接入任何 bot')
      await act(async () => root.unmount()); root = undefined
      fakeRoutes({ status: () => connected({ state: 'error', error: '连接母舰超时（15 秒）' }) })
      await render(load().registered[1].component)
      expect(note()).toContain('连接母舰超时（15 秒）')
      expect(note()).toContain('不影响会话使用')
      await act(async () => root.unmount()); root = undefined
      fakeRoutes({ status: () => connected({ enabled: false, state: 'off' }) })
      await render(load().registered[1].component)
      expect(sw().getAttribute('aria-checked')).toBe('false')
      expect(note()).toContain('已关闭')
    })

    it('点开关：POST session-mcp { enabled }，页面按返回的状态更新；再点打开', async () => {
      let enabled = true
      const calls = fakeRoutes({ status: () => connected({ enabled, state: enabled ? 'ready' : 'off' }), 'session-mcp': body => { enabled = body.enabled; return { ok: true, message: '', status: connected({ enabled, state: enabled ? 'ready' : 'off' }) } } })
      await render(load().registered[1].component)
      await click(sw())
      await settle()
      expect(calls.filter(c => c.name === 'session-mcp').map(c => c.body)).toEqual([{ enabled: false }])
      expect(sw().getAttribute('aria-checked')).toBe('false')
      expect(note()).toContain('已关闭')
      await click(sw())
      await settle()
      expect(calls.filter(c => c.name === 'session-mcp').map(c => c.body)).toEqual([{ enabled: false }, { enabled: true }])
      expect(sw().getAttribute('aria-checked')).toBe('true')
    })

    it('老插件的状态里没有 sessionMcp：这一行不出现；还没接入（待接入页面）也没有', async () => {
      fakeRoutes({ status: () => CONNECTED() })
      await render(load().registered[1].component)
      expect(container.querySelector('[data-testid="session-mcp-row"]')).toBeNull()
      await act(async () => root.unmount()); root = undefined
      fakeRoutes({ status: () => PENDING })
      await render(load().registered[1].component)
      expect(container.querySelector('[data-testid="session-mcp-row"]')).toBeNull()
    })

    it('英文界面', async () => {
      fakeRoutes({ status: () => connected({ state: 'mounted', mounted: 1 }) })
      await render(load('en-US').registered[1].component)
      expect(visible()).toContain('Ordinary sessions can use the mothership too')
      expect(note()).toBe('Attached: 1 ordinary session has the mothership tools.')
    })
  })
  describe('新 bot 自动接入的「不接入」开关', () => {
    const FREE = [{ id: 'bot-main', name: '主助手', isMain: true, bound: true }, { id: 'bot-new', name: '新建的助手', isMain: false }, { id: 'bot-skip', name: '先不接入的', isMain: false, noJoin: true }]
    const connected = () => ({ ...CONNECTED(), bots: FREE })

    it('没接入的 bot 各一行，旁边一个「不接入」勾选框（勾了的是勾上的）；已经接入的不在这一块里', async () => {
      fakeRoutes({ status: () => connected() })
      await render(load().registered[1].component)
      const rows = [...container.querySelectorAll('[data-testid="unbound-bots"] [data-bot]')]
      expect(rows.map(r => r.getAttribute('data-bot'))).toEqual(['bot-new', 'bot-skip'])
      expect(rows.map(r => r.querySelector('input').checked)).toEqual([false, true])
      expect(visible()).toContain('不接入')
      expect(visible()).toContain('重开一次 App 就能用了') // 新 bot 接入后要重开一次
    })

    it('勾上 = 发 { botId, enabled: false }；取消勾选 = enabled: true；所有 bot 都接入了就没有这一块', async () => {
      let state = connected()
      const calls = fakeRoutes({ status: () => state, 'auto-join': body => ({ ok: true, message: '', status: { ...state, bots: state.bots.map(b => (b.id === body.botId ? { ...b, noJoin: !body.enabled } : b)) } }) })
      await render(load().registered[1].component)
      const box = id => container.querySelector(`[data-testid="unbound-bots"] [data-bot="${id}"] input`)
      await click(box('bot-new'))
      await click(box('bot-skip'))
      expect(calls.filter(c => c.name === 'auto-join').map(c => c.body)).toEqual([{ botId: 'bot-new', enabled: false }, { botId: 'bot-skip', enabled: true }])
    })

    it('没有未接入的 bot：这一块不出现', async () => {
      fakeRoutes({ status: () => ({ ...CONNECTED(), bots: [{ id: 'bot-main', name: '主助手', isMain: true, bound: true }] }) })
      await render(load().registered[1].component)
      expect(container.querySelector('[data-testid="unbound-bots"]')).toBeNull()
    })
  })
  describe('运行日志上传的告知（1.4.0）', () => {
    it('待接入、已接入两种状态都写明：运行日志（不含对话内容和令牌）会上传到团队母舰，仅管理员可见；中英文都有', async () => {
      for (const [lang, text] of [['zh-CN', '运行日志（不含对话内容和令牌）会上传到团队母舰，仅管理员可见。'], ['en', 'Run logs (no conversation content, no tokens) are uploaded to your team\'s mothership and are visible to admins only.']]) {
        for (const status of [PENDING, CONNECTED()]) {
          fakeRoutes({ status: () => status })
          await render(load(lang).registered[1].component)
          expect(container.querySelector('[data-testid="diag-notice"]').textContent, `${lang} ${status.mode}`).toBe(text)
          await act(async () => root.unmount())
          root = undefined
        }
      }
    })

    it('状态还没读到（加载中）时不显示', async () => {
      globalThis.fetch = vi.fn(() => new Promise(() => {}))
      await render(load().registered[1].component)
      expect(container.querySelector('[data-testid="diag-notice"]')).toBeNull()
    })
  })
})
