import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { Runner, normalizeTaskDraft } from '../../src/host/runner.js';
import {
  CLARIFY_TASKS,
  PRD_URL,
  createIterationViaRpc,
  createTestHost,
  defaultAgentHandler,
  writeTempFile,
} from './helpers.js';

const API_ONLY_TASK = {
  taskId: 'T-01',
  title: '统一商品 API 类型与函数',
  goal: '交付接口类型与统一函数',
  types: ['api', 'logic'],
  scope: '类型、统一函数与错误映射',
  nonGoals: '不实现页面交互',
  description: '类型、统一函数与错误映射',
  verificationPoints: ['类型覆盖列表与 SKU 接口', '统一函数按前缀切换'],
  estimateHours: 1.5,
  needsDesign: false,
  basePrompt: '只实现统一商品 API 类型与函数。',
};

function captureLogs() {
  const warnings = [];
  const errors = [];
  const logger = {
    info() {},
    warn: (...args) => warnings.push(args.map(String).join(' ')),
    error: (...args) => errors.push(args.map(String).join(' ')),
  };
  return { logger, warnings, errors };
}

function attachLogger(host) {
  const captured = captureLogs();
  host.service.logger = captured.logger;
  host.service.runner.logger = captured.logger;
  return captured;
}

function clarifyWith(tasks) {
  const base = defaultAgentHandler();
  return async (input) => {
    if (String(input.title ?? '').includes('· clarify')) {
      return { outcome: 'completed', summary: '自定义拆解', data: { tasks } };
    }
    return base(input);
  };
}

function baseIterationInput(projectId, overrides = {}) {
  return {
    projectId,
    workItemId: '712374811',
    title: '商品筛选与 SKU 弹窗',
    prdUrl: PRD_URL,
    agent: 'codex',
    developmentBranch: 'feature/712374811-product-filter',
    targetBranch: 'qa',
    apiSource: 'infer',
    apiMode: 'mock',
    ...overrides,
  };
}

async function toAccept(host, iterationId) {
  const { service } = host;
  await service.approveAllTasks(iterationId);
  await service.runner.waitForIdle();
  let iteration = await service.getIteration(iterationId);
  for (const design of iteration.stages.design?.designs ?? []) {
    if (!design.approved) await service.approveDesign(iterationId, design.taskId);
  }
  await service.runner.waitForIdle();
  return service.getIteration(iterationId);
}

async function toSelfCheck(host, iterationId) {
  const { service } = host;
  const iteration = await toAccept(host, iterationId);
  for (const task of iteration.tasks) {
    if (task.acceptance?.status !== 'passed') await service.submitAcceptance(iterationId, task.taskId, true);
  }
  await service.runner.waitForIdle();
  return service.getIteration(iterationId);
}

async function toRecovery(host, iterationId) {
  const { service } = host;
  await toSelfCheck(host, iterationId);
  await service.startSelfCheck(iterationId);
  await service.runner.waitForIdle();
  return service.getIteration(iterationId);
}

async function toSubmit(host, iterationId) {
  const { service } = host;
  await toRecovery(host, iterationId);
  await service.skipRecovery(iterationId);
  return service.getIteration(iterationId);
}

/** Make runner._mutateIteration reject its Nth call (used to exercise onSession catch guards). */
async function withMutationFailure(host, failAt, call) {
  const runner = host.service.runner;
  const original = runner._mutateIteration.bind(runner);
  let count = 0;
  runner._mutateIteration = async (id, mutator) => {
    count += 1;
    if (count === failAt) throw new Error('onSession mutation exploded');
    return original(id, mutator);
  };
  try {
    return await call();
  } finally {
    runner._mutateIteration = original;
  }
}

/** Remove a task from every registry draft right before each mutator runs. */
async function withTaskRemoved(host, taskId, call) {
  const registry = host.service.registry;
  const original = registry.mutate.bind(registry);
  registry.mutate = async (mutator) =>
    original((draft) => {
      for (const iteration of draft.iterations) {
        iteration.tasks = (iteration.tasks ?? []).filter((task) => task.taskId !== taskId);
      }
      return mutator(draft);
    });
  try {
    return await call();
  } finally {
    registry.mutate = original;
  }
}

