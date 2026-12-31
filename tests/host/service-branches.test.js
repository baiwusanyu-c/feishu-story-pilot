import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { StoryPilotService } from '../../src/host/service.js';
import {
  FakeDshCredentials,
  PRD_URL,
  StoryPilotError,
  createIterationViaRpc,
  createTestHost,
  defaultAgentHandler,
  makeTempDir,
} from './helpers.js';

const ENGINEERING_TASK = {
  taskId: 'T-01',
  title: '工程配置整理',
  types: ['engineering'],
  verificationPoints: ['配置可构建'],
  estimateHours: 1,
  needsDesign: false,
  basePrompt: '只做工程配置整理。',
};

const DESIGN_ONLY_TASK = {
  taskId: 'T-01',
  title: '页面骨架与路由接入',
  goal: '接入路由与页面壳',
  types: ['page'],
  scope: '路由与页面壳',
  nonGoals: '不改接口',
  description: '接入路由与页面壳',
  verificationPoints: ['路由可进入'],
  estimateHours: 1,
  needsDesign: true,
  basePrompt: '只做页面骨架。',
};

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

describe('service branches — lifecycle, ctx & views', () => {
  it('builds default collaborators from ctx, exposes ctx-based agent getters and the snapshot builder', async () => {
    const base = await makeTempDir('fsp-svc-ctor-');
    const controller = { create: async () => ({ sessionId: 's1' }), prompt: async () => undefined };
    const registryMarker = { marker: 'registry' };
    const ctx = {
      get(name) {
        if (name === 'sessionController') return controller;
        if (name === 'workspaceRegistry') return registryMarker;
        return undefined;
      },
      workspaceRegistry: { marker: 'direct' },
    };
    const service = new StoryPilotService({
      config: { dataDir: path.join(base, 'data') },
      ctx,
      credentials: new FakeDshCredentials(),
      overrides: { probeAgents: async () => [{ kind: 'codex', label: 'Codex', available: true }], env: {} },
    });
    expect(service.agentDriver).toBeTruthy();
    expect(service.agentDriver.getSessionController()).toBe(controller);
    expect(service.agentDriver.getWorkspaceRegistry()).toBe(registryMarker);
    expect(service.agentDriver.getWorkingDirectory()).toBeUndefined();
    expect(service.registry.snapshot()).toMatchObject({ projects: [], iterations: [] });
    await service.whenReady();
    expect(service._agentsCache).toHaveLength(1);
    // Real SkillStore reads through the getState/mutate closures wired by the service.
    expect(service.skillStore._stateSkillState()).toEqual({});
    await service.skillStore.restoreDefault('story-clarify');

    // ctx-less construction: getCtxService short-circuits and the direct index path is used.
    const noCtx = new StoryPilotService({
      config: { dataDir: path.join(base, 'data-null-ctx') },
      overrides: { probeAgents: async () => [], env: {} },
    });
    expect(noCtx.agentDriver.getSessionController()).toBeUndefined();
    expect(noCtx.agentDriver.getWorkspaceRegistry()).toBeUndefined();
    expect(noCtx.registry.snapshot().rev).toBe(0);

    // Direct property access when ctx.get() yields undefined.
    const directCtx = {
      get: () => undefined,
      workspaceRegistry: { marker: 'direct' },
    };
    const direct = new StoryPilotService({
      config: { dataDir: path.join(base, 'data-direct') },
      ctx: directCtx,
      overrides: { probeAgents: async () => [], env: {} },
    });
    expect(direct.agentDriver.getWorkspaceRegistry()).toEqual({ marker: 'direct' });

    // ctx.get() throwing is swallowed.
    const brokenCtx = {
      get() {
        throw new Error('ctx exploded');
      },
    };
    const broken = new StoryPilotService({
      config: { dataDir: path.join(base, 'data-broken') },
      ctx: brokenCtx,
      overrides: { probeAgents: async () => [], env: {} },
    });
    expect(broken.agentDriver.getSessionController()).toBeUndefined();
    expect(broken.agentDriver.getWorkspaceRegistry()).toBeUndefined();
  });

  it('tolerates probe/skillStore init failures, runs skillStore.init on success and rejects when registry load fails', async () => {
    const base = await makeTempDir('fsp-svc-init-');
    const warnings = [];
    const errors = [];
    const logger = {
      info() {},
      warn: (...args) => warnings.push(args.map(String).join(' ')),
      error: (...args) => errors.push(args.map(String).join(' ')),
    };

    const failing = new StoryPilotService({
      config: { dataDir: path.join(base, 'data-fail') },
      logger,
      overrides: {
        probeAgents: async () => {
          throw new Error('probe exploded');
        },
        skillStore: {
          init: async () => {
            throw new Error('skill init exploded');
          },
        },
        env: {},
      },
    });
    await failing.whenReady();
    expect(failing._agentsCache.every((agent) => agent.available === false)).toBe(true);
    expect(warnings.some((line) => line.includes('skill store init failed'))).toBe(true);

    let skillInitCalled = false;
    const ok = new StoryPilotService({
      config: { dataDir: path.join(base, 'data-ok') },
      overrides: {
        probeAgents: async () => [],
        skillStore: {
          init: async () => {
            skillInitCalled = true;
          },
        },
        env: {},
      },
    });
    await ok.whenReady();
    expect(skillInitCalled).toBe(true);

    const rejected = new StoryPilotService({
      config: { dataDir: path.join(base, 'data-reject') },
      logger,
      overrides: { probeAgents: async () => [], env: {} },
    });
    rejected.registry.load = async () => {
      throw new Error('registry load exploded');
    };
    await expect(rejected.whenReady()).rejects.toThrow('registry load exploded');
    expect(errors.some((line) => line.includes('init failed'))).toBe(true);
  });

  it('builds snapshots from non-empty state and tolerates null stage entries', async () => {
    const host = await createTestHost();
    const { service, project } = host;
    const iteration = await createIterationViaRpc(service, project);
    await service.registry.mutate((draft) => {
      const it = draft.iterations.find((item) => item.id === iteration.id);
      it.stages.ghost = null;
    });
    const snapshot = service.getSnapshot();
    expect(snapshot.projects).toHaveLength(1);
    expect(snapshot.iterations).toHaveLength(1);
    expect(snapshot.projects[0]).toMatchObject({
      id: project.id,
      activeIterations: 1,
      totalIterations: 1,
      pendingCount: 1,
      selfCheckPath: '.story-pilot/self-check.md',
    });
    expect(snapshot.iterations[0].stages.ghost).toBeNull();
    expect(service.getRev()).toBe(service.registry.rev);

    const seen = [];
    const unsubscribe = service.subscribe((state) => seen.push(state.rev));
    await service.setSettings({ notificationsEnabled: true });
    expect(seen.length).toBeGreaterThan(0);
    const before = seen.length;
    unsubscribe();
    await service.setSettings({ notificationsEnabled: true });
    expect(seen.length).toBe(before);

    const view = await service.getIteration(iteration.id);
    expect(view.projectTitle).toBe(project.title);
    expect(view.stages.ghost).toBeNull();
    expect(view.tasks.every((task) => Array.isArray(task.types) && Array.isArray(task.verificationPoints))).toBe(true);
  });
});

