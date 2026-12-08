import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/** What setup.sh wrote into <root>/drill.json. */
export interface DrillConfig {
  root: string
  /** Path of the bare repository playing "Codeup". */
  remote: string
  /** Repository name used in artifacts (`repo`), bare repository name, e.g. toy-app. */
  repo: string
  mainBranch: string
  testBranch: string
  envName: string
  envPort: number
  envUrl: string
  seedDir: string
  deployDir: string
  workDir: string
  injectDir: string
  pipeline: string
  specsDir: string
}

export function loadDrillConfig(root: string): DrillConfig {
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(join(root, 'drill.json'), 'utf8'))
  } catch (error) {
    throw new Error(`cannot read ${join(root, 'drill.json')} (run setup.sh first): ${(error as Error).message}`)
  }
  const c = raw as Partial<DrillConfig>
  for (const key of ['root', 'remote', 'repo', 'mainBranch', 'testBranch', 'envName', 'envPort', 'envUrl', 'seedDir', 'deployDir', 'workDir', 'injectDir', 'pipeline', 'specsDir'] as const) {
    if (c[key] === undefined) throw new Error(`drill.json is missing "${key}"`)
  }
  return c as DrillConfig
}
