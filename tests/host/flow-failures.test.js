import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { createIterationViaRpc, createTestHost, defaultAgentHandler } from './helpers.js';

async function toAccept(host, iterationId) {
  const { service } = host;
  await service.approveAllTasks(iterationId);
  await service.runner.waitForIdle();
  const iteration = await service.getIteration(iterationId);
  for (const design of iteration.stages.design?.designs ?? []) {
    if (!design.approved) await service.approveDesign(iterationId, design.taskId);
  }
  await service.runner.waitForIdle();
  return service.getIteration(iterationId);
}

async function toRecovery(host, iterationId) {
  const { service } = host;
  let iteration = await toAccept(host, iterationId);
  for (const task of iteration.tasks) await service.submitAcceptance(iterationId, task.taskId, true);
  await service.runner.waitForIdle();
  await service.startSelfCheck(iterationId);
  await service.runner.waitForIdle();
  return service.getIteration(iterationId);
}

describe('task failures & retries', () => {
  it('marks the implementation blocked when an agent task fails, then recovers via retry on the same context', async () => {
    const host = await createTestHost();
    const { service, agentDriver, notifications } = host;
    let task01Calls = 0;
    const base = defaultAgentHandler();
    agentDriver.setHandler(async (input) => {
      if (input.title.includes('· task-01 ')) {
        task01Calls += 1;
        if (task01Calls === 1) return { outcome: 'failed', summary: '无法实现页面壳', error: '缺少路由约定' };
      }
      return base(input);
    });
    let iteration = await createIterationViaRpc(service, host.project);
    const id = iteration.id;
    iteration = await toAccept(host, id);
    expect(iteration.tasks.find((task) => task.taskId === 'T-01').execution).toMatchObject({
      status: 'failed',
      error: '缺少路由约定',
    });
    expect(iteration.stages.implement).toMatchObject({ status: 'blocked', gate: 'blocked' });
    expect(iteration.blockedReason).toContain('T-01');
    expect(iteration.validationBranch ?? null).toBeNull();
    expect(notifications.length).toBeGreaterThan(0);
    const first = iteration.tasks.find((task) => task.taskId === 'T-01').execution;
    // Retry reuses branch/worktree/session.
    await service.retryTask(id, 'T-01');
    await service.runner.waitForIdle();
    iteration = await service.getIteration(id);
    const retried = iteration.tasks.find((task) => task.taskId === 'T-01').execution;
    expect(retried.status).toBe('implemented');
    expect(retried.branch).toBe(first.branch);
    expect(retried.worktree).toBe(first.worktree);
    expect(retried.sessionId).toBe(first.sessionId);
    expect(iteration.stages.implement.status).toBe('passed');
    expect(iteration.stage).toBe('accept');
    expect(iteration.validationBranch).toBeTruthy();
    await expect(service.retryTask(id, 'T-99')).rejects.toMatchObject({ code: 'task_not_found' });
    await expect(service.retryTask(id, 'T-01')).resolves.toBeTruthy();
  });

  it('refuses to trust a completion claim without git evidence', async () => {
    const host = await createTestHost();
    const { service, git } = host;
    let iteration = await createIterationViaRpc(service, host.project);
    const worktree = path.join(host.worktreesRoot, 'wt-story-712374811-task-01');
    git.commitsByWorktree.set(worktree, []);
    git.changedFilesByWorktree.set(worktree, []);
    git.statusResult = { dirty: false, porcelain: '', diffStat: '' };
    iteration = await toAccept(host, iteration.id);
    const task = iteration.tasks.find((item) => item.taskId === 'T-01');
    expect(task.execution.status).toBe('failed');
    expect(task.execution.error).toContain('未产生提交或文件改动证据');
    expect(iteration.stages.implement.status).toBe('blocked');
  });

  it('refuses retry for a task that is still running', async () => {
    const host = await createTestHost();
    const { service, agentDriver } = host;
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    let first = true;
    agentDriver.setHandler(async (input) => {
      if (input.title.includes('· task-02 ') && first) {
        first = false;
        await gate;
      }
      return defaultAgentHandler()(input);
    });
    let iteration = await createIterationViaRpc(service, host.project);
    await service.approveAllTasks(iteration.id);
    await service.runner.waitForIdle();
    iteration = await service.getIteration(iteration.id);
    for (const design of iteration.stages.design.designs) await service.approveDesign(iteration.id, design.taskId);
    // Do not wait for idle: task-02 is blocked inside the agent handler.
    await new Promise((resolve) => setTimeout(resolve, 60));
    const running = await service.getIteration(iteration.id);
    const t2 = running.tasks.find((task) => task.taskId === 'T-02');
    if (t2.execution?.status === 'running') {
      await expect(service.retryTask(iteration.id, 'T-02')).rejects.toMatchObject({ code: 'task_running' });
    }
    release();
    await service.runner.waitForIdle();
    const done = await service.getIteration(iteration.id);
    expect(done.tasks.every((task) => task.execution.status === 'implemented')).toBe(true);
  });
});

