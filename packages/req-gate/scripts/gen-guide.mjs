// 从 bot-base 里的两份说明生成 src/guide-text.ts（母舰把它下发给 bot：MCP 说明 + req_gate_guide 工具 + 检查交接）。
// 用法：node scripts/gen-guide.mjs           写入
//       node scripts/gen-guide.mjs --check   只检查有没有和说明文件对上（包的测试也会查）
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const product = readFileSync(join(root, 'bot-base', 'product-requirement-skill', 'SKILL.md'), 'utf8').replace(/^---\n[\s\S]*?\n---\n/u, '').replace(/^\s*# [^\n]*\n/u, '').replace(/^\s*> [^\n]*\n/u, '').trim()
const checkerMd = readFileSync(join(root, 'bot-base', 'req-checker.md'), 'utf8')
const checker = /<!-- guide:start -->\n([\s\S]*?)<!-- guide:end -->/u.exec(checkerMd)?.[1]?.trim()
if (!checker) throw new Error('req-checker.md 里没有 guide:start / guide:end 标记')
const out = `// 本文件由 scripts/gen-guide.mjs 从 bot-base 里的说明生成，不要直接改（改 bot-base 里的文件，再运行 \`pnpm gen:guide\`）。
/** 产品 bot（写需求的）的完整指引。 */
export const PRODUCT_BOT_GUIDE = ${JSON.stringify(product)}

/** 需求检查员的做事步骤和铁规则。 */
export const CHECKER_GUIDE = ${JSON.stringify(checker)}
`
const target = join(root, 'src', 'guide-text.ts')
if (process.argv.includes('--check')) {
  let cur = ''
  try {
    cur = readFileSync(target, 'utf8')
  } catch {
    // 没生成过
  }
  if (cur !== out) {
    console.error('src/guide-text.ts 和 bot-base 里的说明没对上，请运行 pnpm gen:guide')
    process.exit(1)
  }
  console.log('guide-text.ts 已对上')
} else {
  writeFileSync(target, out)
  console.log('已生成 src/guide-text.ts')
}
