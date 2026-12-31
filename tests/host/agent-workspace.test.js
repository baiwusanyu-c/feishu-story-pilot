import { describe, expect, it, vi } from 'vitest';
import { AgentDriver } from '../../src/host/agent.js';

const project = { id: 'p-project', title: 'demo-project', path: 'D:/repos/demo-project' };
const worktree = 'D:/repos/.fsp-worktrees/demo/wt-story-1-task-01';

function makeController({
  ids = ['session-ws'],
  resolveAgent = (sessionId) => ({ agent: { id: sessionId } }),
  createError = null,
  forkId = 'session-fork',
  forkError = null,
} = {}) {
  const queue = [...ids];
  const calls = { create: [], prompt: [], wait: [], cancel: [], resolveAgent: [], rename: [], fork: [] };
  const controller = {
    calls,
    async create(options) {
      calls.create.push(options);
      if (createError) throw createError;
      const next = queue.shift();
      if (!next) throw new Error('no scripted session id');
      return { sessionId: next };
    },
    async resolveAgent(sessionId) {
      calls.resolveAgent.push(sessionId);
      return resolveAgent(sessionId);
    },
    async prompt(options) {
      calls.prompt.push(options);
      return { accepted: true };
    },
    async wait() {
      calls.wait.push(true);
      return { reason: 'idle' };
    },
    async cancel(options) {
      calls.cancel.push(options);
      return { accepted: true };
    },
    async rename(options) {
      calls.rename.push(options);
      return { title: options.title };
    },
    async fork(options) {
      calls.fork.push(options);
      if (forkError) throw forkError;
      return { sessionId: forkId };
    },
  };
  return controller;
}

function makeDriver({ controller, workspaceRegistry, workingDirectory, logger = null, forkAfterReworks = 10 } = {}) {
  return new AgentDriver({
    getSessionController: () => controller,
    getWorkspaceRegistry: () => workspaceRegistry,
    getWorkingDirectory: () => workingDirectory,
    waitTimeoutMs: 5,
    inputRetryDelayMs: 0,
    forkAfterReworks,
    logger,
  });
}

function makeRegistry({
  existing = { id: 'ws-project', title: project.title, path: project.path },
  resolveBySession = () => undefined,
  attachSession = async () => undefined,
  resolveByPathError = null,
} = {}) {
  const workspace = existing
    ? {
        id: existing.id,
        title: existing.title,
        path: existing.path,
        ...(attachSession ? { attachSession: vi.fn(attachSession) } : {}),
      }
    : null;
  return {
    workspace,
    registry: {
      resolveByPath: vi.fn(async (pathValue) => {
        if (resolveByPathError) throw resolveByPathError;
        return existing && existing.path === pathValue ? workspace : undefined;
      }),
      create: vi.fn(async (pathValue, title) => ({
        id: 'ws-created',
        path: pathValue,
        title,
        attachSession: vi.fn(async () => undefined),
      })),
      resolveBySession: vi.fn(resolveBySession),
    },
  };
}

function makeWorkingDirectory(impl = async () => undefined) {
  return { set: vi.fn(impl) };
}

