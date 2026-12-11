import { describe, expect, it } from 'vitest'
import { readArtifact } from '../../src/collab/collab.ts'
import { testSpecReadable } from '../../src/collab/test-spec-readable.ts'
import { bot, makeCollab } from './helpers.ts'

const spec = (over: Record<string, unknown> = {}) =>
  JSON.stringify({
    kind: 'test-spec',
    workItem: 'TOY-1',
    confirmed: true,
    confirmedBy: 'alice',
    spec: {
      expectation: '登录后能看到首页',
      steps: [
        { name: '登录', type: 'api', request: { method: 'POST', path: '/api/login' }, expect: { status: 200, bodyContains: 'token', notContains: 'error' } },
        {
          name: '看首页',
          type: 'ui',
          do: [{ goto: '/home' }, { click: '#menu' }],
          expect: [{ selector: '.title', containsText: '欢迎' }]
        }
      ]
    },
    ...over
  })

describe('测试规格的可读文本', () => {
  it('正常规格：要验证、每步一行、确认人在最后一行', () => {
    const lines = testSpecReadable(spec())!.split('\n')
    expect(lines[0]).toBe('要验证：登录后能看到首页')
    expect(lines[1]).toBe('第 1 步｜接口｜登录：POST /api/login｜期望：状态码 200，必须出现「token」，不能出现「error」')
    expect(lines[2]).toBe('第 2 步｜页面｜看首页：打开 /home，点击 #menu｜期望：.title 里包含「欢迎」')
    expect(lines.at(-1)).toBe('确认人：alice')
    expect(lines).toHaveLength(4)
  })

  it('没确认：确认人写「还没确认」', () => {
    expect(testSpecReadable(spec({ confirmed: false, confirmedBy: undefined }))!.split('\n').at(-1)).toBe('确认人：还没确认')
    expect(testSpecReadable(spec({ confirmed: true, confirmedBy: undefined }))!.split('\n').at(-1)).toBe('确认人：还没确认')
    expect(testSpecReadable(spec({ confirmed: undefined, confirmedBy: 'bob' }))!.split('\n').at(-1)).toBe('确认人：还没确认')
  })

  it('字段缺失：不抛错，缺的地方写「（没写）」', () => {
    const text = JSON.stringify({ kind: 'test-spec', spec: { steps: [{ type: 'api' }, { type: 'ui' }, { type: 'other' }, 'oops'] } })
    const lines = testSpecReadable(text)!.split('\n')
    expect(lines[0]).toBe('要验证：（没写）')
    expect(lines[1]).toBe('第 1 步｜接口｜（没写）｜期望：（没写）')
    expect(lines[2]).toBe('第 2 步｜页面｜（没写）｜期望：（没写）')
    expect(lines[3]).toBe('第 3 步｜other｜（没写）｜期望：（没写）')
    expect(lines[4]).toBe('第 4 步｜（没写）｜（没写）｜期望：（没写）')
    expect(lines.at(-1)).toBe('确认人：还没确认')
    expect(testSpecReadable(JSON.stringify({ kind: 'test-spec' }))).toBe('要验证：（没写）\n确认人：还没确认')
  })

  it('页面步骤：填写、等待、数量、文字完全一致', () => {
    const text = JSON.stringify({
      kind: 'test-spec',
      spec: { steps: [{ type: 'ui', do: [{ fill: { selector: '#name', text: 'tom' } }, { wait: 500 }], expect: [{ selector: '.row', count: 0 }, { selector: '.msg', text: '成功' }] }] }
    })
    expect(testSpecReadable(text)!.split('\n')[1]).toBe('第 1 步｜页面｜在 #name 填「tom」，等待 500 毫秒｜期望：.row 不能出现（0 个）；.msg 的文字是「成功」')
  })

  it('接口步骤：只写 GET 路径；期望只有状态码', () => {
    const text = JSON.stringify({ kind: 'test-spec', spec: { steps: [{ type: 'api', request: { path: '/ping' }, expect: { status: 204 } }] } })
    expect(testSpecReadable(text)!.split('\n')[1]).toBe('第 1 步｜接口｜GET /ping｜期望：状态码 204')
  })

  it('不认识的字段保留，列在「其他」下，确认人仍是最后一行', () => {
    const text = spec({ owner: 'team-a', spec: { expectation: 'x', steps: [{ type: 'api', request: { path: '/a' }, expect: {}, priority: 'high' }], risk: { level: 2 } } })
    const lines = testSpecReadable(text)!.split('\n')
    const at = lines.indexOf('其他：')
    expect(at).toBeGreaterThan(1)
    const rest = lines.slice(at, -1).join('\n')
    expect(rest).toContain('owner：team-a')
    expect(rest).toContain('risk：{"level":2}')
    expect(rest).toContain('第 1 步.priority：high')
    expect(lines.at(-1)).toBe('确认人：alice')
  })

  it('已知字段不重复出现在「其他」里', () => {
    expect(testSpecReadable(spec())).not.toContain('其他')
  })

  it('JSON 坏了：不抛错；看起来是测试规格就回退成原文，否则不处理', () => {
    const broken = '{"kind": "test-spec", "spec": {'
    expect(testSpecReadable(broken)).toBe(broken)
    expect(testSpecReadable('{not json')).toBeUndefined()
    expect(testSpecReadable('# 普通 Markdown')).toBeUndefined()
    expect(testSpecReadable('')).toBeUndefined()
  })

  it('不是测试规格的 JSON：不处理', () => {
    expect(testSpecReadable('{"kind":"review"}')).toBeUndefined()
    expect(testSpecReadable('[1,2]')).toBeUndefined()
    expect(testSpecReadable('null')).toBeUndefined()
  })
})

describe('读文件时带 readable', () => {
  const putDoc = (c: ReturnType<typeof makeCollab>, content: string, workItem = 'TOY-1') => c.store.put(bot('requirement-bot'), { project: 'proj', workItem, type: 'doc', format: 'json', content } as never)

  it('测试规格：原内容不变，旁边多一个 readable', async () => {
    const c = makeCollab()
    const content = spec()
    await putDoc(c, content)
    const r = await readArtifact(c, bot('requirement-bot'), 'TOY-1', 'doc', { latest: true })
    expect(r.content).toBe(content)
    expect(r.readable).toBe(testSpecReadable(content))
    expect(r.readable).toContain('要验证：登录后能看到首页')
  })

  it('不是测试规格的文件：没有 readable 字段', async () => {
    const c = makeCollab()
    await putDoc(c, '{"kind":"note","text":"hi"}', 'TOY-2')
    const r = await readArtifact(c, bot('requirement-bot'), 'TOY-2', 'doc', { latest: true })
    expect('readable' in r).toBe(false)
  })
})