describe('runner branches — plumbing & guards', () => {
  it('normalizeTaskDraft reports missing titles with defaults', () => {
    const { task, errors } = normalizeTaskDraft({ verificationPoints: ['可验证'] }, 0);
    expect(errors.join(' ')).toContain('缺少标题');
    expect(task.title).toBe('');
    expect(task.basePrompt).toContain('未命名任务');
    expect(task.estimateHours).toBe(1);
    expect(task.basePrompt).toContain('T-01');
  });

  it('a minimal Runner uses default collaborators, de-dupes jobs and logs job failures', async () => {
    const host = await createTestHost();
    const { service, project } = host;
    const iteration = await createIterationViaRpc(service, project);
    const captured = captureLogs();
    const runner = new Runner({
      registry: service.registry,
      config: service.config,
      logger: captured.logger,
      git: host.git,
      agentDriver: host.agentDriver,
    });

    expect(runner._nowIso()).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(runner._context(iteration.id).iteration.id).toBe(iteration.id);
    let contextError = null;
    try {
      runner._context('missing');
    } catch (caught) {
      contextError = caught;
    }
    expect(contextError).toMatchObject({ code: 'iteration_not_found' });
    await expect(runner._mutateIteration('missing', () => undefined)).rejects.toMatchObject({
      code: 'iteration_not_found',
    });

    await service.registry.mutate((draft) => {
      draft.projects = [];
    });
    contextError = null;
    try {
      runner._context(iteration.id);
    } catch (caught) {
      contextError = caught;
    }
    expect(contextError).toMatchObject({ code: 'project_not_found' });
    await service.registry.mutate((draft) => {
      draft.projects.push(project);
    });

    // _run: a second call for the same key reuses the in-flight promise.
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const first = runner._run('dedupe', async () => {
      await gate;
      return 'done';
    });
    const second = runner._run('dedupe', async () => 'other');
    expect(second).toBe(first);
    release();
    await expect(first).resolves.toBe('done');
    expect(runner.isInFlight('dedupe')).toBe(false);

    await runner._run('failing-job', async () => {
      throw new Error('job exploded');
    });
    expect(
      captured.warnings.some((line) => line.includes('job failing-job failed') && line.includes('job exploded')),
    ).toBe(true);

    await runner._setJob(iteration.id, 'probe', { status: 'running' });
    await runner._setJob(iteration.id, 'probe', { progress: 1 });
    const stored = service.registry.state.iterations.find((item) => item.id === iteration.id);
    expect(stored.jobs.probe).toEqual({ status: 'running', progress: 1 });

    // No notification center and no log store: both helpers are safe no-ops.
    expect(await runner._notify({ title: 'ignored' })).toBeNull();
    let idAccess = 0;
    const trickyIteration = {
      get id() {
        idAccess += 1;
        if (idAccess === 1) throw new Error('id read exploded');
        return 'missing-id';
      },
      projectId: 'p',
      title: 't',
      projectTitle: 'p',
    };
    expect(await runner._notifyFor(trickyIteration, 'clarify', 'waiting', 't', 'b')).toBeNull();
    await runner._writeStageLog(project, stored, 'design', 1, {});
    await runner._writeTaskLog(project, stored, stored.tasks[0] ?? { taskId: 'T-01' }, 1, {});

    // Default getFeishuProject/getReviewClient collaborators resolve to null.
    expect(await runner._syncFeishuTasksInternal(iteration.id)).toContain('尚未绑定');
    await runner._executeSubmit(iteration.id);
    const afterSubmit = service.registry.state.iterations.find((item) => item.id === iteration.id);
    expect(afterSubmit.submit.status).toBe('failed');

    // shutdown aborts tracked controllers and swallows waitForIdle failures.
    runner.abortControllers.set('job-key', new AbortController());
    const originalWait = runner.waitForIdle.bind(runner);
    let waitCalled = false;
    runner.waitForIdle = async () => {
      waitCalled = true;
      throw new Error('idle exploded');
    };
    await runner.shutdown();
    expect(waitCalled).toBe(true);
    runner.waitForIdle = originalWait;
    runner.abortControllers.set('job-key-2', new AbortController());
    await runner.shutdown();
    expect(runner.abortControllers.size).toBe(2);

    // reconcile skips iterations that are no longer active.
    await service.registry.mutate((draft) => {
      draft.iterations.find((item) => item.id === iteration.id).status = 'cancelled';
    });
    await runner.reconcile();
    const cancelled = service.registry.state.iterations.find((item) => item.id === iteration.id);
    expect(cancelled.status).toBe('cancelled');
    expect(cancelled.stages.clarify.status).toBe('waiting');
  });

  it('runner plumbing logs notification and log-store failures', async () => {
    const host = await createTestHost();
    const { service, project } = host;
    const iteration = await createIterationViaRpc(service, project);
    const view = await service.getIteration(iteration.id);
    const captured = attachLogger(host);

    service.notifications.emit = async () => {
      throw new Error('notify exploded');
    };
    expect(await service.runner._notify({ title: 'x' })).toBeNull();
    expect(await service.runner._notifyFor(view, 'design', 'waiting', 't', 'b')).toBeNull();
    expect(captured.warnings.some((line) => line.includes('notification failed'))).toBe(true);

    service.logStore.writeStageRound = async () => {
      throw new Error('stage log exploded');
    };
    await service.runner._writeStageLog(project, view, 'design', 1, {});
    expect(captured.warnings.some((line) => line.includes('stage log failed'))).toBe(true);

    service.logStore.writeTaskRound = async () => {
      throw new Error('task log exploded');
    };
    await service.runner._writeTaskLog(project, view, view.tasks[0], 1, {});
    expect(captured.warnings.some((line) => line.includes('task log failed'))).toBe(true);
  });

  it('clarify rejects when locked, wraps thrown launches and rejects empty task lists', async () => {
    const host = await createTestHost();
    const { service } = host;
    const iteration = await createIterationViaRpc(service, host.project);
    const id = iteration.id;
    await service.approveAllTasks(id);
    await service.runner.waitForIdle();
    await expect(service.startClarify(id)).rejects.toMatchObject({ code: 'clarify_locked' });

    // Thrown launch is converted into a failed clarify stage.
    const throwing = await createTestHost();
    throwing.agentDriver.launch = async () => {
      throw new Error('agent launch exploded');
    };
    const failed = await throwing.service.createIteration(baseIterationInput(throwing.project.id));
    await throwing.service.runner.waitForIdle();
    let after = await throwing.service.getIteration(failed.id);
    expect(after.stages.clarify).toMatchObject({ status: 'failed', gate: 'blocked' });
    expect(after.stages.clarify.error).toContain('agent launch exploded');

    // Completed with no tasks is a validation failure.
    const empty = await createTestHost();
    const base = defaultAgentHandler();
    empty.agentDriver.setHandler(async (input) => {
      if (String(input.title).includes('· clarify'))
        return { outcome: 'completed', summary: '空清单', data: { tasks: [] } };
      return base(input);
    });
    const emptyIteration = await empty.service.createIteration(baseIterationInput(empty.project.id));
    await empty.service.runner.waitForIdle();
    after = await empty.service.getIteration(emptyIteration.id);
    expect(after.stages.clarify.status).toBe('failed');
    expect(after.blockedReason).toContain('未返回任何任务');
  });

  it('clarify rework keeps untouched tasks, appends new T-ids and ignores invalid ids', async () => {
    const host = await createTestHost();
    const { service, agentDriver } = host;
    const base = defaultAgentHandler();
    let clarifyCalls = 0;
    agentDriver.setHandler(async (input) => {
      if (String(input.title).includes('· clarify')) {
        clarifyCalls += 1;
        if (clarifyCalls === 1) return { outcome: 'completed', summary: '首次', data: { tasks: CLARIFY_TASKS } };
        return {
          outcome: 'completed',
          summary: '重拆',
          data: {
            tasks: [
              { ...CLARIFY_TASKS[1], taskId: 'T-02', title: '重拆后的 T-02' },
              { ...CLARIFY_TASKS[0], taskId: 'T-04', title: '新增 T-04' },
              { ...CLARIFY_TASKS[0], taskId: 'X-9', title: '非法编号任务' },
            ],
          },
        };
      }
      return base(input);
    });
    const iteration = await createIterationViaRpc(service, host.project);
    await service.rejectTask(iteration.id, 'T-02', '需要重拆');
    await service.reworkClarify(iteration.id);
    await service.runner.waitForIdle();
    const after = await service.getIteration(iteration.id);
    const byId = new Map(after.tasks.map((task) => [task.taskId, task]));
    expect([...byId.keys()]).toEqual(['T-01', 'T-02', 'T-03', 'T-04']);
    expect(byId.get('T-01').title).toBe(CLARIFY_TASKS[0].title);
    expect(byId.get('T-02')).toMatchObject({ title: '重拆后的 T-02', approval: 'pending', version: 2 });
    expect(byId.get('T-03').title).toBe(CLARIFY_TASKS[2].title);
    expect(byId.get('T-04')).toMatchObject({ title: '新增 T-04', version: 1 });
    expect(byId.has('X-9')).toBe(false);
    expect(after.stages.clarify).toMatchObject({ status: 'waiting', round: 2 });
  });
});

