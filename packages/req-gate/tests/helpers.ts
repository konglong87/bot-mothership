export const reply = (problems: unknown[] = [], extra: Record<string, unknown> = {}): string =>
  '```json\n' + JSON.stringify({ problems, conflict_check: { status: 'checked', note: '已对照知识库' }, summary: '一句话', ...extra }) + '\n```'

export const CLEAN = reply()
