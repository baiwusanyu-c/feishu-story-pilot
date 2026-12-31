import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHttpStoryPilotApi, parseSseChunk, readSnapshotOnce } from '@/api';
import { StoryPilotApiError, type Snapshot, type SnapshotFrame, type StoryPilotApi } from '@/types';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/* ------------------------------------------------------------------ helpers */

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

function brokenJsonResponse(status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => {
      throw new Error('not json');
    },
  } as unknown as Response;
}

interface RecordedCall {
  url: string;
  init: RequestInit;
}

function makeFetch(handler: (url: string, init: RequestInit, index: number) => Response | Promise<Response>) {
  const calls: RecordedCall[] = [];
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const call = { url, init: init ?? {} };
    calls.push(call);
    return handler(url, call.init, calls.length - 1);
  }) as unknown as typeof fetch;
  return { impl, calls };
}

function streamOf(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
}

function streamResponse(chunks: string[]): Response {
  return { ok: true, status: 200, body: streamOf(chunks) } as unknown as Response;
}

function frameLine(frame: SnapshotFrame): string {
  return `data: ${JSON.stringify(frame)}\n\n`;
}

/* ------------------------------------------------------------------ parseSseChunk */

describe('parseSseChunk', () => {
  it('parses a single complete event and leaves nothing behind', () => {
    const received: string[] = [];
    const rest = parseSseChunk('data: {"a":1}\n\n', (payload) => received.push(payload));
    expect(received).toEqual(['{"a":1}']);
    expect(rest).toBe('');
  });

  it('parses multiple events and returns the trailing partial buffer', () => {
    const received: string[] = [];
    const rest = parseSseChunk('data: one\n\ndata: two\n\ndata: par', (payload) => received.push(payload));
    expect(received).toEqual(['one', 'two']);
    expect(rest).toBe('data: par');
  });

  it('normalizes CRLF line endings', () => {
    const received: string[] = [];
    const rest = parseSseChunk('data: a\r\n\r\ndata: b\r\n\r\ndata: c\r\n', (payload) => received.push(payload));
    expect(received).toEqual(['a', 'b']);
    expect(rest).toBe('data: c\n');
  });

  it('joins multiple data lines inside one event with newlines', () => {
    const received: string[] = [];
    parseSseChunk('event: snapshot\ndata: line1\ndata: line2\n\n', (payload) => received.push(payload));
    expect(received).toEqual(['line1\nline2']);
  });

  it('strips an optional leading space after the colon and trims further indentation', () => {
    const received: string[] = [];
    parseSseChunk('data:{"compact":true}\n\ndata:    spaced\n\n', (payload) => received.push(payload));
    expect(received).toEqual(['{"compact":true}', 'spaced']);
  });

  it('ignores comments, event-only blocks and blocks without data', () => {
    const received: string[] = [];
    const rest = parseSseChunk(': keep-alive\n\nevent: ping\n\n\ndata\n\n', (payload) => received.push(payload));
    expect(received).toEqual([]);
    expect(rest).toBe('');
  });

  it('handles empty input and incomplete events', () => {
    const received: string[] = [];
    expect(parseSseChunk('', (payload) => received.push(payload))).toBe('');
    expect(parseSseChunk('data: only-partial', (payload) => received.push(payload))).toBe('data: only-partial');
    expect(received).toEqual([]);
  });

  it('ignores non-data field lines inside an event', () => {
    const received: string[] = [];
    parseSseChunk('id: 7\nretry: 1000\ndata: payload\n\n', (payload) => received.push(payload));
    expect(received).toEqual(['payload']);
  });
});

/* ------------------------------------------------------------------ RPC transport */

