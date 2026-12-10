import { describe, expect, it } from 'vitest'
import { HIDDEN, PROMPT_MAX_CHARS, redact, tidyPrompt } from '../src/prompt-redact.ts'

// 下面所有的号码、密钥都是编出来的示例（不对应任何真人 / 真账号）。
describe('redact：密钥和令牌', () => {
  it.each([
    ['sk 开头的 API Key', '我的 key 是 sk-proj-AbCdEf0123456789AbCdEf0123456789 帮我测一下'],
    ['母舰 / DS Bot 令牌', '令牌 dsb_live_9f8e7d6c5b4a39281706f5e4d3c2b1a0 别外传'],
    ['GitHub 令牌', '用 ghp_abcdefghijklmnopqrstuvwxyz0123456789 去拉代码'],
    ['GitHub 细粒度令牌', 'github_pat_11ABCDEFG0123456789_abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJ'],
    ['AWS Access Key', '访问 AKIAIOSFODNN7EXAMPLE 这个账号'],
    ['Slack 令牌', ['xox', 'b-123456789012-123456789012-abcdefghijklmnopqrstuvwx'].join('')],
    ['Bearer 头', '请求头 Authorization: Bearer abcdef0123456789.token-value 报 401'],
    ['JWT', '返回 eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTYifQ.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c 对吗']
  ])('%s', (_name, input) => {
    const out = redact(input)
    expect(out).toContain(HIDDEN)
    expect(out).not.toMatch(/sk-proj|dsb_live_9f|ghp_abc|github_pat_11|AKIAIOSFODNN7|xoxb-1234|abcdef0123456789\.token|eyJhbGci|SflKxw/)
  })

  it('「密码 / token / secret = 值」只藏值，保留说明文字', () => {
    expect(redact('数据库 password=Hunter2!x 连不上')).toBe(`数据库 password=${HIDDEN} 连不上`)
    expect(redact('api_key: abc123XYZ 放在配置里')).toBe(`api_key: ${HIDDEN} 放在配置里`)
    expect(redact('密码：Zz9#kLm2 是临时的')).toBe(`密码：${HIDDEN} 是临时的`)
    expect(redact('client_secret = "s3cr3t-value-123"')).toBe(`client_secret = ${HIDDEN}`)
  })

  it('网址里的账号密码', () => {
    const out = redact('连 postgres://admin:P4ssw0rd@db.example.com:5432/app')
    expect(out).not.toContain('P4ssw0rd')
    expect(out).toContain('db.example.com')
  })

  it('私钥块整段藏掉', () => {
    const out = redact('钥匙：\n-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA0123\nabcdef\n-----END RSA PRIVATE KEY-----\n怎么用')
    expect(out).not.toContain('MIIEow')
    expect(out).toContain('怎么用')
  })

  it('又长又像密钥的串（32 位以上、字母和数字混合）', () => {
    expect(redact('hash 是 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08 对不上')).toContain(HIDDEN)
    expect(redact('值 Zm9vYmFyMTIzNDU2Nzg5MGFiY2RlZmdoaWprbG1ub3BxcnN0dQ== 是 base64')).toContain(HIDDEN)
  })

  it('普通文字、短编号、代码标识符不误伤', () => {
    const text = '请把 CHANGELOG.md 里 0.4.3 的条目改一下，函数名叫 pushPersonalMemoryToMothership，订单 12345 也看一下'
    expect(redact(text)).toBe(text)
  })
})

