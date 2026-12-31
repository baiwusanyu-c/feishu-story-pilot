import { describe, expect, it } from 'vitest';
import { createFixedDemoSnapshot } from '@/lib/fixtures';
import { stageErrorCardOf, stageRetryOf } from '@/lib/retry';
import type { FlowNodeKey, Iteration } from '@/types';

function iteration(scenario: Parameters<typeof createFixedDemoSnapshot>[0] = 'clarify'): Iteration {
  return createFixedDemoSnapshot(scenario).iterations[0]!;
}

describe('stageRetryOf', () => {
  it('is absent for normal waiting states and for submit (which has its own retry)', () => {
    expect(stageRetryOf(iteration('clarify'), 'clarify')).toBeNull();
    expect(stageRetryOf(iteration('design'), 'design')).toBeNull();
    expect(stageRetryOf(iteration('submit'), 'submit')).toBeNull();
    const failedSubmit = iteration('submit');
    failedSubmit.stages.submit = { ...failedSubmit.stages.submit!, status: 'failed', error: '创建 MR 失败' };
    expect(stageRetryOf(failedSubmit, 'submit')).toBeNull();
  });

  it('offers retry for blocked, failed and interrupted stages with the stage error text', () => {
    for (const status of ['blocked', 'failed', 'interrupted'] as const) {
      const it = iteration('clarify');
      it.stages.clarify = { ...it.stages.clarify!, status, error: 'Agent 未回传结构化结果' };
      expect(stageRetryOf(it, 'clarify')).toEqual({
        node: 'clarify',
        label: '需求澄清',
        message: 'Agent 未回传结构化结果',
      });
    }
    const it = iteration('design');
    it.stages.design = { ...it.stages.design!, status: 'failed', error: null, summary: '页面设计未完成' };
    it.blockedReason = null;
    expect(stageRetryOf(it, 'design')?.message).toBe('页面设计未完成');
  });

  it('does not offer retry for a cancelled iteration', () => {
    const it = iteration('clarify');
    it.status = 'cancelled';
    it.stages.clarify = { ...it.stages.clarify!, status: 'failed', error: 'x' };
    expect(stageRetryOf(it, 'clarify')).toBeNull();
  });

  it('only offers implement retry when no task is still running/queued', () => {
    const it = iteration('implement');
    it.stages.implement = { ...it.stages.implement!, status: 'blocked', error: '任务失败' };
    expect(stageRetryOf(it, 'implement')).toBeNull();
    for (const task of it.tasks) {
      task.execution = { ...task.execution, status: task.taskId === 'T-01' ? 'implemented' : 'failed' };
    }
    expect(stageRetryOf(it, 'implement')?.label).toBe('需求实现');
    it.tasks[2]!.execution = { ...it.tasks[2]!.execution, status: 'queued' };
    expect(stageRetryOf(it, 'implement')).toBeNull();
  });

  it('only offers acceptance retry once every task is implemented', () => {
    const it = iteration('accept');
    it.stages.accept = { ...it.stages.accept!, status: 'blocked', error: '验证分支更新失败' };
    it.tasks[1]!.execution = { ...it.tasks[1]!.execution, status: 'failed' };
    expect(stageRetryOf(it, 'accept')).toBeNull();
    for (const task of it.tasks) task.execution = { ...task.execution, status: 'implemented' };
    expect(stageRetryOf(it, 'accept')?.label).toBe('实现验收');
  });

  it('offers retry for self-check and recovery node errors', () => {
    const it = iteration('self-check');
    it.stages['self-check'] = { ...it.stages['self-check']!, status: 'blocked', error: 'T-03 自检未通过' };
    expect(stageRetryOf(it, 'self-check')?.message).toBe('T-03 自检未通过');
    const recovery = iteration('recovery');
    recovery.stages.recovery = { ...recovery.stages.recovery!, status: 'blocked', error: '回收失败' };
    expect(stageRetryOf(recovery, 'recovery')?.label).toBe('Mock 回收');
  });

  it('covers every retryable flow node with the right label', () => {
    const nodes: FlowNodeKey[] = ['clarify', 'design', 'api', 'implement', 'accept', 'self-check', 'recovery'];
    const it = iteration('accept');
    for (const task of it.tasks) task.execution = { ...task.execution, status: 'implemented' };
    for (const node of nodes) {
      it.stages[node] = { key: node, status: 'failed', gate: 'blocked', round: 1, files: [], error: `${node} 失败` };
      expect(stageRetryOf(it, node)?.node).toBe(node);
    }
  });
});

describe('stageErrorCardOf', () => {
  it('keeps the retry action only on the blocked node', () => {
    const it = iteration('clarify');
    it.stages.clarify = { ...it.stages.clarify!, status: 'failed', error: 'Agent 未回传结构化结果' };
    const onClarify = stageErrorCardOf(it, 'clarify');
    expect(onClarify?.retry?.node).toBe('clarify');
    const onDesign = stageErrorCardOf(it, 'design');
    expect(onDesign).toMatchObject({
      node: 'clarify',
      label: '需求澄清',
      message: 'Agent 未回传结构化结果',
      retry: null,
    });
    expect(onDesign?.retry).toBeNull();
  });

  it('uses the same card without a button on a future node while another stage is blocked', () => {
    const it = iteration('clarify');
    it.stages.clarify = { ...it.stages.clarify!, status: 'blocked', error: '等待补充 PRD' };
    it.stage = 'design';
    const card = stageErrorCardOf(it, 'design');
    expect(card).toMatchObject({ node: 'clarify', label: '需求澄清', message: '等待补充 PRD', retry: null });
    expect(stageRetryOf(it, 'design')).toBeNull();
  });

  it('prefers the blocked stage that matches the iteration stage when several exist', () => {
    const it = iteration('clarify');
    it.stages.clarify = { ...it.stages.clarify!, status: 'failed', error: '澄清失败' };
    it.stages.design = {
      key: 'design',
      status: 'blocked',
      gate: 'blocked',
      round: 1,
      files: [],
      error: '设计失败',
    };
    it.stage = 'design';
    expect(stageErrorCardOf(it, 'implement')).toMatchObject({
      node: 'design',
      label: '页面设计',
      message: '设计失败',
      retry: null,
    });
  });

  it('falls back to the generic blocked reason when no stage is in an error state', () => {
    const it = iteration('accept');
    it.blockedReason = 'T-04 行为变化，需要回到验收复验。';
    expect(stageErrorCardOf(it, 'accept')).toEqual({
      node: null,
      label: '当前',
      message: 'T-04 行为变化，需要回到验收复验。',
      retry: null,
    });
  });

  it('returns nothing when there is no error to report, and on closed iterations', () => {
    expect(stageErrorCardOf(iteration('clarify'), 'clarify')).toBeNull();
    const closed = iteration('clarify');
    closed.status = 'cancelled';
    closed.blockedReason = '已取消';
    closed.stages.clarify = { ...closed.stages.clarify!, status: 'failed', error: '失败' };
    expect(stageErrorCardOf(closed, 'clarify')).toBeNull();
  });
});
