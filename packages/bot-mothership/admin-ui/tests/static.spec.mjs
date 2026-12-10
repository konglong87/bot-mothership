// @vitest-environment node
import { readFileSync } from 'node:fs'
import { dirname, join, normalize } from 'node:path'
import { fileURLToPath } from 'node:url'
import http from 'node:http'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { startFakeAdmin } from '../dev/fake-admin.mjs'

const PUBLIC = join(dirname(fileURLToPath(import.meta.url)), '..', 'public')

/** 从一个模块出发，把所有 `import … from './x.js'` 的文件都找出来（相对 public/ 的路径）。 */
function importGraph(entry) {
  const seen = new Set()
  const visit = rel => {
    if (seen.has(rel)) return
    seen.add(rel)
    const src = readFileSync(join(PUBLIC, rel), 'utf8')
    for (const m of src.matchAll(/(?:from|import)\s*['"](\.{1,2}\/[^'"]+)['"]/g)) visit(normalize(join(dirname(rel), m[1])))
  }
  visit(entry)
  return [...seen]
}

function rawGet(port, path) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path }, res => {
      res.resume()
      res.on('end', () => resolve(res.statusCode))
    }).on('error', reject)
  })
}

describe('静态页面', () => {
  let fake
  beforeAll(async () => {
    fake = await startFakeAdmin()
  })
  afterAll(() => fake.close())

  it('/admin/ 返回页面，带安全头，引用的样式和入口脚本都在', async () => {
    const res = await fetch(`${fake.url}/admin/`)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('text/html')
    expect(res.headers.get('content-security-policy')).toContain("script-src 'self'")
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    const html = await res.text()
    expect(html).toContain('lang="zh-CN"')
    expect(html).toContain('母舰管理后台')
    expect(html).toContain('name="viewport"')
    expect(html).toContain('href="style.css"')
    expect(html).toContain('src="js/main.js"')
  })

  it('页面用到的每一个文件（样式、入口和它 import 的所有模块）都能取到，类型对', async () => {
    const files = ['style.css', ...importGraph('js/main.js')]
    expect(files.length).toBeGreaterThan(15)
    for (const rel of files) {
      const res = await fetch(`${fake.url}/admin/${rel}`)
      expect(res.status, rel).toBe(200)
      expect(res.headers.get('content-type'), rel).toMatch(rel.endsWith('.css') ? /text\/css/ : /text\/javascript/)
    }
  })

  it('九个页面都在导航里注册了', async () => {
    const index = readFileSync(join(PUBLIC, 'js/views/index.js'), 'utf8')
    for (const id of ['overview', 'bots', 'pending', 'messages', 'handoffs', 'dead', 'memory', 'audit', 'kill']) expect(index, id).toContain(id)
  })

  it('页面符合严格的内容安全策略：没有内联脚本、内联样式、内联事件', () => {
    const html = readFileSync(join(PUBLIC, 'index.html'), 'utf8')
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/)
    expect(html).not.toMatch(/\sstyle\s*=/)
    expect(html).not.toMatch(/\son\w+\s*=/)
    for (const rel of importGraph('js/main.js')) {
      const src = readFileSync(join(PUBLIC, rel), 'utf8')
      expect(src, rel).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function/)
      expect(src, rel).not.toMatch(/setAttribute\(\s*['"]style/)
      expect(src, rel).not.toMatch(/document\.cookie/)
      // 令牌只放 sessionStorage；localStorage 只有名录页拿来记「座位 / 列表」「平铺 / 按职能」两个选择（只读写 VIEW_KEY、LAYOUT_KEY）
      if (rel === 'js/views/bots.js') {
        const uses = [...src.matchAll(/localStorage\.(\w+)\(([^)]*)\)/g)]
        expect(uses.length).toBeGreaterThan(0)
        for (const [, , args] of uses) expect(args, rel).toMatch(/^key\b/) // 只在 readPref / savePref 里，key 只来自下面两个常量
        expect([...src.matchAll(/(?:readPref|savePref)\((\w+)/g)].map(m => m[1]).filter(k => k !== 'key' && !/^(VIEW_KEY|LAYOUT_KEY)$/.test(k))).toEqual([])
        expect(src).toContain("const VIEW_KEY = 'mothership-admin-bots-view'")
        expect(src).toContain("const LAYOUT_KEY = 'mothership-admin-bots-layout'")
      } else if (rel === 'js/views/artifacts.js') {
        // 共享空间页只记「列表 / 卡片」这一个偏好（只读写 VIEW_KEY）
        const uses = [...src.matchAll(/localStorage\.(\w+)\(([^)]*)\)/g)]
        expect(uses.map(m => m[1]).sort()).toEqual(['getItem', 'setItem'])
        for (const [, , args] of uses) expect(args, rel).toMatch(/^VIEW_KEY\b/)
        expect(src).toContain("const VIEW_KEY = 'mothership-admin-artifacts-view'")
      } else if (rel === 'js/app.js') {
        // 外壳的 localStorage 只记侧栏折叠了哪几组（只读写 NAV_FOLDED_KEY）；令牌仍然只在 sessionStorage
        const uses = [...src.matchAll(/localStorage\.(\w+)\(([^)]*)\)/g)]
        expect(uses.map(m => m[1]).sort()).toEqual(['getItem', 'setItem'])
        for (const [, , args] of uses) expect(args, rel).toMatch(/^NAV_FOLDED_KEY\b/)
        expect(src).toContain("const NAV_FOLDED_KEY = 'mothership-admin-nav-folded'")
        expect(src).not.toMatch(/localStorage[^\n]*TOKEN_KEY/)
      } else expect(src, rel).not.toMatch(/localStorage/)
    }
  })

  it('不能借路径穿越读到 public/ 外面的文件，也没有目录之外的页面', async () => {
    expect(await rawGet(fake.port, '/admin/%2e%2e/dev/fake-admin.mjs')).toBe(404)
    expect(await rawGet(fake.port, '/admin/..%2fpackage.json')).toBe(404)
    expect(await rawGet(fake.port, '/admin/nope.js')).toBe(404)
  })

  it('/ 和 /admin 跳到 /admin/', async () => {
    for (const p of ['/', '/admin']) {
      const res = await fetch(`${fake.url}${p}`, { redirect: 'manual' })
      expect(res.status).toBe(302)
      expect(res.headers.get('location')).toBe('/admin/')
    }
  })
})
