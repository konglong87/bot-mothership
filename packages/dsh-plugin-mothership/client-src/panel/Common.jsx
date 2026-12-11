// Small shared pieces: status label, badges, avatar, and the buttons of one item.
import React from 'react';
import css from './panel.module.css';

export function Status({ status }) {
  return (
    <span className={css.status} data-kind={status.kind} data-testid="status">
      {status.busy ? <span className={css.spinner} aria-hidden="true" /> : <span className={css.dot} aria-hidden="true" />}
      <span>{status.label}</span>
    </span>
  );
}

export function Badges({ badges }) {
  if (!badges || !badges.length) return null;
  return (
    <>
      {badges.map((b, i) => <span key={`${b.text}-${i}`} className={css.badge} data-tone={b.tone || undefined}>{b.text}</span>)}
    </>
  );
}

export function Avatar({ item }) {
  const letter = [...(item.title || '?')][0];
  return <span className={css.avatar} aria-hidden="true">{item.avatar ? <img src={item.avatar} alt="" /> : letter}</span>;
}

/** The buttons of one item (or of the whole view); a click is handed to onPress(action). */
export function ActionButtons({ actions, onPress, primary, className, disabled, small }) {
  if (!actions || !actions.length) return null;
  return (
    <span className={className}>
      {actions.map((a) => (
        <button
          key={a.id}
          type="button"
          className={primary ? css.primaryButton : small ? css.smallButton : css.ghostButton}
          data-action={a.id}
          disabled={!!disabled}
          onClick={(event) => { event.stopPropagation(); onPress(a); }}
        >
          {a.label}
        </button>
      ))}
    </span>
  );
}
