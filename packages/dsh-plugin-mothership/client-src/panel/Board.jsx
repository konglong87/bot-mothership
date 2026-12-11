// Modified for this project.
// The board layout: one column per entry of the view's `columns`, cards in them. Columns scroll sideways when narrow.
import React from 'react';
import { Card } from './Card.jsx';
import css from './panel.module.css';

export function Board({ columns, items, t, onOpen, onPress, disabled }) {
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