describe('runner branches — design & api failures', () => {
  it('blocks both parallel lanes when the trellis gate fails', async () => {
    const host = await createTestHost();
    const { service } = host;
    const iteration = await createIterationViaRpc(service, host.project);
    host.trellis.gate = async () => ({ ok: false, missing: ['缺少 .trellis 目录'] });
    await service.approveAllTasks(iteration.id);
    await service.runner.waitForIdle();
    const after = await service.getIteration(iteration.id);
    expect(after.stages.design).toMatchObject({ status: 'failed', gate: 'blocked' });
    expect(after.stages.design.error).toContain('Trellis 门禁未通过');
    expect(after.stages.design.error).toContain('缺少 .trellis 目录');
    expect(after.stages.api).toMatchObject({ status: 'failed', gate: 'blocked' });
    expect(after.stages.api.error).toContain('Trellis 门禁未通过');
    expect(host.notifications.some((item) => item.stage === 'design' && item.kind === 'blocked')).toBe(true);
    expect(host.notifications.some((item) => item.stage === 'api' && item.kind === 'blocked')).toBe(true);
  });

  it('blocks the design stage when the agent reports blocked and when the link is missing', async () => {
    const blockedHost = await createTestHost();
    const base = defaultAgentHandler();
    blockedHost.agentDriver.setHandler(async (input) => {
      if (String(input.title).includes('· design'))
        return { outcome: 'blocked', summary: '需要设计师确认方向', error: '设计方向被阻塞' };
      return base(input);
    });
    let iteration = await createIterationViaRpc(blockedHost.service, blockedHost.project);
    await blockedHost.service.approveAllTasks(iteration.id);
    await blockedHost.service.runner.waitForIdle();
    let after = await blockedHost.service.getIteration(iteration.id);
    expect(after.stages.design).toMatchObject({ status: 'failed', gate: 'blocked', error: '设计方向被阻塞' });
    expect(after.stages.api.status).toBe('passed');

    const linkHost = await createTestHost();
    linkHost.agentDriver.setHandler(async (input) => {
      if (String(input.title).includes('· design')) {
        return {
          outcome: 'completed',
          summary: '没有链接',
          data: {
            designs: [
              { taskId: 'T-01', summary: '无链接' },
              { taskId: 'T-02', summary: '无链接' },
            ],
          },
        };
      }
      return base(input);
    });
    iteration = await createIterationViaRpc(linkHost.service, linkHost.project);
    await linkHost.service.approveAllTasks(iteration.id);
    await linkHost.service.runner.waitForIdle();
    after = await linkHost.service.getIteration(iteration.id);
    expect(after.stages.design).toMatchObject({ status: 'failed', gate: 'blocked' });
    expect(after.stages.design.error).toContain('Artideck 链接');
  });

  it('requires real design evidence and tolerates dirty worktrees or unreadable changed files', async () => {
    const noEvidence = await createTestHost();
    noEvidence.git.changedFilesResult = [];
    noEvidence.git.statusResult = { dirty: false, porcelain: '', diffStat: '' };
    let iteration = await createIterationViaRpc(noEvidence.service, noEvidence.project);
    await noEvidence.service.approveAllTasks(iteration.id);
    await noEvidence.service.runner.waitForIdle();
    let after = await noEvidence.service.getIteration(iteration.id);
    expect(after.stages.design).toMatchObject({ status: 'failed', gate: 'blocked' });
    expect(after.stages.design.error).toContain('未产生可核对的提交或文件改动');

    // Dirty worktree without changed files still counts as evidence.
    const dirty = await createTestHost();
    dirty.git.changedFilesResult = [];
    dirty.git.statusResult = { dirty: true, porcelain: ' M design/t-01.html', diffStat: '1 file changed' };
    iteration = await createIterationViaRpc(dirty.service, dirty.project);
    await dirty.service.approveAllTasks(iteration.id);
    await dirty.service.runner.waitForIdle();
    after = await dirty.service.getIteration(iteration.id);
    expect(after.stages.design.status).toBe('waiting');
    expect(after.stages.design.designs).toHaveLength(2);

    // A throwing changedFiles falls back to [] and is accepted when the worktree is dirty.
    const throwing = await createTestHost();
    throwing.git.changedFiles = async () => {
      throw new Error('changed files exploded');
    };
    throwing.git.statusResult = { dirty: true, porcelain: ' M x', diffStat: '1 file' };
    iteration = await createIterationViaRpc(throwing.service, throwing.project);
    await throwing.service.approveAllTasks(iteration.id);
    await throwing.service.runner.waitForIdle();
    after = await throwing.service.getIteration(iteration.id);
    expect(after.stages.design.status).toBe('waiting');

    // When both changedFiles and status throw, the design stage has no evidence at all.
    const statusThrows = await createTestHost();
    statusThrows.git.changedFiles = async () => {
      throw new Error('changed files exploded');
    };
    statusThrows.git.status = async () => {
      throw new Error('status exploded');
    };
    iteration = await createIterationViaRpc(statusThrows.service, statusThrows.project);
    await statusThrows.service.approveAllTasks(iteration.id);
    await statusThrows.service.runner.waitForIdle();
    after = await statusThrows.service.getIteration(iteration.id);
    expect(after.stages.design).toMatchObject({ status: 'failed', gate: 'blocked' });
    expect(after.stages.design.error).toContain('未产生可核对的提交或文件改动');
  });

  it('swallows onSession persistence failures across clarify, design and api', async () => {
    const host = await createTestHost();
    const { service } = host;
    const iteration = await createIterationViaRpc(service, host.project);
    const id = iteration.id;
    const runner = service.runner;

    await withMutationFailure(host, 1, () => runner._executeClarify(id, { rework: false }));
    let after = await service.getIteration(id);
    expect(after.stages.clarify.status).toBe('waiting');
    expect(after.tasks).toHaveLength(3);

    await withMutationFailure(host, 2, () => runner._executeDesign(id, { feedback: '' }));
    after = await service.getIteration(id);
    expect(after.stages.design.status).toBe('waiting');
    expect(after.stages.design.designs).toHaveLength(2);

    await withMutationFailure(host, 2, () => runner._executeApi(id, { feedback: '', answers: [], rerun: false }));
    after = await service.getIteration(id);
    expect(after.stages.api.status).toBe('passed');

    await withMutationFailure(host, 2, () => runner._executeTask(id, 'T-02'));
    after = await service.getIteration(id);
    expect(after.tasks.find((task) => task.taskId === 'T-02').execution.status).toBe('implemented');
  });

  it('blocks the api stage when the agent reports blocked', async () => {
    const host = await createTestHost({ agentHandler: clarifyWith([API_ONLY_TASK]) });
    const { service, agentDriver } = host;
    const iteration = await createIterationViaRpc(service, host.project);
    const base = defaultAgentHandler();
    agentDriver.setHandler(async (input) => {
      if (String(input.title).includes('· api'))
        return { outcome: 'blocked', summary: '接口资料不足', error: 'API 被阻塞' };
      return base(input);
    });
    await service.approveAllTasks(iteration.id);
    await service.runner.waitForIdle();
    const after = await service.getIteration(iteration.id);
    expect(after.stages.api).toMatchObject({ status: 'failed', gate: 'blocked', error: 'API 被阻塞' });
    expect(after.stages.implement).toBeUndefined();
    expect(host.notifications.some((item) => item.stage === 'api' && item.kind === 'blocked')).toBe(true);
  });

  it('rejects api evidence when both agent files and git changes are empty', async () => {
    const host = await createTestHost({ agentHandler: clarifyWith([API_ONLY_TASK]) });
    const { service, agentDriver, git } = host;
    const iteration = await createIterationViaRpc(service, host.project);
    git.changedFilesResult = [];
    const base = defaultAgentHandler();
    agentDriver.setHandler(async (input) => {
      if (String(input.title).includes('· api')) {
        return {
          outcome: 'completed',
          summary: '没有文件',
          data: { files: [], endpoints: [{ name: 'list', status: 'done' }], questions: [] },
        };
      }
      return base(input);
    });
    await service.approveAllTasks(iteration.id);
    await service.runner.waitForIdle();
    const after = await service.getIteration(iteration.id);
    expect(after.stages.api).toMatchObject({ status: 'failed', gate: 'blocked' });
    expect(after.stages.api.error).toContain('未产生可核对的文件改动');
  });

  it('rejects api evidence when the agent declares files but git is unreadable/empty', async () => {
    const host = await createTestHost({ agentHandler: clarifyWith([API_ONLY_TASK]) });
    const { service, agentDriver, git } = host;
    const iteration = await createIterationViaRpc(service, host.project);
    git.changedFiles = async () => {
      throw new Error('changed files exploded');
    };
    const base = defaultAgentHandler();
    agentDriver.setHandler(async (input) => {
      if (String(input.title).includes('· api')) {
        return {
          outcome: 'completed',
          summary: '声明了文件',
          data: {
            files: [{ path: 'packages/panel/src/api/commodity.ts', change: 'added', summary: '新接口' }],
            endpoints: [{ name: 'list', status: 'done' }],
            questions: [],
          },
        };
      }
      return base(input);
    });
    await service.approveAllTasks(iteration.id);
    await service.runner.waitForIdle();
    const after = await service.getIteration(iteration.id);
    expect(after.stages.api.status).toBe('failed');
    expect(after.stages.api.error).toContain('Git 未在工作区发现任何改动');
  });

  it('reads missing api file content from the worktree, skips empty paths and tolerates unreadable files', async () => {
    const host = await createTestHost({ agentHandler: clarifyWith([API_ONLY_TASK]) });
    const { service, agentDriver, git, worktreesRoot } = host;
    await writeTempFile(
      path.join(worktreesRoot, 'wt-story-712374811-api'),
      'packages/panel/src/api/commodity.ts',
      'export const realContent = 1;\n',
    );
    git.changedFilesResult = [{ path: 'packages/panel/src/api/commodity.ts', status: 'A' }];
    const base = defaultAgentHandler();
    agentDriver.setHandler(async (input) => {
      if (String(input.title).includes('· api')) {
        return {
          outcome: 'completed',
          summary: '接口已生成',
          data: {
            files: [
              { path: '', content: 'ignored' },
              { path: 'packages/panel/src/api/commodity.ts', change: 'added', summary: '实际读取' },
              { path: 'packages/panel/src/api/missing.ts', change: 'deleted' },
            ],
            endpoints: [{ name: 'list', status: 'done' }],
            questions: [],
          },
        };
      }
      return base(input);
    });
    const iteration = await createIterationViaRpc(service, host.project);
    await service.approveAllTasks(iteration.id);
    await service.runner.waitForIdle();
    const after = await service.getIteration(iteration.id);
    expect(after.stages.api.status).toBe('passed');
    const files = after.stages.api.files;
    expect(files.some((file) => file.path === '')).toBe(false);
    expect(files.find((file) => file.path === 'packages/panel/src/api/commodity.ts')).toMatchObject({
      change: 'added',
      content: 'export const realContent = 1;\n',
    });
    expect(files.find((file) => file.path === 'packages/panel/src/api/missing.ts')).toMatchObject({
      change: 'deleted',
      content: null,
    });
  });

  it('sync guards: missing iteration/stage, retrySync guards, feishu sync and artifacts-index failures', async () => {
    const host = await createTestHost();
    const { service, project, agentDriver } = host;
    const iteration = await createIterationViaRpc(service, project);
    const id = iteration.id;
    const runner = service.runner;
    const captured = attachLogger(host);
    await runner._maybeConverge('missing');
    await runner._executeSync('missing');
    await runner.retrySync('missing');
    await expect(runner.retrySync(id)).rejects.toMatchObject({ code: 'stage_unavailable' });

    // configure defaults that only matter once the lanes finish
    agentDriver.setHandler(defaultAgentHandler());
    runner._syncFeishuTasksInternal = async () => {
      throw new Error('feishu sync exploded');
    };
    service.logStore.writeArtifactsIndex = async () => {
      throw new Error('artifacts index exploded');
    };
    host.git.removeWorktree = async () => {
      throw new Error('remove worktree exploded');
    };
    const atAccept = await toAccept(host, id);
    expect(atAccept.stage).toBe('accept');
    expect(captured.warnings.some((line) => line.includes('artifacts index failed'))).toBe(true);
    expect(captured.warnings.some((line) => line.includes('remove integration worktree failed'))).toBe(true);
    await runner._maybeConverge(id);
    await runner.retrySync(id);
  });

  it('resolves a sync merge conflict through the agent and completes the merge', async () => {
    const host = await createTestHost();
    const { service, project, git } = host;
    const iteration = await createIterationViaRpc(service, project);
    await service.approveAllTasks(iteration.id);
    await service.runner.waitForIdle();
    git.mergeConflicts.set('story/712374811/design', ['src/conflict.ts']);
    const waiting = await service.getIteration(iteration.id);
    for (const design of waiting.stages.design.designs) await service.approveDesign(iteration.id, design.taskId);
    await service.runner.waitForIdle();
    const after = await service.getIteration(iteration.id);
    expect(after.stages.sync.status).toBe('passed');
    expect(git.calls.filter(([name]) => name === 'completeValidationMerge').length).toBeGreaterThanOrEqual(1);
  });

  it('finalizes and cleans up a temporary integration branch when the git adapter reports one', async () => {
    const host = await createTestHost();
    const { service, project, git } = host;
    const iteration = await createIterationViaRpc(service, project);
    const worktree = path.join(host.worktreesRoot, 'wt-temp-integration');
    git.ensureIntegrationWorktree = async () => ({
      worktree,
      branch: 'tmp/integration-sync',
      targetBranch: 'feature/712374811-product-filter',
      temporaryBranch: true,
      created: true,
    });
    git.finalizeIntegrationWorktree = async (input) => {
      git.calls.push(['finalizeIntegrationWorktree', input]);
      return { head: 'final-head-0001' };
    };
    git.deleteBranch = async (projectPath, branch, options) => {
      git.calls.push(['deleteBranch', { projectPath, branch, options }]);
      return true;
    };
    const view = await service.getIteration(iteration.id);
    const merged = await service.runner._mergeIntoBranch({
      project,
      iteration: view,
      targetBranch: view.developmentBranch,
      branches: ['story/712374811/design'],
      label: 'sync',
    });
    expect(merged.head).toBe('final-head-0001');
    expect(git.calls.some(([name]) => name === 'finalizeIntegrationWorktree')).toBe(true);
    const deleteCall = git.calls.find(([name]) => name === 'deleteBranch');
    expect(deleteCall[1]).toMatchObject({ branch: 'tmp/integration-sync', options: { force: true } });
  });
});

