import { describe, expect, it } from 'vitest';
import {
  activeIterationNode,
  appReducer,
  applyTaskPatchLocally,
  createInitialState,
  currentIteration,
  currentProject,
  currentTask,
  hasBranchConflict,
  settingsOf,
  type AppAction,
  type AppState,
  type DialogState,
  type WizardState,
} from '@/state/appReducer';
import { createFixedDemoSnapshot } from '@/lib/fixtures';
import type { AppRoute } from '@/lib/route';
import type { FlowNodeKey, NotificationRecord, Snapshot, SnapshotFrame } from '@/types';

const snapshot = createFixedDemoSnapshot('clarify');

function cloneSnapshot(): Snapshot {
  return structuredClone(snapshot);
}

function stateWith(patch: Partial<AppState> = {}): AppState {
  return { ...createInitialState({ route: { page: 'projects' }, snapshot }), ...patch };
}

function dispatchSnapshot(state: AppState, next: Snapshot): AppState {
  const frame: SnapshotFrame = {
    type: 'snapshot',
    rev: next.rev,
    at: '2026-12-29T05:10:00.000Z',
    snapshot: next,
  };
  return appReducer(state, { type: 'snapshot', frame });
}

function wizard(overrides: Partial<WizardState> = {}): WizardState {
  return {
    projectId: 'p-panda',
    step: 1,
    workItemId: '712374811',
    storyTitle: '商品筛选与 SKU 弹窗',
    storyUrl: '',
    prdUrl: '',
    agent: 'codex',
    developmentBranch: 'main',
    targetBranch: 'qa',
    apiSource: 'apifox',
    apiLocation: '',
    apiLink: '',
    apiMode: 'mock',
    mockPrefix: '/mock/',
    realPrefix: '/api/',
    referenceFiles: [],
    stories: [],
    storiesLoading: false,
    storiesError: null,
    ...overrides,
  };
}

describe('createInitialState', () => {
  it('starts in a loading state without a snapshot', () => {
    const state = createInitialState({ route: { page: 'projects' } });
    expect(state).toEqual({
      snapshot: null,
      rev: 0,
      loading: true,
      streamError: null,
      route: { page: 'projects' },
      drawer: null,
      dialog: null,
      busy: {},
      settingsSection: 'connectors',
      wizard: null,
      activeReminder: null,
      reminderDismissed: {},
    });
  });

  it('uses the snapshot revision and stops loading when a snapshot is supplied', () => {
    const state = createInitialState({ route: { page: 'projects' }, snapshot });
    expect(state.loading).toBe(false);
    expect(state.rev).toBe(snapshot.rev);
    expect(state.snapshot).toBe(snapshot);
  });

  it('adopts the settings section from a settings route', () => {
    expect(createInitialState({ route: { page: 'settings', section: 'skills' } }).settingsSection).toBe('skills');
    expect(createInitialState({ route: { page: 'settings' } }).settingsSection).toBe('connectors');
    expect(createInitialState({ route: { page: 'settings', section: 'reminders' } }).settingsSection).toBe('reminders');
  });

  it('keeps the drawer only on workbench routes', () => {
    const drawer = { kind: 'task' as const, taskId: 'T-01', mode: 'detail' as const };
    expect(
      createInitialState({
        route: { page: 'workbench', projectId: 'p-panda', iterationId: 'it-712374811' },
        drawer,
      }).drawer,
    ).toEqual(drawer);
    expect(createInitialState({ route: { page: 'projects' }, drawer }).drawer).toBeNull();
    expect(createInitialState({ route: { page: 'project', projectId: 'p-panda' }, drawer }).drawer).toBeNull();
  });

  it('passes through an initial dialog and wizard', () => {
    const dialog: DialogState = { kind: 'info', title: 't', message: 'm' };
    const state = createInitialState({ route: { page: 'projects' }, dialog, wizard: wizard({ step: 2 }) });
    expect(state.dialog).toEqual(dialog);
    expect(state.wizard?.step).toBe(2);
  });
});

