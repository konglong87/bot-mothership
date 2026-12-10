#!/usr/bin/env node
// 防泄漏扫描（方案 docs/plans/delivery-card.md §13.4 第二层）：开源仓库里不能出现公司名、内部域名、人名、真实的项目 / 仓库 / 流水线编号。
// 敏感词清单**不进仓库**，只从本机读（和需求门禁的禁用词表同一个机制）：
//   环境变量 LEAK_DENY_WORDS（逗号分隔）、文件 LEAK_DENY_WORDS_FILE（没设就看 ~/.config/bot-mothership/deny-words.txt），
//   再加上需求门禁的 REQ_GATE_FORBIDDEN_WORDS、REQ_GATE_FORBIDDEN_WORDS_FILE（没设就看 ~/.config/req-gate/forbidden-words.txt）。文件里逗号或换行分隔。
// 用法：
//   node scripts/leak-check.mjs                扫待推送的提交（origin/main..HEAD）：每个提交新增的行、文件名和提交说明
//   node scripts/leak-check.mjs --base <rev>   换基准（<rev>..HEAD）
//   node scripts/leak-check.mjs --range A..B   只扫这个范围（pre-push 钩子按实际推送的 <远端 sha>..<本地 sha> 调；推别的分支、推 tag、推别的远端都对）
//   node scripts/leak-check.mjs --tree         扫当前所有受 git 管理的文件
//   node scripts/leak-check.mjs --history      扫整个仓库历史（所有提交的改动和说明，删掉的行也报）
// 提交范围模式（默认、--base、--range）只算新增的行、没删掉的文件名和提交说明：删掉的东西本来就在基准里，不是新泄漏（删敏感词的提交不能被拦）。
// 退出码：0 没命中；1 命中（只报位置，不显示命中的词）；2 清单是空的（不会因为忘了配置就放行）；3 找不到基准 / 范围写错。
// git 只认传进来的目录：会去掉 GIT_DIR、GIT_WORK_TREE 这类变量（`git rev-parse --local-env-vars`），外面设了也不会扫错仓库。
// 拆开拼写也算：比较前去掉空白、零宽字符、软连字符、连字符、下划线、点、斜杠、引号、加号、逗号、冒号、括号，不分大小写，全角半角统一。
// 文件名也查；命中时只报位置，文件名本身命中就连文件名一起隐藏。二进制文件按文字比（只认得出原样写进去的词）。
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const split = text => text.split(/[,\n]/u).map(w => w.trim()).filter(w => w && !w.startsWith('#'))

/** 本机的敏感词（去重）。 */
export function loadDenyWords(env = process.env, home = homedir()) {
  const words = []
  for (const [listVar, fileVar, def] of [
    ['LEAK_DENY_WORDS', 'LEAK_DENY_WORDS_FILE', join(home, '.config', 'bot-mothership', 'deny-words.txt')],
    ['REQ_GATE_FORBIDDEN_WORDS', 'REQ_GATE_FORBIDDEN_WORDS_FILE', join(home, '.config', 'req-gate', 'forbidden-words.txt')]
  ]) {
    words.push(...split(env[listVar] ?? ''))
    const file = env[fileVar] ?? def
    if (existsSync(file)) words.push(...split(readFileSync(file, 'utf8')))
  }
  return [...new Set(words)]
}

