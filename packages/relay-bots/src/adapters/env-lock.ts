import { mkdir, open, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'

export class EnvBusyError extends Error {}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/**
 * 同一环境同一时刻只跑一个部署：用状态目录里的锁文件（含 pid），同进程和别的进程都互斥；
 * 持有者进程已经不在了（崩溃）就当它过期、接手。母舰那边另有环境锁，这里是本机的第二道。
 */
export async function withEnvLock<T>(dir: string, env: string, o: { waitMs: number; pollMs?: number; signal?: AbortSignal }, fn: () => Promise<T>): Promise<T> {
  await mkdir(dir, { recursive: true })
  const path = join(dir, `env-${env.replace(/[^A-Za-z0-9._-]/g, '_')}.lock`)
  const deadline = Date.now() + o.waitMs
  for (;;) {
    try {
      const h = await open(path, 'wx')
      await h.writeFile(JSON.stringify({ pid: process.pid, at: new Date().toISOString() }))
      await h.close()
      break
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      let holder = 0
      try {
        holder = (JSON.parse(await readFile(path, 'utf8')) as { pid?: number }).pid ?? 0
      } catch {
        // 读不到 / 写了一半：当作还在用，下一轮再看
      }
      if (holder && !alive(holder)) {
        await rm(path, { force: true })
        continue
      }
      if (o.signal?.aborted) throw new EnvBusyError('等待环境锁时被中止')
      if (Date.now() >= deadline) throw new EnvBusyError(`环境 ${env} 正被别的部署占用，等了 ${Math.round(o.waitMs / 1000)} 秒`)
      await new Promise(r => setTimeout(r, o.pollMs ?? 500))
    }
  }
  try {
    return await fn()
  } finally {
    await rm(path, { force: true })
  }
}
