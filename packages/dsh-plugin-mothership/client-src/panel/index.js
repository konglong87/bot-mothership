// Registers the "母舰" panel: in the host's native right sidebar when it has one, otherwise as a sidebar entry + main page.
import React from 'react';
import { Panel } from './Panel.jsx';
import { createController } from './controller.js';
import { panelText } from './text.js';

export const NATIVE_ID = 'mothership:panel';

function Icon({ size }) {
  const s = size || 16;
  return React.createElement('svg', { viewBox: '0 0 24 24', width: s, height: s, fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
    React.createElement('path', { d: 'M12 3v7' }), React.createElement('path', { d: 'M8 7l4 3 4-3' }), React.createElement('path', { d: 'M4 14h16l-2 5H6z' }));
}

/** The tab body: one controller per open tab, polling only while it is mounted. */
function TabBody() {
  const controller = React.useMemo(() => createController(), []);
  return React.createElement(Panel, { controller });
}

const FALLBACK_ID = 'mothership-panel';

/**
 * Where the panel lives, decided at run time:
 *  - the host has the native right sidebar (`ctx.sidebarRightTabs`): a tab type "母舰" + its body + its title there;
 *  - it does not (older host): a sidebar entry plus a main page, showing the very same panel.
 * The fallback is added up front and taken away the moment the native sidebar shows up (and comes back if it goes away).
 */
export function registerPanel(ctx) {
  // A real host always has ctx.inject (it is how services are found); without it there is no host to place a panel in.
  if (typeof ctx.inject !== 'function') return;
  let fallback = null;
  const addFallback = () => {
    if (fallback) return;
    fallback = [
      ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({ name: 'sidebar.panellist', id: FALLBACK_ID, order: 88, label: () => panelText().tab }, Icon)),
      ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: FALLBACK_ID }, TabBody)),
    ];
  };
  const dropFallback = () => {
    if (!fallback) return;
    for (const d of fallback.reverse()) { try { d(); } catch { /* already gone */ } }
    fallback = null;
  };

  let native = false;
  {
    ctx.inject(['sidebarRightTabs'], (injected) => {
      const tabs = injected && typeof injected.get === 'function' ? injected.get('sidebarRightTabs') : undefined;
      if (!tabs) return undefined;
      native = true;
      dropFallback();
      const title = () => panelText().tab;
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
        native = false;
        for (const d of disposers.reverse()) { try { d(); } catch { /* already gone */ } }
        try { disposeType(); } catch { /* already gone */ }
        addFallback();
      };
    });
  }
  if (!native) addFallback();
}
