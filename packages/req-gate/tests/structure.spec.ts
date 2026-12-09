import { describe, expect, it } from 'vitest'
import { checkLinks, checkScope, checkSections, DEFAULT_SECTIONS, parseItems } from '../src/index.ts'

const FULL = ['目标：导出', '# 使用者/角色', '运营', '**入口**：列表页', '正常流程：', 'R1. x', '异常与边界：无', '权限：无', '数据：无', '兼容性：无', '不做什么：无', '验收标准：', 'A1. y〔对应：R1〕'].join('\n')

describe('checkSections', () => {
  it('段落齐全（标题格式、别名都认）', () => expect(checkSections(FULL, DEFAULT_SECTIONS)).toEqual([]))

  it('缺一段就报，提示写「无」', () => {
    const issues = checkSections(FULL.replace('权限：无\n', ''), DEFAULT_SECTIONS)
    expect(issues).toHaveLength(1)
    expect(issues[0]).toMatchObject({ code: 'missing_section', detail: 'permission' })
    expect(issues[0]?.text).toContain('写「权限：无」')
  })

  it('只有标题没有内容也报', () => {
    const issues = checkSections(FULL.replace('权限：无', '权限：'), DEFAULT_SECTIONS)
    expect(issues.map(i => `${i.code}:${i.detail}`)).toEqual(['empty_section:permission'])
  })

  it('段落清单可以换（公司自己的模板）', () => {
    expect(checkSections('背景：x', [{ key: 'bg', label: '背景', aliases: [] }])).toEqual([])
    expect(checkSections('x', [{ key: 'bg', label: '背景', aliases: [] }])).toHaveLength(1)
  })
})

describe('checkLinks', () => {
  it('验收标准对应规则，没有落空', () => expect(checkLinks(parseItems('R1. a\nR2. b\nA1. c〔对应：R1、R2〕'))).toEqual([]))

  it('验收没标对应、对应的规则不存在、规则没人覆盖', () => {
    const issues = checkLinks(parseItems('R1. a\nR2. b\nR3. c\nA1. d\nA2. e〔对应：R9〕\nA3. f〔对应：R1〕'))
    expect(issues.map(i => `${i.code}:${i.items.join()}`)).toEqual(['acceptance_no_link:A1', 'acceptance_bad_link:A2', 'item_uncovered:R2', 'item_uncovered:R3'])
  })

  it('一条规则或验收都没读到', () => {
    expect(checkLinks(parseItems('随便写点'))[0]?.code).toBe('no_items')
    expect(checkLinks(parseItems('R1. a'))[0]?.code).toBe('no_items')
  })
})

describe('checkScope', () => {
  it('字数、条数上限', () => {
    const items = parseItems('R1. a\nR2. b\nR3. c')
    expect(checkScope('甲'.repeat(200), items, { maxChars: 100, maxItems: 5 }).map(i => i.code)).toEqual(['too_long'])
    expect(checkScope('甲', items, { maxChars: 100, maxItems: 2 }).map(i => i.code)).toEqual(['too_many_items'])
    expect(checkScope('甲', items, { maxChars: 100, maxItems: 3 })).toEqual([])
    expect(checkScope('  \n', [], { maxChars: 100, maxItems: 3 })[0]?.code).toBe('no_text')
  })
})