describe('service branches — projects, binding & stories', () => {
  it('probes trellis via gate or empty trellis and falls back to cached agents when probing fails', async () => {
    const { service, repoDir } = await createTestHost({ seedProject: false });
    const cachedAgents = service._agentsCache;
    service.overrides.probeAgents = async () => {
      throw new Error('probe exploded');
    };
    service.trellis = { gate: async () => ({ ok: true, version: '9.9.9' }) };
    let probe = await service.probeProject(repoDir);
    expect(probe.trellisOk).toBe(true);
    expect(probe.trellisVersion).toBe('9.9.9');
    expect(probe.agents).toEqual(cachedAgents);

    service.trellis = {
      gate: async () => {
        throw new Error('trellis gate exploded');
      },
    };
    probe = await service.probeProject(repoDir);
    expect(probe.trellisOk).toBe(false);
    expect(probe.trellisWarnings.join(' ')).toContain('Trellis 体检失败');

    service.trellis = {};
    probe = await service.probeProject(repoDir);
    expect(probe.trellisOk).toBe(true);
    expect(probe.trellisVersion).toBeNull();
  });

  it('addProject falls back to the first available agent and to the probed title', async () => {
    const { service, repoDir } = await createTestHost({ seedProject: false });
    service.overrides.probeAgents = async () => [
      { kind: 'codex', label: 'Codex', available: false },
      { kind: 'claude', label: 'Claude Code', available: true },
      { kind: 'dsh', label: 'DSH', available: false },
    ];
    const project = await service.addProject(repoDir, '   ');
    expect(project.title).toBe('demo-app');
    expect(project.defaults.agent).toBe('claude');
    expect(project.binding).toBeNull();
  });

  it('removes project iterations and notifications, normalizes reference files and swallows prompt-removal failures', async () => {
    const host = await createTestHost();
    const { service, project } = host;
    const iteration = await createIterationViaRpc(service, project);
    await service.sendTestNotification();
    expect((await service.listNotifications()).length).toBeGreaterThan(0);

    const normalized = await service.updateProjectConfig(project.id, { defaults: { referenceFiles: 'not-an-array' } });
    expect(normalized.defaults.referenceFiles).toBe('not-an-array');
    const deduped = await service.updateProjectConfig(project.id, {
      defaults: {
        referenceFiles: [' packages/panel/src/api/commodity.ts ', 'packages/panel/src/api/commodity.ts', '', null],
      },
    });
    expect(deduped.defaults.referenceFiles).toEqual(['packages/panel/src/api/commodity.ts']);

    // An impossible path makes removeProjectSelfCheckPrompt reject; updateProjectConfig swallows it.
    await service.registry.mutate((draft) => {
      draft.projects.find((item) => item.id === project.id).path = '\0invalid-project-path';
    });
    const cleared = await service.updateProjectConfig(project.id, { selfCheckPrompt: null });
    expect(cleared.selfCheckPrompt).toBeNull();

    await service.removeProject(project.id);
    expect(service.getSnapshot().projects).toHaveLength(0);
    expect(service.getSnapshot().iterations).toHaveLength(0);
    expect(await service.listNotifications()).toHaveLength(0);
    await expect(service.getIteration(iteration.id)).rejects.toMatchObject({ code: 'iteration_not_found' });
  });

  it('saveBinding covers missing client, failed verify, node lookup failures and missing getDevNode', async () => {
    const host = await createTestHost();
    const { service, project } = host;
    const input = {
      connectorId: 'feishuProject',
      projectKey: 'chapanda_project',
      devNodeId: 'dev-node-1',
      devNodeName: '手填节点',
    };

    service.overrides.clients.feishuProject = null;
    await expect(service.saveBinding(project.id, input)).rejects.toMatchObject({ code: 'connector_unconfigured' });

    service.overrides.clients.feishuProject = { verify: async () => ({ ok: false }) };
    await expect(service.saveBinding(project.id, input)).rejects.toMatchObject({ code: 'binding_verify_failed' });

    // getDevNode throwing is best effort: the filled node name is kept.
    service.overrides.clients.feishuProject = {
      verify: async () => ({ ok: true }),
      getDevNode: async () => {
        throw new Error('node lookup exploded');
      },
    };
    let saved = await service.saveBinding(project.id, input);
    expect(saved.binding.devNodeName).toBe('手填节点');

    // A client without getDevNode keeps the provided name as well.
    service.overrides.clients.feishuProject = { verify: async () => ({ ok: true }) };
    saved = await service.saveBinding(project.id, { ...input, devNodeName: '无查询节点' });
    expect(saved.binding).toMatchObject({ devNodeName: '无查询节点', accountLabel: 'chenzhihui' });

    // A successful lookup overrides the provided name.
    service.overrides.clients.feishuProject = {
      verify: async () => ({ ok: true }),
      getDevNode: async () => ({ name: '查询到的节点' }),
    };
    saved = await service.saveBinding(project.id, input);
    expect(saved.binding.devNodeName).toBe('查询到的节点');
  });

  it('verifyBinding covers missing client, failed verify and getDevNode errors', async () => {
    const host = await createTestHost();
    const { service, project } = host;

    service.overrides.clients.feishuProject = null;
    expect(await service.verifyBinding(project.id)).toMatchObject({ ok: false, status: 'unconfigured' });

    service.overrides.clients.feishuProject = { verify: async () => ({ ok: false }) };
    expect(await service.verifyBinding(project.id)).toMatchObject({
      ok: false,
      status: 'auth_failed',
      message: '飞书项目连接验证失败',
    });

    service.overrides.clients.feishuProject = { verify: async () => ({ ok: false, message: 'Token 已过期' }) };
    const expired = await service.verifyBinding(project.id);
    expect(expired).toMatchObject({ ok: false, status: 'auth_failed', message: 'Token 已过期' });

    service.overrides.clients.feishuProject = {
      verify: async () => ({ ok: true, spaces: [] }),
      getDevNode: async () => {
        throw new Error('node lookup exploded');
      },
    };
    const verified = await service.verifyBinding(project.id);
    expect(verified).toMatchObject({ ok: true, status: 'connected' });
    expect(verified.detail).toContain('开发联调');
  });

  it('loadMyStories covers unconfigured connector, missing client, load failures and linked iterations', async () => {
    const host = await createTestHost();
    const { service, project } = host;

    // Connector configured but client unavailable.
    service.overrides.clients.feishuProject = null;
    await expect(service.loadMyStories(project.id)).rejects.toMatchObject({ code: 'connector_unconfigured' });

    // Connector not configured at all (token lookup throws, no tail).
    service.overrides.clients.feishuProject = undefined;
    await service.registry.mutate((draft) => {
      draft.credentialMeta.feishuProject.tail = null;
    });
    service.credentialStore.read = async () => {
      throw new Error('credential store exploded');
    };
    await expect(service.loadMyStories(project.id)).rejects.toMatchObject({ code: 'connector_unconfigured' });
    expect(await service.verifyConnector('feishuDoc')).toBeTruthy();

    // Real client: in-flight iteration marks the story as linked.
    service.credentialStore.read = async () => 'feishu-token-123456';
    service.overrides.clients.feishuProject = host.feishu;
    const iteration = await createIterationViaRpc(service, project);
    let stories = await service.loadMyStories(project.id);
    const linked = stories.find((story) => story.workItemId === '712374811');
    expect(linked).toMatchObject({ alreadyLinked: true, activeIterationId: iteration.id });
    expect(stories.find((story) => story.workItemId === '712374812')).toMatchObject({
      alreadyLinked: false,
      activeIterationId: null,
    });

    // loadMyStories throwing is wrapped with a stable code.
    service.overrides.clients.feishuProject = {
      loadMyStories: async () => {
        throw new Error('upstream 500');
      },
    };
    await expect(service.loadMyStories(project.id)).rejects.toMatchObject({ code: 'stories_load_failed' });

    // Non-array response is treated as an empty list.
    service.overrides.clients.feishuProject = { loadMyStories: async () => null };
    await expect(service.loadMyStories(project.id)).resolves.toEqual([]);
  });

  it('client factory constructs real clients, caches by token, supports function overrides and unknown kinds', async () => {
    const host = await createTestHost();
    const { service, project } = host;
    service.overrides.clients = {};
    service.credentialStore.read = async () => 'token-abcdef-123456';

    const kinds = ['feishuProject', 'feishuDoc', 'apifox', 'yunxiao', 'github'];
    for (const kind of kinds) {
      const client = await service._getClient(kind, project);
      expect(client).toBeTruthy();
      // Second lookup hits the per-token cache.
      expect(await service._getClient(kind, project)).toBe(client);
    }
    expect(await service._getClient('unknown-kind', project)).toBeNull();
    expect(service._clientFactory('unknown-kind', 'token', project)).toBeNull();

    // Function override receives token/project/config.
    let seen = null;
    const functionClient = {
      verify: async () => ({ ok: true, message: '函数覆盖连接正常' }),
    };
    service.overrides.clients.feishuDoc = (input) => {
      seen = input;
      return functionClient;
    };
    const verified = await service.verifyConnector('feishuDoc');
    expect(verified).toMatchObject({ ok: true, status: 'connected' });
    expect(seen).toMatchObject({ token: 'token-abcdef-123456', project: null });
    expect(seen.config).toBeTruthy();
  });

  it('client getters return null when the store throws or no token/override exists', async () => {
    const host = await createTestHost();
    const { service, project } = host;

    // Sync throw while a client override is configured → getter catch branches.
    service.credentialStore.read = () => {
      throw new Error('sync credential read exploded');
    };
    expect(await service.getFeishuProjectClient()).toBeNull();
    expect(await service.getDocClient()).toBeNull();

    // Async rejection while a client override is configured → _secretFor().catch fallback.
    service.credentialStore.read = async () => {
      throw new Error('async credential read exploded');
    };
    expect(await service.getDocClient()).toBe(host.docClient);
    expect(await service.getFeishuProjectClient()).toBe(host.feishu);

    // Async rejection with no override → _getClient token catch returns null.
    service.overrides.clients = {};
    service.credentialStore.read = async () => {
      throw new Error('async credential read exploded');
    };
    expect(await service.getFeishuProjectClient()).toBeNull();
    expect(await service.getDocClient()).toBeNull();

    // No token at all.
    service.credentialStore.read = async () => null;
    expect(await service.getFeishuProjectClient()).toBeNull();

    // Review client resolution guards.
    expect(await service.getReviewClient('missing-project')).toBeNull();
    service.overrides.clients = { yunxiao: null, github: null };
    expect(await service.getReviewClient(project.id)).toBeNull();
    await service.registry.mutate((draft) => {
      draft.projects.find((item) => item.id === project.id).platform = 'github';
    });
    expect(await service.getReviewClient(project.id)).toBeNull();
    await service.registry.mutate((draft) => {
      draft.projects.find((item) => item.id === project.id).platform = 'unsupported';
    });
    expect(await service.getReviewClient(project.id)).toBeNull();
  });
});

