import { describe, it, expect } from 'vitest';
import { CLARIFY_TASKS, createIterationViaRpc, createTestHost, defaultAgentHandler } from './helpers.js';

describe('clarify gates & rework', () => {
  it('records a failed clarify run with a blocked notification and retries successfully', async () => {
    const host = await createTestHost();
    const { service, agentDriver, notifications } = host;
    let calls = 0;
    agentDriver.setHandler(async (input) => {
      if (input.title.includes('· clarify')) {
        calls += 1;
        if (calls === 1) return { outcome: 'failed', summary: 'PRD 无法解析', error: 'PRD 无法解析' };
        return { outcome: 'completed', summary: '重试成功', data: { tasks: CLARIFY_TASKS } };
      }
      return defaultAgentHandler()(input);
    });
    const created = await service.createIteration({
      projectId: host.project.id,
      workItemId: '712374811',
      title: '商品筛选与 SKU 弹窗',
      prdUrl: 'https://chapanda.feishu.cn/docx/CommodityListPhase2',
      agent: 'codex',
      developmentBranch: 'feature/712374811-product-filter',
      targetBranch: 'qa',
      apiSource: 'infer',
      apiMode: 'mock',
    });
    await service.runner.waitForIdle();
    let iteration = await service.getIteration(created.id);
    expect(iteration.stages.clarify.status).toBe('failed');
    expect(iteration.stages.clarify.gate).toBe('blocked');
    expect(iteration.blockedReason).toContain('PRD 无法解析');
    expect(iteration.tasks).toHaveLength(0);
    expect(notifications.some((n) => n.stage === 'clarify' && n.kind === 'blocked')).toBe(true);
    // Retry.
    await service.startClarify(created.id);
    await service.runner.waitForIdle();
    iteration = await service.getIteration(created.id);
    expect(iteration.stages.clarify.status).toBe('waiting');
    expect(iteration.stages.clarify.round).toBe(2);
    expect(iteration.tasks).toHaveLength(3);
    expect(iteration.blockedReason).toBeNull();
  });

  it('rejects agent output that misses required task fields', async () => {
    const host = await createTestHost();
    const { service, agentDriver } = host;
    agentDriver.setHandler(async (input) => {
      if (input.title.includes('· clarify')) {
        return { outcome: 'completed', data: { tasks: [{ title: '缺验证点的任务', estimateHours: 1 }] } };
      }
      return defaultAgentHandler()(input);
    });
    const created = await service.createIteration({
      projectId: host.project.id,
      workItemId: '712374811',
      title: 'x',
      prdUrl: 'https://chapanda.feishu.cn/docx/A',
      agent: 'codex',
      developmentBranch: 'main',
      targetBranch: 'qa',
      apiSource: 'infer',
      apiMode: 'mock',
    });
    await service.runner.waitForIdle();
    const iteration = await service.getIteration(created.id);
    expect(iteration.stages.clarify.status).toBe('failed');
    expect(iteration.blockedReason).toContain('任务清单校验失败');
    expect(iteration.blockedReason).toContain('缺少验证点');
  });

  it('rejects rework when nothing is rejected', async () => {
    const host = await createTestHost();
    const iteration = await createIterationViaRpc(host.service, host.project);
    await expect(host.service.reworkClarify(iteration.id)).rejects.toMatchObject({ code: 'nothing_to_rework' });
  });

  it('re-clarifies only rejected tasks, keeps approved tasks locked and flags unlock diffs', async () => {
    const host = await createTestHost();
    const { service, agentDriver } = host;
    let clarifyCalls = 0;
    agentDriver.setHandler(async (input) => {
      if (input.title.includes('· clarify')) {
        clarifyCalls += 1;
        if (clarifyCalls === 1) return { outcome: 'completed', data: { tasks: CLARIFY_TASKS } };
        return {
          outcome: 'completed',
          summary: '已按退回意见重拆',
          data: {
            tasks: [
              CLARIFY_TASKS[0],
              {
                ...CLARIFY_TASKS[1],
                title: '商品列表筛选与分页（重拆）',
                verificationPoints: ['新验证点 A', '新验证点 B'],
              },
              CLARIFY_TASKS[2],
            ],
          },
        };
      }
      return defaultAgentHandler()(input);
    });
    let iteration = await createIterationViaRpc(service, host.project);
    await expect(service.rejectTask(iteration.id, 'T-02', '   ')).rejects.toMatchObject({ code: 'feedback_required' });
    await service.rejectTask(iteration.id, 'T-02', '筛选条件没有同步到 URL');
    // T-03 is still pending → cannot bulk-approve with a rejected task.
    await expect(service.approveAllTasks(iteration.id)).rejects.toMatchObject({ code: 'task_rejected' });
    await expect(service.approveTask(iteration.id, 'T-02')).rejects.toMatchObject({ code: 'task_rejected' });
    await service.reworkClarify(iteration.id);
    await service.runner.waitForIdle();
    iteration = await service.getIteration(iteration.id);
    const t1 = iteration.tasks.find((task) => task.taskId === 'T-01');
    const t2 = iteration.tasks.find((task) => task.taskId === 'T-02');
    expect(t1.approval).toBe('pending'); // T-01 was pending in CLARIFY_TASKS
    expect(t1.needsUnlock).toBeNull();
    expect(t1.title).toBe('页面骨架与路由接入');
    expect(t2.title).toBe('商品列表筛选与分页（重拆）');
    expect(t2.approval).toBe('pending');
    expect(t2.version).toBe(2);
    expect(t2.verificationPoints).toEqual(['新验证点 A', '新验证点 B']);
    expect(t2.rejectionFeedback).toBeNull();
    expect(iteration.stages.clarify.status).toBe('waiting');
    expect(iteration.stages.clarify.round).toBe(2);
  });

  it('keeps an approved task locked when re-clarify proposes changes, requiring explicit unlock', async () => {
    const host = await createTestHost();
    const { service, agentDriver } = host;
    let clarifyCalls = 0;
    agentDriver.setHandler(async (input) => {
      if (input.title.includes('· clarify')) {
        clarifyCalls += 1;
        if (clarifyCalls === 1) return { outcome: 'completed', data: { tasks: CLARIFY_TASKS } };
        return {
          outcome: 'completed',
          data: {
            tasks: [
              { ...CLARIFY_TASKS[0], title: '页首骨架（建议改名）' },
              { ...CLARIFY_TASKS[1], title: '列表筛选（重拆）' },
              CLARIFY_TASKS[2],
            ],
          },
        };
      }
      return defaultAgentHandler()(input);
    });
    let iteration = await createIterationViaRpc(service, host.project);
    await service.approveTask(iteration.id, 'T-01');
    await service.rejectTask(iteration.id, 'T-02', '需要更明确的分页验证点');
    await service.reworkClarify(iteration.id);
    await service.runner.waitForIdle();
    iteration = await service.getIteration(iteration.id);
    const t1 = iteration.tasks.find((task) => task.taskId === 'T-01');
    expect(t1.approval).toBe('approved');
    expect(t1.title).toBe('页面骨架与路由接入');
    expect(t1.needsUnlock).toMatchObject({ reason: expect.stringContaining('显式解锁') });
    // Approved tasks stay locked for editing until unlocked.
    await expect(service.updateTask(iteration.id, 'T-01', { title: 'x' })).rejects.toMatchObject({
      code: 'task_locked',
    });
    await expect(service.rejectTask(iteration.id, 'T-01', '不行')).rejects.toMatchObject({ code: 'task_locked' });
    await service.unlockTask(iteration.id, 'T-01');
    iteration = await service.getIteration(iteration.id);
    expect(iteration.tasks.find((task) => task.taskId === 'T-01')).toMatchObject({
      approval: 'pending',
      unlocked: true,
      needsUnlock: null,
    });
    await expect(service.unlockTask(iteration.id, 'T-01')).rejects.toMatchObject({ code: 'not_approved' });
    // Editing bumps version and returns to pending.
    await service.updateTask(iteration.id, 'T-01', {
      title: '新标题',
      estimateHours: 3,
      verificationPoints: ['A', 'B'],
    });
    iteration = await service.getIteration(iteration.id);
    expect(iteration.tasks[0]).toMatchObject({
      title: '新标题',
      estimateHours: 3,
      approval: 'pending',
      version: 2,
      unlocked: false,
    });
  });

  it('validates task edits and blocks edits after the list is frozen', async () => {
    const host = await createTestHost();
    const { service } = host;
    const iteration = await createIterationViaRpc(service, host.project);
    await expect(service.updateTask(iteration.id, 'T-02', { title: ' ' })).rejects.toMatchObject({
      code: 'invalid_task',
    });
    await expect(service.updateTask(iteration.id, 'T-02', { estimateHours: 0 })).rejects.toMatchObject({
      code: 'invalid_task',
    });
    await expect(service.updateTask(iteration.id, 'T-02', { verificationPoints: [] })).rejects.toMatchObject({
      code: 'invalid_task',
    });
    await expect(service.updateTask(iteration.id, 'T-02', { basePrompt: '' })).rejects.toMatchObject({
      code: 'invalid_task',
    });
    await expect(service.updateTask(iteration.id, 'T-99', { title: 'x' })).rejects.toMatchObject({
      code: 'task_not_found',
    });
    await service.approveAllTasks(iteration.id);
    await service.runner.waitForIdle();
    await expect(service.updateTask(iteration.id, 'T-01', { title: 'x' })).rejects.toMatchObject({
      code: 'clarify_locked',
    });
    await expect(service.unlockTask(iteration.id, 'T-01')).rejects.toMatchObject({ code: 'clarify_locked' });
    await expect(service.rejectTask(iteration.id, 'T-01', 'x')).rejects.toMatchObject({ code: 'clarify_locked' });
    await expect(service.approveTask(iteration.id, 'T-01')).rejects.toMatchObject({ code: 'clarify_locked' });
    await expect(service.approveAllTasks(iteration.id)).rejects.toMatchObject({ code: 'clarify_locked' });
  });
});

