import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
// Node 25 自带一个半成品的全局 localStorage，会盖掉 jsdom 的；换成一个内存版
const mem = new Map()
Object.defineProperty(globalThis, 'localStorage', { value: { getItem: k => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => void mem.set(k, String(v)), removeItem: k => void mem.delete(k), clear: () => mem.clear() }, configurable: true })
const require_ = createRequire(import.meta.url)
const source = readFileSync(join(import.meta.dirname, '..', 'client.js'), 'utf8')

/** 像 DSH 那样加载浏览器那一半：执行脚本、拿到工厂、调 apply，记下它注册的插槽。 */
function load(config, lang = 'en', fetchOk = true) {
  Object.defineProperty(navigator, 'language', { value: lang, configurable: true })
  // DSH 不把配置交给浏览器那一半：Host 那一半在一条小路由上发布，这里假装那条路由
  globalThis.fetch = vi.fn(async () => (fetchOk ? { ok: true, json: async () => config ?? {} } : Promise.reject(new Error('unreachable'))))
  let definition
  window.__ModuleLoader__ = { load: def => (definition = def) }
  new Function(source)() // 经典脚本：不能有 import / export
  const plugin = definition.factory(id => require_(id))
  const slots = []
  const registered = []
  plugin.apply({ slots: { inject: (name, make) => slots.push([name, make]), register: (opts, component) => (registered.push({ opts, component }), opts) } })
  for (const [, make] of slots) make()
  return { definition, plugin, registered }
}

let root
let container
beforeEach(() => {
  localStorage.clear()
  container = document.createElement('div')
  document.body.appendChild(container)
})
afterEach(async () => {
  if (root) await act(async () => root.unmount())
  root = undefined
  container.remove()
  vi.restoreAllMocks()
})

const render = async component => {
  root = createRoot(container)
  await act(async () => root.render((await import('react')).createElement(component)))
  await act(async () => { await new Promise(r => setTimeout(r, 0)) }) // 等配置路由的 fetch 回来
}
const click = async el => act(async () => el.dispatchEvent(new MouseEvent('click', { bubbles: true })))
const buttons = () => [...container.querySelectorAll('button')]
const byText = text => buttons().find(b => b.textContent === text)

describe('管理面板插件（浏览器那一半）', () => {
  it('包 id 和插槽：侧栏一个入口 + 一个主面板，id 一致；入口标签跟随语言', () => {
    const en = load({ adminUrl: 'http://127.0.0.1:18700/admin/' })
    expect(en.definition.id).toBe('dsh-plugin-mothership-admin')
    expect(en.registered.map(r => [r.opts.name, r.opts.id ?? r.opts.key])).toEqual([['sidebar.panellist', 'mothership-admin'], ['main', 'mothership-admin']])
    expect(en.registered[0].opts.label()).toBe('Mothership admin')
    expect(load({ adminUrl: 'http://x/' }, 'zh-CN').registered[0].opts.label()).toBe('母体管理后台')
  })

  it('配置了 adminUrl：显示地址和「在新窗口打开」，点击用 noopener 打开，没有 iframe', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    const { registered } = load({ adminUrl: 'http://127.0.0.1:18700/admin/' })
    await render(registered[1].component)
    expect(container.textContent).toContain('http://127.0.0.1:18700/admin/')
    expect(container.querySelector('iframe')).toBeNull()
    expect(byText('Change address')).toBeUndefined() // 地址来自配置，不让页面里改
    await click(byText('Open in new window'))
    expect(open).toHaveBeenCalledWith('http://127.0.0.1:18700/admin/', '_blank', 'noopener,noreferrer')
  })

  it('embed: true：嵌入 iframe（带 sandbox，不带 referrer），刷新会重建 iframe', async () => {
    const { registered } = load({ adminUrl: 'https://mothership.example.com/admin/', embed: true })
    await render(registered[1].component)
    const frame = container.querySelector('iframe')
    expect(frame.getAttribute('src')).toBe('https://mothership.example.com/admin/')
    expect(frame.getAttribute('sandbox')).toContain('allow-scripts')
    expect(frame.getAttribute('referrerpolicy')).toBe('no-referrer')
    await click(byText('Reload'))
    expect(container.querySelector('iframe')).not.toBe(frame)
  })

  it('没有配置：先问地址；只收 http(s)，别的（javascript:、带账号密码的）都拒绝；存进 localStorage', async () => {
    const { registered } = load({})
    await render(registered[1].component)
    const input = container.querySelector('input')
    const submit = async value => {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value)
        input.dispatchEvent(new Event('input', { bubbles: true }))
      })
      await act(async () => container.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
    }
    await submit('javascript:alert(1)')
    expect(container.querySelector('[role=alert]')).not.toBeNull()
    await submit('http://admin:secret@127.0.0.1:18700/admin/')
    expect(container.querySelector('[role=alert]')).not.toBeNull()
    expect(localStorage.getItem('dsh-plugin-mothership-admin.url')).toBeNull()
    await submit('http://127.0.0.1:18700/admin/')
    expect(localStorage.getItem('dsh-plugin-mothership-admin.url')).toBe('http://127.0.0.1:18700/admin/')
    expect(container.textContent).toContain('http://127.0.0.1:18700/admin/')
    expect(byText('Change address')).toBeDefined()
  })

  it('配置路由连不上：当作没配置，走自己输入地址的办法', async () => {
    const { registered } = load({}, 'en', false)
    await render(registered[1].component)
    expect(container.querySelector('input')).not.toBeNull()
  })

  it('请求的是相对路径 plugins-config/mothership-admin.json（跟着页面的基础地址）', async () => {
    const { registered } = load({ adminUrl: 'http://x/' })
    await render(registered[1].component)
    expect(String(globalThis.fetch.mock.calls[0][0])).toMatch(/\/plugins-config\/mothership-admin\.json$/)
  })

  it('配置里的地址不合法（javascript:）当作没配置，不会被打开', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    const { registered } = load({ adminUrl: 'javascript:alert(1)' })
    await render(registered[1].component)
    expect(container.querySelector('input')).not.toBeNull()
    expect(open).not.toHaveBeenCalled()
  })

  it('下次打开用 localStorage 里记的地址', async () => {
    localStorage.setItem('dsh-plugin-mothership-admin.url', 'http://localhost:18700/admin/')
    const { registered } = load(undefined)
    await render(registered[1].component)
    expect(container.textContent).toContain('http://localhost:18700/admin/')
  })

  it('入口图标是一个 svg，随 size 变化', async () => {
    const { registered } = load({ adminUrl: 'http://x/' })
    await render(() => registered[0].component({ size: 28 }))
    expect(container.querySelector('svg').getAttribute('width')).toBe('28')
  })
})