describe('Feishu dev task sync', () => {
  it('keeps local implementation running when Feishu task creation fails and retries idempotently', async () => {
    const host = await createTestHost();
    const { service, feishu } = host;
    feishu.failCreate = true;
    let iteration = await createIterationViaRpc(service, host.project);
    iteration = await toAccept(host, iteration.id);
    expect(iteration.stage).toBe('accept');
    for (const task of iteration.tasks) {
      expect(task.execution.feishuTaskStatus).toBe('failed');
      expect(task.execution.feishuTaskError).toBeTruthy();
      expect(task.execution.status).toBe('implemented');
    }
    feishu.failCreate = false;
    await service.syncFeishuTasks(iteration.id);
    iteration = await service.getIteration(iteration.id);
    for (const task of iteration.tasks) {
      expect(task.execution.feishuTaskStatus).toBe('synced');
      expect(task.execution.feishuTaskId).toBeTruthy();
    }
    expect(feishu.createdTasks).toHaveLength(3);
    // A second sync is a no-op (idempotent: no duplicate tasks).
    await service.syncFeishuTasks(iteration.id);
    expect(feishu.createdTasks).toHaveLength(3);
  });
});

describe('stage sync failures', () => {
  it('blocks implementation when a sync merge conflict cannot be resolved and allows retry', async () => {
    const host = await createTestHost();
    const { service, git, agentDriver, notifications } = host;
    let conflictShouldFail = true;
    const base = defaultAgentHandler();
    agentDriver.setHandler(async (input) => {
      if (input.title.includes('· conflict')) {
        if (conflictShouldFail) return { outcome: 'failed', summary: '', error: '无法解决冲突' };
        return { outcome: 'completed', summary: '冲突已解决', data: {} };
      }
      return base(input);
    });
    let iteration = await createIterationViaRpc(service, host.project);
    const id = iteration.id;
    await service.approveAllTasks(id);
    await service.runner.waitForIdle();
    iteration = await service.getIteration(id);
    git.mergeConflicts.set('story/712374811/design', ['src/conflict.ts']);
    for (const design of iteration.stages.design.designs) {
      await service.approveDesign(id, design.taskId);
    }
    await service.runner.waitForIdle();
    iteration = await service.getIteration(id);
    expect(iteration.stages.sync).toMatchObject({ status: 'failed', gate: 'blocked' });
    expect(iteration.blockedReason).toContain('冲突未能解决');
    expect(iteration.stages.implement).toMatchObject({ status: 'blocked', gate: 'blocked' });
    expect(notifications.some((n) => n.stage === 'implement' && n.kind === 'blocked')).toBe(true);
    // Retry sync after the conflict can be resolved.
    conflictShouldFail = false;
    git.mergeConflicts.clear();
    await service.startImplementation(id);
    await service.runner.waitForIdle();
    iteration = await service.getIteration(id);
    expect(iteration.stages.sync.status).toBe('passed');
    expect(iteration.stage).toBe('accept');
    expect(iteration.tasks.every((task) => task.execution.status === 'implemented')).toBe(true);
  });

  it('does not retry sync until both parallel gates are done', async () => {
    const host = await createTestHost();
    const iteration = await createIterationViaRpc(host.service, host.project);
    await expect(host.service.startImplementation(iteration.id)).rejects.toMatchObject({ code: 'stage_unavailable' });
  });
});