describe('design & api gates', () => {
  it('submits design feedback, re-runs in the same session and bumps design versions', async () => {
    const host = await createTestHost();
    const { service, agentDriver, notifications } = host;
    let designCalls = 0;
    agentDriver.setHandler(async (input) => {
      if (input.title.includes('· design')) {
        designCalls += 1;
        return {
          outcome: 'completed',
          summary: designCalls === 1 ? '首版设计' : '已按修改说明重做',
          data: {
            designs: [
              {
                taskId: 'T-01',
                link: 'https://artideck.dev/a/demo',
                summary: `骨架 v${designCalls}`,
                files: [{ path: 'design/t-01.html', change: 'added', content: '<main/>' }],
              },
              {
                taskId: 'T-02',
                link: 'https://artideck.dev/a/demo',
                summary: `列表 v${designCalls}`,
                files: [{ path: 'design/t-02.html', change: 'added', content: '<section/>' }],
              },
            ],
          },
        };
      }
      return defaultAgentHandler()(input);
    });
    let iteration = await createIterationViaRpc(service, host.project);
    await service.approveAllTasks(iteration.id);
    await service.runner.waitForIdle();
    iteration = await service.getIteration(iteration.id);
    expect(iteration.stages.design.designs[0]).toMatchObject({ version: 1, summary: '骨架 v1', approved: false });
    await expect(service.submitDesignFeedback(iteration.id, '   ')).rejects.toMatchObject({
      code: 'feedback_required',
    });
    await expect(service.approveDesign(iteration.id, 'T-99')).rejects.toMatchObject({ code: 'design_not_found' });
    await service.submitDesignFeedback(iteration.id, '筛选区太重，只保留关键字与状态筛选');
    await service.runner.waitForIdle();
    iteration = await service.getIteration(iteration.id);
    expect(iteration.stages.design.status).toBe('waiting');
    expect(iteration.stages.design.round).toBe(2);
    expect(iteration.stages.design.designs[0]).toMatchObject({ version: 2, summary: '骨架 v2', approved: false });
    const call = agentDriver.calls.filter((item) => item.title.includes('· design')).pop();
    expect(call.prompt).toContain('筛选区太重');
    expect(call.prompt).toContain('Artideck');
    // Approve only one design: gate stays waiting; approving all freezes it and converges.
    await service.approveDesign(iteration.id, 'T-01');
    iteration = await service.getIteration(iteration.id);
    expect(iteration.stages.design.status).toBe('waiting');
    await service.approveDesign(iteration.id, 'T-02');
    await service.runner.waitForIdle();
    iteration = await service.getIteration(iteration.id);
    expect(iteration.stages.design.status).toBe('passed');
    await expect(service.submitDesignFeedback(iteration.id, '再改')).rejects.toMatchObject({ code: 'stage_passed' });
    await expect(service.approveDesign(iteration.id, 'T-01')).resolves.toBeTruthy();
    expect(notifications.some((n) => n.stage === 'design' && n.kind === 'waiting')).toBe(true);
  });

  it('blocks API on open questions until answered, then passes and converges', async () => {
    const host = await createTestHost();
    const { service, agentDriver } = host;
    let apiCalls = 0;
    agentDriver.setHandler(async (input) => {
      if (input.title.includes('· api')) {
        apiCalls += 1;
        if (apiCalls === 1) {
          return {
            outcome: 'completed',
            summary: '生成了接口，有 2 个问题',
            data: {
              files: [
                {
                  path: 'packages/panel/src/api/commodity.ts',
                  change: 'added',
                  summary: '新增统一函数',
                  content: 'export const a = 1;',
                },
              ],
              endpoints: [
                { name: 'list', status: 'done' },
                { name: 'detail', status: 'pending' },
              ],
              questions: [
                { id: 'q-1', question: '库存不足的 error code？', context: '文档冲突' },
                { id: 'q-2', question: '旧字段 skuList 是否沿用？' },
              ],
            },
          };
        }
        return {
          outcome: 'completed',
          summary: '已按回答重跑',
          data: {
            files: [
              {
                path: 'packages/panel/src/api/commodity.ts',
                change: 'added',
                summary: '新增统一函数',
                content: 'export const a = 2;',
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
      return defaultAgentHandler()(input);
    });
    let iteration = await createIterationViaRpc(service, host.project);
    await service.approveAllTasks(iteration.id);
    await service.runner.waitForIdle();
    iteration = await service.getIteration(iteration.id);
    expect(iteration.stages.api).toMatchObject({ status: 'waiting', gate: 'waiting' });
    expect(iteration.stages.api.questions).toHaveLength(2);
    expect(iteration.stages.api.endpoints).toEqual({ total: 2, done: 1 });
    expect(host.notifications.some((n) => n.stage === 'api' && n.title === 'API 实现需要补充')).toBe(true);
    await expect(service.answerApiQuestions(iteration.id, [])).rejects.toMatchObject({ code: 'answers_required' });
    await expect(service.answerApiQuestions(iteration.id, [{ questionId: 'nope', answer: 'x' }])).rejects.toMatchObject(
      { code: 'question_not_found' },
    );
    await expect(service.answerApiQuestions(iteration.id, [{ questionId: 'q-1', answer: '  ' }])).rejects.toMatchObject(
      { code: 'answers_required' },
    );
    await service.answerApiQuestions(iteration.id, [{ questionId: 'q-1', answer: 'STOCK_SHORTAGE' }]);
    await service.runner.waitForIdle();
    iteration = await service.getIteration(iteration.id);
    expect(iteration.stages.api).toMatchObject({ status: 'passed', gate: 'passed' });
    expect(iteration.stages.api.questions.every((q) => q.status === 'answered')).toBe(true);
    expect(iteration.stages.api.endpoints).toEqual({ total: 2, done: 2 });
    const apiCall = agentDriver.calls.filter((item) => item.title.includes('· api')).pop();
    expect(apiCall.prompt).toContain('STOCK_SHORTAGE');
    // API is done while design is still waiting; approving designs converges to implementation.
    expect(iteration.stages.api.status).toBe('passed');
    for (const design of iteration.stages.design.designs) await service.approveDesign(iteration.id, design.taskId);
    await service.runner.waitForIdle();
    iteration = await service.getIteration(iteration.id);
    expect(iteration.stage).toBe('accept');
    expect(iteration.stages.implement.status).toBe('passed');
  });

  it('re-runs API with feedback while the parallel lane is still open and rejects feedback after sync', async () => {
    const host = await createTestHost();
    const { service, agentDriver } = host;
    let apiCalls = 0;
    agentDriver.setHandler(async (input) => {
      if (input.title.includes('· api')) {
        apiCalls += 1;
        return {
          outcome: 'completed',
          summary: `第 ${apiCalls} 版 API`,
          data: {
            files: [
              {
                path: 'packages/panel/src/api/commodity.ts',
                change: 'added',
                summary: `v${apiCalls}`,
                content: `export const v = ${apiCalls};`,
              },
            ],
            endpoints: [{ name: 'list', status: 'done' }],
            questions: [],
          },
        };
      }
      return defaultAgentHandler()(input);
    });
    let iteration = await createIterationViaRpc(service, host.project);
    await service.approveAllTasks(iteration.id);
    await service.runner.waitForIdle();
    iteration = await service.getIteration(iteration.id);
    expect(iteration.stages.api.status).toBe('passed');
    expect(iteration.stages.design.status).toBe('waiting');
    await expect(service.submitApiFeedback(iteration.id, ' ')).rejects.toMatchObject({ code: 'feedback_required' });
    await service.submitApiFeedback(iteration.id, '分页类型应该复用 PageResult');
    await service.runner.waitForIdle();
    iteration = await service.getIteration(iteration.id);
    expect(iteration.stages.api.round).toBe(2);
    expect(iteration.stages.api.files[0].summary).toBe('v2');
    const apiCall = agentDriver.calls.filter((item) => item.title.includes('· api')).pop();
    expect(apiCall.prompt).toContain('PageResult');
    // Approve designs → sync → reject feedback afterwards.
    for (const design of iteration.stages.design.designs) await service.approveDesign(iteration.id, design.taskId);
    await service.runner.waitForIdle();
    iteration = await service.getIteration(iteration.id);
    expect(iteration.stage).toBe('accept');
    await expect(service.submitApiFeedback(iteration.id, '再改一次')).rejects.toMatchObject({ code: 'stage_passed' });
  });

  it('skips design and API stages when no task needs them, then converges straight to implementation', async () => {
    const host = await createTestHost();
    const { service, agentDriver } = host;
    agentDriver.setHandler(async (input) => {
      if (input.title.includes('· clarify')) {
        return {
          outcome: 'completed',
          data: {
            tasks: [
              {
                title: '工程配置整理',
                types: ['engineering'],
                verificationPoints: ['配置可构建'],
                estimateHours: 1,
                needsDesign: false,
                basePrompt: '只做工程配置整理。',
              },
            ],
          },
        };
      }
      return defaultAgentHandler()(input);
    });
    let iteration = await createIterationViaRpc(service, host.project);
    await service.approveAllTasks(iteration.id);
    await service.runner.waitForIdle();
    iteration = await service.getIteration(iteration.id);
    expect(iteration.stages.design).toMatchObject({ status: 'skipped', gate: 'skipped' });
    expect(iteration.stages.api).toMatchObject({ status: 'skipped', gate: 'skipped' });
    expect(iteration.stage).toBe('accept');
    expect(iteration.stages.implement.status).toBe('passed');
    expect(iteration.validationBranch).toBeTruthy();
  });
});

describe('acceptance rework', () => {
  it('requires feedback on rejection, reworks in the same worktree/session and refreshes the validation branch', async () => {
    const host = await createTestHost();
    const { service, agentDriver, git } = host;
    let iteration = await createIterationViaRpc(service, host.project);
    const id = iteration.id;
    await service.approveAllTasks(id);
    await service.runner.waitForIdle();
    iteration = await service.getIteration(id);
    for (const design of iteration.stages.design.designs) await service.approveDesign(id, design.taskId);
    await service.runner.waitForIdle();
    iteration = await service.getIteration(id);
    expect(iteration.stage).toBe('accept');
    const before = iteration.tasks.find((task) => task.taskId === 'T-02');
    expect(before.execution.sessionId).toBe('fake-session-1');
    await expect(service.submitAcceptance(id, 'T-02', false, '   ')).rejects.toMatchObject({
      code: 'feedback_required',
    });
    await service.submitAcceptance(id, 'T-02', false, '分页类型应复用 PageResult');
    await service.runner.waitForIdle();
    iteration = await service.getIteration(id);
    const task = iteration.tasks.find((item) => item.taskId === 'T-02');
    expect(task.execution.worktree).toBe(before.execution.worktree);
    expect(task.execution.sessionId).toBe(before.execution.sessionId);
    expect(task.execution.reworkCount).toBe(1);
    expect(task.execution.status).toBe('implemented');
    expect(task.acceptance).toMatchObject({ status: 'pending', feedback: '分页类型应复用 PageResult' });
    expect(iteration.stages.accept.status).toBe('waiting');
    expect(iteration.stage).toBe('accept');
    const reworkCall = agentDriver.calls.filter((item) => item.title.includes('· task-02 ')).pop();
    expect(reworkCall.prompt).toContain('分页类型应复用 PageResult');
    expect(reworkCall.cwd).toBe(before.execution.worktree);
    expect(git.calls.filter(([name]) => name === 'ensureIntegrationWorktree').length).toBeGreaterThanOrEqual(1);
    // Validation commit updated by the refresh.
    expect(iteration.validationCommit).toBeTruthy();
    // Pass again → acceptance completes.
    for (const item of iteration.tasks) {
      if (item.acceptance?.status !== 'passed') await service.submitAcceptance(id, item.taskId, true);
    }
    await service.runner.waitForIdle();
    iteration = await service.getIteration(id);
    expect(iteration.stages.accept.status).toBe('passed');
    expect(iteration.stage).toBe('self-check');
  });

  it('refuses acceptance for tasks that are not implemented and outside the accept stage', async () => {
    const host = await createTestHost();
    const iteration = await createIterationViaRpc(host.service, host.project);
    await expect(host.service.submitAcceptance(iteration.id, 'T-01', true)).rejects.toMatchObject({
      code: 'stage_unavailable',
    });
    await expect(host.service.startAcceptance(iteration.id)).rejects.toMatchObject({ code: 'not_implemented' });
  });
});

describe('self-check', () => {
  it('inherits project prompt, lets task overrides win, and runs review → finish-work per task', async () => {
    const host = await createTestHost();
    const { service, agentDriver } = host;
    await service.updateProjectConfig(host.project.id, { selfCheckPrompt: '项目级自检：逐条核对验证点。' });
    let iteration = await createIterationViaRpc(service, host.project);
    const id = iteration.id;
    expect(iteration.config.selfCheck).toMatchObject({
      source: 'project',
      projectPrompt: '项目级自检：逐条核对验证点。',
    });
    await service.approveAllTasks(id);
    await service.runner.waitForIdle();
    iteration = await service.getIteration(id);
    for (const design of iteration.stages.design.designs) await service.approveDesign(id, design.taskId);
    await service.runner.waitForIdle();
    iteration = await service.getIteration(id);
    for (const task of iteration.tasks) await service.submitAcceptance(id, task.taskId, true);
    await service.runner.waitForIdle();
    iteration = await service.getIteration(id);
    expect(iteration.stage).toBe('self-check');
    // Save a task-level override for T-02 and clear T-01.
    await service.saveTaskSelfCheck(id, 'T-02', '任务级自检：额外检查竞态。');
    await service.saveTaskSelfCheck(id, 'T-03', '   ');
    iteration = await service.getIteration(id);
    expect(iteration.tasks.find((t) => t.taskId === 'T-02').selfCheck).toMatchObject({
      prompt: '任务级自检：额外检查竞态。',
      source: 'task',
    });
    expect(iteration.tasks.find((t) => t.taskId === 'T-03').selfCheck).toMatchObject({
      prompt: null,
      source: 'project',
    });
    await service.startSelfCheck(id);
    await service.runner.waitForIdle();
    iteration = await service.getIteration(id);
    expect(iteration.tasks.find((t) => t.taskId === 'T-01').selfCheck.source).toBe('project');
    expect(iteration.tasks.find((t) => t.taskId === 'T-02').selfCheck.source).toBe('task');
    expect(iteration.tasks.find((t) => t.taskId === 'T-02').selfCheck.promptSha256).not.toBe(
      iteration.tasks.find((t) => t.taskId === 'T-01').selfCheck.promptSha256,
    );
    const reviewCall = agentDriver.calls.find((item) => item.title.includes('task-02 self-check review'));
    expect(reviewCall.prompt).toContain('额外检查竞态');
    expect(reviewCall.prompt).toContain('只评不改');
    const finishCall = agentDriver.calls.find((item) => item.title.includes('task-01 finish-work'));
    expect(finishCall.prompt).toContain('trellis-finish-work');
    expect(iteration.stage).toBe('recovery');
    expect(iteration.stages.recovery.status).toBe('waiting');
    // Starting self-check outside the stage is refused.
    await expect(service.startSelfCheck(id)).rejects.toMatchObject({ code: 'stage_unavailable' });
  });

  it('auto-fixes failed self-checks in the same task session and re-reviews until passing', async () => {
    const host = await createTestHost();
    const { service, agentDriver } = host;
    let reviewCalls = 0;
    agentDriver.setHandler(async (input) => {
      if (input.title.includes('self-check review')) {
        reviewCalls += 1;
        if (reviewCalls === 1)
          return {
            outcome: 'completed',
            summary: '发现库存回填竞态',
            data: { passed: false, findings: ['旧请求覆盖新库存'], summary: '不通过' },
          };
        return { outcome: 'completed', summary: '通过', data: { passed: true, findings: [], summary: '通过' } };
      }
      if (input.title.includes('self-check fix')) return { outcome: 'completed', summary: '已修复竞态', data: {} };
      if (input.title.includes('finish-work')) return { outcome: 'completed', summary: '归档完成', data: {} };
      return defaultAgentHandler()(input);
    });
    let iteration = await createIterationViaRpc(service, host.project);
    const id = iteration.id;
    await service.approveAllTasks(id);
    await service.runner.waitForIdle();
    iteration = await service.getIteration(id);
    for (const design of iteration.stages.design.designs.slice(0, 1)) await service.approveDesign(id, design.taskId);
    // Approve the remaining design task as well.
    for (const design of iteration.stages.design.designs)
      if (!design.approved) await service.approveDesign(id, design.taskId);
    await service.runner.waitForIdle();
    iteration = await service.getIteration(id);
    for (const task of iteration.tasks) await service.submitAcceptance(id, task.taskId, true);
    await service.runner.waitForIdle();
    // Run only T-01 so the review count is deterministic.
    await service.startSelfCheck(id, 'T-01');
    await service.runner.waitForIdle();
    iteration = await service.getIteration(id);
    const task = iteration.tasks.find((item) => item.taskId === 'T-01');
    expect(task.selfCheck.status).toBe('passed');
    expect(task.selfCheck.rounds).toHaveLength(2);
    expect(task.selfCheck.rounds[0]).toMatchObject({ round: 1, status: 'failed' });
    expect(task.selfCheck.rounds[1]).toMatchObject({ round: 2, status: 'passed' });
    const fixCall = agentDriver.calls.find((item) => item.title.includes('task-01 self-check fix'));
    expect(fixCall).toBeTruthy();
    expect(fixCall.prompt).toContain('旧请求覆盖新库存');
  });

  it('stops at max rounds with residual findings, and allows a manual retry', async () => {
    const host = await createTestHost({ config: { selfCheckMaxRounds: 2 } });
    const { service, agentDriver, notifications } = host;
    let passNext = false;
    agentDriver.setHandler(async (input) => {
      if (input.title.includes('self-check review')) {
        if (passNext)
          return { outcome: 'completed', summary: '通过', data: { passed: true, findings: [], summary: '通过' } };
        return {
          outcome: 'completed',
          summary: '仍有问题',
          data: { passed: false, findings: ['残留问题 X'], summary: '不通过' },
        };
      }
      if (input.title.includes('self-check fix')) return { outcome: 'completed', summary: '修复一轮', data: {} };
      if (input.title.includes('finish-work')) return { outcome: 'completed', summary: '归档', data: {} };
      return defaultAgentHandler()(input);
    });
    let iteration = await createIterationViaRpc(service, host.project);
    const id = iteration.id;
    await service.approveAllTasks(id);
    await service.runner.waitForIdle();
    iteration = await service.getIteration(id);
    for (const design of iteration.stages.design.designs) await service.approveDesign(id, design.taskId);
    await service.runner.waitForIdle();
    iteration = await service.getIteration(id);
    for (const task of iteration.tasks) await service.submitAcceptance(id, task.taskId, true);
    await service.runner.waitForIdle();
    await service.startSelfCheck(id, 'T-01');
    await service.runner.waitForIdle();
    iteration = await service.getIteration(id);
    const task = iteration.tasks.find((item) => item.taskId === 'T-01');
    expect(task.selfCheck.status).toBe('failed');
    expect(task.selfCheck.maxRounds).toBe(2);
    expect(task.selfCheck.rounds).toHaveLength(2);
    expect(task.selfCheck.residual).toContain('残留问题 X');
    expect(iteration.blockedReason).toContain('T-01');
    expect(iteration.stages['self-check'].status).toBe('blocked');
    expect(notifications.some((n) => n.stage === 'self-check' && n.kind === 'blocked')).toBe(true);
    // Retry with a passing reviewer.
    passNext = true;
    await service.startSelfCheck(id, 'T-01');
    await service.runner.waitForIdle();
    iteration = await service.getIteration(id);
    expect(iteration.tasks.find((item) => item.taskId === 'T-01').selfCheck.status).toBe('passed');
    expect(iteration.stage).toBe('self-check'); // other tasks not yet checked
    await service.startSelfCheck(id);
    await service.runner.waitForIdle();
    iteration = await service.getIteration(id);
    expect(iteration.stage).toBe('recovery');
  });

  it('returns to acceptance when self-check changes user-visible behaviour', async () => {
    const host = await createTestHost();
    const { service, agentDriver, notifications } = host;
    let reviewCalls = 0;
    agentDriver.setHandler(async (input) => {
      if (input.title.includes('self-check review')) {
        reviewCalls += 1;
        if (reviewCalls <= 3) {
          return {
            outcome: 'completed',
            summary: '通过但行为变化',
            data: { passed: true, findings: [], summary: '通过', behaviorChanged: true },
          };
        }
        return { outcome: 'completed', summary: '通过', data: { passed: true, findings: [], summary: '通过' } };
      }
      if (input.title.includes('finish-work')) return { outcome: 'completed', summary: '归档完成', data: {} };
      return defaultAgentHandler()(input);
    });
    let iteration = await createIterationViaRpc(service, host.project);
    const id = iteration.id;
    await service.approveAllTasks(id);
    await service.runner.waitForIdle();
    iteration = await service.getIteration(id);
    for (const design of iteration.stages.design.designs) await service.approveDesign(id, design.taskId);
    await service.runner.waitForIdle();
    iteration = await service.getIteration(id);
    for (const task of iteration.tasks) await service.submitAcceptance(id, task.taskId, true);
    await service.runner.waitForIdle();
    await service.startSelfCheck(id);
    await service.runner.waitForIdle();
    iteration = await service.getIteration(id);
    expect(iteration.stage).toBe('accept');
    expect(iteration.stages.accept.status).toBe('waiting');
    expect(iteration.tasks.every((task) => task.acceptance.status === 'pending')).toBe(true);
    expect(iteration.tasks.every((task) => task.selfCheck.status === 'not_started')).toBe(true);
    expect(iteration.blockedReason).toContain('复验');
    expect(notifications.some((n) => n.title === '实现验收需要复验')).toBe(true);
    // Re-accept and re-check → now clean.
    for (const task of iteration.tasks) await service.submitAcceptance(id, task.taskId, true);
    await service.runner.waitForIdle();
    await service.startSelfCheck(id);
    await service.runner.waitForIdle();
    iteration = await service.getIteration(id);
    expect(iteration.stage).toBe('recovery');
  });
});
