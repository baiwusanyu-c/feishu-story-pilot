import { describe, it, expect } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ReportStore, buildStoryPilotReportTool, buildStoryPilotStatusTool } from '../../src/host/report.js';
import { registerStoryPilotTools } from '../../src/host/tools.js';

describe('ReportStore', () => {
  it('validates and records structured reports keyed by session', () => {
    const store = new ReportStore();
    expect(() => store.submit(null)).toThrow('参数必须是对象');
    expect(() => store.submit({})).toThrow('status 只能是');
    expect(() => store.submit({ status: 'weird' })).toThrow('status 只能是');
    const report = store.submit(
      {
        status: 'completed',
        summary: 'done',
        data: { tasks: [1, 2] },
        changedFiles: ['a.ts', ' ', 3],
        evidence: ['test ok'],
        openQuestions: [{ id: 'q' }],
        behaviorChanged: true,
        affectedTaskIds: ['T-01'],
        artifacts: { link: 'x' },
        session_id: 'sess-1',
      },
      {},
    );
    expect(report).toMatchObject({
      sessionId: 'sess-1',
      status: 'completed',
      summary: 'done',
      data: { tasks: [1, 2] },
      changedFiles: ['a.ts'],
      evidence: ['test ok'],
      behaviorChanged: true,
      affectedTaskIds: ['T-01'],
    });
    expect(store.get('sess-1')).toEqual(report);
    expect(store.latest()).toEqual(report);
    expect(store.take('sess-1')).toEqual(report);
    expect(store.get('sess-1')).toBeNull();
    // Context provides the session when args do not.
    const second = store.submit(
      { status: 'blocked', reason: 'need info', sessionId: 'sess-2' },
      { sessionId: 'ctx-session' },
    );
    expect(second.sessionId).toBe('sess-2');
    const third = store.submit({ status: 'failed', reason: 'x' }, { sessionId: 'ctx-session' });
    expect(third.sessionId).toBe('ctx-session');
    expect(third.error).toBeUndefined();
    store.clearAll();
    expect(store.get('ctx-session')).toBeNull();
  });

  it('keeps only the last 200 reports in history', () => {
    const store = new ReportStore();
    for (let i = 0; i < 205; i += 1) store.submit({ status: 'completed', summary: `r${i}` }, { sessionId: `s${i}` });
    expect(store.history.length).toBe(200);
    expect(store.history[0].summary).toBe('r5');
    expect(store.latest().summary).toBe('r204');
  });

  it('persists unconsumed reports so a restarted Host can still take them', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'fsp-report-store-'));
    const filePath = path.join(dir, 'reports.json');
    const first = new ReportStore({ filePath });
    first.submit(
      { status: 'completed', summary: 'survived restart', data: { tasks: [{ taskId: 'T-01' }] } },
      { sessionId: 'sess-persisted' },
    );
    await first.flush();
    expect(JSON.parse(await fs.readFile(filePath, 'utf8')).bySession['sess-persisted'].summary).toBe(
      'survived restart',
    );
    const second = new ReportStore({ filePath });
    await second.load();
    expect(second.take('sess-persisted')).toMatchObject({ status: 'completed', summary: 'survived restart' });
    await second.flush();
    const third = new ReportStore({ filePath });
    await third.load();
    expect(third.take('sess-persisted')).toBeNull();
    await fs.rm(dir, { recursive: true, force: true });
  });
});

