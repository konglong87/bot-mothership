#!/usr/bin/env node
// Runs a test command with a hard time limit and leaves nothing behind.
//
//   node scripts/test-guard.mjs [--timeout <seconds>] [-- <command> <args...>]
//
// Default command: vitest run. Default limit: 900 s (TEST_GUARD_TIMEOUT overrides it).
// Exit code: the command's own, 124 on timeout, 130 when stopped.
//
// The command runs under a small runner that leads its own process group. The runner kills
// every other process in that group when the command ends, when the time is up, when it is
// told to stop, or when this script disappears (even by SIGKILL), so test workers can never
// keep running on their own.
import { execFileSync, spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const killOthersInGroup = () => {
  let rows = ''
  try { rows = execFileSync('ps', ['-A', '-o', 'pid=,pgid='], { encoding: 'utf8' }) } catch {}
  for (const line of rows.trim().split('\n')) {
    const [pid, pgid] = line.trim().split(/\s+/).map(Number)
    if (pgid === process.pid && pid !== process.pid) try { process.kill(pid, 'SIGKILL') } catch {}
  }
}

if (process.argv[2] === '--runner') {
  const [parent, timeoutS, ...cmd] = process.argv.slice(3)
  let done = false
  const finish = (code, why) => {
    if (done) return
    done = true
    if (why) console.error(`test-guard: ${why}; stopping the test processes`)
    killOthersInGroup()
    process.exit(code)
  }
  const child = spawn(cmd[0], cmd.slice(1), { stdio: 'inherit' })
  child.on('error', err => finish(127, err.message))
  child.on('exit', (code, signal) => finish(code ?? (signal ? 1 : 0)))
  setTimeout(() => finish(124, `no result after ${timeoutS} s`), Number(timeoutS) * 1000)
  setInterval(() => { try { process.kill(Number(parent), 0) } catch { finish(130, 'the caller is gone') } }, 1000)
  for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, () => finish(130, `got ${s}`))
} else {
  const args = process.argv.slice(2)
  let timeoutS = Number(process.env.TEST_GUARD_TIMEOUT ?? 900)
  if (args[0] === '--timeout') { timeoutS = Number(args[1]); args.splice(0, 2) }
  if (args[0] === '--') args.shift()
  const cmd = args.length ? args : ['vitest', 'run']
  if (!(timeoutS > 0)) { console.error('test-guard: --timeout must be a positive number of seconds'); process.exit(2) }
  const runner = spawn(process.execPath, [fileURLToPath(import.meta.url), '--runner', String(process.pid), String(timeoutS), ...cmd], { stdio: 'inherit', detached: true })
  for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, () => { try { process.kill(runner.pid, s) } catch {} })
  runner.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)))
}