describe('createHttpStoryPilotApi rpc calls', () => {
  it('posts method and args as JSON to /rpc and returns the value', async () => {
    const probe = { path: 'D:/repo', title: 'repo' };
    const { impl, calls } = makeFetch(() => jsonResponse({ ok: true, value: probe }));
    const api = createHttpStoryPilotApi({ fetchImpl: impl });
    await expect(api.probeProject('D:/repo')).resolves.toBe(probe);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('/api/feishu-story-pilot/rpc');
    expect(calls[0].init.method).toBe('POST');
    expect(calls[0].init.credentials).toBe('same-origin');
    expect(calls[0].init.headers).toEqual({
      'content-type': 'application/json',
      accept: 'application/json',
    });
    expect(JSON.parse(calls[0].init.body as string)).toEqual({
      method: 'probeProject',
      args: ['D:/repo'],
    });
  });

  it('uses a custom base path and strips one trailing slash', async () => {
    const { impl, calls } = makeFetch(() => jsonResponse({ ok: true, value: null }));
    const api = createHttpStoryPilotApi({ basePath: '/custom/base/', fetchImpl: impl });
    await api.getSettings();
    expect(calls[0].url).toBe('/custom/base/rpc');

    const { impl: impl2, calls: calls2 } = makeFetch(() => jsonResponse({ ok: true, value: null }));
    const api2 = createHttpStoryPilotApi({ basePath: '/root', fetchImpl: impl2 });
    await api2.getSettings();
    expect(calls2[0].url).toBe('/root/rpc');
  });

  it('falls back to the global fetch when no fetchImpl is provided', async () => {
    const { impl, calls } = makeFetch(() => jsonResponse({ ok: true, value: { ok: true } }));
    vi.stubGlobal('fetch', impl);
    const api = createHttpStoryPilotApi();
    await expect(api.getSettings()).resolves.toEqual({ ok: true });
    expect(calls[0].url).toBe('/api/feishu-story-pilot/rpc');
  });

  it('maps every contract method to its RPC name and argument order', async () => {
    const { impl, calls } = makeFetch(() => jsonResponse({ ok: true, value: { echoed: true } }));
    const api = createHttpStoryPilotApi({ fetchImpl: impl });
    const binding = { connectorId: 'feishuProject', projectKey: 'k', devNodeId: 'n' };
    const taskPatch = { title: 'T' };
    const configPatch = { defaults: { targetBranch: 'qa' } };
    const answers = [{ questionId: 'q-1', answer: 'a' }];
    const apiDocs = { apiSource: 'infer' as const };
    const skillInput = { fileName: 's.json', content: '{}' };
    const rows: Array<[string, () => Promise<unknown>, unknown[]]> = [
      ['probeProject', () => api.probeProject('D:/repo'), ['D:/repo']],
      ['addProject', () => api.addProject('D:/repo', 'Title'), ['D:/repo', 'Title']],
      ['removeProject', () => api.removeProject('p-1'), ['p-1']],
      ['updateProjectConfig', () => api.updateProjectConfig('p-1', configPatch), ['p-1', configPatch]],
      ['saveBinding', () => api.saveBinding('p-1', binding), ['p-1', binding]],
      ['verifyBinding', () => api.verifyBinding('p-1'), ['p-1']],
      ['loadMyStories', () => api.loadMyStories('p-1'), ['p-1']],
      ['listFeishuSpaces', () => api.listFeishuSpaces('p-1'), ['p-1']],
      ['listFeishuStories', () => api.listFeishuStories('p-1', 'space'), ['p-1', 'space']],
      [
        'listFeishuWorkItemNodes',
        () => api.listFeishuWorkItemNodes('p-1', 'space', 'story-1'),
        ['p-1', 'space', 'story-1'],
      ],
      ['createIteration', () => api.createIteration({ projectId: 'p-1' } as never), [{ projectId: 'p-1' }]],
      ['cancelIteration', () => api.cancelIteration('it-1'), ['it-1']],
      ['getIteration', () => api.getIteration('it-1'), ['it-1']],
      ['startClarify', () => api.startClarify('it-1'), ['it-1']],
      ['reworkClarify', () => api.reworkClarify('it-1'), ['it-1']],
      ['updateTask', () => api.updateTask('it-1', 'T-01', taskPatch), ['it-1', 'T-01', taskPatch]],
      ['approveTask', () => api.approveTask('it-1', 'T-01'), ['it-1', 'T-01']],
      ['rejectTask', () => api.rejectTask('it-1', 'T-01', 'fix it'), ['it-1', 'T-01', 'fix it']],
      ['unlockTask', () => api.unlockTask('it-1', 'T-01'), ['it-1', 'T-01']],
      ['approveAllTasks', () => api.approveAllTasks('it-1'), ['it-1']],
      ['submitDesignFeedback', () => api.submitDesignFeedback('it-1', 'change'), ['it-1', 'change']],
      ['approveDesign', () => api.approveDesign('it-1', 'T-01'), ['it-1', 'T-01']],
      ['submitApiFeedback', () => api.submitApiFeedback('it-1', 'change'), ['it-1', 'change']],
      ['answerApiQuestions', () => api.answerApiQuestions('it-1', answers), ['it-1', answers]],
      ['syncFeishuTasks', () => api.syncFeishuTasks('it-1'), ['it-1']],
      ['startImplementation', () => api.startImplementation('it-1'), ['it-1']],
      ['retryTask', () => api.retryTask('it-1', 'T-01'), ['it-1', 'T-01']],
      ['startAcceptance', () => api.startAcceptance('it-1'), ['it-1']],
      ['submitAcceptance', () => api.submitAcceptance('it-1', 'T-01', true, 'ok'), ['it-1', 'T-01', true, 'ok']],
      ['saveTaskSelfCheck', () => api.saveTaskSelfCheck('it-1', 'T-01', 'prompt'), ['it-1', 'T-01', 'prompt']],
      ['startSelfCheck', () => api.startSelfCheck('it-1', 'T-01'), ['it-1', 'T-01']],
      ['recoverySwitchPrefix', () => api.recoverySwitchPrefix('it-1'), ['it-1']],
      ['recoveryConfigureDocs', () => api.recoveryConfigureDocs('it-1', apiDocs), ['it-1', apiDocs]],
      ['approveRecovery', () => api.approveRecovery('it-1'), ['it-1']],
      ['skipRecovery', () => api.skipRecovery('it-1'), ['it-1']],
      ['createMr', () => api.createMr('it-1'), ['it-1']],
      ['getSettings', () => api.getSettings(), []],
      ['setSettings', () => api.setSettings({ notificationsEnabled: true }), [{ notificationsEnabled: true }]],
      [
        'saveCredential',
        () => api.saveCredential('apifox', { value: 'secret', storageMode: 'dsh' }),
        ['apifox', { value: 'secret', storageMode: 'dsh' }],
      ],
      ['clearCredential', () => api.clearCredential('github'), ['github']],
      ['verifyConnector', () => api.verifyConnector('yunxiao', 'p-1'), ['yunxiao', 'p-1']],
      ['importGlobalFeishu', () => api.importGlobalFeishu(), []],
      ['sendTestNotification', () => api.sendTestNotification(), []],
      ['previewSkillUpload', () => api.previewSkillUpload(skillInput), [skillInput]],
      ['confirmSkillUpload', () => api.confirmSkillUpload('preview-1'), ['preview-1']],
      ['restoreSkillDefault', () => api.restoreSkillDefault('api-infer'), ['api-infer']],
      ['rollbackSkill', () => api.rollbackSkill('api-infer'), ['api-infer']],
      ['readSkill', () => api.readSkill('api-infer', '1.0.0'), ['api-infer', '1.0.0']],
      ['listNotifications', () => api.listNotifications(), []],
      ['markNotificationRead', () => api.markNotificationRead('ntf-1'), ['ntf-1']],
      ['markAllNotificationsRead', () => api.markAllNotificationsRead(), []],
      ['readLog', () => api.readLog('it-1', 'logs/a.txt'), ['it-1', 'logs/a.txt']],
    ];
    for (const [method, invoke, args] of rows) {
      await invoke();
      const call = calls[calls.length - 1];
      expect(JSON.parse(call.init.body as string)).toEqual({ method, args });
    }
    expect(calls).toHaveLength(rows.length);
  });

  it('supports omitted optional arguments', async () => {
    const { impl, calls } = makeFetch(() => jsonResponse({ ok: true, value: null }));
    const api = createHttpStoryPilotApi({ fetchImpl: impl });
    await api.addProject('D:/repo');
    expect(JSON.parse(calls[0].init.body as string)).toEqual({ method: 'addProject', args: ['D:/repo', null] });
    await api.verifyConnector('github');
    expect(JSON.parse(calls[1].init.body as string)).toEqual({ method: 'verifyConnector', args: ['github', null] });
    await api.readSkill('api-infer');
    expect(JSON.parse(calls[2].init.body as string)).toEqual({ method: 'readSkill', args: ['api-infer', null] });
  });
});

