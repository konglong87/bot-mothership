// Opening this plugin's tab in the host's right sidebar by hand: the "@" menu item and the left page's button both come here.
// A bot's chat page replaces the host's own top bar, so the right sidebar has no visible switch there; `sidebarRight.openTab(kind)`
// is what the host's own "new terminal" button calls (DS Bot's terminal / files buttons do the same).

/** The tab type's `kind` (panel/index.js registers it). */
export const TAB_KIND = 'mothership-panel';

/**
 * `can()`: the host has the right sidebar service and our tab type is registered. `open()`: open the tab; never throws,
 * answers { ok } (a missing service or a refusal is a plain `ok: false`, the caller only tells the person).
 */
export function createSidebarOpener(ctx) {
  const get = (name) => {
    try { return typeof ctx.get === 'function' ? ctx.get(name) : undefined; } catch { return undefined; }
  };
  const can = () => {
    try {
      const service = get('sidebarRight');
      const tabs = get('sidebarRightTabs');
      return !!service && typeof service.openTab === 'function' && !!tabs && typeof tabs.get === 'function' && tabs.get(TAB_KIND) !== undefined;
    } catch {
      return false;
    }
  };
  const open = () => {
    try {
      if (!can()) return { ok: false };
      get('sidebarRight').openTab(TAB_KIND);
      return { ok: true };
    } catch (error) {
      try { console.warn('[mothership] cannot open the right sidebar:', error); } catch { /* no console */ }
      return { ok: false };
    }
  };
  return { can, open };
}
