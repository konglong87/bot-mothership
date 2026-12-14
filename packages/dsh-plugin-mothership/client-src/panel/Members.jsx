// The member page body (1.2.1): the members as a compact list or as cards in a grid, optionally in groups (by owner, or by status).
// The mothership already did the 我的 / 全部 and search filtering; groups are made from what is left, so an emptied group is simply absent.
import React from 'react';
import { MemberCard } from './MemberCard.jsx';
import { MemberTile } from './MemberTile.jsx';
import css from './panel.module.css';

const STATE_ORDER = ['busy', 'online', 'offline'];
const stateOf = (item) => (item.status.kind === 'busy' ? 'busy' : item.status.kind === 'offline' ? 'offline' : 'online');
const isOnline = (item) => item.status.kind !== 'offline';

/** Offline members after everyone else, each part in the order the mothership gave. */
export const offlineLast = (items) => [...items.filter((i) => !(i.status.kind === 'offline')), ...items.filter((i) => i.status.kind === 'offline')];

/**
 * [{ key, title, items, mine?, foldedByDefault? }] for the chosen grouping.
 *  - owner: one group per owner; the group of the person himself (`selfOwner`) first, then the most members online, then by name;
 *  - state: busy / online / offline, the empty ones left out, offline folded until the person opens it.
 */
export function buildGroups(items, mode, { t, selfOwner }) {
  if (mode === 'state') {
    return STATE_ORDER
      .map((s) => ({ key: `state:${s}`, title: t.stateGroupTitle(s, items.filter((i) => stateOf(i) === s).length), items: items.filter((i) => stateOf(i) === s), foldedByDefault: s === 'offline' }))
      .filter((g) => g.items.length > 0);
  }
  const byOwner = new Map();
  for (const item of items) {
    const owner = item.member.owner || '—';
    if (!byOwner.has(owner)) byOwner.set(owner, []);
    byOwner.get(owner).push(item);
  }
  return [...byOwner.entries()]
    .map(([owner, list]) => ({ owner, list, online: list.filter(isOnline).length, mine: (!!selfOwner && owner === selfOwner) || list.some((i) => i.member.self) }))
    .sort((a, b) => (a.mine === b.mine ? 0 : a.mine ? -1 : 1) || b.online - a.online || a.owner.localeCompare(b.owner, t.locale))
    .map((g) => ({ key: `owner:${g.owner}`, title: t.ownerGroupTitle(g.owner, g.list.length, g.online), items: g.list, mine: g.mine }));
}

export function Members({ items, layout, group, fold, onFold, selfOwner, t, now, onOpen, onPress, disabled }) {
  const Item = layout === 'cards' ? MemberTile : MemberCard;
  const cardsOf = (list) => (layout === 'cards' ? offlineLast(list) : list).map((item) => <Item key={item.id} item={item} t={t} now={now} onOpen={onOpen} onPress={onPress} disabled={disabled} />);
  if (group === 'none') {
    return layout === 'cards'
      ? <div className={css.groups} data-testid="list"><div className={css.tiles}>{cardsOf(items)}</div></div>
      : <div className={css.cardList} data-testid="list">{cardsOf(items)}</div>;
  }
  return (
    <div className={css.groups} data-testid="member-groups">
      {buildGroups(items, group, { t, selfOwner }).map((g) => {
        const folded = g.key in fold ? fold[g.key] : !!g.foldedByDefault;
        return (
          <section key={g.key} className={css.group} data-testid="member-group" data-group={g.key} data-mine={g.mine ? 'true' : undefined} data-collapsed={folded ? 'true' : undefined}>
            <header className={css.groupHeader}>
              <button
                type="button"
                className={css.groupToggle}
                data-testid="member-group-toggle"
                aria-expanded={!folded}
                aria-label={`${g.title} ${folded ? t.expand : t.collapse}`}
                onClick={() => onFold(g.key, !folded)}
              >
                <span className={css.chevron} data-open={folded ? undefined : 'true'} aria-hidden="true">›</span>
                <span className={css.groupTitle} data-testid="member-group-title">{g.title}</span>
              </button>
            </header>
            {folded ? null : (layout === 'cards' ? <div className={css.tiles}>{cardsOf(g.items)}</div> : <div className={css.groupCards}>{cardsOf(g.items)}</div>)}
          </section>
        );
      })}
    </div>
  );
}
