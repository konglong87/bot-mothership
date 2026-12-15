// Registers the "母舰" panel: in the host's native right sidebar when it has one, otherwise as a sidebar entry + main page.
import React from 'react';
import { Panel } from './Panel.jsx';
import { createController } from './controller.js';
import { createFooterButton } from './FooterButton.jsx';
import { createSidebarOpener } from './sidebar.js';
import { getBrand, onBrandChange, panelText, setBrand } from './text.js';

export const NATIVE_ID = 'mothership:panel';

function Icon({ size }) {
  const s = size || 16;
  return React.createElement('svg', { viewBox: '0 0 24 24', width: s, height: s, fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
    React.createElement('path', { d: 'M12 3v7' }), React.createElement('path', { d: 'M8 7l4 3 4-3' }), React.createElement('path', { d: 'M4 14h16l-2 5H6z' }));
}

/** The tab body: one controller per open tab, polling only while it is mounted. */
function TabBody() {
  const controller = React.useMemo(() => createController(), []);
  return React.createElement(Panel, { controller, place: 'right' });
}

/** The left-sidebar page: the same panel plus the 接入 tab (`connect` = { Page, fetchStatus } from the connect page). */
const mergedBody = (connect) => function MergedBody() {
  const controller = React.useMemo(() => createController(), []);
  return React.createElement(Panel, { controller, connect, place: 'left' });
};

const FALLBACK_ID = 'mothership-panel';
/** The id the separate 接入母舰 page had (1.0.x–1.1.0). It no longer has a sidebar entry of its own; its page key still opens the merged page. */
export const LEGACY_CONNECT_ID = 'mothership-connect';
const BRAND_POLL_MS = 20000;

/**
 * Where the panel lives, decided at run time:
 *  - always: a left sidebar entry (sidebar.panellist) plus a main page, showing the panel. DS Bot's own screens have no visible
 *    entry for the native right sidebar, so this one stays even when the native sidebar is available;
 *  - when the host also has the native right sidebar (`ctx.sidebarRightTabs`): a tab type "母舰" + its body + its title there as well.
 * Both show the very same panel; the left one also has the 接入 tab (the whole connect page).
 */
/** Ask the Host half (cheap, no network of its own) for the team's name once at load, so the sidebar labels are right before the panel is opened. */
function loadBrand() {
  if (typeof fetch !== 'function' || typeof document === 'undefined') return;
  try {
    fetch(new URL('plugins-config/mothership-panel/state', document.baseURI).toString(), { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((body) => { if (body && typeof body.brand === 'string') setBrand(body.brand); })
      .catch(() => {});
  } catch { /* no brand, the default text stays */ }
}

/** The pick value of the "open the sidebar" row (not a member id). */
const OPEN_SIDEBAR = '\u0000open-sidebar';

/**
 * "@" in the composer lists the members who are online (DSH's input-trigger service, `ctx.inputTriggers`). Picking one puts
 * "@<display name> " into the text; the bot then finds him with bot_directory({ name }) like any "@name" in a message.
 * Hosts without the service never call back, so nothing is registered there.
 * The last row of the group opens this plugin's tab in the right sidebar (when the host has one): it inserts nothing into the text.
 */
function registerMentions(ctx, sidebar) {
  const controller = createController();
  const norm = (v) => String(v || '').toLowerCase();
  ctx.inject(['inputTriggers'], (injected) => {
    const triggers = injected && typeof injected.get === 'function' ? injected.get('inputTriggers') : undefined;
    if (!triggers || typeof triggers.registerSource !== 'function') return undefined;
    const source = (name) => ({
      trigger: '@',
      name,
      async candidates(_session, req) {
        const members = await controller.members();
        const needle = norm(req && req.query).trim();
        const rows = members
          .filter((m) => m.member && !m.member.self && m.member.online && m.status.kind !== 'offline')
          .filter((m) => !needle || [m.title, m.member.owner, m.member.role].some((v) => norm(v).includes(needle)))
          .slice(0, 8)
          .map((m) => ({
            name: m.title,
            description: `${m.member.owner} · ${m.member.role}${m.status.kind === 'busy' ? ` · ${panelText().busyTag}` : ''}`,
            value: m.id,
          }));
        if (sidebar && sidebar.can()) rows.push({ name: panelText().openSidebarItem(getBrand()), description: panelText().openSidebarHint, value: OPEN_SIDEBAR });
        return rows;
      },
      onPick({ candidate }) {
        if (candidate.value === OPEN_SIDEBAR) {
          if (sidebar) sidebar.open();
          return { text: '' };
        }
        return { text: `@${candidate.name} ` };
      },
    });
    // The source's name is the title of its group in the menu ("Team members" / "<team name> members"). The team's name arrives
    // after load, so a changed name replaces the registration (never two at once).
    let dispose;
    const register = () => {
      if (dispose) { try { dispose(); } catch { /* already gone */ } }
      dispose = triggers.registerSource(source(panelText().mentionGroup(getBrand())));
    };
    register();
    const off = onBrandChange(register);
    return () => {
      off();
      if (dispose) { try { dispose(); } catch { /* already gone */ } }
    };
  });
}

export function registerPanel(ctx, opts = {}) {
  // A real host always has ctx.inject (it is how services are found); without it there is no host to place a panel in.
  if (typeof ctx.inject !== 'function') return;
  const connect = opts.connect;
  const sidebar = createSidebarOpener(ctx);
  const MainBody = connect ? mergedBody(connect) : TabBody;
  loadBrand();
  registerMentions(ctx, sidebar);
  // The host reads a sidebar entry's label when it is registered, so a changed team name registers the entry again (dispose first, never two at once).
  ctx.slots.inject('sidebar.panellist', () => {
    const register = () => ctx.slots.register({ name: 'sidebar.panellist', id: FALLBACK_ID, order: 88, label: () => panelText().tab }, Icon);
    let dispose = register();
    const off = onBrandChange(() => {
      if (dispose) { try { dispose(); } catch { /* already gone */ } }
      dispose = register();
    });
    // An admin changing the name shows up here by itself within tens of seconds, without opening the panel.
    const timer = typeof setInterval === 'function' ? setInterval(() => { if (typeof document === 'undefined' || document.visibilityState !== 'hidden') loadBrand(); }, BRAND_POLL_MS) : undefined;
    return () => {
      off();
      if (timer !== undefined) clearInterval(timer);
      if (dispose) { try { dispose(); } catch { /* already gone */ } }
    };
  });
  // A round button in DS Bot's bottom-left button row (DS Bot hides the left plugin list): it opens the right-sidebar tab. Shows itself only there.
  const FooterButton = createFooterButton(sidebar);
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({ name: 'shell.overlay', id: 'mothership-footer', order: 70 }, FooterButton));
  ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: FALLBACK_ID }, MainBody));
  // No second entry: the old 接入母舰 entry is gone, but its page key still resolves (to the merged page) in case the host remembers it.
  if (connect) ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: LEGACY_CONNECT_ID }, MainBody));

  ctx.inject(['sidebarRightTabs'], (injected) => {
    const tabs = injected && typeof injected.get === 'function' ? injected.get('sidebarRightTabs') : undefined;
    if (!tabs) return undefined;
    const title = () => panelText().tab;
    const build = () => {
      const disposeType = tabs.register({
        id: NATIVE_ID,
        kind: 'mothership-panel',
        priority: 'extension',
        title,
        guide: [{ order: 90, title, icon: (props) => React.createElement(Icon, { size: (props && props.size) || 16 }) }],
      });
      const disposers = [
        ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({ name: 'sidebar.right.pane.tab', key: NATIVE_ID, inject: (sessionId) => ({ sessionId }) }, TabBody)),
        ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register({ name: 'sidebar.right.pane.tab.title', key: NATIVE_ID, inject: () => ({}) }, () => React.createElement('span', null, title()))),
      ];
      return () => {
        for (const d of disposers.reverse()) { try { d(); } catch { /* already gone */ } }
        try { disposeType(); } catch { /* already gone */ }
      };
    };
    // Same for the right-sidebar tab: the host keeps the title it was given, so a new team name replaces the registration.
    let dispose = build();
    const off = onBrandChange(() => { dispose(); dispose = build(); });
    return () => { off(); dispose(); };
  });
}
