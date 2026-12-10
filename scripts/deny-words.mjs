// 敏感词表的读取和匹配（给 deny-words-check.mjs 和测试用）。
// 词表只放在本机、不进仓库：默认 ~/.config/bot-mothership/deny-words.txt，每行一个词，# 开头是注释。
// 这里只**读**它：不复制、不移动，内容不写进仓库、测试快照、日志、报告或安装包；报告里只写「第 N 个词」。
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const DEFAULT_WORDS_FILE = join(homedir(), '.config', 'bot-mothership', 'deny-words.txt')

/** 读词表：返回小写、去掉首尾空白的词（空行、# 注释行跳过）；文件不存在 missing = true，没有任何词 empty = true。 */
export function loadWords(file = DEFAULT_WORDS_FILE) {
  if (!existsSync(file)) return { words: [], missing: true, empty: true }
  const words = readFileSync(file, 'utf8')
    .split(/\r?\n/u)
    .map(l => l.trim())
    .filter(l => l && !l.startsWith('#'))
    .map(l => l.toLowerCase())
  return { words, missing: false, empty: words.length === 0 }
}

/** 去掉空白、引号和加号后的连写：把 'a' + 'b'、"a" "b" 这类拆开拼写的词还原成连续的字。 */
export const collapse = text => text.toLowerCase().replace(/[\s'"`+]/gu, '')

/** 一行里命中了哪几个词（第几个，从 1 起）：原样包含，或者连写后包含。不区分大小写。 */
export function matchWords(line, words, collapsedWords = words.map(collapse)) {
  const lower = line.toLowerCase()
  const squashed = collapse(line)
  const hits = []
  words.forEach((w, i) => {
    if (lower.includes(w) || (collapsedWords[i] && squashed.includes(collapsedWords[i]))) hits.push(i + 1)
  })
  return hits
}
