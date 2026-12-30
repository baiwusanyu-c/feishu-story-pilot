import { Fragment, type MouseEvent, type ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import { StoryPilotMark } from './StoryPilotMark';

export interface CrumbItem {
  label: string;
  onClick?: () => void;
  href?: string;
}

/**
 * Shared page breadcrumb: a pill home link ("需求领航员" + mark), a chevron, then the current
 * project or page. Mirrors feishu-bug-doctor's header so every page reads as one product.
 */
export function Crumb({ items, onHome }: { items: CrumbItem[]; onHome?: () => void }) {
  const goHome = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if (!onHome) return;
    event.preventDefault();
    onHome();
  };
  return (
    <nav className="crumb" aria-label="面包屑">
      <a className="crumb-home" href="#/projects" onClick={goHome}>
        <StoryPilotMark size={22} className="crumb-icon" />
        <span>需求领航员</span>
      </a>
      {items.map((item, index) => {
        const current = index === items.length - 1;
        return (
          <Fragment key={`${item.label}-${index}`}>
            <ChevronRight className="crumb-sep" size={15} aria-hidden />
            {item.onClick ? (
              <a
                className="crumb-link"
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
              <span className={current ? 'crumb-current' : 'crumb-static'} aria-current={current ? 'page' : undefined}>
                {item.label}
              </span>
            )}
          </Fragment>
        );
      })}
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
