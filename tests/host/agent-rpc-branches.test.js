import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import {
  AgentDriver,
  AgentUnavailableError,
  createAgentDriver,
  readResultFile,
  RESULT_DIR,
  RESULT_FILE,
} from '../../src/host/agent.js';
import { ReportStore } from '../../src/host/report.js';
import { createRpcHandler, createWatchHandler, parseSseFrames } from '../../src/host/rpc.js';
import { apply, StoryPilotService } from '../../index.js';
import { FakeDshCredentials, makeTempDir } from './helpers.js';

function makeController(options = {}) {
  const calls = [];
  let sessionSeq = 0;
  return {
    calls,
    async create(opts) {
      calls.push(['create', opts]);
      if (options.createError) throw options.createError;
      if (options.created) return options.created;
      return { sessionId: options.sessionId ?? `sess-${++sessionSeq}` };
    },
    async prompt(params, signal) {
      calls.push(['prompt', params]);
      if (options.prompt) return options.prompt(params, signal);
      if (options.promptError) throw options.promptError;
    },
    async wait(params, signal) {
      calls.push(['wait', params]);
      if (options.wait) return options.wait(params, signal, calls);
      if (options.onWait) return options.onWait(params, calls.filter(([name]) => name === 'wait').length);
      return { reason: 'idle' };
    },
    async resolveAgent(sessionId) {
      calls.push(['resolveAgent', sessionId]);
      if (options.resolveAgent) return options.resolveAgent(sessionId);
      return { agent: { id: 'agent-1' } };
    },
    async cancel(params) {
      calls.push(['cancel', params]);
    },
    async rename(params) {
      calls.push(['rename', params]);
      if (options.renameError) throw options.renameError;
    },
  };
}

function makeDriver(overrides = {}) {
  const reportStore = overrides.reportStore ?? new ReportStore();
  const driver = new AgentDriver({
    reportStore,
    inputRetryDelayMs: 0,
    waitTimeoutMs: 5,
    ...overrides,
  });
  return { driver, reportStore };
}

async function readRemaining(reader, { timeoutMs = 1500 } = {}) {
  const decoder = new TextDecoder();
  let text = '';
  const frames = [];
  let timer = null;
  try {
    for (;;) {
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('readRemaining timed out')), timeoutMs);
      });
      const { value, done } = await Promise.race([reader.read(), timeout]);
      clearTimeout(timer);
      timer = null;
      if (done) break;
      text += decoder.decode(value, { stream: true });
      frames.push(...parseSseFrames(text));
    }
  } finally {
    if (timer) clearTimeout(timer);
  }
  return frames;
}

async function firstFrame(reader) {
  const decoder = new TextDecoder();
  let text = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    text += decoder.decode(value, { stream: true });
    const frames = parseSseFrames(text);
    if (frames.length > 0) return frames[0];
  }
  return null;
}

