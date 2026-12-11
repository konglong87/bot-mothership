// Modified for this project.
// The generic form: builds its fields from a FormSpec { fields: [{ id, label, type, required?, options? }] }.
// Field types: text, textarea, url, select, bots (a checklist of members), checkbox, combo (a text box with suggestions). Any other type (one a newer mothership adds)
// falls back to a plain text box. Submitting hands the values to onSubmit.
import React from 'react';
import css from './panel.module.css';

function BotsField({ field, value, members, t, onChange }) {
  const picked = Array.isArray(value) ? value : [];
  if (members === null) return <p className={css.confirmMessage}>{t.loading}</p>;
  if (!members.length) return <p className={css.confirmMessage}>{t.noBots}</p>;
  return (
    <div className={css.botList} role="group" aria-label={field.label}>
      {members.map((m) => (
        <label key={m.id} className={css.botOption}>
          <input
            type="checkbox"
            checked={picked.includes(m.id)}
            onChange={(event) => onChange(event.target.checked ? [...picked, m.id] : picked.filter((x) => x !== m.id))}
          />
          <span>{m.title}</span>
        </label>
      ))}
    </div>
  );
}

/** A text box with a drop-down of suggestions (filtered as you type). Typing a free value is always fine. */
function ComboField({ id, field, value, options, onChange }) {
  const [open, setOpen] = React.useState(false);
  const [active, setActive] = React.useState(-1);
  const text = value || '';
  const needle = text.trim().toLowerCase();
  const shown = options.filter((o) => !needle || o.value.toLowerCase().includes(needle) || o.label.toLowerCase().includes(needle));
  const listId = `${id}-list`;
  const pick = (o) => { onChange(o.value); setOpen(false); setActive(-1); };
  const onKeyDown = (event) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (!shown.length) return;
      event.preventDefault();
      setOpen(true);
      setActive((i) => (event.key === 'ArrowDown' ? Math.min(shown.length - 1, i + 1) : Math.max(0, i - 1)));
    } else if (event.key === 'Enter' && open && active >= 0 && shown[active]) {
      event.preventDefault(); // choosing an option must not submit the form
      pick(shown[active]);
    } else if (event.key === 'Escape' && open) {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
    }
  };
  const visible = open && shown.length > 0;
  return (
    <div className={css.combo}>
      <input
        id={id}
        className={css.input}
        type="text"
        role="combobox"
        aria-expanded={visible}
        aria-controls={listId}
        aria-autocomplete="list"
        autoComplete="off"
        placeholder={field.placeholder || undefined}
        value={text}
        onFocus={() => setOpen(true)}
        onClick={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onChange={(e) => { onChange(e.target.value); setOpen(true); setActive(-1); }}
        onKeyDown={onKeyDown}
      />
      {visible ? (
        <ul className={css.comboList} id={listId} role="listbox" aria-label={field.label}>
          {shown.map((o, i) => (
            <li
              key={o.value}
              role="option"
              aria-selected={i === active}
              className={css.comboOption}
              onMouseDown={(event) => { event.preventDefault(); pick(o); }}
              onMouseEnter={() => setActive(i)}
            >
              {o.label}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function Field({ field, value, members, options, t, onChange }) {
  const id = `msp-field-${field.id}`;
  let control;
  if (field.type === 'textarea') control = <textarea id={id} className={css.input} rows={4} placeholder={field.placeholder || undefined} value={value || ''} onChange={(e) => onChange(e.target.value)} />;
  else if (field.type === 'select') {
    control = (
      <select id={id} className={css.input} value={value || ''} onChange={(e) => onChange(e.target.value)}>
        <option value="">{t.selectNone}</option>
        {(field.options || []).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    );
  } else if (field.type === 'combo') control = <ComboField id={id} field={field} value={value} options={options || []} onChange={onChange} />;
  else if (field.type === 'bots') control = <BotsField field={field} value={value} members={members} t={t} onChange={onChange} />;
  else if (field.type === 'checkbox') {
    return (
      <div className={css.checkField}>
        <input id={id} type="checkbox" checked={value === true} onChange={(e) => onChange(e.target.checked)} />
        <label htmlFor={id}>{field.label}</label>
      </div>
    );
  }
  else control = <input id={id} className={css.input} type={field.type === 'url' ? 'url' : 'text'} placeholder={field.placeholder || undefined} value={value || ''} onChange={(e) => onChange(e.target.value)} />;
  return (
    <div className={css.field}>
      <label className={css.fieldLabel} htmlFor={id}>{field.label}{field.required ? <span className={css.requiredStar} data-testid="required-star" title={t.required}>*</span> : null}</label>
      {control}
    </div>
  );
}

const filled = (field, value) => (field.type === 'bots' ? Array.isArray(value) && value.length > 0 : typeof value === 'string' && value.trim() !== '');

export function ActionForm({ title, spec, loadMembers, loadOptions, t, onCancel, onSubmit }) {
  const fields = (spec && spec.fields) || [];
  const [values, setValues] = React.useState({});
  const [members, setMembers] = React.useState(null);
  const [pending, setPending] = React.useState(false);
  const sending = React.useRef(false); // set in the same tick as the click, so a double click cannot send twice
  const [error, setError] = React.useState('');
  const needsMembers = fields.some((f) => f.type === 'bots');
  React.useEffect(() => {
    if (!needsMembers) return undefined;
    let alive = true;
    loadMembers().then((items) => { if (alive) setMembers(items); });
    return () => { alive = false; };
  }, [needsMembers]);
  const [comboOptions, setComboOptions] = React.useState({});
  const comboIds = fields.filter((f) => f.type === 'combo').map((f) => f.id).join(',');
  React.useEffect(() => {
    if (!comboIds || !loadOptions) return undefined;
    let alive = true;
    for (const f of fields.filter((x) => x.type === 'combo')) {
      Promise.resolve(loadOptions(f)).then((list) => { if (alive) setComboOptions((prev) => ({ ...prev, [f.id]: list })); }).catch(() => {});
    }
    return () => { alive = false; };
  }, [comboIds]);
  const missing = fields.some((f) => f.required && !filled(f, values[f.id]));
  const submit = async (event) => {
    event.preventDefault();
    if (missing || pending || sending.current) return;
    sending.current = true;
    const input = {};
    for (const f of fields) {
      const v = values[f.id];
      if (f.type === 'bots') input[f.id] = Array.isArray(v) ? v : [];
      else if (f.type === 'checkbox') input[f.id] = v === true;
      else if (typeof v === 'string' && v.trim() !== '') input[f.id] = v.trim();
    }
    setPending(true);
    setError('');
    const r = await onSubmit(input);
    sending.current = false;
    setPending(false);
    if (!r.ok && !r.skipped) setError(r.message || t.failed);
  };
  return (
    <div className={css.modalBackdrop} onMouseDown={(event) => { if (event.target === event.currentTarget) onCancel(); }}>
      <form className={css.modal} role="dialog" aria-label={title} onSubmit={submit} data-testid="form">
        <h2 className={css.modalTitle}>{title}</h2>
        {fields.map((f) => <Field key={f.id} field={f} value={values[f.id]} members={members} options={comboOptions[f.id]} t={t} onChange={(v) => setValues({ ...values, [f.id]: v })} />)}
        {error ? <p className={css.formError} role="alert">{error}</p> : null}
        <footer className={css.modalFooter}>
          <button type="button" className={css.ghostButton} onClick={onCancel}>{t.cancel}</button>
          <button type="submit" className={css.primaryButton} disabled={missing || pending}>{pending ? <span className={css.spinner} data-light="true" aria-hidden="true" /> : null}{pending ? t.working : t.submit}</button>
        </footer>
      </form>
    </div>
  );
}
