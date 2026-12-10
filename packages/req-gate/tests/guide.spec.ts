import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CHECKER_GUIDE, PRODUCT_BOT_GUIDE } from '../src/index.ts'

// 公司内部的词（运行时拼出来，免得词表本身出现在仓库里）
const COMPANY_WORDS = ['hu' + 'yu', '患' + '者', '许' + '愿', 'auto' + '-fix', '钉' + '钉']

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

  it('不带公司专用词', () => {
    for (const text of [PRODUCT_BOT_GUIDE, CHECKER_GUIDE]) expect(text).not.toMatch(new RegExp(COMPANY_WORDS.join('|'), 'iu'))
  })
})
