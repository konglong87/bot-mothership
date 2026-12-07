import { describe, expect, it } from 'vitest'
import { codexBackupFiles, codexMemoryConfig } from '../src/memory-files.ts'

describe('memory files', () => {
  it('personal backup covers ~/.codex/AGENTS.md and nothing else (Codex Memories are not synced)', () => {
    expect(codexBackupFiles('/h/.codex')).toEqual(['/h/.codex/AGENTS.md'])
  })

  it('the memory module gets the Codex file list, not the Claude one', () => {
    const cfg = codexMemoryConfig(() => '/h/.codex')
    expect(cfg.backupSources()).toEqual([{ kind: 'file', label: 'codex/AGENTS.md', path: '/h/.codex/AGENTS.md' }])
  })
})
