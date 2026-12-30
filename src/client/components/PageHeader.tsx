import { Fragment, type ReactNode } from 'react';
import { ArrowLeft } from 'lucide-react';

export interface CrumbItem {
  label: string;
  onClick?: () => void;
  href?: string;
}

export function Crumb({ items }: { items: CrumbItem[] }) {
  return (
    <nav className="crumb" aria-label="面包屑">
      <ArrowLeft size={13} aria-hidden />
      {items.map((item, index) => (
        <Fragment key={`${item.label}-${index}`}>
          {index > 0 && (
            <span className="sep" aria-hidden>
              /
            </span>
          )}
          {item.onClick ? (
            <a
              href={item.href ?? '#'}
              onClick={(event) => {
                if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                event.preventDefault();
                item.onClick?.();
              }}
            >
              {item.label}
            </a>
          ) : (
            <span aria-current={index === items.length - 1 ? 'page' : undefined}>{item.label}</span>
          )}
        </Fragment>
      ))}
    </nav>
  );
}

export interface PageHeaderProps {
  tagline: string;
  title: string;
  subtitle?: ReactNode;
  meta?: ReactNode;
  actions?: ReactNode;
}

export function PageHeader({ tagline, title, subtitle, meta, actions }: PageHeaderProps) {
  return (
    <header className="page-head" data-testid="page-header">
      <div>
        <div className="tagline">{tagline}</div>
        <h1 className="page-title">{title}</h1>
        {subtitle ? <p className="page-sub">{subtitle}</p> : null}
        {meta ? <div className="meta-line">{meta}</div> : null}
      </div>
      {actions ? <div className="head-actions">{actions}</div> : null}
    </header>
  );
}
