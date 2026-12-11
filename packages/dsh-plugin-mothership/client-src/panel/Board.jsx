// Modified for this project.
// The board layout. With structured task info (1.1) the groups run top to bottom, one per status, titled "In progress · 2";
// empty groups are left out and "Done" starts folded. Without it (an older mothership) it is the old one-column-per-status board.
import React from 'react';
import { Card } from './Card.jsx';
import { TaskCard } from './TaskCard.jsx';
import css from './panel.module.css';

const ORDER = ['doing', 'waiting', 'todo', 'failed', 'done'];

function Groups({ columns, items, t, now, onOpen, onPress, disabled }) {
  const [open, setOpen] = React.useState({}); // group id -> true once the user unfolded a group that starts folded
  const known = new Map(columns.map((c) => [c.id, c.title]));
  const ids = [...ORDER.filter((id) => known.has(id)), ...columns.map((c) => c.id).filter((id) => !ORDER.includes(id))];
  return (
    <div className={css.groups} data-testid="board">
      {ids.map((id) => {
        const cards = items.filter((item) => item.column === id);
        if (!cards.length) return null;
        const folded = id === 'done' && !open[id];
        const title = (t.groups && t.groups[id]) || known.get(id) || id;
        return (
          <section key={id} className={css.group} data-column={id} data-testid="group" data-collapsed={folded ? 'true' : undefined}>
            <header className={css.groupHeader}>
              <button
                type="button"
                className={css.groupToggle}
                data-testid="group-toggle"
                aria-expanded={!folded}
                aria-label={`${title} ${folded ? t.expand : t.collapse}`}
                onClick={() => setOpen({ ...open, [id]: folded })}
              >
                <span className={css.chevron} data-open={folded ? undefined : 'true'} aria-hidden="true">›</span>
                <span className={css.groupTitle} data-testid="group-title">{`${title} · ${cards.length}`}</span>
              </button>
            </header>
            {folded ? null : (
              <div className={css.groupCards}>
                {cards.map((item) => (item.task
                  ? <TaskCard key={item.id} item={item} t={t} now={now} onOpen={onOpen} onPress={onPress} disabled={disabled} />
                  : <Card key={item.id} item={item} onOpen={onOpen} onPress={onPress} disabled={disabled} />))}
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}

export function Board({ columns, items, t, now, onOpen, onPress, disabled }) {
  if (items.some((item) => item.task)) return <Groups columns={columns} items={items} t={t} now={now} onOpen={onOpen} onPress={onPress} disabled={disabled} />;
  return (
    <div className={css.columns} data-testid="board">
      {columns.map((column) => {
        const cards = items.filter((item) => item.column === column.id);
        return (
          <section key={column.id} className={css.column} data-column={column.id} data-testid="column">
            <header className={css.columnHeader}>
              <span className={css.statusDot} data-column={column.id} aria-hidden="true" />
              <h3 className={css.columnTitle}>{column.title}</h3>
              <span className={css.columnCount}>{cards.length}</span>
            </header>
            <div className={css.cards}>
              {cards.map((item) => <Card key={item.id} item={item} onOpen={onOpen} onPress={onPress} disabled={disabled} />)}
              {cards.length === 0 ? <div className={css.columnEmpty}>{t.columnEmpty}</div> : null}
            </div>
          </section>
        );
      })}
    </div>
  );
}
