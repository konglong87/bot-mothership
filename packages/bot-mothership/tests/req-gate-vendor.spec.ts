import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// 母舰自己带一份 req-gate 的拷贝（Docker 构建只看本目录）；源码在 ../req-gate，在那边改，运行 pnpm sync 同步。
const src = join(import.meta.dirname, '..', '..', 'req-gate', 'src')
const copy = join(import.meta.dirname, '..', 'src', 'vendor', 'req-gate')
const HEADER = '// 本文件由 packages/req-gate/src 同步而来（在 packages/req-gate 里运行 `pnpm sync`），不要直接改这里。\n'

describe.skipIf(!existsSync(src))('req-gate 拷贝和源码一致', () => {
  it('每个文件逐字相同（加一行同步说明），拷贝里没有多余的文件', () => {
    const files = readdirSync(src).filter(n => n.endsWith('.ts')).sort()
    expect(readdirSync(copy).filter(n => n.endsWith('.ts')).sort()).toEqual(files)
    for (const name of files) expect(readFileSync(join(copy, name), 'utf8'), name).toBe(HEADER + readFileSync(join(src, name), 'utf8'))
  })
})