describe('snapshot action', () => {
  it('reconciles a fresh snapshot and clears loading/stream errors', () => {
    const state = stateWith({ loading: true, streamError: 'offline' });
    const next = cloneSnapshot();
    next.rev = 8;
    next.projects[0].title = 'renamed';
    const updated = dispatchSnapshot(state, next);
    expect(updated.snapshot).toBe(next);
    expect(updated.rev).toBe(8);
    expect(updated.loading).toBe(false);
    expect(updated.streamError).toBeNull();
    expect(updated.snapshot?.projects[0].title).toBe('renamed');
  });

  it('ignores a snapshot older than the current revision', () => {
    const state = stateWith();
    const stale = cloneSnapshot();
    stale.rev = 3;
    expect(dispatchSnapshot(state, stale)).toBe(state);
  });

  it('advances the revision for heartbeat frames', () => {
    const state = stateWith();
    const updated = appReducer(state, {
      type: 'snapshot',
      frame: { type: 'heartbeat', rev: 12, at: '2026-12-29T05:10:00.000Z' },
    });
    expect(updated).not.toBe(state);
    expect(updated.rev).toBe(12);
    expect(updated.snapshot).toBe(state.snapshot);
  });

  it('keeps the highest revision for snapshot frames without a payload', () => {
    const state = stateWith();
    const lower = appReducer(state, {
      type: 'snapshot',
      frame: { type: 'snapshot', rev: 2, at: '2026-12-29T05:10:00.000Z' },
    });
    expect(lower.rev).toBe(7);
    const higher = appReducer(state, {
      type: 'snapshot',
      frame: { type: 'snapshot', rev: 11, at: '2026-12-29T05:10:00.000Z' },
    });
    expect(higher.rev).toBe(11);
  });

  it('surfaces notification frames as the active reminder', () => {
    const state = stateWith();
    const notification: NotificationRecord = {
      id: 'ntf-x',
      iterationId: 'it-712374811',
      projectId: 'p-panda',
      projectTitle: 'panda-claw-web',
      storyTitle: '商品筛选与 SKU 弹窗',
      workItemId: '712374811',
      stage: 'design',
      kind: 'waiting',
      title: '设计已完成',
      body: '去查看设计',
      actionLabel: '查看设计',
      createdAt: '2026-12-29T05:00:00.000Z',
      read: false,
      dedupeKey: 'k',
    };
    const updated = appReducer(state, {
      type: 'snapshot',
      frame: { type: 'notification', rev: 8, at: '2026-12-29T05:10:00.000Z', notification },
    });
    expect(updated.activeReminder).toEqual({
      id: 'ntf-x',
      iterationId: 'it-712374811',
      projectId: 'p-panda',
      stage: 'design',
      title: '设计已完成',
      body: '去查看设计',
      actionLabel: '查看设计',
      at: '2026-12-29T05:00:00.000Z',
    });
  });

  it('defaults a missing notification action label to null', () => {
    const state = stateWith();
    const notification: NotificationRecord = {
      id: 'ntf-y',
      iterationId: 'it-712374811',
      projectId: 'p-panda',
      projectTitle: 'panda-claw-web',
      storyTitle: '商品筛选与 SKU 弹窗',
      workItemId: '712374811',
      stage: 'submit',
      kind: 'done',
      title: '已提测',
      body: '',
      createdAt: '2026-12-29T05:00:00.000Z',
      read: false,
      dedupeKey: 'k2',
    };
    const updated = appReducer(state, {
      type: 'snapshot',
      frame: { type: 'notification', rev: 8, at: '2026-12-29T05:10:00.000Z', notification },
    });
    expect(updated.activeReminder?.actionLabel).toBeNull();
  });

  it('ignores notification frames whose id was dismissed', () => {
    const state = stateWith({ reminderDismissed: { 'ntf-x': true } });
    const notification: NotificationRecord = {
      id: 'ntf-x',
      iterationId: 'it-712374811',
      projectId: 'p-panda',
      projectTitle: 'panda-claw-web',
      storyTitle: '商品筛选与 SKU 弹窗',
      workItemId: '712374811',
      stage: 'design',
      kind: 'waiting',
      title: '设计已完成',
      body: '',
      createdAt: '2026-12-29T05:00:00.000Z',
      read: false,
      dedupeKey: 'k',
    };
    const updated = appReducer(state, {
      type: 'snapshot',
      frame: { type: 'notification', rev: 8, at: '2026-12-29T05:10:00.000Z', notification },
    });
    expect(updated).toBe(state);
  });

  it('ignores snapshot frames without a snapshot or notification', () => {
    const state = stateWith();
    const updated = appReducer(state, {
      type: 'snapshot',
      frame: { type: 'notification', rev: 8, at: '2026-12-29T05:10:00.000Z' },
    });
    expect(updated).not.toBe(state);
    expect(updated.activeReminder).toBeNull();
    expect(updated.rev).toBe(8);
  });
});

