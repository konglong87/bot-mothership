#!/usr/bin/env node
// 构建「离线安装包 zip」：两个插件的 .tgz + install.sh + INSTALL.md + SHA256SUMS。
//   node release/build-installer.mjs [--out <目录>]      默认输出到 release/dist/
// 版本号取两个插件的 package.json（必须一致）。zip 和里面的 .tgz 都放进输出目录，发版时一起附到 GitHub Release。
import { execFileSync } from 'node:child_process'
import { copyFileSync, createReadStream, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, chmodSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join, resolve } from 'node:path'

const ROOT = resolve(import.meta.dirname, '..')
const PLUGINS = ['dsh-plugin-mothership', 'dsh-plugin-mothership-admin']
const args = process.argv.slice(2)
const out = resolve(args.includes('--out') ? args[args.indexOf('--out') + 1] : join(ROOT, 'release', 'dist'))

const versions = PLUGINS.map(n => JSON.parse(readFileSync(join(ROOT, 'packages', n, 'package.json'), 'utf8')).version)
if (new Set(versions).size !== 1) throw new Error(`两个插件的版本号要一致，现在是 ${versions.join(' / ')}`)
const version = versions[0]

rmSync(out, { recursive: true, force: true })
const stage = join(out, `mothership-plugins-${version}`)
mkdirSync(stage, { recursive: true })

for (const n of PLUGINS) {
  execFileSync('pnpm', ['pack', '--pack-destination', stage], { cwd: join(ROOT, 'packages', n), stdio: 'inherit' })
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