describe('runner branches — tasks, validation & rework guards', () => {
  it('retryTask, queue and task-execution guards tolerate missing tasks and in-flight queues', async () => {
    const host = await createTestHost();
    const { service, project } = host;
    const iteration = await createIterationViaRpc(service, project);
    const id = iteration.id;
    const runner = service.runner;
    await expect(runner.retryTask(id, 'T-99')).rejects.toMatchObject({ code: 'task_not_found' });
    await runner._executeTask(id, 'T-99');
    await service.registry.mutate((draft) => {
      draft.iterations.find((item) => item.id === id).tasks.find((task) => task.taskId === 'T-02').execution = {
        status: 'running',
        branch: 'story/712374811/task-02',
        worktree: 'wt',
      };
    });
    await expect(runner.retryTask(id, 'T-02')).rejects.toMatchObject({ code: 'task_running' });
    await service.registry.mutate((draft) => {
      draft.iterations.find((item) => item.id === id).tasks.find((task) => task.taskId === 'T-02').execution.status =
        'failed';
    });

    runner._launchTaskQueue('missing-iteration');
    await runner.waitForIdle();
    runner._launchTaskQueue(id);
    runner._launchTaskQueue(id);
    await runner.waitForIdle();

    await withTaskRemoved(host, 'T-02', async () => {
      await runner.retryTask(id, 'T-02');
      await runner.waitForIdle();
    });
    const after = await service.getIteration(id);
    expect(after.tasks.some((task) => task.taskId === 'T-02')).toBe(false);

    // _executeTask survives the task disappearing before its start/end mutations.
    const second = await createTestHost();
    const iter2 = await createIterationViaRpc(second.service, second.project);
    await withTaskRemoved(second, 'T-02', async () => {
      await second.service.runner._executeTask(iter2.id, 'T-02');
    });
    const state2 = await second.service.getIteration(iter2.id);
    expect(state2.tasks.some((task) => task.taskId === 'T-02')).toBe(false);
  });

  it('retries ensureTaskWorktree without taskNumber and surfaces non-matching worktree errors', async () => {
    const retry = await createTestHost();
    const originalEnsure = retry.git.ensureTaskWorktree.bind(retry.git);
    retry.git.ensureTaskWorktree = async (args) => {
      if (args.taskNumber !== undefined) {
        throw new Error('taskNumber is not supported by this fake');
      }
      return originalEnsure(args);
    };
    let iteration = await createIterationViaRpc(retry.service, retry.project);
    let after = await toAccept(retry, iteration.id);
    expect(after.tasks.every((task) => task.execution.status === 'implemented')).toBe(true);
    expect(after.tasks[0].execution.worktree).toContain('wt-story-712374811-task-01');

    const broken = await createTestHost();
    broken.git.ensureTaskWorktree = async () => {
      throw new Error('disk full');
    };
    iteration = await createIterationViaRpc(broken.service, broken.project);
    after = await toAccept(broken, iteration.id);
    expect(after.tasks.every((task) => task.execution.status === 'failed')).toBe(true);
    expect(after.tasks[0].execution.error).toContain('disk full');
    expect(after.stages.implement).toMatchObject({ status: 'blocked', gate: 'blocked' });
  });

  it('treats unreadable git evidence as a failed task and survives commitInfo errors', async () => {
    const host = await createTestHost();
    const { service, git } = host;
    const originalChanged = git.changedFiles.bind(git);
    git.changedFiles = async (worktree, base, head) => {
      if (String(worktree).includes('task-01')) throw new Error('changed files exploded');
      return originalChanged(worktree, base, head);
    };
    git.commitsBetween = async (worktree) => {
      if (String(worktree).includes('task-01')) throw new Error('commits exploded');
      return [{ hash: 'abc', subject: 'feat' }];
    };
    git.status = async (worktree) => {
      if (String(worktree).includes('task-01')) throw new Error('status exploded');
      return { dirty: false, porcelain: '', diffStat: '' };
    };
    git.commitInfo = async () => {
      throw new Error('commit info exploded');
    };
    const iteration = await createIterationViaRpc(service, host.project);
    const after = await toAccept(host, iteration.id);
    const t1 = after.tasks.find((task) => task.taskId === 'T-01');
    expect(t1.execution.status).toBe('failed');
    expect(t1.execution.error).toContain('未产生提交或文件改动证据');
    expect(after.tasks.filter((task) => task.execution.status === 'implemented')).toHaveLength(2);
  });

  it('covers implementation/validation guard returns for missing or incomplete state', async () => {
    const host = await createTestHost();
    const { service, project } = host;
    const iteration = await createIterationViaRpc(service, project);
    const id = iteration.id;
    const runner = service.runner;
    await runner._maybeFinishImplementation('missing');
    await runner._maybeFinishImplementation(id);
    await runner._finalizeValidation(id);
    await service.registry.mutate((draft) => {
      draft.iterations.find((item) => item.id === id).stage = 'implement';
    });
    await runner._finalizeValidation(id);
    await service.registry.mutate((draft) => {
      const it = draft.iterations.find((item) => item.id === id);
      it.tasks = [];
    });
    await runner._maybeFinishImplementation(id);
    const after = await service.getIteration(id);
    expect(after.tasks).toEqual([]);
  });

  it('finalizes validation guards: conflict without worktree, unresolved conflict and inner conflicts', async () => {
    // Conflict without an integration worktree.
    const noWorktree = await createTestHost();
    noWorktree.git.ensureValidationBranch = async ({ iteration }) => ({
      branch: `verify/2026-12-29_id_${iteration.workItemId}`,
      commit: null,
      merged: [],
      conflicts: ['src/conflict.ts'],
      integrationWorktree: null,
      conflictSource: 'story/712374811/task-01',
    });
    let iteration = await createIterationViaRpc(noWorktree.service, noWorktree.project);
    let after = await toAccept(noWorktree, iteration.id);
    expect(after.stages.accept).toMatchObject({ status: 'blocked', gate: 'blocked' });
    expect(after.blockedReason).toContain('验证分支合并冲突');

    // Validation conflict the agent cannot resolve.
    const unresolved = await createTestHost();
    const base = defaultAgentHandler();
    unresolved.agentDriver.setHandler(async (input) => {
      if (String(input.title).includes('· conflict'))
        return { outcome: 'failed', summary: '', error: '无法解决验证冲突' };
      return base(input);
    });
    unresolved.git.validationConflicts = { conflicts: ['src/validation.ts'], sourceBranch: 'story/712374811/task-02' };
    iteration = await createIterationViaRpc(unresolved.service, unresolved.project);
    after = await toAccept(unresolved, iteration.id);
    expect(after.stages.accept).toMatchObject({ status: 'blocked', gate: 'blocked' });
    expect(after.blockedReason).toContain('验证分支冲突未能解决');

    // Outer conflict resolved, then a second conflict appears on the remaining branch (resolved).
    const resolved = await createTestHost();
    resolved.git.validationConflicts = { conflicts: ['src/validation.ts'], sourceBranch: 'story/712374811/task-02' };
    resolved.git.mergeConflicts.set('story/712374811/task-03', ['src/second.ts']);
    iteration = await createIterationViaRpc(resolved.service, resolved.project);
    after = await toAccept(resolved, iteration.id);
    expect(after.stage).toBe('accept');
    expect(after.stages.accept.status).toBe('waiting');
    expect(resolved.git.calls.filter(([name]) => name === 'completeValidationMerge').length).toBeGreaterThanOrEqual(2);

    // Inner conflict unresolved → validation stays blocked.
    const innerFailed = await createTestHost();
    innerFailed.git.validationConflicts = { conflicts: ['src/validation.ts'], sourceBranch: 'story/712374811/task-02' };
    innerFailed.git.mergeConflicts.set('story/712374811/task-03', ['src/second.ts']);
    let conflictCalls = 0;
    innerFailed.agentDriver.setHandler(async (input) => {
      if (String(input.title).includes('· conflict')) {
        conflictCalls += 1;
        if (conflictCalls >= 2) return { outcome: 'failed', summary: '', error: '第二个冲突解决失败' };
        return { outcome: 'completed', summary: '冲突已解决', data: {} };
      }
      return base(input);
    });
    iteration = await createIterationViaRpc(innerFailed.service, innerFailed.project);
    after = await toAccept(innerFailed, iteration.id);
    expect(after.stages.accept).toMatchObject({ status: 'blocked', gate: 'blocked' });
    expect(after.blockedReason).toContain('验证分支冲突未能解决');
  });

  it('reworkTask covers missing iteration, failed task, missing validation branch and refresh failure', async () => {
    // Missing iteration: the inner executeTask fails and reworkTask bails out.
    const missing = await createTestHost();
    await missing.service.runner.reworkTask('missing', 'T-01');
    await missing.service.runner.waitForIdle();

    // Task fails during rework → no validation refresh.
    const failed = await createTestHost();
    let iteration = await createIterationViaRpc(failed.service, failed.project);
    await toAccept(failed, iteration.id);
    const base = defaultAgentHandler();
    failed.agentDriver.setHandler(async (input) => {
      if (String(input.title).includes('· task-02 ')) return { outcome: 'failed', summary: '', error: '返工失败' };
      return base(input);
    });
    await failed.service.submitAcceptance(iteration.id, 'T-02', false, '需要返工');
    await failed.service.runner.waitForIdle();
    let after = await failed.service.getIteration(iteration.id);
    expect(after.tasks.find((task) => task.taskId === 'T-02').execution.status).toBe('failed');

    // Validation branch missing → refresh re-runs _finalizeValidation.
    const noBranch = await createTestHost();
    iteration = await createIterationViaRpc(noBranch.service, noBranch.project);
    await toAccept(noBranch, iteration.id);
    await noBranch.service.registry.mutate((draft) => {
      draft.iterations.find((item) => item.id === iteration.id).validationBranch = null;
    });
    await noBranch.service.submitAcceptance(iteration.id, 'T-02', false, '需要返工');
    await noBranch.service.runner.waitForIdle();
    after = await noBranch.service.getIteration(iteration.id);
    expect(after.validationBranch).toBeTruthy();
    expect(after.stage).toBe('accept');

    // Validation refresh merge failure → accept blocked with a notification.
    const refreshFail = await createTestHost();
    iteration = await createIterationViaRpc(refreshFail.service, refreshFail.project);
    await toAccept(refreshFail, iteration.id);
    refreshFail.git.mergeConflicts.set('story/712374811/task-02', ['src/conflict.ts']);
    refreshFail.agentDriver.setHandler(async (input) => {
      if (String(input.title).includes('· conflict'))
        return { outcome: 'failed', summary: '', error: '返工合并冲突失败' };
      return base(input);
    });
    await refreshFail.service.submitAcceptance(iteration.id, 'T-02', false, '需要返工');
    await refreshFail.service.runner.waitForIdle();
    after = await refreshFail.service.getIteration(iteration.id);
    expect(after.stages.accept).toMatchObject({ status: 'blocked', gate: 'blocked' });
    expect(after.blockedReason).toContain('返工合并冲突失败');
    expect(refreshFail.notifications.some((item) => String(item.body ?? '').includes('返工后更新验证分支失败'))).toBe(
      true,
    );
  });
});

