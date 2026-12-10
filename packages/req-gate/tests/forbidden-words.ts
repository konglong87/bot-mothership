import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/**
 * 不许出现在下发文本里的词（公司内部的词）：词表不进仓库，只从本机读——
 *   环境变量 REQ_GATE_FORBIDDEN_WORDS（逗号分隔），
 *   或文件（环境变量 REQ_GATE_FORBIDDEN_WORDS_FILE 指的路径，没设就看 ~/.config/req-gate/forbidden-words.txt；逗号或换行分隔）。
 * 都没有 = 空，用到它的测试跳过。
 */
export function loadForbiddenWords(env: NodeJS.ProcessEnv = process.env, home = homedir()): string[] {
  const split = (text: string) => text.split(/[,\n]/u).map(w => w.trim()).filter(Boolean)
  const file = env.REQ_GATE_FORBIDDEN_WORDS_FILE ?? join(home, '.config', 'req-gate', 'forbidden-words.txt')
  const fromFile = existsSync(file) ? split(readFileSync(file, 'utf8')) : []
  return [...new Set([...split(env.REQ_GATE_FORBIDDEN_WORDS ?? ''), ...fromFile])]
}
