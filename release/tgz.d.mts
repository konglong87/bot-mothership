export function tarHeader(o: { name: string; size: number; mode?: number; mtime?: number; type?: string }): Buffer
export function tarEntry(o: { name: string; mode?: number; mtime?: number; type?: string }, data: string | Buffer): Buffer
export function paxRecords(pairs: Record<string, string>): Buffer
export function parseTar(buf: Buffer): { entries: Array<{ name: string; type: string; size: number; pax?: Record<string, string> }>; end: number }
export function addFileToTgz(tgzFile: string, name: string, data: string | Buffer): void
export function inspectTgz(tgzFile: string): { entries: string[]; problems: string[] }
