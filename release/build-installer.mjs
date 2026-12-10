#!/usr/bin/env node
// 构建「离线安装包 zip」：两个 DSH 插件的 .tgz + install.sh + INSTALL.md + SHA256SUMS。
// 另外把两个编程助手客户端（claude-code-mothership、codex-mothership）各打一个 .tgz，放在输出目录里、不进 zip（它们不是 DSH 插件，装法不同），一起附到 Release。
//   node release/build-installer.mjs [--out <目录>] [--mothership-url <地址>]      默认输出到 release/dist/
//   --mothership-url：把母舰地址预置进成员插件包（写进 tgz 里的 preset.json），「接入母舰」页面默认用它、成员不用填。开源仓库里不写死任何地址，打包时才给。
// 版本号取两个插件的 package.json（必须一致）。zip 和里面的 .tgz 都放进输出目录，发版时一起附到 GitHub Release。
import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, chmodSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join, resolve } from 'node:path'
import { assertNoDenyFiles } from './deny-files-check.mjs'
import { addFileToTgz, inspectTgz } from './tgz.mjs'

const ROOT = resolve(import.meta.dirname, '..')
const PLUGINS = ['dsh-plugin-mothership', 'dsh-plugin-mothership-admin']
const CLIENTS = ['claude-code-mothership', 'codex-mothership']
// relay-bots（接力链路的服务 bot）：编译好 lib/ 后打成 .tgz，装到服务器用 packages/relay-bots/deploy/relay-upgrade.sh（不进 zip）
const RELAY = 'relay-bots'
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

// 发版前先扫敏感词（公司信息绝对不能进开源仓库）：扫当前 HEAD 的全部文件；词表缺失默认按失败处理（--allow-missing-deny-words 才放行，仍然警告）
{
  const check = spawnSync('node', [join(ROOT, 'scripts', 'deny-words-check.mjs'), '--root', ROOT, ...(args.includes('--allow-missing-deny-words') ? ['--allow-missing'] : [])], { stdio: 'inherit' })
  if (check.status !== 0) throw new Error('敏感词检查没通过（见上面的输出）：先清掉再打包')
}

const versions = [...PLUGINS, ...CLIENTS, RELAY].map(n => JSON.parse(readFileSync(join(ROOT, 'packages', n, 'package.json'), 'utf8')).version)
if (new Set(versions).size !== 1) throw new Error(`两个插件、两个客户端和 relay-bots 的版本号要一致，现在是 ${versions.join(' / ')}`)
const version = versions[0]

rmSync(out, { recursive: true, force: true })
const stage = join(out, `mothership-plugins-${version}`)
mkdirSync(stage, { recursive: true })

for (const n of PLUGINS) {
  execFileSync('pnpm', ['pack', '--pack-destination', stage], { cwd: join(ROOT, 'packages', n), stdio: 'inherit', env: { ...process.env, COPYFILE_DISABLE: '1' } })
}
if (preset) {
  // 只给成员插件：把 preset.json 加进 tgz 的 package/ 里。纯 Node 改（release/tgz.mjs），不经系统 tar：
  // macOS 的 bsdtar 会把 com.apple.provenance 打成 AppleDouble「._*」条目和 xattr pax 头，装出来就有 `._en.json`，DSH 的插件元数据检查会报错。
  const tgzFile = join(stage, readdirSync(stage).find(f => /^dsh-plugin-mothership-\d.*\.tgz$/.test(f)))
  addFileToTgz(tgzFile, 'package/preset.json', `${JSON.stringify({ mothershipUrl: preset }, null, 2)}\n`)
  console.log(`已把母舰地址预置进成员插件包：${preset}`)
}
// 每个 .tgz 都检查（公开包也一样）：有 AppleDouble 条目或 xattr 就直接失败
for (const f of readdirSync(stage).filter(f => f.endsWith('.tgz'))) {
  const { problems } = inspectTgz(join(stage, f))
  if (problems.length > 0) throw new Error(`${f} 里有 macOS 附加属性，装出来会有 ._* 文件、DSH 会报插件元数据错误：\n  ${problems.slice(0, 8).join('\n  ')}${problems.length > 8 ? `\n  …共 ${problems.length} 处` : ''}`)
}
copyFileSync(join(ROOT, 'release', 'install.sh'), join(stage, 'install.sh'))
chmodSync(join(stage, 'install.sh'), 0o755)
copyFileSync(join(ROOT, 'release', 'INSTALL.md'), join(stage, 'INSTALL.md'))

