import { describe, expect, it } from 'vitest'
import { renderContent } from '../public/js/views/artifact-view.js'
import { testSpecReadable } from '../public/js/test-spec-readable.js'
import { testSpecReadable as serverReadable } from '../../src/collab/test-spec-readable.ts'
import { $, $$ } from './helpers.mjs'

const ctx = { botName: id => id, now: () => Date.now() }
const doc = (over = {}) => ({
  kind: 'test-spec',
  workItem: 'TOY-1',
  confirmed: true,
  confirmedBy: 'alice',
  spec: {
    expectation: '登录后能看到首页',
    steps: [
      { name: '登录', type: 'api', request: { method: 'POST', path: '/api/login' }, expect: { status: 200, bodyContains: 'token', notContains: 'error' } },
      { name: '看首页', type: 'ui', do: [{ goto: '/home' }, { click: '#menu' }], expect: [{ selector: '.title', containsText: '欢迎' }] }
    ]
  },
  ...over
})
const read = (content, format = 'json') => ({ ref: 'TOY-1/doc@v1', format, content: typeof content === 'string' ? content : JSON.stringify(content), link: null, snapshot: null })
const view = content => renderContent(ctx, read(content), { type: 'doc', workItem: 'TOY-1', version: 1 })
const text = el => el.textContent.replace(/\s+/g, ' ').trim()

describe('管理后台：测试规格默认显示可读清单', () => {
  it('正常规格：要验证 + 每步一条 + 确认人；原始 JSON 折叠在开关下面', () => {
    const el = view(doc())
    expect(text($('.av-spec-title', el))).toBe('要验证：登录后能看到首页')
    const steps = $$('.av-spec-steps li', el).map(text)
    expect(steps).toEqual(['第 1 步｜接口｜登录：POST /api/login｜期望：状态码 200，必须出现「token」，不能出现「error」', '第 2 步｜页面｜看首页：打开 /home，点击 #menu｜期望：.title 里包含「欢迎」'])
    expect(text($('.av-spec-by', el))).toBe('确认人：alice')
    const raw = $('details.av-raw', el)
    expect(raw.open).toBe(false)
    expect(raw.querySelector('summary').textContent).toBe('原始 JSON')
    expect(JSON.parse(raw.querySelector('pre').textContent).kind).toBe('test-spec')
  })

  it('没确认：写「还没确认」', () => {
    expect(text($('.av-spec-by', view(doc({ confirmed: false, confirmedBy: undefined }))))).toBe('确认人：还没确认')
  })

  it('字段缺失不报错', () => {
    const el = view({ kind: 'test-spec', spec: { steps: [{ type: 'api' }] } })
    expect(text($('.av-spec-title', el))).toBe('要验证：（没写）')
    expect(text($('.av-spec-steps li', el))).toBe('第 1 步｜接口｜（没写）｜期望：（没写）')
  })

  it('不认识的字段列在「其他」下', () => {
    const el = view(doc({ owner: 'team-a' }))
    expect(text($('.av-spec-other', el))).toContain('owner：team-a')
  })

  it('JSON 坏了：退回显示原文，不报错', () => {
    const broken = '{"kind": "test-spec", "spec": {'
    const el = view(broken)
    expect($('.av-spec-title', el)).toBeNull()
    expect(el.textContent).toContain(broken)
  })

  it('别的文件不受影响；数据里的标签只当文字', () => {
    expect($('.av-spec-title', view('# 普通文档'))).toBeNull()
    const el = view(doc({ spec: { expectation: '<b id="x">粗</b>', steps: [] } }))
    expect($('b', el)).toBeNull()
    expect(text($('.av-spec-title', el))).toContain('<b id="x">')
  })
})

describe('浏览器版和服务端版输出一致', () => {
  const cases = [
    JSON.stringify(doc()),
    JSON.stringify(doc({ confirmed: false })),
    JSON.stringify({ kind: 'test-spec' }),
    JSON.stringify({ kind: 'test-spec', spec: { steps: [{ type: 'api' }, { type: 'ui' }, { type: 'x' }, 'oops'] } }),
    JSON.stringify({ kind: 'test-spec', owner: 'a', spec: { x: { y: 1 }, steps: [{ type: 'ui', do: [{ fill: { selector: '#a', text: 'b' } }, { wait: 5 }], expect: [{ selector: '.r', count: 0 }, { selector: '.m', text: 'ok', count: 2 }], extra: 'z\nz' }] } }),
    '{"kind":"test-spec", "spec": {',
    '{bad',
    '{"kind":"review"}',
    '[1]',
    ''
  ]
  it.each(cases.map((c, i) => [i, c]))('用例 %i', (_i, c) => {
    expect(testSpecReadable(c)).toBe(serverReadable(c))
  })
})
