// A member card (1.1): avatar, name and a state tag; "owner · role"; what he is doing; and a row of small buttons.
// Used when the mothership sends structured member info (`item.member`); older motherships still get the plain row.
import React from 'react';
import { Avatar } from './Common.jsx';
import css from './panel.module.css';

const ORDER = ['message.send', 'handoff.assign'];
const rank = (a) => { const i = ORDER.indexOf(a.id); return i < 0 ? ORDER.length : i; };
/** Send message first, then Hand over, then whatever else the mothership adds. */
export const sortActions = (actions) => [...actions].sort((a, b) => rank(a) - rank(b));

function StateTag({ item, t, now }) {
  const m = item.member;
  const kind = item.status.kind;
  const text = kind === 'offline'
    ? (m.lastSeenAt ? t.offlineAgo(t.ago(now - Date.parse(m.lastSeenAt))) : t.offline)
    : kind === 'busy' ? (item.status.label === '忙' ? t.busyTag : item.status.label) : t.online;
  return (
    <span className={css.stateTag} data-kind={kind} data-testid="status">
      {kind === 'busy' ? <span className={css.spinner} aria-hidden="true" /> : kind === 'online' ? <span className={css.dot} aria-hidden="true" /> : null}
      <span>{text}</span>
    </span>
  );
}

/** "Working on <item> · <step> · <time>", or what we can say when the mothership gave no detail; "Idle" when there is nothing to do. */
export function doingText(item, t, now) {
  const m = item.member;
  return m.working
    ? `${t.doing} ${m.working.workItem} · ${m.working.step}${m.working.since ? ` · ${t.span(now - Date.parse(m.working.since))}` : ''}`
    : item.status.kind === 'busy' ? (item.status.label === '忙' ? t.onTask : item.status.label) : t.idle;
}

export function MemberCard({ item, t, now, onOpen, onPress, disabled }) {
  const m = item.member;
  const offline = item.status.kind === 'offline';
  const doing = doingText(item, t, now);
  const actions = sortActions(item.actions);
  return (
    <div
      className={css.memberCard}
      role="button"
      tabIndex={0}
      data-testid="member-card"
      data-layout="row"
      data-item={item.id}
      data-offline={offline ? 'true' : undefined}
      onClick={() => onOpen(item)}
      onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onOpen(item); } }}
    >
      <span data-testid="avatar" className={css.avatar}>{item.avatar ? <img src={item.avatar} alt="" /> : [...(item.title || '?')][0]}</span>
      <div className={css.memberMain}>
        <div className={css.memberTop}>
          <span className={css.memberName} data-testid="member-name">{item.title}</span>
          {m.hosted ? <span className={css.hostedTag} data-testid="hosted-tag">{t.hosted}</span> : null}
          <span className={css.memberOwner} data-testid="member-owner">{`${m.owner} · ${m.role}`}</span>
          <StateTag item={item} t={t} now={now} />
        </div>
        <div className={css.memberBottom}>
          <span className={css.memberDoing} data-idle={m.working || item.status.kind === 'busy' ? undefined : 'true'} data-testid="member-doing">{doing}</span>
          <span className={css.memberButtons}>
            {actions.map((a) => (
              <button key={a.id} type="button" className={css.smallButton} data-action={a.id} disabled={!!disabled} onClick={(event) => { event.stopPropagation(); onPress(item, a); }}>{a.label}</button>
            ))}
            <button type="button" className={css.smallButton} data-action="more" aria-label={t.moreLabel(item.title)} title={t.more} onClick={(event) => { event.stopPropagation(); onOpen(item); }}>⋯</button>
          </span>
        </div>
      </div>
    </div>
  );
}
