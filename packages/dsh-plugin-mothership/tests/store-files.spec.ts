import { chmodSync, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ConfigError, parseConfig } from '../src/config.ts'
import { addMcpCapability, defaultSecretName, dsHostRunning, findBotInState, hasCapability, readSecretValue, writeSecret } from '../src/dsfiles.ts'
import { entryText, readJournalSince, topicOf } from '../src/journal.ts'
import { PluginStore, fingerprint, keyOf, newInstance } from '../src/store.ts'
import type { Credentials } from '../src/types.ts'
import { makeDsState, tmp } from './helpers.ts'

const cred = (over: Partial<Credentials> = {}): Credentials => ({ version: 1, localBotId: '审核员', motherBotId: 'review-alice', owner: 'alice', role: 'review', trust: 'local', mothershipUrl: 'http://m', token: 'fake-secret-token-value', issuedAt: new Date().toISOString(), expiresAt: null, instance: 'inst-1', instancePid: 0, ...over })

describe('PluginStore', () => {
  it('凭据文件 0600、目录 0700；中文 bot 名不会撞成同一个文件', () => {
    const store = new PluginStore(join(tmp(), 'p'))
    store.saveCredentials(cred())
    store.saveCredentials(cred({ localBotId: '开发员', token: 'other' }))
    expect(keyOf('审核员')).not.toBe(keyOf('开发员'))
    expect(store.loadCredentials('审核员')?.token).toBe('fake-secret-token-value')
    expect(store.loadCredentials('开发员')?.token).toBe('other')
    const file = join(store.dir, 'bindings', `${keyOf('审核员')}.json`)
    expect(statSync(file).mode & 0o777).toBe(0o600)
    expect(statSync(store.dir).mode & 0o777).toBe(0o700)
    expect(store.listCredentials().map(c => c.localBotId).sort()).toEqual(['审核员', '开发员'].sort())
  })

  it('logout 删掉本机凭据', () => {
    const store = new PluginStore(join(tmp(), 'p'))
    store.saveCredentials(cred())
    expect(store.deleteCredentials('审核员')).toBe(true)
    expect(store.loadCredentials('审核员')).toBeUndefined()
    expect(store.deleteCredentials('审核员')).toBe(false)
  })

  it('实例编号：记录的进程已经死了才复用；进程还活着（别的 DSH）就换新的，母舰租约会挡住重复实例', () => {
    const store = new PluginStore(join(tmp(), 'p'))
    store.saveCredentials(cred({ instance: 'old-inst', instancePid: 0 }))
    expect(store.claimInstance('审核员')).toBe('old-inst') // pid 0 = 没有这个进程
    expect(store.loadCredentials('审核员')?.instancePid).toBe(process.pid)
    store.saveCredentials(cred({ instance: 'other-dsh', instancePid: process.ppid })) // 父进程肯定活着
    expect(store.claimInstance('审核员')).not.toBe('other-dsh')
    expect(newInstance()).toMatch(/^[A-Za-z0-9._-]{1,64}$/)
  })

  it('防回环登记簿：登记 → 消耗；撤销；过期的不算；重启后（重新读文件）还在', () => {
    let now = Date.parse('2026-12-01T00:00:00Z')
    const store = new PluginStore(join(tmp(), 'p'), () => new Date(now))
    const fp = fingerprint('team', 'add', '迁移脚本要有回滚步骤')
    store.echoAdd('b', fp)
    store.echoAdd('b', fp)
    expect(store.echoLoad('b').get(fp)).toBe(2)
    store.echoConsume('b', [fp])
    expect(new PluginStore(store.dir, () => new Date(now)).echoLoad('b').get(fp)).toBe(1)
    store.echoUndo('b', fp)
    expect(store.echoLoad('b').has(fp)).toBe(false)
    store.echoAdd('b', fp)
    now += 25 * 3600_000
    expect(store.echoLoad('b').has(fp)).toBe(false) // 24 小时后过期
  })

  it('指纹：范围和操作不同就不同，正文两端空白不影响', () => {
    expect(fingerprint('team', 'add', ' a ')).toBe(fingerprint('team', 'add', 'a'))
    expect(fingerprint('team', 'add', 'a')).not.toBe(fingerprint('personal', 'add', 'a'))
    expect(fingerprint('team', 'add', 'a')).not.toBe(fingerprint('team', 'remove', 'a'))
  })
})

