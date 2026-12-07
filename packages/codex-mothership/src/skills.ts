import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { SKILLS } from './skills-content.ts'

/** 技能目录里的归属标记：有它才是我们装的；同名但没有标记的目录属于别人，不覆盖、不删除。 */
const MARKER = '.mothership-codex'

export interface SkillsResult {
  installed: string[]
  /** 同名目录不是我们建的，跳过了。 */
  skipped: string[]
}

export function installSkills(dir: string): SkillsResult {
  const installed: string[] = []
  const skipped: string[] = []
  for (const skill of SKILLS) {
    const target = join(dir, skill.name)
    if (existsSync(target) && !existsSync(join(target, MARKER))) {
      skipped.push(skill.name)
      continue
    }
    mkdirSync(target, { recursive: true })
    for (const f of skill.files) {
      const p = join(target, f.path)
      mkdirSync(dirname(p), { recursive: true })
      writeFileSync(p, f.content)
    }
    writeFileSync(join(target, MARKER), 'managed by mothership-codex\n')
    installed.push(skill.name)
  }
  return { installed, skipped }
}

export function uninstallSkills(dir: string): { removed: string[]; kept: string[] } {
  const removed: string[] = []
  const kept: string[] = []
  for (const skill of SKILLS) {
    const target = join(dir, skill.name)
    if (!existsSync(target)) continue
    if (existsSync(join(target, MARKER))) {
      rmSync(target, { recursive: true, force: true })
      removed.push(skill.name)
    } else kept.push(skill.name)
  }
  return { removed, kept }
}

export interface SkillsState {
  /** 我们装的、现在还在的。 */
  present: string[]
  /** 同名但不是我们装的。 */
  foreign: string[]
  missing: string[]
}

export function inspectSkills(dir: string): SkillsState {
  const present: string[] = []
  const foreign: string[] = []
  const missing: string[] = []
  for (const skill of SKILLS) {
    const target = join(dir, skill.name)
    if (!existsSync(target)) missing.push(skill.name)
    else if (existsSync(join(target, MARKER))) present.push(skill.name)
    else foreign.push(skill.name)
  }
  return { present, foreign, missing }
}

/** 测试和 doctor 用：技能文件内容是否和当前版本一致。 */
export function skillUpToDate(dir: string, name: string): boolean {
  const skill = SKILLS.find(s => s.name === name)
  if (!skill) return false
  try {
    return skill.files.every(f => readFileSync(join(dir, name, f.path), 'utf8') === f.content)
  } catch {
    return false
  }
}

export const listDir = (dir: string): string[] => {
  try {
    return readdirSync(dir)
  } catch {
    return []
  }
}