describe('snapshot reconciliation', () => {
  function nextSnapshot(rev = 8): Snapshot {
    const next = cloneSnapshot();
    next.rev = rev;
    return next;
  }

  it('keeps a project route while the project still exists', () => {
    const state = stateWith({ route: { page: 'project', projectId: 'p-panda' } });
    const updated = dispatchSnapshot(state, nextSnapshot());
    expect(updated.route).toEqual({ page: 'project', projectId: 'p-panda' });
  });

  it('falls back to projects when a project route disappears', () => {
    const state = stateWith({ route: { page: 'project', projectId: 'p-gone' } });
    const updated = dispatchSnapshot(state, nextSnapshot());
    expect(updated.route).toEqual({ page: 'projects' });
  });

  it('keeps or drops a wizard route based on project existence', () => {
    const next = nextSnapshot();
    const kept = dispatchSnapshot(stateWith({ route: { page: 'wizard', projectId: 'p-panda', step: 2 } }), next);
    expect(kept.route).toEqual({ page: 'wizard', projectId: 'p-panda', step: 2 });
    const dropped = dispatchSnapshot(stateWith({ route: { page: 'wizard', projectId: 'p-gone' } }), next);
    expect(dropped.route).toEqual({ page: 'projects' });
  });

  it('keeps a workbench route when the iteration belongs to the project', () => {
    const state = stateWith({
      route: { page: 'workbench', projectId: 'p-panda', iterationId: 'it-712374811', node: 'design' },
    });
    const updated = dispatchSnapshot(state, nextSnapshot());
    expect(updated.route).toEqual({
      page: 'workbench',
      projectId: 'p-panda',
      iterationId: 'it-712374811',
      node: 'design',
    });
  });

  it('drops unknown node segments from workbench routes', () => {
    const state = stateWith({
      route: {
        page: 'workbench',
        projectId: 'p-panda',
        iterationId: 'it-712374811',
        node: 'nope' as FlowNodeKey,
      },
    });
    const updated = dispatchSnapshot(state, nextSnapshot());
    expect(updated.route).toEqual({
      page: 'workbench',
      projectId: 'p-panda',
      iterationId: 'it-712374811',
    });
    expect((updated.route as { node?: FlowNodeKey }).node).toBeUndefined();
  });

  it('falls back to the project page when the iteration is gone but the project remains', () => {
    const drawer = { kind: 'task' as const, taskId: 'T-01', mode: 'detail' as const };
    const state = stateWith({
      route: { page: 'workbench', projectId: 'p-panda', iterationId: 'it-gone' },
      drawer,
    });
    const updated = dispatchSnapshot(state, nextSnapshot());
    expect(updated.route).toEqual({ page: 'project', projectId: 'p-panda' });
    expect(updated.drawer).toBeNull();
  });

  it('falls back to projects when both iteration and project are gone', () => {
    const state = stateWith({
      route: { page: 'workbench', projectId: 'p-gone', iterationId: 'it-gone' },
    });
    const updated = dispatchSnapshot(state, nextSnapshot());
    expect(updated.route).toEqual({ page: 'projects' });
  });

  it('treats an iteration owned by another project as missing', () => {
    const state = stateWith({
      route: { page: 'workbench', projectId: 'p-data', iterationId: 'it-712374811' },
    });
    const updated = dispatchSnapshot(state, nextSnapshot());
    expect(updated.route).toEqual({ page: 'project', projectId: 'p-data' });
  });

  it('keeps a drawer whose task still exists on the active iteration', () => {
    const state = stateWith({
      route: { page: 'workbench', projectId: 'p-panda', iterationId: 'it-712374811' },
      drawer: { kind: 'task', taskId: 'T-01', mode: 'detail' },
    });
    const updated = dispatchSnapshot(state, nextSnapshot());
    expect(updated.drawer).toEqual({ kind: 'task', taskId: 'T-01', mode: 'detail' });
  });

  it('drops a drawer whose task no longer exists', () => {
    const state = stateWith({
      route: { page: 'workbench', projectId: 'p-panda', iterationId: 'it-712374811' },
      drawer: { kind: 'task', taskId: 'T-99', mode: 'approve' },
    });
    const updated = dispatchSnapshot(state, nextSnapshot());
    expect(updated.drawer).toBeNull();
  });

  it('drops a task drawer when the route is not a workbench', () => {
    const state = stateWith({
      route: { page: 'project', projectId: 'p-panda' },
      drawer: { kind: 'task', taskId: 'T-01', mode: 'detail' },
    });
    const updated = dispatchSnapshot(state, nextSnapshot());
    expect(updated.drawer).toBeNull();
  });

  it('keeps transient dialogs', () => {
    for (const dialog of [
      { kind: 'add-project' } as const,
      { kind: 'info', title: 't', message: 'm' } as const,
      { kind: 'credential', connectorKind: 'apifox' } as const,
      { kind: 'skill-content', skillId: 'story-clarify' } as const,
      { kind: 'skill-upload', fileName: 'a.json', content: '{}', preview: null, loading: false, error: null } as const,
      {
        kind: 'confirm',
        title: 't',
        description: 'd',
        confirmLabel: 'ok',
        action: { type: 'removeProject', projectId: 'p-panda' },
      } as const,
    ]) {
      const state = stateWith({ dialog });
      expect(dispatchSnapshot(state, nextSnapshot()).dialog).toEqual(dialog);
    }
  });

  it('invalidates dialogs anchored to missing projects or iterations', () => {
    const binding = { kind: 'binding', projectId: 'p-panda' } as const;
    expect(dispatchSnapshot(stateWith({ dialog: binding }), nextSnapshot()).dialog).toEqual(binding);
    expect(
      dispatchSnapshot(stateWith({ dialog: { kind: 'binding', projectId: 'p-gone' } }), nextSnapshot()).dialog,
    ).toBeNull();

    const recovery = { kind: 'recovery-config', iterationId: 'it-712374811' } as const;
    expect(dispatchSnapshot(stateWith({ dialog: recovery }), nextSnapshot()).dialog).toEqual(recovery);
    expect(
      dispatchSnapshot(stateWith({ dialog: { kind: 'recovery-config', iterationId: 'it-gone' } }), nextSnapshot())
        .dialog,
    ).toBeNull();

    const log = { kind: 'log', iterationId: 'it-712374811', title: '日志' } as const;
    expect(dispatchSnapshot(stateWith({ dialog: log }), nextSnapshot()).dialog).toEqual(log);
    expect(
      dispatchSnapshot(stateWith({ dialog: { kind: 'log', iterationId: 'it-gone', title: '日志' } }), nextSnapshot())
        .dialog,
    ).toBeNull();
  });
});

