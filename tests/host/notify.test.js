import { describe, it, expect, vi, afterEach } from 'vitest';
import { NotificationCenter, createDesktopNotifier } from '../../src/host/notify.js';

const NOW = '2026-12-29T08:00:00.000Z';

function makeState(overrides = {}) {
  return {
    settings: { notificationsEnabled: true },
    notifications: [],
    ...overrides,
  };
}

function makeCenter({
  state = makeState(),
  desktopNotifier = null,
  now = () => new Date(NOW),
  logger = null,
  makeId = null,
  mutate = null,
} = {}) {
  const calls = { mutate: 0 };
  const center = new NotificationCenter({
    getState: () => state,
    mutate:
      mutate ??
      ((fn) => {
        calls.mutate += 1;
        return fn(state);
      }),
    desktopNotifier,
    now,
    logger,
    makeId,
  });
  return { state, center, calls };
}

function emitInput(overrides = {}) {
  return {
    iterationId: 'iter-1',
    projectId: 'proj-1',
    projectTitle: '演示项目',
    storyTitle: '商品列表筛选',
    workItemId: '712374811',
    stage: 'clarify',
    kind: 'done',
    title: '任务拆分完成',
    body: '4 个任务待批准',
    actionLabel: '查看任务',
    ...overrides,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('NotificationCenter.emit', () => {
  it('builds and stores a notification record at the front', async () => {
    const desktop = vi.fn();
    const { state, center } = makeCenter({ desktopNotifier: desktop, makeId: () => 'ntf-fixed' });
    const record = await center.emit(emitInput());

    expect(record).toEqual({
      id: 'ntf-fixed',
      iterationId: 'iter-1',
      projectId: 'proj-1',
      projectTitle: '演示项目',
      storyTitle: '商品列表筛选',
      workItemId: '712374811',
      stage: 'clarify',
      kind: 'done',
      title: '任务拆分完成',
      body: '4 个任务待批准',
      actionLabel: '查看任务',
      createdAt: NOW,
      read: false,
      clickedAt: null,
      dedupeKey: 'iter-1:clarify:done',
    });
    expect(state.notifications).toHaveLength(1);
    expect(state.notifications[0]).toBe(record);
    expect(desktop).toHaveBeenCalledTimes(1);
    expect(desktop).toHaveBeenCalledWith(record);
  });

  it('prepends newer notifications', async () => {
    const { state, center } = makeCenter();
    const first = await center.emit(emitInput({ stage: 'clarify' }));
    const second = await center.emit(emitInput({ stage: 'design', kind: 'waiting' }));
    expect(state.notifications.map((item) => item.stage)).toEqual(['design', 'clarify']);
    expect(state.notifications[0]).toBe(second);
    expect(state.notifications[1]).toBe(first);
    expect(second.dedupeKey).toBe('iter-1:design:waiting');
  });

  it('deduplicates by iteration/stage/kind', async () => {
    const desktop = vi.fn();
    const { state, center } = makeCenter({ desktopNotifier: desktop });
    const first = await center.emit(emitInput());
    const duplicate = await center.emit(emitInput({ title: '重复通知' }));
    expect(first).toBeTruthy();
    expect(duplicate).toBeNull();
    expect(state.notifications).toHaveLength(1);
    expect(state.notifications[0].title).toBe('任务拆分完成');
    expect(desktop).toHaveBeenCalledTimes(1);

    // a different kind, stage or iteration is not a duplicate
    expect(await center.emit(emitInput({ kind: 'blocked' }))).toBeTruthy();
    expect(await center.emit(emitInput({ stage: 'design' }))).toBeTruthy();
    expect(await center.emit(emitInput({ iterationId: 'iter-2' }))).toBeTruthy();
    expect(state.notifications).toHaveLength(4);
  });

  it('honors an explicit dedupeKey and falls back for empty keys', async () => {
    const { state, center } = makeCenter();
    const first = await center.emit(emitInput({ dedupeKey: 'custom-key' }));
    expect(first.dedupeKey).toBe('custom-key');
    expect(await center.emit(emitInput({ dedupeKey: 'custom-key', stage: 'submit' }))).toBeNull();
    // an empty explicit key falls back to the composite key
    const fallback = await center.emit(emitInput({ dedupeKey: '', stage: 'implement', kind: 'submitted' }));
    expect(fallback.dedupeKey).toBe('iter-1:implement:submitted');
    expect(state.notifications).toHaveLength(2);
  });

  it('applies defensive defaults for sparse or invalid input', async () => {
    const { state, center } = makeCenter({ now: () => new Date('not-a-date') });
    const record = await center.emit({});
    expect(record).toMatchObject({
      iterationId: '',
      projectId: '',
      projectTitle: '',
      storyTitle: '',
      workItemId: '',
      stage: '',
      kind: 'done',
      title: '需求领航员提醒',
      body: '',
      actionLabel: null,
      read: false,
      clickedAt: null,
      dedupeKey: '::done',
    });
    expect(record.id).toMatch(/^ntf-[0-9a-f]+$/);
    expect(record.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(state.notifications).toHaveLength(1);

    // null / non-object input is tolerated; the same fallback dedupe key is still deduplicated
    const second = await center.emit(null);
    expect(second).toBeNull();
    // existing non-array notifications are replaced with a fresh array
    state.notifications = 'broken';
    const third = await center.emit({ iterationId: 'iter-9', stage: 'submit', kind: 'submitted' });
    expect(Array.isArray(state.notifications)).toBe(true);
    expect(state.notifications[0]).toBe(third);
  });

  it('uses the clock even when it throws', async () => {
    const { center } = makeCenter({
      now: () => {
        throw new Error('clock down');
      },
    });
    const record = await center.emit(emitInput({ stage: 'submit', kind: 'submitted' }));
    expect(record.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it('does nothing when notifications are disabled', async () => {
    const desktop = vi.fn();
    const state = makeState({ settings: { notificationsEnabled: false } });
    const { center, calls } = makeCenter({ state, desktopNotifier: desktop });
    expect(await center.emit(emitInput())).toBeNull();
    expect(state.notifications).toEqual([]);
    expect(desktop).not.toHaveBeenCalled();
    expect(calls.mutate).toBe(0);
  });

  it('treats missing settings as enabled', async () => {
    const state = { notifications: [] };
    const { center } = makeCenter({ state });
    const record = await center.emit(emitInput());
    expect(record).toBeTruthy();
    expect(state.notifications).toHaveLength(1);
  });

  it('re-checks the draft state inside mutate', async () => {
    const desktop = vi.fn();
    const draft = makeState({ settings: { notificationsEnabled: false } });
    const { center } = makeCenter({
      state: makeState({ settings: { notificationsEnabled: true } }),
      desktopNotifier: desktop,
      mutate: (fn) => fn(draft),
    });
    expect(await center.emit(emitInput())).toBeNull();
    expect(desktop).not.toHaveBeenCalled();
    expect(draft.notifications).toEqual([]);
  });

  it('returns null when mutate returns null or receives a non-object draft', async () => {
    const desktop = vi.fn();
    const { center } = makeCenter({
      desktopNotifier: desktop,
      mutate: (fn) => fn(null),
    });
    expect(await center.emit(emitInput())).toBeNull();
    expect(desktop).not.toHaveBeenCalled();

    const nullReturn = makeCenter({ mutate: () => null, desktopNotifier: desktop });
    expect(await nullReturn.center.emit(emitInput())).toBeNull();
    expect(desktop).not.toHaveBeenCalled();
  });

  it('swallows synchronous and asynchronous desktop notifier failures', async () => {
    const logger = { warn: vi.fn() };
    const syncFailure = makeCenter({
      logger,
      desktopNotifier: () => {
        throw new Error('desktop offline');
      },
    });
    const record = await syncFailure.center.emit(emitInput());
    expect(record).toBeTruthy();
    expect(syncFailure.state.notifications).toHaveLength(1);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('desktop offline'));

    const asyncFailure = makeCenter({
      logger,
      desktopNotifier: async () => {
        throw new Error('async desktop failure');
      },
    });
    const second = await asyncFailure.center.emit(emitInput({ stage: 'design' }));
    expect(second).toBeTruthy();
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('async desktop failure'));
  });

  it('never lets a broken logger break notification delivery', async () => {
    const logger = {
      warn: () => {
        throw new Error('logger broken');
      },
    };
    const { center, state } = makeCenter({
      logger,
      desktopNotifier: async () => {
        throw new Error('desktop failed');
      },
    });
    const record = await center.emit(emitInput());
    expect(record).toBeTruthy();
    expect(state.notifications).toHaveLength(1);
  });

  it('tolerates a non-string desktop notifier value', async () => {
    const { center, state } = makeCenter({ desktopNotifier: 'not-a-function' });
    expect(await center.emit(emitInput())).toBeTruthy();
    expect(state.notifications).toHaveLength(1);
  });
});

describe('NotificationCenter.markRead / markAllRead', () => {
  it('marks a single notification read and stamps clickedAt', async () => {
    const { state, center, calls } = makeCenter();
    const record = await center.emit(emitInput());
    calls.mutate = 0;
    expect(await center.markRead(record.id)).toBe(true);
    expect(record.read).toBe(true);
    expect(record.clickedAt).toBe(NOW);
    expect(calls.mutate).toBe(1);

    // already read -> no-op, no extra mutate, clickedAt unchanged
    const after = calls.mutate;
    expect(await center.markRead(record.id)).toBe(false);
    expect(calls.mutate).toBe(after);
    expect(record.clickedAt).toBe(NOW);
    expect(state.notifications[0].read).toBe(true);
  });

  it('ignores unknown ids and missing notification arrays without mutating', async () => {
    const { center, state, calls } = makeCenter();
    expect(await center.markRead('missing')).toBe(false);
    expect(calls.mutate).toBe(0);
    state.notifications = [];
    expect(await center.markRead('missing')).toBe(false);
    state.notifications = undefined;
    expect(await center.markRead('missing')).toBe(false);
    expect(calls.mutate).toBe(0);
  });

  it('handles a race where the record changed before mutating', async () => {
    const record = { id: 'n1', read: false, clickedAt: null };
    let reads = 0;
    const state = { settings: { notificationsEnabled: true }, notifications: [record] };
    const center = new NotificationCenter({
      getState: () => (reads === 0 ? { notifications: [{ ...record }] } : state),
      mutate: (fn) => {
        reads += 1;
        return fn(state);
      },
      now: () => new Date(NOW),
    });
    // mutator sees the record already read
    state.notifications = [{ id: 'n1', read: true, clickedAt: 'earlier' }];
    expect(await center.markRead('n1')).toBe(false);
  });

  it('marks all notifications read and is idempotent', async () => {
    const { state, center, calls } = makeCenter();
    const a = await center.emit(emitInput({ stage: 'clarify' }));
    const b = await center.emit(emitInput({ stage: 'design' }));
    calls.mutate = 0;
    expect(await center.markAllRead()).toBe(2);
    expect(a.read).toBe(true);
    expect(b.read).toBe(true);
    expect(a.clickedAt).toBeNull();
    expect(b.clickedAt).toBeNull();
    expect(calls.mutate).toBe(1);

    const after = calls.mutate;
    expect(await center.markAllRead()).toBe(0);
    expect(calls.mutate).toBe(after);
    expect(state.notifications.every((item) => item.read)).toBe(true);
  });

  it('handles empty and partial notification lists', async () => {
    const { center, state } = makeCenter();
    expect(await center.markAllRead()).toBe(0);

    state.notifications = [null, { id: 'a', read: true }, { id: 'b', read: false }, undefined];
    expect(await center.markAllRead()).toBe(1);
    expect(state.notifications[2].read).toBe(true);
  });

  it('returns 0 when the draft list is non-array or already read (race)', async () => {
    const state = { notifications: [{ id: 'a', read: false }] };
    const center = new NotificationCenter({
      getState: () => ({ notifications: [{ id: 'a', read: false }] }),
      mutate: (fn) => fn({ notifications: [{ id: 'a', read: true }] }),
    });
    expect(await center.markAllRead()).toBe(0);

    const nonArray = new NotificationCenter({
      getState: () => ({ notifications: [{ id: 'a', read: false }] }),
      mutate: (fn) => fn({ notifications: 'broken' }),
    });
    expect(await nonArray.markAllRead()).toBe(0);
    void state;
  });
});

describe('NotificationCenter.sendTest', () => {
  it('reports disabled settings without creating a record', async () => {
    const desktop = vi.fn();
    const { center, state } = makeCenter({
      state: makeState({ settings: { notificationsEnabled: false } }),
      desktopNotifier: desktop,
    });
    expect(await center.sendTest()).toEqual({ ok: false, message: '阶段强提醒已关闭，未发送通知' });
    expect(state.notifications).toEqual([]);
    expect(desktop).not.toHaveBeenCalled();
  });

  it('sends a standalone test notification', async () => {
    const desktop = vi.fn();
    const { center, state } = makeCenter({ desktopNotifier: desktop });
    expect(await center.sendTest()).toEqual({ ok: true, message: '测试通知已发送' });
    expect(state.notifications).toHaveLength(1);
    const record = state.notifications[0];
    expect(record).toMatchObject({
      iterationId: '',
      projectId: '',
      projectTitle: '',
      storyTitle: '',
      workItemId: '',
      stage: 'clarify',
      kind: 'done',
      title: '需求领航员 · 测试通知',
      actionLabel: '查看需求',
      read: false,
      dedupeKey: expect.stringMatching(/^test:\d+$/),
    });
    expect(desktop).toHaveBeenCalledTimes(1);
  });

  it('copies iteration facts when an iteration is provided', async () => {
    const { center, state } = makeCenter();
    const result = await center.sendTest({
      iteration: {
        id: 'iter-7',
        projectId: 'proj-7',
        projectTitle: '项目七',
        title: '需求七',
        workItemId: '7000001',
        stage: 'implement',
      },
    });
    expect(result).toEqual({ ok: true, message: '测试通知已发送' });
    expect(state.notifications[0]).toMatchObject({
      iterationId: 'iter-7',
      projectId: 'proj-7',
      projectTitle: '项目七',
      storyTitle: '需求七',
      workItemId: '7000001',
      stage: 'implement',
    });
  });

  it('supports alternate iteration shape field names', async () => {
    const { center, state } = makeCenter();
    await center.sendTest({ iteration: { iterationId: 'iter-alt', storyTitle: '备用标题', stage: null } });
    expect(state.notifications[0]).toMatchObject({
      iterationId: 'iter-alt',
      storyTitle: '备用标题',
      stage: 'clarify',
    });
  });

  it('returns a retry message when the dedupe key collides', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(123456);
    const { center, state } = makeCenter();
    state.notifications = [{ id: 'old', dedupeKey: 'test:123456', read: true }];
    expect(await center.sendTest()).toEqual({ ok: false, message: '测试通知未发送，请稍后重试' });
    expect(state.notifications).toHaveLength(1);
  });

  it('reports disabled when settings turn off between checks', async () => {
    let calls = 0;
    const state = { notifications: [] };
    const center = new NotificationCenter({
      getState: () => {
        calls += 1;
        return { settings: { notificationsEnabled: calls > 1 ? false : true }, notifications: state.notifications };
      },
      mutate: (fn) => fn(state),
      now: () => new Date(NOW),
    });
    expect(await center.sendTest()).toEqual({ ok: false, message: '阶段强提醒已关闭，未发送通知' });
    expect(state.notifications).toEqual([]);
  });
});

describe('createDesktopNotifier', () => {
  const record = { id: 'ntf-1', title: '标题', body: '内容' };
  const payload = { title: '标题', body: '内容', tag: 'ntf-1' };

  it('prefers ctx.get("notifications").notify', async () => {
    const notifications = { notify: vi.fn() };
    const ui = { notify: vi.fn() };
    const ctx = { get: (name) => (name === 'notifications' ? notifications : name === 'ui' ? ui : undefined) };
    await createDesktopNotifier(ctx)(record);
    expect(notifications.notify).toHaveBeenCalledTimes(1);
    expect(notifications.notify).toHaveBeenCalledWith(payload);
    expect(ui.notify).not.toHaveBeenCalled();
  });

  it('falls back to ctx.get("ui").notify', async () => {
    const ui = { notify: vi.fn() };
    const ctx = { get: (name) => (name === 'ui' ? ui : undefined) };
    await createDesktopNotifier(ctx)(record);
    expect(ui.notify).toHaveBeenCalledTimes(1);
    expect(ui.notify).toHaveBeenCalledWith(payload);
  });

  it('falls back to ctx.notifications.notify', async () => {
    const notifications = { notify: vi.fn() };
    const ctx = { notifications };
    await createDesktopNotifier(ctx)(record);
    expect(notifications.notify).toHaveBeenCalledWith(payload);
  });

  it('does not call the same notifier twice when ctx.get returns ctx.notifications', async () => {
    const notifications = { notify: vi.fn() };
    const ctx = { notifications, get: (name) => (name === 'notifications' ? notifications : undefined) };
    await createDesktopNotifier(ctx)(record);
    expect(notifications.notify).toHaveBeenCalledTimes(1);
  });

  it('is a no-op when no notification channel exists', async () => {
    await expect(createDesktopNotifier({})(record)).resolves.toBeUndefined();
    await expect(createDesktopNotifier()(record)).resolves.toBeUndefined();
    await expect(createDesktopNotifier({ get: () => ({}) })(record)).resolves.toBeUndefined();
    await expect(createDesktopNotifier({ notifications: {} })(record)).resolves.toBeUndefined();
  });

  it('ignores a missing record', async () => {
    const notifications = { notify: vi.fn() };
    const ctx = { get: () => notifications };
    await createDesktopNotifier(ctx)(null);
    await createDesktopNotifier(ctx)(undefined);
    expect(notifications.notify).not.toHaveBeenCalled();
  });

  it('handles records with missing fields', async () => {
    const notifications = { notify: vi.fn() };
    await createDesktopNotifier({ get: () => notifications })({ id: 'x' });
    expect(notifications.notify).toHaveBeenCalledWith({ title: '', body: '', tag: 'x' });
  });

  it('falls through when notify throws and logs with the provided logger', async () => {
    const logger = { warn: vi.fn() };
    const notifications = {
      notify: vi.fn(() => {
        throw new Error('notifications down');
      }),
    };
    const ui = { notify: vi.fn() };
    const ctx = { get: (name) => (name === 'notifications' ? notifications : ui) };
    await createDesktopNotifier(ctx, { logger })(record);
    expect(notifications.notify).toHaveBeenCalledTimes(1);
    expect(ui.notify).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('notifications down'));
  });

  it('swallows async failures and keeps trying remaining channels', async () => {
    const logger = { warn: vi.fn() };
    const notifications = { notify: vi.fn(async () => Promise.reject(new Error('async down'))) };
    const ui = { notify: vi.fn() };
    const ctx = { get: (name) => (name === 'notifications' ? notifications : ui) };
    await createDesktopNotifier(ctx, { logger })(record);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('async down'));
    expect(notifications.notify).toHaveBeenCalledTimes(1);
    expect(ui.notify).toHaveBeenCalledTimes(1);

    const ui2 = { notify: vi.fn(async () => Promise.reject(new Error('ui down'))) };
    const fallback = { notify: vi.fn() };
    const ctx2 = {
      get: (name) => (name === 'ui' ? ui2 : undefined),
      notifications: fallback,
    };
    await createDesktopNotifier(ctx2, { logger })(record);
    expect(ui2.notify).toHaveBeenCalledTimes(1);
    expect(fallback.notify).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('ui down'));
  });

  it('never throws when ctx.get throws and falls back to ctx.notifications', async () => {
    const logger = { warn: vi.fn() };
    const fallback = { notify: vi.fn() };
    const ctx = {
      get: () => {
        throw new Error('service missing');
      },
      notifications: fallback,
    };
    await createDesktopNotifier(ctx, { logger })(record);
    expect(fallback.notify).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('service missing'));
  });

  it('never throws when all channels fail without a logger', async () => {
    const notifications = {
      notify: () => {
        throw new Error('boom');
      },
    };
    const ui = {
      notify: () => {
        throw new Error('ui boom');
      },
    };
    const ctx = { get: (name) => (name === 'notifications' ? notifications : ui) };
    await expect(createDesktopNotifier(ctx)(record)).resolves.toBeUndefined();
  });

  it('tolerates a throwing logger and throwing ctx.notifications getter', async () => {
    const logger = {
      warn: () => {
        throw new Error('logger down');
      },
    };
    const notifications = {
      notify: () => {
        throw new Error('boom');
      },
    };
    await expect(createDesktopNotifier({ get: () => notifications }, { logger })(record)).resolves.toBeUndefined();

    const ctx = { get: () => undefined };
    Object.defineProperty(ctx, 'notifications', {
      get() {
        throw new Error('getter down');
      },
    });
    await expect(createDesktopNotifier(ctx)(record)).resolves.toBeUndefined();
  });
});
