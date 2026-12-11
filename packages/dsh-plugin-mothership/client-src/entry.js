import React from 'react';
import { PANEL_ID, createConnectPage, pick } from './connect-page.js';
import { registerPanelTab } from './panel/index.js';

/** The plugin object the host loads: the "接入母舰" page (sidebar entry + main panel). */
export default {
  inject: ['slots'],
  apply(ctx) {
    const { Page, Icon } = createConnectPage(React);
    ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
      name: 'sidebar.panellist', id: PANEL_ID, order: 89, label: () => pick().label,
    }, Icon));
    ctx.slots.inject('main', () => ctx.slots.register({
      name: 'main', key: PANEL_ID,
    }, Page));
    registerPanelTab(ctx);
  },
};
