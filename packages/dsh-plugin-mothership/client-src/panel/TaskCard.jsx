// A task card (1.1): a coloured bar on the left, id (monospace), stage, update time, title, one progress line.
// Used when the mothership sends structured task info (`item.task`); older motherships still get the plain card.
import React from 'react';
import { ActionButtons } from './Common.jsx';
import css from './panel.module.css';

const ACCENT = { doing: 'doing', waiting: 'waiting', todo: 'todo', failed: 'failed', done: 'done' };

function progressLine(task, t) {
  const parts = [];
  if (task.progress && task.progress.total > 0) {
    parts.push(t.breakdown(task.progress.total));
    parts.push(t.progress(task.progress.done, task.progress.total));
  }
  if (task.assignee) parts.push(`${t.assignee} ${task.assignee}`);
  return parts.join(' · ');
}

function TaskCardInner({ item, t, now, onOpen, onPress, disabled }) {
  const task = item.task;
  const line = progressLine(task, t);
  return (
    <div
      className={css.taskCard}
      role="button"
      tabIndex={0}
      data-testid="task-card"
      data-item={item.id}
      data-accent={ACCENT[item.column] || 'todo'}
      onClick={() => onOpen(item)}
      onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onOpen(item); } }}
    >
      <div className={css.taskMeta}>
        <span className={css.taskId} data-testid="task-id">{task.workItem}</span>
        <span className={css.stageTag} data-testid="task-stage">{task.stage}</span>
        <span className={css.taskUpdated} data-testid="task-updated">{t.ago(now - Date.parse(task.updatedAt))}</span>
      </div>
      <div className={css.taskTitle} data-testid="task-title" title={task.title || item.title}>{task.title || item.title}</div>
      {line ? <div className={css.taskProgress} data-testid="task-progress">{line}</div> : null}
      {task.planToConfirm || item.actions.length ? (
        <div className={css.taskButtons}>
          {task.planToConfirm ? <button type="button" className={css.primarySmall} data-action="view-plan" disabled={!!disabled} onClick={(event) => { event.stopPropagation(); onOpen(item); }}>{t.viewPlan}</button> : null}
          <ActionButtons actions={item.actions} onPress={(a) => onPress(item, a)} className={css.inlineActions} disabled={disabled} small />
        </div>
      ) : null}
    </div>
  );
}

export const TaskCard = React.memo(TaskCardInner);
