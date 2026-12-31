import { describe, it, expect } from 'vitest';
import { createIterationViaRpc, createTestHost } from './helpers.js';

function failStage(iteration, key, message = `${key} 失败`) {
  iteration.stages[key] = {
    key,
    status: 'failed',
    gate: 'blocked',
    round: 1,
    files: [],
    error: message,
    summary: message,
  };
  iteration.blockedReason = message;
}

describe('node-level stage retry', () => {
  it('retries a failed design stage with a fresh design session', async () => {
    const host = await createTestHost();
    const { service, agentDriver } = host;
    const iteration = await createIterationViaRpc(service, host.project);
    await service.registry.mutate((draft) => {
      const it = draft.iterations.find((item) => item.id === iteration.id);
      for (const task of it.tasks) task.approval = 'approved';
      failStage(it, 'design', '页面设计未能完成');
      it.stage = 'design';
    });
    const before = agentDriver.calls.length;
    await service.retryStage(iteration.id, 'design');
    await service.runner.waitForIdle();
    const after = await service.getIteration(iteration.id);
    expect(after.stages.design.status).toBe('waiting');
    expect(after.stages.design.designs).toHaveLength(2);
    expect(agentDriver.calls.slice(before).some((call) => call.title.includes('· design'))).toBe(true);
  });

  it('retries a failed API stage with a fresh API session', async () => {
    const host = await createTestHost();
    const { service, agentDriver } = host;
    const iteration = await createIterationViaRpc(service, host.project);
    await service.registry.mutate((draft) => {
      const it = draft.iterations.find((item) => item.id === iteration.id);
      for (const task of it.tasks) task.approval = 'approved';
      failStage(it, 'api', 'API 实现失败');
      it.stage = 'api';
    });
    const before = agentDriver.calls.length;
    await service.retryStage(iteration.id, 'api');
    await service.runner.waitForIdle();
    const after = await service.getIteration(iteration.id);
    expect(after.stages.api.status).toBe('passed');
    expect(after.stages.api.files.length).toBeGreaterThan(0);
    expect(agentDriver.calls.slice(before).some((call) => call.title.includes('· api'))).toBe(true);
  });

  it('retries a blocked implement stage by requeuing failed tasks', async () => {
    const host = await createTestHost();
    const { service, agentDriver } = host;
    const iteration = await createIterationViaRpc(service, host.project);
    await service.registry.mutate((draft) => {
      const it = draft.iterations.find((item) => item.id === iteration.id);
      for (const stage of ['design', 'api', 'sync']) {
        it.stages[stage] = { key: stage, status: 'passed', gate: 'passed', round: 1, files: [] };
      }
      it.stages.implement = {
        key: 'implement',
        status: 'blocked',
        gate: 'blocked',
        round: 1,
        files: [],
        error: 'T-02 未能完成',
        summary: 'T-02 未能完成',
      };
      const [first, second, third] = it.tasks;
      first.approval = 'approved';
      second.approval = 'approved';
      third.approval = 'approved';
      first.execution = {
        status: 'implemented',
        branch: 'story/712374811/task-01',
        worktree: 'D:/wt/task-01',
        commits: 1,
        changedFiles: ['src/first.ts'],
      };
      second.execution = {
        status: 'failed',
        branch: 'story/712374811/task-02',
        worktree: 'D:/wt/task-02',
        error: 'T-02 未能完成',
      };
      third.execution = {
        status: 'interrupted',
        branch: 'story/712374811/task-03',
        worktree: 'D:/wt/task-03',
        error: '中断',
      };
      it.stage = 'implement';
      it.blockedReason = 'T-02 未能完成';
      it.validationBranch = null;
      it.validationCommit = null;
    });
    const before = agentDriver.calls.length;
    await service.retryStage(iteration.id, 'implement');
    await service.runner.waitForIdle();
    const after = await service.getIteration(iteration.id);
    for (const task of after.tasks) expect(task.execution?.status).toBe('implemented');
    expect(after.stages.implement.status).toBe('passed');
    expect(after.stages.accept.status).toBe('waiting');
    expect(agentDriver.calls.slice(before).some((call) => call.title.includes('task-02'))).toBe(true);
    expect(agentDriver.calls.slice(before).some((call) => call.title.includes('task-03'))).toBe(true);
  });

  it('routes accept / self-check / recovery retries to their stage actions', async () => {
    const host = await createTestHost();
    const { service } = host;
    const iteration = await createIterationViaRpc(service, host.project);
    const calls = [];
    const runner = service.runner;
    const restore = [];
    const stub = (name, impl) => {
      restore.push([name, runner[name]]);
      runner[name] = impl;
    };
    try {
      await service.registry.mutate((draft) => {
        const it = draft.iterations.find((item) => item.id === iteration.id);
        it.stage = 'recovery';
        it.stages.accept = {
          key: 'accept',
          status: 'blocked',
          gate: 'blocked',
          round: 1,
          files: [],
          error: '验证分支更新失败',
        };
        for (const task of it.tasks) task.execution = { ...(task.execution ?? {}), status: 'implemented' };
        it.validationBranch = 'verify/demo';
        it.stages['self-check'] = {
          key: 'self-check',
          status: 'blocked',
          gate: 'blocked',
          round: 1,
          files: [],
          error: '自检未通过',
        };
        it.stages.recovery = {
          key: 'recovery',
          status: 'blocked',
          gate: 'blocked',
          round: 1,
          files: [],
          error: '回收失败',
        };
        it.recovery = {
          status: 'pending',
          action: 'docs',
          lastInput: { apiSource: 'infer', apiLocation: null, apiLink: null },
        };
      });
      stub('_refreshValidation', async (id) => {
        calls.push(['refreshValidation', id]);
      });
      stub('startSelfCheck', async (id) => {
        calls.push(['startSelfCheck', id]);
      });
      stub('recoveryConfigureDocs', async (id, input) => {
        calls.push(['recoveryConfigureDocs', id, input.apiSource]);
      });
      await service.retryStage(iteration.id, 'accept');
      await service.retryStage(iteration.id, 'self-check');
      await service.retryStage(iteration.id, 'recovery');
      expect(calls).toEqual([
        ['refreshValidation', iteration.id],
        ['startSelfCheck', iteration.id],
        ['recoveryConfigureDocs', iteration.id, 'infer'],
      ]);
      // Prefix recovery uses its dedicated action.
      await service.registry.mutate((draft) => {
        const it = draft.iterations.find((item) => item.id === iteration.id);
        it.recovery = { ...it.recovery, action: 'prefix' };
      });
      stub('recoverySwitchPrefix', async (id) => {
        calls.push(['recoverySwitchPrefix', id]);
      });
      await service.retryStage(iteration.id, 'recovery');
      expect(calls.at(-1)).toEqual(['recoverySwitchPrefix', iteration.id]);
    } finally {
      for (const [name, original] of restore) runner[name] = original;
    }
  });

  it('rejects retries for stages without an error and for closed iterations', async () => {
    const host = await createTestHost();
    const { service } = host;
    const iteration = await createIterationViaRpc(service, host.project);
    // clarify settled to waiting: nothing to retry.
    await expect(service.retryStage(iteration.id, 'clarify')).rejects.toMatchObject({
      code: 'stage_not_retryable',
    });
    await expect(service.retryStage(iteration.id, 'submit')).rejects.toMatchObject({
      code: 'stage_not_retryable',
    });
    // Cancelled iteration refuses every retry.
    await service.cancelIteration(iteration.id);
    await expect(service.retryStage(iteration.id, 'clarify')).rejects.toMatchObject({
      code: 'iteration_closed',
    });
  });

  it('keeps recovery input for docs retry and reports missing input clearly', async () => {
    const host = await createTestHost();
    const { service } = host;
    const iteration = await createIterationViaRpc(service, host.project);
    await service.registry.mutate((draft) => {
      const it = draft.iterations.find((item) => item.id === iteration.id);
      it.stage = 'recovery';
      it.stages.recovery = {
        key: 'recovery',
        status: 'blocked',
        gate: 'blocked',
        round: 1,
        files: [],
        error: '回收失败',
      };
      it.recovery = { status: 'pending', action: 'docs', lastInput: null };
    });
    await expect(service.retryStage(iteration.id, 'recovery')).rejects.toMatchObject({
      code: 'recovery_input_missing',
    });
  });
});