describe('stream actions', () => {
  it('stores stream errors and stops loading', () => {
    const state = stateWith({ loading: true });
    const updated = appReducer(state, { type: 'stream-error', message: 'boom' });
    expect(updated.streamError).toBe('boom');
    expect(updated.loading).toBe(false);
  });

  it('clears the stream error on ready', () => {
    const state = stateWith({ streamError: 'boom' });
    const updated = appReducer(state, { type: 'stream-ready' });
    expect(updated.streamError).toBeNull();
    expect(updated).not.toBe(state);
  });

  it('returns the same state when stream-ready has nothing to clear', () => {
    const state = stateWith();
    expect(appReducer(state, { type: 'stream-ready' })).toBe(state);
  });
});

describe('navigation, drawer, dialog, busy and settings actions', () => {
  it('resets drawer and dialog on navigation and keeps the active reminder', () => {
    const reminder = {
      id: 'ntf-1',
      iterationId: 'it-712374811',
      projectId: 'p-panda',
      stage: 'design' as const,
      title: 't',
      body: 'b',
      at: '2026-12-29T05:00:00.000Z',
    };
    const state = stateWith({
      route: { page: 'workbench', projectId: 'p-panda', iterationId: 'it-712374811' },
      drawer: { kind: 'task', taskId: 'T-01', mode: 'detail' },
      dialog: { kind: 'info', title: 't', message: 'm' },
      activeReminder: reminder,
      settingsSection: 'skills',
    });
    const updated = appReducer(state, { type: 'navigate', route: { page: 'reminders' } });
    expect(updated.route).toEqual({ page: 'reminders' });
    expect(updated.drawer).toBeNull();
    expect(updated.dialog).toBeNull();
    expect(updated.settingsSection).toBe('skills');
    expect(updated.activeReminder).toBe(reminder);
  });

  it('updates the settings section when navigating to settings', () => {
    const state = stateWith({ settingsSection: 'skills' });
    const explicit = appReducer(state, {
      type: 'navigate',
      route: { page: 'settings', section: 'reminders' },
    });
    expect(explicit.settingsSection).toBe('reminders');
    const bare = appReducer(state, { type: 'navigate', route: { page: 'settings' } });
    expect(bare.settingsSection).toBe('connectors');
  });

  it('opens and closes drawers and dialogs', () => {
    const state = stateWith();
    const withDrawer = appReducer(state, {
      type: 'open-drawer',
      drawer: { kind: 'task', taskId: 'T-01', mode: 'accept' },
    });
    expect(withDrawer.drawer).toEqual({ kind: 'task', taskId: 'T-01', mode: 'accept' });
    expect(appReducer(withDrawer, { type: 'close-drawer' }).drawer).toBeNull();

    const dialog: DialogState = { kind: 'info', title: 't', message: 'm' };
    const withDialog = appReducer(state, { type: 'open-dialog', dialog });
    expect(withDialog.dialog).toEqual(dialog);
    expect(appReducer(withDialog, { type: 'close-dialog' }).dialog).toBeNull();
  });

  it('tracks busy keys without redundant updates', () => {
    const state = stateWith();
    const busy = appReducer(state, { type: 'set-busy', key: 'T-01', busy: true });
    expect(busy.busy).toEqual({ 'T-01': true });
    expect(appReducer(busy, { type: 'set-busy', key: 'T-01', busy: true })).toBe(busy);

    const both = appReducer(busy, { type: 'set-busy', key: 'T-02', busy: true });
    expect(both.busy).toEqual({ 'T-01': true, 'T-02': true });
    const cleared = appReducer(both, { type: 'set-busy', key: 'T-01', busy: false });
    expect(cleared.busy).toEqual({ 'T-02': true });
    expect(appReducer(cleared, { type: 'set-busy', key: 'T-01', busy: false })).toBe(cleared);
    expect(state.busy).toEqual({});
  });

  it('updates the settings route and section from set-settings-section', () => {
    const onSettings = stateWith({ route: { page: 'settings', section: 'connectors' } });
    const updated = appReducer(onSettings, { type: 'set-settings-section', section: 'self-check' });
    expect(updated.settingsSection).toBe('self-check');
    expect(updated.route).toEqual({ page: 'settings', section: 'self-check' });

    const elsewhere = stateWith({ route: { page: 'projects' } });
    const updatedElsewhere = appReducer(elsewhere, { type: 'set-settings-section', section: 'reminders' });
    expect(updatedElsewhere.settingsSection).toBe('reminders');
    expect(updatedElsewhere.route).toEqual({ page: 'projects' });
  });
});

