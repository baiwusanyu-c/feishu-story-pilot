import { useEffect } from 'react';
import { act, render } from '@testing-library/react';
import { describe, it, expect } from 'vitest';
import { useAppController, type AppController } from '../../src/client/state/useAppController';
import { MockStoryPilotApi } from '../../src/client/lib/mockApi';
import { createFixedDemoSnapshot, type DemoScenario } from '../../src/client/lib/fixtures';
import type { AppRoute } from '../../src/client/lib/route';
import type { StoryPilotApi, TaskPatch } from '../../src/client/types';

const DEFAULT_ROUTE: AppRoute = {
  page: 'workbench',
  projectId: 'p-panda',
  iterationId: 'it-712374811',
  node: 'clarify',
};

interface SetupOptions {
  scenario?: DemoScenario;
  route?: AppRoute;
  overrides?: Partial<Record<string, unknown>>;
  fail?: string[];
}

async function setup(options: SetupOptions = {}) {
  const base = new MockStoryPilotApi(createFixedDemoSnapshot(options.scenario ?? 'clarify'));
  let api: StoryPilotApi = base;
  if (options.overrides || options.fail) {
    api = new Proxy(base as unknown as Record<string, unknown>, {
      get(target, prop) {
        if (typeof prop === 'string' && options.overrides && prop in options.overrides) {
          const value = options.overrides[prop];
          if (value === undefined) return undefined;
          return typeof value === 'function' ? value : () => Promise.resolve(value);
        }
        if (typeof prop === 'string' && options.fail?.includes(prop)) {
          return async () => {
            throw new Error(`${prop} failed`);
          };
        }
        const value = target[prop as string];
        return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
      },
    }) as unknown as StoryPilotApi;
  }
  const snapshot = createFixedDemoSnapshot(options.scenario ?? 'clarify');
  const route = options.route ?? DEFAULT_ROUTE;
  const ref: { current: AppController | null } = { current: null };
  function Harness() {
    const controller = useAppController(api, { initialSnapshot: snapshot, initialRoute: route, syncHash: false });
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
  return { base, api, controller, ref, ...utils };
}

async function call<T>(fn: () => Promise<T> | T): Promise<T> {
  let result!: T;
  await act(async () => {
    result = await fn();
  });
  return result;
}

describe('useAppController — success paths', () => {
  it('navigates across pages, opens drawers/dialogs, and manages the wizard draft', async () => {
    const { controller } = await setup({});
    const actionsRef = () => controller().actions;
    await act(async () => {
      actionsRef().openDrawer('T-02', 'approve');
    });
    expect(controller().state.drawer).toEqual({ kind: 'task', taskId: 'T-02', mode: 'approve' });
    await act(async () => actionsRef().closeDrawer());
    expect(controller().state.drawer).toBeNull();

    await act(async () => actionsRef().openDialog({ kind: 'info', title: 't', message: 'm' }));
    expect(controller().state.dialog?.kind).toBe('info');
    await act(async () => actionsRef().closeDialog());
    expect(controller().state.dialog).toBeNull();

    await act(async () => {
      actionsRef().goSettings('skills');
    });
    expect(controller().state.route).toEqual({ page: 'settings', section: 'skills' });
    await act(async () => actionsRef().setSettingsSection('self-check'));
    expect(controller().state.settingsSection).toBe('self-check');
    await act(async () => actionsRef().goReminders());
    expect(controller().state.route.page).toBe('reminders');
    await act(async () => actionsRef().openProject('p-panda'));
    expect(controller().state.route).toEqual({ page: 'project', projectId: 'p-panda' });
    await act(async () => actionsRef().openProject('missing'));
    expect(controller().state.route).toEqual({ page: 'project', projectId: 'missing' });
    await act(async () => actionsRef().openWorkbench('p-panda', 'it-712374811', 'accept'));
    expect(controller().state.route).toMatchObject({ page: 'workbench', node: 'accept' });
    await act(async () => actionsRef().openNode('api'));
    expect(controller().state.route).toMatchObject({ node: 'api' });
    await act(async () => actionsRef().goProjects());
    expect(controller().state.route.page).toBe('projects');

    await act(async () => actionsRef().openWizard('p-panda'));
    expect(controller().state.route.page).toBe('wizard');
    expect(controller().state.wizard?.agent).toBe('codex');
    await act(async () =>
      actionsRef().patchWizard({
        title: undefined,
        workItemId: '712374812',
        storyTitle: '新需求',
        prdUrl: 'https://x/docx/a',
      } as never),
    );
    expect(controller().state.wizard?.workItemId).toBe('712374812');
    await act(async () => actionsRef().goWizardStep(2));
    expect(controller().state.wizard?.step).toBe(2);
    await act(async () => actionsRef().cancelWizard());
    expect(controller().state.wizard).toBeNull();

    await act(async () => actionsRef().openBinding('p-panda'));
    await act(async () => actionsRef().openCredentialDialog('apifox'));
    await act(async () => actionsRef().openRecoveryConfig('it-712374811'));
    await act(async () => actionsRef().openAddProject('D:\\x'));
    await act(async () => actionsRef().openLog('it-712374811', '日志', 'iteration.json'));
    await act(async () => actionsRef().openSkillContent('story-clarify'));
    expect(controller().state.dialog?.kind).toBe('skill-content');
  });

  it('runs project config, self-check file, binding and story loading actions', async () => {
    const { controller } = await setup({});
    const a = () => controller().actions;
    expect(await call(() => a().updateProjectDefaults('p-panda', { defaults: { targetBranch: 'release' } }))).toBe(
      true,
    );
    expect(await call(() => a().saveProjectSelfCheck('p-panda', '项目级自检'))).toBe(true);
    expect(controller().state.snapshot?.projects.find((p) => p.id === 'p-panda')?.selfCheckPrompt).toBe('项目级自检');
    expect(await call(() => a().saveProjectSelfCheck('p-panda', null))).toBe(true);
    expect(await call(() => a().verifyBinding('p-panda'))).toBe(true);
    expect(await call(() => a().loadMyStories('p-panda'))).toBeUndefined();
    expect(controller().state.wizard).toBeNull();
    // loadMyStories writes into the wizard draft when one exists.
    await act(async () => a().openWizard('p-panda'));
    await call(() => a().loadMyStories('p-panda'));
    expect(controller().state.wizard?.stories.length).toBeGreaterThan(0);
    expect(
      await call(() =>
        a().saveBinding('p-panda', {
          connectorId: 'feishuProject',
          projectKey: 'chapanda_project',
          devNodeId: 'dev-node-1',
        }),
      ),
    ).toBe(true);
    // Mock has no removeBinding RPC; the action surfaces the API error as false.
    expect(await call(() => a().removeBinding('p-panda'))).toBe(false);
    // loadMyStories failure path writes the error into the wizard state.
    await act(async () => a().openWizard('p-panda'));
    await call(() => a().loadMyStories('missing-project'));
    expect(controller().state.wizard?.storiesError).toContain('项目不存在');
    expect(await call(() => a().verifyBinding('missing-project'))).toBe(false);
  });

  it('adds, removes and confirms project removal through dialogs', async () => {
    const { controller } = await setup({ route: { page: 'projects' } });
    const a = () => controller().actions;
    await act(async () => a().openAddProject());
    expect(controller().state.dialog?.kind).toBe('add-project');
    expect(await call(() => a().addProject('D:\\chapanda-project\\fresh-project'))).toBe(true);
    expect(controller().state.snapshot?.projects.some((p) => p.path === 'D:\\chapanda-project\\fresh-project')).toBe(
      true,
    );
    expect(controller().state.route.page).toBe('project');
    await act(async () => a().requestRemoveProject('p-panda'));
    expect(controller().state.dialog?.kind).toBe('confirm');
    await call(() => a().confirmDialogAction());
    expect(controller().state.snapshot?.projects.some((p) => p.id === 'p-panda')).toBe(false);
    expect(controller().state.route.page).toBe('projects');
    // Confirm with no dialog is a no-op.
    expect(await call(() => a().confirmDialogAction())).toBeUndefined();
  });

  it('drives clarify gates, task editing and design feedback', async () => {
    const { controller } = await setup({});
    const a = () => controller().actions;
    expect(await call(() => a().approveTask('it-712374811', 'T-02'))).toBe(true);
    expect(await call(() => a().rejectTask('it-712374811', 'T-03', '需要补充验证点'))).toBe(true);
    expect(await call(() => a().unlockTask('it-712374811', 'T-01'))).toBe(true);
    expect(
      await call(() => a().updateTask('it-712374811', 'T-03', { title: '新任务标题', verificationPoints: ['A'] })),
    ).toBe(true);
    expect(await call(() => a().updateTask('it-712374811', 'T-01', { title: '另一个标题' } as TaskPatch))).toBe(true);
    expect(await call(() => a().rejectTask('it-712374811', 'T-03', '还需要补充'))).toBe(true);
    expect(await call(() => a().reworkClarify('it-712374811'))).toBe(true);
    expect(await call(() => a().startClarify('it-712374811'))).toBe(true);
    expect(await call(() => a().approveAllTasks('it-712374811'))).toBe(true);
    expect(await call(() => a().startClarify('it-712374811'))).toBe(false); // locked now
    expect(controller().state.snapshot?.iterations.find((i) => i.id === 'it-712374811')?.stages.clarify?.status).toBe(
      'passed',
    );

    // design & api actions on the design/api scenario
    const designHost = await setup({ scenario: 'design' });
    const d = () => designHost.controller().actions;
    expect(await call(() => d().submitDesignFeedback('it-712374811', '请调整筛选区'))).toBe(true);
    expect(await call(() => d().approveDesign('it-712374811', 'T-01'))).toBe(true);
    expect(await call(() => d().approveDesign('it-712374811', 'T-02'))).toBe(true);
    expect(await call(() => d().approveDesign('it-712374811', 'T-03'))).toBe(true);
    const apiHost = await setup({ scenario: 'api' });
    const p = () => apiHost.controller().actions;
    expect(await call(() => p().submitApiFeedback('it-712374811', '分页类型复用 PageResult'))).toBe(true);
    const qHost = await setup({ scenario: 'api' });
    const q = () => qHost.controller().actions;
    expect(
      await call(() => q().answerApiQuestions('it-712374811', [{ questionId: 'q-1', answer: 'STOCK_SHORTAGE' }])),
    ).toBe(true);
  });

  it('drives implementation, acceptance, self-check, recovery and submit actions', async () => {
    const implHost = await setup({ scenario: 'implement' });
    const i = () => implHost.controller().actions;
    expect(await call(() => i().syncFeishuTasks('it-712374811'))).toBe(true);
    expect(await call(() => i().retryTask('it-712374811', 'T-03'))).toBe(true);
    expect(await call(() => i().startImplementation('it-712374811'))).toBe(true);

    const acceptHost = await setup({ scenario: 'accept' });
    const acc = () => acceptHost.controller().actions;
    expect(await call(() => acc().submitAcceptance('it-712374811', 'T-02', true))).toBe(true);
    expect(await call(() => acc().submitAcceptance('it-712374811', 'T-03', false, '需要修复'))).toBe(true);
    const acceptanceHost = await setup({ scenario: 'self-check' });
    expect(await call(() => acceptanceHost.controller().actions.startAcceptance('it-712374811'))).toBe(true);

    const scHost = await setup({ scenario: 'self-check' });
    const sc = () => scHost.controller().actions;
    expect(await call(() => sc().saveTaskSelfCheck('it-712374811', 'T-01', '任务级提示词'))).toBe(true);
    expect(await call(() => sc().saveTaskSelfCheck('it-712374811', 'T-01', null))).toBe(true);
    expect(await call(() => sc().startSelfCheck('it-712374811', 'T-01'))).toBe(true);
    expect(await call(() => sc().startSelfCheck('it-712374811'))).toBe(true);

    const recHost = await setup({ scenario: 'recovery' });
    const rec = () => recHost.controller().actions;
    expect(await call(() => rec().recoverySwitchPrefix('it-712374811'))).toBe(true);
    expect(await call(() => rec().approveRecovery('it-712374811'))).toBe(true);
    const skipHost = await setup({ scenario: 'recovery' });
    expect(await call(() => skipHost.controller().actions.skipRecovery('it-712374811'))).toBe(true);
    const docsHost = await setup({ scenario: 'recovery' });
    expect(
      await call(() =>
        docsHost
          .controller()
          .actions.recoveryConfigureDocs('it-712374811', { apiSource: 'feishu-doc', apiLocation: 'https://doc' }),
      ),
    ).toBe(true);
    expect(await call(() => docsHost.controller().actions.skipRecovery('it-712374811'))).toBe(true);

    const submitHost = await setup({ scenario: 'submit' });
    const sub = () => submitHost.controller().actions;
    expect(await call(() => sub().createMr('it-712374811'))).toBe(true);
    const it = submitHost.controller().state.snapshot?.iterations.find((x) => x.id === 'it-712374811');
    expect(it?.submit?.mr?.url).toBeTruthy();
    await act(async () => sub().requestCancelIteration('it-712374811'));
    expect(submitHost.controller().state.dialog?.kind).toBe('confirm');
  });

  it('manages settings, connectors, skills, notifications and reminders', async () => {
    const { controller } = await setup({ route: { page: 'settings', section: 'connectors' } });
    const a = () => controller().actions;
    expect(await call(() => a().saveSettings({ globalSelfCheckPrompt: '全局默认', selfCheckMaxRounds: 4 }))).toBe(true);
    expect(await call(() => a().toggleNotifications(false))).toBe(true);
    expect(controller().state.snapshot?.settings.notificationsEnabled).toBe(false);
    expect(await call(() => a().toggleNotifications(true))).toBe(true);
    expect(await call(() => a().saveCredential('github', { value: 'token-123456', storageMode: 'dsh' }))).toBe(true);
    expect(await call(() => a().verifyConnector('github'))).toBe(true);
    expect(await call(() => a().clearCredential('github'))).toBe(true);
    expect(await call(() => a().importGlobalFeishu())).toBe(true);
    expect(await call(() => a().sendTestNotification())).toBe(true);

    // Skills: invalid preview, valid preview + confirm, restore default, rollback, content.
    expect(await call(() => a().previewSkillUpload('bad.json', '{oops'))).toBe(true);
    expect(controller().state.dialog?.kind).toBe('skill-upload');
    const uploadDialog = controller().state.dialog;
    const badPreview = uploadDialog?.kind === 'skill-upload' ? uploadDialog.preview : null;
    expect(badPreview?.valid).toBe(false);
    // Invalid previews are rejected with an error toast; the dialog stays open.
    expect(await call(() => a().confirmSkillUpload())).toBe(true);
    expect(controller().state.dialog?.kind).toBe('skill-upload');
    await act(async () => a().closeDialog());
    const packageV1 = JSON.stringify({
      skillId: 'api-apifox',
      version: '1.3.0',
      entry: 'SKILL.md',
      files: { 'SKILL.md': 'v1' },
    });
    expect(await call(() => a().previewSkillUpload('pkg.json', packageV1))).toBe(true);
    expect(await call(() => a().confirmSkillUpload())).toBe(true);
    const packageV2 = JSON.stringify({
      skillId: 'api-apifox',
      version: '1.4.0',
      entry: 'SKILL.md',
      files: { 'SKILL.md': 'v2' },
    });
    expect(await call(() => a().previewSkillUpload('pkg.json', packageV2))).toBe(true);
    expect(await call(() => a().confirmSkillUpload())).toBe(true);
    await act(async () => a().requestRestoreSkillDefault('api-apifox'));
    await call(() => a().confirmDialogAction());
    await call(() => a().previewSkillUpload('pkg.json', packageV2));
    await call(() => a().confirmSkillUpload());
    await call(() => a().previewSkillUpload('pkg.json', packageV1 + ''));
    await call(() => a().confirmSkillUpload());
    await act(async () => a().requestRollbackSkill('api-apifox'));
    await call(() => a().confirmDialogAction());
    expect(await call(() => a().openSkillContent('api-apifox'))).toBe(true);
    expect(controller().state.dialog?.kind).toBe('skill-content');

    // Notifications & reminders.
    await act(async () => a().goReminders());
    const first = controller().state.snapshot?.notifications[0];
    expect(first).toBeTruthy();
    await act(async () => void a().clickNotification(first!));
    expect(controller().state.route.page).toBe('workbench');
    await act(async () => a().dismissReminder('ntf-1'));
    await call(() => a().markNotificationRead('ntf-2'));
    expect(await call(() => a().markAllNotificationsRead())).toBeUndefined();
  });

  it('creates an iteration from the wizard and syncs the route', async () => {
    const { controller } = await setup({ scenario: 'clarify', route: { page: 'projects' } });
    const a = () => controller().actions;
    await act(async () => a().startWizard('p-panda'));
    await act(async () =>
      a().patchWizard({
        workItemId: '712374812',
        storyTitle: '商品详情页推荐位',
        storyUrl: 'https://project.feishu.cn/chapanda_project/story/detail/712374812',
        prdUrl: 'https://chapanda.feishu.cn/docx/DetailPage',
        developmentBranch: 'main',
        targetBranch: 'qa',
        apiSource: 'infer',
        apiLocation: '',
        apiMode: 'mock',
      }),
    );
    expect(await call(() => a().createIteration())).toBe(true);
    expect(controller().state.route.page).toBe('workbench');
    const created = controller().state.snapshot?.iterations.find((i) => i.workItemId === '712374812');
    expect(created?.stages.clarify?.status).toBe('waiting');
    // Creating without a wizard draft is a no-op.
    expect(await call(() => a().createIteration())).toBe(false);
  });
});

describe('useAppController — error branches report failures', () => {
  const failureCases: Array<[string, () => Promise<boolean>]> = [];
  void failureCases;

  it('reports failed actions with a toast and returns false', async () => {
    const host = await setup({
      scenario: 'design',
      fail: [
        'startClarify',
        'reworkClarify',
        'updateTask',
        'approveTask',
        'rejectTask',
        'unlockTask',
        'approveAllTasks',
        'submitDesignFeedback',
        'approveDesign',
        'submitApiFeedback',
        'answerApiQuestions',
        'syncFeishuTasks',
        'startImplementation',
        'retryTask',
        'startAcceptance',
        'submitAcceptance',
        'saveTaskSelfCheck',
        'startSelfCheck',
        'recoverySwitchPrefix',
        'recoveryConfigureDocs',
        'approveRecovery',
        'skipRecovery',
        'createMr',
        'saveSettings',
        'setSettings',
        'toggleNotifications',
        'saveCredential',
        'clearCredential',
        'verifyConnector',
        'importGlobalFeishu',
        'sendTestNotification',
        'previewSkillUpload',
        'readSkill',
        'updateProjectConfig',
        'saveBinding',
      ],
    });
    const a = () => host.controller().actions;
    const results = await act(async () => {
      const out: Array<[string, boolean]> = [];
      out.push(['startClarify', await a().startClarify('it-712374811')]);
      out.push(['reworkClarify', await a().reworkClarify('it-712374811')]);
      out.push(['updateTask', await a().updateTask('it-712374811', 'T-01', { title: 'x' })]);
      out.push(['approveTask', await a().approveTask('it-712374811', 'T-02')]);
      out.push(['rejectTask', await a().rejectTask('it-712374811', 'T-02', 'x')]);
      out.push(['unlockTask', await a().unlockTask('it-712374811', 'T-01')]);
      out.push(['approveAllTasks', await a().approveAllTasks('it-712374811')]);
      out.push(['submitDesignFeedback', await a().submitDesignFeedback('it-712374811', 'x')]);
      out.push(['approveDesign', await a().approveDesign('it-712374811', 'T-01')]);
      out.push(['submitApiFeedback', await a().submitApiFeedback('it-712374811', 'x')]);
      out.push([
        'answerApiQuestions',
        await a().answerApiQuestions('it-712374811', [{ questionId: 'q-1', answer: 'a' }]),
      ]);
      out.push(['syncFeishuTasks', await a().syncFeishuTasks('it-712374811')]);
      out.push(['startImplementation', await a().startImplementation('it-712374811')]);
      out.push(['retryTask', await a().retryTask('it-712374811', 'T-01')]);
      out.push(['startAcceptance', await a().startAcceptance('it-712374811')]);
      out.push(['submitAcceptance', await a().submitAcceptance('it-712374811', 'T-01', true)]);
      out.push(['saveTaskSelfCheck', await a().saveTaskSelfCheck('it-712374811', 'T-01', 'p')]);
      out.push(['startSelfCheck', await a().startSelfCheck('it-712374811', 'T-01')]);
      out.push(['recoverySwitchPrefix', await a().recoverySwitchPrefix('it-712374811')]);
      out.push(['recoveryConfigureDocs', await a().recoveryConfigureDocs('it-712374811', { apiSource: 'infer' })]);
      out.push(['approveRecovery', await a().approveRecovery('it-712374811')]);
      out.push(['skipRecovery', await a().skipRecovery('it-712374811')]);
      out.push(['createMr', await a().createMr('it-712374811')]);
      out.push(['saveSettings', await a().saveSettings({})]);
      out.push(['toggleNotifications', await a().toggleNotifications(true)]);
      out.push(['saveCredential', await a().saveCredential('apifox', { value: 'x' })]);
      out.push(['clearCredential', await a().clearCredential('apifox')]);
      out.push(['verifyConnector', await a().verifyConnector('apifox')]);
      out.push(['importGlobalFeishu', await a().importGlobalFeishu()]);
      out.push(['sendTestNotification', await a().sendTestNotification()]);
      out.push(['previewSkillUpload', await a().previewSkillUpload('a.json', '{}')]);
      out.push([
        'updateProjectDefaults',
        await a().updateProjectDefaults('p-panda', { defaults: { targetBranch: 'x' } }),
      ]);
      out.push([
        'saveBinding',
        await a().saveBinding('p-panda', { connectorId: 'feishuProject', projectKey: 'p', devNodeId: 'n' }),
      ]);
      return out;
    });
    // previewSkillUpload catches its error into dialog state (returns true); every other action returns false.
    expect(results.filter(([name]) => name !== 'previewSkillUpload').every(([, ok]) => ok === false)).toBe(true);
    expect(results.find(([name]) => name === 'previewSkillUpload')?.[1]).toBe(true);

    const other = await setup({
      scenario: 'clarify',
      fail: [
        'addProject',
        'previewSkillUpload',
        'readSkill',
        'createIteration',
        'verifyConnector',
        'sendTestNotification',
        'importGlobalFeishu',
        'verifyBinding',
      ],
    });
    const b = () => other.controller().actions;
    expect(await call(() => b().addProject('D:\\x'))).toBe(false);
    expect(await call(() => b().previewSkillUpload('a.json', '{}'))).toBe(true); // error captured in dialog state
    expect(await call(() => b().openSkillContent('story-clarify'))).toBe(false);
    await act(async () => b().startWizard('p-panda'));
    expect(await call(() => b().createIteration())).toBe(false);
  });
});
