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

  let state = { phase: 'loading', reason: '', views: [], active: '', filters: {}, query: '', data: null, error: '', note: '', brand: '', counts: {}, botFilter: null };
  const listeners = new Set();
  const set = (patch) => { state = { ...state, ...patch }; for (const fn of listeners) fn(); };
  let timer;
  let elementVisible = true;
  let fetchedAt = 0;
  let inflight = 0;
  let membersCache;
  const peeked = {}; // view id -> { rev, at }: when the count of a tab that is not open was last read

  const botFilterOf = (id) => (id === 'tasks' && state.botFilter ? state.botFilter.id : undefined);
  const filterOf = (id) => (botFilterOf(id) ? 'all' : state.filters[id] || DEFAULT_FILTER[id] || 'all');
  const countOf = (id, body) => ({ n: body.items.length, busy: body.items.filter((i) => i.status && i.status.kind === 'busy').length, id });

  async function fetchView(id = state.active, { quiet } = {}) {
    if (!id) return;
    const ticket = ++inflight;
    const r = await call('view', { query: { id, filter: filterOf(id), q: state.query, bot: botFilterOf(id) } });
    if (ticket !== inflight || id !== state.active) return; // a newer request or another tab took over
    fetchedAt = now();
    if (r.status === 200 && r.body && Array.isArray(r.body.items)) {
      const counts = state.query || botFilterOf(id) ? state.counts : { ...state.counts, [id]: countOf(id, r.body) };
      set({ data: { id, ...r.body }, error: '', counts });
    }
    else if (!quiet || !state.data) set({ error: 'load' });
  }

  /** Read just the count of a tab that is not open (its number in the tab label, and "N busy" for the members). */
  async function peek(id) {
    const r = await call('view', { query: { id, filter: filterOf(id) } });
    if (r.status === 200 && r.body && Array.isArray(r.body.items)) {
      peeked[id] = { rev: r.body.rev, at: now() };
      set({ counts: { ...state.counts, [id]: countOf(id, r.body) } });
    }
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
  async function sync({ force, fresh } = {}) {
    const s = await call('state', fresh ? { query: { fresh: '1' } } : undefined);
    if (s.status !== 200 || !s.body) { if (state.phase === 'loading') set({ error: 'load' }); return; }
    if (typeof s.body.brand === 'string' && s.body.brand !== state.brand) { setBrand(s.body.brand); set({ brand: s.body.brand }); }
    if (!s.body.available) { set({ phase: 'unavailable', reason: s.body.reason || '', error: '' }); return; }
    const wasReady = state.phase === 'ready';
    if (!wasReady) set({ phase: 'ready', reason: '' });
    if (!wasReady || !state.views.length) { if (!(await loadViews())) return; }
    const seen = s.body.revs && s.body.revs[state.active];
    const stale = !state.data || state.data.id !== state.active || (seen && seen !== state.data.rev) || now() - fetchedAt >= slowMs;
    if (force || stale) await fetchView(state.active, { quiet: true });
    // The other tabs: their numbers follow the mothership's revision, or a slow refresh.
    for (const v of state.views) {
      if (v.id === state.active) continue;
      const last = peeked[v.id];
      const rev = s.body.revs && s.body.revs[v.id];
      if (!last || (rev && rev !== last.rev) || now() - last.at >= slowMs) await peek(v.id);
    }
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
    refresh: () => sync({ force: true, fresh: true }),
    select(id) {
      if (id === state.active && !state.botFilter) return;
      set({ active: id, data: null, query: '', error: '', botFilter: null });
      void fetchView(id);
    },
    /** "His tasks": open the tasks tab filtered to one member's work. */
    showTasksOf(id, name) {
      if (!state.views.some((v) => v.id === 'tasks')) return;
      set({ active: 'tasks', data: null, query: '', error: '', botFilter: { id, name } });
      void fetchView('tasks');
    },
    clearBotFilter() {
      if (!state.botFilter) return;
      set({ data: null, botFilter: null });
      void fetchView();
    },
    /** The detail card of one item (metadata only). null when the mothership has none (old mothership, item gone). */
    async detail({ view, item }) {
      const r = await call('detail', { query: { view, item } });
      return r.status === 200 && r.body && r.body.detail && typeof r.body.detail === 'object' ? r.body.detail : null;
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
