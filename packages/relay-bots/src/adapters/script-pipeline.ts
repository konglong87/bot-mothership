import { spawn } from 'node:child_process'
import { createWriteStream } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { FailureKind, Pipeline, PipelineRequest, PipelineResult } from './pipeline.ts'
import { oneLine } from '../types.ts'

export interface ScriptPipelineOptions {
  /**
   * 一条本机命令：数组 = 直接执行（推荐）；字符串 = 交给 sh -c。
   * 命令里的 `{version}`、`{env}`、`{workItems}` 会换成本次部署的值（部署 bot 已校验过只含安全字符）。
   * **脚本必须部署 `{version}` / RELAY_VERSION 指定的提交，不能部署分支头。**
   */
  command: string[] | string
  cwd?: string
  /** 额外的环境变量（别放密钥明文，用本机环境变量传）。 */
  env?: Record<string, string>
  /** 脚本超时（默认 15 分钟）；超时按 infra 失败。 */
  timeoutMs?: number
  /** 退出码直接判类型（默认 build=[10]、infra=[20]）。 */
  buildExitCodes?: number[]
  infraExitCodes?: number[]
  /** 退出码没命中时，按输出里的文字判（默认见下）。build 先于 infra。 */
  buildPattern?: string
  infraPattern?: string
  /** 日志目录；每次部署一个文件，logUrl 是 file:// 链接。 */
  logDir: string
  /** 流水线页面链接（本机脚本没有就不写）。 */
  pipelineUrl?: string
}

export const DEFAULT_BUILD = 'error TS\\d+|SyntaxError|compilation (failed|error)|build failed|BUILD FAILURE|Module not found'
export const DEFAULT_INFRA = 'ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|ENOSPC|EADDRINUSE|no space left|connection (refused|reset|timed out)|Could not resolve host|permission denied'
const TAIL = 64 * 1024

/**
 * 第一期的流水线适配器：跑配置里的一条本机命令，按退出码和输出判断。
 * 命令通过环境变量拿到上下文：RELAY_ENV、RELAY_VERSION、RELAY_WORK_ITEMS（逗号分隔）。
 * 退出码 0 = 成功；其余按 build / infra / unknown 分类（见选项）。
 */
export class ScriptPipeline implements Pipeline {
  private readonly o: ScriptPipelineOptions

  constructor(o: ScriptPipelineOptions) {
    this.o = o
  }

  async run(req: PipelineRequest): Promise<PipelineResult> {
    await mkdir(this.o.logDir, { recursive: true })
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    const logPath = join(this.o.logDir, `${req.env.replace(/[^A-Za-z0-9._-]/g, '_')}-${req.version.slice(0, 12)}-${stamp}.log`)
    const logUrl = pathToFileURL(logPath).href
    const links = { ...(this.o.pipelineUrl ? { pipelineUrl: this.o.pipelineUrl } : {}), logUrl }
    const out = createWriteStream(logPath, { mode: 0o600 })
    let tail = ''
    const feed = (b: Buffer): void => {
      out.write(b)
      tail = (tail + b.toString('utf8')).slice(-TAIL)
    }

    const fill = (s: string): string => s.replaceAll('{version}', req.version).replaceAll('{env}', req.env).replaceAll('{workItems}', req.workItems.join(','))
    const [cmd, ...args] = (typeof this.o.command === 'string' ? ['/bin/sh', '-c', this.o.command] : this.o.command).map(fill)
    if (!cmd) return { ok: false, failureKind: 'unknown', reason: '没有配置部署命令', ...links }
    const timeoutMs = this.o.timeoutMs ?? 15 * 60_000

    const result = await new Promise<{ code: number | null; signal: NodeJS.Signals | null; timedOut: boolean; aborted: boolean; spawnError?: string }>(resolve => {
      const child = spawn(cmd, args, {
        cwd: this.o.cwd,
        env: { ...process.env, ...this.o.env, RELAY_ENV: req.env, RELAY_VERSION: req.version, RELAY_WORK_ITEMS: req.workItems.join(',') },
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: true
      })
      let timedOut = false
      let aborted = false
      const killGroup = (sig: NodeJS.Signals): void => {
        try {
          if (child.pid) process.kill(-child.pid, sig)
        } catch {
          // 已经退出
        }
      }
      const stop = (): void => {
        killGroup('SIGTERM')
        setTimeout(() => killGroup('SIGKILL'), 3000).unref()
      }
      const timer = setTimeout(() => {
        timedOut = true
        stop()
      }, timeoutMs)
      const onAbort = (): void => {
        aborted = true
        stop()
      }
      req.signal?.addEventListener('abort', onAbort, { once: true })
      if (req.signal?.aborted) onAbort()
      child.stdout.on('data', feed)
      child.stderr.on('data', feed)
      child.on('error', e => {
        clearTimeout(timer)
        resolve({ code: null, signal: null, timedOut, aborted, spawnError: e.message })
      })
      child.on('close', (code, signal) => {
        clearTimeout(timer)
        req.signal?.removeEventListener('abort', onAbort)
        resolve({ code, signal, timedOut, aborted })
      })
    })
    await new Promise<void>(r => out.end(r))

    if (result.spawnError) return { ok: false, failureKind: 'infra', reason: `启动部署命令失败：${oneLine(result.spawnError, 120)}`, ...links }
    if (result.timedOut) return { ok: false, failureKind: 'infra', reason: `部署脚本超时（${Math.round(timeoutMs / 1000)} 秒），已终止`, ...links }
    if (result.aborted) return { ok: false, failureKind: 'unknown', reason: '部署被中止', ...links }
    if (result.code === 0) return { ok: true, ...links }

    const kind = this.classify(result.code, tail)
    const last = tail.trim().split('\n').filter(Boolean).slice(-3).join(' | ')
    return { ok: false, failureKind: kind, reason: `部署脚本退出码 ${result.code ?? result.signal}${last ? `；输出末尾：${oneLine(last, 240)}` : ''}`, ...links }
  }

  private classify(code: number | null, output: string): FailureKind {
    if (code !== null && (this.o.buildExitCodes ?? [10]).includes(code)) return 'build'
    if (code !== null && (this.o.infraExitCodes ?? [20]).includes(code)) return 'infra'
    if (new RegExp(this.o.buildPattern ?? DEFAULT_BUILD, 'i').test(output)) return 'build'
    if (new RegExp(this.o.infraPattern ?? DEFAULT_INFRA, 'i').test(output)) return 'infra'
    return 'unknown'
  }
}
