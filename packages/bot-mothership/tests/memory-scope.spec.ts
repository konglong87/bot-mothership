import { describe, expect, it } from 'vitest'
import { ScopeError, parseScope, scopeFromJson, scopeLabel, scopeMatches, scopePrefix, scopeToJson } from '../src/memory-scope.ts'
import type { BotScopeContext } from '../src/memory-scope.ts'

const ctx = (role: string, repos: string[], tags: Record<string, string[]> = {}): BotScopeContext => ({ role, repos: new Set(repos), repoTags: new Map(Object.entries(tags)) })

describe('团队记忆范围：整理和校验', () => {
  it('没有 scope、或三项都空 = 全队（null）', () => {
    expect(parseScope(undefined)).toBeNull()
    expect(parseScope(null)).toBeNull()
    expect(parseScope({})).toBeNull()
    expect(parseScope({ repos: [], tags: [], roles: [] })).toBeNull()
  })

  it('去重、排序、去掉空项；只保留有值的维度', () => {
    expect(parseScope({ repos: ['g/b', 'g/a', 'g/a'], roles: [] })).toEqual({ repos: ['g/a', 'g/b'] })
    expect(parseScope({ tags: ['web', 'app'], roles: ['dev'] })).toEqual({ tags: ['app', 'web'], roles: ['dev'] })
  })

  it('不合法 → ScopeError：不认识的项、不是数组、超过 10 项、仓库名带 ..、标签不是小写、角色含空格', () => {
    for (const bad of ['x', [], { foo: 1 }, { repos: 'g/a' }, { repos: Array.from({ length: 11 }, (_, i) => `g/r${i}`) }, { repos: ['../etc'] }, { repos: [''] }, { tags: ['Web'] }, { tags: ['a'.repeat(21)] }, { roles: ['a b'] }, { roles: [1] }]) {
      expect(() => parseScope(bad), JSON.stringify(bad)).toThrow(ScopeError)
    }
  })

  it('数据库里的 JSON：读不出来就当全队，不拦住整个下发', () => {
    expect(scopeFromJson(null)).toBeNull()
    expect(scopeFromJson('不是 JSON')).toBeNull()
    expect(scopeFromJson('{"repos":["g/a"]}')).toEqual({ repos: ['g/a'] })
    expect(scopeFromJson(scopeToJson({ tags: ['web'] }))).toEqual({ tags: ['web'] })
    expect(scopeToJson(null)).toBeNull()
  })
})

describe('团队记忆范围：匹配规则', () => {
  it('全队：谁都适用', () => {
    expect(scopeMatches(null, ctx('dev', []))).toBe(true)
    expect(scopeMatches(undefined, ctx('review', ['g/a']))).toBe(true)
  })

  it('同一类里取「或」：仓库 A 或 B 任一个就行', () => {
    const s = { repos: ['g/a', 'g/b'] }
    expect(scopeMatches(s, ctx('dev', ['g/b']))).toBe(true)
    expect(scopeMatches(s, ctx('dev', ['g/c']))).toBe(false)
    expect(scopeMatches(s, ctx('dev', []))).toBe(false)
  })

  it('不同类之间取「并且」：仓库 + 角色都要命中', () => {
    const s = { repos: ['g/a', 'g/b'], roles: ['dev'] }
    expect(scopeMatches(s, ctx('dev', ['g/a']))).toBe(true)
    expect(scopeMatches(s, ctx('review', ['g/a']))).toBe(false) // 仓库对、角色不对
    expect(scopeMatches(s, ctx('dev', ['g/z']))).toBe(false) // 角色对、仓库不对
  })

  it('只写角色：不看仓库；只写仓库：不看角色', () => {
    expect(scopeMatches({ roles: ['dev', 'review'] }, ctx('review', []))).toBe(true)
    expect(scopeMatches({ roles: ['dev'] }, ctx('review', ['g/a']))).toBe(false)
    expect(scopeMatches({ repos: ['g/a'] }, ctx('anything', ['g/a']))).toBe(true)
  })

  it('「端」标签：按带这个标签的仓库展开；repos 和 tags 合起来算仓库维度（或）', () => {
    const tags = { 'g/app': ['app'], 'g/api': ['backend'] }
    expect(scopeMatches({ tags: ['backend'] }, ctx('dev', ['g/api', 'g/app'], tags))).toBe(true)
    expect(scopeMatches({ tags: ['web'] }, ctx('dev', ['g/api', 'g/app'], tags))).toBe(false)
    expect(scopeMatches({ tags: ['web', 'app'] }, ctx('dev', ['g/app'], tags))).toBe(true) // 同类取或
    expect(scopeMatches({ tags: ['web'] }, ctx('dev', ['g/other'], tags))).toBe(false) // 没标签的仓库不命中
    expect(scopeMatches({ repos: ['g/x'], tags: ['backend'] }, ctx('dev', ['g/api'], tags))).toBe(true) // 仓库不中、标签中，仓库维度仍算命中
    expect(scopeMatches({ tags: ['backend'], roles: ['review'] }, ctx('dev', ['g/api'], tags))).toBe(false) // 并且角色
  })
})

describe('团队记忆范围：给人看的文字', () => {
  it('标签文字和同步进本机的前缀（全队没有前缀）', () => {
    expect(scopeLabel(null)).toBe('全队')
    expect(scopeLabel({ repos: ['g/a', 'g/b'], tags: ['web'], roles: ['dev'] }, k => (k === 'dev' ? '开发' : k))).toBe('仓库 g/a、g/b · 端 web · 角色 开发')
    expect(scopePrefix(null)).toBe('')
    expect(scopePrefix({ repos: ['g/a'], roles: ['dev'] })).toBe('【适用：仓库 g/a / 角色 dev】')
  })
})
