import type { ReactNode } from 'react';
import { cn } from '../lib/cn';

export interface TaskRowProps {
  orb?: ReactNode;
  orbTone?: 'done' | 'wait' | 'error' | 'default';
  title: ReactNode;
  chips?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  selected?: boolean;
  onOpen?: () => void;
  compact?: boolean;
  testId?: string;
  className?: string;
}

/**
 * One list row (task list / to-do list / acceptance list). The title is the keyboard-reachable
 * open affordance; row actions are separate text buttons.
 */
export function TaskRow({
  orb,
  orbTone = 'default',
  title,
  chips,
  description,
  actions,
  selected = false,
  onOpen,
  compact = true,
  testId,
  className,
}: TaskRowProps) {
  return (
    <div
      className={cn('task-row', compact && 'compact', selected && 'is-selected', className)}
      data-testid={testId}
      data-selected={selected || undefined}
    >
      <div className={cn('task-orb', orbTone !== 'default' && orbTone)} aria-hidden>
        {orb}
      </div>
      <div className="task-main">
        <div className="task-title-line">
          {onOpen ? (
            <button type="button" className="task-title fsp-plain-btn" onClick={onOpen}>
              {title}
            </button>
          ) : (
            <span className="task-title">{title}</span>
          )}
          {chips}
        </div>
        {description ? <div className="task-desc">{description}</div> : null}
      </div>
      {actions ? <div className="task-actions row">{actions}</div> : null}
    </div>
  );
}