describe('createHttpStoryPilotApi error handling', () => {
  it('turns HTTP failures with an envelope into StoryPilotApiError', async () => {
    const { impl } = makeFetch(() => jsonResponse({ ok: false, error: { code: 'boom', message: '坏了' } }, 500));
    const api = createHttpStoryPilotApi({ fetchImpl: impl });
    const error = await api.getSettings().catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(StoryPilotApiError);
    expect(error).toMatchObject({ name: 'StoryPilotApiError', code: 'boom', message: '坏了' });
  });

  it('uses the HTTP status when a failed response has no readable envelope', async () => {
    const { impl } = makeFetch(() => brokenJsonResponse(500));
    const api = createHttpStoryPilotApi({ fetchImpl: impl });
    const error = await api.getSettings().catch((reason: unknown) => reason);
    expect(error).toMatchObject({ code: 'http_500', message: 'Host 返回 HTTP 500' });

    const { impl: impl2 } = makeFetch(() => jsonResponse({ ok: false }, 400));
    const api2 = createHttpStoryPilotApi({ fetchImpl: impl2 });
    const error2 = await api2.getSettings().catch((reason: unknown) => reason);
    expect(error2).toMatchObject({ code: 'http_400', message: 'Host 返回 HTTP 400' });
  });

  it('rejects ok=false RPC envelopes even on HTTP 200', async () => {
    const { impl } = makeFetch(() => jsonResponse({ ok: false, error: { code: 'denied', message: '无权限' } }));
    const api = createHttpStoryPilotApi({ fetchImpl: impl });
    const error = await api.getSettings().catch((reason: unknown) => reason);
    expect(error).toMatchObject({ code: 'denied', message: '无权限' });
  });

  it('uses rpc_failed for malformed or unrecognised envelopes', async () => {
    const cases: Array<[Response, string]> = [
      [jsonResponse({ ok: false }), 'Host RPC 返回了无法识别的结果'],
      [brokenJsonResponse(200), 'Host RPC 返回了无法识别的结果'],
      [jsonResponse(null), 'Host RPC 返回了无法识别的结果'],
      [jsonResponse({ ok: false, error: {} }), 'Host RPC 返回了无法识别的结果'],
    ];
    for (const [response, message] of cases) {
      const { impl } = makeFetch(() => response);
      const api = createHttpStoryPilotApi({ fetchImpl: impl });
      const error = await api.getSettings().catch((reason: unknown) => reason);
      expect(error).toMatchObject({ code: 'rpc_failed', message });
    }
    const { impl } = makeFetch(() => jsonResponse({ ok: true }));
    const api = createHttpStoryPilotApi({ fetchImpl: impl });
    await expect(api.getSettings()).resolves.toBeUndefined();
  });

  it('wraps network failures with the network code', async () => {
    const { impl } = makeFetch(() => {
      throw new Error('offline');
    });
    const api = createHttpStoryPilotApi({ fetchImpl: impl });
    const error = await api.getSettings().catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(StoryPilotApiError);
    expect(error).toMatchObject({ code: 'network', message: 'offline' });

    const { impl: impl2 } = makeFetch(() => {
      throw 'string failure';
    });
    const api2 = createHttpStoryPilotApi({ fetchImpl: impl2 });
    const error2 = await api2.getSettings().catch((reason: unknown) => reason);
    expect(error2).toMatchObject({ code: 'network', message: 'string failure' });
  });
});

