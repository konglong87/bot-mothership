import type { ScenarioResult } from './runner.ts'

export interface ReportMeta {
  mothershipUrl: string
  repo: string
  testBranch: string
  envUrl: string
  startedAt: string
  tag: string
}

const secs = (ms: number): string => `${(ms / 1000).toFixed(1)}s`
const cell = (s: string): string => s.replaceAll('|', '\\|').replace(/\s+/g, ' ')

/** One Markdown report: summary table, then per scenario the steps, warnings, failure and the timeline. */
export function renderReport(results: readonly ScenarioResult[], meta: ReportMeta): string {
  const passed = results.filter(r => r.status === 'pass').length
  const lines: string[] = []
  lines.push('# 接力链路演练报告 / Relay drill report', '')
  lines.push(`- 母舰 / mothership: ${meta.mothershipUrl}`)
  lines.push(`- 仓库 / repo: ${meta.repo}（测试分支 / test branch \`${meta.testBranch}\`，测试环境 / test env ${meta.envUrl}）`)
  lines.push(`- 开始 / started: ${meta.startedAt}　运行标记 / run tag: \`${meta.tag}\``)
  lines.push(`- 结果 / result: **${passed}/${results.length} 通过 passed**${passed === results.length ? ' ✅' : ' ❌'}　总耗时 / total ${secs(results.reduce((a, r) => a + r.ms, 0))}`, '')
  lines.push('| 场景 Scenario | 结果 Result | 耗时 Time | 说明 Note |', '|---|---|---|---|')
  for (const r of results) {
    const note = r.error ? cell(r.error).slice(0, 160) : r.warnings.length ? `${r.warnings.length} 条提醒 warning(s)` : ''
    lines.push(`| ${r.id}. ${cell(r.title)} | ${r.status === 'pass' ? '✅ 通过 pass' : '❌ 失败 FAIL'} | ${secs(r.ms)} | ${note} |`)
  }
  for (const r of results) {
    lines.push('', `## 场景 ${r.id}：${r.title}`, '', `结果 / result: ${r.status === 'pass' ? '✅ 通过 pass' : '❌ 失败 FAIL'}　耗时 / time: ${secs(r.ms)}　工作项 / work items: ${r.workItems.map(w => `\`${w}\``).join(', ') || '—'}`, '')
    if (r.error) lines.push(`**失败原因 / failure:** ${r.error}`, '')
    lines.push('步骤 / steps:', '')
    for (const s of r.steps) lines.push(`- ${s.ok ? '✅' : '❌'} ${s.name} _(${secs(s.ms)})_${s.error ? `\n  - ${s.error}` : ''}`)
    if (r.warnings.length) {
      lines.push('', '提醒 / warnings（没有判失败，但没能验证或看着不对）:', '')
      for (const w of r.warnings) lines.push(`- ⚠️ ${w}`)
    }
    if (r.timeline.length) {
      const t0 = Date.parse(r.timeline[0]!.at)
      lines.push('', '时间线 / timeline:', '', '```')
      for (const e of r.timeline) lines.push(`+${((Date.parse(e.at) - t0) / 1000).toFixed(1).padStart(6)}s  ${e.who.padEnd(24)} ${e.text}`)
      lines.push('```')
    }
  }
  lines.push('')
  return lines.join('\n')
}
