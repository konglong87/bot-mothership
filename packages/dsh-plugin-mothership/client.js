// Browser half: a sidebar entry and a main panel "接入母舰 / Connect to the mothership".
// Plain JavaScript (no build step). React comes from the host's module table.
//
// The panel talks to the Host half (src/web.ts) through four small same-origin routes:
//   GET  plugins-config/mothership-connect/status     page state (never any token)
//   POST plugins-config/mothership-connect/check      { apiToken? }                list the local DS Bot bots
//   POST plugins-config/mothership-connect/connect    { invite, apiToken?, botId } connect
//   POST plugins-config/mothership-connect/finish     {}                           retry the last step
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
    inviteLabel: '1. 母舰邀请链接',
    inviteHelp: '向你们的管理员要一个邀请链接，整条粘贴到这里（形如 https://…/join/msi_…）。',
    tokenLabel: '2. DS Bot 的令牌',
    tokenHelp: '在 DS Bot 里：设置 → Connect → API，打开 API，新建令牌，名字填「母舰」，权限勾 read、message、memory:write；把新建出来的令牌粘贴到这里。令牌只保存在这台电脑上，以后不会再显示。',
    tokenSaved: '已保存（不显示），不用重填',
    tokenPlaceholder: '粘贴令牌',
    botLabel: '3. 选择要接入的 bot',
    botHelp: '默认是你的主 bot。先填好上面的令牌，再点「检查令牌」。',
    check: '检查令牌',
    checking: '正在检查……',
    botNone: '（先检查令牌）',
    mainTag: '（主 bot）',
    connect: '接入',
    connecting: '正在接入，请稍等……',
    cancel: '取消',
    retry: '再试一次',
    reconnect: '重新接入',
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
    done: '接入成功！',
  },
  en: {
    label: 'Connect to Mothership',
    title: 'Connect to the mothership',
    intro: 'Connect your own DS Bot to your team\'s mothership so colleagues\' bots can message it and share files. You only do this once.',
    loading: 'Loading…',
    loadFailed: 'Cannot read the status right now. Please reload the page later.',
    refresh: 'Refresh',
    inviteLabel: '1. Mothership invite link',
    inviteHelp: 'Ask your admin for an invite link and paste it here (looks like https://…/join/msi_…).',
    tokenLabel: '2. DS Bot token',
    tokenHelp: 'In DS Bot: Settings → Connect → API, turn the API on, create a token named "Mothership" with permissions read, message and memory:write, then paste it here. It is stored on this computer only and is never shown again.',
    tokenSaved: 'Saved (hidden); no need to enter it again',
    tokenPlaceholder: 'Paste the token',
    botLabel: '3. Pick the bot to connect',
    botHelp: 'Your main bot is the default. Enter the token above first, then press "Check token".',
    check: 'Check token',
    checking: 'Checking…',
    botNone: '(check the token first)',
    mainTag: ' (main bot)',
    connect: 'Connect',
    connecting: 'Connecting, please wait…',
    cancel: 'Cancel',
    retry: 'Try again',
    reconnect: 'Connect again',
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
    done: 'Connected!',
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
        case 'pending-restart': return { title: t.pendingTitle, badge: online ? t.pendingBadge : t.offline, cls: 'msc-badge', note: t.pendingNote };
        case 'missing': return { title: t.connectedTitle, badge: t.toolsBadge, cls: 'msc-badge msc-badge-bad', note: t.capMissing, retry: true };
        case 'error': return { title: t.connectedTitle, badge: t.toolsBadge, cls: 'msc-badge msc-badge-bad', note: t.capError(b.capabilityNote), retry: true };
        case 'ready': return { title: t.connectedTitle, badge: online ? t.online : t.offline, cls: online ? 'msc-badge msc-badge-ok' : 'msc-badge', note: '' };
        default: return { title: t.connectedTitle, badge: t.unknownBadge, cls: 'msc-badge', note: t.capUnknown };
      }
    }

    function ConnectForm({ t, status, onDone, onCancel }) {
      const [invite, setInvite] = React.useState('');
      const [token, setToken] = React.useState('');
      const [bots, setBots] = React.useState([]);
      const [botId, setBotId] = React.useState('');
      const [busy, setBusy] = React.useState('');
      const [error, setError] = React.useState('');
      const [info, setInfo] = React.useState('');
      const hasSavedToken = !!(status && status.hasApiToken);
      const canCheck = !busy && (token.trim() || hasSavedToken);

      const check = async () => {
        setBusy('check'); setError(''); setInfo('');
        const r = await call('check', { apiToken: token.trim() || undefined }, t.loadFailed);
        setBusy('');
        if (!r.ok) { setBots([]); setBotId(''); return setError(r.message || t.loadFailed); }
        setBots(r.bots || []);
        const main = (r.bots || []).find((b) => b.isMain) || (r.bots || [])[0];
        setBotId(main ? main.id : '');
      };

      // A saved token (kept from an earlier connect) lets the bot list load straight away.
      React.useEffect(() => { if (hasSavedToken) check(); }, [hasSavedToken]);

      const submit = async (event) => {
        event.preventDefault();
        setBusy('connect'); setError(''); setInfo('');
        const r = await call('connect', { invite: invite.trim(), apiToken: token.trim() || undefined, botId }, t.loadFailed);
        setBusy('');
        if (!r.ok) return setError(r.message || t.loadFailed);
        setToken('');
        setInvite('');
        onDone(r);
      };

      return h('form', { onSubmit: submit, className: 'msc-root-form', style: { display: 'flex', flexDirection: 'column', gap: 14 } },
        h('div', { className: 'msc-field' },
          h('label', { className: 'msc-label', htmlFor: 'msc-invite' }, t.inviteLabel),
          h('input', { id: 'msc-invite', className: 'msc-input', type: 'text', value: invite, autoComplete: 'off', spellCheck: false, placeholder: 'https://…/join/msi_…', onChange: (e) => { setInvite(e.target.value); setError(''); } }),
          h('p', { className: 'msc-note' }, t.inviteHelp)),
        h('div', { className: 'msc-field' },
          h('label', { className: 'msc-label', htmlFor: 'msc-token' }, t.tokenLabel),
          h('input', { id: 'msc-token', className: 'msc-input', type: 'password', value: token, autoComplete: 'off', spellCheck: false, placeholder: hasSavedToken ? t.tokenSaved : t.tokenPlaceholder, onChange: (e) => { setToken(e.target.value); setError(''); } }),
          h('p', { className: 'msc-note' }, t.tokenHelp)),
        h('div', { className: 'msc-field' },
          h('label', { className: 'msc-label', htmlFor: 'msc-bot' }, t.botLabel),
          h('div', { className: 'msc-row' },
            h('select', { id: 'msc-bot', className: 'msc-input', style: { width: 'auto', minWidth: 200 }, value: botId, disabled: bots.length === 0, onChange: (e) => setBotId(e.target.value) },
              bots.length === 0 ? h('option', { value: '' }, t.botNone) : bots.map((b) => h('option', { key: b.id, value: b.id }, b.name + (b.isMain ? t.mainTag : '')))),
            h('button', { type: 'button', className: 'msc-btn', disabled: !canCheck, onClick: check }, busy === 'check' ? t.checking : t.check)),
          h('p', { className: 'msc-note' }, t.botHelp)),
        error ? h('p', { className: 'msc-error', role: 'alert' }, error) : null,
        info ? h('p', { className: 'msc-ok' }, info) : null,
        h('div', { className: 'msc-row' },
          h('button', { type: 'submit', className: 'msc-btn msc-primary', disabled: !!busy || !invite.trim() || !botId || !(token.trim() || hasSavedToken) }, busy === 'connect' ? t.connecting : t.connect),
          onCancel ? h('button', { type: 'button', className: 'msc-btn', onClick: onCancel }, t.cancel) : null));
    }

    function StatusCard({ t, status, result, busy, onRetry, onReconnect }) {
      const b = status.bindings[0];
      const managed = status.mode === 'managed';
      const v = stateView(t, b);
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
          h('dt', null, t.token), h('dd', null, b.tokenDaysLeft === null ? t.neverExpires : t.daysLeft(b.tokenDaysLeft))) : null,
        managed ? h('p', { className: 'msc-note' }, t.managedNote) : h('div', { className: 'msc-row' },
          v.retry ? h('button', { className: 'msc-btn msc-primary', disabled: busy, onClick: onRetry }, t.retry) : null,
          h('button', { className: 'msc-btn', onClick: onReconnect }, t.reconnect)));
    }

    function Page() {
      const t = pick();
      const [status, setStatus] = React.useState(null);
      const [failed, setFailed] = React.useState(false);
      const [reconnecting, setReconnecting] = React.useState(false);
      const [result, setResult] = React.useState(null);
      const [busy, setBusy] = React.useState(false);

      const load = React.useCallback(async () => {
        const s = await call('status', undefined, t.loadFailed);
        if (s && Array.isArray(s.bindings)) { setStatus(s); setFailed(false); } else setFailed(true);
      }, []);

      React.useEffect(() => {
        load();
        const timer = setInterval(load, 5000);
        return () => clearInterval(timer);
      }, [load]);

      const retry = async () => {
        setBusy(true);
        const r = await call('finish', {}, t.loadFailed);
        setBusy(false);
        setResult(r);
        if (r.status) setStatus(r.status);
      };

      let body;
      if (!status) body = h('p', { className: 'msc-note' }, failed ? t.loadFailed : t.loading);
      else if (status.mode === 'pending' || reconnecting) {
        body = h(ConnectForm, { t, status, onCancel: reconnecting ? () => setReconnecting(false) : null, onDone: (r) => { setReconnecting(false); setResult(r); if (r.status) setStatus(r.status); load(); } });
      } else body = h(StatusCard, { t, status, result, busy, onRetry: retry, onReconnect: () => { setResult(null); setReconnecting(true); } });

      return h('div', { className: 'msc-root', 'data-testid': 'mothership-connect-panel' },
        h('style', null, css),
        h('div', { className: 'msc-head' },
          h('h2', { className: 'msc-title' }, t.title),
          status && status.mode !== 'pending' && !reconnecting ? h('button', { className: 'msc-btn', style: { marginLeft: 'auto' }, onClick: load }, t.refresh) : null),
        !status || status.mode === 'pending' || reconnecting ? h('p', { className: 'msc-note' }, reconnecting ? t.reconnectNote : t.intro) : null,
        body);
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
