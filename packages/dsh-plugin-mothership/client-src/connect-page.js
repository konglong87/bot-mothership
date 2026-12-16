// Browser half, part 1: the main panel "接入母舰 / Connect to the mothership" (unchanged behaviour).
// Bundled into client.js by scripts/build-client.mjs; React comes from the host's module table.
//
// The panel talks to the Host half (src/web.ts) through small same-origin routes (never any token in a reply):
//   GET  plugins-config/mothership-connect/status       page state
//   POST plugins-config/mothership-connect/info         { mothershipUrl? }    public info (roles) for "apply to join"
//   POST plugins-config/mothership-connect/connect      { invite, botId?, personName?, apiToken? }
//   POST plugins-config/mothership-connect/apply        { mothershipUrl?, personName, role?, botId?, apiToken? }
//   POST plugins-config/mothership-connect/cancel       {}                    give up waiting / apply again
//   POST plugins-config/mothership-connect/disconnect   {}
//   POST plugins-config/mothership-connect/finish       {}                    retry the last step
//   GET  plugins-config/mothership-connect/prompts                            the mothership's team switch for the prompt log and whether it keeps AI replies (no content is ever shown here)
//   POST plugins-config/mothership-connect/prompt-log   { enabled }           member's switch for uploading what they say to the bot
//   POST plugins-config/mothership-connect/session-mcp  { enabled }           switch for giving ordinary sessions the mothership tools
//   POST plugins-config/mothership-connect/auto-join    { botId, enabled }    member's "don't connect this one" switch for new-bot auto-join
// Relative URLs on purpose: the desktop app serves the page from its own scheme and forwards these paths to its Host.
//
// Texts are for non-technical members: short sentences, no YAML, no command line, no jargon.

export const PANEL_ID = 'mothership-connect';
const BASE = 'plugins-config/mothership-connect/';