describe('wizard actions', () => {
  it('initializes, patches, steps and clears the wizard', () => {
    const initial = stateWith();
    const started = appReducer(initial, { type: 'wizard-init', wizard: wizard() });
    expect(started.wizard).toEqual(wizard());

    const patched = appReducer(started, { type: 'wizard-patch', patch: { step: 3 } });
    expect(patched.wizard).toEqual({ ...wizard(), step: 3 });

    const nextPatch = appReducer(started, {
      type: 'wizard-patch',
      patch: { apiMode: 'real', apiSource: 'feishu-doc', storiesError: 'failed' },
    });
    expect(nextPatch.wizard).toMatchObject({
      apiMode: 'real',
      apiSource: 'feishu-doc',
      storiesError: 'failed',
      projectId: 'p-panda',
    });

    const stepped = appReducer(started, { type: 'wizard-step', step: 4 });
    expect(stepped.wizard?.step).toBe(4);
    expect(appReducer(stepped, { type: 'wizard-clear' }).wizard).toBeNull();
  });

  it('ignores patch and step actions without a wizard', () => {
    const state = stateWith();
    expect(appReducer(state, { type: 'wizard-patch', patch: { step: 2 } })).toBe(state);
    expect(appReducer(state, { type: 'wizard-step', step: 2 })).toBe(state);
  });
});

