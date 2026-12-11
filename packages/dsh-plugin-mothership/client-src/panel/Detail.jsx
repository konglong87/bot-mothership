// Modified for this project.
// The detail of one item: title, status, badges, a one-line note, a link, and its buttons. Metadata only.
import React from 'react';
import { ActionButtons, Badges, Status } from './Common.jsx';
import css from './panel.module.css';

export function Detail({ item, t, onClose, onPress, disabled }) {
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
