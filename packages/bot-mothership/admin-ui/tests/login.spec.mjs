import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { $, byText, pageText, startEnv, type, waitFor } from './helpers.mjs'

let env
beforeEach(async () => {
  env = await startEnv()
})
afterEach(() => env.close())

describe('登录', () => {
  it('没有令牌：显示登录页，还没有向母体发任何请求', async () => {
    await env.app.start()
    expect($('.login-card h1').textContent).toBe('母体管理后台')
    expect($('input[name="token"]').type).toBe('password')
    expect(env.fake.requests).toHaveLength(0)
  })

  it('令牌是空的：就地提示，不发请求', async () => {
    await env.app.start()
    $('.login-card button[type="submit"]').click()
    await waitFor(() => $('.form-error').textContent.includes('请输入管理员令牌'))
    expect(env.fake.requests).toHaveLength(0)
  })

  it('令牌不对：显示错误，留在登录页，什么都没存', async () => {
    await env.app.start()
    type($('input[name="token"]'), 'wrong-token')
    $('.login-card button[type="submit"]').click()
    await waitFor(() => $('.form-error').textContent.includes('令牌不对'))
    expect($('.topbar')).toBeNull()
    expect(window.sessionStorage.length).toBe(0)
    expect(env.fake.requests.at(-1)).toMatchObject({ authorized: false })
  })

  it('令牌对：进入后台，令牌只存在 sessionStorage，不在地址里，请求带 Bearer', async () => {
    await env.login()
    expect($('.topbar').textContent).toContain('管理员：demo-admin')
    expect(window.sessionStorage.getItem('mothership-admin-token')).toBe(env.fake.token)
    expect(location.href).not.toContain(env.fake.token)
    expect(env.fake.requests.every(r => r.authorized)).toBe(true)
    expect(document.title).toContain('总览')
  })

  it('刷新页面：sessionStorage 里有令牌就直接进后台', async () => {
    await env.login()
    env.app.stop()
    document.body.replaceChildren(Object.assign(document.createElement('div'), { id: 'app' }))
    const { createApp } = await import('../public/js/app.js')
    const { nodeFetch } = await import('./helpers.mjs')
    const again = createApp({ root: document.getElementById('app'), apiBase: `${env.fake.url}/admin/v1/`, fetchImpl: nodeFetch, pollMs: 0 })
    await again.start()
    await waitFor(() => $('.topbar'))
    again.stop()
  })

  it('存着的令牌已经失效（被吊销 / 母体换了）：回登录页并说明原因，清掉令牌', async () => {
    window.sessionStorage.setItem('mothership-admin-token', 'stale-token')
    await env.app.start()
    await waitFor(() => $('.login-card'))
    expect($('.form-error').textContent).toContain('登录已失效')
    expect(window.sessionStorage.getItem('mothership-admin-token')).toBeNull()
  })

  it('用着用着令牌被吊销（接口返回 401）：自动回到登录页', async () => {
    await env.login()
    env.fake.inject.failNext = { status: 401, error: 'unauthorized', message: '令牌已被吊销' }
    env.app.navigate('bots')
    await waitFor(() => $('.login-card'))
    expect($('.form-error').textContent).toContain('登录已失效')
    expect(window.sessionStorage.getItem('mothership-admin-token')).toBeNull()
  })

  it('退出：清掉令牌，回到登录页，不留后台内容', async () => {
    await env.login()
    byText('button', '退出').click()
    await waitFor(() => $('.login-card'))
    expect(window.sessionStorage.length).toBe(0)
    expect(pageText()).not.toContain('bot 名录')
  })

  it('母体连不上：显示错误和「重试」，不当成令牌错', async () => {
    window.sessionStorage.setItem('mothership-admin-token', env.fake.token)
    env.fake.inject.failNext = { drop: true }
    await env.app.start()
    await waitFor(() => $('.form-error'))
    expect($('.form-error').textContent).toContain('连不上母体')
    expect(window.sessionStorage.getItem('mothership-admin-token')).toBe(env.fake.token)
    byText('button', '重试').click()
    await waitFor(() => $('.topbar'))
  })
})
