// A round button in DS Bot's own bottom-left button row (next to its gear and plug), opening this plugin's tab in the right sidebar.
// Why not the host's `sidebar.footer.action` slot: DS Bot collapses DSH's native sidebar to a 1 px column in its bot mode, so anything
// registered there is off screen, and DS Bot hides the left plugin list (CSS: nav[class*="_panelList"]{display:none}) — a member there sees
// no "母舰" entry. So this component sits in the `shell.overlay` slot, draws nothing there, and portals the button into DS Bot's row.
// It shows only when BOTH hold: the plugin list is hidden and DS Bot's row (`.bt-leftcol-foot`) exists. If DS Bot is redesigned and the
// row is gone, the button just disappears: nothing is guessed from fixed positions. Plain DSH and DS Bot's classic Agent mode show the
// plugin list, so they get no extra button.
import React from 'react';
import { createPortal } from 'react-dom';
import { getBrand, onBrandChange, panelText } from './text.js';
import css from './panel.module.css';

const ROW = '.bt-leftcol-foot';

/** Is the host's left plugin list in the DOM but hidden? (DS Bot's shell hides it; plain DSH and classic Agent mode show it.) */
export function panelListHidden() {
  try {
    const nav = document.querySelector('nav[class*="_panelList"]');
    return !!nav && getComputedStyle(nav).display === 'none';
  } catch {
    return false;
  }
}

/** DS Bot's button row, but only while the plugin list is hidden; otherwise null. */
export function findRow() {
  try {
    return panelListHidden() ? document.querySelector(ROW) : null;
  } catch {
    return null;
  }
}

/**
 * What the round button shows for the team's name (at most two characters, so it fits the 36 px circle):
 *  - Chinese / other non-Latin names: the first two characters ("星河协作台" → "星河"; a one-character name stays one);
 *  - Latin names: the initials of the first two words ("Star Team" → "ST"), a single word gives its first two letters ("Galaxy" → "Ga").
 * Characters are cut with Array.from, so an emoji is never split. An empty name gives "母舰".
 */
export function initials(name) {
  const text = String(name || '').trim();
  const chars = Array.from(text);
  if (!chars.length) return '母舰';
  if (!/^[A-Za-z0-9]/.test(text)) return chars.slice(0, 2).join('');
  const words = text.split(/[\s\-_.·]+/).filter(Boolean);
  if (words.length >= 2) return words.slice(0, 2).map((w) => Array.from(w)[0].toUpperCase()).join('');
  return chars.slice(0, 2).join('');
}

const CHECK_DELAY_MS = 150; // one look per burst of DOM changes
const SLOW_CHECK_MS = 3000; // a stylesheet switch that changes no node is caught here

export function createFooterButton(sidebar) {
  return function FooterButton() {
    const [, bump] = React.useState(0);
    const [row, setRow] = React.useState(null);
    const [can, setCan] = React.useState(() => sidebar.can());
    const [note, setNote] = React.useState('');
    React.useEffect(() => onBrandChange(() => bump((n) => n + 1)), []);
    React.useEffect(() => {
      let timer = 0;
      const check = () => {
        timer = 0;
        setRow((prev) => { const next = findRow(); return prev === next ? prev : next; });
        setCan(sidebar.can());
      };
      const soon = () => { if (!timer) timer = setTimeout(check, CHECK_DELAY_MS); };
      check();
      // DS Bot's row appears and disappears with its layout (and mode switches add / remove stylesheets): watch node changes, throttled.
      let observer;
      if (typeof MutationObserver === 'function' && typeof document !== 'undefined') {
        observer = new MutationObserver(soon);
        observer.observe(document.documentElement, { childList: true, subtree: true });
      }
      const slow = setInterval(check, SLOW_CHECK_MS);
      return () => {
        if (observer) observer.disconnect();
        clearInterval(slow);
        if (timer) clearTimeout(timer);
      };
    }, []);
    React.useEffect(() => {
      if (!note) return undefined;
      const timer = setTimeout(() => setNote(''), 4000);
      return () => clearTimeout(timer);
    }, [note]);
    if (!row || !can || !row.isConnected) return null;
    const t = panelText();
    const label = t.openSidebarItem(getBrand());
    const face = initials(getBrand() || t.tab);
    const press = () => { const r = sidebar.open(); setNote(r.ok ? '' : t.footerNote); };
    return createPortal(
      <span className={css.footerWrap}>
        <button type="button" className={`${css.footerEntry} bt-account`} data-testid="footer-entry" aria-label={label} title={label} onClick={press}>
          <span className={`${css.footerFace}${Array.from(face).length > 1 ? ` ${css.footerFaceTwo}` : ''} bt-you`} aria-hidden="true">{face}</span>
        </button>
        {note ? <span className={css.footerNote} role="status" data-testid="footer-note">{note}</span> : null}
      </span>,
      row
    );
  };
}
