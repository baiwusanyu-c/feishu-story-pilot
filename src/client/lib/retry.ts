import type { FlowNodeKey, Iteration } from '../types';
import { NODE_LABELS } from './flow';

export interface StageRetryView {
  node: FlowNodeKey;
  label: string;
  message: string;
}

const RETRYABLE_NODES: FlowNodeKey[] = ['clarify', 'design', 'api', 'implement', 'accept', 'self-check', 'recovery'];
const ERROR_STATUSES = new Set(['blocked', 'failed', 'interrupted']);
const FLOW_ORDER: FlowNodeKey[] = ['clarify', 'design', 'api', 'implement', 'accept', 'self-check', 'recovery'];

/**
 * The node-level retry offer for a stage that ended blocked / failed / interrupted.
 * Submit keeps its own retry button in SubmitView; normal waiting/review states never show this.
 */
export function stageRetryOf(iteration: Iteration, node: FlowNodeKey): StageRetryView | null {
  if (iteration.status !== 'active') return null;
  if (!RETRYABLE_NODES.includes(node)) return null;
  const stage = iteration.stages[node];
  const status = stage?.status ?? 'not_started';
  const syncFailed = node === 'implement' && ERROR_STATUSES.has(iteration.stages.sync?.status ?? '');
  if (!ERROR_STATUSES.has(status) && !syncFailed) return null;
  if (node === 'implement') {
    const busy = iteration.tasks.some((task) =>
      ['running', 'queued', 'reworking'].includes(task.execution?.status ?? ''),
    );
    if (busy || status === 'running') return null;
  }
  if (node === 'accept' && !iteration.tasks.every((task) => task.execution?.status === 'implemented')) return null;
  const message =
    stage?.error ?? iteration.blockedReason ?? stage?.summary ?? `${NODE_LABELS[node]}未完成，修复原因后可重试`;
  return { node, label: NODE_LABELS[node], message };
}

export interface StageErrorCardView {
  /** The node the error belongs to; null when only the generic blockedReason is known. */
  node: FlowNodeKey | null;
  label: string;
  message: string;
  /** Present only when the currently viewed node itself can be retried. */
  retry: StageRetryView | null;
}

/**
 * One error-card model shared by every node view: the block that belongs to the node being viewed
 * gets its retry action; on any other node the same card reports the blocking stage without the
 * button (the user is not at that node yet). Falls back to the generic blockedReason when no stage
 * is in an error state (e.g. an acceptance re-verification prompt).
 */
export function stageErrorCardOf(iteration: Iteration, activeNode: FlowNodeKey): StageErrorCardView | null {
  if (iteration.status !== 'active') return null;
  const retry = stageRetryOf(iteration, activeNode);
  if (retry) return { node: retry.node, label: retry.label, message: retry.message, retry };
  const activeStage = iteration.stages[activeNode];
  const activeError = ERROR_STATUSES.has(activeStage?.status ?? '');
  const errorNodes = FLOW_ORDER.filter((key) => ERROR_STATUSES.has(iteration.stages[key]?.status ?? ''));
  const errorNode: FlowNodeKey | null = activeError
    ? activeNode
    : (errorNodes.find((key) => key === iteration.stage) ?? errorNodes[0] ?? null);
  const reason = iteration.blockedReason ?? null;
  if (!errorNode && !reason) return null;
  const stage = errorNode ? iteration.stages[errorNode] : null;
  const message = stage?.error ?? reason ?? stage?.summary ?? '存在阻塞，请处理';
  return {
    node: errorNode,
    label: errorNode ? NODE_LABELS[errorNode] : '当前',
    message,
    retry: null,
  };
}
