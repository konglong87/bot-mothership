// The right-sidebar tab "母舰": view tabs from the mothership's list of views, a toolbar, and a generic renderer
// (list or board) for whichever view is open. Buttons come from the mothership; forms are drawn from its FormSpec.
import React from 'react';
import { ActionForm } from './ActionForm.jsx';
import { Board } from './Board.jsx';
import { ConfirmDialog } from './ConfirmDialog.jsx';
import { ActionButtons } from './Common.jsx';
import { Detail } from './Detail.jsx';
import { List } from './List.jsx';
import { Members } from './Members.jsx';
import { GROUP_MODES, VIEW_MODES, defaultViewMode, readChoice, readFold, writeChoice, writeFold } from './prefs.js';
import { panelText } from './text.js';
import css from './panel.module.css';

const unavailableText = (t, reason) => (reason === 'offline' ? t.unavailableOffline : reason === 'unsupported' ? t.unavailableUnsupported : t.unavailableNotConnected);

/**
 * `connect` (optional) turns this into the merged left-sidebar page: one more tab "接入" at the end of the view tabs, showing the whole connect page
 * (`connect.Page`), a reminder when bots wait for an app restart, and the first tab chosen by state (nobody connected yet = 接入, else the first view).
 * Without it (the right-sidebar tab) the panel is only the views.
 * `sidebar` (optional, left page only): { can(), open() } from sidebar.js; with it (and the host's right sidebar there) the header gets a button "在右侧打开".
 * `place` ('left' | 'right', by default decided by `connect`) names where the panel lives: the member page's layout / grouping / folded groups are
 * remembered per place.
 */
