// Browser half: a sidebar entry and a main panel "接入母舰 / Connect to the mothership".
// Plain JavaScript (no build step). React comes from the host's module table.
//
// The panel talks to the Host half (src/web.ts) through small same-origin routes (never any token in a reply):
//   GET  plugins-config/mothership-connect/status       page state
//   POST plugins-config/mothership-connect/info         { mothershipUrl? }    public info (roles) for "apply to join"
//   POST plugins-config/mothership-connect/connect      { invite, botId?, personName?, apiToken? }
//   POST plugins-config/mothership-connect/apply        { mothershipUrl?, personName, role?, botId?, apiToken? }
//   POST plugins-config/mothership-connect/cancel       {}                    give up waiting / apply again
//   POST plugins-config/mothership-connect/disconnect   {}
//   POST plugins-config/mothership-connect/finish       {}                    retry the last step
//   GET  plugins-config/mothership-connect/prompts                            what was uploaded recently (own items only) + the team switch
//   POST plugins-config/mothership-connect/prompt-log   { enabled }           member's switch for uploading what they say to the bot
// Relative URLs on purpose: the desktop app serves the page from its own scheme and forwards these paths to its Host.
//
// Texts are for non-technical members: short sentences, no YAML, no command line, no jargon.

const PANEL_ID = 'mothership-connect';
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
    plTitle: '提示词记录',
    plBanner: '你对 bot 说的话会上传到母舰，供管理员做周总结；AI 的回答不会上传。',
    plDetail: '只上传你亲手打的字（图片只记「[图片]」）；手机号、身份证号、银行卡号、像密钥的串会先在这台电脑上隐藏；每条最多 2000 字；母舰默认保留 90 天后自动删除（管理员可改）；只有管理员能看。',
    plToggle: '把我对 bot 说的话上传到母舰（默认开启）',
    plOff: '已关闭：不会上传任何内容。关着期间打的字，重新打开后也不会补传。',
    plConfigOff: '这台电脑的插件配置里关闭了提示词记录：不读取你的对话，也不会上传。',
    plUnverified: (v) => `你的 DS Bot 版本（${v || '未知'}）还没有验证过，提示词记录不会开启：不读取你的对话，也不会上传。`,
    plTeamOff: '母舰管理员关闭了团队的提示词记录，现在不会上传。',
    plUnsupported: '这个母舰还不支持提示词记录，现在不会上传。',
    plRecent: '最近被上传的内容（最近 20 条）',
    plEmpty: '还没有上传过内容。',
    plLoadFailed: '暂时取不到最近上传的内容，稍后再看。',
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
    plTitle: 'Prompt log',
    plBanner: 'What you say to your bot is uploaded to the mothership for the admin\'s weekly summary; the AI\'s answers are not uploaded.',
    plDetail: 'Only what you typed yourself is uploaded (images are recorded as "[image]"). Phone numbers, ID numbers, bank card numbers and key-like strings are hidden on this computer first; each message is cut at 2000 characters; the mothership deletes them after 90 days by default (admins can change this); only admins can read them.',
    plToggle: 'Upload what I say to my bot to the mothership (on by default)',
    plOff: 'Off: nothing is uploaded. What you type while it is off is not uploaded later either.',
    plConfigOff: 'The plugin configuration on this computer turns the prompt log off: your conversations are not read and nothing is uploaded.',
    plUnverified: (v) => `Your DS Bot version (${v || 'unknown'}) has not been verified, so the prompt log stays off: your conversations are not read and nothing is uploaded.`,
    plTeamOff: 'The mothership admin turned the team\'s prompt log off; nothing is uploaded right now.',
    plUnsupported: 'This mothership does not support the prompt log yet; nothing is uploaded right now.',
    plRecent: 'Recently uploaded (last 20)',
    plEmpty: 'Nothing has been uploaded yet.',
    plLoadFailed: 'Cannot load the recently uploaded items right now; try again later.',
  },
};

