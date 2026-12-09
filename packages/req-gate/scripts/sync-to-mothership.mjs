// 把 req-gate 的源码同步成母舰里的一份拷贝（母舰的 Docker 构建只看自己的目录，没法引用兄弟包）。
// 用法：node scripts/sync-to-mothership.mjs          写入拷贝
//       node scripts/sync-to-mothership.mjs --check  只检查拷贝有没有和源码对上（母舰的测试也会查）
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const src = join(here, '..', 'src')
const dest = join(here, '..', '..', 'bot-mothership', 'src', 'vendor', 'req-gate')
const HEADER = '// 本文件由 packages/req-gate/src 同步而来（在 packages/req-gate 里运行 `pnpm sync`），不要直接改这里。\n'

const files = readdirSync(src).filter(n => n.endsWith('.ts')).sort()
const wanted = new Map(files.map(n => [n, HEADER + readFileSync(join(src, n), 'utf8')]))

if (process.argv.includes('--check')) {
  let existing = []
  try {
    existing = readdirSync(dest).filter(n => n.endsWith('.ts')).sort()
  } catch {
    // 目录不存在 = 没同步过
  }
  const problems = []
  for (const [name, text] of wanted) {
    let got
    try {
      got = readFileSync(join(dest, name), 'utf8')
    } catch {
      got = undefined
    }
    if (got !== text) problems.push(`${name}：${got === undefined ? '缺' : '和源码不一致'}`)
  }
  for (const name of existing) if (!wanted.has(name)) problems.push(`${name}：源码里已经没有了`)
  if (problems.length) {
    console.error(`母舰里的 req-gate 拷贝没有同步：\n  ${problems.join('\n  ')}\n运行 pnpm sync（在 packages/req-gate 里）。`)
    process.exit(1)
  }
  console.log(`req-gate 拷贝已同步（${files.length} 个文件）`)
} else {
  rmSync(dest, { recursive: true, force: true })
  mkdirSync(dest, { recursive: true })
  for (const [name, text] of wanted) writeFileSync(join(dest, name), text)
  console.log(`已同步 ${files.length} 个文件到 ${dest}`)
}
