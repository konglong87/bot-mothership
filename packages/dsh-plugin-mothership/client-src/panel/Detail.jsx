// Modified for this project.
// The detail of one item. Members and tasks that came with structured info (1.1) open a detail card whose rows are read from the
// mothership when it opens (metadata only); anything else gets the plain detail: title, status, badges, a one-line note, a link.
import React from 'react';
import { ActionButtons, Avatar, Badges, Status } from './Common.jsx';
import { sortActions } from './MemberCard.jsx';
import css from './panel.module.css';

/** Fetch the detail card of an item once; { detail, failed }. */
function useDetail(controller, view, item, wanted) {
  const [state, setState] = React.useState({ detail: null, failed: false });
  React.useEffect(() => {
    if (!wanted || !controller) return undefined;
    let alive = true;
    setState({ detail: null, failed: false });
    controller.detail({ view, item: item.id }).then((detail) => { if (alive) setState({ detail, failed: !detail }); }).catch(() => { if (alive) setState({ detail: null, failed: true }); });
    return () => { alive = false; };
  }, [item.id, view, wanted]);
  return state;
}

function Backdrop({ onClose, children }) {
  return <div className={css.modalBackdrop} onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>{children}</div>;
}

function Rows({ rows }) {
  if (!rows || !rows.length) return null;
  return (
    <dl className={css.detailTable}>
      {rows.map((r) => (
        <div key={r.label} className={css.detailRow} data-testid="detail-row">
          <dt>{r.label}</dt>
          <dd>{r.value}</dd>
        </div>
      ))}
    </dl>
  );
}

function MemberDetail({ item, t, controller, view, onClose, onPress, disabled }) {
  const { detail } = useDetail(controller, view, item, true);
  const d = detail;
  const actions = sortActions((d && d.actions) || item.actions);
  const m = item.member;
  const meta = d && d.meta ? d.meta : `${m.owner} · ${m.role}`;
  const status = (d && d.status) || item.status;
  return (
    <Backdrop onClose={onClose}>
      <div className={css.modal} role="dialog" aria-label={item.title} data-testid="member-detail">
        <div className={css.detailHeader}>
          <Avatar item={item} />
          <div className={css.detailHeadText}>
            <h2 className={css.modalTitle} data-testid="detail-name">{item.title}</h2>
            <div className={css.detailMeta} data-testid="detail-meta">{meta}</div>
          </div>
          <Status status={status} />
        </div>
        {d && d.text ? <p className={css.detailText}>{d.text}</p> : null}
        <Rows rows={d && d.rows} />
        <footer className={css.modalFooter}>
          <ActionButtons actions={actions} onPress={(a) => onPress(item, a)} className={css.inlineActions} disabled={disabled} small />
          <button type="button" className={css.smallButton} data-action="his-tasks" onClick={() => { onClose(); controller.showTasksOf(item.id, item.title); }}>{t.hisTasks}</button>
          <button type="button" className={css.ghostButton} onClick={onClose}>{t.close}</button>
        </footer>
      </div>
    </Backdrop>
  );
}

function TaskDetail({ item, t, controller, view, onClose, onPress, disabled }) {
  const { detail } = useDetail(controller, view, item, true);
  const d = detail;
  const actions = (d && d.actions) || item.actions;
  return (
    <Backdrop onClose={onClose}>
      <div className={css.modal} role="dialog" aria-label={item.title} data-testid="task-detail">
        <div className={css.detailHeader}>
          <div className={css.detailHeadText}>
            <h2 className={css.modalTitle}>{item.task.title || item.title}</h2>
            <div className={css.detailMeta}>{(d && d.meta) || `${item.task.workItem} · ${item.task.stage}`}</div>
          </div>
          <Status status={item.status} />
        </div>
        {d && d.text ? <p className={css.detailText}>{d.text}</p> : null}
        {d && d.steps && d.steps.length ? (
          <section className={css.detailSection}>
            <h4>{t.planSteps}</h4>
            <ol className={css.planSteps}>
              {d.steps.map((s, i) => <li key={`${s.title}-${i}`} data-testid="plan-step">{`${s.title} · ${s.role}`}</li>)}
            </ol>
          </section>
        ) : null}
        <Rows rows={d && d.rows} />
        {item.note ? <p className={css.detailText}>{item.note}</p> : null}
        {item.link ? <a className={css.linkButton} href={item.link} target="_blank" rel="noreferrer noopener">{t.openLink}</a> : null}
        <footer className={css.modalFooter}>
          <ActionButtons actions={actions} onPress={(a) => onPress(item, a)} primary disabled={disabled} />
          <button type="button" className={css.ghostButton} onClick={onClose}>{t.close}</button>
        </footer>
      </div>
    </Backdrop>
  );
}

export function Detail({ item, t, controller, view, onClose, onPress, disabled }) {
  if (item.member && controller) return <MemberDetail item={item} t={t} controller={controller} view={view} onClose={onClose} onPress={onPress} disabled={disabled} />;
  if (item.task && controller) return <TaskDetail item={item} t={t} controller={controller} view={view} onClose={onClose} onPress={onPress} disabled={disabled} />;
  return (
    <div className={css.modalBackdrop} onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div className={css.modal} role="dialog" aria-label={item.title} data-testid="detail">
        <div className={css.detailHeader}>
          <h2 className={css.modalTitle} style={{ flex: 1 }}>{item.title}</h2>
          <Status status={item.status} />
        </div>
        {item.subtitle ? <p className={css.detailText}>{item.subtitle}</p> : null}
        {item.badges.length ? <div className={css.rowBadges}><Badges badges={item.badges} /></div> : null}
        {item.note ? (
          <section className={css.detailSection}>
            <h4>{t.note}</h4>
            <p className={css.detailText}>{item.note}</p>
          </section>
        ) : null}
        {item.link ? <a className={css.linkButton} href={item.link} target="_blank" rel="noreferrer noopener">{t.openLink}</a> : null}
        <footer className={css.modalFooter}>
          <ActionButtons actions={item.actions} onPress={(a) => onPress(item, a)} primary disabled={disabled} />
          <button type="button" className={css.ghostButton} onClick={onClose}>{t.close}</button>
        </footer>
      </div>
    </div>
  );
}
