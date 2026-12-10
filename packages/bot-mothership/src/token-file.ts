import { accessSync, chmodSync, constants, copyFileSync, existsSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { CollabError } from './collab/types.ts'

/**
 * 命令行里 `--token-file` 的写法：令牌明文只能写进文件，所以**必须在改库之前确定能写进去**，
 * 否则库里已经有记录、令牌值却丢了（母舰只存哈希）。
 *  - `check()`：目录存在且可写；`overwrite = false` 时文件已存在就拒绝（不覆盖别人的文件）；
 *  - `write(token)`：先写同目录的临时文件（0600），再原子改名，所以不会留下半截文件；
 *  - 覆盖已有文件（轮换）时，先把旧文件备份成同目录的隐藏文件；
 *  - `undo()`：入库失败（含数据库抛错）时撤销这次写入：有备份就恢复旧内容，没有就删掉刚写的文件；
 *  - `done()`：入库成功后丢掉备份。
 */
export function tokenFile(path: string, opts: { overwrite?: boolean } = {}) {
  let written = false
  let backup: string | undefined
  const check = (): void => {
    const dir = dirname(path)
    try {
      accessSync(dir, constants.W_OK)
    } catch {
      throw new CollabError('TOKEN_FILE', `令牌文件的目录不存在或不可写：${dir}（什么都没有创建；换一个可写的路径再试）`)
    }
    if (!opts.overwrite && existsSync(path)) throw new CollabError('TOKEN_FILE', `令牌文件已经存在：${path}（不覆盖；换个路径，或先确认这个文件可以删除）`)
  }
  return {
    check,
    write(token: string): void {
      check()
      const tmp = join(dirname(path), `.${basename(path)}.tmp-${process.pid}`)
      const bak = join(dirname(path), `.${basename(path)}.bak-${process.pid}`)
      try {
        writeFileSync(tmp, `${token}\n`, { mode: 0o600 })
        chmodSync(tmp, 0o600)
        if (existsSync(path)) {
          copyFileSync(path, bak) // 轮换覆盖旧文件：先留一份，库那步失败还能还原
          chmodSync(bak, 0o600)
          backup = bak
        }
        renameSync(tmp, path)
        written = true
      } catch (error) {
        for (const leftover of [tmp, backup]) {
          // 临时文件、旧令牌的备份（0600，里面是旧令牌）都不能留在目录里：改名失败时旧文件原样没动，备份就没用了
          if (!leftover) continue
          try {
            unlinkSync(leftover)
          } catch {
            // 没建出来就算了
          }
        }
        backup = undefined
        throw new CollabError('TOKEN_FILE', `令牌文件写不进去：${(error as Error).message}（什么都没有创建；换一个可写的路径再试）`)
      }
    },
    undo(): void {
      if (!written) return
      try {
        if (backup) renameSync(backup, path) // 恢复旧内容（旧令牌文件原样回来）
        else unlinkSync(path)
      } catch {
        // 已经没了
      }
      backup = undefined
      written = false
    },
    done(): void {
      if (!backup) return
      try {
        unlinkSync(backup)
      } catch {
        // 备份已经没了
      }
      backup = undefined
    }
  }
}
