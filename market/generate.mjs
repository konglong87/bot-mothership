#!/usr/bin/env node
// 生成 / 检查 DSH 插件市场索引（format 1）：market/index.json。
//
//   node market/generate.mjs [--commit <40 位 SHA>]   把两个插件的当前版本加进索引（固定到某个提交；默认 HEAD）
//   node market/generate.mjs --check                  只检查：索引合法、每个固定的提交里确实有对应的插件包
//
// 发版流程：改版本号 → pnpm build（dsh-plugin-mothership 的 lib/ 要提交）→ 提交 → 本脚本（固定到这次提交）→ 提交索引 → 打 tag。
// 索引里每个版本固定到一个提交，所以索引文件自己的提交不是被固定的那个；已经列出的版本不会被改写。
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const ROOT = resolve(import.meta.dirname, '..')
const INDEX = join(ROOT, 'market', 'index.json')
const REPO_URL = 'https://github.com/konglong87/bot-mothership'
const PLUGINS = ['dsh-plugin-mothership', 'dsh-plugin-mothership-admin']

const git = (...args) => execFileSync('git', ['-C', ROOT, ...args], { encoding: 'utf8' }).trim()
const readJson = path => JSON.parse(readFileSync(path, 'utf8'))
const args = process.argv.slice(2)
const flag = name => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined)

/** 在 DSH 的安装里找它自带的索引校验器（和 DSH 读索引时用的是同一份规则）。 */
async function loadValidator() {
  let dir
  try {
    dir = dirname(realpathSync(execFileSync('sh', ['-c', 'command -v dsh'], { encoding: 'utf8' }).trim()))
  } catch {
    return undefined
  }
  for (let d = dir; dirname(d) !== d; d = dirname(d)) {
    const file = join(d, 'node_modules', '@deepseek-ai', 'dsh-plugin-market-index', 'lib', 'index.js')
    if (existsSync(file)) return import(pathToFileURL(file).href)
  }
  return undefined
}

function entryFor(name, commit) {
  const dir = join(ROOT, 'packages', name)
  const pkg = readJson(join(dir, 'package.json'))
  const en = readJson(join(dir, 'locale', 'en.json')).meta
  const zh = readJson(join(dir, 'locale', 'zh.json')).meta
  const icon = `data:image/svg+xml;base64,${readFileSync(join(dir, 'icon.svg')).toString('base64')}`
  return {
    name,
    title: { en: en.title, zh: zh.title },
    description: { en: en.description, zh: zh.description },
    icon,
    author: pkg.author,
    homepage: pkg.homepage,
    repository: { url: REPO_URL, directory: `packages/${name}` },
    metadata: { keywords: pkg.keywords ?? [] },
    versions: [
      {
        version: pkg.version,
        publishTimestamp: Number(git('show', '-s', '--format=%ct', commit)),
        source: { type: 'git', url: REPO_URL, commit, path: `packages/${name}` },
        engines: { dsh: pkg.engines?.dsh ?? '>=0.2.1-rc.3' }
      }
    ]
  }
}

function generate(commit) {
  const existing = existsSync(INDEX) ? readJson(INDEX) : undefined
  const plugins = PLUGINS.map(name => {
    const fresh = entryFor(name, commit)
    const old = existing?.plugins?.find(p => p.name === name)
    if (!old) return fresh
    const version = fresh.versions[0]
    const same = old.versions.find(v => v.version === version.version)
    if (same && same.source.commit !== commit) throw new Error(`${name}@${version.version} 已经固定在 ${same.source.commit}，不能改写：请先提高版本号`)
    return { ...fresh, versions: same ? old.versions : [version, ...old.versions] }
  })
  return {
    format: 1,
    title: { en: 'Mothership plugins', zh: '母舰插件' },
    description: {
      en: 'DSH plugins for bot-mothership: connect your own DS Bot to a team hub, and open the hub admin page from the sidebar.',
      zh: 'bot-mothership 的 DSH 插件：让自己的 DS Bot 接入团队中枢，以及在侧栏打开中枢的管理后台。'
    },
    metadata: {},
    plugins
  }
}

async function check(index) {
  const problems = []
  const validator = await loadValidator()
  if (validator) {
    try {
      validator.parseMarketIndex(index, `${REPO_URL}/raw/main/market/index.json`)
    } catch (error) {
      problems.push(`索引不合法：${error.path ?? ''} ${error.reason ?? error.message}`)
    }
  } else console.error('提示：没找到 DSH 自带的索引校验器（找不到 dsh 命令），跳过格式校验')
  for (const plugin of index.plugins) {
    for (const v of plugin.versions) {
      const where = `${plugin.name}@${v.version}`
      try {
        const pkg = JSON.parse(git('show', `${v.source.commit}:${v.source.path}/package.json`))
        if (pkg.name !== plugin.name) problems.push(`${where}：提交里的包名是 ${pkg.name}`)
        if (pkg.version !== v.version) problems.push(`${where}：提交里的版本是 ${pkg.version}`)
        if (plugin.name === 'dsh-plugin-mothership') git('cat-file', '-e', `${v.source.commit}:${v.source.path}/lib/index.js`) // 编译产物必须在
      } catch {
        problems.push(`${where}：在提交 ${v.source.commit} 里找不到 ${v.source.path}（或缺 lib/index.js）`)
      }
    }
  }
  return { problems, validated: !!validator }
}

if (args.includes('--check')) {
  const { problems, validated } = await check(readJson(INDEX))
  if (problems.length) {
    console.error(problems.join('\n'))
    process.exit(1)
  }
  console.log(`索引检查通过${validated ? '（含 DSH 自带的格式校验）' : ''}`)
} else {
  const commit = flag('--commit') ?? git('rev-parse', 'HEAD')
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error('--commit 要是 40 位小写十六进制')
  const index = generate(commit)
  const { problems } = await check(index)
  if (problems.length) {
    console.error(problems.join('\n'))
    process.exit(1)
  }
  writeFileSync(INDEX, `${JSON.stringify(index, null, 2)}\n`)
  console.log(`已写入 ${INDEX}（固定到 ${commit.slice(0, 7)}）`)
}