const pick = () => {
  const lang = (typeof navigator !== 'undefined' && navigator.language) || 'en';
  return lang.toLowerCase().startsWith('zh') ? TEXT.zh : TEXT.en;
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

const css = `
.msc-root { box-sizing: border-box; height: 100%; overflow: auto; display: flex; flex-direction: column; gap: 14px; padding: 16px 20px; color: var(--dsw-alias-color-text, inherit); font: inherit; max-width: 720px; }
.msc-root * { box-sizing: border-box; }
.msc-title { margin: 0; font-size: 18px; font-weight: 600; }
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
.msc-card { border: 1px solid var(--dsw-alias-color-border, rgba(127,127,127,.4)); border-radius: 10px; padding: 12px 16px; display: flex; flex-direction: column; gap: 8px; }
.msc-head { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.msc-badge { font-size: 12px; padding: 2px 8px; border-radius: 999px; background: rgba(127,127,127,.18); }
.msc-badge-ok { background: rgba(46,157,91,.2); color: #2e9d5b; }
.msc-badge-bad { background: rgba(209,67,67,.18); color: #d14343; }
.msc-kv { display: grid; grid-template-columns: 9em 1fr; gap: 4px 12px; font-size: 14px; }
.msc-kv dt { opacity: .7; margin: 0; }
.msc-kv dd { margin: 0; word-break: break-all; }
.msc-big { display: flex; gap: 12px; flex-wrap: wrap; }
.msc-bigbtn { flex: 1 1 220px; text-align: left; font: inherit; padding: 18px 20px; border-radius: 12px; border: 1px solid var(--dsw-alias-color-border, rgba(127,127,127,.4)); background: transparent; color: inherit; cursor: pointer; display: flex; flex-direction: column; gap: 6px; }
.msc-bigbtn:hover { background: var(--dsw-alias-color-hover, rgba(127,127,127,.12)); }
.msc-bigbtn strong { font-size: 16px; }
.msc-bigbtn span { font-size: 13px; opacity: .75; line-height: 1.5; }
.msc-banner { margin: 0; padding: 10px 14px; border-radius: 8px; background: rgba(36,123,191,.14); border: 1px solid rgba(36,123,191,.45); font-size: 14px; font-weight: 600; line-height: 1.5; }
.msc-check { display: flex; gap: 8px; align-items: center; font-size: 14px; cursor: pointer; }
.msc-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; max-height: 320px; overflow: auto; }
.msc-list li { display: grid; grid-template-columns: 10em 1fr; gap: 10px; font-size: 13px; line-height: 1.5; }
.msc-list time { opacity: .65; white-space: nowrap; }
.msc-list span { word-break: break-word; white-space: pre-wrap; }
.msc-adv summary { cursor: pointer; font-size: 13px; opacity: .8; }
`;

window.__ModuleLoader__.load({
  id: 'dsh-plugin-mothership',
  factory(require) {
    const React = require('react');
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
    function BotPick({ t, status, botId, setBotId }) {
      const bots = status.bots || [];
      if (bots.length <= 1) return null;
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

    function InviteForm({ t, status, onDone, onBack }) {
      const [invite, setInvite] = React.useState('');
      const [person, setPerson] = React.useState('');
      const [needName, setNeedName] = React.useState(false);
      const [token, setToken] = React.useState('');
      const [botId, setBotId] = useBot(status);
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
        h(BotPick, { t, status, botId, setBotId }),
        h(TokenPart, { t, status, token, setToken }));
    }

    function ApplyForm({ t, status, onDone, onBack }) {
      const preset = status.presetUrl || '';
      const [mothership, setMothership] = React.useState('');
      const [person, setPerson] = React.useState('');
      const [role, setRole] = React.useState('');
      const [roles, setRoles] = React.useState([]);
      const [applyOff, setApplyOff] = React.useState(false);
      const [token, setToken] = React.useState('');
      const [botId, setBotId] = useBot(status);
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
        h(BotPick, { t, status, botId, setBotId }),
        h(TokenPart, { t, status, token, setToken }),
        preset ? h('details', { className: 'msc-adv' },
          h('summary', null, t.advanced),
          h('div', { className: 'msc-field', style: { marginTop: 8 } },
            h('label', { className: 'msc-label', htmlFor: 'msc-ms' }, t.mothershipLabel),
            h('input', { id: 'msc-ms', className: 'msc-input', type: 'text', value: mothership, autoComplete: 'off', spellCheck: false, placeholder: preset, onChange: (e) => setMothership(e.target.value), onBlur: () => loadRoles(mothership.trim() || preset) }))) : null);
    }

    function Home({ t, status, onDone, onCancel }) {
      const [view, setView] = React.useState('home');
      const [applyOn, setApplyOn] = React.useState(true);
      // 预置了母舰地址就先问一下开不开放申请：不开放就不显示「申请加入」
      React.useEffect(() => {
        if (!status.presetUrl) return;
        let alive = true;
        call('info', { mothershipUrl: status.presetUrl }, '').then((r) => { if (alive && r && r.applyEnabled === false) setApplyOn(false); });
        return () => { alive = false; };
      }, [status.presetUrl]);
      if (view === 'invite') return h(InviteForm, { t, status, onDone, onBack: () => setView('home') });
      if (view === 'apply') return h(ApplyForm, { t, status, onDone, onBack: () => setView('home') });
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 14 } },
        h('div', { className: 'msc-big' },
          h('button', { type: 'button', className: 'msc-bigbtn', onClick: () => setView('invite') }, h('strong', null, t.haveInvite), h('span', null, t.haveInviteHelp)),
          applyOn ? h('button', { type: 'button', className: 'msc-bigbtn', onClick: () => setView('apply') }, h('strong', null, t.applyJoin), h('span', null, t.applyJoinHelp)) : null),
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

    function StatusCard({ t, status, result, busy, onRetry, onReconnect, onDisconnect }) {
      const b = status.bindings[0];
      const managed = status.mode === 'managed';
      const v = stateView(t, b);
      const [confirming, setConfirming] = React.useState(false);
      return h('div', { className: 'msc-card' },
        h('div', { className: 'msc-head' },
          h('h3', { className: 'msc-title' }, managed ? t.managedTitle : v.title),
          h('span', { className: v.cls }, v.badge)),
        v.note ? h('p', { className: v.retry ? 'msc-warn' : 'msc-note', role: 'status' }, v.note) : null,
        // 成功的结果不再另说一遍（状态标签已经说了）；只有失败才显示
        result && !result.ok && result.message ? h('p', { className: 'msc-error', role: 'alert' }, result.message) : null,
        b ? h('dl', { className: 'msc-kv' },
          h('dt', null, t.mothership), h('dd', null, status.mothershipUrl),
          h('dt', null, t.bot), h('dd', null, b.localBotName),
          h('dt', null, t.botIdLabel), h('dd', null, b.motherBotId),
          h('dt', null, t.owner), h('dd', null, b.ownerName || b.owner),
          h('dt', null, t.role), h('dd', null, b.role),
          h('dt', null, t.token), h('dd', null, b.tokenDaysLeft === null ? t.neverExpires : t.daysLeft(b.tokenDaysLeft)),
          h('dt', null, t.pluginVersion), h('dd', null, (status.versions && status.versions.plugin) || t.unknown),
          h('dt', null, t.runtimeVersions), h('dd', null, `${(status.versions && status.versions.dsh) || t.unknown} / ${(status.versions && status.versions.dsBot) || t.unknown}`)) : null,
        managed ? h('p', { className: 'msc-note' }, t.managedNote)
          : confirming ? h('div', { className: 'msc-warn', role: 'alertdialog' },
            h('p', { style: { margin: '0 0 8px' } }, t.disconnectAsk),
            h('div', { className: 'msc-row' },
              h('button', { className: 'msc-btn msc-primary', disabled: busy, onClick: () => { setConfirming(false); onDisconnect(); } }, t.disconnectYes),
              h('button', { className: 'msc-btn', onClick: () => setConfirming(false) }, t.cancel)))
          : h('div', { className: 'msc-row' },
            v.retry ? h('button', { className: 'msc-btn msc-primary', disabled: busy, onClick: onRetry }, t.retry) : null,
            h('button', { className: 'msc-btn', onClick: onReconnect }, t.reconnect),
            h('button', { className: 'msc-btn', onClick: () => setConfirming(true) }, t.disconnect)));
    }

    /** 提示词记录：说清楚传什么、不传什么；成员自己的开关（默认开）；自己最近被上传的 20 条。 */
    function PromptLogCard({ t, status }) {
      const pl = status.promptLog;
      const [view, setView] = React.useState(null);
      const [enabled, setEnabled] = React.useState(pl ? pl.enabled : true);
      const [busy, setBusy] = React.useState(false);
      React.useEffect(() => { if (pl) setEnabled(pl.enabled); }, [pl && pl.enabled]);
      const active = !!pl && pl.configEnabled && pl.dsBotVerified;
      const loadRecent = React.useCallback(async () => {
        const r = await call('prompts', undefined, t.plLoadFailed);
        setView(r && typeof r === 'object' ? r : null);
      }, []);
      React.useEffect(() => {
        if (!active) return undefined;
        loadRecent();
        const timer = setInterval(loadRecent, 15000);
        return () => clearInterval(timer);
      }, [active, loadRecent]);
      if (!pl) return null;
      const toggle = async (next) => {
        setEnabled(next);
        setBusy(true);
        const r = await call('prompt-log', { enabled: next }, t.loadFailed);
        setBusy(false);
        if (!r || !r.ok) setEnabled(!next);
        loadRecent();
      };
      const teamOff = !!view && view.supported && view.teamEnabled === false;
      const unsupported = !!view && view.ok && !view.supported;
      let head;
      if (!pl.configEnabled) head = h('p', { className: 'msc-note', role: 'status' }, t.plConfigOff);
      else if (!pl.dsBotVerified) head = h('p', { className: 'msc-note', role: 'status' }, t.plUnverified(pl.dsBotVersion));
      else head = h(React.Fragment, null,
        enabled && !teamOff && !unsupported ? h('p', { className: 'msc-banner', role: 'status', 'data-testid': 'prompt-log-banner' }, t.plBanner) : null,
        enabled && !teamOff && !unsupported ? h('p', { className: 'msc-note' }, t.plDetail) : null,
        enabled && teamOff ? h('p', { className: 'msc-note', role: 'status' }, t.plTeamOff) : null,
        enabled && unsupported ? h('p', { className: 'msc-note', role: 'status' }, t.plUnsupported) : null,
        h('label', { className: 'msc-check' },
          h('input', { type: 'checkbox', checked: enabled, disabled: busy, onChange: (e) => toggle(e.target.checked), 'data-testid': 'prompt-log-toggle' }),
          t.plToggle),
        !enabled ? h('p', { className: 'msc-note', role: 'status' }, t.plOff) : null);
      const items = active && view && view.supported && view.teamEnabled !== false ? view.items : null;
      return h('div', { className: 'msc-card', 'data-testid': 'prompt-log-card' },
        h('h3', { className: 'msc-title' }, t.plTitle),
        head,
        active && view && view.ok === false && view.message ? h('p', { className: 'msc-error', role: 'alert' }, view.message) : null,
        items ? h('div', { className: 'msc-field' },
          h('span', { className: 'msc-label' }, t.plRecent),
          items.length === 0 ? h('p', { className: 'msc-note' }, t.plEmpty)
            : h('ul', { className: 'msc-list' }, items.map((it, i) => h('li', { key: i }, h('time', null, new Date(it.at).toLocaleString()), h('span', null, it.text))))) : null);
    }

    function Page() {
      const t = pick();
      const [status, setStatus] = React.useState(null);
      const [failed, setFailed] = React.useState(false);
      const [reconnecting, setReconnecting] = React.useState(false);
      const [result, setResult] = React.useState(null);
      const [busy, setBusy] = React.useState(false);
      const [note, setNote] = React.useState('');

      const load = React.useCallback(async () => {
        const s = await call('status', undefined, t.loadFailed);
        if (s && Array.isArray(s.bindings)) { setStatus(s); setFailed(false); } else setFailed(true);
      }, []);

      React.useEffect(() => {
        load();
        const timer = setInterval(load, 5000);
        return () => clearInterval(timer);
      }, [load]);

      const act = async (name, after) => {
        setBusy(true);
        const r = await call(name, {}, t.loadFailed);
        setBusy(false);
        if (after) after(r);
        if (r.status) setStatus(r.status);
        else load();
        return r;
      };
      const retry = async () => setResult(await act('finish'));
      const disconnect = () => act('disconnect', (r) => { setResult(r); setNote(r.ok ? t.disconnected : ''); });
      const again = () => act('cancel', () => setResult(null));
      const done = (r) => { setReconnecting(false); setResult(r); setNote(''); if (r.status) setStatus(r.status); load(); };

      let body;
      if (!status) body = h('p', { className: 'msc-note' }, failed ? t.loadFailed : t.loading);
      else if (status.mode === 'awaiting') body = h(Awaiting, { t, status, onAgain: again });
      else if (status.mode === 'pending' || reconnecting) body = h(Home, { t, status, onDone: done, onCancel: reconnecting ? () => setReconnecting(false) : null });
      else body = h(React.Fragment, null,
        h(StatusCard, { t, status, result, busy, onRetry: retry, onDisconnect: disconnect, onReconnect: () => { setResult(null); setReconnecting(true); } }),
        status.bindings[0] ? h(PromptLogCard, { t, status }) : null);

      const intro = !status || status.mode === 'pending' || reconnecting;
      return h('div', { className: 'msc-root', 'data-testid': 'mothership-connect-panel' },
        h('style', null, css),
        h('div', { className: 'msc-head' },
          h('h2', { className: 'msc-title' }, t.title),
          status && status.mode !== 'pending' && !reconnecting ? h('button', { className: 'msc-btn', style: { marginLeft: 'auto' }, onClick: load }, t.refresh) : null),
        intro ? h('p', { className: 'msc-note' }, reconnecting ? t.reconnectNote : t.intro) : null,
        note && status && status.mode === 'pending' ? h('p', { className: 'msc-note', role: 'status' }, note) : null,
        status && status.mode === 'pending' && status.disconnecting && !note ? h('p', { className: 'msc-note', role: 'status' }, t.disconnected) : null,
        body,
        // 没有信息表的状态（待接入、等审核、重新接入表单）：底部小字写插件版本，方便排查
        status && status.versions && (status.mode === 'pending' || status.mode === 'awaiting' || reconnecting) ? h('p', { className: 'msc-note msc-footer', style: { fontSize: 12, opacity: .55 } }, t.footerVersion(status.versions.plugin)) : null);
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist', id: PANEL_ID, order: 89, label: () => pick().label,
        }, Icon));
        ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main', key: PANEL_ID,
        }, Page));
      },
    };
  },
});
