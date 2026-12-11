// 交付卡的防泄漏公开检查（只用假数据）和两个包共用文件的一致性。扫描脚本本身的测试在 leak-check.spec.ts。
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { PROTECTED_BRANCHES, looksLikeProd } from '../src/delivery-card.ts'
import { looksLikeProd as relayLooksLikeProd } from '../../relay-bots/src/roles/deploy.ts'

const ROOT = join(import.meta.dirname, '..', '..', '..')

describe('母本和 relay-bots 的拷贝一致', () => {
  it('src/delivery-card.ts 和 relay-bots/src/vendor/delivery-card.ts 逐字相同', () => {
    expect(readFileSync(join(ROOT, 'packages/relay-bots/src/vendor/delivery-card.ts'), 'utf8')).toBe(readFileSync(join(import.meta.dirname, '..', 'src', 'delivery-card.ts'), 'utf8'))
  })
  it('正式分支清单和 relay-bots 合并 bot 用的一样；looksLikeProd 写法一样', () => {
    const githost = readFileSync(join(ROOT, 'packages/relay-bots/src/adapters/githost.ts'), 'utf8')
    const list = /DEFAULT_PROTECTED_BRANCHES = (\[[^\]]*\])/.exec(githost)![1]!
    expect(JSON.parse(list.replace(/'/g, '"'))).toEqual([...PROTECTED_BRANCHES])
    for (const n of ['prod', 'production', 'prod-1', 'a-prod', 'a.production.b', 'live', 'online-x', 'release', 'main', 'master', 'test', 'acme-test', 'product', 'producer', 'staging']) expect(looksLikeProd(n)).toBe(relayLooksLikeProd(n))
  })
})

describe('防泄漏：交付卡相关文件里只用假数据（公开检查，不需要知道真实值）', () => {
  /** 本分支改过的文件（和 origin/main 比；拿不到 origin/main 就只用下面的固定清单）。 */
  const changed = (() => {
    try {
      return execFileSync('git', ['-C', ROOT, 'diff', '--name-only', '--diff-filter=AMR', 'origin/main...HEAD'], { encoding: 'utf8' }).split('\n').filter(f => f && !/\.(png|jpe?g|webp|gif|ico|tgz|zip|lock|yaml)$/.test(f) && !/\/(dist|lib)\//.test(f)) // dist/、lib/ 是从源码生成的（里面还打包了第三方库），扫源码就够了
    } catch {
      return []
    }
  })()
  const FIXED = [
    'docs/plans/delivery-card.md',
    'packages/bot-mothership/src/delivery-card.ts',
    'packages/bot-mothership/src/delivery-cards.ts',
    'packages/bot-mothership/src/delivery-card-guide.ts',
    'packages/bot-mothership/tests/delivery-cards.spec.ts',
    'packages/bot-mothership/admin-ui/public/js/views/delivery-cards.js',
    'packages/bot-mothership/admin-ui/tests/delivery-cards.spec.mjs',
    'packages/bot-mothership/admin-ui/dev/fake-admin.mjs',
    'packages/bot-mothership/admin-ui/API.md',
    'packages/relay-bots/src/cards.ts',
    'packages/relay-bots/src/card-checks.ts',
    'packages/relay-bots/src/card-export.ts',
    'packages/relay-bots/tests/cards.spec.ts',
    'packages/relay-bots/README.md',
    'packages/bot-mothership/docs/delivery-card.zh.md'
  ]
  const FILES = [...new Set([...FIXED, ...changed])].sort()
  /** 失败信息里不打印完整的值（CI 日志也算公开）。 */
  const mask = (v: string) => `${v.slice(0, 2)}…（${[...v].length} 个字符）`
  const FAKE_IDS = new Set(['123456', '123457', '123458', '777', '1001', '2001', '4242', 'org123', 'org-x', '<云效组织 ID>'])
  /** 允许的主机：保留的示例域名（RFC 2606）、本机、云效公开的产品域名（不是公司的）。 */
const OK_HOST = /(^|\.)(example(\.(com|org|net))?|invalid|localhost|test)$|^127\.0\.0\.1$|^(x|fake)$|^(10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+)$|^::1$|^(codeup\.aliyun\.com|flow\.aliyun\.com|openapi-rdc\.aliyuncs\.com|www\.w3\.org|mothership|(gist\.)?github\.com|raw\.githubusercontent\.com|img\.shields\.io|json-schema\.org|tools\.ietf\.org|(registry|cdn)\.npmmirror\.com|your-mothership)$|^\$\{[A-Za-z]+\}$/

  it.each(FILES)('%s', file => {
    let text: string
    text = readFileSync(join(ROOT, file), 'utf8') // 读不到就失败：文件改名后这条检查不能悄悄失效
    const problems: string[] = []
    for (const m of text.matchAll(/(pipelineId|repositoryId|projectId|organizationId|ackPipelineId)["']?\s*[:=]\s*["']?([A-Za-z0-9<>_ -]{1,40})["']?/g)) {
      const v = m[2]!.trim()
      if (/^[0-9]+$/.test(v) || /^[a-f0-9]{24}$/i.test(v)) if (!FAKE_IDS.has(v)) problems.push(`${m[1]} = ${mask(v)}`)
    }
    for (const m of text.matchAll(/\b[a-f0-9]{24}\b/gi)) if (!/^(.)\1+$/.test(m[0])) problems.push(`24 位十六进制：${mask(m[0])}`)
    for (const m of text.matchAll(/https?:\/\/[^\s"'`)<>，。（）、；…}]+/g)) {
      const raw = m[0].replace(/^https?:\/\//, '').split(/[:/]/)[0]!
      if (/\$\{/.test(raw) || /^[\u4e00-\u9fff]+$/.test(raw) || /^\\u/.test(raw)) continue // 模板（${…}）和中文占位（「你们的母舰地址」）
      let host: string
      try {
        host = new URL(m[0]).hostname.replace(/^\[|\]$/g, '')
      } catch {
        host = m[0].replace(/^https?:\/\//, '').split(/[:/]/)[0]!
      }
      if (!OK_HOST.test(host) && !/^(100\.100\.100\.200|169\.254\.\d+\.\d+|192\.0\.2\.\d+|(0:){5}ffff:.*|::ffff:.*)$/i.test(host)) problems.push(`网址主机 ${mask(host)}`)
    }
    for (const m of text.matchAll(/\bgit@([A-Za-z0-9.-]+):/g)) if (!OK_HOST.test(m[1]!)) problems.push(`git 地址主机 ${mask(m[1]!)}`)
    expect(problems, `${file} 里出现了不像假数据的值`).toEqual([])
  })
})