export function Panel({ controller, connect, sidebar, place: placeProp }) {
  const t = panelText();
  const place = placeProp || (connect ? 'left' : 'right');
  const [memberLayout, setMemberLayout] = React.useState(() => readChoice('view', place, VIEW_MODES, defaultViewMode(place)));
  const [memberGroup, setMemberGroup] = React.useState(() => readChoice('group', place, GROUP_MODES, 'none'));
  const [fold, setFold] = React.useState(() => readFold(place));
  const selfOwner = React.useRef(''); // the owner name of the person's own bot, kept while a search hides that bot
  const structuredMembers = React.useRef(false); // the mothership sends structured member info (the layout / group controls belong to it)
  const [state, setState] = React.useState(controller.getState());
  const [dialog, setDialog] = React.useState(null); // { kind: 'form' | 'confirm', item?, action }
  const [openId, setOpenId] = React.useState('');
  const [search, setSearch] = React.useState('');
  const root = React.useRef(null);
  const [onConnect, setOnConnect] = React.useState(false); // the 接入 tab is in front
  const chosen = React.useRef(false); // the person picked a tab: the default no longer moves it
  const elementVisible = React.useRef(true);
  const onConnectRef = React.useRef(false);
  const [conn, setConn] = React.useState(null); // the connect status (merged page only)
  const [busy, setBusy] = React.useState(false); // a button press is in flight: every button waits
  const busyRef = React.useRef(false);
  const [canOpenRight, setCanOpenRight] = React.useState(() => !!sidebar && sidebar.can());
  const [rightNote, setRightNote] = React.useState('');
  const [now, setNow] = React.useState(() => Date.now()); // relative times ("8 min") move on by themselves
  React.useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(timer);
  }, []);

  // The right sidebar and our tab type may be registered a moment after this page: look again every few seconds.
  React.useEffect(() => {
    if (!sidebar) return undefined;
    const check = () => setCanOpenRight(sidebar.can());
    check();
    const timer = setInterval(check, 3000);
    return () => clearInterval(timer);
  }, [sidebar]);
  React.useEffect(() => {
    if (!rightNote) return undefined;
    const timer = setTimeout(() => setRightNote(''), 4000);
    return () => clearTimeout(timer);
  }, [rightNote]);
  const openRight = () => { const r = sidebar ? sidebar.open() : { ok: false }; setRightNote(r.ok ? '' : t.openRightFailed); };

  React.useEffect(() => {
    const off = controller.subscribe(() => setState(controller.getState()));
    controller.start();
    return () => { off(); controller.stop(); };
  }, [controller]);

  React.useEffect(() => {
    if (!connect) return undefined;
    let stopped = false;
    const load = async () => { const s = await connect.fetchStatus(); if (!stopped && s) setConn(s); };
    void load();
    const timer = setInterval(load, 8000);
    return () => { stopped = true; clearInterval(timer); };
  }, [connect]);

  // The first tab: 接入 when no bot is connected yet, else the first view. Decided once, unless the person already picked.
  React.useEffect(() => {
    if (!connect || chosen.current) return;
    if (conn) { chosen.current = true; setOnConnect(conn.bindings.length === 0); }
    else if (state.phase === 'unavailable' && state.reason === 'not-connected') { chosen.current = true; setOnConnect(true); }
  }, [connect, conn, state.phase, state.reason]);

  // Tell the controller whether this tab is on screen: it stops asking the mothership while it is not.
  React.useEffect(() => {
    const el = root.current;
    if (!el || typeof IntersectionObserver === 'undefined') return undefined;
    const io = new IntersectionObserver((entries) => { for (const e of entries) { elementVisible.current = e.isIntersecting; controller.setVisible(e.isIntersecting && !onConnectRef.current); } });
    io.observe(el);
    return () => io.disconnect();
  }, [controller]);

  // Typing in the search box: ask after a short pause.
  React.useEffect(() => {
    if (search === state.query) return undefined;
    const timer = setTimeout(() => controller.setQuery(search), 300);
    return () => clearTimeout(timer);
  }, [search]);
  React.useEffect(() => { setSearch(state.query); }, [state.active]);

  React.useEffect(() => {
    if (!state.note) return undefined;
    const timer = setTimeout(() => controller.clearNote(), 4000);
    return () => clearTimeout(timer);
  }, [state.note]);

  // The views are not asked for while the 接入 tab covers them.
  onConnectRef.current = onConnect;
  React.useEffect(() => { controller.setVisible(elementVisible.current && !onConnect); }, [controller, onConnect]);

  const waiting = conn ? conn.bindings.filter((b) => b.capability === 'pending-restart').length : 0;
  const waitingText = waiting > 0 ? (conn.remote ? t.waitingRestartWeb(waiting) : t.waitingRestart(waiting)) : '';
  const pickView = (id) => { chosen.current = true; setOnConnect(false); controller.select(id); };
  const pickConnect = () => { chosen.current = true; setOnConnect(true); };

  const busyCount = state.counts.members ? state.counts.members.busy : 0;
  const view = state.views.find((v) => v.id === state.active);
  const data = state.data && state.data.id === state.active ? state.data : null;
  const opened = data && openId ? data.items.find((i) => i.id === openId) : null;
  const memberRows = view && view.kind !== 'board' && data ? data.items.filter((i) => i.member) : [];
  if (memberRows.length) {
    structuredMembers.current = true;
    const own = memberRows.find((i) => i.member.self);
    if (own) selfOwner.current = own.member.owner || '';
  }
  const memberControls = !!view && view.id === 'members' && structuredMembers.current;
  const chooseLayout = (next) => { setMemberLayout(next); writeChoice('view', place, next); };
  const chooseGroup = (next) => { setMemberGroup(next); writeChoice('group', place, next); };
  const setFolded = (groupKey, folded) => { const next = { ...fold, [groupKey]: folded }; setFold(next); writeFold(place, next); };

  const run = async (item, action, input) => {
    if (busyRef.current) return { ok: false, message: '', skipped: true };
    busyRef.current = true;
    setBusy(true);
    try {
      return await controller.act({ view: state.active, item: item ? item.id : undefined, action: action.id, input });
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };
  const press = (item, action) => {
    if (action.form && action.form.fields && action.form.fields.length) setDialog({ kind: 'form', item, action });
    else if (action.confirm) setDialog({ kind: 'confirm', item, action });
    else void run(item, action, {});
  };

  let body;
  if (onConnect && connect) body = <connect.Page embedded />;
  else if (state.phase === 'loading') body = <p className={css.message}>{state.error ? t.loadFailed : t.loading}</p>;
  else if (state.phase === 'unavailable') body = <p className={css.message} data-testid="unavailable">{unavailableText(t, state.reason)}</p>;
  else if (!view) body = <p className={css.message}>{state.error ? t.loadFailed : t.loading}</p>;
  else if (!data) body = <p className={css.message}>{state.error ? t.loadFailed : t.loading}</p>;
  else {
    body = view.kind === 'board'
      ? <Board columns={data.columns || []} items={data.items} t={t} now={now} onOpen={(i) => setOpenId(i.id)} onPress={press} disabled={busy} />
      : memberRows.length
        ? <Members items={data.items.filter((i) => i.member)} layout={memberLayout} group={memberGroup} fold={fold} onFold={setFolded} selfOwner={selfOwner.current} t={t} now={now} onOpen={(i) => setOpenId(i.id)} onPress={press} disabled={busy} />
        : <List items={data.items} t={t} now={now} onOpen={(i) => setOpenId(i.id)} onPress={press} disabled={busy} />;
  }

  return (
    <div className={css.root} ref={root} data-testid="mothership-panel">
      <div className={css.header}>
        <span className={css.brand} data-testid="brand">{t.title}</span>
        {busyCount > 0 ? <span className={css.busyChip} data-testid="busy-count">{t.busyCount(busyCount)}</span> : null}
        <span className={css.headerSpacer} />
        {canOpenRight ? <button type="button" className={css.openRight} data-testid="open-right" onClick={openRight}>{t.openRight}</button> : null}
        {onConnect ? null : <button type="button" className={css.iconButton} aria-label={t.refresh} title={t.refresh} onClick={() => controller.refresh()}>↻</button>}
      </div>
      <div className={css.viewTabs} role="tablist" aria-label={t.title}>
        {state.views.map((v) => {
          const c = state.counts[v.id];
          return (
            <button key={v.id} type="button" role="tab" className={css.viewTab} aria-selected={!onConnect && v.id === state.active} data-view={v.id} onClick={() => pickView(v.id)}>
              {c ? `${v.title} ${c.n}` : v.title}
            </button>
          );
        })}
        {connect ? (
          <button type="button" role="tab" className={css.viewTab} aria-selected={onConnect} data-view="connect" title={waitingText || undefined} onClick={pickConnect}>
            {t.tabConnect}
            {waiting > 0 ? <span className={css.tabBadge} data-testid="connect-badge">{waiting}</span> : null}
          </button>
        ) : null}
      </div>
      {connect && !onConnect && waiting > 0 ? (
        <button type="button" className={css.reminder} data-testid="connect-reminder" onClick={pickConnect}>{waitingText}</button>
      ) : null}
      {!onConnect && state.phase === 'ready' && view ? (
        <div className={css.toolbar}>
          <span className={css.seg} role="group" aria-label={t.filterLabel}>
            {['mine', 'all'].map((f) => (
              <button key={f} type="button" className={css.segBtn} aria-pressed={controller.filterOf(state.active) === f} data-filter={f} onClick={() => controller.setFilter(f)}>{f === 'mine' ? t.mine : t.all}</button>
            ))}
          </span>
          {memberControls ? (
            <span className={css.seg} role="group" aria-label={t.viewLabel}>
              {[['list', t.viewList], ['cards', t.viewCards]].map(([mode, label]) => (
                <button key={mode} type="button" className={css.segBtn} aria-pressed={memberLayout === mode} data-view-mode={mode} onClick={() => chooseLayout(mode)}>{label}</button>
              ))}
            </span>
          ) : null}
          <input className={css.search} type="search" placeholder={t.search} aria-label={t.search} value={search} onChange={(e) => setSearch(e.target.value)} />
          {memberControls ? (
            <label className={css.groupPick}>
              <span>{t.groupLabel}</span>
              <select aria-label={t.groupLabel} value={memberGroup} onChange={(e) => chooseGroup(GROUP_MODES.includes(e.target.value) ? e.target.value : 'none')}>
                {[['none', t.groupNone], ['owner', t.groupOwner], ['state', t.groupState]].map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
          ) : null}
          {data && data.actions ? <ActionButtons actions={data.actions} onPress={(a) => press(null, a)} primary disabled={busy} /> : null}
        </div>
      ) : null}
      {!onConnect && state.botFilter && state.active === 'tasks' ? (
        <div className={css.filterChip} data-testid="bot-filter">
          <span>{t.hisTasksOf(state.botFilter.name)}</span>
          <button type="button" aria-label={t.clearFilter} title={t.clearFilter} onClick={() => controller.clearBotFilter()}>×</button>
        </div>
      ) : null}
      {rightNote ? <p className={css.toast} role="status" data-testid="open-right-note">{rightNote}</p> : null}
      {!onConnect && state.note ? <p className={css.toast} role="status" data-testid="toast">{state.note}</p> : null}
      {!onConnect && state.error && data ? <p className={css.banner} role="status">{t.loadFailed}</p> : null}
      <div className={css.body}>{body}</div>
      {opened && !dialog ? <Detail item={opened} t={t} controller={controller} view={state.active} onClose={() => setOpenId('')} onPress={press} disabled={busy} /> : null}
      {dialog && dialog.kind === 'form' ? (
        <ActionForm
          title={dialog.action.label}
          spec={dialog.action.form}
          t={t}
          loadMembers={() => controller.members()}
          loadOptions={(field) => controller.options({ view: state.active, action: dialog.action.id, field: field.id, item: dialog.item ? dialog.item.id : undefined })}
          onCancel={() => setDialog(null)}
          onSubmit={async (input) => { const r = await run(dialog.item, dialog.action, input); if (r.ok) setDialog(null); return r; }}
        />
      ) : null}
      {dialog && dialog.kind === 'confirm' ? (
        <ConfirmDialog
          title={t.confirmTitle}
          message={dialog.action.confirm}
          confirmLabel={dialog.action.label}
          cancelLabel={t.cancel}
          disabled={busy}
          onCancel={() => setDialog(null)}
          onConfirm={() => { const { item, action } = dialog; setDialog(null); void run(item, action, {}); }}
        />
      ) : null}
    </div>
  );
}
