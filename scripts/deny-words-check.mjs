#!/usr/bin/env node
// 推送前 / 发版前的敏感词检查：公司信息绝对不能进开源仓库。
//
//   node scripts/deny-words-check.mjs [--range <基点>..<终点>]... [--tree <提交，默认 HEAD>] [--no-tree] [--root <仓库目录>]
//                                     [--words-file <词表>] [--allow-missing] [--pre-push]
//
// 扫两样：① 每个 --range 里「新增的行」和提交说明；② --tree 那个提交里的全部文件（内容和路径）。
// 不区分大小写；拆开拼写（去掉空白、引号、加号后连写）也扫。--pre-push：从标准输入读 pre-push 钩子给的引用，
// 每个要推送的引用扫「远端已有的提交 .. 要推的提交」的新增行，以及要推的提交的全部文件。
//
// 词表：默认 ~/.config/bot-mothership/deny-words.txt（本机文件，每行一个词，不进仓库；环境变量 BOT_MOTHERSHIP_DENY_WORDS_FILE 或 --words-file 可换）。
// 这个脚本只读它。输出只有「文件:行号 第 N 个词」，绝不打印词的原文，也不打印命中的那一行。
//
// 退出码：0 干净；1 有命中；3 词表不存在或是空的（没法检查：默认当失败，加 --allow-missing 才放行，仍然大声警告）。
import { execFileSync, spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { DEFAULT_WORDS_FILE, collapse, loadWords, matchWords } from './deny-words.mjs'

const argv = process.argv.slice(2)
const flag = n => argv.includes(n)
const values = n => argv.flatMap((a, i) => (a === n ? [argv[i + 1]] : []))
const root = resolve(values('--root')[0] ?? process.cwd())
const wordsFile = values('--words-file').at(-1) ?? process.env.BOT_MOTHERSHIP_DENY_WORDS_FILE ?? DEFAULT_WORDS_FILE
const ZERO = /^0+$/u

// git 的本地环境变量（GIT_DIR 等）会让子 git 去操作别的仓库：钩子里继承了它们出过事故，这里一律清掉，用 -C 指定目录
const cleanEnv = () => {
  const env = { ...process.env }
  for (const k of Object.keys(env)) if (/^GIT_(DIR|WORK_TREE|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|PREFIX|COMMON_DIR|NAMESPACE|CEILING_DIRECTORIES|QUARANTINE_PATH)$/u.test(k)) delete env[k]
  return env
}
const git = (args, input) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', env: cleanEnv(), maxBuffer: 1 << 28, ...(input !== undefined ? { input } : {}) })

const { words, missing, empty } = loadWords(wordsFile)
if (missing || empty) {
  console.error(`⚠️  敏感词表${missing ? '不存在' : '是空的'}：没法检查！（路径 ${wordsFile}）`)
  console.error('   把词表放到这个位置（每行一个词，只留在本机，不要上传）。词表缺失时默认按失败处理；明知后果可以加 --allow-missing。')
  if (!flag('--allow-missing')) process.exit(3)
  console.error('   已加 --allow-missing：这次没有检查，请确认没有公司信息。')
  process.exit(0)
}
const collapsed = words.map(collapse)
const hits = [] // { where: 'path:line', indexes: [..] }
const note = (where, line) => {
  const idx = matchWords(line, words, collapsed)
  if (idx.length) hits.push({ where, idx })
}
/** 路径本身含词时不能把路径打印出来：换成占位。 */
const safePath = path => (matchWords(path, words, collapsed).length ? '<路径含敏感词>' : path)

function isBinary(buf) {
  return buf.subarray(0, 8000).includes(0)
}

/** 一个提交里的全部文件（HEAD 的全部文件）：路径和内容；子模块和符号链接不读内容。 */
function scanTree(rev) {
  const listing = git(['ls-tree', '-r', '-z', rev]).split('\0').filter(Boolean)
  const blobs = []
  for (const [n, entry] of listing.entries()) {
    const tab = entry.indexOf('\t')
    const [mode, type, sha] = entry.slice(0, tab).split(' ')
    const path = entry.slice(tab + 1)
    if (matchWords(path, words, collapsed).length) hits.push({ where: `路径含词（${rev} 里的第 ${n + 1} 个文件，不列路径）`, idx: matchWords(path, words, collapsed) }) // 路径里有词也算
    if (type === 'blob' && mode !== '120000') blobs.push({ sha, path })
  }
  if (!blobs.length) return
  const out = spawnSync('git', ['-C', root, 'cat-file', '--batch'], { input: blobs.map(b => b.sha).join('\n') + '\n', env: cleanEnv(), maxBuffer: 1 << 30 })
  if (out.status !== 0) throw new Error('git cat-file 失败')
  const buf = out.stdout
  let pos = 0
  for (const { path } of blobs) {
    const nl = buf.indexOf(10, pos)
    const [, , size] = buf.toString('utf8', pos, nl).split(' ')
    const start = nl + 1
    const body = buf.subarray(start, start + Number(size))
    pos = start + Number(size) + 1
    if (isBinary(body)) continue
    body.toString('utf8').split(/\r?\n/u).forEach((line, i) => note(`${safePath(path)}:${i + 1}`, line))
  }
}

/** 一段提交里新增的行（带行号）和每个提交说明。 */
function scanRange(range) {
  const diff = git(['diff', '--no-color', '--unified=0', '--no-renames', range])
  let file = ''
  let line = 0
  for (const l of diff.split('\n')) {
    if (l.startsWith('+++ ')) file = l.startsWith('+++ b/') ? l.slice(6) : ''
    else if (l.startsWith('@@')) line = Number(/\+(\d+)/u.exec(l)?.[1] ?? 0) - 1
    else if (l.startsWith('+') && file) {
      line += 1
      note(`${safePath(file)}:${line}`, l.slice(1))
    }
  }
  const log = git(['log', '--format=%h%x00%B%x01', range]).split('\x01').map(s => s.replace(/^\n/u, '')).filter(Boolean)
  for (const entry of log) {
    const [sha, msg = ''] = entry.split('\0')
    msg.split('\n').forEach((l, i) => note(`提交 ${sha}（说明第 ${i + 1} 行）`, l))
  }
}

const ranges = values('--range')
const trees = new Set([values('--tree')[0] ?? (flag('--pre-push') || flag('--no-tree') ? undefined : 'HEAD')].filter(Boolean))
if (flag('--pre-push')) {
  const stdin = readFileSync(0, 'utf8').split('\n').filter(Boolean)
  for (const l of stdin) {
    const [, localSha, , remoteSha] = l.split(' ')
    if (!localSha || ZERO.test(localSha)) continue // 删除分支
    let base = remoteSha && !ZERO.test(remoteSha) ? remoteSha : undefined
    if (!base) {
      try {
        base = git(['merge-base', localSha, 'origin/main']).trim()
      } catch {
        base = undefined // 没有 origin/main 可比：只扫全部文件，新增行没法单独算
      }
    }
    if (base) ranges.push(`${base}..${localSha}`)
    trees.add(`${localSha}^{commit}`)
  }
}
if (!ranges.length && !trees.size && !flag('--no-tree')) trees.add('HEAD')

for (const r of ranges) scanRange(r)
for (const t of trees) scanTree(t)

if (hits.length) {
  const seen = new Set()
  console.error('❌ 发现敏感词（只列位置，不列原词；第 N 个 = 词表里的第 N 个）：')
  for (const h of hits) for (const i of h.idx) {
    const key = `${h.where} ${i}`
    if (seen.has(key)) continue
    seen.add(key)
    console.error(`  ${h.where}  第 ${i} 个词`)
  }
  console.error(`共 ${seen.size} 处。先清掉再推送 / 发版。`)
  process.exit(1)
}
console.log(`敏感词检查通过（词表 ${words.length} 个词；扫了 ${ranges.length} 段新增 + ${trees.size} 个提交的全部文件）`)
