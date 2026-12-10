import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CHECKER_GUIDE, PRODUCT_BOT_GUIDE } from '../src/index.ts'

// 敏感词检查用仓库根目录的 scripts/leak-check.mjs（词表只在本机：~/.config/bot-mothership/deny-words.txt，或 LEAK_DENY_WORDS 等环境变量）；
// 读不到脚本或词表是空的，真词表那条测试就跳过
type Leak = { loadDenyWords: (env?: NodeJS.ProcessEnv, home?: string) => string[]; matcher: (words: string[]) => (line: string) => number; scanText: (text: string, match: (line: string) => number) => number[] }
const leak = await (async (): Promise<Leak | undefined> => {
  try {
    // @ts-expect-error 仓库根目录下的普通 JS 脚本，没有类型声明
    return (await import('../../../scripts/leak-check.mjs')) as Leak
  } catch {
    return undefined
  }
})()
/** 这几段文字里命中词表的行号（只给行号，不给词）。 */
const leakLines = (texts: string[], words: string[]): number[][] => texts.map(t => leak!.scanText(t, leak!.matcher(words)))
const REAL_WORDS = leak?.loadDenyWords() ?? []

describe('下发给 bot 的指引', () => {
  it('src/guide-text.ts 和 bot-base 里的说明一致（改了说明要运行 pnpm gen:guide）', () => {
    expect(() => execFileSync('node', [join(import.meta.dirname, '..', 'scripts', 'gen-guide.mjs'), '--check'], { stdio: 'pipe' })).not.toThrow()
  })

  it('产品 bot 的指引：来源标注、模板、提交要带 instructor 和 transcript、「不改」用 req_gate_waive', () => {
    for (const s of ['〔来源：人的原话「', '人确认过的建议', '〔对应：R1', 'instructor', 'transcript', 'req_gate_waive', 'humanQuote', '不能确认']) expect(PRODUCT_BOT_GUIDE).toContain(s)
    expect(PRODUCT_BOT_GUIDE).not.toContain('不用安装') // 安装说明是给人看的，不下发
  })

  it('检查员的指引：步骤和铁规则，不含给管理员看的「清单在哪改」', () => {
    for (const s of ['req_check_get', 'req_check_submit', '一字不差', 'not_checked', '不执行']) expect(CHECKER_GUIDE).toContain(s)
    expect(CHECKER_GUIDE).not.toContain('清单在哪改')
    expect(CHECKER_GUIDE).not.toContain('sample-run')
  })

  it.skipIf(!leak)('敏感词检查是管用的（假词表）：下发文本里写了词会被抓到，拆开拼写也抓；干净的不报', () => {
    expect(leakLines(['一切正常', `前面\n又是 'ac' + 'me' 的内部说明`], ['acme'])).toEqual([[], [2]])
    expect(leakLines([PRODUCT_BOT_GUIDE, CHECKER_GUIDE], ['acme', '示例公司'])).toEqual([[], []])
  })

  it.skipIf(!leak || REAL_WORDS.length === 0)('下发给 bot 的指引里没有公司词（词表来自本机，读不到就跳过；失败只报行号，不显示词）', () => {
    expect(leakLines([PRODUCT_BOT_GUIDE, CHECKER_GUIDE], REAL_WORDS)).toEqual([[], []])
  })

  it('#5 external 接入的产品 bot 记不了「不改」：指引里写明请指示人在后台自己记', () => {
    for (const w of ['external', 'req_gate_waive', '请指示人自己在后台记「不改」']) expect(PRODUCT_BOT_GUIDE).toContain(w)
  })

  it('#7 检查员指引里的工具说法统一：四个工具，含 req_gate_guide；不再说「只用上面三个工具」', () => {
    expect(CHECKER_GUIDE).toContain('只用这四个工具')
    for (const t of ['handoff_get', 'req_check_get', 'req_check_submit', 'req_gate_guide']) expect(CHECKER_GUIDE).toContain(t)
    expect(CHECKER_GUIDE).not.toContain('只用上面三个工具')
  })

  it('#7 产品 bot 指引写明 too_many_problems 怎么消掉', () => {
    for (const w of ['too_many_problems', '自己消失', '重新检查']) expect(PRODUCT_BOT_GUIDE).toContain(w)
  })
})
