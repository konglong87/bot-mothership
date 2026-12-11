import React from 'react';
import { PANEL_ID, createConnectPage, fetchConnectStatus, pick } from './connect-page.js';
import { registerPanel } from './panel/index.js';

/**
 * The plugin object the host loads. One left-sidebar entry (named by the team's brand, default 「母舰」) with the tabs 成员 / 任务 / 接入;
 * 「接入」 is the whole connect page. A host that gives plugins nothing but slots (no ctx.inject: not a real DSH) gets just the connect page,
 * the way it always did.
 */
export default {
  inject: ['slots'],
  apply(ctx) {
    const { Page, Icon } = createConnectPage(React);
    if (typeof ctx.inject !== 'function') {
      ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({ name: 'sidebar.panellist', id: PANEL_ID, order: 89, label: () => pick().label }, Icon));
      ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL_ID }, Page));
      return;
    }
    registerPanel(ctx, { connect: { Page, fetchStatus: fetchConnectStatus } });
  },
};