describe('reminder actions', () => {
  const reminder = {
    id: 'ntf-1',
    iterationId: 'it-712374811',
    projectId: 'p-panda',
    stage: 'design' as const,
    title: '页面设计已完成',
    body: 'b',
    actionLabel: '查看设计',
    at: '2026-12-29T05:00:00.000Z',
  };

  it('shows and dismisses a reminder', () => {
    const state = stateWith();
    const shown = appReducer(state, { type: 'reminder-show', reminder });
    expect(shown.activeReminder).toEqual(reminder);
    const dismissed = appReducer(shown, { type: 'reminder-dismiss', id: 'ntf-1' });
    expect(dismissed.activeReminder).toBeNull();
    expect(dismissed.reminderDismissed).toEqual({ 'ntf-1': true });
  });

  it('keeps an unrelated active reminder when dismissing another id', () => {
    const state = stateWith({ activeReminder: reminder });
    const dismissed = appReducer(state, { type: 'reminder-dismiss', id: 'other' });
    expect(dismissed.activeReminder).toEqual(reminder);
    expect(dismissed.reminderDismissed).toEqual({ other: true });
  });

  it('dismisses gracefully when no reminder is active', () => {
    const state = stateWith();
    const dismissed = appReducer(state, { type: 'reminder-dismiss', id: 'ntf-1' });
    expect(dismissed.activeReminder).toBeNull();
    expect(dismissed.reminderDismissed).toEqual({ 'ntf-1': true });
  });
});

describe('default action', () => {
  it('returns the state unchanged for unknown actions', () => {
    const state = stateWith();
    expect(appReducer(state, { type: 'not-a-real-action' } as unknown as AppAction)).toBe(state);
  });
});

