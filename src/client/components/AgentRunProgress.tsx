import type { Iteration } from '../types';
import { cn } from '../lib/cn';
import { deriveRunProgress, formatElapsed } from '../lib/progress';

export interface AgentRunProgressProps {
  iteration: Iteration;
  /** Snapshot clock (`snapshot.now`), so elapsed time advances with each snapshot. */
  nowMs: number;
}

/**
 * Live Agent progress strip shown under the flow navigator while any stage, task queue or
 * self-check is running. Determinate where the work is countable (tasks / rounds); a liquid
 * shimmer where a single Agent session is working.
 */
export function AgentRunProgress({ iteration, nowMs }: AgentRunProgressProps) {
  const runs = deriveRunProgress(iteration, nowMs);
  if (runs.length === 0) return null;
  const parallel = runs.length > 1;
  return (
    <section
      className="run-strip"
      aria-label="Agent 运行进度"
      data-testid="run-progress"
      data-running-count={runs.length}
    >
      <div className="run-strip-head">
        <span className="run-live" aria-hidden>
          <i />
        </span>
        <span className="run-strip-title">Agent 正在工作</span>
        <span className="run-strip-sub">{parallel ? `${runs.length} 个阶段并行` : '实时进度'}</span>
      </div>
      <div className={cn('run-list', parallel && 'is-parallel')}>
        {runs.map((run) => (
          <div className="run-item" key={run.key} data-run={run.key} data-testid={`run-progress-${run.key}`}>
            <div className="run-item-head">
              <span className="run-item-label">{run.label}</span>
              {run.done !== null && run.total !== null ? (
                <span className="run-item-count">
                  {run.done}/{run.total}
                </span>
              ) : null}
              <span className="run-item-time">{formatElapsed(run.elapsedMs)}</span>
            </div>
            <div
              className={cn('run-bar', run.percent === null && 'is-indeterminate')}
              role="progressbar"
              aria-label={`${run.label}进度`}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={run.percent ?? undefined}
              aria-valuetext={run.percent === null ? '进行中' : `${run.percent}%`}
            >
              <span
                className="run-bar-fill"
                style={run.percent === null ? undefined : { width: `${Math.max(2, run.percent)}%` }}
              />
              <span className="run-bar-sheen" aria-hidden />
            </div>
            <div className="run-item-foot">
              <span className="run-item-message" title={run.message}>
                {run.message}
              </span>
              {run.steps !== null && run.steps > 0 ? <span className="run-item-steps">第 {run.steps} 步</span> : null}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
