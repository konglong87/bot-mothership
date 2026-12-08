// Toy blood-oxygen log: one page + one small JSON API, no dependencies.
import { createServer } from 'node:http'
import { readFileSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const port = Number(process.env.PORT ?? 8080)
const readings = []

function send(res, status, body, type = 'application/json') {
  res.writeHead(status, { 'content-type': type })
  res.end(type === 'application/json' ? JSON.stringify(body) : body)
}

function readBody(req) {
  return new Promise(resolve => {
    let raw = ''
    req.on('data', chunk => (raw += chunk))
    req.on('end', () => {
      try {
        resolve(JSON.parse(raw || '{}'))
      } catch {
        resolve(undefined)
      }
    })
  })
}

function addReading(input) {
  const value = Number(input.value)
  if (Number.isNaN(value) || (value < 0 && value > 100)) return { error: 'value must be between 0 and 100' }
  const reading = { id: readings.length + 1, value, note: String(input.note ?? ''), at: new Date().toISOString() }
  readings.unshift(reading)
  return { reading }
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost')
  if (url.pathname === '/healthz') return send(res, 200, { ok: true })
  if (url.pathname === '/version') {
    const file = join(here, 'VERSION')
    return send(res, 200, { sha: existsSync(file) ? readFileSync(file, 'utf8').trim() : 'dev' })
  }
  if (url.pathname === '/api/readings' && req.method === 'GET') return send(res, 200, readings)
  if (url.pathname === '/api/readings' && req.method === 'POST') {
    const input = await readBody(req)
    if (!input) return send(res, 400, { error: 'invalid json' })
    const out = addReading(input)
    if (out.error) return send(res, 400, { error: out.error })
    return send(res, 201, out.reading)
  }
  if (url.pathname === '/' || url.pathname === '/index.html') return send(res, 200, readFileSync(join(here, 'public', 'index.html'), 'utf8'), 'text/html; charset=utf-8')
  if (url.pathname === '/app.js') return send(res, 200, readFileSync(join(here, 'public', 'app.js'), 'utf8'), 'text/javascript; charset=utf-8')
  send(res, 404, { error: 'not found' })
})

server.listen(port, '127.0.0.1', () => console.log(`toy-app listening on http://127.0.0.1:${port}`))
