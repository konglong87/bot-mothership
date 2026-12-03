import type { IncomingMessage } from 'node:http'
import { BlockList, isIP } from 'node:net'

/**
 * 请求的「来源地址」：限流、审计、设备码申请里记的那个地址。
 *
 * 默认就是连接的对端地址（req.socket.remoteAddress）。放在反向代理后面时，对端永远是代理，所有人共用一个额度，
 * 所以可以配置「可信代理」列表（`mothership.trustProxy` / 环境变量 `MOTHERSHIP_TRUST_PROXY`，单个地址或 CIDR）：
 * 只有对端在列表里，才读 X-Forwarded-For（从右往左，取第一个不在列表里的地址）或 X-Real-IP；
 * 对端不在列表里，这两个头一律忽略（任何人都能自己写，不能信）。
 */

/** IPv4 映射的 IPv6（::ffff:1.2.3.4）还原成 IPv4，其余原样（小写）。不是合法地址返回 undefined。 */
export function normalizeIp(raw: string | undefined): string | undefined {
  if (!raw) return undefined
  let s = raw.trim().toLowerCase()
  if (s.startsWith('[') && s.endsWith(']')) s = s.slice(1, -1)
  const zone = s.indexOf('%')
  if (zone >= 0) s = s.slice(0, zone)
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(s)
  if (mapped) s = mapped[1]!
  return isIP(s) ? s : undefined
}

/** 校验并解析可信代理列表；任何一项不是地址也不是 CIDR 就抛错（配置写错要在启动时发现，而不是悄悄不生效）。 */
export function parseTrustProxy(entries: readonly string[]): BlockList | undefined {
  if (entries.length === 0) return undefined
  const list = new BlockList()
  for (const entry of entries) {
    const [addr, prefix, ...extra] = entry.trim().split('/')
    const ip = normalizeIp(addr)
    const family = ip ? isIP(ip) : 0
    const bits = prefix === undefined ? undefined : /^\d{1,3}$/.test(prefix) ? Number(prefix) : NaN
    if (!ip || extra.length > 0 || (bits !== undefined && !(bits >= 0 && bits <= (family === 4 ? 32 : 128)))) throw new Error(`可信代理不合法：${entry}（要写成单个 IP 或 CIDR，例如 127.0.0.1、172.17.0.0/16、::1）`)
    if (bits === undefined) list.addAddress(ip, family === 4 ? 'ipv4' : 'ipv6')
    else list.addSubnet(ip, bits, family === 4 ? 'ipv4' : 'ipv6')
  }
  return list
}

const inList = (list: BlockList, ip: string): boolean => list.check(ip, isIP(ip) === 4 ? 'ipv4' : 'ipv6')

/** 返回一个「请求 → 来源地址」的函数。trusted 为空时就是对端地址。 */
export function makeClientIp(trustProxy: readonly string[] = []): (req: IncomingMessage) => string {
  const trusted = parseTrustProxy(trustProxy)
  return req => {
    const peer = normalizeIp(req.socket.remoteAddress) ?? req.socket.remoteAddress ?? 'unknown'
    if (!trusted || !normalizeIp(peer) || !inList(trusted, peer)) return peer
    const xff = req.headers['x-forwarded-for']
    const chain = (Array.isArray(xff) ? xff.join(',') : (xff ?? '')).split(',').map(s => s.trim()).filter(Boolean)
    for (let i = chain.length - 1; i >= 0; i--) {
      const ip = normalizeIp(chain[i])
      if (!ip) return peer // 链里有写坏的项：不猜，退回对端地址
      if (!inList(trusted, ip)) return ip
    }
    // X-Forwarded-For 没有（或全是可信代理）：看 X-Real-IP（nginx 常设成 $remote_addr）
    const real = req.headers['x-real-ip']
    const realIp = normalizeIp(Array.isArray(real) ? real[0] : real)
    return realIp && !inList(trusted, realIp) ? realIp : peer
  }
}
