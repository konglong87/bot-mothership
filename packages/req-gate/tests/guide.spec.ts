import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CHECKER_GUIDE, PRODUCT_BOT_GUIDE } from '../src/index.ts'
import { loadForbiddenWords } from './forbidden-words.ts'

// 公司内部的词表不进仓库：从环境变量 REQ_GATE_FORBIDDEN_WORDS 或本机文件读（见 forbidden-words.ts），读不到就跳过那条测试
const FORBIDDEN = loadForbiddenWords()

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

  it.skipIf(FORBIDDEN.length === 0)('不带公司专用词（词表来自本机）', () => {
    for (const text of [PRODUCT_BOT_GUIDE, CHECKER_GUIDE]) for (const w of FORBIDDEN) expect(text.toLowerCase()).not.toContain(w.toLowerCase())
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