describe('story_pilot_report tool', () => {
  it('exposes the schema and records reports from execute()', async () => {
    const store = new ReportStore();
    const tool = buildStoryPilotReportTool({ reportStore: store });
    expect(tool.name).toBe('story_pilot_report');
    expect(tool.parameters.required).toEqual(['status']);
    expect(tool.parameters.properties).toHaveProperty('data');
    expect(tool.isConcurrencySafe()).toBe(true);
    const rendered = tool.output.render({}, { ok: true });
    expect(rendered[0].text).toContain('"ok":true');
    const result = await tool.execute(
      { status: 'completed', summary: 'x', data: { tasks: [] }, session_id: 's-9' },
      { sessionId: 's-9' },
    );
    expect(result.ok).toBe(true);
    expect(result.status).toBe('completed');
    expect(store.get('s-9').summary).toBe('x');
    await expect(tool.execute({ status: 'bogus' }, { sessionId: 's-10' })).rejects.toThrow('status 只能是');
    // A default store works when none is injected.
    const fallbackTool = buildStoryPilotReportTool();
    expect((await fallbackTool.execute({ status: 'completed' })).ok).toBe(true);
  });

  it('keys the report by the executing DSH session when session_id is not passed', async () => {
    const store = new ReportStore();
    const tool = buildStoryPilotReportTool({ reportStore: store });
    // DSH tool execution exposes the Agent, not a sessionId: `agent.session.id` is the key the
    // AgentDriver later reads with reportStore.take(sessionId).
    const result = await tool.execute(
      { status: 'completed', summary: 'clarify done', data: { tasks: [{ taskId: 'T-01' }] } },
      { agent: { session: { id: 'session-real-1' } } },
    );
    expect(result.ok).toBe(true);
    expect(store.take('session-real-1')).toMatchObject({
      sessionId: 'session-real-1',
      status: 'completed',
      summary: 'clarify done',
    });
    // Minimal Agent stubs only carry the session id directly.
    await tool.execute({ status: 'completed', summary: 'fallback id' }, { agent: { id: 'session-real-2' } });
    expect(store.take('session-real-2')?.summary).toBe('fallback id');
  });

  it('flushes a persisted report before execute() resolves', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'fsp-report-tool-'));
    const filePath = path.join(dir, 'reports.json');
    const store = new ReportStore({ filePath });
    const tool = buildStoryPilotReportTool({ reportStore: store });
    await tool.execute({ status: 'completed', summary: 'durable' }, { agent: { session: { id: 'sess-durable' } } });
    const onDisk = JSON.parse(await fs.readFile(filePath, 'utf8'));
    expect(onDisk.bySession['sess-durable'].summary).toBe('durable');
    await fs.rm(dir, { recursive: true, force: true });
  });
});

describe('story_pilot_status tool', () => {
  it('delegates to the service or reports it unavailable', async () => {
    const tool = buildStoryPilotStatusTool({
      service: {
        storyPilotStatus: async (args) => ({ ok: true, args }),
      },
    });
    expect(tool.name).toBe('story_pilot_status');
    expect(tool.isConcurrencySafe()).toBe(true);
    expect(tool.output.render({}, { ok: true })[0].text).toContain('ok');
    expect(await tool.execute({ work_item_id: '1' })).toEqual({ ok: true, args: { work_item_id: '1' } });
    const missing = buildStoryPilotStatusTool({});
    expect(await missing.execute({})).toEqual({ ok: false, error: 'StoryPilotService 不可用' });
  });
});

describe('registerStoryPilotTools', () => {
  it('registers both tools and disposes them through the scope effect', () => {
    const registered = [];
    const effects = [];
    const scope = {
      tools: {
        register(tool) {
          registered.push(tool.name);
          return () => undefined;
        },
      },
      effect(cb, label) {
        effects.push([cb, label]);
      },
    };
    const result = registerStoryPilotTools(scope, {
      reportStore: new ReportStore(),
      storyPilotStatus: async () => ({ ok: true }),
    });
    expect(result.registered).toEqual(['story_pilot_report', 'story_pilot_status']);
    expect(effects).toHaveLength(2);
    // Disposer runs without throwing.
    expect(() => effects[0][0]()()).not.toThrow();
  });

  it('is a no-op without a tools service and tolerates registration failures', () => {
    expect(registerStoryPilotTools({}, { reportStore: new ReportStore() })).toEqual({ registered: [] });
    expect(registerStoryPilotTools(null, {})).toEqual({ registered: [] });
    const warnings = [];
    const scope = {
      get: (name) =>
        name === 'tools'
          ? {
              register: () => {
                throw new Error('conflict');
              },
            }
          : undefined,
      effect() {},
      tools: undefined,
    };
    expect(registerStoryPilotTools(scope, { reportStore: new ReportStore() })).toEqual({ registered: [] });
    void warnings;
  });
});
