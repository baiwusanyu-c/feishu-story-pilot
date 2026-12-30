import type { ReactNode } from 'react';
import { cn } from '../lib/cn';

export interface EmptyStateProps {
  icon?: ReactNode;
  title: string;
  description?: ReactNode;
  action?: ReactNode;
  className?: string;
}

export function EmptyState({ icon, title, description, action, className }: EmptyStateProps) {
  return (
    <div className={cn('fsp-empty', className)} role="status">
      {icon && <div className="fsp-empty-icon">{icon}</div>}
      <div className="fsp-empty-title">{title}</div>
      {description && <div className="fsp-empty-desc">{description}</div>}
      {action && <div className="fsp-empty-action">{action}</div>}
    </div>
  );
}

export function SkeletonPage({ title }: { title?: string }) {
  return (
    <div aria-busy="true" aria-live="polite" className="fsp-root">
      <div className="fsp-scroll">
        <main className="main">
          <div className="content" data-testid="page-loading">
            {title && <span className="sr-only">正在加载{title}…</span>}
            <div className="fsp-skeleton" style={{ width: 280, height: 30, marginBottom: 12 }} />
            <div className="fsp-skeleton" style={{ width: 420, height: 14, marginBottom: 24 }} />
            <div className="project-grid">
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className="fsp-skeleton" style={{ height: 138 }} />
              ))}
            </div>
          </div>
        </main>
      </div>
    </div>
  );
}