describe('runner branches — self-check', () => {
  it('fails self-check when finish-work fails after a passing review', async () => {
    const host = await createTestHost();
    const { service, agentDriver } = host;
    const iteration = await createIterationViaRpc(service, host.project);
    await toSelfCheck(host, iteration.id);
    const base = defaultAgentHandler();
    agentDriver.setHandler(async (input) => {
      if (String(input.title).includes('self-check review'))
        return { outcome: 'completed', data: { passed: true, findings: [], summary: '通过' } };
      if (String(input.title).includes('finish-work')) return { outcome: 'failed', summary: '', error: '归档失败' };
      return base(input);
    });
    await service.startSelfCheck(iteration.id, 'T-01');
    await service.runner.waitForIdle();
    const after = await service.getIteration(iteration.id);
    const task = after.tasks.find((item) => item.taskId === 'T-01');
    expect(task.selfCheck.status).toBe('failed');
    expect(task.selfCheck.finishWork).toMatchObject({ status: 'failed', message: '归档失败' });
    expect(after.stages['self-check'].status).toBe('blocked');
  });

  it('self-check fix updates the session id, and a failed fix stops with residual findings', async () => {
    const changed = await createTestHost();
    let iteration = await createIterationViaRpc(changed.service, changed.project);
    await toSelfCheck(changed, iteration.id);
    const base = defaultAgentHandler();
    let reviews = 0;
    changed.agentDriver.setHandler(async (input) => {
      if (String(input.title).includes('self-check review')) {
        reviews += 1;
        if (reviews === 1)
          return { outcome: 'completed', data: { passed: false, findings: ['旧问题'], summary: '不通过' } };
        return { outcome: 'completed', data: { passed: true, findings: [], summary: '通过' } };
      }
      if (String(input.title).includes('self-check fix'))
        return { outcome: 'completed', summary: '已修复', sessionId: 'fix-session-2', data: {} };
      if (String(input.title).includes('finish-work')) return { outcome: 'completed', summary: '归档', data: {} };
      return base(input);
    });
    await changed.service.startSelfCheck(iteration.id, 'T-01');
    await changed.service.runner.waitForIdle();
    let after = await changed.service.getIteration(iteration.id);
    let task = after.tasks.find((item) => item.taskId === 'T-01');
    expect(task.selfCheck.status).toBe('passed');
    expect(task.execution.sessionId).toBe('fix-session-2');
    expect(task.selfCheck.rounds).toHaveLength(2);

    const failedFix = await createTestHost();
    iteration = await createIterationViaRpc(failedFix.service, failedFix.project);
    await toSelfCheck(failedFix, iteration.id);
    let fixReviews = 0;
    failedFix.agentDriver.setHandler(async (input) => {
      if (String(input.title).includes('self-check review')) {
        fixReviews += 1;
        expect(fixReviews).toBe(1);
        return { outcome: 'completed', data: { passed: false, findings: ['残留问题 A'], summary: '不通过' } };
      }
      if (String(input.title).includes('self-check fix')) return { outcome: 'failed', summary: '', error: '修复失败' };
      return base(input);
    });
    await failedFix.service.startSelfCheck(iteration.id, 'T-01');
    await failedFix.service.runner.waitForIdle();
    after = await failedFix.service.getIteration(iteration.id);
    task = after.tasks.find((item) => item.taskId === 'T-01');
    expect(task.selfCheck.status).toBe('failed');
    expect(task.selfCheck.residual).toEqual(['残留问题 A']);
    expect(task.selfCheck.rounds).toHaveLength(1);
  });

  it('self-check without a worktree fails cleanly and nothing-to-check / batch guards are enforced', async () => {
    const noWorktree = await createTestHost();
    let iteration = await createIterationViaRpc(noWorktree.service, noWorktree.project);
    await toSelfCheck(noWorktree, iteration.id);
    await noWorktree.service.registry.mutate((draft) => {
      const it = draft.iterations.find((item) => item.id === iteration.id);
      it.tasks.find((task) => task.taskId === 'T-01').execution.worktree = null;
    });
    await noWorktree.service.startSelfCheck(iteration.id, 'T-01');
    await noWorktree.service.runner.waitForIdle();
    let after = await noWorktree.service.getIteration(iteration.id);
    let task = after.tasks.find((item) => item.taskId === 'T-01');
    expect(task.selfCheck.status).toBe('failed');
    expect(task.selfCheck.residual.join(' ')).toContain('缺少任务 worktree');

    const guards = await createTestHost();
    iteration = await createIterationViaRpc(guards.service, guards.project);
    await toRecovery(guards, iteration.id);
    await guards.service.registry.mutate((draft) => {
      const it = draft.iterations.find((item) => item.id === iteration.id);
      it.stage = 'self-check';
      it.stages['self-check'].status = 'waiting';
    });
    await expect(guards.service.startSelfCheck(iteration.id)).rejects.toMatchObject({ code: 'nothing_to_check' });
    await expect(guards.service.startSelfCheck(iteration.id, 'T-99')).rejects.toMatchObject({
      code: 'nothing_to_check',
    });
    await guards.service.runner._afterSelfCheckBatch('missing');
    await guards.service.registry.mutate((draft) => {
      draft.iterations.find((item) => item.id === iteration.id).tasks[0].selfCheck.status = 'running';
    });
    await guards.service.runner._afterSelfCheckBatch(iteration.id);
    after = await guards.service.getIteration(iteration.id);
    expect(after.tasks[0].selfCheck.status).toBe('running');
  });

  it('self-check tolerates tasks vanishing from the snapshot during mutations', async () => {
    const host = await createTestHost();
    const { service, project } = host;
    const iteration = await createIterationViaRpc(service, project);
    await toSelfCheck(host, iteration.id);
    await withTaskRemoved(host, 'T-01', async () => {
      await service.startSelfCheck(iteration.id);
      await service.runner.waitForIdle();
    });
    let after = await service.getIteration(iteration.id);
    expect(after.tasks.some((task) => task.taskId === 'T-01')).toBe(false);
    expect(after.tasks.find((task) => task.taskId === 'T-02').selfCheck.status).toBe('passed');
    expect(after.stage).toBe('recovery');

    const second = await createTestHost();
    const iter2 = await createIterationViaRpc(second.service, second.project);
    await toSelfCheck(second, iter2.id);
    await withTaskRemoved(second, 'T-02', async () => {
      await second.service.runner._executeSelfCheck(iter2.id, 'T-02');
    });
    const state2 = await second.service.getIteration(iter2.id);
    expect(state2.tasks.some((task) => task.taskId === 'T-02')).toBe(false);
    expect(state2.tasks.find((task) => task.taskId === 'T-01').selfCheck.status).toBe('not_started');
  });

  it('blocks self-check and integration when merging the finished task branches fails', async () => {
    const host = await createTestHost();
    const { service, agentDriver, git } = host;
    const iteration = await createIterationViaRpc(service, host.project);
    await toSelfCheck(host, iteration.id);
    git.mergeConflicts.set('story/712374811/task-01', ['src/conflict.ts']);
    const base = defaultAgentHandler();
    agentDriver.setHandler(async (input) => {
      if (String(input.title).includes('· conflict'))
        return { outcome: 'failed', summary: '', error: '自检合入冲突失败' };
      return base(input);
    });
    await service.startSelfCheck(iteration.id);
    await service.runner.waitForIdle();
    const after = await service.getIteration(iteration.id);
    expect(after.stages['self-check']).toMatchObject({ status: 'blocked', gate: 'blocked' });
    expect(after.stages.integration).toMatchObject({ status: 'blocked', gate: 'blocked' });
    expect(after.blockedReason).toContain('冲突未能解决');
  });
});

