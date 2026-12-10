import { createServer } from 'node:http'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'

/** 测试用的小站点：首页（一个按钮改显示值）、/healthz、/version、POST /api/readings（0..100 才收）、/broken（500）。 */
export interface ToySite {
  url: string
  sha: string
  readings: { value: number; note: string }[]
  /** true = 故意带 Bug：不校验范围，什么读数都收。 */
  bug: boolean
  close(): Promise<void>
}

export async function startToySite(sha = '9f8e7d6c5b4a9f8e7d6c5b4a9f8e7d6c5b4a9f8e'): Promise<ToySite> {
  const readings: ToySite['readings'] = []
  const server: Server = createServer((req, res) => {
    const send = (status: number, body: string, type = 'application/json'): void => {
      res.writeHead(status, { 'content-type': type })
      res.end(body)
    }
    const url = new URL(req.url ?? '/', 'http://x')
    if (url.pathname === '/healthz') return send(200, '{"ok":true}')
    if (url.pathname === '/version') return send(200, JSON.stringify({ sha: site.sha }))
    if (url.pathname === '/broken') return send(500, 'boom', 'text/plain')
    if (url.pathname === '/api/readings' && req.method === 'POST') {
      let raw = ''
      req.on('data', c => (raw += c))
      req.on('end', () => {
        const b = JSON.parse(raw || '{}') as { value?: number; note?: string }
        if (!site.bug && (typeof b.value !== 'number' || b.value < 0 || b.value > 100)) return send(400, '{"error":"value must be between 0 and 100"}')
        readings.push({ value: Number(b.value), note: b.note ?? '' })
        send(201, '{"ok":true}')
      })
      return
    }
    send(200, '<h1 id="title">Stock log</h1><button id="save" onclick="document.getElementById(\'msg\').textContent=\'Saved\'">save</button><div id="msg"></div><ul id="list"><li>a</li><li>b</li></ul>', 'text/html; charset=utf-8')
  })
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
  const site: ToySite = {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    sha,
    readings,
    bug: false,
    close: () =>
      new Promise(resolve => {
        server.closeAllConnections()
        server.close(() => resolve())
      })
  }
  return site
}
