import { execFile, spawn } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { beforeEach, describe, expect, it } from 'vitest'
import { tmp } from './helpers.ts'

const run = promisify(execFile)
const DEPLOY = join(dirname(fileURLToPath(import.meta.url)), '..', 'deploy')
const GUARD = join(DEPLOY, 'relay-guard.sh')
const UPGRADE = join(DEPLOY, 'relay-upgrade.sh')
const ROLES = ['merge', 'deploy', 'test', 'gate']

// 假的 systemctl：状态放在 $FAKE/state/<单元>.<属性> 里，每次调用追加到 $FAKE/calls.log
const FAKE_SYSTEMCTL = `#!/bin/bash
echo "systemctl $*" >> "$FAKE/calls.log"
S="$FAKE/state"; mkdir -p "$S"
sub=$1; shift
quiet=0; value=0; props=(); units=()
while [ $# -gt 0 ]; do
  case $1 in
    --quiet) quiet=1 ;;
    --value) value=1 ;;
    -p) shift; props+=("$1") ;;
    -*) ;;
    *) units+=("$1") ;;
  esac
  shift
done
get() { cat "$S/$1.$2" 2>/dev/null || echo "\${3:-}"; }
case $sub in
  is-active)
    st=$(get "\${units[0]}" active inactive)
    [ "$quiet" = 1 ] || echo "$st"
    [ "$st" = active ]; exit $? ;;
  show)
    for p in "\${props[@]}"; do v=$(get "\${units[0]}" "$p" ""); if [ "$value" = 1 ]; then echo "$v"; else echo "$p=$v"; fi; done ;;
  stop) for u in "\${units[@]}"; do echo inactive > "$S/$u.active"; done ;;
  reset-failed) for u in "\${units[@]}"; do [ "$(get "$u" active inactive)" = failed ] && echo inactive > "$S/$u.active"; done; exit 0 ;;
  start) for u in "\${units[@]}"; do echo active > "$S/$u.active"; done ;;
  *) ;;
esac
exit 0
`
const FAKE_LOGGER = `#!/bin/bash
echo "logger $*" >> "$FAKE/calls.log"
`
const FAKE_ID = `#!/bin/bash
[ "$1" = -u ] && { echo 0; exit 0; }
exec /usr/bin/id "$@"
`
// 假闸门：有 gate-blocked 文件就挡（退出码 75），否则放行；每次调用也记下来
const FAKE_GATE = `#!/bin/bash
echo "gate $*" >> "$FAKE/calls.log"
if [ -e "$FAKE/gate-blocked" ]; then echo "闸门不通过：测试里挡住" >&2; exit 75; fi
exit 0
`

interface Env {
  fake: string
  etc: string
  runDir: string
  hold: string
  env: NodeJS.ProcessEnv
}
let t: Env

function put(path: string, body: string): void {
  writeFileSync(path, body)
  chmodSync(path, 0o755)
}
const unit = (r: string): string => `relay-${r}.service`
const setState = (r: string, active: string, extra: { status?: string; result?: string; pre?: string } = {}): void => {
  const s = join(t.fake, 'state')
  mkdirSync(s, { recursive: true })
  writeFileSync(join(s, `${unit(r)}.active`), active)
  if (extra.status !== undefined) writeFileSync(join(s, `${unit(r)}.ExecMainStatus`), extra.status)
  if (extra.result !== undefined) writeFileSync(join(s, `${unit(r)}.Result`), extra.result)
  if (extra.pre !== undefined) writeFileSync(join(s, `${unit(r)}.ExecStartPre`), extra.pre)
}
const stateOf = (r: string): string => readFileSync(join(t.fake, 'state', `${unit(r)}.active`), 'utf8').trim()
const calls = (): string[] => (existsSync(join(t.fake, 'calls.log')) ? readFileSync(join(t.fake, 'calls.log'), 'utf8').split('\n').filter(Boolean) : [])
const flag = (r: string): string => join(t.runDir, 'guard-stopped.d', r)
const started = (r: string): boolean => calls().includes(`systemctl start ${unit(r)}`)
const resetFailed = (r: string): boolean => calls().includes(`systemctl reset-failed ${unit(r)}`)
const block = (): void => writeFileSync(join(t.fake, 'gate-blocked'), '')