describe('Host 那一半', () => {
  const route = async (config) => {
    const { apply, inject, CONFIG_ROUTE } = await import('../index.js')
    expect(inject).toEqual(['webServer'])
    const routes = []
    const disposed = []
    apply({ webServer: { register: r => (routes.push(r), () => disposed.push(r)) }, effect: (fn) => fn() }, config)
    expect(routes).toHaveLength(1)
    expect(routes[0]).toMatchObject({ kind: 'exact', path: CONFIG_ROUTE })
    return routes[0]
  }
  const call = (r, method = 'GET') => {
    const out = { status: 0, headers: {}, body: undefined }
    r.handler({ method }, { writeHead: (s, h) => { out.status = s; out.headers = h }, end: b => { out.body = b } })
    return out
  }

  it('在固定路径上发布 adminUrl 和 embed（JSON，不缓存）', async () => {
    const out = call(await route({ adminUrl: 'https://mothership.example.com/admin/', embed: true }))
    expect(out.status).toBe(200)
    expect(out.headers['cache-control']).toBe('no-store')
    expect(JSON.parse(out.body)).toEqual({ adminUrl: 'https://mothership.example.com/admin/', embed: true })
  })

  it('不合法的地址（javascript:、带账号密码）发布成 null；没配置也不报错', async () => {
    expect(JSON.parse(call(await route({ adminUrl: 'javascript:alert(1)' })).body).adminUrl).toBeNull()
    expect(JSON.parse(call(await route({ adminUrl: 'http://a:b@x/admin/' })).body).adminUrl).toBeNull()
    expect(JSON.parse(call(await route(undefined)).body)).toEqual({ adminUrl: null, embed: false })
  })

  it('只回 GET / HEAD，别的方法 405', async () => {
    const r = await route({ adminUrl: 'http://x/admin/' })
    expect(call(r, 'POST').status).toBe(405)
    expect(call(r, 'HEAD').body).toBeUndefined()
  })
})

describe('包本身', () => {
  const pkg = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'package.json'), 'utf8'))
  it('声明了浏览器那一半、补丁和图标，补丁默认关闭', () => {
    expect(pkg.dsh.client.platform).toBe('web')
    expect(pkg.exports['./client']).toBe('./client.js')
    expect(readFileSync(join(import.meta.dirname, '..', 'cordis.patch.yml'), 'utf8')).toContain('disabled: true')
    expect(JSON.parse(readFileSync(join(import.meta.dirname, '..', 'locale', 'zh.json'), 'utf8')).meta.title).toBeTruthy()
  })
  it('浏览器脚本是经典脚本：没有 import / export', () => {
    expect(source).not.toMatch(/^\s*(import|export)\s/m)
  })
})
