import { describe, it, expect } from 'vitest';
import { CLARIFY_TASKS, createIterationViaRpc, createTestHost } from './helpers.js';

const nowIso = () => new Date().toISOString();

async function approveAndSettle(host, iterationId) {
  const { service } = host;
  await service.approveAllTasks(iterationId);
  await service.runner.waitForIdle();
  let iteration = await service.getIteration(iterationId);
  if (iteration.stages.design?.status === 'waiting') {
    for (const design of iteration.stages.design.designs ?? []) {
      if (!design.approved) await service.approveDesign(iterationId, design.taskId);
    }
    await service.runner.waitForIdle();
    iteration = await service.getIteration(iterationId);
  }
  return iteration;
}

async function acceptAll(host, iterationId) {
  const { service } = host;
  let iteration = await service.getIteration(iterationId);
  for (const task of iteration.tasks) {
    if (task.acceptance?.status === 'passed') continue;
    await service.submitAcceptance(iterationId, task.taskId, true);
  }
  await service.runner.waitForIdle();
  return service.getIteration(iterationId);
}

function designReport() {
  return {
    outcome: 'completed',
    summary: '已产出 2 个页面设计',
    data: {
      designs: [
        {
          taskId: 'T-01',
          link: 'https://artideck.dev/a/demo',
          summary: '页面骨架',
          files: [{ path: 'design/t-01.html', change: 'added', content: '<main></main>' }],
        },
        {
          taskId: 'T-02',
          link: 'https://artideck.dev/a/demo',
          summary: '列表筛选',
          files: [{ path: 'design/t-02.html', change: 'added', content: '<section></section>' }],
        },
      ],
    },
  };
}

function apiReport() {
  return {
    outcome: 'completed',
    summary: '已生成 2 个接口与统一函数',
    data: {
      files: [
        {
          path: 'packages/panel/src/api/commodity.ts',
          change: 'added',
          summary: '新增统一接口函数',
          content: 'export const list = () => [];',
        },
        {
          path: 'packages/panel/src/api/types.ts',
          change: 'added',
          summary: '新增类型',
          content: 'export interface Item { id: string }',
        },
      ],
      endpoints: [
        { name: 'list', status: 'done' },
        { name: 'detail', status: 'done' },
      ],
      questions: [],
    },
  };
}

