// Browser half: one sidebar entry and one main panel that opens the mothership admin page.
// Plain JavaScript (no build step). React comes from the host's module table.
//
// Row config (cordis.patch.yml), read by the Host half (index.js) and published on CONFIG_ROUTE, which this panel fetches
// (DSH does not hand the row config to a browser half):
//   adminUrl: http://127.0.0.1:18700/admin/   # http or https only
//   embed: false                              # true = show the page inside the panel (needs the mothership's
//                                             #   mothership.adminFrameAncestors to include this page's origin)
//
// Without adminUrl, the address can be typed into the panel once; it is then kept in this browser's localStorage.

const PANEL_ID = 'mothership-admin';
const STORAGE_KEY = 'dsh-plugin-mothership-admin.url';
const CONFIG_ROUTE = 'plugins-config/mothership-admin.json'; // relative to the page, same as the Host's route

const TEXT = {
  en: {
    label: 'Mothership admin',
    title: 'Mothership admin',
    open: 'Open in new window',
    reload: 'Reload',
    change: 'Change address',
    save: 'Save',
    cancel: 'Cancel',
    setupTitle: 'Where is the admin page?',
    setupHelp: 'Enter the address of your mothership admin page, for example http://127.0.0.1:18700/admin/. It is remembered in this browser only. To set it for everyone using this profile, put adminUrl in the plugin row of cordis.patch.yml.',
    invalid: 'Only http:// or https:// addresses are accepted.',
    embedNote: 'The page is embedded. If it stays blank, the mothership does not allow embedding from this page: add this page\'s origin to mothership.adminFrameAncestors in its config, or use "Open in new window".',
    newWindowNote: 'The admin page opens in its own window. Log in there with your admin token.',
  },
  zh: {
    label: '母舰管理后台',
    title: '母舰管理后台',
    open: '在新窗口打开',
    reload: '刷新',
    change: '修改地址',
    save: '保存',
    cancel: '取消',
    setupTitle: '管理页面在哪里？',
    setupHelp: '填母舰管理页面的地址，例如 http://127.0.0.1:18700/admin/。只记在这个浏览器里；想让用这个 profile 的所有人都生效，把 adminUrl 写进 cordis.patch.yml 里这个插件那一行。',
    invalid: '只接受 http:// 或 https:// 开头的地址。',
    embedNote: '页面嵌在这里。如果一直空白，是母舰不允许从这个页面嵌入：把本页面的来源加到母舰配置的 mothership.adminFrameAncestors，或者用「在新窗口打开」。',
    newWindowNote: '管理页面在单独的窗口里打开，用管理员令牌登录。',
  },
};

const pick = () => {
  const lang = (typeof navigator !== 'undefined' && navigator.language) || 'en';
  return lang.toLowerCase().startsWith('zh') ? TEXT.zh : TEXT.en;
};

/** Returns a normalised http(s) URL string, or null. */
function parseAdminUrl(value) {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (!text) return null;
  let url;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.username || url.password) return null; // never carry credentials in the address
  return url.toString();
}

const readSaved = () => {
  try {
    return parseAdminUrl(localStorage.getItem(STORAGE_KEY));
  } catch {
    return null;
  }
};
const writeSaved = (url) => {
  try {
    localStorage.setItem(STORAGE_KEY, url);
  } catch {
    // private mode etc.: the address is simply not remembered
  }
};

const css = `
.msa-root { box-sizing: border-box; height: 100%; display: flex; flex-direction: column; gap: 12px; padding: 16px 20px; color: var(--dsw-alias-color-text, inherit); font: inherit; }
.msa-root * { box-sizing: border-box; }
.msa-head { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.msa-title { margin: 0; font-size: 18px; font-weight: 600; }
.msa-url { opacity: .7; font-size: 13px; word-break: break-all; }
.msa-actions { display: flex; gap: 8px; margin-left: auto; flex-wrap: wrap; }
.msa-btn { font: inherit; font-size: 13px; padding: 6px 12px; border-radius: 8px; border: 1px solid var(--dsw-alias-color-border, rgba(127,127,127,.4)); background: transparent; color: inherit; cursor: pointer; }
.msa-btn:hover { background: var(--dsw-alias-color-hover, rgba(127,127,127,.12)); }
.msa-primary { background: var(--dsw-alias-color-accent, #247bbf); border-color: transparent; color: #fff; }
.msa-primary:hover { background: var(--dsw-alias-color-accent, #247bbf); filter: brightness(1.1); }
.msa-note { margin: 0; font-size: 13px; opacity: .75; line-height: 1.5; }
.msa-input { font: inherit; font-size: 14px; padding: 8px 10px; width: min(520px, 100%); border-radius: 8px; border: 1px solid var(--dsw-alias-color-border, rgba(127,127,127,.4)); background: transparent; color: inherit; }
.msa-error { color: #d14343; font-size: 13px; margin: 0; }
.msa-frame { flex: 1; min-height: 320px; width: 100%; border: 1px solid var(--dsw-alias-color-border, rgba(127,127,127,.4)); border-radius: 8px; background: #fff; }
`;