describe('recovery stage', () => {
  it('runs the docs scenario, updates API source and changed files, then approves into submit', async () => {
    const host = await createTestHost();
    const { service, notifications } = host;
    let iteration = await createIterationViaRpc(service, host.project);
    const id = iteration.id;
    iteration = await toRecovery(host, id);
    expect(iteration.stage).toBe('recovery');
    // Approving before executing anything is refused.
    await expect(service.approveRecovery(id)).rejects.toMatchObject({ code: 'recovery_not_ready' });
    await expect(service.recoveryConfigureDocs(id, { apiSource: 'bogus', apiLocation: 'x' })).rejects.toMatchObject({
      code: 'invalid_source',
    });
    await expect(service.recoveryConfigureDocs(id, { apiSource: 'feishu-doc', apiLocation: '' })).rejects.toMatchObject(
      { code: 'invalid_location' },
    );
    await expect(service.recoveryConfigureDocs(id, { apiSource: 'apifox', apiLocation: '' })).rejects.toMatchObject({
      code: 'invalid_location',
    });
    await service.recoveryConfigureDocs(id, {
      apiSource: 'feishu-doc',
      apiLocation: 'https://chapanda.feishu.cn/docx/ApiSpec',
    });
    await service.runner.waitForIdle();
    iteration = await service.getIteration(id);
    expect(iteration.recovery).toMatchObject({ status: 'done', action: 'docs', apiSource: 'feishu-doc' });
    expect(iteration.recovery.changedFiles.length).toBeGreaterThan(0);
    expect(iteration.stages.recovery.status).toBe('waiting');
    const recoveryCall = host.agentDriver.calls.filter((call) => call.title.includes('· recovery')).pop();
    expect(recoveryCall.prompt).toContain('https://chapanda.feishu.cn/docx/ApiSpec');
    expect(notifications.some((n) => n.title === 'Mock 回收已完成')).toBe(true);
    iteration = await service.approveRecovery(id);
    expect(iteration.stage).toBe('submit');
    expect(iteration.submit.status).toBe('pending');
    // Once approved, recovery actions and skip are refused.
    await expect(service.recoverySwitchPrefix(id)).rejects.toMatchObject({ code: 'stage_unavailable' });
    await expect(service.skipRecovery(id)).rejects.toMatchObject({ code: 'stage_unavailable' });
  });

  it('records a failed recovery attempt and allows retry', async () => {
    const host = await createTestHost();
    const { service, agentDriver, notifications } = host;
    let fail = true;
    const base = defaultAgentHandler();
    agentDriver.setHandler(async (input) => {
      if (input.title.includes('· recovery')) {
        if (fail) return { outcome: 'failed', summary: '', error: '接口文档无法读取' };
        return { outcome: 'completed', summary: '重跑完成', data: {} };
      }
      return base(input);
    });
    let iteration = await createIterationViaRpc(service, host.project);
    const id = iteration.id;
    await toRecovery(host, id);
    await service.recoverySwitchPrefix(id);
    await service.runner.waitForIdle();
    iteration = await service.getIteration(id);
    expect(iteration.recovery.status).toBe('pending');
    expect(iteration.recovery.error).toContain('接口文档无法读取');
    expect(iteration.stages.recovery).toMatchObject({ status: 'blocked', gate: 'blocked' });
    expect(iteration.blockedReason).toContain('接口文档无法读取');
    expect(notifications.some((n) => n.title === 'Mock 回收需要处理')).toBe(true);
    // Skip is still allowed after a failed attempt.
    await service.skipRecovery(id);
    iteration = await service.getIteration(id);
    expect(iteration.recovery.status).toBe('skipped');
    expect(iteration.stage).toBe('submit');
    // Skipping twice is a no-op.
    const again = await service.skipRecovery(iteration.id);
    expect(again.stage).toBe('submit');
  });

  it('refuses recovery actions outside the recovery stage', async () => {
    const host = await createTestHost();
    const iteration = await createIterationViaRpc(host.service, host.project);
    await expect(host.service.recoverySwitchPrefix(iteration.id)).rejects.toMatchObject({ code: 'stage_unavailable' });
    await expect(host.service.recoveryConfigureDocs(iteration.id, { apiSource: 'infer' })).rejects.toMatchObject({
      code: 'stage_unavailable',
    });
    await expect(host.service.approveRecovery(iteration.id)).rejects.toMatchObject({ code: 'stage_unavailable' });
    await expect(host.service.skipRecovery(iteration.id)).rejects.toMatchObject({ code: 'stage_unavailable' });
  });
});