describe('restart resume — session monitoring continues', () => {
  it('re-attaches a running clarify session and finalizes it without sending a new prompt', async () => {
    const host = await createTestHost({ config: { resumeGraceMs: 0, resumePollMs: 5 } });
    const { service, agentDriver } = host;
    const iteration = await createIterationViaRpc(service, host.project);
    await service.registry.mutate((draft) => {
      const it = draft.iterations.find((item) => item.id === iteration.id);
      it.stages.clarify = {
        ...it.stages.clarify,
        status: 'running',
        gate: 'pending',
        error: null,
        summary: '',
        progress: null,
      };
      it.tasks = [];
      it.blockedReason = null;
      it.stage = 'clarify';
    });
    agentDriver.setAttachHandler(async () => ({
      outcome: 'completed',
      summary: '重启后续接完成',
      data: { tasks: CLARIFY_TASKS },
      report: { status: 'completed' },
    }));
    const promptsBefore = agentDriver.calls.length;
    await service.runner.reconcile();
    await service.runner.waitForIdle();
    const after = await service.getIteration(iteration.id);
    expect(after.stages.clarify.status).toBe('waiting');
    expect(after.tasks).toHaveLength(3);
    expect(agentDriver.attachCalls).toHaveLength(1);
    expect(agentDriver.attachCalls[0]).toMatchObject({
      sessionId: 'fake-session-1',
      cwd: host.project.path,
    });
    // No new prompt was sent to the resumed session.
    expect(agentDriver.calls.length).toBe(promptsBefore);
  });

  it('resumes parallel design and api sessions after a restart', async () => {
    const host = await createTestHost({ config: { resumeGraceMs: 0, resumePollMs: 5 } });
    const { service, agentDriver } = host;
    const iteration = await createIterationViaRpc(service, host.project);
    await service.registry.mutate((draft) => {
      const it = draft.iterations.find((item) => item.id === iteration.id);
      for (const task of it.tasks) task.approval = 'approved';
      it.stages.design = {
        key: 'design',
        status: 'running',
        gate: 'pending',
        round: 1,
        files: [],
        sessionId: 'sess-design',
        branch: 'story/712374811/design',
        worktree: 'D:/wt/design',
        startedAt: nowIso(),
      };
      it.stages.api = {
        key: 'api',
        status: 'running',
        gate: 'pending',
        round: 1,
        files: [],
        sessionId: 'sess-api',
        branch: 'story/712374811/api',
        worktree: 'D:/wt/api',
        startedAt: nowIso(),
      };
      it.stage = 'clarify';
      it.blockedReason = null;
    });
    agentDriver.setAttachHandler(async (input) => {
      if (input.sessionId === 'sess-design') return { ...designReport(), report: { status: 'completed' } };
      if (input.sessionId === 'sess-api') return { ...apiReport(), report: { status: 'completed' } };
      return null;
    });
    await service.runner.reconcile();
    await service.runner.waitForIdle();
    const after = await service.getIteration(iteration.id);
    expect(agentDriver.attachCalls.map((call) => call.sessionId).sort()).toEqual(['sess-api', 'sess-design']);
    expect(after.stages.design.status).toBe('waiting');
    expect(after.stages.design.designs).toHaveLength(2);
    expect(after.stages.api.status).toBe('passed');
    expect(after.stages.api.files.length).toBeGreaterThan(0);
  });

  it('resumes the running implement task, then drains queued tasks and validation', async () => {
    const host = await createTestHost({ config: { resumeGraceMs: 0, resumePollMs: 5 } });
    const { service, agentDriver } = host;
    const iteration = await createIterationViaRpc(service, host.project);
    await service.registry.mutate((draft) => {
      const it = draft.iterations.find((item) => item.id === iteration.id);
      for (const stage of ['design', 'api', 'sync']) {
        it.stages[stage] = { key: stage, status: 'passed', gate: 'passed', round: 1, files: [] };
      }
      it.stages.implement = {
        key: 'implement',
        status: 'running',
        gate: 'pending',
        round: 1,
        files: [],
        startedAt: nowIso(),
        summary: '1/3 任务已实现',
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
        status: 'running',
        branch: 'story/712374811/task-02',
        worktree: 'D:/wt/task-02',
        sessionId: 'sess-task-2',
        startedAt: nowIso(),
      };
      third.execution = {
        status: 'queued',
        branch: 'story/712374811/task-03',
        worktree: 'D:/wt/task-03',
      };
      it.stage = 'implement';
      it.validationBranch = null;
      it.validationCommit = null;
      it.blockedReason = null;
    });
    agentDriver.setAttachHandler(async (input) => {
      if (input.sessionId !== 'sess-task-2') return null;
      return {
        outcome: 'completed',
        summary: '任务 2 重启后续接完成',
        data: {},
        report: { status: 'completed' },
      };
    });
    await service.runner.reconcile();
    await service.runner.waitForIdle();
    const after = await service.getIteration(iteration.id);
    expect(agentDriver.attachCalls.map((call) => call.sessionId)).toEqual(['sess-task-2']);
    expect(agentDriver.attachCalls[0].cwd).toBe('D:/wt/task-02');
    for (const task of after.tasks) expect(task.execution?.status).toBe('implemented');
    expect(after.stages.implement.status).toBe('passed');
    expect(after.stages.accept.status).toBe('waiting');
    expect(after.validationBranch).toMatch(/^verify\//);
    // The queued task ran normally; the resumed task did not get a new prompt.
    expect(agentDriver.calls.some((call) => call.title.includes('task-03'))).toBe(true);
    expect(agentDriver.calls.some((call) => call.title.includes('task-02'))).toBe(false);
  });

  it('marks a stage interrupted when its session cannot be re-attached, then node retry recovers it', async () => {
    const host = await createTestHost({ config: { resumeGraceMs: 0, resumePollMs: 5 } });
    const { service, agentDriver } = host;
    const iteration = await createIterationViaRpc(service, host.project);
    await service.registry.mutate((draft) => {
      const it = draft.iterations.find((item) => item.id === iteration.id);
      it.stages.clarify = {
        ...it.stages.clarify,
        status: 'running',
        gate: 'pending',
        error: null,
        progress: null,
      };
      it.tasks = [];
      it.blockedReason = null;
      it.stage = 'clarify';
    });
    agentDriver.setAttachHandler(async () => null);
    await service.runner.reconcile();
    await service.runner.waitForIdle();
    let after = await service.getIteration(iteration.id);
    expect(after.stages.clarify.status).toBe('interrupted');
    expect(after.stages.clarify.error).toContain('未能续接');
    expect(after.blockedReason).toContain('未能续接');
    // Node-level retry starts the stage again and recovers it.
    await service.retryStage(iteration.id, 'clarify');
    await service.runner.waitForIdle();
    after = await service.getIteration(iteration.id);
    expect(after.stages.clarify.status).toBe('waiting');
    expect(after.tasks).toHaveLength(3);
    await expect(service.retryStage(iteration.id, 'clarify')).rejects.toMatchObject({
      code: 'stage_not_retryable',
    });
  });

  it('resumes a running self-check review and runs the remaining queued task fresh', async () => {
    const host = await createTestHost({ config: { resumeGraceMs: 0, resumePollMs: 5 } });
    const { service, agentDriver } = host;
    const iteration = await createIterationViaRpc(service, host.project);
    await approveAndSettle(host, iteration.id);
    await acceptAll(host, iteration.id);
    await service.registry.mutate((draft) => {
      const it = draft.iterations.find((item) => item.id === iteration.id);
      it.stage = 'self-check';
      it.stages['self-check'] = {
        key: 'self-check',
        status: 'running',
        gate: 'pending',
        round: 1,
        files: [],
        startedAt: nowIso(),
        summary: '正在自检 T-01、T-02、T-03',
      };
      it.tasks.forEach((task, index) => {
        const base = {
          prompt: null,
          source: 'project',
          promptSha256: 'abc',
          maxRounds: 3,
          residual: [],
          behaviorChanged: false,
          startedAt: nowIso(),
          finishWork: null,
        };
        if (index === 0) {
          task.selfCheck = {
            ...base,
            status: 'passed',
            passed: true,
            rounds: [{ round: 1, status: 'passed', summary: '已通过', findings: [] }],
            finishWork: { status: 'done', message: '已完成' },
          };
        } else if (index === 1) {
          task.selfCheck = {
            ...base,
            status: 'running',
            passed: false,
            rounds: [],
            progress: {
              phase: 'review',
              round: 1,
              sessionId: 'sess-review-2',
              startedAt: nowIso(),
              updatedAt: nowIso(),
            },
          };
        } else {
          task.selfCheck = {
            ...base,
            status: 'running',
            passed: false,
            rounds: [],
            progress: { phase: 'starting', round: 1, startedAt: nowIso(), updatedAt: nowIso() },
          };
        }
      });
      it.blockedReason = null;
    });
    agentDriver.setAttachHandler(async (input) => {
      if (input.sessionId !== 'sess-review-2') return null;
      return {
        outcome: 'completed',
        summary: '恢复评审通过',
        data: { passed: true, findings: [], summary: '未发现残留问题' },
        report: { status: 'completed' },
      };
    });
    const before = agentDriver.calls.length;
    await service.runner.reconcile();
    await service.runner.waitForIdle();
    const after = await service.getIteration(iteration.id);
    expect(agentDriver.attachCalls.map((call) => call.sessionId)).toEqual(['sess-review-2']);
    for (const task of after.tasks) expect(task.selfCheck?.status).toBe('passed');
    expect(after.stages['self-check'].status).toBe('passed');
    expect(after.stages.recovery?.status).toBe('waiting');
    const newCalls = agentDriver.calls.slice(before);
    expect(newCalls.some((call) => call.title.includes('task-02') && call.title.includes('self-check review'))).toBe(
      false,
    );
    expect(newCalls.some((call) => call.title.includes('task-02') && call.title.includes('finish-work'))).toBe(true);
    expect(newCalls.some((call) => call.title.includes('task-03') && call.title.includes('self-check review'))).toBe(
      true,
    );
  });
});