beforeEach(() => {
  const fake = tmp('relay-guard-')
  const bin = join(fake, 'bin')
  mkdirSync(bin)
  put(join(bin, 'systemctl'), FAKE_SYSTEMCTL)
  put(join(bin, 'logger'), FAKE_LOGGER)
  put(join(bin, 'id'), FAKE_ID)
  put(join(fake, 'gate.sh'), FAKE_GATE)
  const etc = join(fake, 'etc')
  mkdirSync(etc)
  const runDir = join(fake, 'run')
  const hold = join(etc, 'hold')
  appendFileSync(join(fake, 'calls.log'), '')
  t = {
    fake, etc, runDir, hold,
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH ?? ''}`,
      FAKE: fake,
      RELAY_RUN_DIR: runDir,
      RELAY_GATE_CHECK: join(fake, 'gate.sh'),
      RELAY_HOLD_FILE: hold,
      RELAY_GUARD_ONCE: '1',
      RELAY_GUARD_RESUME_SEC: '0',
      // 升级脚本用
      RELAY_ETC: etc,
      RELAY_APP: join(fake, 'app'),
      RELAY_VAR: join(fake, 'var'),
      RELAY_LOGDIR: fake,
    },
  }
})

const guardOnce = async (extra: NodeJS.ProcessEnv = {}): Promise<void> => {
  await run('bash', [GUARD], { env: { ...t.env, ...extra } })
}
const upgrade = async (...args: string[]): Promise<void> => {
  await run('bash', [UPGRADE, ...args], { env: t.env })
}

describe('relay-guard.sh：守卫恢复闸门挡住的服务', () => {
  it('1 服务自己以 75 退出（failed）：守卫写标记，闸门连续通过后 reset-failed + start', async () => {
    setState('deploy', 'failed', { status: '75', result: 'exit-code' })
    // 闸门还挡着：只写标记，不起
    block()
    await guardOnce()
    expect(existsSync(flag('deploy'))).toBe(true)
    expect(started('deploy')).toBe(false)
    // 闸门放行：reset-failed 然后 start，起来之后标记没了
    await run('rm', [join(t.fake, 'gate-blocked')])
    await guardOnce()
    expect(resetFailed('deploy')).toBe(true)
    expect(started('deploy')).toBe(true)
    expect(calls().indexOf(`systemctl reset-failed ${unit('deploy')}`)).toBeLessThan(calls().indexOf(`systemctl start ${unit('deploy')}`))
    expect(stateOf('deploy')).toBe('active')
    expect(existsSync(flag('deploy'))).toBe(false)
  })

  it('2 结果是 start-limit-hit：同上', async () => {
    setState('test', 'failed', { status: '1', result: 'start-limit-hit' })
    block()
    await guardOnce()
    expect(existsSync(flag('test'))).toBe(true)
    await run('rm', [join(t.fake, 'gate-blocked')])
    await guardOnce()
    expect(resetFailed('test')).toBe(true)
    expect(started('test')).toBe(true)
    expect(stateOf('test')).toBe('active')
  })

  it('2b 老单元把闸门放在 ExecStartPre：主进程状态是 0，但 ExecStartPre 的 status=75：同样处理', async () => {
    setState('gate', 'failed', { status: '0', result: 'exit-code', pre: '{ path=/x/relay-gate-check.sh ; argv[]=/x/relay-gate-check.sh start ; ignore_errors=no ; code=exited ; status=75 }' })
    await guardOnce()
    expect(started('gate')).toBe(true)
    expect(stateOf('gate')).toBe('active')
  })

  it('3 退出码 1 但不是 start-limit-hit：守卫不管，交给 systemd 自己的重启', async () => {
    setState('merge', 'failed', { status: '1', result: 'exit-code' })
    await guardOnce()
    expect(existsSync(flag('merge'))).toBe(false)
    expect(started('merge')).toBe(false)
    expect(resetFailed('merge')).toBe(false)
    expect(stateOf('merge')).toBe('failed')
  })

  it('4 人手动停的（inactive）：不拉起，即使上一次退出码是 75', async () => {
    setState('gate', 'inactive', { status: '75', result: 'exit-code' })
    await guardOnce()
    expect(existsSync(flag('gate'))).toBe(false)
    expect(calls().some(c => c.startsWith('systemctl start'))).toBe(false)
    expect(stateOf('gate')).toBe('inactive')
  })

  it('5 有 hold 文件：有标记的、failed 的服务都不拉起', async () => {
    mkdirSync(join(t.runDir, 'guard-stopped.d'), { recursive: true })
    writeFileSync(flag('merge'), '1')
    setState('merge', 'inactive')
    setState('deploy', 'failed', { status: '75', result: 'exit-code' })
    writeFileSync(t.hold, '')
    await guardOnce()
    expect(calls().some(c => c.startsWith('systemctl start'))).toBe(false)
    expect(stateOf('merge')).toBe('inactive')
    expect(stateOf('deploy')).toBe('failed')
  })

  it('6 hold on 再 hold off：原本在跑的被拉回，原本没跑的不拉起', { timeout: 60000 }, async () => {
    setState('merge', 'active')
    setState('deploy', 'active')
    // test 是人停的；gate 没起过
    setState('test', 'inactive')
    setState('gate', 'inactive')
    await upgrade('hold', 'on')
    expect(existsSync(t.hold)).toBe(true)
    expect(stateOf('merge')).toBe('inactive')
    expect(stateOf('deploy')).toBe('inactive')
    expect(existsSync(flag('merge'))).toBe(true)
    expect(existsSync(flag('deploy'))).toBe(true)
    expect(existsSync(flag('test'))).toBe(false)
    expect(existsSync(flag('gate'))).toBe(false)
    // hold 还在：守卫不拉
    await guardOnce()
    expect(calls().some(c => c.startsWith('systemctl start'))).toBe(false)
    // hold off 之后守卫恢复有标记的
    await upgrade('hold', 'off')
    expect(existsSync(t.hold)).toBe(false)
    await guardOnce()
    expect(started('merge')).toBe(true)
    expect(started('deploy')).toBe(true)
    expect(started('test')).toBe(false)
    expect(started('gate')).toBe(false)
    expect(stateOf('test')).toBe('inactive')
    expect(stateOf('gate')).toBe('inactive')
  })

  it('6b stop（全部）只放 hold、不写标记；start 清掉 hold 和标记', { timeout: 60000 }, async () => {
    for (const r of ROLES) setState(r, 'active')
    await upgrade('stop')
    expect(existsSync(t.hold)).toBe(true)
    for (const r of ROLES) expect(existsSync(flag(r))).toBe(false)
    mkdirSync(join(t.runDir, 'guard-stopped.d'), { recursive: true })
    writeFileSync(flag('merge'), '1')
    await upgrade('start')
    expect(existsSync(t.hold)).toBe(false)
    expect(existsSync(flag('merge'))).toBe(false)
  })

  it('7 闸门恢复后要连续通过不少于 RESUME_SEC 秒才拉起；中间挡一次要重新计时', async () => {
    // 守卫自己停掉的角色：有标记、inactive
    mkdirSync(join(t.runDir, 'guard-stopped.d'), { recursive: true })
    writeFileSync(flag('deploy'), '1')
    setState('deploy', 'inactive')
    const RESUME = 3 // 守卫按整秒计时，实际最早 ≈ RESUME-1 秒后才起
    const p = spawn('bash', [GUARD], {
      env: { ...t.env, RELAY_GUARD_ONCE: '0', RELAY_GUARD_INTERVAL: '0.2', RELAY_GUARD_RESUME_SEC: String(RESUME) },
      stdio: 'ignore',
    })
    const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))
    try {
      await sleep(1000)
      expect(started('deploy')).toBe(false)
      block() // 挡一下：计时重来
      await sleep(600)
      await run('rm', [join(t.fake, 'gate-blocked')])
      const t1 = Date.now()
      await sleep(1700)
      expect(started('deploy')).toBe(false) // 不重来的话这时已经起了
      const deadline = Date.now() + 6000
      while (!started('deploy') && Date.now() < deadline) await sleep(100)
      expect(started('deploy')).toBe(true)
      expect(Date.now() - t1).toBeGreaterThanOrEqual(1800)
    } finally {
      p.kill()
    }
  }, 20000)
})
