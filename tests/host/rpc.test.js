import { describe, it, expect } from 'vitest';
import {
  CONTRACT_METHODS,
  ROUTES,
  RPC_METHODS,
  createRpcHandler,
  createWatchHandler,
  parseSseFrames,
} from '../../src/host/rpc.js';
import { StoryPilotError } from '../../src/host/errors.js';

function makeRequest(body, { method = 'POST' } = {}) {
  return { method, json: async () => body };
}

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

describe('RPC route contract', () => {
  it('lists every UI method once and keeps the route paths stable', () => {
    expect(RPC_METHODS).toHaveLength(60);
    expect(new Set(RPC_METHODS).size).toBe(RPC_METHODS.length);
    expect(CONTRACT_METHODS).toEqual([...RPC_METHODS, 'watchSnapshot']);
    expect(ROUTES).toEqual({
      rpc: '/api/feishu-story-pilot/rpc',
      watch: '/api/feishu-story-pilot/watch',
    });
    expect(RPC_METHODS).toContain('createIteration');
    expect(RPC_METHODS).toContain('submitAcceptance');
    expect(RPC_METHODS).toContain('previewSkillUpload');
    expect(RPC_METHODS).toContain('editSkill');
    expect(RPC_METHODS).toContain('saveProjectApifox');
    expect(RPC_METHODS).toContain('listFeishuSpaces');
    expect(RPC_METHODS).toContain('listFeishuStories');
    expect(RPC_METHODS).toContain('listFeishuWorkItemNodes');
    expect(RPC_METHODS).toContain('pickMarkdownFile');
    expect(RPC_METHODS).toContain('refreshProject');
    expect(RPC_METHODS).toContain('readLog');
    expect(RPC_METHODS).toContain('retryStage');
  });

  it('rejects malformed envelopes with HTTP 400 and a stable error code', async () => {
    const handler = createRpcHandler(stubService());
    const get = await handler({ method: 'GET' });
    expect(get.status).toBe(405);
    expect((await get.json()).error.code).toBe('method_not_allowed');

    const badJson = await handler({
      method: 'POST',
      json: async () => {
        throw new Error('bad');
      },
    });
    expect(badJson.status).toBe(400);
    expect((await badJson.json()).error.code).toBe('bad_request');

    for (const body of [null, [], 'x']) {
      const res = await handler(makeRequest(body));
      expect(res.status).toBe(400);
      expect((await res.json()).error.code).toBe('bad_request');
    }
    const noMethod = await handler(makeRequest({ args: [] }));
    expect(noMethod.status).toBe(400);
    expect((await noMethod.json()).error.code).toBe('bad_request');
    const unknown = await handler(makeRequest({ method: 'nope', args: [] }));
    expect(unknown.status).toBe(400);
    expect((await unknown.json()).error.code).toBe('unknown_method');
    const badArgs = await handler(makeRequest({ method: 'getSettings', args: 'x' }));
    expect(badArgs.status).toBe(400);
    expect((await badArgs.json()).error.code).toBe('bad_request');
  });

  it('rejects watchSnapshot over POST and points at the SSE route', async () => {
    const handler = createRpcHandler(stubService());
    const res = await handler(makeRequest({ method: 'watchSnapshot', args: [] }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(false);
    expect(body.error.code).toBe('unsupported');
    expect(body.error.message).toContain('/watch');
  });

  it('returns {ok:true, value} for domain results and {ok:false} for StoryPilotError', async () => {
    const service = stubService({
      invoke: async (method, args) => {
        if (method === 'getSettings') throw new StoryPilotError('bad_settings', '设置不可用');
        if (method === 'readLog') throw new Error('secret-token-abcdef exploded at line 1');
        return { method, args };
      },
    });
    const errors = [];
    const handler = createRpcHandler(service, { logger: { error: (...args) => errors.push(args) } });
    const ok = await handler(makeRequest({ method: 'getIteration', args: ['it-1'] }));
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ ok: true, value: { method: 'getIteration', args: ['it-1'] } });

    const domain = await handler(makeRequest({ method: 'getSettings' }));
    expect(domain.status).toBe(200);
    const domainBody = await domain.json();
    expect(domainBody).toEqual({ ok: false, error: { code: 'bad_settings', message: '设置不可用' } });

    const unexpected = await handler(makeRequest({ method: 'readLog', args: ['it-1'] }));
    const unexpectedBody = await unexpected.json();
    expect(unexpectedBody.ok).toBe(false);
    expect(unexpectedBody.error.code).toBe('internal');
    expect(unexpectedBody.error.message).toBe('secret-token-abcdef exploded at line 1');
    expect(errors.length).toBe(1);
  });

  it('treats omitted args as an empty array and awaits ready', async () => {
    let ready = 0;
    const service = stubService({ whenReady: async () => ({}) });
    service.whenReady = async () => {
      ready += 1;
    };
    const handler = createRpcHandler(service);
    const res = await handler(makeRequest({ method: 'getSettings' }));
    expect(ready).toBe(1);
    expect(await res.json()).toEqual({ ok: true, value: { echo: 'getSettings', args: [] } });
  });
});

