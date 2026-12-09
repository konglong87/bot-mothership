import { describe, expect, it } from 'vitest'
import { countChars, problemId, quoteFinder, squash } from '../src/index.ts'

describe('squash / quoteFinder', () => {
  it('去空白、全角半角统一后再比', () => {
    expect(squash(' 只有 管理员\n可以导出（ＡＢＣ） ')).toBe('只有管理员可以导出(ABC)')
    const find = quoteFinder('只有 管理员 可以\n导出，所有人都不行。')
    expect(find('只有管理员可以导出')).toBe(true)
    expect(find('只有管理员 可以 导出')).toBe(true)
  })

  it('找不到、或太短，一律算找不到', () => {
    const find = quoteFinder('只有管理员可以导出')
    expect(find('所有人都能导出')).toBe(false)
    expect(find('导出')).toBe(false)
    expect(quoteFinder('只有管理员可以导出', 2)('导出')).toBe(true)
  })

  it('字数按非空白码点算', () => {
    expect(countChars('a b\n 你好😀')).toBe(5)
  })

  it('问题编号只由类别和引用的原文决定', () => {
    expect(problemId('contradiction', ['甲乙丙丁', '戊己庚辛'])).toBe(problemId('contradiction', ['戊己庚辛', '甲 乙丙丁']))
    expect(problemId('contradiction', ['甲乙丙丁'])).not.toBe(problemId('ambiguity', ['甲乙丙丁']))
  })
})
