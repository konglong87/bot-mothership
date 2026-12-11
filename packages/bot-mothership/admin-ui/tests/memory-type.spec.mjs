import { describe, expect, it } from 'vitest'
import { ARTIFACT_TYPES, artifactTypeLabel } from '../public/js/labels.js'
import { stateBadge } from '../public/js/views/artifacts.js'

describe('共享空间：记忆快照（memory）类型', () => {
  it('能按「记忆快照」筛选：类型清单里有 memory，名字是「记忆快照」', () => {
    expect(ARTIFACT_TYPES).toContain('memory')
    expect(artifactTypeLabel('memory')).toBe('记忆快照')
  })

  it('状态徽标不是「草稿」也不是「待确认」：写明每日快照和可见范围（private 仅本人 / team 团队可见）', () => {
    const base = { type: 'memory', status: 'draft', needsConfirm: false }
    expect(stateBadge({ ...base, visibility: 'private' }).textContent).toBe('每日快照 · 仅本人')
    expect(stateBadge({ ...base, visibility: 'team' }).textContent).toBe('每日快照 · 团队可见')
    expect(stateBadge(base).textContent).toBe('每日快照 · 仅本人')
  })
})