describe('service branches — iteration creation guards', () => {
  it('rejects unsupported platform and missing trellis before touching agents', async () => {
    const host = await createTestHost();
    const { service, project } = host;
    await service.registry.mutate((draft) => {
      draft.projects.find((item) => item.id === project.id).platform = 'unsupported';
    });
    await expect(service.createIteration(baseIterationInput(project.id))).rejects.toMatchObject({
      code: 'platform_unsupported',
    });
    await service.registry.mutate((draft) => {
      const target = draft.projects.find((item) => item.id === project.id);
      target.platform = 'yunxiao';
      target.trellisOk = false;
    });
    await expect(service.createIteration(baseIterationInput(project.id))).rejects.toMatchObject({
      code: 'trellis_missing',
    });
  });

  it('tolerates agent-probe and git-probe failures and accepts a non-array referenceFiles value', async () => {
    const host = await createTestHost();
    const { service, project } = host;

    service.overrides.probeAgents = async () => {
      throw new Error('probe exploded');
    };
    const first = await service.createIteration(
      baseIterationInput(project.id, { workItemId: '712374821', title: '探测回退', referenceFiles: 'not-an-array' }),
    );
    expect(first.config.referenceFiles).toEqual([]);
    await service.runner.waitForIdle();

    service.overrides.probeAgents = async () => [{ kind: 'codex', label: 'Codex', available: true }];
    service.git.probe = async () => {
      throw new Error('git probe exploded');
    };
    const second = await service.createIteration(
      baseIterationInput(project.id, { workItemId: '712374822', title: '分支回退', developmentBranch: 'main' }),
    );
    expect(second.config.developmentBranch).toBe('main');
    await service.runner.waitForIdle();
  });

  it('requires a doc client, rethrows StoryPilotError from fetchDocument and tolerates gitignore failures', async () => {
    const noDoc = await createTestHost({ withDoc: false });
    await expect(noDoc.service.createIteration(baseIterationInput(noDoc.project.id))).rejects.toMatchObject({
      code: 'connector_unconfigured',
    });

    const host = await createTestHost();
    host.docClient.fail = new StoryPilotError('doc_denied', '飞书文档无访问权限');
    await expect(host.service.createIteration(baseIterationInput(host.project.id))).rejects.toMatchObject({
      code: 'doc_denied',
      message: '飞书文档无访问权限',
    });

    host.docClient.fail = null;
    const warnings = [];
    host.service.logger = { info() {}, warn: (...args) => warnings.push(args.map(String).join(' ')), error() {} };
    host.service.logStore.ensureGitignore = async () => {
      throw new Error('gitignore write exploded');
    };
    const iteration = await host.service.createIteration(
      baseIterationInput(host.project.id, { workItemId: '712374823', title: '日志容错' }),
    );
    expect(iteration.stage).toBe('clarify');
    await host.service.runner.waitForIdle();
    expect(warnings.some((line) => line.includes('ensureGitignore failed'))).toBe(true);
  });

  it('cancelIteration interrupts queued/running executions, running self-checks and waiting stages', async () => {
    const host = await createTestHost();
    const { service, project } = host;
    const iteration = await createIterationViaRpc(service, project);
    await service.registry.mutate((draft) => {
      const it = draft.iterations.find((item) => item.id === iteration.id);
      it.stages.design = { key: 'design', status: 'running', gate: 'pending', round: 1, files: [] };
      it.stages.api = { key: 'api', status: 'waiting', gate: 'waiting', round: 1, files: [] };
      it.tasks[0].execution = { status: 'queued', branch: 'b', worktree: 'w' };
      it.tasks[1].execution = { status: 'running', branch: 'b', worktree: 'w' };
      it.tasks[2].selfCheck = { status: 'running', rounds: [], residual: [] };
      it.jobs = { clarify: { status: 'queued' }, other: { status: 'succeeded' } };
    });
    const cancelled = await service.cancelIteration(iteration.id);
    expect(cancelled.status).toBe('cancelled');
    expect(cancelled.stages.design).toMatchObject({ status: 'interrupted', gate: 'blocked' });
    expect(cancelled.stages.api).toMatchObject({ status: 'interrupted', gate: 'blocked' });
    expect(cancelled.tasks[0].execution.status).toBe('interrupted');
    expect(cancelled.tasks[1].execution.status).toBe('interrupted');
    expect(cancelled.tasks[2].selfCheck.status).toBe('interrupted');
    expect(cancelled.jobs.clarify.status).toBe('interrupted');
    expect(cancelled.jobs.other.status).toBe('succeeded');
  });

  it('approveTask can be called per task (idempotent repeat) and starts both lanes on the last approval', async () => {
    const host = await createTestHost();
    const { service, project, agentDriver } = host;
    const iteration = await createIterationViaRpc(service, project);
    const id = iteration.id;
    let after = await service.approveTask(id, 'T-01');
    expect(after.tasks.find((task) => task.taskId === 'T-01').approval).toBe('approved');
    // Re-approving an already-approved task is a no-op while others are pending.
    after = await service.approveTask(id, 'T-01');
    expect(after.stages.clarify.status).toBe('waiting');
    await service.approveTask(id, 'T-02');
    expect((await service.getIteration(id)).stages.clarify.status).toBe('waiting');
    await service.approveTask(id, 'T-03');
    // Last approval froze clarify and started design + api in parallel.
    await service.runner.waitForIdle();
    after = await service.getIteration(id);
    expect(after.stages.clarify.status).toBe('passed');
    expect(after.stages.design.status).toBe('waiting');
    expect(after.stages.api.status).toBe('passed');
    expect(agentDriver.calls.some((call) => call.title.includes('· design'))).toBe(true);
    expect(agentDriver.calls.some((call) => call.title.includes('· api'))).toBe(true);
  });

  it('updateTask trims basePrompt and bumps the task version', async () => {
    const host = await createTestHost();
    const iteration = await createIterationViaRpc(host.service, host.project);
    const updated = await host.service.updateTask(iteration.id, 'T-02', {
      basePrompt: '  只实现列表筛选，别碰 SKU。  ',
    });
    const task = updated.tasks.find((item) => item.taskId === 'T-02');
    expect(task.basePrompt).toBe('只实现列表筛选，别碰 SKU。');
    expect(task.version).toBe(2);
  });

  it('rejects design/api gates when the stage is missing or skipped', async () => {
    // No stages yet: clarify is waiting.
    const fresh = await createTestHost();
    const early = await createIterationViaRpc(fresh.service, fresh.project);
    await expect(fresh.service.submitDesignFeedback(early.id, '改一下')).rejects.toMatchObject({
      code: 'stage_unavailable',
    });
    await expect(fresh.service.approveDesign(early.id, 'T-01')).rejects.toMatchObject({ code: 'stage_unavailable' });
    await expect(fresh.service.submitApiFeedback(early.id, '改一下')).rejects.toMatchObject({
      code: 'stage_unavailable',
    });
    await expect(
      fresh.service.answerApiQuestions(early.id, [{ questionId: 'q-1', answer: 'x' }]),
    ).rejects.toMatchObject({
      code: 'stage_unavailable',
    });
    await expect(fresh.service.retryTask(early.id, 'T-01')).rejects.toMatchObject({ code: 'task_not_ready' });

    // Design skipped: single API-only task.
    const apiOnly = await createTestHost({ agentHandler: clarifyWith([ENGINEERING_TASK]) });
    const apiIteration = await createIterationViaRpc(apiOnly.service, apiOnly.project);
    await apiOnly.service.approveAllTasks(apiIteration.id);
    await apiOnly.service.runner.waitForIdle();
    const apiSkipped = await apiOnly.service.getIteration(apiIteration.id);
    expect(apiSkipped.stages.design.status).toBe('skipped');
    await expect(apiOnly.service.submitDesignFeedback(apiIteration.id, '改一下')).rejects.toMatchObject({
      code: 'stage_unavailable',
    });
    await expect(apiOnly.service.approveDesign(apiIteration.id, 'T-01')).rejects.toMatchObject({
      code: 'stage_unavailable',
    });
    // An engineering-only task needs no API either.
    expect(apiSkipped.stages.api.status).toBe('skipped');
    await expect(apiOnly.service.submitApiFeedback(apiIteration.id, '改一下')).rejects.toMatchObject({
      code: 'stage_unavailable',
    });

    // API skipped: single design-only task (page type, no api/logic/integration).
    const designOnly = await createTestHost({ agentHandler: clarifyWith([DESIGN_ONLY_TASK]) });
    const designIteration = await createIterationViaRpc(designOnly.service, designOnly.project);
    await designOnly.service.approveAllTasks(designIteration.id);
    await designOnly.service.runner.waitForIdle();
    const designSkipped = await designOnly.service.getIteration(designIteration.id);
    expect(designSkipped.stages.api.status).toBe('skipped');
    await expect(designOnly.service.submitApiFeedback(designIteration.id, '改一下')).rejects.toMatchObject({
      code: 'stage_unavailable',
    });
  });
});

