import { execFile } from 'node:child_process'
import { accessSync, constants } from 'node:fs'
import { delimiter, join } from 'node:path'

/** 桌面端（ChatGPT.app）自带的命令行，不在 PATH 上。 */
export const APP_BUNDLE_CODEX = '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex'

/** 装 hooks 和技能前核实过的 Codex 版本范围（含下限、不含上限）；范围外的版本只装 MCP，不动 hooks 和技能。 */
export const VERIFIED_RANGE = { min: [0, 171, 0], maxExclusive: [0, 200, 0] } as const

export interface Version {
  raw: string
  major: number
  minor: number
  patch: number
}

const isExecutable = (p: string): boolean => {
  try {
    accessSync(p, constants.X_OK)
    return true
  } catch {
    return false
  }
}

export interface FindOptions {
  env?: NodeJS.ProcessEnv
  isExecutable?: (path: string) => boolean
}

/**
 * 找 Codex 命令行：MOTHERSHIP_CODEX_BIN → 桌面端自带的 → PATH 上的 codex。
 * 桌面端自带的排在 PATH 前面：PATH 上可能是别的版本（例如被系统杀掉的旧版）。只找，不运行。
 */
export function findCodexBinary(o: FindOptions = {}): string | null {
  const env = o.env ?? process.env
  const ok = o.isExecutable ?? isExecutable
  const explicit = env.MOTHERSHIP_CODEX_BIN?.trim()
  if (explicit) return ok(explicit) ? explicit : null
  if (ok(APP_BUNDLE_CODEX)) return APP_BUNDLE_CODEX
  for (const dir of (env.PATH ?? '').split(delimiter)) {
    if (!dir) continue
    const p = join(dir, 'codex')
    if (ok(p)) return p
  }
  return null
}

export function parseVersion(text: string): Version | null {
  const m = /(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.]+)?/.exec(text)
  if (!m) return null
  return { raw: m[0], major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]) }
}

const cmp = (v: Version, t: readonly number[]): number => v.major - (t[0] ?? 0) || v.minor - (t[1] ?? 0) || v.patch - (t[2] ?? 0)

/** hooks.json、技能目录这些格式是对照 0.171 核实的：只在核实过的范围内才装（预发布后缀不算）。 */
export function inVerifiedRange(v: Version | null): boolean {
  return !!v && cmp(v, VERIFIED_RANGE.min) >= 0 && cmp(v, VERIFIED_RANGE.maxExclusive) < 0
}

export type RunVersion = (bin: string) => Promise<string | null>

/** 运行 `<bin> --version`（5 秒超时）；跑不起来（被系统杀掉、超时、退出码非 0）= null。 */
export const runVersion: RunVersion = bin =>
  new Promise(resolve => {
    execFile(bin, ['--version'], { timeout: 5000, windowsHide: true }, (error, stdout) => resolve(error ? null : String(stdout)))
  })

export async function detectCodexVersion(bin: string, run: RunVersion = runVersion): Promise<Version | null> {
  const out = await run(bin)
  return out ? parseVersion(out) : null
}
