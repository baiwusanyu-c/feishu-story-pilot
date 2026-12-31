import { RotateCcw, TriangleAlert } from 'lucide-react';
import type { FlowNodeKey, Iteration } from '../types';
import { NODE_LABELS } from '../lib/flow';
import { stageErrorCardOf } from '../lib/retry';
import { useApp } from '../state/AppContext';
import { ActionButton } from './ActionButton';

export interface StageRetryBannerProps {
  iteration: Iteration;
  node: FlowNodeKey;
}

/**
 * Shared error card for blocked / failed / interrupted work. On the blocked node it carries the
 * retry action; on any other node it reports the same error without the button, because the user
 * has not reached that node's stage yet.
 */
export function StageRetryBanner({ iteration, node }: StageRetryBannerProps) {
  const { state, actions } = useApp();
  const card = stageErrorCardOf(iteration, node);
  if (!card) return null;
  const retry = card.retry;
  const busy = Boolean(state.busy[`retry:${node}:${iteration.id}`]);
  const hint = retry
    ? '修复原因后可直接重试本节点；已完成的产物与已通过的评审会保留。'
    : card.node === node
      ? '当前节点暂不满足重试条件；处理完成后可重试本节点。'
      : card.node
        ? `当前在查看「${NODE_LABELS[node]}」节点；回到「${card.label}」节点后可重试。`
        : '该阻塞没有节点级重试，请按提示处理后重试对应操作。';
  return (
    <div
      className={`banner error stage-retry mt14${retry ? '' : ' stage-error'}`}
      role="alert"
      data-testid={retry ? 'stage-retry' : 'stage-error'}
      data-retry-node={retry ? node : undefined}
      data-error-node={card.node ?? undefined}
    >
      <TriangleAlert size={14} aria-hidden />
      <div className="grow">
        <b>{card.label}阻塞：</b>
        {card.message}
        <div className="caption mt6">{hint}</div>
      </div>
      {retry ? (
        <ActionButton
          tone="clear"
          size="sm"
          loading={busy}
          icon={<RotateCcw size={13} aria-hidden />}
          onClick={() => void actions.retryStage(iteration.id, node)}
          data-testid="retry-stage"
        >
          重试{retry.label}
        </ActionButton>
      ) : null}
    </div>
  );
}