/* ------------------------------------------------------------------ watchSnapshot */

describe('watchSnapshot', () => {
  it('streams snapshot, heartbeat and notification frames and ignores malformed data', async () => {
    const controller = new AbortController();
    const snapshot: Snapshot = { rev: 3 } as Snapshot;
    const frames: SnapshotFrame[] = [];
    const chunks = [
      'event: snapshot\n',
      frameLine({ type: 'snapshot', rev: 3, at: 't1', snapshot }),
      frameLine({ type: 'heartbeat', rev: 3, at: 't2' }),
      'data: {malformed}\n\n',
      frameLine({ type: 'mystery' as never, rev: 3, at: 't3' }),
      'data: {"type":"notification","rev":3,"at":"t4","notification":{"id":"ntf-1"}}\n\n',
    ];
    const { impl, calls } = makeFetch(() => streamResponse(chunks));
    const api = createHttpStoryPilotApi({ fetchImpl: impl });
    await api.watchSnapshot(controller.signal, (frame) => {
      frames.push(frame);
      if (frame.type === 'notification') controller.abort();
    });
    expect(frames.map((frame) => frame.type)).toEqual(['snapshot', 'heartbeat', 'notification']);
    expect(frames[0].snapshot).toEqual(snapshot);
    expect(frames[2].notification).toEqual({ id: 'ntf-1' });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('/api/feishu-story-pilot/watch');
    expect(calls[0].init).toMatchObject({
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { accept: 'text/event-stream', 'cache-control': 'no-cache' },
    });
    expect(calls[0].init.signal).toBe(controller.signal);
  });

  it('returns immediately when the signal is already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    const { impl, calls } = makeFetch(() => streamResponse([]));
    const api = createHttpStoryPilotApi({ fetchImpl: impl });
    await api.watchSnapshot(controller.signal, () => {
      throw new Error('should not be called');
    });
    expect(calls).toHaveLength(0);
  });

  it('retries with backoff after a transport error and then streams frames', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const frames: SnapshotFrame[] = [];
    const { impl, calls } = makeFetch((_url, _init, index) => {
      if (index === 0) throw new Error('offline');
      return streamResponse(['data: {"type":"snapshot","rev":1,"at":"t","snapshot":{"rev":1}}\n\n']);
    });
    const api = createHttpStoryPilotApi({ fetchImpl: impl });
    const promise = api.watchSnapshot(controller.signal, (frame) => {
      frames.push(frame);
      controller.abort();
    });
    await vi.advanceTimersByTimeAsync(1_000);
    await promise;
    expect(calls).toHaveLength(2);
    expect(frames).toHaveLength(1);
    expect(frames[0].type).toBe('snapshot');
  });

  it('aborts cleanly while sleeping between retries', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const { impl, calls } = makeFetch(() => {
      throw new Error('offline');
    });
    const api = createHttpStoryPilotApi({ fetchImpl: impl });
    const promise = api.watchSnapshot(controller.signal, () => undefined);
    await vi.advanceTimersByTimeAsync(100);
    controller.abort();
    await vi.advanceTimersByTimeAsync(5_000);
    await expect(promise).resolves.toBeUndefined();
    expect(calls).toHaveLength(1);
  });

  it('retries after a stream ends without frames and keeps everReceived false', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    let calls = 0;
    const { impl } = makeFetch(() => {
      calls += 1;
      if (calls === 1) return streamResponse([': only a comment\n\n']);
      return streamResponse([
        'data: {"type":"heartbeat","rev":1,"at":"t"}\n\n',
        'data: {"type":"snapshot","rev":1,"at":"t","snapshot":{"rev":1}}\n\n',
      ]);
    });
    const api = createHttpStoryPilotApi({ fetchImpl: impl });
    const promise = api.watchSnapshot(controller.signal, (frame) => {
      if (frame.type === 'snapshot') controller.abort();
    });
    await vi.advanceTimersByTimeAsync(1_000);
    await promise;
    expect(calls).toBe(2);
  });

  it('fails with stream_unavailable after four consecutive connection errors', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const { impl, calls } = makeFetch(() => {
      throw new Error('offline');
    });
    const api = createHttpStoryPilotApi({ fetchImpl: impl });
    const result = Promise.resolve(api.watchSnapshot(controller.signal, () => undefined)).catch(
      (reason: unknown) => reason,
    );
    await vi.advanceTimersByTimeAsync(20_000);
    const error = await result;
    expect(error).toBeInstanceOf(StoryPilotApiError);
    expect(error).toMatchObject({ code: 'stream_unavailable' });
    expect((error as Error).message).toContain('无法连接 Host 实时流：offline');
    expect(calls).toHaveLength(4);
  });

  it('reports non-ok responses and missing streams in the stream_unavailable error', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const { impl } = makeFetch((_url, _init, index) => {
      if (index < 3) return jsonResponse({ ok: false }, 503);
      return { ok: true, status: 200, body: null } as unknown as Response;
    });
    const api = createHttpStoryPilotApi({ fetchImpl: impl });
    const result = Promise.resolve(api.watchSnapshot(controller.signal, () => undefined)).catch(
      (reason: unknown) => reason,
    );
    await vi.advanceTimersByTimeAsync(20_000);
    const error = (await result) as Error;
    expect(error).toMatchObject({ code: 'stream_unavailable' });
    expect(error.message).toContain('watch route returned no stream');
  });

  it('keeps retrying after a non-ok response when frames were already received', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    let calls = 0;
    const { impl } = makeFetch(() => {
      calls += 1;
      if (calls === 1) {
        return streamResponse(['data: {"type":"snapshot","rev":1,"at":"t","snapshot":{"rev":1}}\n\n']);
      }
      if (calls === 2) return jsonResponse({ ok: false }, 500);
      return streamResponse(['data: {"type":"heartbeat","rev":2,"at":"t"}\n\n']);
    });
    const api = createHttpStoryPilotApi({ fetchImpl: impl });
    const promise = api.watchSnapshot(controller.signal, (frame) => {
      if (frame.type === 'heartbeat') controller.abort();
    });
    await vi.advanceTimersByTimeAsync(1_000);
    await vi.advanceTimersByTimeAsync(2_000);
    await promise;
    expect(calls).toBe(3);
  });

  it('retries when the stream reader rejects mid-body', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const encoder = new TextEncoder();
    let calls = 0;
    const { impl } = makeFetch(() => {
      calls += 1;
      if (calls === 1) {
        const body = new ReadableStream<Uint8Array>({
          start(streamController) {
            streamController.enqueue(encoder.encode('data: {"type":"heartbeat","rev":1,"at":"t"}\n\n'));
            streamController.error(new Error('stream broke'));
          },
        });
        return { ok: true, status: 200, body } as unknown as Response;
      }
      return streamResponse(['data: {"type":"snapshot","rev":2,"at":"t","snapshot":{"rev":2}}\n\n']);
    });
    const api = createHttpStoryPilotApi({ fetchImpl: impl });
    const promise = api.watchSnapshot(controller.signal, (frame) => {
      if (frame.type === 'snapshot') controller.abort();
    });
    await vi.advanceTimersByTimeAsync(1_000);
    await promise;
    expect(calls).toBe(2);
  });

  it('supports a plain void watchSnapshot implementation for readSnapshotOnce', async () => {
    const snapshot: Snapshot = { rev: 5 } as Snapshot;
    let capturedSignal: AbortSignal | undefined;
    const frames: SnapshotFrame[] = [];
    const fakeApi = {
      watchSnapshot(signal: AbortSignal, onFrame: (frame: SnapshotFrame) => void) {
        capturedSignal = signal;
        onFrame({ type: 'heartbeat', rev: 5, at: 't' });
        onFrame({ type: 'snapshot', rev: 5, at: 't' });
        onFrame({ type: 'snapshot', rev: 5, at: 't', snapshot });
        onFrame({ type: 'snapshot', rev: 5, at: 't', snapshot });
      },
    } as unknown as StoryPilotApi;
    await expect(readSnapshotOnce(fakeApi)).resolves.toBe(snapshot);
    expect(capturedSignal?.aborted).toBe(true);
    expect(frames).toEqual([]);
  });
});

