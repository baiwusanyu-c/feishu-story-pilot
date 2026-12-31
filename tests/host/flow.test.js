import { describe, it, expect } from 'vitest';
import { CLARIFY_TASKS, createIterationViaRpc, createTestHost, PRD_URL } from './helpers.js';

async function approveTasksAndSettle(host, iterationId, { design = true, api = true } = {}) {
  const { service } = host;
  await service.approveAllTasks(iterationId);
  await service.runner.waitForIdle();
  let iteration = await service.getIteration(iterationId);
  if (design && iteration.stages.design?.status === 'waiting') {
    for (const item of iteration.stages.design.designs ?? []) {
      if (!item.approved) await service.approveDesign(iterationId, item.taskId);
    }
    await service.runner.waitForIdle();
    iteration = await service.getIteration(iterationId);
  }
  if (api && iteration.stages.api?.status === 'waiting') {
    const open = (iteration.stages.api.questions ?? []).filter((q) => q.status === 'open');
    if (open.length > 0) {
      await service.answerApiQuestions(
        iterationId,
        open.map((q) => ({ questionId: q.id, answer: '按旧接口约定' })),
      );
      await service.runner.waitForIdle();
      iteration = await service.getIteration(iterationId);
    }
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

describe('pipeline — full happy path', () => {
  it('clarify → design ∥ api → sync → implement → accept → self-check → recovery → submit', async () => {
    const host = await createTestHost();
    const { service, agentDriver, git, feishu, review, notifications } = host;
    const project = host.project;
    let iteration = await createIterationViaRpc(service, project);
    const id = iteration.id;
    expect(iteration.stage).toBe('clarify');
    expect(iteration.stages.clarify).toMatchObject({ status: 'waiting', gate: 'waiting' });
    expect(iteration.tasks.map((t) => t.taskId)).toEqual(['T-01', 'T-02', 'T-03']);
    // Clarify completion notification fired (dedupe by round).
    expect(notifications.some((n) => n.stage === 'clarify' && n.title === '需求澄清已完成')).toBe(true);

    // Approve all → both parallel lanes start.
    iteration = await approveTasksAndSettle(host, id, { design: false, api: false });
    expect(iteration.stages.clarify.status).toBe('passed');
    expect(iteration.stages.design.status).toBe('waiting'); // 2 design tasks
    expect(iteration.stages.design.designs).toHaveLength(2);
    expect(iteration.stages.design.designs[0]).toMatchObject({ taskId: 'T-01', version: 1, approved: false });
    expect(iteration.stages.design.link).toBe('https://artideck.dev/a/demo');
    expect(iteration.stages.api.status).toBe('passed');
    expect(iteration.stages.api.files.length).toBeGreaterThan(0);
    expect(iteration.stages.api.endpoints).toEqual({ total: 2, done: 2 });
    expect(iteration.stage).toBe('design');
    // Design notification fired.
    expect(notifications.some((n) => n.stage === 'design' && n.kind === 'waiting')).toBe(true);
    // Implementation must NOT start before both gates pass.
    expect(iteration.stages.implement).toBeUndefined();
    expect(iteration.validationBranch ?? null).toBeNull();
    expect(git.calls.some(([name]) => name === 'ensureTaskWorktree')).toBe(false);

    // Approve both design tasks → convergence runs sync + implementation + validation.
    for (const item of iteration.stages.design.designs) await service.approveDesign(id, item.taskId);
    await service.runner.waitForIdle();
    iteration = await service.getIteration(id);
    expect(iteration.stages.design.status).toBe('passed');
    expect(iteration.stages.sync.status).toBe('passed');
    expect(iteration.stages.implement.status).toBe('passed');
    expect(iteration.stage).toBe('accept');
    expect(iteration.stages.accept.status).toBe('waiting');
    expect(iteration.validationBranch).toMatch(/^verify\/\d{4}-\d{2}-\d{2}_id_712374811$/);
    expect(iteration.validationCommit).toBe('merge0001');
    // Every task now has a stable execution context, final prompt snapshot and Feishu dev task.
    for (const task of iteration.tasks) {
      expect(task.execution.status).toBe('implemented');
      expect(task.execution.branch).toMatch(/^story\/712374811\/task-0[123]$/);
      expect(task.execution.worktree).toContain('wt-story-712374811-task-0');
      expect(task.execution.sessionId).toBeTruthy();
      expect(task.execution.promptSnapshot).toContain(task.title);
      expect(task.execution.promptSha256).toMatch(/^[a-f0-9]{64}$/);
      expect(task.execution.feishuTaskId).toBeTruthy();
      expect(task.execution.feishuTaskStatus).toBe('synced');
    }
    expect(feishu.createdTasks).toHaveLength(3);
    expect(feishu.createdTasks[0].title).toBe('页面骨架与路由接入');
    expect(feishu.createdTasks[0].storyId).toBe('712374811');
    expect(git.calls.some(([name]) => name === 'ensureValidationBranch')).toBe(true);
    expect(notifications.some((n) => n.stage === 'accept' && n.title === '实现验收已就绪')).toBe(true);

    // Implementation prompts include PRD + design + API context.
    const taskCalls = agentDriver.calls.filter((call) => call.title.includes('· task-01 '));
    expect(taskCalls.length).toBe(1);
    expect(taskCalls[0].prompt).toContain('商品筛选与 SKU 弹窗');
    expect(taskCalls[0].prompt).toContain('https://artideck.dev/a/demo');
    expect(taskCalls[0].prompt).toContain('trellis-start');
    expect(taskCalls[0].cwd).toContain('wt-story-712374811-task-01');

    // Accept all three → self-check becomes reachable but is NOT started automatically.
    iteration = await acceptAll(host, id);
    expect(iteration.stages.accept.status).toBe('passed');
    expect(iteration.stage).toBe('self-check');
    expect(iteration.stages['self-check'].status).toBe('waiting');
    expect(iteration.tasks.every((task) => task.selfCheck?.status === 'not_started')).toBe(true);
    expect(agentDriver.calls.some((call) => call.title.includes('self-check review'))).toBe(false);

    // Manual self-check for all tasks.
    await service.startSelfCheck(id);
    await service.runner.waitForIdle();
    iteration = await service.getIteration(id);
    for (const task of iteration.tasks) {
      expect(task.selfCheck.status).toBe('passed');
      expect(task.selfCheck.rounds).toHaveLength(1);
      expect(task.selfCheck.source).toBe('builtin');
      expect(task.selfCheck.finishWork.status).toBe('done');
    }
    expect(iteration.stages['self-check'].status).toBe('passed');
    expect(iteration.stages.integration.status).toBe('passed');
    expect(iteration.stage).toBe('recovery');
    expect(iteration.recovery.status).toBe('pending');
    expect(notifications.some((n) => n.stage === 'recovery' && n.title === '自检与合入已完成')).toBe(true);

    // Recovery scenario 1: switch prefix.
    await service.recoverySwitchPrefix(id);
    await service.runner.waitForIdle();
    iteration = await service.getIteration(id);
    expect(iteration.recovery).toMatchObject({ status: 'done', action: 'prefix', mode: 'real' });
    expect(iteration.recovery.changedFiles.length).toBeGreaterThan(0);
    expect(iteration.stages.recovery).toMatchObject({ status: 'waiting', gate: 'waiting' });
    expect(notifications.some((n) => n.title === 'Mock 回收已完成')).toBe(true);

    // Approve recovery → submit waiting.
    iteration = await service.approveRecovery(id);
    expect(iteration.stage).toBe('submit');
    expect(iteration.stages.submit.status).toBe('waiting');
    expect(iteration.submit.status).toBe('pending');

    // Create MR.
    await service.createMr(id);
    await service.runner.waitForIdle();
    iteration = await service.getIteration(id);
    expect(iteration.status).toBe('completed');
    expect(iteration.stages.submit.status).toBe('passed');
    expect(iteration.submit.status).toBe('created');
    expect(iteration.submit.mr).toMatchObject({
      platform: 'yunxiao',
      targetBranch: 'qa',
      sourceBranch: 'feature/712374811-product-filter',
    });
    expect(iteration.submit.mr.url).toContain('codeup.aliyun.com');
    expect(iteration.submit.mr.title).toBe('feat: 商品筛选与 SKU 弹窗 [712374811]');
    expect(review.calls.some(([name]) => name === 'createChangeRequest')).toBe(true);
    expect(
      git.calls.some(([name, args]) => name === 'push' && args.branch === 'feature/712374811-product-filter'),
    ).toBe(true);
    expect(notifications.some((n) => n.stage === 'submit' && n.kind === 'submitted')).toBe(true);
    // Every node's agent session carries the project context needed for workspace placement.
    expect(agentDriver.calls.length).toBeGreaterThan(0);
    expect(agentDriver.calls.every((call) => call.project?.path === project.path)).toBe(true);
  });

  it('lets the user skip recovery; the MR description records the skip', async () => {
    const host = await createTestHost();
    const { service, review } = host;
    let iteration = await createIterationViaRpc(service, host.project);
    const id = iteration.id;
    await approveTasksAndSettle(host, id);
    await acceptAll(host, id);
    await service.startSelfCheck(id);
    await service.runner.waitForIdle();
    iteration = await service.skipRecovery(id);
    expect(iteration.recovery.status).toBe('skipped');
    expect(iteration.stages.recovery).toMatchObject({ status: 'skipped', gate: 'skipped' });
    expect(iteration.stage).toBe('submit');
    await service.createMr(id);
    await service.runner.waitForIdle();
    iteration = await service.getIteration(id);
    const createCall = review.calls.find(([name]) => name === 'createChangeRequest');
    expect(createCall[1].description).toMatch(/Mock 回收|恢复状态/);
    expect(createCall[1].description).toMatch(/跳过|skipped/i);
    expect(iteration.submit.status).toBe('created');
  });

  it('merge conflict during validation is resolved by the agent and recorded', async () => {
    const host = await createTestHost();
    const { service, git, agentDriver } = host;
    let iteration = await createIterationViaRpc(service, host.project);
    const id = iteration.id;
    git.validationConflicts = { conflicts: ['src/conflict.ts'], sourceBranch: 'story/712374811/task-02' };
    await approveTasksAndSettle(host, id);
    await service.runner.waitForIdle();
    iteration = await service.getIteration(id);
    expect(iteration.stage).toBe('accept');
    expect(iteration.stages.accept.status).toBe('waiting');
    expect(agentDriver.calls.some((call) => call.title.includes('· conflict'))).toBe(true);
    expect(git.calls.some(([name]) => name === 'completeValidationMerge')).toBe(true);
    expect(git.calls.some(([name]) => name === 'removeWorktree')).toBe(true);
  });
});

describe('live agent progress', () => {
  it('persists clarify progress while the agent is working and clears it when the stage settles', async () => {
    const host = await createTestHost();
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    let sawProgress = false;
    host.agentDriver.setHandler(async (input) => {
      if (String(input.title).endsWith('· clarify')) {
        sawProgress = typeof input.onProgress === 'function';
        await input.onProgress?.({ steps: 4, cursor: 9, elapsedMs: 1_200 });
        await gate;
        return { outcome: 'completed', summary: 'split done', data: { tasks: CLARIFY_TASKS } };
      }
      return { outcome: 'completed', summary: 'ok', data: {} };
    });
    const created = await host.service.createIteration({
      projectId: host.project.id,
      workItemId: '712374811',
      title: '商品筛选与 SKU 弹窗',
      prdUrl: PRD_URL,
      agent: 'codex',
      developmentBranch: 'feature/712374811-product-filter',
      targetBranch: 'qa',
      apiSource: 'infer',
      apiMode: 'mock',
    });
    let live;
    for (let i = 0; i < 100; i += 1) {
      live = await host.service.getIteration(created.id);
      if (live.stages.clarify?.progress?.steps === 4) break;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    expect(sawProgress).toBe(true);
    expect(live.stages.clarify.status).toBe('running');
    expect(live.stages.clarify.progress).toMatchObject({
      message: '读取 PRD 与项目代码，拆解任务清单',
      steps: 4,
      cursor: 9,
      elapsedMs: 1_200,
    });
    expect(live.stages.clarify.progress.updatedAt).toBeTruthy();
    release();
    await host.service.runner.waitForIdle();
    const settled = await host.service.getIteration(created.id);
    expect(settled.stages.clarify.status).toBe('waiting');
    expect(settled.stages.clarify.progress).toBeNull();
  });
});