describe('submit failures & retries', () => {
  it('reports push failure, keeps local state, and retries idempotently', async () => {
    const host = await createTestHost();
    const { service, git, review, notifications } = host;
    let iteration = await createIterationViaRpc(service, host.project);
    const id = iteration.id;
    await toRecovery(host, id);
    await service.skipRecovery(id);
    git.failPush = 1;
    await service.createMr(id);
    await service.runner.waitForIdle();
    iteration = await service.getIteration(id);
    expect(iteration.submit.status).toBe('failed');
    expect(iteration.submit.checks.push).toBe(false);
    expect(iteration.submit.error).toContain('推送开发主分支失败');
    expect(iteration.stages.submit).toMatchObject({ status: 'blocked', gate: 'blocked' });
    expect(iteration.status).toBe('active');
    expect(notifications.some((n) => n.title === '提测失败')).toBe(true);
    expect(review.calls.filter(([name]) => name === 'createChangeRequest')).toHaveLength(0);
    // Retry succeeds.
    await service.createMr(id);
    await service.runner.waitForIdle();
    iteration = await service.getIteration(id);
    expect(iteration.submit.status).toBe('created');
    expect(iteration.status).toBe('completed');
    expect(review.calls.filter(([name]) => name === 'createChangeRequest')).toHaveLength(1);
  });

  it('reports MR creation failure and retries without duplicating', async () => {
    const host = await createTestHost();
    const { service, review } = host;
    let iteration = await createIterationViaRpc(service, host.project);
    const id = iteration.id;
    await toRecovery(host, id);
    await service.skipRecovery(id);
    review.fail = new Error('platform 500');
    await service.createMr(id);
    await service.runner.waitForIdle();
    iteration = await service.getIteration(id);
    expect(iteration.submit.status).toBe('failed');
    expect(iteration.submit.error).toContain('platform 500');
    review.fail = null;
    await service.createMr(id);
    await service.runner.waitForIdle();
    iteration = await service.getIteration(id);
    expect(iteration.submit.status).toBe('created');
    expect(iteration.status).toBe('completed');
    // A third click returns the existing MR without creating another.
    await service.createMr(id);
    await service.runner.waitForIdle();
    // One failed attempt + one successful attempt; the third click reused the recorded MR.
    expect(review.calls.filter(([name]) => name === 'createChangeRequest')).toHaveLength(2);
  });

  it('blocks MR creation when the development worktree is dirty', async () => {
    const host = await createTestHost();
    const { service, git, review } = host;
    let iteration = await createIterationViaRpc(service, host.project);
    const id = iteration.id;
    await toRecovery(host, id);
    await service.skipRecovery(id);
    git.statusResult = { dirty: true, porcelain: ' M a.ts', diffStat: '1 file changed' };
    await service.createMr(id);
    await service.runner.waitForIdle();
    iteration = await service.getIteration(id);
    expect(iteration.submit.status).toBe('failed');
    expect(iteration.submit.checks.clean).toBe(false);
    expect(iteration.submit.error).toContain('未提交改动');
    expect(review.calls.filter(([name]) => name === 'createChangeRequest')).toHaveLength(0);
  });

  it('reuses an existing open PR for GitHub projects', async () => {
    const host = await createTestHost();
    const { service, review, git } = host;
    // Switch the project to GitHub and seed an existing open PR.
    await service.registry.mutate((draft) => {
      const project = draft.projects.find((p) => p.id === host.project.id);
      project.platform = 'github';
      project.repo = 'acme/demo-app';
    });
    review.existing = { id: '77', number: 77, url: 'https://github.com/acme/demo-app/pull/77' };
    let iteration = await createIterationViaRpc(service, service.registry.state.projects[0]);
    const id = iteration.id;
    await toRecovery(host, id);
    await service.skipRecovery(id);
    await service.createMr(id);
    await service.runner.waitForIdle();
    iteration = await service.getIteration(id);
    expect(iteration.submit.status).toBe('created');
    expect(iteration.submit.mr).toMatchObject({
      platform: 'github',
      number: 77,
      url: 'https://github.com/acme/demo-app/pull/77',
    });
    expect(review.calls.some(([name]) => name === 'findOpenPull')).toBe(true);
    expect(review.calls.some(([name]) => name === 'createPullRequest')).toBe(false);
    void git;
  });
});

describe('restart reconciliation', () => {
  it('marks running stages/tasks/self-checks/jobs as interrupted without replaying them', async () => {
    const host = await createTestHost();
    const { service } = host;
    const iteration = await createIterationViaRpc(service, host.project);
    await service.registry.mutate((draft) => {
      const it = draft.iterations.find((item) => item.id === iteration.id);
      it.stages.clarify.status = 'running';
      it.stages.implement = { key: 'implement', status: 'running', gate: 'pending', round: 1, files: [] };
      it.tasks.push({
        taskId: 'T-09',
        index: 8,
        version: 1,
        title: 'running task',
        goal: '',
        types: [],
        scope: '',
        nonGoals: '',
        description: '',
        verificationPoints: [],
        estimateHours: 1,
        needsDesign: false,
        basePrompt: '',
        dependencies: [],
        approval: 'approved',
        execution: { status: 'running', branch: 'b', worktree: 'w' },
        acceptance: null,
        selfCheck: { status: 'running', rounds: [{ round: 1, status: 'running', summary: '' }], residual: [] },
      });
      it.jobs = { clarify: { status: 'running' }, done: { status: 'succeeded' } };
    });
    await service.runner.reconcile();
    const after = await service.getIteration(iteration.id);
    expect(after.stages.clarify.status).toBe('interrupted');
    expect(after.stages.implement.status).toBe('interrupted');
    expect(after.tasks.find((task) => task.taskId === 'T-09').execution.status).toBe('interrupted');
    expect(after.tasks.find((task) => task.taskId === 'T-09').selfCheck.status).toBe('interrupted');
    expect(after.tasks.find((task) => task.taskId === 'T-09').selfCheck.rounds[0].status).toBe('failed');
    expect(after.jobs.clarify.status).toBe('interrupted');
    expect(after.jobs.done.status).toBe('succeeded');
    expect(after.blockedReason).toContain('已中断');
    // Nothing was replayed: no new agent calls were made by reconcile.
    expect(host.agentDriver.calls).toHaveLength(1);
  });
});
