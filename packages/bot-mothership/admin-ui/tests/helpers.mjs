import { startFakeAdmin } from '../dev/fake-admin.mjs'
import { createApp } from '../public/js/app.js'

/** jsdom 的 AbortSignal 和 Node 自带的 fetch 不是一家，去掉 signal 再调（超时的逻辑在 api.spec 里单独测）。 */
export const nodeFetch = (url, init = {}) => fetch(url, { ...init, signal: undefined })

export async function waitFor(fn, { timeout = 4000, interval = 10 } = {}) {
  const start = Date.now()
  let lastError
  for (;;) {
    try {
      const value = fn()
      if (value) return value
    } catch (error) {
      lastError = error
    }
    if (Date.now() - start > timeout) throw new Error(`waitFor 超时${lastError ? `：${lastError.message}` : ''}`)
    await new Promise(r => setTimeout(r, interval))
  }
}

export const $ = (selector, root = document) => root.querySelector(selector)
export const $$ = (selector, root = document) => [...root.querySelectorAll(selector)]
/** 文字完全相等的元素。 */
export const byText = (selector, text, root = document) => $$(selector, root).find(el => el.textContent.trim() === text)
export const pageText = () => document.body.textContent

export function type(el, value) {
  el.value = value
  el.dispatchEvent(new Event('input', { bubbles: true }))
}

export const dialog = () => $('.overlay .dialog')
export const dialogOk = () => $('button[type="submit"]', dialog())
export const dialogCancel = () => byText('button', '取消', dialog())

/** 起一个假接口 + 一个挂在 jsdom 里的页面。 */
export async function startEnv({ fake: fakeOptions, app: appOptions } = {}) {
  const fake = await startFakeAdmin(fakeOptions)
  document.body.replaceChildren()
  document.body.append(Object.assign(document.createElement('div'), { id: 'app' }))
  window.sessionStorage.clear()
  location.hash = ''
  const app = createApp({ root: document.getElementById('app'), apiBase: `${fake.url}/admin/v1/`, fetchImpl: nodeFetch, pollMs: 0, ...appOptions })
  const env = {
    fake,
    app,
    /** 在登录页输入令牌并点登录，等进到外壳。 */
    async login(token = fake.token) {
      await app.start()
      type($('input[name="token"]'), token)
      $('.login-card button[type="submit"]').click()
      await waitFor(() => $('.topbar'))
      await env.view('overview')
    },
    /** 切到某个页面，等它加载完（没有「加载中」）。 */
    async view(id) {
      app.navigate(id)
      await waitFor(() => $(`.view-body[data-view="${id}"]`) && !$('.loading', $(`.view-body[data-view="${id}"]`)))
    },
    async close() {
      app.stop()
      document.body.replaceChildren()
      await fake.close()
    }
  }
  return env
}

export const posts = fake => fake.requests.filter(r => r.method === 'POST').map(r => r.path)
export const lastAudit = (fake, kind) => [...fake.state.audit].reverse().find(e => e.kind === kind)