describe('selectors', () => {
  const state = stateWith();

  it('currentProject follows project, wizard and workbench routes', () => {
    expect(currentProject(state)).toBeNull();
    for (const route of [
      { page: 'project', projectId: 'p-panda' },
      { page: 'wizard', projectId: 'p-panda', step: 2 },
      { page: 'workbench', projectId: 'p-panda', iterationId: 'it-712374811' },
    ] as AppRoute[]) {
      expect(currentProject({ ...state, route })?.id).toBe('p-panda');
    }
    expect(currentProject({ ...state, route: { page: 'project', projectId: 'missing' } })).toBeNull();
    expect(currentProject({ ...state, snapshot: null })).toBeNull();
  });

  it('currentIteration only resolves on a workbench route', () => {
    const workbench: AppRoute = {
      page: 'workbench',
      projectId: 'p-panda',
      iterationId: 'it-712374811',
    };
    expect(currentIteration({ ...state, route: workbench })?.id).toBe('it-712374811');
    expect(currentIteration(state)).toBeNull();
    expect(currentIteration({ ...state, route: { ...workbench, iterationId: 'missing' } })).toBeNull();
    expect(currentIteration({ ...state, route: workbench, snapshot: null })).toBeNull();
  });

  it('currentTask resolves from the open drawer and current iteration', () => {
    const workbench: AppRoute = {
      page: 'workbench',
      projectId: 'p-panda',
      iterationId: 'it-712374811',
    };
    expect(currentTask(state)).toBeNull();
    const open = stateWith({
      route: workbench,
      drawer: { kind: 'task', taskId: 'T-02', mode: 'detail' },
    });
    expect(currentTask(open)?.taskId).toBe('T-02');
    expect(currentTask({ ...open, drawer: { kind: 'task', taskId: 'T-99', mode: 'detail' } })).toBeNull();
    expect(currentTask({ ...open, route: { page: 'projects' } })).toBeNull();
  });

  it('activeIterationNode prefers the route node and falls back to the stage', () => {
    const workbench: AppRoute = {
      page: 'workbench',
      projectId: 'p-panda',
      iterationId: 'it-712374811',
      node: 'submit',
    };
    expect(activeIterationNode({ ...state, route: workbench })).toBe('submit');
    expect(activeIterationNode({ ...state, route: { ...workbench, node: undefined } })).toBe('clarify');
    expect(activeIterationNode(state)).toBeNull();
    expect(activeIterationNode({ ...state, snapshot: null })).toBeNull();
  });

  it('settingsOf returns the snapshot settings', () => {
    expect(settingsOf(state)).toBe(snapshot.settings);
    expect(settingsOf({ ...state, snapshot: null })).toBeNull();
  });

  it('applyTaskPatchLocally merges without mutating the original task', () => {
    const task = snapshot.iterations[0].tasks[0];
    const patched = applyTaskPatchLocally(task, { title: '新标题', estimateHours: 5 });
    expect(patched.title).toBe('新标题');
    expect(patched.estimateHours).toBe(5);
    expect(patched.taskId).toBe(task.taskId);
    expect(task.title).not.toBe('新标题');
  });

  it('hasBranchConflict detects another active iteration on the same project branch', () => {
    expect(hasBranchConflict(null, 'p-panda', 'feature/712374811-product-filter')).toBe(false);
    expect(hasBranchConflict(snapshot, 'p-panda', 'feature/712374811-product-filter')).toBe(true);
    expect(hasBranchConflict(snapshot, 'p-panda', 'feature/712374811-product-filter', 'it-712374811')).toBe(false);
    expect(hasBranchConflict(snapshot, 'p-panda', 'feature/712374811-product-filter', 'it-712374788')).toBe(true);
    // Completed iterations never conflict.
    const completed = snapshot.iterations.find((iteration) => iteration.status === 'completed')!;
    expect(hasBranchConflict(snapshot, completed.projectId, completed.developmentBranch)).toBe(false);
    expect(hasBranchConflict(snapshot, 'p-panda', 'feature/unknown-branch')).toBe(false);
    expect(hasBranchConflict(snapshot, 'p-data', 'feature/712374811-product-filter')).toBe(false);
  });
});
