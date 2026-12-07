// 假的 `codex app-server`：stdin / stdout 上一行一条 JSON-RPC。场景由环境变量 FAKE_SCENARIO 决定，
// 收到的每条消息追加写进 FAKE_LOG（JSON 行），测试据此检查适配器发了什么。
import { appendFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

const scenario = process.env.FAKE_SCENARIO || 'ok'
const log = process.env.FAKE_LOG
const send = m => process.stdout.write(`${JSON.stringify(m)}\n`)
const record = m => log && appendFileSync(log, `${JSON.stringify(m)}\n`)
let threadId = 'thr_1'
let turnId = 'turn_1'

const rl = createInterface({ input: process.stdin })
rl.on('line', line => {
  const m = JSON.parse(line)
  record(m)
  if (m.method === undefined) return // 客户端对服务端请求的回答
  const reply = result => send({ id: m.id, result })
  const fail = (code, message) => send({ id: m.id, error: { code, message } })
  switch (m.method) {
    case 'initialize':
      if (scenario === 'crash') {
        process.stderr.write('boom: cannot read auth')
        process.exit(3)
      }
      return reply({ userAgent: 'fake', platformFamily: 'unix', platformOs: 'macos' })
    case 'initialized':
      return
    case 'thread/start':
      if (scenario === 'start-error') return fail(-32600, 'bad cwd')
      return reply({ thread: { id: threadId, sessionId: threadId, ephemeral: false } })
    case 'thread/resume':
      if (scenario === 'resume-error') return fail(-32600, 'modelProviderMismatch')
      threadId = m.params.threadId
      return reply({ thread: { id: threadId } })
    case 'thread/name/set':
      return reply({})
    case 'turn/start':
      reply({ turn: { id: turnId, status: 'inProgress', items: [], error: null } })
      send({ method: 'turn/started', params: { threadId, turn: { id: turnId, status: 'inProgress', items: [] } } })
      if (scenario === 'hang') return
      if (scenario === 'approval-command') {
        send({ method: 'item/commandExecution/requestApproval', id: 'srv1', params: { threadId, turnId, itemId: 'it1', command: 'rm -rf build', cwd: process.cwd() } })
        return
      }
      if (scenario === 'approval-mcp') {
        send({ method: 'mcpServer/elicitation/request', id: 'srv2', params: { threadId, turnId, serverName: 'mothership', mode: 'form', message: 'Allow mothership answer?', requestedSchema: {} } })
        return
      }
      if (scenario === 'failed') {
        send({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'failed', items: [], error: { message: 'usage limit exceeded' } } } })
        return
      }
      send({ method: 'item/completed', params: { threadId, turnId, item: { type: 'agentMessage', id: 'm1', text: '先看看…', phase: 'commentary' } } })
      send({ method: 'item/completed', params: { threadId, turnId, item: { type: 'agentMessage', id: 'm2', text: '已回复张三，交接完成。', phase: 'final_answer' } } })
      send({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'completed', items: [], error: null } } })
      return
    case 'turn/interrupt':
      reply({})
      send({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'interrupted', items: [], error: null } } })
      return
    default:
      return fail(-32601, `unknown method ${m.method}`)
  }
})
rl.on('close', () => process.exit(0))
