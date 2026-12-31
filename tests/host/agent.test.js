import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import {
  AgentDriver,
  AgentUnavailableError,
  probeAgents,
  readResultFile,
  resultFilePath,
  RESULT_DIR,
  RESULT_FILE,
} from '../../src/host/agent.js';
import { ReportStore } from '../../src/host/report.js';
import { makeTempDir } from './helpers.js';

function makeController(options = {}) {
  const calls = [];
  let sessionSeq = 0;
  return {
    calls,
    async create(opts) {
      calls.push(['create', opts]);
      if (options.createError) throw options.createError;
      return { sessionId: options.sessionId ?? `sess-${++sessionSeq}` };
    },
    async prompt(params) {
      calls.push(['prompt', params]);
      if (options.promptError) throw options.promptError;
    },
    async wait(params) {
      calls.push(['wait', params]);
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

describe('AgentDriver — DSH sessions', () => {
  it('creates a session, prompts it, waits for idle and returns the structured report', async () => {
    const reportStore = new ReportStore();
    const controller = makeController({
      sessionId: 'sess-1',
      onWait: () => {
        reportStore.submit(
          { status: 'completed', summary: 'done', data: { n: 1 }, evidence: ['e'] },
          { sessionId: 'sess-1' },
        );
        return { reason: 'idle' };
      },
    });
    const { driver } = makeDriver({ getSessionController: () => controller, reportStore });
    const sessions = [];
    const progress = [];
    const result = await driver.launch({
      cwd: '/tmp/worktree',
      title: '[712374811] story · clarify',
      prompt: 'do the thing',
      onSession: (id) => sessions.push(id),
      onProgress: (info) => progress.push(info.reason),
    });
    expect(result).toMatchObject({
      sessionId: 'sess-1',
      outcome: 'completed',
      summary: 'done',
      data: { n: 1 },
      sessionCreated: true,
      sessionReused: false,
    });
    expect(result.evidence).toEqual(['e']);
    expect(sessions).toEqual(['sess-1']);
    expect(progress).toEqual(['idle']);
    expect(controller.calls.map(([name]) => name)).toEqual(['create', 'rename', 'prompt', 'wait']);
    const promptCall = controller.calls.find(([name]) => name === 'prompt')[1];
    expect(promptCall.content[0].text).toBe('do the thing');
    expect(promptCall.mode).toBe('queue');
    expect(promptCall.sessionId).toBe('sess-1');
    // The report was consumed.
    expect(reportStore.get('sess-1')).toBeNull();
  });

  it('emits live progress (steps, cursor, elapsed) on a short wait window while someone watches', async () => {
    const controller = makeController({
      sessionId: 'sess-progress',
      onWait: (_params, call) => {
        if (call === 1) {
          return {
            reason: 'timeout',
            state: { cursor: 4 },
            output: {
              records: [
                { type: 'event', event: { seq: 3 } },
                { type: 'event', event: { seq: 2 } },
              ],
            },
          };
        }
        return {
          reason: 'idle',
          state: { cursor: 7 },
          output: {
            records: [
              { type: 'event', event: { seq: 6 } },
              { type: 'event', event: { seq: 3 } },
              { type: 'event', event: { seq: 2 } },
            ],
          },
        };
      },
    });
    const { driver } = makeDriver({
      getSessionController: () => controller,
      waitTimeoutMs: 10_000,
      progressIntervalMs: 1_234,
    });
    const progress = [];
    const result = await driver.launch({
      cwd: '/tmp/wt',
      prompt: 'p',
      onProgress: (info) => progress.push(info),
    });
    expect(result.outcome).toBe('failed');
    expect(progress).toHaveLength(2);
    expect(progress[0]).toMatchObject({ reason: 'timeout', cursor: 4, steps: 2 });
    expect(progress[1]).toMatchObject({ reason: 'idle', cursor: 7, steps: 3 });
    expect(progress[1].elapsedMs).toBeGreaterThanOrEqual(0);
    expect(controller.calls.find(([name]) => name === 'wait')[1].timeoutMs).toBe(1_234);

    const unwatched = makeController({ sessionId: 'sess-unwatched' });
    const { driver: quietDriver } = makeDriver({
      getSessionController: () => unwatched,
      waitTimeoutMs: 10_000,
    });
    await quietDriver.launch({ cwd: '/tmp/wt', prompt: 'p' });
    expect(unwatched.calls.find(([name]) => name === 'wait')[1].timeoutMs).toBe(10_000);
  });

  it('attaches to an existing session without prompting and consumes its report', async () => {
    const reportStore = new ReportStore();
    reportStore.submit(
      { status: 'completed', summary: 'resumed clarify', data: { tasks: [{ taskId: 'T-01' }] } },
      { sessionId: 'sess-attach' },
    );
    const controller = makeController({ onWait: () => ({ reason: 'idle', state: { cursor: 3 } }) });
    const { driver } = makeDriver({ getSessionController: () => controller, reportStore });
    const progress = [];
    const attached = await driver.attach({
      sessionId: 'sess-attach',
      cwd: '/tmp/wt',
      onProgress: (info) => progress.push(info),
    });
    expect(attached).toMatchObject({
      sessionId: 'sess-attach',
      outcome: 'completed',
      summary: 'resumed clarify',
      data: { tasks: [{ taskId: 'T-01' }] },
      sessionReused: true,
      sessionCreated: false,
    });
    expect(controller.calls.map(([name]) => name)).toEqual(['resolveAgent', 'wait']);
    expect(controller.calls.some(([name]) => name === 'prompt')).toBe(false);
    expect(progress).toEqual([expect.objectContaining({ reason: 'idle', cursor: 3, steps: 0 })]);
    expect(reportStore.get('sess-attach')).toBeNull();
  });

  it('returns null from attach when the session cannot be resolved', async () => {
    const controller = makeController({ resolveAgent: () => ({}) });
    const { driver } = makeDriver({ getSessionController: () => controller });
    expect(await driver.attach({ sessionId: 'missing', cwd: '/tmp/wt' })).toBeNull();
    expect(controller.calls).toEqual([['resolveAgent', 'missing']]);
  });

  it('attaches only when the session is in the project workspace and binds the worktree', async () => {
    const reportStore = new ReportStore();
    reportStore.submit({ status: 'completed', summary: 'task resumed' }, { sessionId: 'sess-task' });
    const controller = makeController({ onWait: () => ({ reason: 'idle' }) });
    const binds = [];
    const workspace = { id: 'ws-1', attachSession: async () => undefined };
    const registry = {
      resolveByPath: async () => workspace,
      create: async () => workspace,
      resolveBySession: async () => workspace,
    };
    const { driver } = makeDriver({
      getSessionController: () => controller,
      reportStore,
      getWorkspaceRegistry: () => registry,
      getWorkingDirectory: () => ({ set: async (agent, cwd) => binds.push([agent.id, cwd]) }),
    });
    const attached = await driver.attach({
      sessionId: 'sess-task',
      cwd: '/tmp/wt-task',
      project: { path: '/tmp/project', title: 'demo' },
    });
    expect(attached?.summary).toBe('task resumed');
    expect(binds).toEqual([['agent-1', '/tmp/wt-task']]);
  });

  it('reuses a prior session when it resolves and can be bound to the worktree', async () => {
    const reportStore = new ReportStore();
    const controller = makeController({
      onWait: () => {
        reportStore.submit({ status: 'completed', summary: 'reused' }, { sessionId: 'sess-old' });
        return { reason: 'idle' };
      },
      resolveAgent: () => ({ agent: { id: 'a' } }),
    });
    const binds = [];
    const { driver } = makeDriver({
      getSessionController: () => controller,
      reportStore,
      sessionId: 'sess-old',
      getWorkingDirectory: () => ({ set: async (agent, cwd) => binds.push([agent.id, cwd]) }),
    });
    const result = await driver.launch({ cwd: '/tmp/wt', title: 't', prompt: 'p', sessionId: 'sess-old' });
    expect(result).toMatchObject({
      sessionId: 'sess-old',
      outcome: 'completed',
      sessionReused: true,
      sessionCreated: false,
    });
    expect(controller.calls.some(([name]) => name === 'create')).toBe(false);
    expect(binds).toEqual([['a', '/tmp/wt']]);
  });

  it('creates a fresh session when the prior session cannot be resolved', async () => {
    const controller = makeController({
      sessionId: 'sess-new',
      resolveAgent: () => ({}),
    });
    const { driver } = makeDriver({
      getSessionController: () => controller,
      getWorkingDirectory: () => ({ set: async () => undefined }),
    });
    const result = await driver.launch({ cwd: '/tmp/wt', prompt: 'p', sessionId: 'sess-old' });
    // No report was produced.
    expect(result.outcome).toBe('failed');
    expect(result.error).toContain('未回传结构化结果');
    expect(result.sessionCreated).toBe(true);
    expect(result.sessionReused).toBe(false);
    expect(controller.calls.some(([name, opts]) => name === 'create' && opts.cwd === '/tmp/wt')).toBe(true);
  });

  it('loops while waiting for input, then settles on idle; too many input-required polls end blocked', async () => {
    let waitCalls = 0;
    const controller = makeController({
      onWait: () => {
        waitCalls += 1;
        if (waitCalls === 1) return { reason: 'timeout' };
        if (waitCalls === 2) return { reason: 'input-required' };
        return { reason: 'idle' };
      },
    });
    const { driver } = makeDriver({ getSessionController: () => controller, maxInputRounds: 3 });
    const result = await driver.launch({ cwd: '/tmp/wt', prompt: 'p' });
    expect(waitCalls).toBe(3);
    expect(result.outcome).toBe('failed'); // idle but no report

    let blockedWait = 0;
    const blockedController = makeController({
      sessionId: 'sess-blocked',
      onWait: () => {
        blockedWait += 1;
        return { reason: 'input-required' };
      },
    });
    const { driver: blockedDriver } = makeDriver({ getSessionController: () => blockedController, maxInputRounds: 2 });
    const blocked = await blockedDriver.launch({ cwd: '/tmp/wt', prompt: 'p' });
    expect(blockedWait).toBe(3); // initial + 2 retries → then blocked
    expect(blocked.outcome).toBe('blocked');
    expect(blocked.error).toContain('等待人工输入');
  });

  it('throws AgentUnavailableError without a session controller and surfaces prompt errors', async () => {
    const { driver } = makeDriver({ getSessionController: () => undefined });
    await expect(driver.launch({ cwd: '/tmp/wt', prompt: 'p' })).rejects.toBeInstanceOf(AgentUnavailableError);
    const controller = makeController({ promptError: new Error('prompt rejected') });
    const { driver: failing } = makeDriver({ getSessionController: () => controller });
    await expect(failing.launch({ cwd: '/tmp/wt', prompt: 'p' })).rejects.toThrow('提交阶段提示词失败');
    // Missing cwd.
    await expect(failing.launch({ prompt: 'p' })).rejects.toBeInstanceOf(AgentUnavailableError);
    // Abort before start.
    const aborted = new AbortController();
    aborted.abort();
    await expect(failing.launch({ cwd: '/tmp/wt', prompt: 'p', signal: aborted.signal })).rejects.toMatchObject({
      name: 'AbortError',
    });
  });

  it('falls back to .story-pilot/result.json when no tool report was submitted', async () => {
    const cwd = await makeTempDir('fsp-agent-');
    await fs.mkdir(path.join(cwd, RESULT_DIR), { recursive: true });
    await fs.writeFile(
      path.join(cwd, RESULT_DIR, RESULT_FILE),
      JSON.stringify({ status: 'completed', summary: 'from file', data: { x: 1 } }),
      'utf8',
    );
    const controller = makeController({ sessionId: 'sess-file' });
    const { driver } = makeDriver({ getSessionController: () => controller });
    const result = await driver.launch({ cwd, prompt: 'p' });
    expect(result).toMatchObject({ outcome: 'completed', summary: 'from file', data: { x: 1 } });
    expect(resultFilePath(cwd)).toBe(path.join(cwd, '.story-pilot', 'result.json'));
    // Missing / invalid result files return null.
    expect(await readResultFile(path.join(cwd, 'nope'))).toBeNull();
    await fs.writeFile(path.join(cwd, RESULT_DIR, RESULT_FILE), 'not json', 'utf8');
    expect(await readResultFile(cwd)).toBeNull();
  });

  it('cancels a running session and tolerates failures', async () => {
    const controller = makeController();
    const { driver } = makeDriver({ getSessionController: () => controller });
    expect(await driver.cancel({ sessionId: 'sess-1' })).toBe(true);
    expect(await driver.cancel({})).toBe(false);
    const { driver: none } = makeDriver({ getSessionController: () => undefined });
    expect(await none.cancel({ sessionId: 'x' })).toBe(false);
  });
});

describe('AgentDriver — CLI agents', () => {
  it('runs the claude command with the prompt and reads the result file', async () => {
    const cwd = await makeTempDir('fsp-cli-');
    const calls = [];
    const execFileImpl = async (file, args, options) => {
      calls.push([file, args, options.cwd]);
      await fs.mkdir(path.join(cwd, RESULT_DIR), { recursive: true });
      await fs.writeFile(
        path.join(cwd, RESULT_DIR, RESULT_FILE),
        JSON.stringify({ status: 'completed', summary: 'cli done', data: { ok: 1 } }),
        'utf8',
      );
      return { stdout: '', stderr: '' };
    };
    const { driver } = makeDriver({
      execFileImpl,
      commands: { claude: { command: 'claude', args: ['-p', '{prompt}', '--permission-mode', 'acceptEdits'] } },
    });
    const sessions = [];
    const result = await driver.launch({
      agent: 'claude',
      cwd,
      prompt: 'hello world',
      onSession: (id) => sessions.push(id),
    });
    expect(result).toMatchObject({ outcome: 'completed', summary: 'cli done', data: { ok: 1 }, sessionCreated: true });
    expect(calls[0]).toEqual(['claude', ['-p', 'hello world', '--permission-mode', 'acceptEdits'], cwd]);
    expect(sessions[0]).toMatch(/^cli-claude-/);
  });

  it('feeds the codex prompt through stdin so npm .cmd shims can start it', async () => {
    const cwd = await makeTempDir('fsp-cli-codex-stdin-');
    const calls = [];
    const execFileImpl = async (file, args, options) => {
      calls.push({ file, args, options });
      await fs.mkdir(path.join(cwd, RESULT_DIR), { recursive: true });
      await fs.writeFile(
        path.join(cwd, RESULT_DIR, RESULT_FILE),
        JSON.stringify({ status: 'completed', summary: 'stdin ok' }),
        'utf8',
      );
      return { stdout: '', stderr: '' };
    };
    const { driver } = makeDriver({
      execFileImpl,
      commands: { codex: { command: 'codex', args: ['exec', '{prompt}'] } },
    });
    const prompt = 'line1\n"quoted" & 100%';
    const result = await driver.launch({ agent: 'codex', cwd, prompt });
    expect(result).toMatchObject({ outcome: 'completed', summary: 'stdin ok' });
    expect(calls[0].file).toBe('codex');
    expect(calls[0].args).toEqual(['exec', '-']);
    expect(calls[0].options.input).toBe(prompt);
  });

  it('retries a Windows .cmd shim through cmd.exe when direct spawn fails', async () => {
    const cwd = await makeTempDir('fsp-cli-win-shim-');
    const calls = [];
    const execFileImpl = async (file, args, options) => {
      calls.push({ file, args, options });
      if (file === 'codex') {
        const error = new Error('spawn codex ENOENT');
        error.code = 'ENOENT';
        throw error;
      }
      await fs.mkdir(path.join(cwd, RESULT_DIR), { recursive: true });
      await fs.writeFile(
        path.join(cwd, RESULT_DIR, RESULT_FILE),
        JSON.stringify({ status: 'completed', summary: 'shim ok' }),
        'utf8',
      );
      return { stdout: '', stderr: '' };
    };
    const { driver } = makeDriver({
      execFileImpl,
      platform: 'win32',
      commands: { codex: { command: 'codex', args: ['exec', '{prompt}'] } },
    });
    const result = await driver.launch({ agent: 'codex', cwd, prompt: 'hello' });
    expect(result).toMatchObject({ outcome: 'completed', summary: 'shim ok' });
    expect(calls).toHaveLength(2);
    expect(calls[1].file.toLowerCase()).toMatch(/cmd\.exe$/);
    expect(calls[1].args.slice(0, 3)).toEqual(['/d', '/s', '/c']);
    expect(calls[1].args[3]).toContain('codex exec -');
    expect(calls[1].options.input).toBe('hello');
  });

  it('runs codex through a real Windows .cmd shim with the prompt on stdin', async () => {
    if (process.platform !== 'win32') return;
    const cwd = await makeTempDir('fsp-cli-real-shim-');
    const bin = await makeTempDir('fsp-cli-shim-bin-');
    const shim = path.join(bin, 'fakecodex.cmd');
    const script = path.join(bin, 'shim.mjs');
    await fs.writeFile(
      script,
      [
        "import fs from 'node:fs';",
        "import path from 'node:path';",
        'const chunks = [];',
        'for await (const chunk of process.stdin) chunks.push(chunk);',
        "fs.writeFileSync(path.join(process.cwd(), 'prompt.txt'), Buffer.concat(chunks).toString('utf8'));",
        "fs.mkdirSync(path.join(process.cwd(), '.story-pilot'), { recursive: true });",
        "fs.writeFileSync(path.join(process.cwd(), '.story-pilot', 'result.json'), JSON.stringify({ status: 'completed', summary: 'real shim ok' }));",
      ].join('\n'),
      'utf8',
    );
    await fs.writeFile(shim, `@echo off\r\nnode "${script}" %*\r\n`, 'utf8');
    const { driver } = makeDriver({ commands: { codex: { command: shim, args: ['exec', '{prompt}'] } } });
    const prompt = 'line one\n"quoted" & 100%\n中文提示';
    const result = await driver.launch({ agent: 'codex', cwd, prompt });
    expect(result).toMatchObject({ outcome: 'completed', summary: 'real shim ok' });
    expect(await fs.readFile(path.join(cwd, 'prompt.txt'), 'utf8')).toBe(prompt);
  });

  it('reports CLI failures, prefers a written result file, and validates agent/command support', async () => {
    const cwd = await makeTempDir('fsp-cli-fail-');
    const { driver } = makeDriver({
      execFileImpl: async () => {
        const error = new Error('failed');
        error.stderr = 'Authorization: Bearer abcdefghijklmnop';
        throw error;
      },
      commands: { codex: { command: 'codex', args: ['exec', '{prompt}'] } },
    });
    const failed = await driver.launch({ agent: 'codex', cwd, prompt: 'p' });
    expect(failed.outcome).toBe('failed');
    expect(failed.error).toContain('Authorization: ***');
    expect(failed.error).not.toContain('abcdefghijklmnop');

    // A result file written despite a non-zero exit is still accepted.
    const { driver: writingDriver } = makeDriver({
      execFileImpl: async () => {
        await fs.mkdir(path.join(cwd, RESULT_DIR), { recursive: true });
        await fs.writeFile(
          path.join(cwd, RESULT_DIR, RESULT_FILE),
          JSON.stringify({ status: 'completed', summary: 'saved' }),
          'utf8',
        );
        const error = new Error('exit 1');
        error.stderr = 'process failed after writing result';
        throw error;
      },
      commands: { codex: { command: 'codex', args: ['exec', '{prompt}'] } },
    });
    const recovered = await writingDriver.launch({ agent: 'codex', cwd, prompt: 'p', sessionId: 'prior' });
    expect(recovered).toMatchObject({
      outcome: 'completed',
      summary: 'saved',
      sessionId: 'prior',
      sessionReused: true,
    });

    await expect(driver.launch({ agent: 'bogus', cwd, prompt: 'p' })).rejects.toBeInstanceOf(AgentUnavailableError);
    const { driver: noCommand } = makeDriver({ execFileImpl: async () => ({}) });
    await expect(noCommand.launch({ agent: 'codex', cwd, prompt: 'p' })).rejects.toBeInstanceOf(AgentUnavailableError);
    // A completed CLI run without a result file reports missing evidence.
    const { driver: empty } = makeDriver({ execFileImpl: async () => ({ stdout: 'ok' }) });
    const noResult = await empty.launch({ agent: 'claude', cwd, prompt: 'p' });
    expect(noResult.outcome).toBe('failed');
    expect(noResult.error).toContain('result.json');
  });
});

describe('probeAgents', () => {
  it('reports versions, falls back to the DSH session service, and tolerates missing CLIs', async () => {
    const execFileImpl = async (file) => {
      if (file === 'codex') return { stdout: 'codex 0.9.2\n', stderr: '' };
      if (file === 'claude') return { stdout: '', stderr: '' };
      throw new Error('not found');
    };
    const agents = await probeAgents({ hasSessionController: true, execFileImpl });
    const codex = agents.find((agent) => agent.kind === 'codex');
    const claude = agents.find((agent) => agent.kind === 'claude');
    const dsh = agents.find((agent) => agent.kind === 'dsh');
    expect(codex).toMatchObject({ available: true, version: '0.9.2' });
    expect(claude).toMatchObject({ available: true, version: null });
    expect(dsh).toMatchObject({ available: true });
    expect(dsh.detail).toContain('DSH 会话服务可用');
    const offline = await probeAgents({
      hasSessionController: false,
      execFileImpl: async () => {
        throw new Error('missing');
      },
    });
    expect(offline.every((agent) => agent.available === false)).toBe(true);
  });

  it('detects an npm-installed .cmd shim on Windows', async () => {
    if (process.platform !== 'win32') return;
    const dir = await makeTempDir('fsp-codex-shim-');
    await fs.writeFile(path.join(dir, 'codex.cmd'), '@echo off\r\necho codex-cli 0.174.0\r\n', 'utf8');
    const originalPath = process.env.PATH ?? '';
    const systemRoot = process.env.SystemRoot ?? 'C:\\Windows';
    process.env.PATH = [dir, path.join(systemRoot, 'System32'), systemRoot].join(path.delimiter);
    try {
      const agents = await probeAgents({ hasSessionController: false });
      const codex = agents.find((agent) => agent.kind === 'codex');
      expect(codex).toMatchObject({ available: true, version: '0.174.0' });
    } finally {
      process.env.PATH = originalPath;
    }
  });
});