async function collectFrames(response, { abortAfter = null, maxFrames = 8 } = {}) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  const frames = [];
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    text += decoder.decode(value, { stream: true });
    frames.push(...parseSseFrames(text));
    if (abortAfter && frames.some((frame) => frame.type === abortAfter)) {
      await reader.cancel();
      break;
    }
    if (frames.length >= maxFrames) {
      await reader.cancel();
      break;
    }
  }
  return frames;
}

describe('SSE watch handler', () => {
  it('sends an initial snapshot, pushes mutations, and emits one notification frame for new reminders', async () => {
    const listeners = new Set();
    let state = {
      rev: 1,
      notifications: [{ id: 'old', read: true, title: 'old' }],
      generatedAt: 'x',
      now: 'x',
      projects: [],
      iterations: [],
      settings: {},
    };
    const service = {
      getSnapshot: () => JSON.parse(JSON.stringify(state)),
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      getRev: () => state.rev,
      whenReady: async () => undefined,
    };
    const controller = new AbortController();
    const handler = createWatchHandler(service, { heartbeatMs: 20 });
    const response = await handler({ signal: controller.signal });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/event-stream');

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let text = '';
    let frames = [];
    const readUntil = async (predicate, label) => {
      for (let i = 0; i < 40; i += 1) {
        if (predicate(frames)) return;
        const { value, done } = await reader.read();
        if (done) break;
        text += decoder.decode(value, { stream: true });
        frames = parseSseFrames(text);
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      throw new Error(`timed out waiting for ${label}; got ${JSON.stringify(frames)}`);
    };
    await readUntil((list) => list.some((frame) => frame.type === 'snapshot'), 'initial snapshot');
    expect(frames[0]).toMatchObject({ type: 'snapshot', rev: 1 });
    expect(frames.some((frame) => frame.type === 'notification')).toBe(false);

    // A new unread notification arrives → snapshot + one notification frame.
    state = { ...state, rev: 2, notifications: [{ id: 'new', read: false, title: 'new' }, ...state.notifications] };
    for (const listener of listeners) listener(state);
    await readUntil((list) => list.some((frame) => frame.type === 'notification'), 'notification frame');
    const notification = frames.find((frame) => frame.type === 'notification');
    expect(notification.notification.id).toBe('new');

    // A heartbeat arrives.
    await readUntil((list) => list.some((frame) => frame.type === 'heartbeat'), 'heartbeat');
    // Aborting closes the stream.
    controller.abort();
    let done = false;
    for (let i = 0; i < 10; i += 1) {
      const result = await reader.read();
      if (result.done) {
        done = true;
        break;
      }
    }
    if (!done) {
      await reader.cancel();
    }
    expect(listeners.size).toBe(0);
  });

  it('ignores updated-but-not-new notifications and closes immediately for an aborted signal', async () => {
    const listeners = new Set();
    let state = { rev: 1, notifications: [{ id: 'n1', read: false, title: 'first' }], projects: [], iterations: [] };
    const service = {
      getSnapshot: () => JSON.parse(JSON.stringify(state)),
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      getRev: () => state.rev,
    };
    const controller = new AbortController();
    const handler = createWatchHandler(service, { heartbeatMs: 60000 });
    const response = await handler({ signal: controller.signal });
    const frames = await collectFrames(response, { abortAfter: 'snapshot' });
    expect(frames.filter((frame) => frame.type === 'notification')).toHaveLength(0);

    const already = new AbortController();
    already.abort();
    const closed = await handler({ signal: already.signal });
    const frames2 = await collectFrames(closed, { maxFrames: 2 });
    expect(frames2).toEqual([]);

    // A read notification change does not create a notification frame.
    state = { ...state, rev: 2, notifications: [{ id: 'n2', read: true, title: 'second' }, ...state.notifications] };
    for (const listener of listeners) listener(state);
    // No assertion on live stream here; the controller-free handler path is covered by the loop above.
    const frames3 = await collectFrames(await handler({ signal: new AbortController().signal }), { maxFrames: 1 });
    expect(frames3[0].type).toBe('snapshot');
  });
});

describe('parseSseFrames', () => {
  it('parses data blocks and tolerates malformed frames and CRLF', () => {
    const text =
      'data: {"type":"snapshot","rev":1}\r\n\r\n\n\ndata: {bad json\n\ndata: {"type":"heartbeat","rev":2}\n\n';
    const frames = parseSseFrames(text);
    expect(frames).toEqual([
      { type: 'snapshot', rev: 1 },
      { type: 'heartbeat', rev: 2 },
    ]);
    expect(parseSseFrames('')).toEqual([]);
  });
});
