import { readFileSync, statSync } from 'node:fs'
import { basename, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * /join 页：同事点开管理员发来的邀请链接看到的页面，三步图文说明怎么接入。
 * 不管 code 对不对、用没用过、是不是多人邀请，页面内容都一样（只有「这个链接」是按路径显示的，路径格式对才显示）——不透露邀请是否有效、属于谁。
 * 图片和脚本放在包里（admin-ui/public/join/），由 /join/assets/<文件名> 提供（只认下面清单里的文件名）；
 * 配置了 mothership.pluginPackagePath（本地 .tgz 路径）才有「下载插件」按钮，由 GET /join/plugin.tgz 提供。
 */
export const JOIN_ASSETS: Record<string, string> = {
  'step1.svg': 'image/svg+xml',
  'step2.svg': 'image/svg+xml',
  'step3.svg': 'image/svg+xml',
  'join.js': 'text/javascript; charset=utf-8'
}

export const joinAssetsDir = (): string => resolve(dirname(fileURLToPath(import.meta.url)), '..', 'admin-ui', 'public', 'join')

export const readJoinAsset = (name: string): Buffer | undefined => {
  if (!Object.hasOwn(JOIN_ASSETS, name)) return undefined
  try {
    return readFileSync(resolve(joinAssetsDir(), name))
  } catch {
    return undefined
  }
}

/** 配置的插件包（本地文件）还在不在；返回路径和下载时的文件名。 */
export const pluginPackage = (path: string | undefined): { path: string; filename: string } | undefined => {
  if (!path) return undefined
  try {
    if (!statSync(path).isFile()) return undefined
  } catch {
    return undefined
  }
  const filename = basename(path).replace(/[^A-Za-z0-9._-]/g, '_') || 'plugin.tgz'
  return { path, filename }
}

const esc = (s: string): string => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)

export const JOIN_PATH = /^\/join\/(msi_[A-Za-z0-9_-]{32})$/

export const JOIN_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; script-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"

/** link = 这个邀请链接（用 publicUrl 或请求的 Host 拼出来；路径格式不对就是 null）；download = 有没有「下载插件」。 */
export function renderJoinPage(opts: { link: string | null; download: boolean }): string {
  const link = opts.link
    ? `<div class="link"><input id="link" type="text" readonly value="${esc(opts.link)}" aria-label="邀请链接"><button id="copy" type="button">复制这个链接</button></div>`
    : '<p class="box">请把管理员发给你的完整链接（<code>…/join/msi_…</code>）粘进第 3 步的输入框。</p>'
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>母舰邀请</title>
<style>
body{font:16px/1.7 system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;max-width:40em;margin:6vh auto;padding:0 20px;color:#1b2230;background:#fff}
h1{font-size:24px;margin:0 0 4px}.sub{margin:0 0 24px;color:#5b6577}
.step{display:flex;gap:16px;align-items:flex-start;margin:0 0 22px}.step img{width:200px;max-width:42%;height:auto;border-radius:10px;flex:none;background:#f0f4ff}
.num{display:inline-block;min-width:1.6em;height:1.6em;line-height:1.6em;text-align:center;border-radius:50%;background:#3b6cf6;color:#fff;font-size:14px;margin-right:6px}
.step h2{font-size:18px;margin:0 0 4px}.step p{margin:0}
.box{background:#f0f4ff;border-radius:10px;padding:14px 16px}
.link{display:flex;gap:8px;flex-wrap:wrap}.link input{flex:1;min-width:14em;font:14px/1.4 ui-monospace,Menlo,monospace;padding:9px 10px;border:1px solid #c5cde0;border-radius:8px;background:#fff;color:inherit}
button,.btn{font:inherit;padding:8px 16px;border:0;border-radius:8px;background:#3b6cf6;color:#fff;cursor:pointer;text-decoration:none;display:inline-block;margin-top:8px}
.tip{color:#5b6577;font-size:14px;margin-top:18px}
@media(max-width:560px){.step{flex-direction:column}.step img{max-width:100%;width:100%}}
@media(prefers-color-scheme:dark){body{background:#12161f;color:#e6e9f0}.sub,.tip{color:#98a2b8}.box{background:#1b212d}.step img{background:#1b212d}.link input{background:#1b212d;border-color:#39435a}}
</style>
</head>
<body>
<h1>加入母舰，只要三步</h1>
<p class="sub">同事发给你这个链接，是请你的 DS Bot 接入团队的母舰。</p>
<div class="step"><img src="/join/assets/step1.svg" alt="第 1 步：安装 DeepSeek Harness" width="200" height="130"><div><h2><span class="num">1</span>先装好 DeepSeek Harness</h2><p>在你的电脑上安装并打开 DeepSeek Harness（你的 DS Bot 就在里面）。已经装好的，直接做第 2 步。</p></div></div>
<div class="step"><img src="/join/assets/step2.svg" alt="第 2 步：在插件页面安装母舰插件" width="200" height="130"><div><h2><span class="num">2</span>安装「母舰」插件</h2><p>在 App 的「插件」页面里安装「母舰」插件。</p>${opts.download ? '<p>手边没有插件的话，先下载：</p><a class="btn" href="/join/plugin.tgz">下载插件</a>' : ''}</div></div>
<div class="step"><img src="/join/assets/step3.svg" alt="第 3 步：打开接入母舰，粘贴链接，重启 App" width="200" height="130"><div><h2><span class="num">3</span>粘贴链接，重启 App</h2><p>打开插件里的「接入母舰」页面，粘贴下面这个链接，然后重启 App，就接入了。</p>${link}<p><a class="btn" href="dsh://open">打开 DeepSeek Harness</a></p><p class="tip">打开后，点左侧的「接入母舰」。</p></div></div>
<p class="tip">链接有有效期；如果提示失效或用不了，请向管理员要一个新的。</p>
<script src="/join/assets/join.js"></script>
</body>
</html>
`
}
