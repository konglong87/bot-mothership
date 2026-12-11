// Registers the right-sidebar tab "母舰". The native right sidebar is DSH's own (`ctx.sidebarRightTabs` + the
// `sidebar.right.pane.tab` slot); it is only there on newer hosts, so everything waits for the service to appear.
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

/** Wait for the native right sidebar, then register the tab type, its body and its title. */
export function registerPanelTab(ctx) {
  if (typeof ctx.inject !== 'function') return;
  ctx.inject(['sidebarRightTabs'], (injected) => {
    const tabs = injected && typeof injected.get === 'function' ? injected.get('sidebarRightTabs') : undefined;
    if (!tabs) return undefined;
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
      for (const d of disposers.reverse()) { try { d(); } catch { /* already gone */ } }
      try { disposeType(); } catch { /* already gone */ }
    };
  });
}