describe('journal 增量读取', () => {
  it('按字节游标只读新增的行；最后一行没写完先不吃；文件变短当成轮转从头读', () => {
    const dir = tmp()
    const path = join(dir, 'j.jsonl')
    const row = (id: string) => JSON.stringify({ id, op: 'add', scope: 'team', file: 'a.md', after: `- ${id} [id: x]` })
    writeFileSync(path, `${row('1')}\n${row('2')}\n${row('3').slice(0, 20)}`)
    const a = readJournalSince(path, 0)
    expect(a.rows.map(r => r.id)).toEqual(['1', '2'])
    expect(a.next).toBeLessThan(a.size)
    writeFileSync(path, `${row('1')}\n${row('2')}\n${row('3')}\n`)
    const b = readJournalSince(path, a.next)
    expect(b.rows.map(r => r.id)).toEqual(['3'])
    expect(readJournalSince(path, b.next).rows).toEqual([])
    writeFileSync(path, `${row('9')}\n`) // 轮转：比游标短
    expect(readJournalSince(path, b.next).rows.map(r => r.id)).toEqual(['9'])
    expect(readJournalSince(join(dir, 'nope'), 5)).toEqual({ rows: [], next: 5, size: 0 })
  })

  it('条目行取正文、文件名取主题', () => {
    expect(entryText('- 迁移脚本要有回滚步骤 [id: 139a; source: memory panel; by: user; added: 2026-12-01]')).toBe('迁移脚本要有回滚步骤')
    expect(entryText(undefined)).toBe('')
    expect(topicOf('规范.md')).toBe('规范')
    expect(topicOf('MEMORY.md')).toBeUndefined() // 没有主题的条目 DS Bot 写在 MEMORY.md（索引文件）里，不是一个叫 MEMORY 的主题
    expect(topicOf(undefined)).toBeUndefined()
  })
})

describe('DS Bot Secrets 写入（本机 API 没有 Secrets 接口，只能写 secrets.json）', () => {
  it('新增一条：scope 限定这个 bot，文件 0600；不动别的 Secret', () => {
    const home = tmp()
    writeFileSync(join(home, 'secrets.json'), JSON.stringify({ version: 1, secrets: [{ name: 'OTHER', purpose: 'x', scope: 'all', value: 'keep-me', createdAt: 1, updatedAt: 1 }] }))
    chmodSync(join(home, 'secrets.json'), 0o600)
    expect(writeSecret(home, { name: 'MOTHERSHIP_TOKEN_A', value: 'tok-1', botId: 'bot-1', purpose: 'p' })).toEqual({ ok: true, changed: true })
    const file = JSON.parse(readFileSync(join(home, 'secrets.json'), 'utf8'))
    expect(file.secrets).toHaveLength(2)
    expect(file.secrets[0]).toMatchObject({ name: 'OTHER', value: 'keep-me' })
    expect(file.secrets[1]).toMatchObject({ name: 'MOTHERSHIP_TOKEN_A', value: 'tok-1', scope: ['bot-1'], requestedBy: null })
    expect(statSync(join(home, 'secrets.json')).mode & 0o777).toBe(0o600)
    expect(readSecretValue(home, 'MOTHERSHIP_TOKEN_A')).toBe('tok-1')
  })

  it('值没变就不写；值变了（续期）只改值，保留其他字段', () => {
    const home = tmp()
    writeSecret(home, { name: 'S', value: 'v1', botId: 'bot-1', purpose: 'p' })
    const before = statSync(join(home, 'secrets.json')).mtimeMs
    expect(writeSecret(home, { name: 'S', value: 'v1', botId: 'bot-1', purpose: 'p' })).toEqual({ ok: true, changed: false })
    expect(statSync(join(home, 'secrets.json')).mtimeMs).toBe(before)
    expect(writeSecret(home, { name: 'S', value: 'v2', botId: 'bot-1', purpose: 'p' })).toEqual({ ok: true, changed: true })
    expect(readSecretValue(home, 'S')).toBe('v2')
    expect(writeSecret(home, { name: 'S', value: 'v2', botId: 'bot-2', purpose: 'p' })).toEqual({ ok: true, changed: true }) // 加一个能用的 bot
    expect(JSON.parse(readFileSync(join(home, 'secrets.json'), 'utf8')).secrets[0].scope).toEqual(['bot-1', 'bot-2'])
  })

  it('开了静态加密（口令锁）：不写，说清楚怎么办', () => {
    const home = tmp()
    writeFileSync(join(home, 'secrets.json'), JSON.stringify({ version: 1, encrypted: true, ciphertext: 'abc' }))
    const r = writeSecret(home, { name: 'S', value: 'v', botId: 'b', purpose: 'p' })
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.reason).toBe('encrypted')
      expect(r.detail).toContain('静态加密')
      expect(r.detail).toContain('Secrets')
    }
    expect(readSecretValue(home, 'S')).toBeUndefined()
  })

  it('名字不合法 / 文件坏了：返回原因，不抛错、不写', () => {
    const home = tmp()
    expect(writeSecret(home, { name: 'bad-name', value: 'v', botId: 'b', purpose: 'p' })).toMatchObject({ ok: false })
    writeFileSync(join(home, 'secrets.json'), '{not json')
    expect(writeSecret(home, { name: 'S', value: 'v', botId: 'b', purpose: 'p' })).toMatchObject({ ok: false, reason: 'unreadable' })
    expect(readFileSync(join(home, 'secrets.json'), 'utf8')).toBe('{not json')
  })

  it('默认名字由母舰 bot id 推出', () => {
    expect(defaultSecretName('review-alice')).toBe('MOTHERSHIP_TOKEN_REVIEW_ALICE')
    expect(defaultSecretName('dev.cc_2')).toBe('MOTHERSHIP_TOKEN_DEV_CC_2')
  })
})

