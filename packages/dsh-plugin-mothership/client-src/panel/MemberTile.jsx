// A member as a card in a grid (1.2.1): big avatar with a status dot in the corner, name, "owner · role", what he is doing, and the buttons.
// The compact two-line version for narrow places is MemberCard.
import React from 'react';
import { doingText, sortActions } from './MemberCard.jsx';
import css from './panel.module.css';

export function MemberTile({ item, t, now, onOpen, onPress, disabled }) {
  const m = item.member;
  const kind = item.status.kind;
  const offline = kind === 'offline';
  const statusText = offline ? t.offline : kind === 'busy' ? (item.status.label === '忙' ? t.busyTag : item.status.label) : t.online;
  // An offline member is not "idle": say when he was last seen instead.
  const doing = offline && !m.working ? (m.lastSeenAt ? t.offlineAgo(t.ago(now - Date.parse(m.lastSeenAt))) : t.offline) : doingText(item, t, now);
  const idle = !m.working && kind !== 'busy';
  const actions = sortActions(item.actions);
  return (
    <div
      className={css.tile}
      role="button"
      tabIndex={0}
      data-testid="member-card"
      data-layout="cards"
      data-item={item.id}
      data-offline={offline ? 'true' : undefined}
      onClick={() => onOpen(item)}
      // Enter / Space on a button inside the card is that button's own business, not "open the card".
      onKeyDown={(event) => { if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); onOpen(item); } }}
    >
      <span className={css.tileStatus} role="img" aria-label={statusText} title={statusText} data-kind={kind} data-testid="status">
        {kind === 'busy' ? <span className={css.spinner} aria-hidden="true" /> : <span className={css.dot} aria-hidden="true" />}
      </span>
      <span data-testid="avatar" className={`${css.avatar} ${css.tileAvatar}`}>{item.avatar ? <img src={item.avatar} alt="" /> : [...(item.title || '?')][0]}</span>
      <div className={css.tileNameRow}>
        <span className={css.tileName} data-testid="member-name">{item.title}</span>
        {m.hosted ? <span className={css.hostedTag} data-testid="hosted-tag">{t.hosted}</span> : null}
      </div>
      <div className={css.tileOwner} data-testid="member-owner">{`${m.owner} · ${m.role}`}</div>
      <div className={css.tileDoing} data-idle={idle ? 'true' : undefined} data-testid="member-doing">{doing}</div>
      <div className={css.tileButtons}>
        {actions.map((a) => (
          <button key={a.id} type="button" className={css.smallButton} data-action={a.id} disabled={!!disabled} onClick={(event) => { event.stopPropagation(); onPress(item, a); }}>{a.label}</button>
        ))}
        <button type="button" className={css.smallButton} data-action="more" aria-label={t.moreLabel(item.title)} title={t.more} onClick={(event) => { event.stopPropagation(); onOpen(item); }}>⋯</button>
      </div>
    </div>
  );
}