describe('service branches — implementation, acceptance & recovery guards', () => {
  it('startImplementation re-queues a failed task with its existing branch and finishes the pipeline', async () => {
    const host = await createTestHost();
    const { service, agentDriver } = host;
    const base = defaultAgentHandler();
    let task01Calls = 0;
    agentDriver.setHandler(async (input) => {
      if (input.title.includes('· task-01 ')) {
        task01Calls += 1;
        if (task01Calls === 1) return { outcome: 'failed', summary: '无法实现页面壳', error: '缺少路由约定' };
      }
      return base(input);
    });
    const iteration = await createIterationViaRpc(service, host.project);
    const id = iteration.id;
    const blocked = await toAccept(host, id);
    expect(blocked.tasks.find((task) => task.taskId === 'T-01').execution.status).toBe('failed');
    expect(blocked.validationBranch ?? null).toBeNull();

    await service.startImplementation(id);
    await service.runner.waitForIdle();
    const done = await service.getIteration(id);
    expect(done.tasks.every((task) => task.execution.status === 'implemented')).toBe(true);
    expect(done.stage).toBe('accept');
    expect(done.stages.accept.status).toBe('waiting');
    expect(done.validationBranch).toBeTruthy();
  });

  it('startImplementation assigns a branch when missing, recreates a missing implement stage and uses the queue fallback', async () => {
    const host = await createTestHost();
    const { service, agentDriver } = host;
    const base = defaultAgentHandler();
    let task01Calls = 0;
    agentDriver.setHandler(async (input) => {
      if (input.title.includes('· task-01 ')) {
        task01Calls += 1;
        if (task01Calls === 1) return { outcome: 'failed', summary: '', error: '第一次失败' };
      }
      return base(input);
    });
    const iteration = await createIterationViaRpc(service, host.project);
    const id = iteration.id;
    const blocked = await toAccept(host, id);
    expect(blocked.tasks.find((task) => task.taskId === 'T-01').execution.status).toBe('failed');

    await service.registry.mutate((draft) => {
      const it = draft.iterations.find((item) => item.id === id);
      const task = it.tasks.find((item) => item.taskId === 'T-01');
      task.execution = { status: 'failed' };
      delete it.stages.implement;
    });
    const originalStart = service.runner.startImplementation;
    service.runner.startImplementation = undefined;
    try {
      await service.startImplementation(id);
      await service.runner.waitForIdle();
    } finally {
      service.runner.startImplementation = originalStart;
    }
    const done = await service.getIteration(id);
    const task = done.tasks.find((item) => item.taskId === 'T-01');
    expect(task.execution.status).toBe('implemented');
    expect(task.execution.branch).toBe('story/712374811/task-01');
    expect(done.stage).toBe('accept');
    expect(done.validationBranch).toBeTruthy();
  });

  it('startImplementation with nothing queued rebuilds the stage and lets the runner finish', async () => {
    const host = await createTestHost();
    const { service } = host;
    const iteration = await createIterationViaRpc(service, host.project);
    const id = iteration.id;
    const atAccept = await toAccept(host, id);
    expect(atAccept.stage).toBe('accept');
    await service.registry.mutate((draft) => {
      const it = draft.iterations.find((item) => item.id === id);
      delete it.stages.implement;
    });
    const unchanged = await service.startImplementation(id);
    expect(unchanged.stage).toBe('implement');
    expect(unchanged.stages.implement).toMatchObject({ key: 'implement', status: 'running', gate: 'pending' });
    expect(unchanged.validationBranch).toBeTruthy();
    expect(unchanged.tasks.every((task) => task.execution.status === 'implemented')).toBe(true);
  });

  it('startAcceptance blocks on validation failure and then retries into the accept stage', async () => {
    const host = await createTestHost();
    const { service, git } = host;
    const iteration = await createIterationViaRpc(service, host.project);
    const id = iteration.id;
    const originalEnsure = git.ensureValidationBranch.bind(git);
    git.ensureValidationBranch = async () => {
      throw new Error('validation branch down');
    };
    let blocked = await toAccept(host, id);
    expect(blocked.validationBranch ?? null).toBeNull();
    expect(blocked.stages.accept).toMatchObject({ status: 'blocked', gate: 'blocked' });
    expect(blocked.blockedReason).toContain('validation branch down');

    // startAcceptance runs _finalizeValidation again while the git op still fails.
    blocked = await service.startAcceptance(id);
    expect(blocked.stages.accept.status).toBe('blocked');

    git.ensureValidationBranch = originalEnsure;
    const accepted = await service.startAcceptance(id);
    expect(accepted.validationBranch).toBeTruthy();
    expect(accepted.stage).toBe('accept');
    expect(accepted.stages.accept.status).toBe('waiting');
    expect(accepted.stages.implement.status).toBe('passed');
  });

  it('submitAcceptance covers task-not-ready, stage-passed and swallowed notification failures', async () => {
    const host = await createTestHost();
    const { service } = host;
    const iteration = await createIterationViaRpc(service, host.project);
    const id = iteration.id;
    const atAccept = await toAccept(host, id);

    await service.registry.mutate((draft) => {
      const it = draft.iterations.find((item) => item.id === id);
      it.tasks.find((task) => task.taskId === 'T-01').execution.status = 'queued';
    });
    await expect(service.submitAcceptance(id, 'T-01', true)).rejects.toMatchObject({ code: 'task_not_ready' });
    await service.registry.mutate((draft) => {
      const it = draft.iterations.find((item) => item.id === id);
      it.tasks.find((task) => task.taskId === 'T-01').execution.status = 'implemented';
    });

    // A failing notification must not fail the acceptance transition.
    service.notifications.emit = async () => {
      throw new Error('notify exploded');
    };
    for (const task of atAccept.tasks) {
      if (task.acceptance?.status !== 'passed') await service.submitAcceptance(id, task.taskId, true);
    }
    await service.runner.waitForIdle();
    let done = await service.getIteration(id);
    expect(done.stages.accept.status).toBe('passed');
    expect(done.stage).toBe('self-check');

    // Force the stage back to accept so the explicit stage_passed guard is reached.
    await service.registry.mutate((draft) => {
      draft.iterations.find((item) => item.id === id).stage = 'accept';
    });
    await expect(service.submitAcceptance(id, 'T-01', true)).rejects.toMatchObject({ code: 'stage_passed' });
    done = await service.getIteration(id);
    expect(done.stages.accept.status).toBe('passed');
  });

  it('recovery and createMr guards reject skipped/passed/blocked states in place', async () => {
    const host = await createTestHost();
    const { service } = host;
    const iteration = await createIterationViaRpc(service, host.project);
    const id = iteration.id;
    await toRecovery(host, id);

    // Skipped in place (stage still recovery).
    await service.registry.mutate((draft) => {
      const it = draft.iterations.find((item) => item.id === id);
      it.recovery = { ...(it.recovery ?? {}), status: 'skipped' };
      it.stages.recovery = { ...(it.stages.recovery ?? {}), status: 'skipped', gate: 'skipped' };
    });
    await expect(service.recoverySwitchPrefix(id)).rejects.toMatchObject({ code: 'recovery_skipped' });
    await expect(service.recoveryConfigureDocs(id, { apiSource: 'infer' })).rejects.toMatchObject({
      code: 'recovery_skipped',
    });
    await expect(service.approveRecovery(id)).rejects.toMatchObject({ code: 'recovery_skipped' });

    // Approved/passed in place (stage still recovery).
    await service.registry.mutate((draft) => {
      const it = draft.iterations.find((item) => item.id === id);
      it.recovery = { ...(it.recovery ?? {}), status: 'approved' };
      it.stages.recovery = { ...(it.stages.recovery ?? {}), status: 'passed', gate: 'passed' };
    });
    await expect(service.recoverySwitchPrefix(id)).rejects.toMatchObject({ code: 'stage_passed' });
    await expect(service.recoveryConfigureDocs(id, { apiSource: 'infer' })).rejects.toMatchObject({
      code: 'stage_passed',
    });
    await expect(service.skipRecovery(id)).rejects.toMatchObject({ code: 'stage_passed' });

    // createMr: not in submit stage, then submit stage that is neither waiting nor failed.
    const early = await createIterationViaRpc(service, host.project, {
      workItemId: '712374820',
      title: '另一个迭代',
      developmentBranch: 'main',
    });
    await expect(service.createMr(early.id)).rejects.toMatchObject({ code: 'stage_unavailable' });
    await service.registry.mutate((draft) => {
      const it = draft.iterations.find((item) => item.id === early.id);
      it.stage = 'submit';
      it.stages.submit = { key: 'submit', status: 'blocked', gate: 'blocked', round: 1, files: [] };
      it.submit = null;
    });
    await expect(service.createMr(early.id)).rejects.toMatchObject({ code: 'stage_unavailable' });
  });
});

