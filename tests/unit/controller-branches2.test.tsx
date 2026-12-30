import { useEffect } from 'react';
import { act, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { messageOf, useAppController, type AppController } from '../../src/client/state/useAppController';
import { MockStoryPilotApi } from '../../src/client/lib/mockApi';
import { API_FILES, createFixedDemoSnapshot, fixtureSha, type DemoScenario } from '../../src/client/lib/fixtures';
import type { AppRoute } from '../../src/client/lib/route';
import type {
  Iteration,
  NotificationRecord,
  ProjectProbe,
  Snapshot,
  SnapshotFrame,
  StoryPilotApi,
  VerifyResult,
} from '../../src/client/types';
import { StoryPilotApiError } from '../../src/client/types';

/* ------------------------------------------------------------------ controller harness */

interface SetupOptions {
  scenario?: DemoScenario;
  snapshot?: Snapshot;
  route?: AppRoute;
  syncHash?: boolean;
  overrides?: Record<string, unknown>;
}

async function setup(options: SetupOptions = {}) {
  const snapshot = options.snapshot ?? createFixedDemoSnapshot(options.scenario ?? 'clarify');
  const base = new MockStoryPilotApi(snapshot);
  let api: StoryPilotApi = base;
  if (options.overrides) {
    api = new Proxy(base as unknown as Record<string, unknown>, {
      get(target, prop) {
        if (typeof prop === 'string' && options.overrides && prop in options.overrides) {
          const value = options.overrides[prop];
          return typeof value === 'function' ? value : () => Promise.resolve(value);
        }
        const value = target[prop as string];
        return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
      },
    }) as unknown as StoryPilotApi;
  }
  const route = options.route ?? { page: 'projects' };
  const syncHash = options.syncHash ?? false;
  const ref: { current: AppController | null } = { current: null };
  function Harness() {
    const controller = useAppController(api, {
      initialSnapshot: snapshot,
      initialRoute: route,
      syncHash,
    });
    useEffect(() => {
      ref.current = controller;
    });
    return null;
  }
  const utils = render(<Harness />);
  await act(async () => {
    await Promise.resolve();
  });
  const controller = () => {
    if (!ref.current) throw new Error('controller not ready');
    return ref.current;
  };
  return { base, api, controller, ref, snapshot, ...utils };
}

async function call<T>(fn: () => Promise<T> | T): Promise<T> {
  let result!: T;
  await act(async () => {
    result = await fn();
  });
  return result;
}

beforeEach(() => {
  window.location.hash = '';
});

afterEach(() => {
  vi.restoreAllMocks();
});

/* ------------------------------------------------------------------ messageOf branches */

describe('messageOf', () => {
  it('unwraps API errors, plain errors and raw values', () => {
    expect(messageOf(new StoryPilotApiError('x', 'api message'))).toBe('api message');
    expect(messageOf(new Error('plain error'))).toBe('plain error');
    expect(messageOf('raw string')).toBe('raw string');
    expect(messageOf(42)).toBe('42');
    const typed: StoryPilotApiError = new StoryPilotApiError('y', 'typed');
    expect(messageOf(typed)).toBe('typed');
  });
});

/* ------------------------------------------------------------------ hash routing branches */

describe('useAppController — syncHash branches', () => {
  it('pushes the hash on navigation and skips redundant updates', async () => {
    window.location.hash = '#/projects';
    const pushSpy = vi.spyOn(window.history, 'pushState');
    const host = await setup({ route: { page: 'projects' }, syncHash: true });
    const a = () => host.controller().actions;

    await act(async () => {
      a().navigate({ page: 'workbench', projectId: 'p-panda', iterationId: 'it-712374811' });
    });
    expect(pushSpy).toHaveBeenCalledTimes(1);
    expect(window.location.hash).toBe('#/projects/p-panda/iterations/it-712374811');
    // Navigating to the same route again must not push another history entry.
    await act(async () => {
      a().navigate({ page: 'workbench', projectId: 'p-panda', iterationId: 'it-712374811' });
    });
    expect(pushSpy).toHaveBeenCalledTimes(1);

    await act(async () => {
      a().navigate({ page: 'settings' });
    });
    const afterSettings = pushSpy.mock.calls.length;
    expect(window.location.hash).toBe('#/settings');

    await act(async () => {
      a().setSettingsSection('skills');
    });
    expect(pushSpy.mock.calls.length).toBe(afterSettings + 1);
    expect(window.location.hash).toBe('#/settings/skills');
    await act(async () => {
      a().setSettingsSection('skills');
    });
    expect(pushSpy.mock.calls.length).toBe(afterSettings + 1);
  });

  it('reacts to hashchange and popstate events', async () => {
    window.location.hash = '#/projects';
    const host = await setup({ route: { page: 'projects' }, syncHash: true });

    await act(async () => {
      window.location.hash = '#/projects/p-panda';
      window.dispatchEvent(new Event('hashchange'));
    });
    expect(host.controller().state.route).toEqual({ page: 'project', projectId: 'p-panda' });

    await act(async () => {
      window.dispatchEvent(new Event('popstate'));
    });
    expect(host.controller().state.route).toEqual({ page: 'project', projectId: 'p-panda' });

    await act(async () => {
      window.location.hash = '#/settings/skills';
      window.dispatchEvent(new Event('hashchange'));
    });
    expect(host.controller().state.route).toEqual({ page: 'settings', section: 'skills' });
  });
});

/* ------------------------------------------------------------------ stream lifecycle branches */

describe('useAppController — stream lifecycle branches', () => {
  it('ignores stream frames and rejections that arrive after unmount', async () => {
    const captured: {
      onFrame?: (frame: SnapshotFrame) => void;
      reject?: (reason?: unknown) => void;
    } = {};
    const pending = new Promise<void>((_resolve, reject) => {
      captured.reject = reject;
    });
    const host = await setup({
      overrides: {
        watchSnapshot: (_signal: AbortSignal, onFrame: (frame: SnapshotFrame) => void) => {
          captured.onFrame = onFrame;
          return pending;
        },
      },
    });
    const frame: SnapshotFrame = {
      type: 'snapshot',
      rev: 1,
      at: '2026-12-29T00:00:00.000Z',
      snapshot: createFixedDemoSnapshot('empty'),
    };
    const stateBefore = host.controller().state;
    host.unmount();
    await act(async () => {
      captured.onFrame?.(frame);
      captured.reject?.(new Error('late failure'));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(captured.onFrame).toBeDefined();
    expect(host.controller().state).toBe(stateBefore);
  });
});

/* ------------------------------------------------------------------ run de-duplication */

describe('useAppController — concurrent runs', () => {
  it('returns false when the same action key is already running', async () => {
    const snapshot = createFixedDemoSnapshot('clarify');
    let resolveStart!: (iteration: Iteration) => void;
    const pending = new Promise<Iteration>((resolve) => {
      resolveStart = resolve;
    });
    const host = await setup({ overrides: { startClarify: () => pending } });
    const actions = host.controller().actions;
    let first!: Promise<boolean>;
    let second!: Promise<boolean>;
    await act(async () => {
      first = actions.startClarify('it-712374811');
      second = actions.startClarify('it-712374811');
      await Promise.resolve();
    });
    await expect(second).resolves.toBe(false);
    resolveStart(structuredClone(snapshot.iterations[0]));
    await act(async () => {
      await expect(first).resolves.toBe(true);
    });
    // Once the first run settles the key is released and can run again.
    expect(await call(() => actions.startClarify('it-712374811'))).toBe(true);
  });
});

/* ------------------------------------------------------------------ navigation helper branches */

describe('useAppController — navigation helpers', () => {
  it('handles workbench, settings, node, wizard-step and cancel from other routes', async () => {
    const host = await setup({ route: { page: 'projects' } });
    const a = () => host.controller().actions;

    await act(async () => {
      a().openWorkbench('p-panda', 'it-712374811');
    });
    expect(host.controller().state.route).toEqual({
      page: 'workbench',
      projectId: 'p-panda',
      iterationId: 'it-712374811',
    });

    await act(async () => {
      a().openNode('api');
    });
    expect(host.controller().state.route).toEqual({
      page: 'workbench',
      projectId: 'p-panda',
      iterationId: 'it-712374811',
      node: 'api',
    });

    await act(async () => {
      a().goSettings();
    });
    expect(host.controller().state.route).toEqual({ page: 'settings' });

    // Node and wizard-step actions are no-ops outside their routes.
    await act(async () => {
      a().openNode('api');
      a().goWizardStep(2);
    });
    expect(host.controller().state.route).toEqual({ page: 'settings' });

    await act(async () => {
      a().cancelWizard();
    });
    expect(host.controller().state.route).toEqual({ page: 'projects' });
  });

  it('falls back to default wizard values when the project is unknown', async () => {
    const host = await setup({ route: { page: 'projects' } });
    const a = () => host.controller().actions;

    await act(async () => {
      a().openWizard('missing-project');
    });
    expect(host.controller().state.route).toEqual({
      page: 'wizard',
      projectId: 'missing-project',
      step: 1,
    });
    expect(host.controller().state.wizard).toMatchObject({
      projectId: 'missing-project',
      agent: 'codex',
      developmentBranch: 'main',
      targetBranch: 'qa',
      mockPrefix: '/mock/',
      realPrefix: '/api/',
      referenceFiles: [],
    });

    await act(async () => {
      a().goProjects();
      a().startWizard('missing-other');
    });
    expect(host.controller().state.wizard).toMatchObject({
      projectId: 'missing-other',
      agent: 'codex',
      developmentBranch: 'main',
      targetBranch: 'qa',
      mockPrefix: '/mock/',
      realPrefix: '/api/',
      referenceFiles: [],
    });
  });

  it('builds confirmation dialogs for unknown project and iteration ids', async () => {
    const host = await setup();
    const a = () => host.controller().actions;

    await act(async () => {
      a().requestRemoveProject('missing-project');
    });
    const removeDialog = host.controller().state.dialog;
    expect(removeDialog?.kind).toBe('confirm');
    if (removeDialog?.kind === 'confirm') {
      expect(removeDialog.description).toContain('missing-project');
      expect(removeDialog.action).toEqual({ type: 'removeProject', projectId: 'missing-project' });
    }

    await act(async () => {
      a().requestCancelIteration('missing-iteration');
    });
    const cancelDialog = host.controller().state.dialog;
    expect(cancelDialog?.kind).toBe('confirm');
    if (cancelDialog?.kind === 'confirm') {
      expect(cancelDialog.description).toContain('missing-iteration');
      expect(cancelDialog.action).toEqual({ type: 'cancelIteration', iterationId: 'missing-iteration' });
    }
  });
});

/* ------------------------------------------------------------------ verification result branches */

describe('useAppController — verification result shapes', () => {
  it('handles every verifyBinding result shape', async () => {
    const results: VerifyResult[] = [
      { ok: true, message: 'ok', detail: 'detail' },
      { ok: true, message: 'ok' },
      { ok: false, message: 'bad', detail: 'why' },
      { ok: false, message: 'bad' },
    ];
    const host = await setup({
      overrides: {
        verifyBinding: async (): Promise<VerifyResult> => results.shift() as VerifyResult,
      },
    });
    for (let index = 0; index < 4; index += 1) {
      expect(await call(() => host.controller().actions.verifyBinding('p-panda'))).toBe(true);
    }
    expect(results).toHaveLength(0);
  });

  it('handles every verifyConnector result shape', async () => {
    const results: VerifyResult[] = [
      { ok: true, message: 'ok', detail: 'detail' },
      { ok: true, message: 'ok' },
      { ok: false, message: 'bad', detail: 'why' },
      { ok: false, message: 'bad' },
    ];
    const host = await setup({
      overrides: {
        verifyConnector: async (): Promise<VerifyResult> => results.shift() as VerifyResult,
      },
    });
    for (let index = 0; index < 4; index += 1) {
      expect(await call(() => host.controller().actions.verifyConnector('apifox'))).toBe(true);
    }
    expect(results).toHaveLength(0);
  });

  it('reports failed global Feishu imports', async () => {
    const host = await setup({
      overrides: {
        importGlobalFeishu: async (): Promise<VerifyResult> => ({ ok: false, message: '导入失败' }),
      },
    });
    expect(await call(() => host.controller().actions.importGlobalFeishu())).toBe(true);
  });
});

/* ------------------------------------------------------------------ action result variations */

describe('useAppController — action result variations', () => {
  it('handles updateTask results without the edited task and approveTask without pending tasks', async () => {
    const snapshot = createFixedDemoSnapshot('clarify');
    const stripped = structuredClone(snapshot.iterations[0]);
    stripped.tasks = [];
    const stripHost = await setup({ overrides: { updateTask: async () => stripped } });
    expect(await call(() => stripHost.controller().actions.updateTask('it-712374811', 'T-02', { title: 'x' }))).toBe(
      true,
    );

    const allApprovedWaiting = structuredClone(snapshot.iterations[0]);
    allApprovedWaiting.stages.clarify!.status = 'waiting';
    for (const task of allApprovedWaiting.tasks) task.approval = 'approved';
    const waitHost = await setup({ overrides: { approveTask: async () => allApprovedWaiting } });
    expect(await call(() => waitHost.controller().actions.approveTask('it-712374811', 'T-01'))).toBe(true);

    const realHost = await setup({ scenario: 'clarify' });
    expect(await call(() => realHost.controller().actions.approveTask('it-712374811', 'T-02'))).toBe(true);
    expect(await call(() => realHost.controller().actions.approveTask('it-712374811', 'T-03'))).toBe(true);
    expect(
      realHost.controller().state.snapshot?.iterations.find((i) => i.id === 'it-712374811')?.stages.clarify?.status,
    ).toBe('passed');
  });

  it('handles aggregate action result variations', async () => {
    const snapshot = createFixedDemoSnapshot('clarify');

    const pendingIteration = structuredClone(snapshot.iterations[0]);
    pendingIteration.tasks[0].approval = 'pending';
    const pendingHost = await setup({ overrides: { approveAllTasks: async () => pendingIteration } });
    expect(await call(() => pendingHost.controller().actions.approveAllTasks('it-712374811'))).toBe(true);

    const failedIteration = structuredClone(snapshot.iterations[0]);
    failedIteration.tasks[0].execution = {
      status: 'implemented',
      feishuTaskStatus: 'failed',
      feishuTaskError: 'x',
    };
    const syncHost = await setup({ overrides: { syncFeishuTasks: async () => failedIteration } });
    expect(await call(() => syncHost.controller().actions.syncFeishuTasks('it-712374811'))).toBe(true);

    const noBranchIteration = structuredClone(snapshot.iterations[0]);
    noBranchIteration.validationBranch = null;
    const acceptHost = await setup({ overrides: { startAcceptance: async () => noBranchIteration } });
    expect(await call(() => acceptHost.controller().actions.startAcceptance('it-712374811'))).toBe(true);

    const runningIteration = structuredClone(snapshot.iterations[0]);
    runningIteration.tasks[0].selfCheck = {
      source: 'project',
      maxRounds: 3,
      status: 'running',
      rounds: [],
      residual: [],
    };
    const checkHost = await setup({ overrides: { startSelfCheck: async () => runningIteration } });
    expect(await call(() => checkHost.controller().actions.startSelfCheck('it-712374811'))).toBe(true);
  });

  it('walks acceptance to completion and reports the final pass', async () => {
    const host = await setup({ scenario: 'accept' });
    const a = () => host.controller().actions;
    expect(await call(() => a().retryTask('it-712374811', 'T-04'))).toBe(true);
    expect(await call(() => a().submitAcceptance('it-712374811', 'T-02', true))).toBe(true);
    expect(await call(() => a().submitAcceptance('it-712374811', 'T-03', true))).toBe(true);
    expect(await call(() => a().submitAcceptance('it-712374811', 'T-04', true))).toBe(true);
    expect(
      host.controller().state.snapshot?.iterations.find((i) => i.id === 'it-712374811')?.stages.accept?.status,
    ).toBe('passed');
  });
});

/* ------------------------------------------------------------------ dialog / skill / log branches */

describe('useAppController — dialogs, skills and logs', () => {
  it('builds skill confirmation dialogs and opens skill/log dialogs without optional args', async () => {
    const host = await setup();
    const a = () => host.controller().actions;

    await act(async () => {
      a().requestRestoreSkillDefault('nope' as never);
    });
    const restoreDialog = host.controller().state.dialog;
    expect(restoreDialog?.kind).toBe('confirm');
    if (restoreDialog?.kind === 'confirm') {
      expect(restoreDialog.description).toContain('nope');
      expect(restoreDialog.description).toContain('v?');
    }

    await act(async () => {
      a().closeDialog();
      a().requestRollbackSkill('nope' as never);
    });
    const rollbackDialog = host.controller().state.dialog;
    expect(rollbackDialog?.kind).toBe('confirm');
    if (rollbackDialog?.kind === 'confirm') {
      expect(rollbackDialog.description).toBe('将 nope 回退到上一覆盖版本。');
    }

    await act(async () => {
      a().closeDialog();
      a().requestRollbackSkill('api-apifox');
    });
    const noPrevDialog = host.controller().state.dialog;
    expect(noPrevDialog?.kind).toBe('confirm');
    if (noPrevDialog?.kind === 'confirm') {
      expect(noPrevDialog.description).toBe('将 Apifox API 接口实现 回退到上一覆盖版本。');
    }

    await act(async () => {
      a().closeDialog();
    });
    expect(await call(() => a().openSkillContent('story-clarify'))).toBe(true);
    const skillDialog = host.controller().state.dialog;
    expect(skillDialog?.kind).toBe('skill-content');
    if (skillDialog?.kind === 'skill-content') {
      expect(skillDialog.version).toBeUndefined();
      expect('version' in skillDialog).toBe(false);
    }

    expect(await call(() => a().openSkillContent('story-clarify', '1.4.0'))).toBe(true);
    const versionedDialog = host.controller().state.dialog;
    expect(versionedDialog?.kind).toBe('skill-content');
    if (versionedDialog?.kind === 'skill-content') {
      expect(versionedDialog.version).toBe('1.4.0');
      expect('version' in versionedDialog).toBe(true);
    }

    expect(await call(() => a().openLog('it-712374811', '运行日志'))).toBe(true);
    const logDialog = host.controller().state.dialog;
    expect(logDialog?.kind).toBe('log');
    if (logDialog?.kind === 'log') {
      expect(logDialog.relPath).toBeUndefined();
      expect('relPath' in logDialog).toBe(false);
    }
  });

  it('returns early from confirmSkillUpload unless a valid upload dialog is open', async () => {
    const host = await setup();
    const a = () => host.controller().actions;

    expect(await call(() => a().confirmSkillUpload())).toBe(true);
    expect(host.controller().state.dialog).toBeNull();

    await act(async () => {
      host.controller().dispatch({
        type: 'open-dialog',
        dialog: { kind: 'info', title: '提示', message: '详情' },
      });
    });
    expect(await call(() => a().confirmSkillUpload())).toBe(true);
    expect(host.controller().state.dialog?.kind).toBe('info');

    await act(async () => {
      host.controller().dispatch({
        type: 'open-dialog',
        dialog: {
          kind: 'skill-upload',
          fileName: 'skill.json',
          content: '{}',
          preview: null,
          loading: true,
          error: null,
        },
      });
    });
    expect(await call(() => a().confirmSkillUpload())).toBe(true);
    expect(host.controller().state.dialog?.kind).toBe('skill-upload');
  });

  it('ignores reminderAction without an active reminder', async () => {
    const host = await setup();
    expect(host.controller().state.activeReminder).toBeNull();
    await expect(call(() => host.controller().actions.reminderAction())).resolves.toBeUndefined();
    expect(host.controller().state.route).toEqual({ page: 'projects' });
  });

  it('handles removeBinding and unknown confirm dialog actions', async () => {
    const host = await setup();
    const a = () => host.controller().actions;

    await act(async () => {
      host.controller().dispatch({
        type: 'open-dialog',
        dialog: {
          kind: 'confirm',
          title: '解除绑定？',
          description: '解除绑定',
          confirmLabel: '解除',
          action: { type: 'removeBinding', projectId: 'p-panda' },
        },
      });
    });
    await expect(call(() => a().confirmDialogAction())).resolves.toBeUndefined();
    expect(host.controller().state.dialog?.kind).toBe('confirm');

    await act(async () => {
      host.controller().dispatch({
        type: 'open-dialog',
        dialog: {
          kind: 'confirm',
          title: '未知动作',
          description: '未知动作',
          confirmLabel: '确定',
          action: { type: 'mystery' } as never,
        },
      });
    });
    await expect(call(() => a().confirmDialogAction())).resolves.toBeUndefined();
    expect(host.controller().state.dialog?.kind).toBe('confirm');
  });
});

/* ------------------------------------------------------------------ wizard route effect */

describe('useAppController — wizard re-entry effect', () => {
  it('rebuilds the wizard draft with step 1 when the route has no step', async () => {
    const host = await setup({ route: { page: 'wizard', projectId: 'p-panda' } });
    await act(async () => {
      await Promise.resolve();
    });
    expect(host.controller().state.wizard).toMatchObject({
      projectId: 'p-panda',
      step: 1,
      agent: 'codex',
      developmentBranch: 'main',
      targetBranch: 'qa',
      mockPrefix: '/mock/',
      realPrefix: '/api/',
    });
  });

  it('uses the step from the wizard route when present', async () => {
    const host = await setup({ route: { page: 'wizard', projectId: 'p-panda', step: 3 } });
    await act(async () => {
      await Promise.resolve();
    });
    expect(host.controller().state.wizard?.step).toBe(3);
  });
});

/* ================================================================== mockApi branch gaps */

function snapshotOf(scenario: DemoScenario = 'clarify'): Snapshot {
  return structuredClone(createFixedDemoSnapshot(scenario));
}

function apiFrom(mutator?: (snapshot: Snapshot) => void, scenario: DemoScenario = 'clarify'): MockStoryPilotApi {
  const snapshot = snapshotOf(scenario);
  mutator?.(snapshot);
  return new MockStoryPilotApi(snapshot);
}

async function expectError(promise: Promise<unknown>, code: string): Promise<void> {
  const outcome = await promise.then(
    () => {
      throw new Error('Expected the call to reject');
    },
    (reason: unknown) => reason,
  );
  expect(outcome).toBeInstanceOf(StoryPilotApiError);
  expect((outcome as StoryPilotApiError).code).toBe(code);
}

function createInput(overrides: Record<string, unknown> = {}) {
  return {
    projectId: 'p-panda',
    workItemId: '712374950',
    title: '新需求',
    prdUrl: 'https://chapanda.feishu.cn/docx/NewPrd',
    agent: 'codex',
    developmentBranch: 'main',
    targetBranch: 'qa',
    apiSource: 'apifox',
    apiMode: 'mock',
    ...overrides,
  } as Parameters<MockStoryPilotApi['createIteration']>[0];
}

describe('MockStoryPilotApi — constructor upload seeding branches', () => {
  it('tolerates snapshots without settings', () => {
    const snapshot = snapshotOf('clarify') as unknown as Record<string, unknown>;
    delete snapshot.settings;
    expect(() => new MockStoryPilotApi(snapshot as unknown as Snapshot)).not.toThrow();
  });

  it('seeds upload history for overridden skills with and without a previous version', () => {
    const snapshot = snapshotOf('clarify');
    const template = snapshot.settings.skills[0];
    snapshot.settings.skills = [
      {
        ...template,
        skillId: 'story-clarify',
        source: 'upload',
        version: '2.0.0',
        previousVersion: null,
        updatedAt: null,
      },
      {
        ...template,
        skillId: 'api-apifox',
        source: 'upload',
        version: '2.1.0',
        previousVersion: '2.0.0',
        updatedAt: null,
      },
    ];
    const api = new MockStoryPilotApi(snapshot);
    // story-clarify only has the current upload (no previous version entry).
    expect(api.getSnapshot().settings.skills).toHaveLength(2);
  });
});

describe('MockStoryPilotApi — watchSnapshot and pushNotification fallbacks', () => {
  it('accepts a watchSnapshot call without an abort signal', () => {
    const api = apiFrom();
    const frames: SnapshotFrame[] = [];
    (
      api as unknown as {
        watchSnapshot: (signal: AbortSignal | undefined, onFrame: (frame: SnapshotFrame) => void) => void;
      }
    ).watchSnapshot(undefined, (frame) => frames.push(frame));
    expect(frames).toHaveLength(1);
    expect(frames[0].type).toBe('snapshot');
  });

  it('applies defaults when pushNotification receives a minimal partial', () => {
    const api = apiFrom();
    const push = (
      api as unknown as {
        pushNotification: (draft: Snapshot, partial: Record<string, unknown>) => NotificationRecord | undefined;
      }
    ).pushNotification.bind(api);

    const draft = snapshotOf('clarify');
    draft.notifications = [];
    const record = push(draft, {});
    expect(record).toMatchObject({
      iterationId: '',
      projectId: '',
      projectTitle: '',
      storyTitle: '',
      workItemId: '',
      stage: 'clarify',
      kind: 'done',
      title: '需求领航员提醒',
      body: '',
      actionLabel: null,
    });
    expect(record?.dedupeKey).toBe('undefined:clarify:1:done');

    const draftWithIteration = snapshotOf('clarify');
    draftWithIteration.notifications = [];
    draftWithIteration.iterations[0].stage = undefined as never;
    draftWithIteration.iterations[0].stages = {};
    const record2 = push(draftWithIteration, {
      iterationId: 'it-712374811',
      kind: 'waiting',
      title: '标题',
      body: '正文',
      actionLabel: '查看',
    });
    expect(record2).toMatchObject({
      iterationId: 'it-712374811',
      projectId: 'p-panda',
      projectTitle: 'panda-claw-web',
      storyTitle: '商品筛选与 SKU 弹窗',
      workItemId: '712374811',
      stage: 'clarify',
      kind: 'waiting',
      title: '标题',
      body: '正文',
      actionLabel: '查看',
    });
    expect(record2?.dedupeKey).toBe('it-712374811:clarify:1:waiting');
  });
});

describe('MockStoryPilotApi — project probe / addProject fallbacks', () => {
  it('fills null trellis version and current branch when the probe omits them', async () => {
    const api = apiFrom();
    const baseProbe = await api.probeProject('D:/chapanda-project/extra');
    const probe: ProjectProbe = {
      ...baseProbe,
      trellisVersion: undefined,
      currentBranch: undefined,
    };
    api.probeProject = async () => probe;
    const created = await api.addProject('D:/chapanda-project/extra');
    expect(created.trellisVersion).toBeNull();
    expect(created.currentBranch).toBeNull();
  });
});

describe('MockStoryPilotApi — createIteration fallbacks', () => {
  it('uses the default Feishu project key and the builtin self-check baseline', async () => {
    const api = apiFrom((snapshot) => {
      snapshot.projects[0].binding = null;
      snapshot.projects[0].selfCheckPrompt = null;
      snapshot.settings.globalSelfCheckPrompt = null;
    });
    const created = await api.createIteration(createInput());
    expect(created.url).toBe('https://project.feishu.cn/chapanda_project/story/detail/712374950');
    expect(created.config.selfCheck).toMatchObject({
      source: 'builtin',
      projectPrompt: null,
      globalPrompt: null,
    });
    expect(created.config.selfCheck.promptSha256).toBe(fixtureSha(created.config.selfCheck.builtinPrompt));
  });
});

describe('MockStoryPilotApi — validation and feedback fallbacks', () => {
  it('rejects rejecting a task after clarification is frozen', async () => {
    const api = apiFrom(undefined, 'design');
    await expectError(api.rejectTask('it-712374811', 'T-01', '需要修改'), 'clarify_locked');
  });

  it('treats missing feedback text as empty', async () => {
    const design = apiFrom(undefined, 'design');
    await expectError(design.submitDesignFeedback('it-712374811', undefined as never), 'feedback_required');
    const apiHost = apiFrom(undefined, 'api');
    await expectError(apiHost.submitApiFeedback('it-712374811', undefined as never), 'feedback_required');
    const accept = apiFrom(undefined, 'accept');
    await expectError(accept.submitAcceptance('it-712374811', 'T-02', false, undefined as never), 'feedback_required');
  });

  it('reports a missing design artifact when designs are absent', async () => {
    const api = apiFrom((snapshot) => {
      delete snapshot.iterations[0].stages.design!.designs;
    }, 'design');
    await expectError(api.approveDesign('it-712374811', 'T-01'), 'design_not_found');
  });

  it('handles API stages without a question list', async () => {
    const api = apiFrom((snapshot) => {
      delete snapshot.iterations[0].stages.api!.questions;
    }, 'api');
    const updated = await api.submitApiFeedback('it-712374811', '重新生成');
    expect(updated.stages.api?.questions).toEqual([]);

    const other = apiFrom((snapshot) => {
      delete snapshot.iterations[0].stages.api!.questions;
    }, 'api');
    await expectError(
      other.answerApiQuestions('it-712374811', [{ questionId: 'q-1', answer: 'x' }]),
      'question_not_found',
    );
  });

  it('keeps file content unchanged when an API catalog entry has no content', async () => {
    const original = API_FILES[0].content;
    API_FILES[0].content = undefined as never;
    try {
      const api = apiFrom(undefined, 'api');
      const updated = await api.submitApiFeedback('it-712374811', '重新生成');
      expect(updated.stages.api?.files?.[0].content).toBeUndefined();
    } finally {
      API_FILES[0].content = original;
    }
  });

  it('increments rework counters from zero when the execution did not track them', async () => {
    const api = apiFrom((snapshot) => {
      const task = snapshot.iterations[0].tasks[1];
      task.execution = {
        ...(task.execution ?? {}),
        status: 'implemented',
        reworkCount: undefined,
        commits: undefined,
      };
    }, 'accept');
    const updated = await api.submitAcceptance('it-712374811', 'T-02', false, '需要返工');
    expect(updated.tasks[1].execution).toMatchObject({ reworkCount: 1, commits: 1 });
  });
});

describe('MockStoryPilotApi — self-check fallbacks', () => {
  it('creates a task self-check state when none exists yet', async () => {
    const api = apiFrom();
    const updated = await api.saveTaskSelfCheck('it-712374811', 'T-01', '专项检查');
    expect(updated.tasks[0].selfCheck).toMatchObject({
      prompt: '专项检查',
      source: 'task',
      maxRounds: 3,
      status: 'not_started',
      rounds: [],
    });
  });

  it('creates the self-check stage when the stage record is missing', async () => {
    const api = apiFrom((snapshot) => {
      delete snapshot.iterations[0].stages['self-check'];
    }, 'self-check');
    const updated = await api.startSelfCheck('it-712374811');
    expect(updated.stages['self-check']).toMatchObject({
      status: 'passed',
      gate: 'passed',
      summary: '全部任务自检通过并归档，已合回开发主分支。',
    });
    expect(updated.stage).toBe('recovery');
  });
});

describe('MockStoryPilotApi — recovery prefix fallbacks', () => {
  it('keeps changed-file summaries unchanged when a catalog entry has no summary', async () => {
    const original = API_FILES[0].summary;
    API_FILES[0].summary = undefined as never;
    try {
      const api = apiFrom(undefined, 'recovery');
      const updated = await api.recoverySwitchPrefix('it-712374811');
      expect(updated.recovery?.changedFiles?.[0].summary).toBeUndefined();
      expect(updated.recovery?.changedFiles?.[1].summary).toBe('新增请求 / 响应类型（真实前缀）');
    } finally {
      API_FILES[0].summary = original;
    }
  });
});

describe('MockStoryPilotApi — skill fallbacks', () => {
  it('falls back to the builtin skill content when no upload history exists', async () => {
    const api = apiFrom();
    delete (api as unknown as { uploads: Record<string, unknown> }).uploads['story-clarify'];
    const content = await api.readSkill('story-clarify');
    expect(content.source).toBe('builtin');
    expect(content.version).toBe('1.4.0');
    expect(content.files[0].content).toContain('skillId: story-clarify');
  });

  it('reports a missing skill when previewing a catalog skill that is absent from settings', async () => {
    const api = apiFrom((snapshot) => {
      snapshot.settings.skills = snapshot.settings.skills.filter((skill) => skill.skillId !== 'api-infer');
    });
    await expectError(
      api.previewSkillUpload({
        fileName: 'skill.json',
        content: JSON.stringify({
          skillId: 'api-infer',
          version: '1.0.0',
          entry: 'SKILL.md',
          files: { 'SKILL.md': 'x' },
        }),
      }),
      'skill_not_found',
    );
  });

  it('falls back to placeholder content for unknown skill ids', async () => {
    const api = apiFrom((snapshot) => {
      const template = snapshot.settings.skills[0];
      snapshot.settings.skills = [
        {
          ...template,
          skillId: 'unknown-skill' as never,
          name: 'Unknown',
          source: 'builtin',
          version: '2.0.0',
          builtinVersion: '1.0.0',
          previousVersion: null,
          files: ['SKILL.md'],
        },
      ];
    });
    const current = await api.readSkill('unknown-skill' as never);
    expect(current.version).toBe('2.0.0');
    expect(current.files[0].content).toBe('# Skill\n');
    const builtin = await api.readSkill('unknown-skill' as never, '1.0.0');
    expect(builtin.source).toBe('builtin');
    expect(builtin.version).toBe('1.0.0');
    expect(builtin.files[0].content).toBe('# Skill\n');
  });

  it('treats missing skill package content as invalid JSON', async () => {
    const api = apiFrom();
    const preview = await api.previewSkillUpload({ fileName: 'x.json', content: undefined as never });
    expect(preview.valid).toBe(false);
    expect(preview.errors[0]).toBe('技能包不是合法的 JSON 文件');
  });

  it('uses the generic invalid-package message when a preview has no validation errors', async () => {
    const api = apiFrom();
    const preview = await api.previewSkillUpload({
      fileName: 'skill.json',
      content: JSON.stringify({
        skillId: 'api-infer',
        version: '1.2.0',
        entry: 'SKILL.md',
        files: { 'SKILL.md': 'custom' },
      }),
    });
    expect(preview.valid).toBe(true);
    const map = (
      api as unknown as {
        previews: Map<string, { valid: boolean; errors: string[] }>;
      }
    ).previews;
    const entry = map.get(preview.previewId);
    expect(entry).toBeDefined();
    map.set(preview.previewId, { ...entry!, valid: false, errors: [] });
    await expectError(api.confirmSkillUpload(preview.previewId), 'invalid_skill_package');
  });
});

describe('MockStoryPilotApi — notification and convergence fallbacks', () => {
  it('ignores a notification that disappears while cloning', async () => {
    const api = apiFrom();
    const existing = api.getSnapshot().notifications.find((notification) => !notification.read)!;
    const vanishing = {
      ...existing,
      id: 'ntf-vanishing',
      toJSON() {
        const { id: _ignored, ...rest } = existing;
        void _ignored;
        return rest;
      },
    };
    api.getSnapshot().notifications.unshift(vanishing);
    await expect(api.markNotificationRead('ntf-vanishing')).resolves.toBeUndefined();
    expect(api.getSnapshot().notifications.some((notification) => notification.id === 'ntf-vanishing')).toBe(false);
  });

  it('creates the clarify stage record when approving all tasks without one', async () => {
    const api = apiFrom((snapshot) => {
      delete snapshot.iterations[0].stages.clarify;
    });
    const updated = await api.approveAllTasks('it-712374811');
    expect(updated.stages.clarify).toMatchObject({
      key: 'clarify',
      status: 'passed',
      gate: 'passed',
      round: 1,
    });
    expect(updated.stage).toBe('design');
  });

  it('converges when the design stage record is absent during API feedback', async () => {
    const api = apiFrom((snapshot) => {
      delete snapshot.iterations[0].stages.design;
    }, 'api');
    const updated = await api.submitApiFeedback('it-712374811', '按新契约重做');
    expect(updated.stage).toBe('accept');
    expect(updated.stages.sync?.status).toBe('passed');
    expect(updated.stages.implement?.status).toBe('passed');
  });

  it('converges when the API stage record is absent during design approval', async () => {
    const api = apiFrom((snapshot) => {
      delete snapshot.iterations[0].stages.api;
    }, 'design');
    await api.approveDesign('it-712374811', 'T-01');
    await api.approveDesign('it-712374811', 'T-02');
    const updated = await api.approveDesign('it-712374811', 'T-03');
    expect(updated.stage).toBe('accept');
    expect(updated.stages.design?.status).toBe('passed');
    expect(updated.stages.accept?.status).toBe('waiting');
  });
});