window.__ModuleLoader__.load({
  id: 'dsh-plugin-mothership-admin',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    function Icon({ size }) {
      const s = size || 20;
      return h('svg', { viewBox: '0 0 24 24', width: s, height: s, fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
        h('rect', { x: 3, y: 4, width: 18, height: 13, rx: 2 }),
        h('path', { d: 'M7 13l3-3.5 2.5 2 3.5-4 2 2.5' }),
        h('path', { d: 'M9 21h6' }));
    }

    function Setup({ t, initial, onSave, onCancel }) {
      const [value, setValue] = React.useState(initial || '');
      const [error, setError] = React.useState('');
      const submit = (event) => {
        event.preventDefault();
        const url = parseAdminUrl(value);
        if (!url) return setError(t.invalid);
        writeSaved(url);
        onSave(url);
      };
      return h('form', { onSubmit: submit, style: { display: 'flex', flexDirection: 'column', gap: 10 } },
        h('h3', { className: 'msa-title' }, t.setupTitle),
        h('p', { className: 'msa-note' }, t.setupHelp),
        h('input', { className: 'msa-input', type: 'url', value, placeholder: 'http://127.0.0.1:18700/admin/', onChange: (e) => { setValue(e.target.value); setError(''); }, autoFocus: true, 'aria-label': t.setupTitle }),
        error ? h('p', { className: 'msa-error', role: 'alert' }, error) : null,
        h('div', { style: { display: 'flex', gap: 8 } },
          h('button', { type: 'submit', className: 'msa-btn msa-primary' }, t.save),
          onCancel ? h('button', { type: 'button', className: 'msa-btn', onClick: onCancel }, t.cancel) : null));
    }

    /** Host-published settings; null while loading, {} when the route is unreachable. */
    function useHostConfig() {
      const [cfg, setCfg] = React.useState(null);
      React.useEffect(() => {
        let alive = true;
        const done = (value) => { if (alive) setCfg(value); };
        try {
          fetch(new URL(CONFIG_ROUTE, document.baseURI).toString(), { cache: 'no-store' })
            .then((r) => (r.ok ? r.json() : {}))
            .then((j) => done(j && typeof j === 'object' ? j : {}), () => done({}));
        } catch {
          done({});
        }
        return () => { alive = false; };
      }, []);
      return cfg;
    }

    function Page() {
      const t = pick();
      const host = useHostConfig();
      const [saved, setSaved] = React.useState(readSaved());
      const [editing, setEditing] = React.useState(false);
      const [nonce, setNonce] = React.useState(0);
      if (host === null) return h('div', { className: 'msa-root', 'data-testid': 'mothership-admin-panel' }, h('style', null, css));
      const fromConfig = parseAdminUrl(host.adminUrl);
      const embed = !!host.embed;
      const url = fromConfig || saved;
      const open = () => { window.open(url, '_blank', 'noopener,noreferrer'); };
      return h('div', { className: 'msa-root', 'data-testid': 'mothership-admin-panel' },
        h('style', null, css),
        !url || editing
          ? h(Setup, { t, initial: url || '', onSave: (u) => { setSaved(u); setEditing(false); }, onCancel: url ? () => setEditing(false) : null })
          : [
            h('div', { className: 'msa-head', key: 'head' },
              h('h2', { className: 'msa-title' }, t.title),
              h('span', { className: 'msa-url' }, url),
              h('div', { className: 'msa-actions' },
                embed ? h('button', { className: 'msa-btn', onClick: () => setNonce(nonce + 1) }, t.reload) : null,
                !fromConfig ? h('button', { className: 'msa-btn', onClick: () => setEditing(true) }, t.change) : null,
                h('button', { className: 'msa-btn msa-primary', onClick: open }, t.open))),
            h('p', { className: 'msa-note', key: 'note' }, embed ? t.embedNote : t.newWindowNote),
            embed ? h('iframe', { key: 'frame' + nonce, className: 'msa-frame', src: url, title: t.title, referrerPolicy: 'no-referrer', sandbox: 'allow-scripts allow-same-origin allow-forms allow-popups' }) : null,
          ]);
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist', id: PANEL_ID, order: 90, label: () => pick().label,
        }, Icon));
        ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main', key: PANEL_ID,
        }, Page));
      },
    };
  },
});