/** 比较用的形状：全角半角统一、小写、去掉空白和常见分隔符（拆开拼写也认得出来）。 */
export const fold = text => text.normalize('NFKC').toLowerCase().replace(/[\u00ad\u180e\u200b-\u200f\u2060-\u2064\ufeff]/gu, '').replace(/[\s\-_./\\'"`·•|+,:;()]+/gu, '')

/** 给一组词做一个匹配器：返回这行命中了第几个词（-1 = 没命中）。太短的词（折叠后少于 3 个字符）也照样查，由清单的人自己把握。 */
export function matcher(words) {
  const folded = words.map(fold).filter(Boolean)
  return line => {
    const f = fold(line)
    return folded.findIndex(w => f.includes(w))
  }
}

/** 扫一段文字（按行）：返回命中的行号（从 1 开始）。 */
export function scanText(text, match) {
  const hits = []
  text.split('\n').forEach((line, i) => {
    if (match(line) >= 0) hits.push(i + 1)
  })
  return hits
}

/** 跑 git 用的环境：去掉指向别的仓库的本地变量（GIT_DIR、GIT_WORK_TREE、GIT_INDEX_FILE……），只认 cwd。 */
let localVars
function cleanEnv() {
  localVars ??= execFileSync('git', ['rev-parse', '--local-env-vars'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split('\n').filter(Boolean)
  const env = { ...process.env }
  for (const k of localVars) delete env[k]
  return env
}
// core.quotePath=false：中文等非 ASCII 文件名原样输出（默认会变成带引号的八进制转义，文件名就查不到了）
const gitIn = cwd => (...args) => execFileSync('git', ['-c', 'core.quotePath=false', ...args], { cwd, env: cleanEnv(), encoding: 'utf8', maxBuffer: 512 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] })

/** 范围写错 / 找不到基准：带一句中文说明退出（3），不打调用栈。 */
class RangeError3 extends Error {}

/** 核对范围两端都能解析成提交。 */
function checkRange(range, cwd) {
  const m = /^(.+?)\.\.(.+)$/.exec(range ?? '')
  if (!m || m[1].includes('..') || m[2].includes('..')) throw new RangeError3(`范围要写成 A..B（例如 origin/main..HEAD），收到：${range ?? '（空）'}`)
  for (const end of [m[1], m[2]]) {
    try {
      gitIn(cwd)('rev-parse', '--verify', '--quiet', `${end}^{commit}`)
    } catch {
      throw new RangeError3(`找不到 ${end}：${end === 'origin/main' ? '本地没有 origin/main，先 git fetch origin，或者用 --base / --range 指定基准' : '检查一下分支名、tag 或提交号是不是写对了'}`)
    }
  }
}

/** 报位置用的文件名：文件名本身命中就隐藏（不然等于把词打印出来）。 */
const where = (file, match) => (match(file) >= 0 ? '（文件名本身命中，已隐藏）' : file)

/** 扫提交。range 给了 = 提交范围模式（只算新增的）；没给 = --history（所有提交，删掉的行也报）。 */
function scanCommits(range, match, cwd) {
  const added = range !== undefined
  const git = gitIn(cwd)
  const hits = []
  const shas = git('rev-list', ...(range ? [range] : ['--all'])).split('\n').filter(Boolean)
  for (const sha of shas) {
    const msg = git('log', '-1', '--format=%an%n%ae%n%cn%n%ce%n%B', sha)
    for (const n of scanText(msg, match)) hits.push(`${sha.slice(0, 10)} 提交说明 / 作者 第 ${n} 行`)
    // 文件名：提交范围模式只看留下来的文件（删掉的文件名本来就在基准里）；--history 全看
    const status = git('show', '--format=', '--name-status', '-z', '--no-renames', '--diff-merges=first-parent', sha).split('\0').filter(Boolean)
    for (let k = 0; k + 1 < status.length; k += 2) if ((!added || status[k] !== 'D') && match(status[k + 1]) >= 0) hits.push(`${sha.slice(0, 10)} 改动文件的文件名（已隐藏）`)
    // --text：二进制也按文字比；合并提交按第一个父提交算改动；文件名从 diff --git 行取（删掉的文件不会变成 /dev/null）
    const patch = git('show', '--format=', '--no-color', '--text', '-U0', '--no-renames', '--diff-merges=first-parent', sha)
    let file = '?'
    for (const line of patch.split('\n')) {
      const head = /^diff --git "?a\/(.*?)"? "?b\/(.*?)"?$/.exec(line)
      if (head) {
        file = head[2]
        continue
      }
      if (line.startsWith('+++') || line.startsWith('---')) continue
      if ((line.startsWith('+') || (!added && line.startsWith('-'))) && match(line) >= 0) hits.push(`${sha.slice(0, 10)} ${where(file, match)}（${line[0] === '+' ? '加的' : '删的'}行）`)
    }
  }
  return hits
}

function scanTree(match, cwd) {
  const git = gitIn(cwd)
  const hits = []
  for (const f of git('ls-files', '-z').split('\0').filter(Boolean)) {
    if (match(f) >= 0) hits.push('（文件名本身命中，已隐藏）')
    let text
    try {
      const buf = readFileSync(join(cwd, f))
      text = buf.length > 20 * 1024 * 1024 ? '' : buf.toString('utf8') // 二进制也按文字比；超过 20 MB 的跳过
    } catch {
      continue
    }
    for (const n of scanText(text, match)) hits.push(`${where(f, match)}:${n}`)
  }
  return hits
}

export function main(argv = process.argv.slice(2), env = process.env, out = s => console.log(s), err = s => console.error(s), cwd = process.cwd()) {
  const words = loadDenyWords(env, env.HOME ?? homedir())
  if (words.length === 0) {
    err('敏感词清单是空的：在 ~/.config/bot-mothership/deny-words.txt（或 LEAK_DENY_WORDS / LEAK_DENY_WORDS_FILE）写上公司名、内部域名、人名、真实编号，每行一个。这个文件不能放进任何仓库。')
    return 2
  }
  const match = matcher(words)
  const value = flag => {
    const i = argv.indexOf(flag)
    return i < 0 ? undefined : (argv[i + 1] ?? '')
  }
  let hits
  try {
    if (argv.includes('--tree')) hits = scanTree(match, cwd)
    else if (argv.includes('--history')) hits = scanCommits(undefined, match, cwd)
    else {
      const range = argv.includes('--range') ? value('--range') : `${value('--base') ?? 'origin/main'}..HEAD`
      checkRange(range, cwd)
      hits = scanCommits(range, match, cwd)
    }
  } catch (error) {
    if (error instanceof RangeError3) {
      err(error.message)
      return 3
    }
    throw error
  }
  if (hits.length) {
    err(`发现 ${hits.length} 处敏感内容（只列位置，不显示是哪个词）：`)
    for (const h of hits.slice(0, 200)) err(`  ${h}`)
    return 1
  }
  out(`没有发现敏感内容（清单 ${words.length} 个词）`)
  return 0
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) process.exit(main())