describe('给 bot 挂母舰能力（state.json，只能在 DSH 停着时改）', () => {
  const input = { name: 'mothership', url: 'http://127.0.0.1:18700/mcp', secretName: 'MOTHERSHIP_TOKEN_REVIEW_ALICE', bot: '审核员' }

  it('加能力：令牌用 ${DSH_SECRET_…} 引用，state.json 里没有明文；保留 bot 原有的能力；revision +1', () => {
    const home = tmp()
    makeDsState(home, [{ id: 'bot-1', name: '审核员' }])
    const state = JSON.parse(readFileSync(join(home, 'state.json'), 'utf8'))
    state.bots['bot-1'].capabilities = ['mr-review']
    state.capabilities.items['mr-review'] = { name: 'mr-review', kind: 'mcp' }
    writeFileSync(join(home, 'state.json'), JSON.stringify(state))
    const r = addMcpCapability(home, input)
    expect(r).toMatchObject({ ok: true, changed: true, botId: 'bot-1' })
    const next = JSON.parse(readFileSync(join(home, 'state.json'), 'utf8'))
    expect(next.bots['bot-1'].capabilities).toEqual(['mr-review', 'mothership'])
    expect(next.capabilities.items.mothership).toMatchObject({ kind: 'mcp', transport: 'streamable-http', url: input.url, approved: true, headers: { Authorization: 'Bearer ${DSH_SECRET_MOTHERSHIP_TOKEN_REVIEW_ALICE}' } })
    expect(next.capabilities.items['mr-review']).toBeDefined()
    expect(next.revision).toBe(2)
    expect(readFileSync(join(home, 'state.json'), 'utf8')).not.toContain('mst_')
    expect(hasCapability(home, '审核员', 'mothership')).toBe(true)
  })

  it('重复运行是幂等的（不改 revision）', () => {
    const home = tmp()
    makeDsState(home, [{ id: 'bot-1', name: '审核员' }])
    addMcpCapability(home, input)
    expect(addMcpCapability(home, input)).toMatchObject({ ok: true, changed: false })
    expect(JSON.parse(readFileSync(join(home, 'state.json'), 'utf8')).revision).toBe(2)
  })

  it('DSH 在运行（state.lock 有效）：拒绝，不改 state.json', () => {
    const home = tmp()
    makeDsState(home, [{ id: 'bot-1', name: '审核员' }])
    writeFileSync(join(home, 'state.lock'), JSON.stringify({ pid: process.pid, host: hostname(), token: 'x' }))
    expect(dsHostRunning(home)).toBe(true)
    const before = readFileSync(join(home, 'state.json'), 'utf8')
    const r = addMcpCapability(home, input)
    expect(r).toMatchObject({ ok: false })
    expect(readFileSync(join(home, 'state.json'), 'utf8')).toBe(before)
    // 心跳超过 60 秒没更新 = 宿主已经死了
    expect(dsHostRunning(home, () => Date.now() + 120_000)).toBe(false)
  })

  it('没有这个 bot / 没有 state.json：返回原因', () => {
    const home = tmp()
    expect(addMcpCapability(home, input)).toMatchObject({ ok: false })
    makeDsState(home, [{ id: 'bot-1', name: '审核员' }])
    expect(addMcpCapability(home, { ...input, bot: '不存在' })).toMatchObject({ ok: false })
    expect(findBotInState(home, '审核员')).toEqual({ id: 'bot-1', name: '审核员', role: '' })
    expect(findBotInState(home, 'bot-1')).toEqual({ id: 'bot-1', name: '审核员', role: '' })
    expect(existsSync(join(home, 'state.json'))).toBe(true)
  })
})

