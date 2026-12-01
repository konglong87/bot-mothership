import { readFileSync, readdirSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export interface DetectedVersions {
  dsh: string | null
  dsBot: string | null
}

function readVersion(file: string, expectName?: string): string | null {
  try {
    const pkg = JSON.parse(readFileSync(file, 'utf8')) as { name?: unknown; version?: unknown }
    if (expectName && pkg.name !== expectName) return null
    return typeof pkg.version === 'string' && pkg.version.length <= 60 ? pkg.version : null
  } catch {
    return null
  }
}

/** 从 start 往上一层层找，返回找到的第一个。 */
function walkUp<T>(start: string, find: (dir: string) => T | null): T | null {
  let dir = start
  for (;;) {
    const hit = find(dir)
    if (hit) return hit
    const parent = dirname(dir)
    if (parent === dir) return null
    dir = parent
  }
}

const real = (p: string): string => {
  try {
    return realpathSync(p)
  } catch {
    return p
  }
}

export interface DetectOptions {
  /** DS Bot 数据目录（$DSH_HOME/bot）：它旁边的 profiles/ 里有各 profile 装的 ds-bot。 */
  dsHome?: string
  /** 启动 DSH 的脚本路径（默认 process.argv[1]）：往上找 @deepseek-ai/dsh 的 package.json。 */
  argv1?: string | undefined
  /** 插件自己所在的目录（默认本文件所在目录）：装在 profile 的 node_modules 里时，ds-bot 就在它旁边。 */
  pluginDir?: string
}

/**
 * 自动取 DSH 和 ds-bot 的版本号（读它们的 package.json），取不到的是 null——调用方再回退到配置或本机 API。
 * 只读文件，不执行任何东西。
 */
export function detectVersions(opts: DetectOptions = {}): DetectedVersions {
  const argv1 = opts.argv1 ?? process.argv[1]
  const pluginDir = opts.pluginDir ?? dirname(fileURLToPath(import.meta.url))
  // 启动脚本往上找 DSH 自己的 package.json；找不到（比如宿主是打包好的）就从插件所在位置往上找 node_modules/@deepseek-ai/dsh
  const dsh =
    (argv1 ? walkUp(dirname(real(argv1)), dir => readVersion(join(dir, 'package.json'), '@deepseek-ai/dsh')) : null) ??
    walkUp(real(pluginDir), dir => readVersion(join(dir, 'node_modules', '@deepseek-ai', 'dsh', 'package.json'), '@deepseek-ai/dsh'))
  let dsBot = walkUp(real(pluginDir), dir => readVersion(join(dir, 'node_modules', 'ds-bot', 'package.json'), 'ds-bot') ?? readVersion(join(dir, 'ds-bot', 'package.json'), 'ds-bot'))
  if (!dsBot && opts.dsHome) {
    const profiles = join(dirname(opts.dsHome), 'profiles')
    try {
      for (const name of readdirSync(profiles).sort()) {
        dsBot = readVersion(join(profiles, name, 'node_modules', 'ds-bot', 'package.json'), 'ds-bot')
        if (dsBot) break
      }
    } catch {
      // 没有 profiles 目录就算了
    }
  }
  return { dsh, dsBot }
}
