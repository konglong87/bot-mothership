import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { loadForbiddenWords } from './forbidden-words.ts'

const dirs: string[] = []
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true })
})
const home = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'rg-words-'))
  dirs.push(d)
  return d
}

describe('禁用词表只来自本机，不进仓库', () => {
  it('没有环境变量、没有文件 = 空（用到它的测试跳过）', () => expect(loadForbiddenWords({}, home())).toEqual([]))

  it('环境变量 REQ_GATE_FORBIDDEN_WORDS：逗号分隔，去空白和空项', () => {
    expect(loadForbiddenWords({ REQ_GATE_FORBIDDEN_WORDS: ' 甲词, 乙词 ,,丙词' }, home())).toEqual(['甲词', '乙词', '丙词'])
  })

  it('本机文件：默认 ~/.config/req-gate/forbidden-words.txt，或 REQ_GATE_FORBIDDEN_WORDS_FILE 指定；逗号或换行分隔；和环境变量合并去重', () => {
    const h = home()
    mkdirSync(join(h, '.config', 'req-gate'), { recursive: true })
    writeFileSync(join(h, '.config', 'req-gate', 'forbidden-words.txt'), '丁词\n戊词,甲词\n')
    expect(loadForbiddenWords({ REQ_GATE_FORBIDDEN_WORDS: '甲词' }, h)).toEqual(['甲词', '丁词', '戊词'])
    const other = join(h, 'other.txt')
    writeFileSync(other, '己词')
    expect(loadForbiddenWords({ REQ_GATE_FORBIDDEN_WORDS_FILE: other }, h)).toEqual(['己词'])
  })
})