describe('redact：身份证号、手机号、银行卡号', () => {
  it('18 位身份证号（含 X 结尾）', () => {
    expect(redact('客户身份证 11010519491231002X 请核对')).toBe(`客户身份证 ${HIDDEN} 请核对`)
    expect(redact('身份证：440524188001010014，男')).toBe(`身份证：${HIDDEN}，男`)
  })

  it('15 位旧身份证号', () => {
    expect(redact('旧证 110105491231002 作废')).toBe(`旧证 ${HIDDEN} 作废`)
  })

  it('大陆手机号：连写、带 +86、带空格 / 连字符', () => {
    expect(redact('电话 13812345678 回拨')).toBe(`电话 ${HIDDEN} 回拨`)
    expect(redact('+86 13912345678')).toBe(HIDDEN)
    expect(redact('手机 138-1234-5678 / 139 1234 5678')).toBe(`手机 ${HIDDEN} / ${HIDDEN}`)
    expect(redact('(+86)15012345678')).not.toContain('15012345678')
  })

  it('美国电话和社保号（带分隔符的）', () => {
    expect(redact('call (415) 555-2671 now')).toBe(`call ${HIDDEN} now`)
    expect(redact('+1 415-555-2671')).toBe(HIDDEN)
    expect(redact('SSN 123-45-6789')).toBe(`SSN ${HIDDEN}`)
  })

  it('银行卡号：16～19 位，连写或每 4 位一空格 / 连字符', () => {
    expect(redact('卡号 6222021234567890123 到账')).toBe(`卡号 ${HIDDEN} 到账`)
    expect(redact('卡 6222 0212 3456 7890 转账')).toBe(`卡 ${HIDDEN} 转账`)
    expect(redact('4111-1111-1111-1111')).toBe(HIDDEN)
  })

  it('一句话里多个信息都藏掉，其余文字不动', () => {
    const out = redact('客户张三，身份证 110105194912310021，手机 13812345678，卡号 6222021234567890123，帮我写回访记录')
    expect(out).toBe(`客户张三，身份证 ${HIDDEN}，手机 ${HIDDEN}，卡号 ${HIDDEN}，帮我写回访记录`)
  })

  it('比号码长的数字串不被切出一段（边界）', () => {
    // 20 位数字：不是手机号、身份证；因为长度超过银行卡也不当银行卡，但是整串都不能露出手机号形态
    const out = redact('流水号 99913812345678123456')
    expect(out).not.toMatch(/13812345678/)
  })

  it('普通数字（日期、金额、版本、毫秒时间戳）不误伤', () => {
    const text = '2026-12-04 的 3 个任务，金额 1280.50 元，版本 0.4.3，耗时 1796035459 秒，端口 17830'
    expect(redact(text)).toBe(text)
  })
})

describe('redact 的性质', () => {
  it('幂等：再处理一遍不变', () => {
    const once = redact('手机 13812345678 key sk-abcdefghijklmnopqrstuvwxyz012345 卡 6222021234567890123')
    expect(redact(once)).toBe(once)
  })

  it('空串和没有敏感内容的串原样返回', () => {
    expect(redact('')).toBe('')
    expect(redact('帮我看看这个周的计划')).toBe('帮我看看这个周的计划')
  })
})

describe('tidyPrompt：脱敏后截断到 2000 字', () => {
  it('超过 2000 字截断，总长不超过 2000，结尾标明被截', () => {
    const out = tidyPrompt('字'.repeat(5000))
    expect([...out]).toHaveLength(PROMPT_MAX_CHARS)
    expect(out.endsWith('…')).toBe(true)
  })

  it('刚好 2000 字不动', () => {
    const text = '字'.repeat(PROMPT_MAX_CHARS)
    expect(tidyPrompt(text)).toBe(text)
  })

  it('先脱敏再截断：横跨截断边界的令牌不会留下半截', () => {
    const text = `${'a '.repeat(998)}sk-proj-AbCdEf0123456789AbCdEf0123456789 尾巴`
    const out = tidyPrompt(text)
    expect(out).not.toMatch(/sk-proj|AbCdEf0/)
  })

  it('不把一个 emoji 从中间截断', () => {
    const out = tidyPrompt('😀'.repeat(3000))
    expect([...out]).toHaveLength(PROMPT_MAX_CHARS)
    expect(out).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/)
  })

  it('首尾空白去掉；全是空白 = 空串', () => {
    expect(tidyPrompt('  你好 \n')).toBe('你好')
    expect(tidyPrompt('   \n ')).toBe('')
  })
})
