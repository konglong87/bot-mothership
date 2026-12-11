// The data layer of the right-sidebar tab: talks to the Host half (src/panel.ts) through small same-origin routes
// (no token ever reaches the browser), keeps the current view in step with the mothership and refetches only when
// the mothership says the view changed. Nothing is fetched while the tab cannot be seen.
import { setBrand } from './text.js';

const BASE = 'plugins-config/mothership-panel/';
const DEFAULT_FILTER = { tasks: 'mine' };

const url = (name, query) => {
  const u = new URL(BASE + name, document.baseURI);
  if (query) for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== '') u.searchParams.set(k, v);
  return u.toString();
};

/** GET / POST JSON against the Host half; never throws: { status, body } (status 0 = unreachable). */
async function request(name, { query, body } = {}) {
  try {
    const res = await fetch(url(name, query), body === undefined
      ? { cache: 'no-store' }
      : { method: 'POST', cache: 'no-store', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const json = await res.json().catch(() => null);
    return { status: res.status, body: json && typeof json === 'object' ? json : null };
  } catch {
    return { status: 0, body: null };
  }
}

export function createController(opts = {}) {
  const call = opts.call || request;
  const isVisible = opts.isVisible || (() => typeof document === 'undefined' || document.visibilityState !== 'hidden');
  const now = opts.now || Date.now;
  const pollMs = opts.pollMs ?? 3000;
  const slowMs = opts.slowMs ?? 30000;

  let state = { phase: 'loading', reason: '', views: [], active: '', filters: {}, query: '', data: null, error: '', note: '', brand: '' };
  const listeners = new Set();
  const set = (patch) => { state = { ...state, ...patch }; for (const fn of listeners) fn(); };
  let timer;
  let elementVisible = true;
  let fetchedAt = 0;
  let inflight = 0;
  let membersCache;

  const filterOf = (id) => state.filters[id] || DEFAULT_FILTER[id] || 'all';

  async function fetchView(id = state.active, { quiet } = {}) {
    if (!id) return;
    const ticket = ++inflight;
    const r = await call('view', { query: { id, filter: filterOf(id), q: state.query } });
    if (ticket !== inflight || id !== state.active) return; // a newer request or another tab took over
    fetchedAt = now();
    if (r.status === 200 && r.body && Array.isArray(r.body.items)) set({ data: { id, ...r.body }, error: '' });
    else if (!quiet || !state.data) set({ error: 'load' });
  }

  async function loadViews() {
    const r = await call('views');
    if (r.status === 200 && r.body && Array.isArray(r.body.views)) {
      const views = r.body.views;
      const active = views.some((v) => v.id === state.active) ? state.active : (views[0] && views[0].id) || '';
      set({ views, active, error: '' });
      return true;
    }
    set({ error: 'load' });
    return false;
  }

  /** Ask the Host half for the cheap state; then fetch only what changed. */
  async function sync({ force } = {}) {
    const s = await call('state');
    if (s.status !== 200 || !s.body) { if (state.phase === 'loading') set({ error: 'load' }); return; }
    if (typeof s.body.brand === 'string' && s.body.brand !== state.brand) { setBrand(s.body.brand); set({ brand: s.body.brand }); }
    if (!s.body.available) { set({ phase: 'unavailable', reason: s.body.reason || '', error: '' }); return; }
    const wasReady = state.phase === 'ready';
    if (!wasReady) set({ phase: 'ready', reason: '' });
    if (!wasReady || !state.views.length) { if (!(await loadViews())) return; }
    const seen = s.body.revs && s.body.revs[state.active];
    const stale = !state.data || state.data.id !== state.active || (seen && seen !== state.data.rev) || now() - fetchedAt >= slowMs;
    if (force || stale) await fetchView(state.active, { quiet: true });
  }

  return {
    getState: () => state,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    filterOf,
    /** Start polling (idempotent). Polling pauses while the tab cannot be seen. */
    start() {
      if (timer) return;
      void sync({ force: true });
      timer = setInterval(() => { if (isVisible() && elementVisible) void sync(); }, pollMs);
      if (timer && timer.unref) timer.unref();
    },
    stop() { if (timer) clearInterval(timer); timer = undefined; },
    /** The panel reports whether it is on screen (the tab body can stay mounted while another tab is in front). */
    setVisible(visible) {
      const was = elementVisible;
      elementVisible = visible;
      if (visible && !was) void sync();
    },
    sync,
    refresh: () => sync({ force: true }),
    select(id) {
      if (id === state.active) return;
      set({ active: id, data: null, query: '', error: '' });
      void fetchView(id);
    },
    setFilter(f) { set({ filters: { ...state.filters, [state.active]: f }, data: null }); void fetchView(); },
    setQuery(q) { set({ query: q }); void fetchView(); },
    /** Members for the "bots" form field (cached for 10 seconds). */
    async members() {
      if (membersCache && now() - membersCache.at < 10000) return membersCache.items;
      const r = await call('view', { query: { id: 'members', filter: 'all' } });
      const items = r.status === 200 && r.body && Array.isArray(r.body.items) ? r.body.items : [];
      membersCache = { at: now(), items };
      return items;
    },
    /** Options of a combo field, fetched when its form opens. Never throws: no options = a plain text box. */
    async options({ view, action, field, item }) {
      const r = await call('options', { query: { view, action, field, item } });
      const list = r.status === 200 && r.body && Array.isArray(r.body.options) ? r.body.options : [];
      return list.filter((o) => o && typeof o.value === 'string' && typeof o.label === 'string').slice(0, 20);
    },
    /** Press a button. Resolves { ok, message }; refreshes the open view when it worked. */
    async act({ view, item, action, input }) {
      const r = await call('action', { body: { view, ...(item ? { item } : {}), action, input: input || {} } });
      const ok = r.status === 200 && r.body && r.body.ok !== false;
      const message = (r.body && typeof r.body.message === 'string' && r.body.message) || '';
      if (ok) { set({ note: message }); void fetchView(state.active, { quiet: true }); }
      return { ok: !!ok, message };
    },
    clearNote() { set({ note: '' }); },
  };
}