const sha = file => createHash('sha256').update(readFileSync(file)).digest('hex')
const tgz = readdirSync(stage).filter(f => f.endsWith('.tgz')).sort()
if (tgz.length !== PLUGINS.length) throw new Error(`应该有 ${PLUGINS.length} 个 .tgz，实际 ${tgz.length}`)
writeFileSync(join(stage, 'SHA256SUMS'), tgz.map(f => `${sha(join(stage, f))}  ${f}`).join('\n') + '\n')

const zip = join(out, `mothership-plugins-${version}.zip`)
// -X：不存文件的附加属性；COPYFILE_DISABLE：macOS 不另外生成 AppleDouble
execFileSync('zip', ['-r', '-q', '-X', zip, `mothership-plugins-${version}`], { cwd: out, env: { ...process.env, COPYFILE_DISABLE: '1' } })
const zipList = execFileSync('unzip', ['-Z1', zip], { encoding: 'utf8' }).split('\n')
if (zipList.some(n => n.includes('__MACOSX') || n.split('/').at(-1).startsWith('._'))) throw new Error('zip 里有 macOS 的 AppleDouble 条目（__MACOSX 或 ._*）')
for (const f of tgz) copyFileSync(join(stage, f), join(out, f)) // 单独的 .tgz 也一起附到 Release
rmSync(stage, { recursive: true, force: true })

// 两个客户端：打成 .tgz（codex 的 prepack 会先重新打包单文件），同样检查有没有 macOS 附加属性；不进 zip
const clientTgz = []
for (const n of CLIENTS) {
  execFileSync('pnpm', ['pack', '--pack-destination', out], { cwd: join(ROOT, 'packages', n), stdio: 'inherit', env: { ...process.env, COPYFILE_DISABLE: '1' } })
}
for (const f of readdirSync(out).filter(f => CLIENTS.some(n => f.startsWith(`${n}-`)) && f.endsWith('.tgz')).sort()) {
  const { problems } = inspectTgz(join(out, f))
  if (problems.length > 0) throw new Error(`${f} 里有 macOS 附加属性：\n  ${problems.slice(0, 8).join('\n  ')}`)
  clientTgz.push(f)
}
// relay-bots：先编译（lib/ 不进仓库），再打包；同样检查 macOS 附加属性
execFileSync('pnpm', ['build'], { cwd: join(ROOT, 'packages', RELAY), stdio: 'inherit' })
execFileSync('pnpm', ['pack', '--pack-destination', out], { cwd: join(ROOT, 'packages', RELAY), stdio: 'inherit', env: { ...process.env, COPYFILE_DISABLE: '1' } })
const relayTgz = `relay-bots-${version}.tgz`
{
  const { problems } = inspectTgz(join(out, relayTgz))
  if (problems.length > 0) throw new Error(`${relayTgz} 里有 macOS 附加属性：\n  ${problems.slice(0, 8).join('\n  ')}`)
  const names = execFileSync('tar', ['-tzf', join(out, relayTgz)], { encoding: 'utf8' }).split('\n')
  for (const need of ['package/bin/relay-bot', 'package/lib/cli.js', 'package/deploy/relay-upgrade.sh', 'package/deploy/relay-gate-check.sh', 'package/deploy/relay-guard.sh', 'package/deploy/systemd/relay-merge.service']) if (!names.includes(need)) throw new Error(`${relayTgz} 里缺 ${need}`)
}
clientTgz.push(relayTgz)
if (clientTgz.length !== CLIENTS.length + 1) throw new Error(`应该有 ${CLIENTS.length} 个客户端 .tgz 加 relay-bots 的 .tgz，实际 ${clientTgz.length}`)
// 包里不能有任何叫 deny-words* 的文件（敏感词表只留在本机）：每个 tgz 和 zip 都查
for (const f of readdirSync(out).filter(f => f.endsWith('.tgz') || f.endsWith('.zip'))) assertNoDenyFiles(join(out, f))
writeFileSync(join(out, 'SHA256SUMS'), [...tgz, ...clientTgz].map(f => `${sha(join(out, f))}  ${f}`).concat(`${sha(zip)}  mothership-plugins-${version}.zip`).join('\n') + '\n')
console.log(`已生成 ${zip}\n同目录还有：${[...tgz, ...clientTgz].join('、')}、SHA256SUMS`)
