#!/usr/bin/env node
// 构建「离线安装包 zip」：两个插件的 .tgz + install.sh + INSTALL.md + SHA256SUMS。
//   node release/build-installer.mjs [--out <目录>] [--mothership-url <地址>]      默认输出到 release/dist/
//   --mothership-url：把母舰地址预置进成员插件包（写进 tgz 里的 preset.json），「接入母舰」页面默认用它、成员不用填。开源仓库里不写死任何地址，打包时才给。
// 版本号取两个插件的 package.json（必须一致）。zip 和里面的 .tgz 都放进输出目录，发版时一起附到 GitHub Release。
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, chmodSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { join, resolve } from 'node:path'

const ROOT = resolve(import.meta.dirname, '..')
const PLUGINS = ['dsh-plugin-mothership', 'dsh-plugin-mothership-admin']
const args = process.argv.slice(2)
const out = resolve(args.includes('--out') ? args[args.indexOf('--out') + 1] : join(ROOT, 'release', 'dist'))

/** 预置的母舰地址：http(s)，不带账号密码、查询和锚点，去掉末尾斜杠。 */
function cleanUrl(v) {
  try {
    const u = new URL(String(v).trim())
    if ((u.protocol !== 'http:' && u.protocol !== 'https:') || u.username || u.password || u.search || u.hash) return undefined
    return `${u.origin}${u.pathname}`.replace(/\/+$/, '')
  } catch {
    return undefined
  }
}
let preset
if (args.includes('--mothership-url')) {
  preset = cleanUrl(args[args.indexOf('--mothership-url') + 1])
  if (!preset) throw new Error('--mothership-url 要写成 http(s)://…（不带账号密码、查询和锚点）')
}

const versions = PLUGINS.map(n => JSON.parse(readFileSync(join(ROOT, 'packages', n, 'package.json'), 'utf8')).version)
if (new Set(versions).size !== 1) throw new Error(`两个插件的版本号要一致，现在是 ${versions.join(' / ')}`)
const version = versions[0]

rmSync(out, { recursive: true, force: true })
const stage = join(out, `mothership-plugins-${version}`)
mkdirSync(stage, { recursive: true })

for (const n of PLUGINS) {
  execFileSync('pnpm', ['pack', '--pack-destination', stage], { cwd: join(ROOT, 'packages', n), stdio: 'inherit' })
}
if (preset) {
  // 只给成员插件：把 preset.json 放进 tgz 的 package/ 里（解开、加一个文件、再打回去）
  const tgzFile = join(stage, readdirSync(stage).find(f => /^dsh-plugin-mothership-\d.*\.tgz$/.test(f)))
  const tmp = mkdtempSync(join(tmpdir(), 'preset-'))
  try {
    execFileSync('tar', ['-xzf', tgzFile, '-C', tmp])
    writeFileSync(join(tmp, 'package', 'preset.json'), `${JSON.stringify({ mothershipUrl: preset }, null, 2)}\n`)
    execFileSync('tar', ['-czf', tgzFile, '-C', tmp, 'package'])
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
  console.log(`已把母舰地址预置进成员插件包：${preset}`)
}
copyFileSync(join(ROOT, 'release', 'install.sh'), join(stage, 'install.sh'))
chmodSync(join(stage, 'install.sh'), 0o755)
copyFileSync(join(ROOT, 'release', 'INSTALL.md'), join(stage, 'INSTALL.md'))

const sha = file => createHash('sha256').update(readFileSync(file)).digest('hex')
const tgz = readdirSync(stage).filter(f => f.endsWith('.tgz')).sort()
if (tgz.length !== PLUGINS.length) throw new Error(`应该有 ${PLUGINS.length} 个 .tgz，实际 ${tgz.length}`)
writeFileSync(join(stage, 'SHA256SUMS'), tgz.map(f => `${sha(join(stage, f))}  ${f}`).join('\n') + '\n')

const zip = join(out, `mothership-plugins-${version}.zip`)
execFileSync('zip', ['-r', '-q', zip, `mothership-plugins-${version}`], { cwd: out })
for (const f of tgz) copyFileSync(join(stage, f), join(out, f)) // 单独的 .tgz 也一起附到 Release
writeFileSync(join(out, 'SHA256SUMS'), [...tgz.map(f => `${sha(join(stage, f))}  ${f}`), `${sha(zip)}  mothership-plugins-${version}.zip`].join('\n') + '\n')
rmSync(stage, { recursive: true, force: true })
console.log(`已生成 ${zip}\n同目录还有：${tgz.join('、')}、SHA256SUMS`)
