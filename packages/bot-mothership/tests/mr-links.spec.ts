import { describe, expect, it } from 'vitest'
import { RelayRepoSchema } from '../src/collab/config.ts'
import { explicitMrUrl, fillTemplate, safeHttps, templateProblem } from '../src/mr-links.ts'

describe('MR / 提交链接：模板和正文里的链接', () => {
  it('模板只能是 https、占位符只能用允许的、没有空白', () => {
    expect(templateProblem('https://git.example.com/{repo}/merge_requests/{mrId}', ['repo', 'mrId'])).toBeUndefined()
    expect(templateProblem('http://git.example.com/{repo}', ['repo'])).toMatch(/https/)
    expect(templateProblem('https://git.example.com/{repo}/{sha}', ['repo', 'mrId'])).toMatch(/不认识的占位符 \{sha\}/)
    expect(templateProblem('https://git.example.com/{repo', ['repo'])).toMatch(/花括号/)
    expect(templateProblem('https://git.example.com/a b', [])).toMatch(/https/)
    expect(templateProblem(`https://x.example.com/${'a'.repeat(300)}`, [])).toMatch(/300/)
    expect(templateProblem('javascript:alert(1)', [])).toMatch(/https/)
  })

  it('进了仓库设置的模式校验：不合法的模板整份拒绝，合法的保留', () => {
    expect(RelayRepoSchema.safeParse({ mrUrlTemplate: 'https://git.example.com/{repo}/merge_requests/{mrId}' }).success).toBe(true)
    expect(RelayRepoSchema.safeParse({ mrUrlTemplate: 'ftp://git.example.com/{repo}' }).success).toBe(false)
    expect(RelayRepoSchema.safeParse({ commitUrlTemplate: 'https://git.example.com/{repo}/commit/{mrId}' }).success).toBe(false) // 提交模板里不能用 {mrId}
    expect(RelayRepoSchema.parse({}).mrUrlTemplate).toBeUndefined()
  })

  it('fillTemplate：仓库名原样含斜杠，MR 号去掉开头的 !；变量不合规就不拼', () => {
    const tpl = 'https://git.example.com/{repo}/merge_requests/{mrId}'
    expect(fillTemplate(tpl, { repo: 'group/shop', mrId: '!2' })).toBe('https://git.example.com/group/shop/merge_requests/2')
    expect(fillTemplate(tpl, { repo: 'group/shop', mrId: '12' })).toBe('https://git.example.com/group/shop/merge_requests/12')
    expect(fillTemplate(tpl, { repo: 'group/../x', mrId: '1' })).toBeNull()
    expect(fillTemplate(tpl, { repo: 'group/shop', mrId: '1/../../x' })).toBeNull()
    expect(fillTemplate(tpl, { repo: 'group/shop' })).toBeNull() // 缺 MR 号
    expect(fillTemplate(undefined, { repo: 'a', mrId: '1' })).toBeNull()
    expect(fillTemplate('https://git.example.com/{repo}/commit/{sha}', { repo: 'group/shop', sha: 'FCA5B17' })).toBe('https://git.example.com/group/shop/commit/FCA5B17')
    expect(fillTemplate('https://git.example.com/{repo}/commit/{sha}', { repo: 'group/shop', sha: 'zzz' })).toBeNull()
  })

  it('safeHttps：只收 https、没有空白、不带用户名密码', () => {
    expect(safeHttps('https://a.example.com/x?y=1')).toBe('https://a.example.com/x?y=1')
    expect(safeHttps('http://a.example.com')).toBeNull()
    expect(safeHttps('https://u:p@a.example.com')).toBeNull()
    expect(safeHttps('https://a.example.com/a b')).toBeNull()
    expect(safeHttps('javascript:alert(1)')).toBeNull()
    expect(safeHttps(42)).toBeNull()
  })

  it('explicitMrUrl：JSON 的 mrUrl / url 字段；正文里路径像 MR 页面的 https 链接（去掉句尾标点）；别的链接不当 MR 链接', () => {
    expect(explicitMrUrl(JSON.stringify({ mrUrl: 'https://git.example.com/g/r/merge_requests/2', files: [] }))).toBe('https://git.example.com/g/r/merge_requests/2')
    expect(explicitMrUrl(JSON.stringify({ url: 'http://insecure.example.com/x' }))).toBeNull()
    expect(explicitMrUrl('# MR !2\n\n看这里：https://git.example.com/g/r/merge_requests/2。\n')).toBe('https://git.example.com/g/r/merge_requests/2')
    expect(explicitMrUrl('参考 https://docs.example.com/guide ，没有 MR 链接')).toBeNull()
    expect(explicitMrUrl('见 [MR](https://git.example.com/g/r/pull/7)')).toBe('https://git.example.com/g/r/pull/7')
    expect(explicitMrUrl('')).toBeNull()
  })
})
