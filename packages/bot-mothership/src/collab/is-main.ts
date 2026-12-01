import { realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

/** 当前文件是不是被直接 `node xxx.ts` 启动的（被测试或别的模块 import 时不是）。 */
export function isMain(metaUrl: string): boolean {
  const entry = process.argv[1]
  if (!entry) return false
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(metaUrl))
  } catch {
    return false
  }
}
