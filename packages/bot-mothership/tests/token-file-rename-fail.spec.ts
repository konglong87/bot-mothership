import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

/** 改名这一步失败（跨设备、权限、磁盘满……）：只让 renameSync 抛错，其余文件操作照常。 */
const state = vi.hoisted(() => ({ failRename: false }))
vi.mock('node:fs', async importOriginal => {
  const real = await importOriginal<typeof import('node:fs')>()
  return {
    ...real,
    renameSync: (from: string, to: string) => {
      if (state.failRename) throw new Error('EXDEV: cross-device link not permitted')
      return real.renameSync(from, to)
    }
  }
})
const { tokenFile } = await import('../src/token-file.ts')

afterEach(() => {
  state.failRename = false
})

describe('令牌文件：改名失败的分支（审查意见）', () => {
  it('轮换覆盖旧文件时改名失败：旧文件原样没动，目录里不留临时文件，也不留装着旧令牌的 .bak', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tokfile-'))
    const file = join(dir, 'svc.token')
    writeFileSync(file, 'OLD-TOKEN\n', { mode: 0o600 })
    const tf = tokenFile(file, { overwrite: true })
    state.failRename = true
    expect(() => tf.write('NEW-TOKEN')).toThrow(/令牌文件写不进去/)
    expect(readFileSync(file, 'utf8')).toBe('OLD-TOKEN\n')
    expect(readdirSync(dir)).toEqual(['svc.token']) // 没有 .tmp-* 也没有 .bak-*
    // 之后撤销也不会出事（什么都没写成）
    expect(() => tf.undo()).not.toThrow()
    expect(readFileSync(file, 'utf8')).toBe('OLD-TOKEN\n')
    tf.done()
    expect(readdirSync(dir)).toEqual(['svc.token'])
  })

  it('新建文件时改名失败：什么都不留', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tokfile-'))
    const tf = tokenFile(join(dir, 'new.token'))
    state.failRename = true
    expect(() => tf.write('T')).toThrow(/令牌文件写不进去/)
    expect(readdirSync(dir)).toEqual([])
  })
})
