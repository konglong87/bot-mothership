// The list layout: one row per item (avatar, title, a line of detail, badges, status).
import React from 'react';
import { ActionButtons, Avatar, Badges, Status } from './Common.jsx';
import { MemberCard } from './MemberCard.jsx';
import css from './panel.module.css';

export function List({ items, t, now, onOpen, onPress, disabled }) {
  if (!items.length) return <p className={css.message}>{t.empty}</p>;
  if (items.some((i) => i.member)) {
    return (
      <div className={css.cardList} data-testid="list">
        {items.map((item) => (item.member
          ? <MemberCard key={item.id} item={item} t={t} now={now} onOpen={onOpen} onPress={onPress} disabled={disabled} />
          : null))}
      </div>
    );
  }
  return (
    <div className={css.list} data-testid="list">
      {items.map((item) => (
        <div
          key={item.id}
          role="button"
          tabIndex={0}
          className={css.row}
          data-testid="row"
          data-item={item.id}
          onClick={() => onOpen(item)}
          onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onOpen(item); } }}
        >
          <Avatar item={item} />
          <span className={css.rowText}>
            <span className={css.rowTitle}>{item.title}</span>
            {item.subtitle ? <span className={css.rowSub}>{item.subtitle}</span> : null}
            {item.badges.length ? <span className={css.rowBadges}><Badges badges={item.badges} /></span> : null}
            {item.actions.length ? <ActionButtons actions={item.actions} onPress={(a) => onPress(item, a)} className={css.cardActions} disabled={disabled} /> : null}
          </span>
          <Status status={item.status} />
        </div>
      ))}
    </div>
  );
}