const TEXT = {
  zh: {
    label: '接入母舰',
    title: '接入母舰',
    intro: '把你自己的 DS Bot 接入团队的母舰：让同事的 bot 能给它发消息、分享文件。只需要做一次。',
    loading: '正在读取状态……',
    loadFailed: '暂时读不到状态。请稍后刷新页面。',
    refresh: '刷新',
    back: '返回',
    haveInvite: '我有邀请链接',
    haveInviteHelp: '管理员发给你一个链接：粘贴进来就行。',
    applyJoin: '申请加入',
    applyJoinHelp: '没有邀请链接：填你的名字提交申请，等管理员审核。',
    inviteLabel: '母舰邀请链接',
    inviteHelp: '整条粘贴到这里（形如 https://…/join/msi_…）。',
    personLabel: '你的名字',
    personHelp: '同事们看到的就是它。',
    personNeeded: '这是一个群邀请，请填你的名字。',
    mothershipLabel: '母舰地址',
    mothershipHelp: '向管理员要。',
    advanced: '高级',
    roleLabel: '你的角色',
    roleHelp: '可以不选，管理员审核时也能改。',
    roleNone: '（不选）',
    botLabel: '要接入的 bot',
    tokenLabel: 'DS Bot 的令牌',
    tokenHelp: (cur, sup) => `这个版本的 DS Bot（${cur || '版本未知'}）插件还没验证过，不能自动建令牌；已验证的版本：${(sup && sup.length ? sup.join('、') : '无')}。请你自己建一个令牌：在 DS Bot 里：设置 → Connect → API，打开 API，新建令牌，名字填「母舰」，权限勾 read、message、memory:write，把令牌粘贴到这里。令牌只保存在这台电脑上，以后不会再显示。`,
    tokenPlaceholder: '粘贴令牌',
    autoNote: '插件会在 DS Bot 里开启本机 API、建一个叫「母舰」的令牌，在设置里能看到和删除。',
    connect: '接入',
    connecting: '正在接入，请稍等……',
    apply: '申请',
    applying: '正在提交……',
    cancel: '取消',
    retry: '再试一次',
    reconnect: '重新接入',
    addAnother: '接入另一个 bot',
    viewList: '列表',
    viewCards: '卡片',
    viewLabel: '显示方式',
    moreActions: '更多操作',
    showDetails: '详情',
    hideDetails: '收起',
    configTag: '配置文件',
    runtimeShort: 'DSH / DS Bot',
    botsLabel: '已接入的 bot',
    addIntro: '接入另一个 bot：先选要接入的 bot，再选用邀请链接还是申请加入。',
    botFixedHint: '只剩这一个 bot 还没接入。',
    recommended: '推荐',
    remoteHint: '你是通过网址打开这个页面的：邀请链接里写的是对外地址，这台机器可能连不上它，建议用「申请加入」。',
    usingAddr: (u) => `现在用的母舰地址：${u}`,
    internalHint: '这是母舰在本机 / 内网的内部地址，和对外的网址是同一个母舰（这台机器可能连不上自己的对外域名）；已经接入的 bot 用的也是它。',
    addNote: '给 DS Bot 里的另一个 bot 也接上母舰：同一个母舰，需要一个新的邀请链接（或申请加入）；已经接入的 bot 不受影响。',
    configSource: '配置文件里写的',
    disconnect: '断开母舰',
    disconnectAsk: '确定要断开吗？断开后这个 bot 就不再和母舰联系了。重开一次 App 后，插件会清掉它在 DS Bot 里加的东西。',
    disconnectYes: '确定断开',
    disconnected: '已断开。重开一次 App 后，插件会清理干净。',
    awaitTitle: '已提交，等管理员审核',
    awaitNote: '管理员批准后会自动完成，你可以关掉这个页面，甚至退出 App，下次打开还会接着等。',
    awaitWho: (name) => `申请人：${name}`,
    deniedTitle: '管理员没有批准这次申请',
    deniedReason: (why) => `理由：${why}`,
    expiredTitle: '这次申请已过期',
    expiredNote: '没有等到审核结果。请重新申请，或联系管理员。',
    deliveredTitle: '这次申请已经办完了',
    deliveredNote: '令牌已经领走过，不会再给第二次。如果还没接入成功，请重新申请。',
    applyOff: '这个母舰不开放申请加入。请向管理员要一个邀请链接。',
    applyAgain: '重新申请',
    cancelApply: '取消申请',
    connectedTitle: '已接入母舰',
    managedTitle: '已接入母舰（由配置文件管理）',
    managedNote: '这台电脑的接入写在配置文件里，需要改动请联系管理员。',
    online: '已接入 · 在线',
    offline: '已接入 · 正在连接……',
    pendingBadge: '插件已连上 · 等你重开 App',
    pendingNote: '重开一次 App 后，你的 bot 才能收发母舰的消息。',
    pendingTitle: '接入基本完成',
    toolsBadge: '已接入 · bot 工具未就绪',
    unknownBadge: '插件已连上',
    revoked: '已被停用，请重新接入',
    waiting: '另一个窗口正在使用这个 bot（同一个 bot 只能在一处在线）',
    stopped: '已停止',
    noCreds: '还没有接入凭据',
    mothership: '母舰地址',
    bot: '本机 bot',
    botIdLabel: '在母舰里的名字',
    autoJoinNote: '在 DS Bot 里新建的 bot 会自动接入母舰（同一个人的新 bot，一般不用管理员批准）。新 bot 接入后，重开一次 App 就能用了。不想接入的，勾上「不接入」。',
    noJoin: '不接入',
    owner: '主人',
    role: '角色',
    token: '令牌',
    daysLeft: (n) => `还剩 ${n} 天`,
    neverExpires: '不会过期',
    capMissing: '你的 bot 还没有母舰的工具。点「再试一次」，然后重开一次 App。',
    capError: (why) => `你的 bot 的母舰工具有问题${why ? `：${why}` : ''}。点「再试一次」，然后重开一次 App；还不行请联系管理员。`,
    capUnknown: '暂时无法确认你的 bot 的母舰工具是否就绪。',
    reconnectNote: '重新接入需要一个新的邀请链接。',
    pluginVersion: '插件版本',
    runtimeVersions: 'DSH / DS Bot',
    unknown: '未知',
    footerVersion: (v) => `插件版本 ${v}`,
    diagNotice: '运行日志（不含对话内容和令牌）会上传到团队母舰，仅管理员可见。',
    plLabel: '同步会话日志',
    plConfigOff: '这台电脑的插件配置里关闭了，不会上传。',
    plTeamOff: '母舰管理员关闭了团队的会话日志，现在不会上传。',
    plUnsupported: '这个母舰还不支持，现在不会上传。',
    plHelpAi: '会话日志包括你对 bot 说的话，现在也包括 AI 对这些话的回复：都在你的电脑上脱敏，AI 的回复每条最多 3000 字，不含工具输出和思考过程；只有管理员能看。你可以随时关掉。',
    plHelpNoAi: '会话日志包括你对 bot 说的话（在你的电脑上脱敏），只有管理员能看；AI 的回复不会上传。你可以随时关掉。',
    smLabel: '普通会话也能用母舰',
    smHelp: 'DS Bot 里「DSH Agent」名下的普通会话，直接带上母舰的工具（发消息、问、派任务、查名录），不用自己找令牌。',
    smOff: '已关闭：普通会话里没有母舰工具。',
    smNoBot: '还没有接入任何 bot，现在挂不上。',
    smReady: '已开启：新开的普通会话会自动带上母舰工具。',
    smMounted: (n) => `已挂上：${n} 个普通会话里有母舰工具。`,
    smError: (why) => `没挂上${why ? `：${why}` : ''}。不影响会话使用，会自动重试。`,
  },
  en: {
    label: 'Connect to Mothership',
    title: 'Connect to the mothership',
    intro: 'Connect your own DS Bot to your team\'s mothership so colleagues\' bots can message it and share files. You only do this once.',
    loading: 'Loading…',
    loadFailed: 'Cannot read the status right now. Please reload the page later.',
    refresh: 'Refresh',
    back: 'Back',
    haveInvite: 'I have an invite link',
    haveInviteHelp: 'Your admin sent you a link: just paste it.',
    applyJoin: 'Apply to join',
    applyJoinHelp: 'No invite link: enter your name and apply; an admin will review it.',
    inviteLabel: 'Mothership invite link',
    inviteHelp: 'Paste the whole link (looks like https://…/join/msi_…).',
    personLabel: 'Your name',
    personHelp: 'This is what your colleagues will see.',
    personNeeded: 'This is a group invite — please enter your name.',
    mothershipLabel: 'Mothership address',
    mothershipHelp: 'Ask your admin.',
    advanced: 'Advanced',
    roleLabel: 'Your role',
    roleHelp: 'Optional; the admin can change it when reviewing.',
    roleNone: '(none)',
    botLabel: 'Bot to connect',
    tokenLabel: 'DS Bot token',
    tokenHelp: (cur, sup) => `This version of DS Bot (${cur || 'unknown version'}) has not been verified with the plugin, so the token cannot be created automatically. Verified versions: ${(sup && sup.length ? sup.join(', ') : 'none')}. Please create a token yourself: in DS Bot go to Settings → Connect → API, turn the API on, create a token named "Mothership" with permissions read, message and memory:write, and paste it here. It is stored on this computer only and never shown again.`,
    tokenPlaceholder: 'Paste the token',
    autoNote: 'The plugin turns on the local API in DS Bot and creates a token named "Mothership"; you can see and delete it in the settings.',
    connect: 'Connect',
    connecting: 'Connecting, please wait…',
    apply: 'Apply',
    applying: 'Submitting…',
    cancel: 'Cancel',
    retry: 'Try again',
    reconnect: 'Connect again',
    addAnother: 'Connect another bot',
    viewList: 'List',
    viewCards: 'Cards',
    viewLabel: 'View',
    moreActions: 'More actions',
    showDetails: 'Details',
    hideDetails: 'Hide',
    configTag: 'Config file',
    runtimeShort: 'DSH / DS Bot',
    botsLabel: 'Connected bots',
    addIntro: 'Connect another bot: first pick the bot to connect, then choose an invite link or an application.',
    botFixedHint: 'Only this bot is not connected yet.',
    recommended: 'Recommended',
    remoteHint: 'You opened this page through a web address: an invite link carries the public address, which this machine may not be able to reach. Prefer "Apply to join".',
    usingAddr: (u) => `Mothership address in use: ${u}`,
    internalHint: 'This is the mothership\'s internal address on this machine / network, the same mothership as the public address (this machine may not reach its own public domain); bots already connected use it too.',
    addNote: 'Connect another bot of this DS Bot to the same mothership: it needs a new invite link (or an application); bots already connected are not affected.',
    configSource: 'From the configuration file',
    disconnect: 'Disconnect',
    disconnectAsk: 'Disconnect? This bot will stop talking to the mothership. After you reopen the app once, the plugin removes what it added in DS Bot.',
    disconnectYes: 'Yes, disconnect',
    disconnected: 'Disconnected. The plugin cleans up after you reopen the app once.',
    awaitTitle: 'Submitted — waiting for an admin',
    awaitNote: 'It finishes by itself once approved. You can close this page or even quit the app; it keeps waiting next time.',
    awaitWho: (name) => `Applicant: ${name}`,
    deniedTitle: 'The admin did not approve this request',
    deniedReason: (why) => `Reason: ${why}`,
    expiredTitle: 'This request has expired',
    expiredNote: 'No answer came in time. Apply again, or contact your admin.',
    deliveredTitle: 'This request is already done',
    deliveredNote: 'The token was already handed out and will not be given twice. If you are not connected, apply again.',
    applyOff: 'This mothership does not accept applications. Please ask your admin for an invite link.',
    applyAgain: 'Apply again',
    cancelApply: 'Cancel request',
    connectedTitle: 'Connected to the mothership',
    managedTitle: 'Connected (managed by the configuration file)',
    managedNote: 'This computer\'s connection is set in the configuration file; ask your admin to change it.',
    online: 'Connected · online',
    offline: 'Connected · connecting…',
    pendingBadge: 'Plugin connected · reopen the app',
    pendingNote: 'After you reopen the app once, your bot can send and receive mothership messages.',
    pendingTitle: 'Almost done',
    toolsBadge: 'Connected · bot tools not ready',
    unknownBadge: 'Plugin connected',
    revoked: 'Switched off — please connect again',
    waiting: 'Another window is using this bot (a bot can be online in one place only)',
    stopped: 'Stopped',
    noCreds: 'No credentials yet',
    mothership: 'Mothership address',
    bot: 'Local bot',
    botIdLabel: 'Name on the mothership',
    autoJoinNote: 'New bots you create in DS Bot join the mothership automatically (a new bot of the same person usually needs no admin approval). After it joins, reopen the app once and it is ready to use. Tick "Don\'t connect" for any you want to keep out.',
    noJoin: 'Don\'t connect',
    owner: 'Owner',
    role: 'Role',
    token: 'Token',
    daysLeft: (n) => `${n} days left`,
    neverExpires: 'does not expire',
    capMissing: 'Your bot does not have the mothership tools yet. Press "Try again", then reopen the app once.',
    capError: (why) => `Your bot's mothership tools have a problem${why ? `: ${why}` : ''}. Press "Try again", then reopen the app once; if it persists, ask your admin.`,
    capUnknown: 'Cannot tell right now whether your bot\'s mothership tools are ready.',
    reconnectNote: 'Connecting again needs a new invite link.',
    pluginVersion: 'Plugin version',
    runtimeVersions: 'DSH / DS Bot',
    unknown: 'unknown',
    footerVersion: (v) => `Plugin version ${v}`,
    diagNotice: 'Run logs (no conversation content, no tokens) are uploaded to your team\'s mothership and are visible to admins only.',
    plLabel: 'Sync conversation log',
    plConfigOff: 'Turned off in the plugin configuration on this computer; nothing is uploaded.',
    plTeamOff: 'The mothership admin turned the team\'s prompt log off; nothing is uploaded right now.',
    plUnsupported: 'This mothership does not support it yet; nothing is uploaded right now.',
    plHelpAi: 'The conversation log contains what you say to your bot and now also the AI\'s replies to it. Both are redacted on your computer; each AI reply is capped at 3000 characters and contains no tool output and no reasoning. Only admins can read it. You can turn it off at any time.',
    plHelpNoAi: 'The conversation log contains what you say to your bot (redacted on your computer); only admins can read it. The AI\'s replies are not uploaded. You can turn it off at any time.',
    smLabel: 'Ordinary sessions can use the mothership too',
    smHelp: 'Ordinary sessions under "DSH Agent" in DS Bot get the mothership tools (message, ask, hand off, look up the directory) directly; no need to look for a token.',
    smOff: 'Off: ordinary sessions have no mothership tools.',
    smNoBot: 'No bot is connected yet, so nothing can be attached.',
    smReady: 'On: newly opened ordinary sessions get the mothership tools automatically.',
    smMounted: (n) => `Attached: ${n} ordinary session${n === 1 ? ' has' : 's have'} the mothership tools.`,
    smError: (why) => `Could not attach${why ? `: ${why}` : ''}. Sessions work as usual; it retries by itself.`,
  },
};