describe('agent branches — defaults, helpers & abort handling', () => {
  it('covers constructor defaults, helper guards, rename/set failures and createAgentDriver', async () => {
    const driver = new AgentDriver();
    expect(driver.getSessionController()).toBeUndefined();
    expect(driver.getWorkspaceRegistry()).toBeUndefined();
    expect(driver.getWorkingDirectory()).toBeUndefined();
    const created = createAgentDriver({ waitTimeoutMs: 1 });
    expect(created).toBeInstanceOf(AgentDriver);
    expect(created.getSessionController()).toBeUndefined();
    expect(created.getWorkingDirectory()).toBeUndefined();

    const throwing = new AgentDriver({
      getSessionController: () => {
        throw new Error('ctx exploded');
      },
    });
    await expect(throwing.launch({ cwd: '/tmp/wt', prompt: 'p' })).rejects.toBeInstanceOf(AgentUnavailableError);

    const serviceThrow = new AgentDriver({
      getWorkingDirectory: () => {
        throw new Error('wd exploded');
      },
    });
    expect(await serviceThrow._service(serviceThrow.getWorkingDirectory)).toBeUndefined();

    expect(await driver._resolveAgent({}, 'sess')).toBeNull();
    expect(await driver._resolveAgent({ resolveAgent: async () => ({ agent: {} }) }, '')).toBeNull();
    expect(
      await driver._resolveAgent(
        {
          resolveAgent: async () => {
            throw new Error('resolve exploded');
          },
        },
        'sess',
      ),
    ).toBeNull();

    expect(await driver._bindWorkingDirectory({}, '/cwd', undefined)).toBe(true);
    const noSet = new AgentDriver({ getWorkingDirectory: () => ({}) });
    expect(await noSet._bindWorkingDirectory({}, '/cwd', undefined)).toBe(true);
    const setFails = new AgentDriver({
      getWorkingDirectory: () => ({
        set: async () => {
          throw new Error('set exploded');
        },
      }),
    });
    expect(await setFails._bindWorkingDirectory({}, '/cwd', undefined)).toBe(false);
    const aborted = new AbortController();
    aborted.abort();
    await expect(setFails._bindWorkingDirectory({}, '/cwd', aborted.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });

    const warns = [];
    const renameFails = new AgentDriver({ logger: { warn: (message) => warns.push(message) } });
    const renameController = {
      rename: async () => {
        throw new Error('rename exploded');
      },
    };
    expect(await renameFails._rename(renameController, 'sess', 'title')).toBe(false);
    expect(warns.some((line) => line.includes('会话标题设置失败'))).toBe(true);
    expect(await renameFails._rename(renameController, 'sess', '')).toBe(false);

    // create() without a sessionId is rejected.
    const emptyCreate = new AgentDriver();
    await expect(
      emptyCreate._resolveOrCreateSession({
        controller: { create: async () => ({}) },
        priorSessionId: null,
        cwd: '/tmp/wt',
      }),
    ).rejects.toThrow('未返回 sessionId');
  });

  it('maps prompt/wait/loop aborts and non-abort wait failures', async () => {
    // Prompt throws while the signal is aborted → AbortError.
    const promptAbort = new AbortController();
    const promptController = makeController({
      prompt: async () => {
        promptAbort.abort();
        throw new Error('prompt failed');
      },
    });
    const promptDriver = makeDriver({ getSessionController: () => promptController });
    await expect(
      promptDriver.driver.launch({ cwd: '/tmp/wt', prompt: 'p', signal: promptAbort.signal }),
    ).rejects.toMatchObject({
      name: 'AbortError',
    });

    // Wait throws without abort → wrapped error.
    const waitErrorController = makeController({
      wait: async () => {
        throw new Error('wait failed');
      },
    });
    const waitErrorDriver = makeDriver({ getSessionController: () => waitErrorController });
    await expect(waitErrorDriver.driver.launch({ cwd: '/tmp/wt', prompt: 'p' })).rejects.toThrow(
      '等待阶段会话结束失败',
    );

    // Wait throws while aborting → AbortError.
    const waitAbort = new AbortController();
    const waitAbortController = makeController({
      wait: async () => {
        waitAbort.abort();
        throw new Error('wait failed');
      },
    });
    const waitAbortDriver = makeDriver({ getSessionController: () => waitAbortController });
    await expect(
      waitAbortDriver.driver.launch({ cwd: '/tmp/wt', prompt: 'p', signal: waitAbort.signal }),
    ).rejects.toMatchObject({
      name: 'AbortError',
    });

    // onSession aborts before the wait loop starts → loop-top abort check.
    const loopAbort = new AbortController();
    const loopController = makeController();
    const loopDriver = makeDriver({ getSessionController: () => loopController });
    await expect(
      loopDriver.driver.launch({
        cwd: '/tmp/wt',
        prompt: 'p',
        signal: loopAbort.signal,
        onSession: () => loopAbort.abort(),
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(loopController.calls.some(([name]) => name === 'wait')).toBe(false);

    // Unknown wait reason breaks the loop and reports a missing report.
    const strangeController = makeController({ onWait: () => ({ reason: 'cancelled' }) });
    const strangeDriver = makeDriver({ getSessionController: () => strangeController });
    const strange = await strangeDriver.driver.launch({ cwd: '/tmp/wt', prompt: 'p' });
    expect(strange.outcome).toBe('failed');
    expect(strange.error).toContain('未回传结构化结果');
  });

  it('sleep rejects when aborted before and during input-required backoff', async () => {
    // Aborted before the timer is scheduled: onProgress aborts the signal.
    const preAbort = new AbortController();
    const preController = makeController({ onWait: () => ({ reason: 'input-required' }) });
    const preDriver = makeDriver({ getSessionController: () => preController, inputRetryDelayMs: 5000 });
    await expect(
      preDriver.driver.launch({
        cwd: '/tmp/wt',
        prompt: 'p',
        signal: preAbort.signal,
        onProgress: () => preAbort.abort(),
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });

    // Aborted while the backoff timer is pending.
    const duringAbort = new AbortController();
    const duringController = makeController({ onWait: () => ({ reason: 'input-required' }) });
    const duringDriver = makeDriver({ getSessionController: () => duringController, inputRetryDelayMs: 100 });
    const pending = duringDriver.driver.launch({ cwd: '/tmp/wt', prompt: 'p', signal: duringAbort.signal });
    const timer = setTimeout(() => duringAbort.abort(), 10);
    try {
      await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    } finally {
      clearTimeout(timer);
    }
  });

  it('rejects non-object result files, maps unknown report statuses to failed and projects working dirs', async () => {
    const cwd = await makeTempDir('fsp-agent-branch-');
    expect(await readResultFile(cwd, { readFile: async () => '[]' })).toBeNull();
    expect(await readResultFile(cwd, { readFile: async () => 'null' })).toBeNull();
    expect(
      await readResultFile(cwd, {
        readFile: async () => {
          throw new Error('read exploded');
        },
      }),
    ).toBeNull();

    await fs.mkdir(path.join(cwd, RESULT_DIR), { recursive: true });
    await fs.writeFile(
      path.join(cwd, RESULT_DIR, RESULT_FILE),
      JSON.stringify({ status: 'weird', summary: '奇怪状态', data: { a: 1 } }),
      'utf8',
    );
    const oddController = makeController({ sessionId: 'sess-odd' });
    const oddDriver = new AgentDriver({ getSessionController: () => oddController });
    const odd = await oddDriver.launch({ cwd, prompt: 'p' });
    expect(odd.outcome).toBe('failed');
    expect(odd.error).toBe('奇怪状态');

    // Bare report fields fall back to empty values.
    await fs.writeFile(path.join(cwd, RESULT_DIR, RESULT_FILE), JSON.stringify({ status: 'completed' }), 'utf8');
    const bareController = makeController({ sessionId: 'sess-bare' });
    const bareDriver = new AgentDriver({ getSessionController: () => bareController });
    const bare = await bareDriver.launch({ cwd, prompt: 'p' });
    expect(bare).toMatchObject({
      outcome: 'completed',
      summary: '',
      data: null,
      evidence: [],
      changedFiles: [],
      openQuestions: [],
    });

    // Fresh sessions project the resolved agent onto the working directory.
    const binds = [];
    const projStore = new ReportStore();
    const projController = makeController({
      sessionId: 'sess-project',
      onWait: () => {
        projStore.submit({ status: 'completed', summary: 'projected' }, { sessionId: 'sess-project' });
        return { reason: 'idle' };
      },
    });
    const projDriver = new AgentDriver({
      reportStore: projStore,
      getSessionController: () => projController,
      getWorkingDirectory: () => ({
        set: async (agent, dir) => binds.push([agent.id, dir]),
      }),
    });
    const projected = await projDriver.launch({ cwd, prompt: 'p' });
    expect(projected.outcome).toBe('completed');
    expect(binds).toEqual([['agent-1', cwd]]);

    // Projection resolution errors are swallowed.
    const failingStore = new ReportStore();
    const failingController = makeController({
      sessionId: 'sess-proj-fail',
      resolveAgent: () => {
        throw new Error('resolve exploded');
      },
      onWait: () => {
        failingStore.submit({ status: 'completed', summary: 'still works' }, { sessionId: 'sess-proj-fail' });
        return { reason: 'idle' };
      },
    });
    const failingDriver = new AgentDriver({
      reportStore: failingStore,
      getSessionController: () => failingController,
      getWorkingDirectory: () => ({ set: async () => undefined }),
    });
    const stillWorks = await failingDriver.launch({ cwd, prompt: 'p' });
    expect(stillWorks.outcome).toBe('completed');
  });

  it('survives rename failures during launch and maps CLI abort errors', async () => {
    const cwd = await makeTempDir('fsp-agent-rename-');
    const reportStore = new ReportStore();
    const controller = makeController({
      sessionId: 'sess-rename',
      renameError: new Error('rename exploded'),
      onWait: () => {
        reportStore.submit({ status: 'completed', summary: 'ok' }, { sessionId: 'sess-rename' });
        return { reason: 'idle' };
      },
    });
    const warns = [];
    const driver = new AgentDriver({
      reportStore,
      getSessionController: () => controller,
      logger: { warn: (message) => warns.push(message) },
    });
    const result = await driver.launch({ cwd, title: 't', prompt: 'p' });
    expect(result).toMatchObject({ outcome: 'completed', summary: 'ok' });
    expect(warns.some((line) => line.includes('会话标题设置失败'))).toBe(true);

    const cliAbort = new AbortController();
    const cliDriver = new AgentDriver({
      execFileImpl: async () => {
        cliAbort.abort();
        throw new Error('cli failed');
      },
      commands: { codex: { command: 'codex', args: ['exec', '{prompt}'] } },
    });
    await expect(cliDriver.launch({ agent: 'codex', cwd, prompt: 'p', signal: cliAbort.signal })).rejects.toMatchObject(
      {
        name: 'AbortError',
      },
    );
  });
});

describe('rpc branches — handler and watch edge cases', () => {
  function stubService(overrides = {}) {
    return {
      invokes: [],
      async invoke(method, args) {
        this.invokes.push([method, args]);
        if (overrides.invoke) return overrides.invoke(method, args);
        return { echo: method, args };
      },
      whenReady: async () => undefined,
      ...overrides,
    };
  }

  it('keeps serving when whenReady rejects, handles undefined values and non-Error throws', async () => {
    const errors = [];
    const service = {
      whenReady: async () => {
        throw new Error('init failed');
      },
      logger: { error: (...args) => errors.push(args) },
      async invoke(method) {
        if (method === 'getIteration') return undefined;
        throw 'plain failure';
      },
    };
    const handler = createRpcHandler(service);
    const okRes = await handler({ method: 'POST', json: async () => ({ method: 'getIteration', args: ['x'] }) });
    expect(await okRes.json()).toEqual({ ok: true, value: null });

    const badRes = await handler({ method: 'POST', json: async () => ({ method: 'getSettings', args: [] }) });
    const badBody = await badRes.json();
    expect(badBody).toEqual({ ok: false, error: { code: 'internal', message: 'Host 内部错误' } });
    expect(errors).toHaveLength(1);

    const noLogger = createRpcHandler(
      stubService({
        invoke: async () => {
          throw new Error('nope');
        },
      }),
    );
    const res = await noLogger({ method: 'POST', json: async () => ({ method: 'getSettings', args: [] }) });
    expect((await res.json()).error).toEqual({ code: 'internal', message: 'nope' });
  });

  it('serves null snapshots and snapshots without notifications, and tolerates serialization failures', async () => {
    const nullService = {
      getSnapshot: () => null,
      subscribe: () => () => undefined,
      getRev: () => 0,
    };
    const nullResponse = await createWatchHandler(nullService, { heartbeatMs: 60000 })({
      signal: new AbortController().signal,
    });
    const nullReader = nullResponse.body.getReader();
    await nullReader.cancel();

    const emptyListeners = [];
    const emptyService = {
      getSnapshot: () => ({ rev: 1, notifications: [] }),
      subscribe: (listener) => {
        emptyListeners.push(listener);
        return () => undefined;
      },
      getRev: () => 1,
    };
    const emptyResponse = await createWatchHandler(emptyService, { heartbeatMs: 60000 })({
      signal: new AbortController().signal,
    });
    const emptyReader = emptyResponse.body.getReader();
    const initial = await firstFrame(emptyReader);
    expect(initial).toMatchObject({ type: 'snapshot', rev: 1 });
    await emptyReader.cancel();

    // Circular snapshot data makes JSON serialization throw inside send(); the stream closes.
    let circular = false;
    const circularListeners = [];
    const circularService = {
      getSnapshot: () => {
        if (!circular) return { rev: 1, notifications: [] };
        const snapshot = { rev: 2, notifications: [] };
        snapshot.self = snapshot;
        return snapshot;
      },
      subscribe: (listener) => {
        circularListeners.push(listener);
        return () => undefined;
      },
      getRev: () => 1,
    };
    const circularResponse = await createWatchHandler(circularService, { heartbeatMs: 60000 })({
      signal: new AbortController().signal,
    });
    const circularReader = circularResponse.body.getReader();
    await firstFrame(circularReader);
    circular = true;
    circularListeners[0]();
    const remaining = await readRemaining(circularReader);
    expect(remaining).toEqual([]);
  });

  it('short-circuits send/subscribe after close and clears the heartbeat when aborted mid-setup', async () => {
    const handlers = [];
    const listeners = [];
    const signal = {
      aborted: false,
      addEventListener: (type, handler) => {
        if (type === 'abort') handlers.push(handler);
      },
      removeEventListener: () => undefined,
    };
    const service = {
      getSnapshot: () => ({ rev: 1, notifications: [] }),
      subscribe: (listener) => {
        listeners.push(listener);
        return () => undefined;
      },
      getRev: () => 1,
    };
    const response = await createWatchHandler(service, { heartbeatMs: 60000 })({ signal });
    const reader = response.body.getReader();
    expect(await firstFrame(reader)).toMatchObject({ type: 'snapshot' });
    signal.aborted = true;
    handlers[0](); // closes the stream
    handlers[0](); // second close hits the closed guard
    listeners[0](); // send after close hits the closed guard
    expect(await readRemaining(reader)).toEqual([]);

    // Aborting between the subscribe call and the timer setup closes without leaving a timer.
    let abortedDuringSubscribe = false;
    const midSignal = {
      aborted: false,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    };
    const midService = {
      getSnapshot: () => ({ rev: 1, notifications: [] }),
      subscribe: () => {
        midSignal.aborted = true;
        abortedDuringSubscribe = true;
        return () => undefined;
      },
      getRev: () => 1,
    };
    const midResponse = await createWatchHandler(midService, { heartbeatMs: 60000 })({ signal: midSignal });
    const midReader = midResponse.body.getReader();
    const frames = [await firstFrame(midReader), ...(await readRemaining(midReader))];
    expect(abortedDuringSubscribe).toBe(true);
    expect(frames).toHaveLength(1);
    expect(frames[0]).toMatchObject({ type: 'snapshot' });
  });

  it('closes the stream when a snapshot listener throws or a heartbeat rev lookup throws', async () => {
    const listeners = [];
    let snapshotCalls = 0;
    const throwingService = {
      getSnapshot: () => {
        snapshotCalls += 1;
        if (snapshotCalls > 1) throw new Error('snapshot exploded');
        return { rev: 1, notifications: [] };
      },
      subscribe: (listener) => {
        listeners.push(listener);
        return () => undefined;
      },
      getRev: () => 1,
    };
    const throwingResponse = await createWatchHandler(throwingService, { heartbeatMs: 60000 })({
      signal: new AbortController().signal,
    });
    const throwingReader = throwingResponse.body.getReader();
    await firstFrame(throwingReader);
    listeners[0]();
    expect(await readRemaining(throwingReader)).toEqual([]);

    const heartbeatService = {
      getSnapshot: () => ({ rev: 1, notifications: [] }),
      subscribe: () => () => undefined,
      getRev: () => {
        throw new Error('rev exploded');
      },
    };
    const heartbeatResponse = await createWatchHandler(heartbeatService, { heartbeatMs: 15 })({
      signal: new AbortController().signal,
    });
    const heartbeatReader = heartbeatResponse.body.getReader();
    expect(await firstFrame(heartbeatReader)).toMatchObject({ type: 'snapshot' });
    // The first heartbeat tick throws while reading getRev() and closes the stream.
    expect(await readRemaining(heartbeatReader)).toEqual([]);

    expect(parseSseFrames(null)).toEqual([]);
  });
});

function makeEntryCtx({ tools, inject } = {}) {
  const routes = [];
  const registeredTools = [];
  const effects = [];
  const ctx = {
    connection: {
      fetch: {
        register(route) {
          routes.push(route);
          return () => undefined;
        },
      },
    },
    credentials: new FakeDshCredentials(),
    tools: tools ?? {
      register(tool) {
        registeredTools.push(tool);
        return () => undefined;
      },
    },
    effect(callback, label) {
      const dispose = callback();
      effects.push({ label, dispose });
    },
    get() {
      return undefined;
    },
  };
  if (inject !== undefined) ctx.inject = inject;
  return { ctx, routes, registeredTools, effects };
}

describe('plugin entry branches (index.js)', () => {
  it('logs init failures and tolerates throwing tool registration and inject errors', async () => {
    const dataDir = await makeTempDir('fsp-entry-init-');
    const { ctx, routes, effects } = makeEntryCtx({
      inject(names, callback) {
        callback({
          get tools() {
            throw new Error('tools getter exploded');
          },
        });
      },
    });
    const originalInit = StoryPilotService.prototype.init;
    StoryPilotService.prototype.init = async function patchedInit() {
      throw new Error('init exploded');
    };
    let service;
    try {
      service = apply(ctx, { dataDir });
      await service.whenReady().catch(() => undefined);
    } finally {
      StoryPilotService.prototype.init = originalInit;
    }
    expect(service).toBeInstanceOf(StoryPilotService);
    expect(routes).toHaveLength(2);
    await expect(service.whenReady()).rejects.toThrow('init exploded');
    const disposeEffect = effects.find((item) => item.label.includes('dispose'));
    expect(() => disposeEffect.dispose()).not.toThrow();

    // A throwing ctx.inject is swallowed; the routes still register.
    const throwingInject = makeEntryCtx({
      inject() {
        throw new Error('inject exploded');
      },
    });
    const service2 = apply(throwingInject.ctx, { dataDir: await makeTempDir('fsp-entry-inject-') });
    expect(service2).toBeInstanceOf(StoryPilotService);
    expect(throwingInject.routes).toHaveLength(2);
    await service2.whenReady();
    service2.dispose();
  });

  it('registers tools directly from ctx.tools when ctx.inject is unavailable', async () => {
    const dataDir = await makeTempDir('fsp-entry-direct-');
    const { ctx, routes, registeredTools, effects } = makeEntryCtx({ inject: undefined });
    const service = apply(ctx, { dataDir });
    await service.whenReady();
    expect(routes).toHaveLength(2);
    expect(registeredTools.map((tool) => tool.name)).toEqual(['story_pilot_report', 'story_pilot_status']);
    expect(effects.some((item) => item.label.includes('tool'))).toBe(true);
    const disposeEffect = effects.find((item) => item.label.includes('dispose'));
    disposeEffect.dispose();
    expect(service._disposed).toBe(true);
  });

  it('sends an RPC through the registered route and survives tool registration throwing tools.register', async () => {
    const dataDir = await makeTempDir('fsp-entry-rpc-');
    const effectDisposeCalls = [];
    const routes = [];
    const effects = [];
    const ctx = {
      connection: {
        fetch: {
          register(route) {
            routes.push(route);
            return () => undefined;
          },
        },
      },
      credentials: new FakeDshCredentials(),
      tools: {
        register() {
          effectDisposeCalls.push('register');
          throw new Error('tool name conflict');
        },
      },
      effect(callback, label) {
        const dispose = callback();
        effects.push({ label, dispose });
      },
      get() {
        return undefined;
      },
    };
    const service = apply(ctx, { dataDir });
    await service.whenReady();
    expect(service).toBeInstanceOf(StoryPilotService);
    const rpcRoute = routes.find((route) => route.path.endsWith('/rpc'));
    const response = await rpcRoute.fetch({ method: 'POST', json: async () => ({ method: 'getSettings', args: [] }) });
    const body = await response.json();
    expect(body.ok).toBe(true);
    expect(body.value.connectors).toHaveLength(5);
    expect(effectDisposeCalls).toEqual(['register', 'register']);
    const disposeEffect = effects.find((item) => item.label.includes('dispose'));
    disposeEffect.dispose();
  });
});
