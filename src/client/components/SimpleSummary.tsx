import type { ReactNode } from 'react';
import { cn } from '../lib/cn';

export interface SummaryMetric {
  value: ReactNode;
  label: string;
  tone?: 'ok' | 'wait' | 'err' | 'info';
}

export function SimpleSummary({
  kicker,
  title,
  description,
  metrics,
  children,
  className,
}: {
  kicker: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  metrics?: SummaryMetric[];
  children?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('simple-summary', className)} data-testid="simple-summary">
      <div className="ss-main">
        <div className="ss-kicker">{kicker}</div>
        <h2>{title}</h2>
        {description ? <p>{description}</p> : null}
        {children}
      </div>
      {metrics && metrics.length > 0 ? (
        <div className="ss-metrics">
          {metrics.map((metric, index) => (
            <div key={`${metric.label}-${index}`} className={cn('ss-metric', metric.tone)}>
              <b>{metric.value}</b>
              <span>{metric.label}</span>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