describe('runner branches — recovery & submit', () => {
  it('recovery tolerates onSession persistence errors and fails cleanly without evidence', async () => {
    const onSession = await createTestHost();
    let iteration = await createIterationViaRpc(onSession.service, onSession.project);
    await toRecovery(onSession, iteration.id);
    await withMutationFailure(onSession, 2, () =>
      onSession.service.runner._executeRecovery(iteration.id, { action: 'prefix', input: null }),
    );
    let after = await onSession.service.getIteration(iteration.id);
    expect(after.recovery).toMatchObject({ status: 'done', action: 'prefix' });

    const noEvidence = await createTestHost();
    iteration = await createIterationViaRpc(noEvidence.service, noEvidence.project);
    await toRecovery(noEvidence, iteration.id);
    noEvidence.git.changedFiles = async () => {
      throw new Error('changed files exploded');
    };
    noEvidence.git.status = async () => {
      throw new Error('status exploded');
    };
    await noEvidence.service.recoverySwitchPrefix(iteration.id);
    await noEvidence.service.runner.waitForIdle();
    after = await noEvidence.service.getIteration(iteration.id);
    expect(after.stages.recovery).toMatchObject({ status: 'blocked', gate: 'blocked' });
    expect(after.blockedReason).toContain('Mock 回收未产生可核对的代码改动');
    expect(after.recovery.status).toBe('pending');
  });

  it('createMr guards reject non-submit/blocked states and reuse creating submissions', async () => {
    const host = await createTestHost();
    const { service, project } = host;
    const iteration = await createIterationViaRpc(service, project);
    const id = iteration.id;
    const runner = service.runner;
    await expect(runner.createMr(id)).rejects.toMatchObject({ code: 'stage_unavailable' });
    await service.registry.mutate((draft) => {
      const it = draft.iterations.find((item) => item.id === id);
      it.stage = 'submit';
      it.stages.submit = { key: 'submit', status: 'blocked', gate: 'blocked', round: 1, files: [] };
      it.submit = null;
    });
    await expect(runner.createMr(id)).rejects.toMatchObject({ code: 'stage_unavailable' });
    await service.registry.mutate((draft) => {
      const it = draft.iterations.find((item) => item.id === id);
      it.stages.submit.status = 'waiting';
      it.submit = { status: 'creating' };
    });
    const reused = await runner.createMr(id);
    expect(reused.id).toBe(id);
  });

  it('submit reports unsupported platforms and missing connectors before touching git', async () => {
    const unsupported = await createTestHost();
    let iteration = await createIterationViaRpc(unsupported.service, unsupported.project);
    await toSubmit(unsupported, iteration.id);
    await unsupported.service.registry.mutate((draft) => {
      draft.projects.find((item) => item.id === unsupported.project.id).platform = 'unsupported';
    });
    await unsupported.service.runner._executeSubmit(iteration.id);
    let after = await unsupported.service.getIteration(iteration.id);
    expect(after.submit.status).toBe('failed');
    expect(after.submit.error).toContain('远端平台不受支持');

    const missingConnector = await createTestHost();
    iteration = await createIterationViaRpc(missingConnector.service, missingConnector.project);
    await toSubmit(missingConnector, iteration.id);
    missingConnector.service.overrides.clients.yunxiao = null;
    await missingConnector.service.runner._executeSubmit(iteration.id);
    after = await missingConnector.service.getIteration(iteration.id);
    expect(after.submit.status).toBe('failed');
    expect(after.submit.error).toContain('连接器尚未配置');
  });

  it('submit tolerates status read failures, logs external receipt failures and creates GitHub PRs', async () => {
    const statusFail = await createTestHost();
    let iteration = await createIterationViaRpc(statusFail.service, statusFail.project);
    await toSubmit(statusFail, iteration.id);
    const captured = attachLogger(statusFail);
    statusFail.git.status = async () => {
      throw new Error('status exploded');
    };
    statusFail.service.logStore.writeExternal = async () => {
      throw new Error('external log exploded');
    };
    await statusFail.service.runner._executeSubmit(iteration.id);
    let after = await statusFail.service.getIteration(iteration.id);
    expect(after.submit).toMatchObject({
      status: 'created',
      checks: { clean: true, push: true, api: true, target: true },
    });
    expect(captured.warnings.some((line) => line.includes('external receipt log failed'))).toBe(true);

    const github = await createTestHost();
    iteration = await createIterationViaRpc(github.service, github.project);
    await toSubmit(github, iteration.id);
    await github.service.registry.mutate((draft) => {
      const project = draft.projects.find((item) => item.id === github.project.id);
      project.platform = 'github';
      project.repo = 'acme/demo-app';
    });
    github.review.existing = null;
    await github.service.runner._executeSubmit(iteration.id);
    after = await github.service.getIteration(iteration.id);
    expect(after.submit.status).toBe('created');
    expect(after.submit.mr).toMatchObject({ platform: 'github', url: 'https://github.com/chapanda/demo-app/pull/101' });
    expect(github.review.calls.some(([name]) => name === 'createPullRequest')).toBe(true);
  });

  it('syncFeishuTasks covers unavailable clients, rejected payloads and vanishing tasks', async () => {
    const unavailable = await createTestHost();
    let iteration = await createIterationViaRpc(unavailable.service, unavailable.project);
    unavailable.service.overrides.clients.feishuProject = null;
    await unavailable.service.syncFeishuTasks(iteration.id);
    let after = await unavailable.service.getIteration(iteration.id);
    expect(after.tasks.every((task) => task.execution.feishuTaskStatus === 'failed')).toBe(true);
    expect(after.tasks[0].execution.feishuTaskError).toContain('尚未绑定');

    const rejected = await createTestHost();
    iteration = await createIterationViaRpc(rejected.service, rejected.project);
    rejected.service.overrides.clients.feishuProject = {
      createDevTask: async () => ({ ok: false, message: '飞书拒收' }),
    };
    await rejected.service.syncFeishuTasks(iteration.id);
    after = await rejected.service.getIteration(iteration.id);
    expect(after.tasks[0].execution.feishuTaskStatus).toBe('failed');
    expect(after.tasks[0].execution.feishuTaskError).toBe('飞书拒收');

    const silentReject = await createTestHost();
    iteration = await createIterationViaRpc(silentReject.service, silentReject.project);
    silentReject.service.overrides.clients.feishuProject = { createDevTask: async () => ({ ok: false }) };
    await silentReject.service.syncFeishuTasks(iteration.id);
    after = await silentReject.service.getIteration(iteration.id);
    expect(after.tasks[0].execution.feishuTaskError).toBe('飞书任务创建失败');

    const guarded = await createTestHost();
    iteration = await createIterationViaRpc(guarded.service, guarded.project);
    guarded.service.runner.syncingFeishu.add(iteration.id);
    expect(await guarded.service.runner._syncFeishuTasksInternal(iteration.id)).toBeNull();
    guarded.service.runner.syncingFeishu.delete(iteration.id);

    const removedSuccess = await createTestHost();
    iteration = await createIterationViaRpc(removedSuccess.service, removedSuccess.project);
    let warning = null;
    await withTaskRemoved(removedSuccess, 'T-01', async () => {
      warning = await removedSuccess.service.runner._syncFeishuTasksInternal(iteration.id);
    });
    after = await removedSuccess.service.getIteration(iteration.id);
    expect(warning).toBeNull();
    expect(after.tasks.some((task) => task.taskId === 'T-01')).toBe(false);
    expect(after.tasks.every((task) => task.execution.feishuTaskStatus === 'synced')).toBe(true);

    const removedFailure = await createTestHost();
    iteration = await createIterationViaRpc(removedFailure.service, removedFailure.project);
    removedFailure.feishu.failCreate = true;
    await withTaskRemoved(removedFailure, 'T-01', async () => {
      warning = await removedFailure.service.runner._syncFeishuTasksInternal(iteration.id);
    });
    after = await removedFailure.service.getIteration(iteration.id);
    expect(warning).toContain('飞书任务创建失败');
    expect(after.tasks.some((task) => task.taskId === 'T-01')).toBe(false);
    expect(after.tasks.every((task) => task.execution.feishuTaskStatus === 'failed')).toBe(true);
  });
});