/**
 * 网页版（经反向代理的网址打开，status.remote）没有可以「重开」的 App：凡是说「重开 / 退出并重新打开一次 App」的地方，改成「重启一次 DSH 服务」
 * （接入后 DS Bot 只在启动时读一次令牌，所以仍然要重启一次；插件不自己重启宿主进程，免得没有守护进程时把服务带停）。
 */
const WEB_RESTART = {
  zh: [[/退出并重新打开一次 App/g, '重启一次 DSH 服务（网页版没有 App 可以关，请管理员重启这台 DSH）'], [/重开一次 App/g, '重启一次 DSH 服务'], [/等你重开 App/g, '等管理员重启 DSH']],
  en: [[/reopen the app once/g, 'restart the DSH service once (this web DSH has no app to close; ask the admin to restart it)'], [/reopen the app/g, 'restart the DSH service']],
};
const webText = (value, lang) => {
  if (typeof value === 'function') return (...args) => webText(value(...args), lang);
  if (typeof value !== 'string') return value;
  return WEB_RESTART[lang].reduce((text, [from, to]) => text.replace(from, to), value);
};
const forWeb = (text, lang) => Object.fromEntries(Object.entries(text).map(([k, v]) => [k, webText(v, lang)]));

export const pick = (remote) => {
  const lang = (typeof navigator !== 'undefined' && navigator.language) || 'en';
  const zh = lang.toLowerCase().startsWith('zh');
  const text = zh ? TEXT.zh : TEXT.en;
  return remote ? forWeb(text, zh ? 'zh' : 'en') : text;
};

const url = (name) => new URL(BASE + name, document.baseURI).toString();

