// The right-sidebar tab "母舰": view tabs from the mothership's list of views, a toolbar, and a generic renderer
// (list or board) for whichever view is open. Buttons come from the mothership; forms are drawn from its FormSpec.
import React from 'react';
import { ActionForm } from './ActionForm.jsx';
import { Board } from './Board.jsx';
import { ConfirmDialog } from './ConfirmDialog.jsx';
import { ActionButtons } from './Common.jsx';
import { Detail } from './Detail.jsx';
import { List } from './List.jsx';
import { panelText } from './text.js';
import css from './panel.module.css';

const unavailableText = (t, reason) => (reason === 'offline' ? t.unavailableOffline : reason === 'unsupported' ? t.unavailableUnsupported : t.unavailableNotConnected);

export function Panel({ controller }) {
  const t = panelText();
  const [state, setState] = React.useState(controller.getState());
  const [dialog, setDialog] = React.useState(null); // { kind: 'form' | 'confirm', item?, action }
  const [openId, setOpenId] = React.useState('');
  const [search, setSearch] = React.useState('');
  const root = React.useRef(null);
  const [busy, setBusy] = React.useState(false); // a button press is in flight: every button waits
  const busyRef = React.useRef(false);

  React.useEffect(() => {
    const off = controller.subscribe(() => setState(controller.getState()));
    controller.start();
    return () => { off(); controller.stop(); };
  }, [controller]);

  // Tell the controller whether this tab is on screen: it stops asking the mothership while it is not.
  React.useEffect(() => {
    const el = root.current;
    if (!el || typeof IntersectionObserver === 'undefined') return undefined;
    const io = new IntersectionObserver((entries) => { for (const e of entries) controller.setVisible(e.isIntersecting); });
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

  const view = state.views.find((v) => v.id === state.active);
  const data = state.data && state.data.id === state.active ? state.data : null;
  const opened = data && openId ? data.items.find((i) => i.id === openId) : null;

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
  if (state.phase === 'loading') body = <p className={css.message}>{state.error ? t.loadFailed : t.loading}</p>;
  else if (state.phase === 'unavailable') body = <p className={css.message} data-testid="unavailable">{unavailableText(t, state.reason)}</p>;
  else if (!view) body = <p className={css.message}>{state.error ? t.loadFailed : t.loading}</p>;
  else if (!data) body = <p className={css.message}>{state.error ? t.loadFailed : t.loading}</p>;
  else {
    body = view.kind === 'board'
      ? <Board columns={data.columns || []} items={data.items} t={t} onOpen={(i) => setOpenId(i.id)} onPress={press} disabled={busy} />
      : <List items={data.items} t={t} onOpen={(i) => setOpenId(i.id)} onPress={press} disabled={busy} />;
  }

  return (
    <div className={css.root} ref={root} data-testid="mothership-panel">
      <div className={css.header}>
        <span className={css.brand} data-testid="brand">{t.title}</span>
        <div className={css.viewTabs} role="tablist" aria-label={t.title}>
          {state.views.map((v) => (
            <button key={v.id} type="button" role="tab" className={css.viewTab} aria-selected={v.id === state.active} data-view={v.id} onClick={() => controller.select(v.id)}>{v.title}</button>
          ))}
        </div>
        <button type="button" className={css.iconButton} aria-label={t.refresh} title={t.refresh} onClick={() => controller.refresh()}>↻</button>
      </div>
      {state.phase === 'ready' && view ? (
        <div className={css.toolbar}>
          <span className={css.seg} role="group" aria-label={t.filterLabel}>
            {['mine', 'all'].map((f) => (
              <button key={f} type="button" className={css.segBtn} aria-pressed={controller.filterOf(state.active) === f} data-filter={f} onClick={() => controller.setFilter(f)}>{f === 'mine' ? t.mine : t.all}</button>
            ))}
          </span>
          <input className={css.search} type="search" placeholder={t.search} aria-label={t.search} value={search} onChange={(e) => setSearch(e.target.value)} />
          {data && data.actions ? <ActionButtons actions={data.actions} onPress={(a) => press(null, a)} primary disabled={busy} /> : null}
        </div>
      ) : null}
      {state.note ? <p className={css.note} role="status">{state.note}</p> : null}
      {state.error && data ? <p className={css.banner} role="status">{t.loadFailed}</p> : null}
      <div className={css.body}>{body}</div>
      {opened && !dialog ? <Detail item={opened} t={t} onClose={() => setOpenId('')} onPress={press} disabled={busy} /> : null}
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
