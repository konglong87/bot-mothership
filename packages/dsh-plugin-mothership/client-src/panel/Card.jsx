// Modified for this project.
// One card of the board: title, a line of detail, badges and status. Clicking opens the detail (never runs anything).
import React from 'react';
import { ActionButtons, Badges, Status } from './Common.jsx';
import css from './panel.module.css';

function CardInner({ item, onOpen, onPress, disabled }) {
  return (
    <div
      className={css.card}
      role="button"
      tabIndex={0}
      data-busy={item.status.busy ? 'true' : undefined}
      data-testid="card"
      data-item={item.id}
      title={item.title}
      onClick={() => onOpen(item)}
      onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onOpen(item); } }}
    >
      <span className={css.cardTitle}>{item.title}</span>
      {item.subtitle ? <span className={css.cardSub}>{item.subtitle}</span> : null}
      <span className={css.cardMeta}>
        <Badges badges={item.badges} />
        <Status status={item.status} />
      </span>
      <ActionButtons actions={item.actions} onPress={(a) => onPress(item, a)} className={css.cardActions} disabled={disabled} />
    </div>
  );
}

/** Memoized: a card re-renders only when its own item changes. */
export const Card = React.memo(CardInner);