/** GET / POST JSON against the Host half; never throws: { ok:false, message } when unreachable. */
async function call(name, body, fallback) {
  try {
    const res = await fetch(url(name), body === undefined
      ? { cache: 'no-store' }
      : { method: 'POST', cache: 'no-store', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const json = await res.json().catch(() => null);
    if (json && typeof json === 'object') return json;
    return { ok: false, message: fallback };
  } catch {
    return { ok: false, message: fallback };
  }
}

/** The connect status, or null when the Host half cannot be reached (used by the merged 母舰 page for its 接入 tab badge and default tab). */
export async function fetchConnectStatus() {
  const s = await call('status', undefined, '');
  return s && Array.isArray(s.bindings) ? s : null;
}

const css = `
.msc-root { --msc-border: var(--dsw-alias-color-border, rgba(127,127,127,.32)); --msc-hover: var(--dsw-alias-color-hover, rgba(127,127,127,.1)); --msc-accent: var(--dsw-alias-color-accent, #247bbf); box-sizing: border-box; height: 100%; overflow: auto; display: flex; flex-direction: column; gap: 16px; padding: 16px 24px; color: var(--dsw-alias-color-text, inherit); font: inherit; max-width: 880px; }
.msc-root * { box-sizing: border-box; }
.msc-embedded { height: auto; flex: 1 1 auto; min-height: 0; max-width: none; padding: 4px 2px 8px; gap: 12px; }
.msc-title { margin: 0; font-size: 16px; font-weight: 600; }
.msc-root > .msc-head .msc-title { font-size: 18px; }
.msc-note { margin: 0; font-size: 13px; opacity: .75; line-height: 1.55; }
.msc-field { display: flex; flex-direction: column; gap: 6px; }
.msc-label { font-size: 14px; font-weight: 600; }
.msc-input { font: inherit; font-size: 14px; padding: 8px 10px; width: 100%; border-radius: 8px; border: 1px solid var(--dsw-alias-color-border, rgba(127,127,127,.4)); background: transparent; color: inherit; }
.msc-row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.msc-btn { font: inherit; font-size: 13px; padding: 6px 14px; border-radius: 8px; border: 1px solid var(--dsw-alias-color-border, rgba(127,127,127,.4)); background: transparent; color: inherit; cursor: pointer; }
.msc-btn:hover:not(:disabled) { background: var(--dsw-alias-color-hover, rgba(127,127,127,.12)); }
.msc-btn:disabled { opacity: .5; cursor: default; }
.msc-primary { background: var(--dsw-alias-color-accent, #247bbf); border-color: transparent; color: #fff; }
.msc-primary:hover:not(:disabled) { background: var(--dsw-alias-color-accent, #247bbf); filter: brightness(1.1); }
.msc-error { color: #d14343; font-size: 13px; margin: 0; line-height: 1.5; }
.msc-ok { color: #2e9d5b; font-size: 13px; margin: 0; line-height: 1.5; }
.msc-warn { font-size: 13px; margin: 0; padding: 8px 12px; border-radius: 8px; background: rgba(224,160,40,.16); line-height: 1.5; }
.msc-card { border: 1px solid var(--msc-border); border-radius: 12px; padding: 16px; display: flex; flex-direction: column; gap: 8px; }
.msc-pagehead { display: flex; align-items: center; justify-content: space-between; gap: 8px 16px; flex-wrap: wrap; }
.msc-meta { margin: 0; font-size: 12px; opacity: .7; line-height: 1.5; min-width: 0; overflow-wrap: anywhere; }
.msc-seg { display: inline-flex; border: 1px solid var(--msc-border); border-radius: 8px; overflow: hidden; }
.msc-seg-btn { font: inherit; font-size: 13px; padding: 6px 12px; border: 0; background: transparent; color: inherit; cursor: pointer; }
.msc-seg-btn + .msc-seg-btn { border-left: 1px solid var(--msc-border); }
.msc-seg-btn:hover { background: var(--msc-hover); }
.msc-seg-btn.on { background: var(--msc-accent); color: #fff; }
.msc-panel { border: 1px solid var(--msc-border); border-radius: 12px; }
.msc-item { min-width: 0; }
.msc-lrow { padding: 12px 16px; display: flex; flex-direction: column; gap: 8px; }
.msc-lrow + .msc-lrow { border-top: 1px solid var(--msc-border); }
.msc-lrow-main { display: grid; grid-template-columns: 32px minmax(0, 1.3fr) auto minmax(0, 1fr) auto; align-items: center; gap: 12px; }
.msc-lrow-actions, .msc-actions { display: inline-flex; align-items: center; gap: 8px; justify-content: flex-end; }
.msc-avatar { display: grid; place-items: center; width: 32px; height: 32px; border-radius: 50%; background: color-mix(in srgb, var(--msc-accent) 16%, transparent); color: var(--msc-accent); font-size: 14px; font-weight: 600; flex: none; }
.msc-name { display: flex; flex-direction: column; min-width: 0; gap: 2px; }
.msc-name-main { font-size: 14px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.msc-sub-line { font-size: 12px; opacity: .65; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.msc-who { margin: 0; font-size: 13px; opacity: .8; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.msc-state { justify-self: start; white-space: nowrap; }
.msc-tag { font-size: 12px; padding: 2px 8px; border-radius: 6px; border: 1px solid var(--msc-border); opacity: .8; white-space: nowrap; }
.msc-link { font: inherit; font-size: 12px; padding: 4px 6px; border: 0; background: transparent; color: var(--msc-accent); cursor: pointer; border-radius: 6px; }
.msc-link:hover { background: var(--msc-hover); }
.msc-icon-btn { padding: 4px 10px; font-size: 16px; line-height: 1; }
.msc-menu-wrap { position: relative; display: inline-block; }
.msc-menu { position: absolute; right: 0; top: calc(100% + 4px); z-index: 10; min-width: 140px; padding: 4px; border: 1px solid var(--msc-border); border-radius: 10px; background: var(--dsw-alias-color-bg, Canvas); box-shadow: 0 8px 24px rgba(0,0,0,.18); }
.msc-menu-item { display: block; width: 100%; text-align: left; font: inherit; font-size: 13px; padding: 8px 10px; border: 0; border-radius: 6px; background: transparent; color: inherit; cursor: pointer; }
.msc-menu-item:hover { background: var(--msc-hover); }
.msc-danger { color: #d14343; }
.msc-cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 12px; }
.msc-bcard { border: 1px solid var(--msc-border); border-radius: 12px; padding: 14px 16px; display: flex; flex-direction: column; gap: 8px; }
.msc-bcard-head { display: flex; align-items: center; gap: 10px; }
.msc-bcard-head .msc-name { flex: 1; }
.msc-bcard-meta { display: flex; align-items: center; flex-wrap: wrap; gap: 6px 10px; }
.msc-bcard-meta .msc-who { flex-basis: 100%; }
.msc-bcard-foot { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: auto; }
.msc-kv-sm { grid-template-columns: minmax(6.5em, max-content) 1fr; align-items: center; font-size: 13px; padding: 8px 0 0; }
@media (max-width: 640px) {
  .msc-lrow-main { grid-template-columns: 32px minmax(0, 1fr) auto; }
  .msc-lrow-main .msc-who { grid-column: 2 / 3; }
  .msc-lrow-main .msc-lrow-actions { grid-column: 3; grid-row: 2; }
}
.msc-head { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.msc-badge { font-size: 12px; padding: 2px 8px; border-radius: 999px; background: rgba(127,127,127,.18); }
.msc-badge-ok { background: rgba(46,157,91,.2); color: #2e9d5b; }
.msc-badge-bad { background: rgba(209,67,67,.18); color: #d14343; }
.msc-kv { display: grid; grid-template-columns: 9em 1fr; gap: 4px 12px; font-size: 14px; }
.msc-kv dt { opacity: .7; margin: 0; }
.msc-kv dd { margin: 0; word-break: break-all; }
.msc-big { display: flex; gap: 12px; flex-wrap: wrap; }
.msc-bigbtn { flex: 1 1 220px; text-align: left; font: inherit; padding: 16px; border-radius: 12px; border: 1px solid var(--msc-border); background: transparent; color: inherit; cursor: pointer; display: flex; flex-direction: column; gap: 6px; }
.msc-bigbtn:hover { background: var(--dsw-alias-color-hover, rgba(127,127,127,.12)); }
.msc-bigbtn strong { font-size: 16px; }
.msc-bigbtn span { font-size: 13px; opacity: .75; line-height: 1.5; }
.msc-switch { position: relative; width: 36px; height: 20px; padding: 0; border: 0; border-radius: 999px; background: rgba(127,127,127,.35); cursor: pointer; transition: background .15s; vertical-align: middle; }
.msc-switch::after { content: ''; position: absolute; top: 2px; left: 2px; width: 16px; height: 16px; border-radius: 50%; background: #fff; box-shadow: 0 1px 2px rgba(0,0,0,.3); transition: transform .15s; }
.msc-switch[aria-checked="true"] { background: #34c759; }
.msc-switch[aria-checked="true"]::after { transform: translateX(16px); }
.msc-switch:disabled { cursor: default; opacity: .5; }
.msc-switch:focus-visible { outline: 2px solid var(--dsw-alias-color-accent, #247bbf); outline-offset: 2px; }
.msc-sub { margin: 4px 0 0; font-size: 12px; opacity: .7; line-height: 1.5; }
.msc-adv summary { cursor: pointer; font-size: 13px; opacity: .8; }
`;


/** The connect page: everything that used to live in the plugin factory, now taking React as an argument. */
export function createConnectPage(React) {
    const h = React.createElement;

    function Icon({ size }) {
      const s = size || 20;
      return h('svg', { viewBox: '0 0 24 24', width: s, height: s, fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
        h('path', { d: 'M12 3v7' }),
        h('path', { d: 'M8 7l4 3 4-3' }),
        h('path', { d: 'M4 14h16l-2 5H6z' }),
        h('path', { d: 'M8 14v-1M16 14v-1' }));
    }

    /** 状态标签和说明：一个状态只在一处说一遍（标签 + 最多一句说明）。 */
    function stateView(t, b) {
      if (!b) return { title: t.connectedTitle, badge: t.noCreds, cls: 'msc-badge msc-badge-bad', note: '' };
      const phase = b.phase;
      if (phase === 'revoked') return { title: t.connectedTitle, badge: t.revoked, cls: 'msc-badge msc-badge-bad', note: '' };
      if (phase === 'no-credentials') return { title: t.connectedTitle, badge: t.noCreds, cls: 'msc-badge msc-badge-bad', note: '' };
      if (phase === 'stopped') return { title: t.connectedTitle, badge: t.stopped, cls: 'msc-badge', note: '' };
      if (phase === 'lease-held') return { title: t.connectedTitle, badge: t.waiting, cls: 'msc-badge', note: '' };
      const online = phase === 'online';
      switch (b.capability) {
        case 'pending-restart': return { title: t.pendingTitle, badge: t.pendingBadge, cls: 'msc-badge', note: t.pendingNote };
        case 'missing': return { title: t.connectedTitle, badge: t.toolsBadge, cls: 'msc-badge msc-badge-bad', note: t.capMissing, retry: true };
        case 'error': return { title: t.connectedTitle, badge: t.toolsBadge, cls: 'msc-badge msc-badge-bad', note: t.capError(b.capabilityNote), retry: true };
        case 'ready': return { title: t.connectedTitle, badge: online ? t.online : t.offline, cls: online ? 'msc-badge msc-badge-ok' : 'msc-badge', note: '' };
        default: return { title: t.connectedTitle, badge: t.unknownBadge, cls: 'msc-badge', note: t.capUnknown };
      }
    }

    /** 选 bot（只有一个时不显示）。 */
    function BotPick({ t, status, botId, setBotId, always }) {
      const bots = (status.bots || []).filter((b) => !b.bound); // 已经接入的不能再选
      if (!always && bots.length <= 1) return null;
      if (bots.length === 0) return null;
      // 接入另一个 bot：即使只剩一个也要显示它的名字（只读），让人看得出接的是哪个
      if (bots.length === 1) return h('div', { className: 'msc-field', 'data-testid': 'bot-fixed' },
        h('span', { className: 'msc-label' }, t.botLabel),
        h('strong', null, bots[0].name),
        h('p', { className: 'msc-note' }, t.botFixedHint));
      return h('div', { className: 'msc-field' },
        h('label', { className: 'msc-label', htmlFor: 'msc-bot' }, t.botLabel),
        h('select', { id: 'msc-bot', className: 'msc-input', style: { width: 'auto', minWidth: 200 }, value: botId, onChange: (e) => setBotId(e.target.value) },
          bots.map((b) => h('option', { key: b.id, value: b.id }, b.name))));
    }

    /** DS Bot 令牌：不能自动建时才让成员填；能自动建就只写一句说明。 */
    function TokenPart({ t, status, token, setToken }) {
      if (!status.needsApiToken) return h('p', { className: 'msc-note' }, t.autoNote);
      return h('div', { className: 'msc-field' },
        h('label', { className: 'msc-label', htmlFor: 'msc-token' }, t.tokenLabel),
        h('input', { id: 'msc-token', className: 'msc-input', type: 'password', value: token, autoComplete: 'off', spellCheck: false, placeholder: t.tokenPlaceholder, onChange: (e) => setToken(e.target.value) }),
        h('p', { className: 'msc-note' }, t.tokenHelp(status.versions && status.versions.dsBot, status.supportedDsBot)));
    }

    /** 已经接入了别的 bot：同一个人的 DS Bot，申请时「你的名字」默认用那个接入的主人名字。 */
    const knownPerson = (status) => {
      const b = (status.bindings || []).find((x) => x.ownerName || x.owner);
      return b ? (b.ownerName || b.owner) : '';
    };
    const isInternalUrl = (u) => {
      try {
        const host = new URL(u).hostname;
        return /^(localhost|\[::1\]|::1)$/.test(host) || /^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host) || /\.(local|internal|lan)$/.test(host);
      } catch { return false; }
    };

    function useBot(status) {
      const [botId, setBotId] = React.useState('');
      const effective = botId && (status.bots || []).some((b) => b.id === botId) ? botId : status.defaultBotId || '';
      return [effective, setBotId];
    }

    function FormShell({ onSubmit, error, children, submitLabel, busyLabel, busy, disabled, onBack, t }) {
      return h('form', { onSubmit, style: { display: 'flex', flexDirection: 'column', gap: 14 } },
        children,
        error ? h('p', { className: 'msc-error', role: 'alert' }, error) : null,
        h('div', { className: 'msc-row' },
          h('button', { type: 'submit', className: 'msc-btn msc-primary', disabled: !!busy || disabled }, busy ? busyLabel : submitLabel),
          h('button', { type: 'button', className: 'msc-btn', onClick: onBack }, t.back)));
    }

    function InviteForm({ t, status, onDone, onBack, botState }) {
      const [invite, setInvite] = React.useState('');
      const [person, setPerson] = React.useState(knownPerson(status));
      const [needName, setNeedName] = React.useState(false);
      const [token, setToken] = React.useState('');
      const own = useBot(status);
      const [botId, setBotId] = botState || own;
      const [busy, setBusy] = React.useState(false);
      const [error, setError] = React.useState('');
      const submit = async (event) => {
        event.preventDefault();
        setBusy(true); setError('');
        const r = await call('connect', { invite: invite.trim(), botId: botId || undefined, personName: person.trim() || undefined, apiToken: token.trim() || undefined }, t.loadFailed);
        setBusy(false);
        if (!r.ok) {
          if (r.code === 'person_name_required') { setNeedName(true); return setError(t.personNeeded); }
          return setError(r.message || t.loadFailed);
        }
        setToken(''); setInvite('');
        onDone(r);
      };
      return h(FormShell, { t, onSubmit: submit, error, busy, busyLabel: t.connecting, submitLabel: t.connect, onBack, disabled: !invite.trim() || (needName && !person.trim()) || (status.needsApiToken && !token.trim() && !status.hasApiToken) },
        h('div', { className: 'msc-field' },
          h('label', { className: 'msc-label', htmlFor: 'msc-invite' }, t.inviteLabel),
          h('input', { id: 'msc-invite', className: 'msc-input', type: 'text', value: invite, autoComplete: 'off', spellCheck: false, autoFocus: true, placeholder: 'https://…/join/msi_…', onChange: (e) => { setInvite(e.target.value); setError(''); } }),
          h('p', { className: 'msc-note' }, t.inviteHelp)),
        needName ? h('div', { className: 'msc-field' },
          h('label', { className: 'msc-label', htmlFor: 'msc-person' }, t.personLabel),
          h('input', { id: 'msc-person', className: 'msc-input', type: 'text', value: person, maxLength: 30, autoComplete: 'off', autoFocus: true, onChange: (e) => setPerson(e.target.value) }),
          h('p', { className: 'msc-note' }, t.personHelp)) : null,
        botState ? null : h(BotPick, { t, status, botId, setBotId }),
        h(TokenPart, { t, status, token, setToken }));
    }

    function ApplyForm({ t, status, onDone, onBack, botState }) {
      // 已经接入了别的 bot：只能接到同一个母舰，地址就是已接入的那个（预置的内部地址可能和它不同，用了会被拒）
      const preset = (status.bindings && status.bindings.length ? status.mothershipUrl : '') || status.presetUrl || '';
      const [mothership, setMothership] = React.useState('');
      const [person, setPerson] = React.useState(knownPerson(status));
      const [role, setRole] = React.useState('');
      const [roles, setRoles] = React.useState([]);
      const [applyOff, setApplyOff] = React.useState(false);
      const [token, setToken] = React.useState('');
      const own = useBot(status);
      const [botId, setBotId] = botState || own;
      const [busy, setBusy] = React.useState(false);
      const [error, setError] = React.useState('');
      const addr = mothership.trim() || preset;

      const loadRoles = React.useCallback(async (a) => {
        if (!a) { setRoles([]); setApplyOff(false); return; }
        const r = await call('info', { mothershipUrl: a }, '');
        setRoles(r && r.ok && Array.isArray(r.roles) ? r.roles : []);
        setApplyOff(!!(r && r.applyEnabled === false));
      }, []);
      React.useEffect(() => { if (preset) loadRoles(preset); }, [preset]);

      const submit = async (event) => {
        event.preventDefault();
        setBusy(true); setError('');
        const r = await call('apply', { mothershipUrl: mothership.trim() || undefined, personName: person.trim(), role: role || undefined, botId: botId || undefined, apiToken: token.trim() || undefined }, t.loadFailed);
        setBusy(false);
        if (!r.ok) return setError(r.message || t.loadFailed);
        setToken('');
        onDone(r);
      };
      return h(FormShell, { t, onSubmit: submit, error, busy, busyLabel: t.applying, submitLabel: t.apply, onBack, disabled: applyOff || !addr || !person.trim() || (status.needsApiToken && !token.trim() && !status.hasApiToken) },
        applyOff ? h('p', { className: 'msc-warn', role: 'status' }, t.applyOff) : null,
        preset ? null : h('div', { className: 'msc-field' },
          h('label', { className: 'msc-label', htmlFor: 'msc-ms' }, t.mothershipLabel),
          h('input', { id: 'msc-ms', className: 'msc-input', type: 'text', value: mothership, autoComplete: 'off', spellCheck: false, placeholder: 'https://…', onChange: (e) => setMothership(e.target.value), onBlur: () => loadRoles(mothership.trim()) }),
          h('p', { className: 'msc-note' }, t.mothershipHelp)),
        h('div', { className: 'msc-field' },
          h('label', { className: 'msc-label', htmlFor: 'msc-person' }, t.personLabel),
          h('input', { id: 'msc-person', className: 'msc-input', type: 'text', value: person, maxLength: 30, autoComplete: 'off', autoFocus: true, onChange: (e) => { setPerson(e.target.value); setError(''); } }),
          h('p', { className: 'msc-note' }, t.personHelp)),
        roles.length > 0 ? h('div', { className: 'msc-field' },
          h('label', { className: 'msc-label', htmlFor: 'msc-role' }, t.roleLabel),
          h('select', { id: 'msc-role', className: 'msc-input', style: { width: 'auto', minWidth: 200 }, value: role, onChange: (e) => setRole(e.target.value) },
            h('option', { value: '' }, t.roleNone),
            roles.map((r) => h('option', { key: r.key, value: r.key }, r.label))),
          h('p', { className: 'msc-note' }, t.roleHelp)) : null,
        botState ? null : h(BotPick, { t, status, botId, setBotId }),
        h(TokenPart, { t, status, token, setToken }),
        preset ? h('details', { className: 'msc-adv' },
          h('summary', null, t.advanced),
          status.bindings && status.bindings.length ? h('p', { className: 'msc-note', 'data-testid': 'addr-using' }, t.usingAddr(mothership.trim() || preset)) : null, // 第一次接入时地址不显示；再接入另一个时说明用的是已接入的那个
          isInternalUrl(mothership.trim() || preset) ? h('p', { className: 'msc-note', 'data-testid': 'internal-hint' }, t.internalHint) : null,
          h('div', { className: 'msc-field', style: { marginTop: 8 } },
            h('label', { className: 'msc-label', htmlFor: 'msc-ms' }, t.mothershipLabel),
            h('input', { id: 'msc-ms', className: 'msc-input', type: 'text', value: mothership, autoComplete: 'off', spellCheck: false, placeholder: preset, onChange: (e) => setMothership(e.target.value), onBlur: () => loadRoles(mothership.trim() || preset) }))) : null);
    }

    function Home({ t, status, onDone, onCancel, adding }) {
      const [view, setView] = React.useState('home');
      const [applyOn, setApplyOn] = React.useState(true);
      const botState = useBot(status);
      // 预置了母舰地址就先问一下开不开放申请：不开放就不显示「申请加入」
      React.useEffect(() => {
        if (!status.presetUrl) return;
        let alive = true;
        call('info', { mothershipUrl: status.presetUrl }, '').then((r) => { if (alive && r && r.applyEnabled === false) setApplyOn(false); });
        return () => { alive = false; };
      }, [status.presetUrl]);
      // 接入另一个 bot：先选 bot（只剩一个也显示它的名字），再选方式；选方式之后选 bot 那一块还留在上面
      const picker = adding ? h(BotPick, { t, status, botId: botState[0], setBotId: botState[1], always: true }) : null;
      const shared = adding ? { botState } : {};
      if (view === 'invite') return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 14 } }, picker, h(InviteForm, { t, status, onDone, onBack: () => setView('home'), ...shared }));
      if (view === 'apply') return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 14 } }, picker, h(ApplyForm, { t, status, onDone, onBack: () => setView('home'), ...shared }));
      // 经代理的网址打开（status.remote）：邀请链接里是对外地址，这台机器多半连不上，推荐「申请加入」并排在前面
      const recommendApply = !!status.remote && applyOn;
      const inviteBtn = h('button', { key: 'invite', type: 'button', className: 'msc-bigbtn', onClick: () => setView('invite') }, h('strong', null, t.haveInvite), h('span', null, t.haveInviteHelp));
      const applyBtn = applyOn ? h('button', { key: 'apply', type: 'button', className: 'msc-bigbtn', 'data-testid': 'apply-btn', onClick: () => setView('apply') }, h('strong', null, t.applyJoin, recommendApply ? h('span', { className: 'msc-badge', style: { marginLeft: 8 } }, t.recommended) : null), h('span', null, t.applyJoinHelp)) : null;
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 14 } },
        picker,
        status.remote && applyOn ? h('p', { className: 'msc-note', role: 'status', 'data-testid': 'remote-hint' }, t.remoteHint) : null,
        h('div', { className: 'msc-big' }, recommendApply ? [applyBtn, inviteBtn] : [inviteBtn, applyBtn]),
        onCancel ? h('div', { className: 'msc-row' }, h('button', { type: 'button', className: 'msc-btn', onClick: onCancel }, t.cancel)) : null);
    }

    function Awaiting({ t, status, onAgain }) {
      const a = status.approval;
      const state = a.state;
      return h('div', { className: 'msc-card' },
        h('div', { className: 'msc-head' },
          h('h3', { className: 'msc-title' }, state === 'waiting' ? t.awaitTitle : state === 'denied' ? t.deniedTitle : state === 'delivered' ? t.deliveredTitle : t.expiredTitle),
          state === 'waiting' ? h('span', { className: 'msc-badge' }, '…') : h('span', { className: 'msc-badge msc-badge-bad' }, '×')),
        state === 'waiting' ? h('p', { className: 'msc-note', role: 'status' }, t.awaitNote) : null,
        state === 'denied' && a.reason ? h('p', { className: 'msc-warn', role: 'status' }, t.deniedReason(a.reason)) : null,
        state === 'expired' ? h('p', { className: 'msc-note', role: 'status' }, t.expiredNote) : null,
        state === 'delivered' ? h('p', { className: 'msc-note', role: 'status' }, t.deliveredNote) : null,
        h('dl', { className: 'msc-kv' },
          h('dt', null, t.mothership), h('dd', null, a.mothershipUrl),
          a.personName ? [h('dt', { key: 'k' }, t.personLabel), h('dd', { key: 'v' }, a.personName)] : null),
        h('div', { className: 'msc-row' },
          h('button', { className: state === 'waiting' ? 'msc-btn' : 'msc-btn msc-primary', onClick: onAgain }, state === 'waiting' ? t.cancelApply : t.applyAgain)));
    }

    /** 偏好：列表还是卡片（只是显示方式，记在这个浏览器里；读写失败就当默认的列表）。 */
    const VIEW_KEY = 'mothership-connect-view';
    const readView = () => { try { return window.localStorage.getItem(VIEW_KEY) === 'cards' ? 'cards' : 'list'; } catch { return 'list'; } };
    const saveView = (v) => { try { window.localStorage.setItem(VIEW_KEY, v); } catch { /* 存不了就只在这个页面里有效 */ } };

    /** 小头像：bot 名字的首字。 */
    const avatar = (name) => h('span', { className: 'msc-avatar', 'aria-hidden': 'true' }, [...(name || '?')][0]);

    /** 「…」菜单：目前只有「断开」；点别处或按 Esc 收起。 */
    function MoreMenu({ t, disabled, onDisconnect }) {
      const [open, setOpen] = React.useState(false);
      const wrap = React.useRef(null);
      React.useEffect(() => {
        if (!open) return undefined;
        const away = (e) => { if (wrap.current && !wrap.current.contains(e.target)) setOpen(false); };
        const esc = (e) => { if (e.key === 'Escape') setOpen(false); };
        document.addEventListener('mousedown', away);
        document.addEventListener('keydown', esc);
        return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', esc); };
      }, [open]);
      return h('span', { className: 'msc-menu-wrap', ref: wrap },
        h('button', { type: 'button', className: 'msc-btn msc-icon-btn', 'aria-label': t.moreActions, 'aria-haspopup': 'menu', 'aria-expanded': String(open), disabled, onClick: () => setOpen(!open) }, '⋯'),
        open ? h('div', { className: 'msc-menu', role: 'menu' },
          h('button', { type: 'button', role: 'menuitem', className: 'msc-menu-item msc-danger', onClick: () => { setOpen(false); onDisconnect(); } }, t.disconnect)) : null);
    }

    /** 还没接入的 bot 和「不接入」开关（新 bot 自动接入会跳过勾了的；开关存在插件本地）。 */
    function UnboundBots({ t, status, busy, onToggle }) {
      const free = (status.bots || []).filter((b) => !b.bound);
      if (!free.length) return null;
      return h('div', { className: 'msc-panel', 'data-testid': 'unbound-bots' },
        h('p', { className: 'msc-note', style: { padding: '8px 12px', margin: 0 } }, t.autoJoinNote),
        free.map((b) => h('label', { key: b.id, className: 'msc-item msc-lrow', 'data-bot': b.id },
          h('span', { className: 'msc-name' }, h('strong', { className: 'msc-name-main' }, b.name)),
          h('span', { className: 'msc-lrow-actions' },
            h('input', { type: 'checkbox', checked: !!b.noJoin, disabled: busy, onChange: (e) => onToggle(b, !e.target.checked) }), ' ', t.noJoin))));
    }

    /**
     * 一个 bot（列表里的一行，或卡片）。共用的信息（母舰地址、插件和 DSH 版本）只在页头写一次，这里只写这个 bot 自己的：
     * 名字、状态、在母舰里的名字、主人和角色；令牌、能力等不常看的放在「详情」里。配置文件里写的只看状态（标「配置文件」），页面接入的才有「⋯ → 断开」。
     */
    function BindingItem({ t, status, b, mode, result, busy, onRetry, onDisconnect }) {
      const managed = b.source === 'config';
      const v = stateView(t, b);
      const [confirming, setConfirming] = React.useState(false);
      const [expanded, setExpanded] = React.useState(false);
      const who = [b.ownerName || b.owner, b.role].filter(Boolean).join(' · ');
      const actions = h('span', { className: 'msc-actions' },
        v.retry ? h('button', { type: 'button', className: 'msc-btn msc-primary', disabled: busy, onClick: () => onRetry(b) }, t.retry) : null,
        managed ? h('span', { className: 'msc-tag', title: t.managedTitle }, t.configTag) : h(MoreMenu, { t, disabled: busy, onDisconnect: () => setConfirming(true) }));
      const nameCell = h('span', { className: 'msc-name' }, h('strong', { className: 'msc-name-main' }, b.localBotName), h('small', { className: 'msc-sub-line' }, `→ ${b.motherBotId}`));
      const extras = h(React.Fragment, null,
        v.note ? h('p', { className: v.retry ? 'msc-warn' : 'msc-note', role: 'status' }, v.note) : null,
        // 成功的结果不再另说一遍（状态标签已经说了）；只有失败才显示（多个 bot 时只显示在对应的那个上）
        result && !result.ok && result.message && (!result.botId || result.botId === b.localBotId) ? h('p', { className: 'msc-error', role: 'alert' }, result.message) : null,
        confirming ? h('div', { className: 'msc-warn', role: 'alertdialog' },
          h('p', { style: { margin: '0 0 8px' } }, t.disconnectAsk),
          h('div', { className: 'msc-row' },
            h('button', { className: 'msc-btn msc-primary', disabled: busy, onClick: () => { setConfirming(false); onDisconnect(b); } }, t.disconnectYes),
            h('button', { className: 'msc-btn', onClick: () => setConfirming(false) }, t.cancel))) : null,
        managed ? h('p', { className: 'msc-note' }, t.managedNote) : null,
        expanded ? h('dl', { className: 'msc-kv msc-kv-sm' },
          h('dt', null, t.bot), h('dd', null, b.localBotName),
          h('dt', null, t.botIdLabel), h('dd', null, b.motherBotId),
          h('dt', null, t.owner), h('dd', null, b.ownerName || b.owner),
          h('dt', null, t.role), h('dd', null, b.role),
          h('dt', null, t.token), h('dd', null, b.tokenDaysLeft === null ? t.neverExpires : t.daysLeft(b.tokenDaysLeft)),
          // 「同步会话日志」是整个插件的一个开关，默认开、平时不显示：点「详情」才看得到
          status.promptLog ? h(PromptRow, { t, status }) : null) : null);
      const toggle = h('button', { type: 'button', className: 'msc-link', 'aria-expanded': String(expanded), onClick: () => setExpanded(!expanded) }, expanded ? t.hideDetails : t.showDetails);
      if (mode === 'cards') {
        return h('div', { className: 'msc-item msc-bcard', 'data-testid': 'binding-card', 'data-bot': b.localBotId },
          h('div', { className: 'msc-bcard-head' }, avatar(b.localBotName), nameCell),
          // 状态和主人 / 角色放在名字下面一行（放在名字旁边会把名字挤成「需…」）
          h('div', { className: 'msc-bcard-meta' }, h('span', { className: v.cls }, v.badge), who ? h('span', { className: 'msc-who' }, who) : null),
          extras,
          h('div', { className: 'msc-bcard-foot' }, toggle, actions));
      }
      return h('div', { className: 'msc-item msc-lrow', 'data-testid': 'binding-card', 'data-bot': b.localBotId },
        h('div', { className: 'msc-lrow-main' },
          avatar(b.localBotName), nameCell,
          h('span', { className: `${v.cls} msc-state` }, v.badge),
          h('span', { className: 'msc-who' }, who),
          h('span', { className: 'msc-lrow-actions' }, toggle, actions)),
        extras);
    }

    /** 卡片「详情」里的一行「同步会话日志」+ 开关（默认开、不单独占一块）；正常时只有这一行，不加说明；有异常（配置关了、团队关了、母舰不支持）才在下面写一行小字。不显示上传过的内容（私密）。 */
    function PromptRow({ t, status }) {
      const pl = status.promptLog;
      const [team, setTeam] = React.useState(null);
      const [enabled, setEnabled] = React.useState(pl ? pl.enabled : true);
      const [busy, setBusy] = React.useState(false);
      React.useEffect(() => { if (pl) setEnabled(pl.enabled); }, [pl && pl.enabled]);
      const active = !!pl && pl.configEnabled;
      const loadTeam = React.useCallback(async () => {
        const r = await call('prompts', undefined, '');
        setTeam(r && typeof r === 'object' ? r : null);
      }, []);
      React.useEffect(() => {
        if (!active) return undefined;
        loadTeam();
        const timer = setInterval(loadTeam, 15000);
        return () => clearInterval(timer);
      }, [active, loadTeam]);
      if (!pl) return null;
      const choose = async (next) => {
        if (next === enabled || busy) return;
        setEnabled(next);
        setBusy(true);
        const r = await call('prompt-log', { enabled: next }, t.loadFailed);
        setBusy(false);
        if (!r || !r.ok) setEnabled(!next);
        loadTeam();
      };
      const teamOff = !!team && team.ok && team.supported && team.teamEnabled === false;
      const unsupported = !!team && team.ok && !team.supported;
      let note;
      if (!pl.configEnabled) note = t.plConfigOff;
      else if (enabled && teamOff) note = t.plTeamOff;
      else if (enabled && unsupported) note = t.plUnsupported;
      else note = ''; // 正常（开着或成员自己关了）：不加说明，一行就够
      return h(React.Fragment, null,
        h('dt', null, t.plLabel),
        h('dd', { 'data-testid': 'prompt-log-row' },
          h('button', { type: 'button', role: 'switch', className: 'msc-switch', 'aria-checked': active && enabled, 'aria-label': t.plLabel, disabled: !active || busy, onClick: () => choose(!enabled), 'data-testid': 'prompt-log-switch' }),
          note ? h('p', { className: 'msc-sub', role: 'status', 'data-testid': 'prompt-log-note' }, note) : null,
          // 告知：会话日志里有什么（AI 回复只有母舰支持、管理员开着时才上传）
          h('p', { className: 'msc-sub', 'data-testid': 'prompt-log-help' }, team && team.ok && team.supported && team.aiReplies === true ? t.plHelpAi : t.plHelpNoAi)));
    }

    /** 页面底部一行：「普通会话也能用母舰」+ 开关（默认开）+ 一句状态（已挂上 / 没接入任何 bot / 出错原因 / 已关闭）。 */
    function SessionMcpRow({ t, status, busy, onToggle }) {
      const sm = status.sessionMcp;
      if (!sm) return null;
      let note;
      if (!sm.enabled || sm.state === 'off') note = t.smOff;
      else if (sm.state === 'no-bot') note = t.smNoBot;
      else if (sm.state === 'error') note = t.smError(sm.error);
      else if (sm.state === 'mounted') note = t.smMounted(sm.mounted);
      else note = t.smReady;
      return h('div', { className: 'msc-panel', 'data-testid': 'session-mcp-row' },
        h('div', { className: 'msc-item msc-lrow' },
          h('span', { className: 'msc-name' },
            h('strong', { className: 'msc-name-main' }, t.smLabel),
            h('small', { className: 'msc-sub-line' }, t.smHelp),
            h('small', { className: sm.state === 'error' && sm.enabled ? 'msc-warn' : 'msc-sub-line', role: 'status', 'data-testid': 'session-mcp-note' }, note)),
          h('span', { className: 'msc-lrow-actions' },
            h('button', { type: 'button', role: 'switch', className: 'msc-switch', 'aria-checked': !!sm.enabled, 'aria-label': t.smLabel, disabled: busy, onClick: () => onToggle(!sm.enabled), 'data-testid': 'session-mcp-switch' }))));
    }

    function Page(props) {
      const embedded = !!(props && props.embedded); // inside the merged 母舰 page: the page's own title is the tab, not repeated
      const [status, setStatus] = React.useState(null);
      const t = pick(!!(status && status.remote));
      const [failed, setFailed] = React.useState(false);
      const [reconnecting, setReconnecting] = React.useState(false);
      const [result, setResult] = React.useState(null);
      const [busy, setBusy] = React.useState(false);
      const [note, setNote] = React.useState('');
      const [viewMode, setViewMode] = React.useState(readView);

      const load = React.useCallback(async () => {
        const s = await call('status', undefined, t.loadFailed);
        if (s && Array.isArray(s.bindings)) { setStatus(s); setFailed(false); } else setFailed(true);
      }, []);

      React.useEffect(() => {
        load();
        const timer = setInterval(load, 5000);
        return () => clearInterval(timer);
      }, [load]);

      const act = async (name, after, payload) => {
        setBusy(true);
        const r = await call(name, payload || {}, t.loadFailed);
        setBusy(false);
        if (after) after(r);
        if (r.status) setStatus(r.status);
        else load();
        return r;
      };
      // 有多个 bot 时按 botId 指明是哪一个（接口只有一个页面接入的 bot 时可以不给）
      const retry = async (b) => { const r = await act('finish', undefined, { botId: b.localBotId }); setResult({ ...r, botId: b.localBotId }); };
      const disconnect = (b) => act('disconnect', (r) => { setResult({ ...r, botId: b.localBotId }); setNote(r.ok ? t.disconnected : ''); }, { botId: b.localBotId });
      const again = () => act('cancel', () => setResult(null));
      const toggleJoin = (b, enabled) => act('auto-join', undefined, { botId: b.id, enabled });
      const toggleSessionMcp = (enabled) => act('session-mcp', undefined, { enabled });
      const done = (r) => { setReconnecting(false); setResult(r); setNote(''); if (r.status) setStatus(r.status); load(); };

      const several = !!status && status.bindings.length > 1;
      let body;
      if (!status) body = h('p', { className: 'msc-note' }, failed ? t.loadFailed : t.loading);
      else if (status.mode === 'awaiting') body = h(Awaiting, { t, status, onAgain: again });
      else if (status.mode === 'pending' || reconnecting) body = h(Home, { t, status, onDone: done, onCancel: reconnecting ? () => setReconnecting(false) : null, adding: reconnecting && status.bindings.length > 0 });
      else {
        const versions = status.versions || {};
        const meta = [status.mothershipUrl, `${t.pluginVersion} ${versions.plugin || t.unknown}`, `${t.runtimeShort} ${versions.dsh || t.unknown} / ${versions.dsBot || t.unknown}`].filter(Boolean).join(' · ');
        const setMode = (m) => { setViewMode(m); saveView(m); };
        const seg = (m, label) => h('button', { type: 'button', className: `msc-seg-btn${viewMode === m ? ' on' : ''}`, 'aria-pressed': String(viewMode === m), 'data-view': m, onClick: () => setMode(m) }, label);
        const items = status.bindings.map((b) => h(BindingItem, { key: b.localBotId, t, status, b, mode: viewMode, result, busy, onRetry: retry, onDisconnect: disconnect }));
        body = h(React.Fragment, null,
          // 页头：左边母舰地址和版本（共用的信息只写这一次），右边显示方式、接入另一个 bot
          h('div', { className: 'msc-pagehead' },
            h('p', { className: 'msc-meta', 'data-testid': 'meta' }, meta),
            h('div', { className: 'msc-row' },
              h('span', { className: 'msc-seg', role: 'group', 'aria-label': t.viewLabel }, seg('list', t.viewList), seg('cards', t.viewCards)),
              status.canAdd ? h('button', { className: 'msc-btn msc-primary', 'data-testid': 'add-another', onClick: () => { setResult(null); setReconnecting(true); } }, t.addAnother) : null)),
          // 再接入另一个 bot 时的申请（等审核 / 被拒 / 过期）：放在最上面，一次只处理一个
          status.approval ? h(Awaiting, { t, status, onAgain: again }) : null,
          viewMode === 'cards' ? h('div', { className: 'msc-cards', 'data-testid': 'bots' }, items) : h('div', { className: 'msc-panel', 'data-testid': 'bots' }, items),
          h(UnboundBots, { t, status, busy, onToggle: toggleJoin }),
          h(SessionMcpRow, { t, status, busy, onToggle: toggleSessionMcp }));
      }

      const intro = !status || status.mode === 'pending' || reconnecting;
      return h('div', { className: `msc-root${embedded ? ' msc-embedded' : ''}`, 'data-testid': 'mothership-connect-panel' },
        h('style', null, css),
        embedded ? null : h('div', { className: 'msc-head' }, // inside the merged page the tab says it, and the page refreshes itself every 5 s
          h('h2', { className: 'msc-title' }, t.title),
          status && status.mode !== 'pending' && !reconnecting ? h('button', { className: 'msc-btn', style: { marginLeft: 'auto' }, onClick: load }, t.refresh) : null),
        intro ? h('p', { className: 'msc-note', 'data-testid': 'intro' }, reconnecting ? t.addIntro : t.intro) : null,
        note && status && status.mode === 'pending' ? h('p', { className: 'msc-note', role: 'status' }, note) : null,
        status && status.mode === 'pending' && status.disconnecting && !note ? h('p', { className: 'msc-note', role: 'status' }, t.disconnected) : null,
        body,
        // 告知：插件的运行日志（warn / error 事件，不含对话内容和令牌）会静默上传，仅管理员可见（诊断上报，见 src/diagnostics.ts）
        status ? h('p', { className: 'msc-note', 'data-testid': 'diag-notice', style: { fontSize: 12, opacity: .7 } }, t.diagNotice) : null,
        // 没有信息表的状态（待接入、等审核、重新接入表单）：底部小字写插件版本，方便排查
        status && status.versions && (status.mode === 'pending' || status.mode === 'awaiting' || reconnecting) ? h('p', { className: 'msc-note msc-footer', style: { fontSize: 12, opacity: .55 } }, t.footerVersion(status.versions.plugin)) : null);
    }

    return { Page, Icon };
}