describe('AgentDriver — project workspace placement', () => {
  it('creates the session inside the project workspace and moves its working directory to the worktree', async () => {
    const controller = makeController({ ids: ['session-ws'] });
    const { registry } = makeRegistry();
    const workingDirectory = makeWorkingDirectory();
    const driver = makeDriver({ controller, workspaceRegistry: registry, workingDirectory });

    const result = await driver.launch({
      cwd: worktree,
      project,
      title: 'demo · task-01',
      prompt: 'work in the task worktree',
    });

    expect(registry.resolveByPath).toHaveBeenCalledWith(project.path);
    expect(registry.create).not.toHaveBeenCalled();
    expect(controller.calls.create).toEqual([{ workspaceId: 'ws-project' }]);
    expect(controller.calls.create[0]).not.toHaveProperty('cwd');
    expect(controller.calls.resolveAgent).toEqual(['session-ws']);
    expect(workingDirectory.set).toHaveBeenCalledTimes(1);
    expect(workingDirectory.set.mock.calls[0][0]).toEqual({ id: 'session-ws' });
    expect(workingDirectory.set.mock.calls[0][1]).toBe(worktree);
    expect(controller.calls.prompt).toHaveLength(1);
    expect(controller.calls.prompt[0].sessionId).toBe('session-ws');
    expect(result.sessionId).toBe('session-ws');
    expect(result.sessionReused).toBe(false);
    expect(result.sessionCreated).toBe(true);
  });

  it('creates the project workspace when the project directory has none yet', async () => {
    const controller = makeController({ ids: ['session-new-ws'] });
    const { registry } = makeRegistry({ existing: null });
    const workingDirectory = makeWorkingDirectory();
    const driver = makeDriver({ controller, workspaceRegistry: registry, workingDirectory });

    const result = await driver.launch({ cwd: worktree, project, prompt: 'work' });

    expect(registry.resolveByPath).toHaveBeenCalledWith(project.path);
    expect(registry.create).toHaveBeenCalledWith(project.path, project.title);
    expect(controller.calls.create).toEqual([{ workspaceId: 'ws-created' }]);
    expect(workingDirectory.set.mock.calls[0][1]).toBe(worktree);
    expect(result.sessionId).toBe('session-new-ws');
  });

  it('cancels a half-bound session and falls back to cwd=worktree when the working directory cannot be bound', async () => {
    const controller = makeController({ ids: ['session-bad', 'session-fallback'] });
    const { registry } = makeRegistry();
    const workingDirectory = makeWorkingDirectory(async () => {
      throw new Error('set refused');
    });
    const driver = makeDriver({ controller, workspaceRegistry: registry, workingDirectory });

    const result = await driver.launch({ cwd: worktree, project, prompt: 'work' });

    expect(controller.calls.create).toEqual([{ workspaceId: 'ws-project' }, { cwd: worktree }]);
    expect(controller.calls.cancel).toEqual([{ sessionId: 'session-bad' }]);
    expect(controller.calls.prompt).toHaveLength(1);
    expect(controller.calls.prompt[0].sessionId).toBe('session-fallback');
    expect(result.sessionId).toBe('session-fallback');
    expect(result.sessionCreated).toBe(true);
  });

  it('falls back to cwd=worktree when the created workspace session has no resolvable agent', async () => {
    const controller = makeController({
      ids: ['session-bad', 'session-fallback'],
      resolveAgent: (sessionId) =>
        sessionId === 'session-bad' ? { error: { code: 'session/agent-busy' } } : { agent: { id: sessionId } },
    });
    const { registry } = makeRegistry();
    const workingDirectory = makeWorkingDirectory();
    const driver = makeDriver({ controller, workspaceRegistry: registry, workingDirectory });

    const result = await driver.launch({ cwd: worktree, project, prompt: 'work' });

    expect(workingDirectory.set).not.toHaveBeenCalled();
    expect(controller.calls.cancel).toEqual([{ sessionId: 'session-bad' }]);
    expect(controller.calls.create).toEqual([{ workspaceId: 'ws-project' }, { cwd: worktree }]);
    expect(controller.calls.prompt[0].sessionId).toBe('session-fallback');
    expect(result.sessionId).toBe('session-fallback');
  });

  it('reuses a prior session that already belongs to the project workspace and rebinds its working directory', async () => {
    const controller = makeController({ ids: ['should-not-create'] });
    const { registry } = makeRegistry({ resolveBySession: () => ({ id: 'ws-project' }) });
    const workingDirectory = makeWorkingDirectory();
    const driver = makeDriver({ controller, workspaceRegistry: registry, workingDirectory });

    const result = await driver.launch({
      cwd: worktree,
      project,
      prompt: 'retry',
      sessionId: 'session-old',
    });

    expect(controller.calls.create).toEqual([]);
    expect(controller.calls.resolveAgent).toEqual(['session-old']);
    expect(workingDirectory.set.mock.calls[0][0]).toEqual({ id: 'session-old' });
    expect(workingDirectory.set.mock.calls[0][1]).toBe(worktree);
    expect(controller.calls.prompt[0].sessionId).toBe('session-old');
    expect(result.sessionId).toBe('session-old');
    expect(result.sessionReused).toBe(true);
    expect(result.sessionCreated).toBe(false);
  });

  it('attaches an existing older session whose header path matches the project, then reuses it', async () => {
    const controller = makeController({ ids: ['should-not-create'] });
    const { registry, workspace } = makeRegistry({ resolveBySession: () => undefined });
    const workingDirectory = makeWorkingDirectory();
    const driver = makeDriver({ controller, workspaceRegistry: registry, workingDirectory });

    const result = await driver.launch({
      cwd: project.path,
      project,
      prompt: 'clarify again',
      sessionId: 'session-ungrouped-clarify',
    });

    expect(workspace.attachSession).toHaveBeenCalledWith('session-ungrouped-clarify');
    expect(controller.calls.create).toEqual([]);
    expect(result.sessionId).toBe('session-ungrouped-clarify');
    expect(result.sessionReused).toBe(true);
    expect(workingDirectory.set.mock.calls[0][1]).toBe(project.path);
  });

  it('does not reuse an older worktree session that cannot be attached to the project workspace', async () => {
    const controller = makeController({ ids: ['session-new'] });
    const { registry, workspace } = makeRegistry({
      resolveBySession: () => undefined,
      attachSession: async () => {
        throw new Error('session/workspace-attach-failed');
      },
    });
    const workingDirectory = makeWorkingDirectory();
    const driver = makeDriver({ controller, workspaceRegistry: registry, workingDirectory });

    const result = await driver.launch({
      cwd: worktree,
      project,
      prompt: 'design',
      sessionId: 'session-ungrouped-worktree',
    });

    expect(workspace.attachSession).toHaveBeenCalledWith('session-ungrouped-worktree');
    expect(controller.calls.create).toEqual([{ workspaceId: 'ws-project' }]);
    expect(controller.calls.prompt[0].sessionId).toBe('session-new');
    expect(result.sessionId).toBe('session-new');
    expect(result.sessionReused).toBe(false);
    expect(result.sessionCreated).toBe(true);
    expect(result.fallbackReason).toContain('项目工作区');
  });

  it('does not reuse a session owned by a different workspace', async () => {
    const controller = makeController({ ids: ['session-new'] });
    const { registry, workspace } = makeRegistry({ resolveBySession: () => ({ id: 'ws-other' }) });
    const workingDirectory = makeWorkingDirectory();
    const driver = makeDriver({ controller, workspaceRegistry: registry, workingDirectory });

    const result = await driver.launch({
      cwd: worktree,
      project,
      prompt: 'api',
      sessionId: 'session-other-project',
    });

    expect(workspace.attachSession).not.toHaveBeenCalled();
    expect(controller.calls.create).toEqual([{ workspaceId: 'ws-project' }]);
    expect(controller.calls.prompt[0].sessionId).toBe('session-new');
    expect(result.sessionId).toBe('session-new');
  });

  it('uses the legacy cwd path when workspace services are unavailable', async () => {
    const controller = makeController({ ids: ['session-legacy'] });
    const driver = new AgentDriver({
      getSessionController: () => controller,
      waitTimeoutMs: 5,
      inputRetryDelayMs: 0,
    });

    const result = await driver.launch({ cwd: worktree, project, prompt: 'work' });

    expect(controller.calls.create).toEqual([{ cwd: worktree }]);
    expect(controller.calls.resolveAgent).toEqual([]);
    expect(result.sessionId).toBe('session-legacy');
  });

  it('accepts a project path string and creates the workspace without a title', async () => {
    const controller = makeController({ ids: ['session-string-project'] });
    const { registry } = makeRegistry({ existing: null });
    const workingDirectory = makeWorkingDirectory();
    const driver = makeDriver({ controller, workspaceRegistry: registry, workingDirectory });

    const result = await driver.launch({ cwd: worktree, project: project.path, prompt: 'work' });

    expect(registry.resolveByPath).toHaveBeenCalledWith(project.path);
    expect(registry.create).toHaveBeenCalledWith(project.path, undefined);
    expect(result.sessionId).toBe('session-string-project');
  });

  it('falls back to cwd when the project workspace lookup throws', async () => {
    const controller = makeController({ ids: ['session-fallback-ws-error'] });
    const { registry } = makeRegistry({ resolveByPathError: new Error('realpath failed') });
    const workingDirectory = makeWorkingDirectory();
    const driver = makeDriver({ controller, workspaceRegistry: registry, workingDirectory });

    const result = await driver.launch({ cwd: worktree, project, prompt: 'work' });

    expect(registry.create).not.toHaveBeenCalled();
    expect(controller.calls.create).toEqual([{ cwd: worktree }]);
    expect(result.sessionId).toBe('session-fallback-ws-error');
  });

  it('wraps a failed fallback cwd session creation with a clear error', async () => {
    const controller = makeController({ createError: new Error('create exploded') });
    const driver = makeDriver({ controller });

    await expect(driver.launch({ cwd: worktree, project, prompt: 'work' })).rejects.toThrow(
      '创建 DSH 会话失败：create exploded',
    );
  });

  it('reuses the prior session when workspace ownership cannot be inspected', async () => {
    const controller = makeController({ ids: ['should-not-create'] });
    const { registry } = makeRegistry({
      resolveBySession: () => {
        throw new Error('ownership read failed');
      },
    });
    const workingDirectory = makeWorkingDirectory();
    const driver = makeDriver({ controller, workspaceRegistry: registry, workingDirectory });

    const result = await driver.launch({
      cwd: worktree,
      project,
      prompt: 'retry',
      sessionId: 'session-old',
    });

    expect(controller.calls.create).toEqual([]);
    expect(result.sessionId).toBe('session-old');
    expect(result.sessionReused).toBe(true);
  });

  it('reuses an ungrouped session as-is when the workspace cannot attach sessions', async () => {
    const controller = makeController({ ids: ['should-not-create'] });
    const { registry } = makeRegistry({ attachSession: null });
    const workingDirectory = makeWorkingDirectory();
    const driver = makeDriver({ controller, workspaceRegistry: registry, workingDirectory });

    const result = await driver.launch({
      cwd: worktree,
      project,
      prompt: 'retry',
      sessionId: 'session-old',
    });

    expect(controller.calls.create).toEqual([]);
    expect(result.sessionId).toBe('session-old');
    expect(result.sessionReused).toBe(true);
  });

  it('falls back to the prior session when forking fails and logs a warning', async () => {
    const controller = makeController({
      ids: ['should-not-create'],
      forkError: new Error('fork exploded'),
    });
    const { registry } = makeRegistry({ resolveBySession: () => ({ id: 'ws-project' }) });
    const workingDirectory = makeWorkingDirectory();
    const warnings = [];
    const driver = makeDriver({
      controller,
      workspaceRegistry: registry,
      workingDirectory,
      logger: { warn: (message) => warnings.push(message) },
    });

    const result = await driver.launch({
      cwd: worktree,
      project,
      prompt: 'rework 11',
      sessionId: 'session-old',
      reworkCount: 11,
    });

    expect(controller.calls.fork).toEqual([{ sessionId: 'session-old' }]);
    expect(controller.calls.create).toEqual([]);
    expect(controller.calls.prompt[0].sessionId).toBe('session-old');
    expect(result.sessionId).toBe('session-old');
    expect(result.sessionReused).toBe(true);
    expect(warnings.some((line) => line.includes('返工会话分叉失败'))).toBe(true);
  });

  it('cancels an unusable fork and falls back to the prior session', async () => {
    const controller = makeController({
      ids: ['should-not-create'],
      forkId: 'session-fork',
      resolveAgent: (sessionId) =>
        sessionId === 'session-fork' ? { error: { code: 'session/agent-busy' } } : { agent: { id: sessionId } },
    });
    const { registry } = makeRegistry({ resolveBySession: () => ({ id: 'ws-project' }) });
    const workingDirectory = makeWorkingDirectory();
    const driver = makeDriver({ controller, workspaceRegistry: registry, workingDirectory });

    const result = await driver.launch({
      cwd: worktree,
      project,
      prompt: 'rework 11',
      sessionId: 'session-old',
      reworkCount: 11,
    });

    expect(controller.calls.fork).toEqual([{ sessionId: 'session-old' }]);
    expect(controller.calls.cancel).toEqual([{ sessionId: 'session-fork' }]);
    expect(controller.calls.prompt[0].sessionId).toBe('session-old');
    expect(result.sessionId).toBe('session-old');
    expect(result.sessionReused).toBe(true);
  });

  it('forks the reused session after more than ten reworks and keeps it in the project workspace', async () => {
    const controller = makeController({ ids: ['should-not-create'], forkId: 'session-fork' });
    const { registry } = makeRegistry({ resolveBySession: () => ({ id: 'ws-project' }) });
    const workingDirectory = makeWorkingDirectory();
    const driver = makeDriver({ controller, workspaceRegistry: registry, workingDirectory });

    const result = await driver.launch({
      cwd: worktree,
      project,
      prompt: 'rework 11',
      sessionId: 'session-old',
      reworkCount: 11,
    });

    expect(controller.calls.fork).toEqual([{ sessionId: 'session-old' }]);
    expect(controller.calls.create).toEqual([]);
    expect(workingDirectory.set.mock.calls[0][0]).toEqual({ id: 'session-fork' });
    expect(workingDirectory.set.mock.calls[0][1]).toBe(worktree);
    expect(controller.calls.prompt[0].sessionId).toBe('session-fork');
    expect(result).toMatchObject({
      sessionId: 'session-fork',
      sessionReused: false,
      sessionForked: true,
      forkedFrom: 'session-old',
    });
  });
});