/* ------------------------------------------------------------------ readSnapshotOnce */

describe('readSnapshotOnce', () => {
  function apiWith(watch: StoryPilotApi['watchSnapshot']): StoryPilotApi {
    return { watchSnapshot: watch } as unknown as StoryPilotApi;
  }

  it('resolves with the first snapshot frame and aborts the stream', async () => {
    const snapshot: Snapshot = { rev: 9 } as Snapshot;
    let capturedSignal: AbortSignal | undefined;
    const api = apiWith((signal, onFrame) => {
      capturedSignal = signal;
      onFrame({ type: 'heartbeat', rev: 9, at: 't' });
      onFrame({ type: 'snapshot', rev: 9, at: 't' });
      onFrame({ type: 'notification', rev: 9, at: 't' });
      onFrame({ type: 'snapshot', rev: 9, at: 't', snapshot });
      onFrame({ type: 'snapshot', rev: 10, at: 't2', snapshot: { rev: 10 } as Snapshot });
    });
    await expect(readSnapshotOnce(api)).resolves.toBe(snapshot);
    expect(capturedSignal?.aborted).toBe(true);
  });

  it('rejects when watchSnapshot rejects before any snapshot', async () => {
    const api = apiWith(() => Promise.reject(new Error('offline')));
    await expect(readSnapshotOnce(api)).rejects.toThrow('offline');
  });

  it('handles an async watchSnapshot that resolves after emitting', async () => {
    const snapshot: Snapshot = { rev: 2 } as Snapshot;
    const api = apiWith(async (_signal, onFrame) => {
      await Promise.resolve();
      onFrame({ type: 'snapshot', rev: 2, at: 't', snapshot });
    });
    await expect(readSnapshotOnce(api)).resolves.toBe(snapshot);
  });
});
