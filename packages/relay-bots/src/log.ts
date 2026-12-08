export type Log = (entry: Record<string, unknown>) => void

/** 一行一条 JSON；写出前把令牌等机密整个抹掉（哪怕它混在错误信息里）。 */
export function makeLog(write: (line: string) => void, secrets: () => string[], now: () => number = Date.now): Log {
  return entry => {
    let line = JSON.stringify({ at: new Date(now()).toISOString(), ...entry })
    for (const s of secrets()) if (s.length >= 4) line = line.split(s).join('***')
    write(line)
  }
}

export const noLog: Log = () => {}
