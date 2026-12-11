// Modified for this project.
// Generic confirm dialog: a small overlay with a message and two buttons.
import React from 'react';
import css from './panel.module.css';

export function ConfirmDialog({ title, message, confirmLabel, cancelLabel, danger, disabled, onCancel, onConfirm }) {
  return (
    <div className={css.modalBackdrop} onMouseDown={(event) => { if (event.target === event.currentTarget) onCancel(); }}>
      <div className={css.modal} role="alertdialog" aria-label={title}>
        <h2 className={css.modalTitle}>{title}</h2>
        <p className={css.confirmMessage}>{message}</p>
        <footer className={css.modalFooter}>
          <button type="button" className={css.ghostButton} onClick={onCancel}>{cancelLabel}</button>
          <button type="button" className={danger ? css.dangerButton : css.primaryButton} onClick={onConfirm} disabled={!!disabled}>{confirmLabel}</button>
        </footer>
      </div>
    </div>
  );
}
