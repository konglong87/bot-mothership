import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const doc = readFileSync(join(import.meta.dirname, '..', 'docs', 'req-gate.zh.md'), 'utf8')

describe('docs/req-gate.zh.md 和代码一致', () => {
  it('#5 external 看不到 req_gate_waive：文档写明，并说了怎么办（请指示人在后台记）', () => {
    const external = doc.split('\n').find(l => l.startsWith('`external`'))!
    for (const w of ['req_check_*', 'req_gate_waive', '后台', '记「不改」']) expect(external).toContain(w)
  })

  it('#6 代确认的理由：至少 5 个字，写清楚怎么联系上指示人', () => {
    expect(doc).toContain('至少 5 个字')
  })

  it('#4 指示人变更的处理方式（审计 + 通知原指示人）和 artifact_share 走门禁都写明', () => {
    for (const w of ['reqgate.instructor.changed', '通知原来的指示人', 'artifact_share']) expect(doc).toContain(w)
  })
})