describe('配置', () => {
  const base = { mothershipUrl: 'http://127.0.0.1:18700/', bindings: [{ localBotId: '审核员', motherBotId: 'review-alice' }] }

  it('最小配置：其余都有默认值；tokenSecret 由母舰 bot id 推出；状态目录跟 DSH_HOME', () => {
    const c = parseConfig(base, { DSH_HOME: '/tmp/x-dsh' })
    expect(c.mothershipUrl).toBe('http://127.0.0.1:18700')
    expect(c.stateDir).toBe('/tmp/x-dsh/mothership')
    expect(c.dsHome).toBe('/tmp/x-dsh/bot')
    expect(c.bindings[0]).toEqual({ localBotId: '审核员', motherBotId: 'review-alice', tokenSecret: 'MOTHERSHIP_TOKEN_REVIEW_ALICE', capability: 'mothership' })
    expect(c.teamBinding).toBe('审核员')
    expect(c.settings.wake).toMatchObject({ coalesceMs: 80, maxPerMinute: 6, notice: 'chat' })
    expect(c.dsBot.apiUrl).toBe('http://127.0.0.1:17830')
  })

  it('DS Bot 本机 API 令牌：来自环境变量，或文件；空的会报清楚', () => {
    const dir = tmp()
    writeFileSync(join(dir, 'tok'), 'fake-ds-token-file\n')
    expect(parseConfig({ ...base, dsBot: { apiTokenFile: join(dir, 'tok') } }, {}).dsBot.apiToken()).toBe('fake-ds-token-file')
    expect(parseConfig({ ...base, dsBot: { apiTokenEnv: 'MY_TOK' } }, { MY_TOK: 'fake-ds-token-env' }).dsBot.apiToken()).toBe('fake-ds-token-env')
    expect(() => parseConfig({ ...base, dsBot: { apiTokenEnv: 'MY_TOK' } }, {}).dsBot.apiToken()).toThrow(/空的/)
  })

  it('选项可以覆盖；不认识的选项、类型不对都报错', () => {
    expect(parseConfig({ ...base, wake: { maxPerMinute: 2, notice: 'off' } }, {}).settings.wake).toMatchObject({ maxPerMinute: 2, notice: 'off', coalesceMs: 80 })
    expect(() => parseConfig({ ...base, wake: { maxPerMinut: 2 } }, {})).toThrow(/不是认识的选项/)
    expect(() => parseConfig({ ...base, wake: { maxPerMinute: '2' } }, {})).toThrow(/要是 number/)
    expect(() => parseConfig({ ...base, wake: { notice: 'sms' } }, {})).toThrow(/chat 或 off/)
  })

  it('必填项、重复项、不合法的名字', () => {
    expect(() => parseConfig({ mothershipUrl: base.mothershipUrl }, {})).toThrow(/至少要有一个/) // 只写了一项
    expect(() => parseConfig({ bindings: base.bindings }, {})).toThrow(/mothershipUrl/)
    expect(() => parseConfig({ mothershipUrl: 'ftp://x', bindings: base.bindings }, {})).toThrow(/http/)
    expect(() => parseConfig({ mothershipUrl: base.mothershipUrl, bindings: [] }, {})).toThrow(/至少要有一个/)
    expect(() => parseConfig({ ...base, bindings: [{ localBotId: 'a' }] }, {})).toThrow(/motherBotId 必填/)
    expect(() => parseConfig({ ...base, bindings: [{ localBotId: 'a', motherBotId: 'b', tokenSecret: 'lower' }] }, {})).toThrow(/tokenSecret/)
    expect(() => parseConfig({ ...base, bindings: [{ localBotId: 'a', motherBotId: 'x' }, { localBotId: 'b', motherBotId: 'y' }] }, {})).toThrow(/能力名「mothership」在多个绑定里重复/)
    expect(parseConfig({ ...base, bindings: [{ localBotId: 'a', motherBotId: 'x' }, { localBotId: 'b', motherBotId: 'y', capability: 'mship-b' }] }, {}).bindings.map(b => b.capability)).toEqual(['mothership', 'mship-b'])
    expect(() => parseConfig({ ...base, teamBinding: '不在里面' }, {})).toThrow(/teamBinding/)
  })
})