describe('service branches — credentials, notifications, skills & rpc dispatch', () => {
  it('saveCredential validates file references, wraps write failures and swallows verify rejections', async () => {
    const host = await createTestHost();
    const { service, base } = host;

    await expect(
      service.saveCredential('github', {
        value: '',
        storageMode: 'file',
        filePath: path.join(base, 'missing-secret.json'),
      }),
    ).rejects.toMatchObject({ code: 'invalid_credential' });

    service.credentialStore.write = async () => {
      throw new Error('disk full');
    };
    await expect(service.saveCredential('feishuDoc', { value: 'token-123456' })).rejects.toMatchObject({
      code: 'credential_write_failed',
    });

    // Restore the write and make verifyConnector reject: saveCredential still resolves.
    service.credentialStore.write = async () => undefined;
    service._clientFactory = () => {
      throw new Error('client factory exploded');
    };
    const settings = await service.saveCredential('feishuDoc', { value: 'token-123456' });
    expect(settings.connectors.find((item) => item.kind === 'feishuDoc')).toMatchObject({ configured: true });
  });

  it('clearCredential wraps store failures', async () => {
    const host = await createTestHost();
    host.service.credentialStore.clear = async () => {
      throw new Error('clear exploded');
    };
    await expect(host.service.clearCredential('github')).rejects.toMatchObject({ code: 'credential_clear_failed' });
  });

  it('verifyConnector covers token read errors, unconfigured/unreachable clients, auth regex, project args and space detail', async () => {
    const host = await createTestHost();
    const { service, project } = host;

    // Token read throws but the override client keeps verification working.
    const realRead = service.credentialStore.read.bind(service.credentialStore);
    service.credentialStore.read = async () => {
      throw new Error('token read exploded');
    };
    let verified = await service.verifyConnector('feishuDoc');
    expect(verified).toMatchObject({ ok: true, status: 'connected' });

    // Unconfigured connector: no token and no override.
    service.credentialStore.read = async () => null;
    service.overrides.clients.apifox = undefined;
    verified = await service.verifyConnector('apifox');
    expect(verified).toMatchObject({ ok: false, status: 'unconfigured' });

    // Client factory returns null while a token exists → unreachable.
    service.credentialStore.read = async () => 'token-abcdef';
    service.overrides.clients.feishuDoc = null;
    verified = await service.verifyConnector('feishuDoc');
    expect(verified).toMatchObject({ ok: false, status: 'unreachable' });

    // Auth-looking message without explicit status → auth_failed.
    service.credentialStore.read = realRead;
    service.overrides.clients.feishuDoc = { verify: async () => ({ ok: false, message: '令牌无效：401' }) };
    verified = await service.verifyConnector('feishuDoc');
    expect(verified).toMatchObject({ ok: false, status: 'auth_failed' });

    // Unknown failure message → unreachable.
    service.overrides.clients.feishuDoc = { verify: async () => ({ ok: false, message: '网络异常' }) };
    verified = await service.verifyConnector('feishuDoc');
    expect(verified).toMatchObject({ ok: false, status: 'unreachable' });

    // Project-bound verify passes repo/org details for yunxiao & github; space match refines detail.
    service.overrides.clients.yunxiao = {
      verify: async (args) => ({ ok: true, message: '云效正常', apiOk: true, gitPushOk: true, args }),
    };
    const yunxiao = await service.verifyConnector('yunxiao', project.id);
    expect(yunxiao).toMatchObject({ ok: true, status: 'connected' });

    await service.registry.mutate((draft) => {
      draft.projects.find((item) => item.id === project.id).platform = 'github';
    });
    service.overrides.clients.github = { verify: async (args) => ({ ok: true, message: 'GitHub 正常', args }) };
    const github = await service.verifyConnector('github', project.id);
    expect(github).toMatchObject({ ok: true, status: 'connected' });

    // Feishu project space match refines the stored detail.
    const feishu = await service.verifyConnector('feishuProject', project.id);
    expect(feishu).toMatchObject({ ok: true, status: 'connected' });
    const connector = (await service.getSettings()).connectors.find((item) => item.kind === 'feishuProject');
    expect(connector.detail).toBe('Chapanda 前端 · 开发联调');

    // No matching space keeps the raw detail.
    await service.registry.mutate((draft) => {
      draft.projects.find((item) => item.id === project.id).binding.projectKey = 'another_space';
    });
    const unmatched = await service.verifyConnector('feishuProject', project.id);
    expect(unmatched.ok).toBe(true);
  });

  it('verification uses the first matching project for yunxiao/github and reports a pending state without a yunxiao project', async () => {
    const host = await createTestHost();
    const { service, project } = host;
    service.credentialStore.read = async () => 'token-abcdef';

    let yunxiaoArgs = null;
    service.overrides.clients.yunxiao = {
      verify: async (args) => {
        yunxiaoArgs = args;
        return { ok: true, message: '云效正常', repository: { name: 'demo-app' } };
      },
    };
    const yunxiao = await service.verifyConnector('yunxiao');
    expect(yunxiao.ok).toBe(true);
    expect(yunxiaoArgs).toMatchObject({ repo: project.repo });
    expect(yunxiaoArgs.orgId).toBeTruthy();

    await service.registry.mutate((draft) => {
      draft.projects.find((item) => item.id === project.id).platform = 'github';
    });
    let githubArgs = null;
    service.overrides.clients.github = {
      verify: async (args) => {
        githubArgs = args;
        return { ok: true, login: 'octocat', repository: { fullName: 'acme/demo-app' } };
      },
    };
    const github = await service.verifyConnector('github');
    expect(github.ok).toBe(true);
    expect(githubArgs).toMatchObject({ owner: 'chapanda', repo: 'demo-app' });

    const emptyHost = await createTestHost({ seedProject: false });
    emptyHost.service.credentialStore.read = async () => 'token-abcdef';
    let called = false;
    emptyHost.service.overrides.clients.yunxiao = {
      verify: async () => {
        called = true;
        return { ok: true };
      },
    };
    const pending = await emptyHost.service.verifyConnector('yunxiao');
    expect(pending).toMatchObject({ ok: false, status: 'unknown' });
    expect(pending.message).toContain('请先添加云效项目');
    expect(called).toBe(false);
  });

  it('importGlobalFeishu wraps import failures and tolerates a failing post-import verify', async () => {
    const host = await createTestHost();
    const { service } = host;

    service.credentialStore.importGlobalFeishu = async () => {
      throw new Error('import exploded');
    };
    await expect(service.importGlobalFeishu()).rejects.toMatchObject({ code: 'global_import_failed' });

    service.credentialStore.importGlobalFeishu = async () => ({ ok: true, tail: 'abcdef', message: '已导入' });
    service._clientFactory = () => {
      throw new Error('factory exploded');
    };
    const result = await service.importGlobalFeishu();
    expect(result.ok).toBe(true);
    expect(result.message).toBe('已导入');
    expect(result.detail).toContain('尾号 abcdef');
  });

  it('sendTestNotification reports when the notification center has no sendTest', async () => {
    const host = await createTestHost();
    host.service.notifications.sendTest = undefined;
    const result = await host.service.sendTestNotification();
    expect(result).toMatchObject({ ok: false, message: '提醒中心不可用' });
  });

  it('delegates skill preview/confirm/restore/rollback/read to the skill store', async () => {
    const host = await createTestHost();
    const { service } = host;
    const calls = [];
    service.skillStore = {
      previewUpload: async (input) => {
        calls.push(['previewUpload', input]);
        return { previewId: 'preview-1', valid: true };
      },
      confirmUpload: async (id) => {
        calls.push(['confirmUpload', id]);
      },
      restoreDefault: async (id) => {
        calls.push(['restoreDefault', id]);
      },
      rollback: async (id) => {
        calls.push(['rollback', id]);
      },
      read: async (id, version) => {
        calls.push(['read', id, version]);
        return { skillId: id, version, files: [] };
      },
    };
    expect(await service.previewSkillUpload({ fileName: 'pkg.json', content: '{"x":1}' })).toMatchObject({
      previewId: 'preview-1',
    });
    expect(await service.previewSkillUpload()).toMatchObject({ previewId: 'preview-1' });
    const confirmed = await service.confirmSkillUpload('preview-1');
    expect(confirmed.connectors).toHaveLength(5);
    const restored = await service.restoreSkillDefault('story-clarify');
    expect(restored.settings?.skills ?? restored.connectors).toBeTruthy();
    const rolledBack = await service.rollbackSkill('story-clarify');
    expect(rolledBack.connectors).toHaveLength(5);
    expect(await service.readSkill('story-clarify', '1.0.0')).toMatchObject({
      skillId: 'story-clarify',
      version: '1.0.0',
    });
    expect(calls).toEqual([
      ['previewUpload', { fileName: 'pkg.json', content: '{"x":1}' }],
      ['previewUpload', { fileName: 'skill.json', content: '' }],
      ['confirmUpload', 'preview-1'],
      ['restoreDefault', 'story-clarify'],
      ['rollback', 'story-clarify'],
      ['read', 'story-clarify', '1.0.0'],
    ]);
  });

  it('marks single and all notifications read, tolerates unknown/already-read ids and no-ops when all are read', async () => {
    const host = await createTestHost();
    const { service, project } = host;
    await createIterationViaRpc(service, project);
    await service.sendTestNotification();
    const before = await service.listNotifications();
    expect(before.length).toBeGreaterThan(0);
    const unread = before.find((item) => !item.read);
    expect(unread).toBeTruthy();

    await service.markNotificationRead(unread.id);
    let after = await service.listNotifications();
    expect(after.find((item) => item.id === unread.id)).toMatchObject({ read: true });
    expect(after.find((item) => item.id === unread.id).clickedAt).toBeTruthy();
    // Already read / unknown ids are no-ops.
    const revBefore = service.getRev();
    await service.markNotificationRead(unread.id);
    await service.markNotificationRead('no-such-id');
    expect(service.getRev()).toBe(revBefore);

    await service.markAllNotificationsRead();
    after = await service.listNotifications();
    expect(after.every((item) => item.read === true)).toBe(true);
    // Calling again is a no-op.
    const revAfterAll = service.getRev();
    await service.markAllNotificationsRead();
    expect(service.getRev()).toBe(revAfterAll);
  });

  it('storyPilotStatus filters by iteration and work item and summarizes task counters', async () => {
    const host = await createTestHost();
    const { service, project } = host;
    const iteration = await createIterationViaRpc(service, project);
    const all = await service.storyPilotStatus({});
    expect(all.ok).toBe(true);
    expect(all.capabilities).toEqual({
      bindingOptions: true,
      branchRefresh: true,
      localMarkdownPicker: true,
    });
    expect(all.iterations).toHaveLength(1);
    expect(all.iterations[0]).toMatchObject({
      iterationId: iteration.id,
      workItemId: '712374811',
      stage: 'clarify',
      status: 'active',
      waiting: true,
    });
    expect(all.iterations[0].tasks).toEqual({ total: 3, implemented: 0, accepted: 0, selfChecked: 0 });

    const byId = await service.storyPilotStatus({ iteration_id: iteration.id });
    expect(byId.iterations).toHaveLength(1);
    const byOtherId = await service.storyPilotStatus({ iteration_id: 'it-missing' });
    expect(byOtherId.iterations).toHaveLength(0);
    const byWorkItem = await service.storyPilotStatus({ work_item_id: 712374811 });
    expect(byWorkItem.iterations).toHaveLength(1);
    const byMissingWorkItem = await service.storyPilotStatus({ work_item_id: '999' });
    expect(byMissingWorkItem.iterations).toHaveLength(0);

    // After tasks are implemented/accepted/self-checked the counters are filled.
    await toRecovery(host, iteration.id);
    const done = await service.storyPilotStatus({ iteration_id: iteration.id });
    expect(done.iterations[0].tasks).toEqual({ total: 3, implemented: 3, accepted: 3, selfChecked: 3 });
    expect(done.iterations[0].validationBranch).toBeTruthy();
  });

  it('invoke rejects unknown/non-invokable methods and wraps unexpected errors as internal', async () => {
    const host = await createTestHost();
    const { service } = host;
    await expect(service.invoke('noSuchMethod', [])).rejects.toMatchObject({ code: 'unknown_method' });
    await expect(service.invoke('tick', [])).rejects.toMatchObject({ code: 'unknown_method' });

    const original = service.getSettings;
    service.getSettings = async () => {
      throw new Error('boom-secret-token-abcdef');
    };
    const wrapped = await service.invoke('getSettings', []).catch((error) => error);
    expect(wrapped).toBeInstanceOf(StoryPilotError);
    expect(wrapped).toMatchObject({ code: 'internal', message: 'boom-secret-token-abcdef' });

    service.getSettings = async () => {
      throw 'plain-string-failure';
    };
    await expect(service.invoke('getSettings', [])).rejects.toMatchObject({
      code: 'internal',
      message: 'plain-string-failure',
    });
    service.getSettings = original;

    // Domain errors pass through untouched.
    await expect(service.invoke('getIteration', ['missing'])).rejects.toMatchObject({ code: 'iteration_not_found' });
  });

  it('readLog resolves iteration/project and returns a missing result for a nonexistent relative path', async () => {
    const host = await createTestHost();
    const { service, project } = host;
    const iteration = await createIterationViaRpc(service, project);
    const log = await service.readLog(iteration.id);
    expect(log.exists).toBe(true);
    const missing = await service.readLog(iteration.id, 'nope/missing.json');
    expect(missing.exists).toBe(false);

    // Project missing for an existing iteration → project_not_found.
    await service.registry.mutate((draft) => {
      draft.projects = [];
    });
    await expect(service.readLog(iteration.id, 'iteration.json')).rejects.toMatchObject({ code: 'project_not_found' });
  });
});
