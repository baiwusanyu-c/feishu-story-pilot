import type { ReactNode } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { StoryPilotApp } from '@/App';
import { DialogHost } from '@/components/Dialogs';
import { createFixedDemoSnapshot } from '@/lib/fixtures';
import { MockStoryPilotApi } from '@/lib/mockApi';
import type { AppRoute } from '@/lib/route';
import { SettingsPage } from '@/pages/SettingsPage';
import { WizardPage } from '@/pages/WizardPage';
import { AppProvider } from '@/state/AppContext';
import { createInitialState, type DialogState, type DrawerState, type WizardState } from '@/state/appReducer';
import type { AppController } from '@/state/useAppController';
import type { FlowNodeKey, LogResult, ProjectProbe, SkillContent, Snapshot, StageState } from '@/types';

interface RenderAppOptions {
  snapshot?: Snapshot;
  api?: MockStoryPilotApi;
  route?: AppRoute;
  dialog?: DialogState;
  drawer?: DrawerState;
  wizard?: WizardState | null;
  /** Snapshot handed to the controller; defaults to `snapshot`. */
  streamSnapshot?: Snapshot;
}

function renderApp(options: RenderAppOptions = {}) {
  const snapshot = options.snapshot ?? createFixedDemoSnapshot('clarify');
  const api = options.api ?? new MockStoryPilotApi(snapshot);
  const user = userEvent.setup();
  const view = render(
    <StoryPilotApp
      api={api}
      initialSnapshot={options.streamSnapshot ?? snapshot}
      initialRoute={options.route ?? { page: 'projects' }}
      initialDialog={options.dialog}
      initialDrawer={options.drawer}
      initialWizard={options.wizard}
      syncHash={false}
    />,
  );
  return { api, snapshot, user, view };
}

function renderStub(state: ReturnType<typeof createInitialState>, children: ReactNode) {
  const controller = { state, dispatch: vi.fn(), api: {} as never, actions: {} } as unknown as AppController;
  return render(<AppProvider controller={controller}>{children}</AppProvider>);
}

function wbRoute(node?: FlowNodeKey): AppRoute {
  return { page: 'workbench', projectId: 'p-panda', iterationId: 'it-712374811', ...(node ? { node } : {}) };
}

function primary(snapshot: Snapshot) {
  return snapshot.iterations.find((item) => item.id === 'it-712374811')!;
}

function taskOf(api: MockStoryPilotApi, taskId: string) {
  return api
    .getSnapshot()
    .iterations.find((item) => item.id === 'it-712374811')!
    .tasks.find((task) => task.taskId === taskId)!;
}

function makeWizard(overrides: Partial<WizardState> = {}): WizardState {
  return {
    projectId: 'p-panda',
    step: 1,
    workItemId: '',
    storyTitle: '',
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

describe('TaskDrawer branch coverage', () => {
  it('detail: renders unknown task types and reports a failed copy', async () => {
    const snapshot = createFixedDemoSnapshot('clarify');
    const task = primary(snapshot).tasks.find((item) => item.taskId === 'T-01')!;
    task.types = ['mystery'];
    const { user } = renderApp({
      snapshot,
      route: wbRoute('clarify'),
      drawer: { kind: 'task', taskId: 'T-01', mode: 'detail' },
    });
    const drawer = screen.getByTestId('task-drawer');
    expect(drawer).toHaveTextContent('2.0h · mystery');

    const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: vi.fn(async () => {
          throw new Error('denied');
        }),
      },
    });
    try {
      await user.click(within(drawer).getByRole('button', { name: '复制' }));
      expect(await screen.findByText('复制失败')).toBeInTheDocument();
    } finally {
      if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard);
      else delete (navigator as { clipboard?: unknown }).clipboard;
    }
  });

  it('detail: falls back to 任务 when the task has no types', () => {
    const snapshot = createFixedDemoSnapshot('clarify');
    primary(snapshot).tasks.find((item) => item.taskId === 'T-02')!.types = [];
    renderApp({
      snapshot,
      route: wbRoute('clarify'),
      drawer: { kind: 'task', taskId: 'T-02', mode: 'detail' },
    });
    expect(screen.getByTestId('task-drawer')).toHaveTextContent('2.5h · 任务');
  });

  it('approve: failed approve and reject actions keep the drawer open', async () => {
    const snapshot = createFixedDemoSnapshot('design');
    const { api, user } = renderApp({
      snapshot,
      route: wbRoute('clarify'),
      drawer: { kind: 'task', taskId: 'T-01', mode: 'approve' },
    });
    await user.click(screen.getByTestId('submit-approval'));
    expect(await screen.findByText('审批任务失败')).toBeInTheDocument();
    expect(screen.getByTestId('task-drawer')).toBeInTheDocument();
    expect(taskOf(api, 'T-01').approval).toBe('approved');

    await user.click(within(screen.getByTestId('task-drawer')).getByRole('radio', { name: '退回修改' }));
    await user.type(screen.getByTestId('approve-feedback'), '请修改验收边界');
    await user.click(screen.getByTestId('submit-approval'));
    expect(await screen.findByText('退回任务失败')).toBeInTheDocument();
    expect(screen.getByTestId('task-drawer')).toBeInTheDocument();
    expect(taskOf(api, 'T-01').approval).toBe('approved');
  });

  it('edit: a failed save keeps the drawer open and the task untouched', async () => {
    const snapshot = createFixedDemoSnapshot('clarify');
    const { api, user } = renderApp({
      snapshot,
      route: wbRoute('clarify'),
      drawer: { kind: 'task', taskId: 'T-01', mode: 'edit' },
    });
    await user.clear(screen.getByTestId('edit-task-title'));
    await user.type(screen.getByTestId('edit-task-title'), '不会保存的标题');
    await user.click(screen.getByTestId('save-task-edit'));
    expect(await screen.findByText('保存任务失败')).toBeInTheDocument();
    expect(screen.getByTestId('task-drawer')).toBeInTheDocument();
    expect(taskOf(api, 'T-01').title).toBe('页面骨架与路由接入');
    expect(taskOf(api, 'T-01').version).toBe(2);
  });

  it('edit: optional fields that are undefined render as empty values', async () => {
    const snapshot = createFixedDemoSnapshot('clarify');
    const task = primary(snapshot).tasks.find((item) => item.taskId === 'T-02')!;
    Object.assign(task, {
      title: undefined,
      goal: undefined,
      estimateHours: undefined,
      scope: undefined,
      nonGoals: undefined,
      description: undefined,
      basePrompt: undefined,
    });
    const { user } = renderApp({
      snapshot,
      route: wbRoute('clarify'),
      drawer: { kind: 'task', taskId: 'T-02', mode: 'edit' },
    });
    const drawer = screen.getByTestId('task-drawer');
    expect(within(drawer).getByTestId('edit-task-title')).toHaveValue('');
    expect(within(drawer).getByTestId('edit-task-hours')).toHaveValue(0);
    expect(within(drawer).getByLabelText('目标')).toHaveValue('');
    expect(within(drawer).getByLabelText('范围')).toHaveValue('');
    expect(within(drawer).getByLabelText('非目标')).toHaveValue('');
    expect(within(drawer).getByLabelText('任务说明与边界')).toHaveValue('');
    expect(within(drawer).getByTestId('edit-task-prompt')).toHaveValue('');
    // The type toggles still work with an empty draft types list.
    await user.click(screen.getByRole('button', { name: '测试' }));
    expect(screen.getByRole('button', { name: '测试' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('implement: falls back for missing session metadata and feishu task states', async () => {
    const snapshot = createFixedDemoSnapshot('implement');
    const iteration = primary(snapshot);
    const t2 = iteration.tasks.find((item) => item.taskId === 'T-02')!;
    Object.assign(t2.execution!, {
      sessionId: 's-x',
      sessionReused: undefined,
      worktree: undefined,
      feishuTaskId: 'F-1',
      feishuTaskStatus: 'failed',
    });
    const first = renderApp({
      snapshot,
      route: wbRoute('implement'),
      drawer: { kind: 'task', taskId: 'T-02', mode: 'implement' },
    });
    const drawer = screen.getByTestId('task-drawer');
    expect(drawer).toHaveTextContent('#s-x · 已复用 0 次');
    expect(drawer).toHaveTextContent('F-1 · 同步失败');
    await first.user.click(within(drawer).getByRole('button', { name: '查看会话' }));
    expect(await screen.findByTestId('info-dialog')).toBeInTheDocument();
    expect(screen.getByTestId('info-content').textContent).toContain('worktree：—');
    await first.user.click(screen.getByTestId('info-close'));
    first.view.unmount();

    const snapshot2 = createFixedDemoSnapshot('implement');
    const iteration2 = primary(snapshot2);
    const t3 = iteration2.tasks.find((item) => item.taskId === 'T-03')!;
    const template = iteration2.tasks.find((item) => item.taskId === 'T-02')!.execution!;
    t3.execution = {
      ...template,
      status: 'queued',
      sessionId: 's-y',
      worktree: 'D:/tmp/wt-03',
      feishuTaskId: 'F-2',
      feishuTaskStatus: undefined,
      evidence: [],
      changedFiles: [],
    };
    renderApp({
      snapshot: snapshot2,
      route: wbRoute('implement'),
      drawer: { kind: 'task', taskId: 'T-03', mode: 'implement' },
    });
    expect(screen.getByTestId('task-drawer')).toHaveTextContent('F-2 · 待同步');
  });

  it('accept: falls back when design, acceptance, branch and worktree metadata are missing', async () => {
    const snapshot = createFixedDemoSnapshot('accept');
    const iteration = primary(snapshot);
    iteration.validationBranch = null;
    delete iteration.stages.design;
    const task = iteration.tasks.find((item) => item.taskId === 'T-02')!;
    task.acceptance = null;
    task.execution = { ...task.execution!, worktree: undefined };
    const { user } = renderApp({
      snapshot,
      route: wbRoute('accept'),
      drawer: { kind: 'task', taskId: 'T-02', mode: 'accept' },
    });
    const drawer = screen.getByTestId('task-drawer');
    expect(drawer).toHaveTextContent('验证分支 — · commit c3189f4a');
    expect(drawer).toHaveTextContent('验证对象是本地 Git 分支（—）');
    expect(drawer).toHaveTextContent('待验收');
    expect(drawer).not.toHaveTextContent('Artideck v');
    await user.click(within(drawer).getByRole('button', { name: '查看会话' }));
    expect(await screen.findByTestId('info-dialog')).toBeInTheDocument();
    expect(screen.getByTestId('info-content').textContent).toContain('worktree（—）');
  });

  it('accept: a failed submission keeps the drawer open', async () => {
    const snapshot = createFixedDemoSnapshot('implement');
    const { user } = renderApp({
      snapshot,
      route: wbRoute('implement'),
      drawer: { kind: 'task', taskId: 'T-02', mode: 'accept' },
    });
    await user.click(within(screen.getByTestId('task-drawer')).getByRole('radio', { name: '验证通过' }));
    await user.click(screen.getByTestId('submit-acceptance'));
    expect(await screen.findByText('提交验收失败')).toBeInTheDocument();
    expect(screen.getByTestId('task-drawer')).toBeInTheDocument();
  });

  it('self-check settings: failed saves keep the drawer open', async () => {
    const snapshot = createFixedDemoSnapshot('self-check');
    const api = new MockStoryPilotApi(snapshot);
    const failSave = vi.fn(async () => {
      throw new Error('保存失败');
    });
    api.saveTaskSelfCheck = failSave as unknown as typeof api.saveTaskSelfCheck;
    const { user } = renderApp({
      snapshot,
      api,
      route: wbRoute('self-check'),
      drawer: { kind: 'task', taskId: 'T-01', mode: 'self-check-settings' },
    });
    const prompt = screen.getByTestId('selfcheck-prompt');
    await user.clear(prompt);
    await user.click(screen.getByTestId('save-and-start-selfcheck'));
    await waitFor(() => expect(failSave).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId('task-drawer')).toBeInTheDocument();

    await user.click(screen.getByTestId('save-selfcheck-only'));
    await waitFor(() => expect(failSave).toHaveBeenCalledTimes(2));
    expect(screen.getByTestId('task-drawer')).toBeInTheDocument();
    expect(taskOf(api, 'T-01').selfCheck?.prompt ?? null).toBeNull();
  });

  it('self-check progress: handles a missing selfCheck record', () => {
    const snapshot = createFixedDemoSnapshot('self-check');
    primary(snapshot).tasks.find((item) => item.taskId === 'T-01')!.selfCheck = null;
    renderApp({
      snapshot,
      route: wbRoute('self-check'),
      drawer: { kind: 'task', taskId: 'T-01', mode: 'self-check-progress' },
    });
    const drawer = screen.getByTestId('task-drawer');
    expect(drawer).toHaveTextContent('第 0 轮 / 最多 3 轮');
    expect(drawer).toHaveTextContent('规则来源：继承项目设置 · 最大轮次 3');
    expect(drawer).toHaveTextContent('0 / 3 轮');
    expect(drawer).toHaveTextContent('还未开始自检。');
    expect(drawer).toHaveTextContent('状态：未开始');
  });

  it('self-check progress: default round summary and finish-work messages', () => {
    const snapshot = createFixedDemoSnapshot('self-check');
    const t2 = primary(snapshot).tasks.find((item) => item.taskId === 'T-02')!;
    t2.selfCheck = {
      prompt: null,
      source: 'project',
      maxRounds: 3,
      status: 'passed',
      rounds: [{ round: 1, status: 'passed', summary: undefined, findings: [], changedFiles: [] }],
      residual: [],
      behaviorChanged: false,
      finishWork: { status: 'done', message: null },
    };
    const first = renderApp({
      snapshot,
      route: wbRoute('self-check'),
      drawer: { kind: 'task', taskId: 'T-02', mode: 'self-check-progress' },
    });
    let drawer = screen.getByTestId('task-drawer');
    expect(drawer).toHaveTextContent('自检通过 → 运行 trellis-finish-work');
    expect(drawer).toHaveTextContent('—');
    expect(drawer).toHaveTextContent('trellis-finish-work：已完成，任务文件已归档。');
    first.view.unmount();

    const snapshot2 = createFixedDemoSnapshot('self-check');
    const t3 = primary(snapshot2).tasks.find((item) => item.taskId === 'T-03')!;
    t3.selfCheck = {
      prompt: null,
      source: 'project',
      maxRounds: 3,
      status: 'passed',
      rounds: [{ round: 1, status: 'passed', summary: '全部通过' }],
      residual: [],
      behaviorChanged: false,
      finishWork: { status: 'failed', message: null },
    };
    renderApp({
      snapshot: snapshot2,
      route: wbRoute('self-check'),
      drawer: { kind: 'task', taskId: 'T-03', mode: 'self-check-progress' },
    });
    drawer = screen.getByTestId('task-drawer');
    expect(drawer).toHaveTextContent('trellis-finish-work：运行失败，可在任务日志中查看原因。');
  });
});

describe('Dialogs branch coverage', () => {
  it('AddProjectDialog: renders GitHub probes, dirty workspaces, missing branches and unavailable agents', async () => {
    const snapshot = createFixedDemoSnapshot('clarify');
    const api = new MockStoryPilotApi(snapshot);
    const baseProbe: ProjectProbe = {
      path: '',
      toplevel: '',
      title: '',
      defaultBranch: 'main',
      currentBranch: 'main',
      remoteUrl: '',
      remoteHost: '',
      platform: 'yunxiao',
      trellisOk: true,
      trellisVersion: '0.6.17',
      trellisWarnings: [],
      branches: ['main'],
      dirty: false,
      warnings: [],
      existingProjectId: null,
      agents: snapshot.settings.agents,
    };
    api.probeProject = async (path: string): Promise<ProjectProbe> => {
      if (path.includes('gh')) {
        return {
          ...baseProbe,
          path,
          toplevel: path,
          title: 'gh-repo',
          currentBranch: null,
          platform: 'github',
          trellisOk: false,
          trellisVersion: null,
          dirty: true,
          warnings: ['工作区有未提交改动'],
          agents: [
            { kind: 'codex', label: 'Codex', available: true, version: '1.0.0', detail: null },
            { kind: 'claude', label: 'Claude Code', available: false, version: null, detail: null },
          ],
        };
      }
      return { ...baseProbe, path, toplevel: path, title: 'trellis-project', trellisVersion: null };
    };
    const { user } = renderApp({ snapshot, api, dialog: { kind: 'add-project' } });
    const input = screen.getByTestId('add-project-path');
    await user.type(input, 'D:\\work\\gh-repo');
    await user.click(screen.getByTestId('add-project-probe'));
    let result = await screen.findByTestId('add-project-probe-result');
    expect(result).toHaveTextContent('gh-repo');
    expect(result).toHaveTextContent('GitHub');
    expect(result).toHaveTextContent('main / —');
    expect(result).toHaveTextContent('未就绪');
    expect(result).toHaveTextContent('有未提交改动');
    expect(result).toHaveTextContent('Codex 可用');
    expect(result).toHaveTextContent('Claude Code 不可用');
    expect(screen.getByTestId('add-project-submit')).not.toBeDisabled();

    await user.clear(input);
    await user.type(input, 'D:\\work\\trellis-project');
    await user.click(screen.getByTestId('add-project-probe'));
    result = await screen.findByTestId('add-project-probe-result');
    expect(result).toHaveTextContent('trellis-project');
    expect(result).toHaveTextContent('main / main');
    expect(result).toHaveTextContent('可用');
    expect(result).not.toHaveTextContent('未就绪');
    expect(result).toHaveTextContent('干净');
  });

  it('RecoveryConfigDialog: a failed rerun keeps the dialog open', async () => {
    const snapshot = createFixedDemoSnapshot('recovery');
    const api = new MockStoryPilotApi(snapshot);
    api.recoveryConfigureDocs = async () => {
      throw new Error('重跑失败');
    };
    const { user } = renderApp({
      snapshot,
      api,
      route: wbRoute(),
      dialog: { kind: 'recovery-config', iterationId: 'it-712374811' },
    });
    await user.click(screen.getByTestId('recovery-source-local-md'));
    await user.type(screen.getByTestId('recovery-config-location'), 'docs/api.md');
    await user.click(screen.getByTestId('recovery-config-submit'));
    expect(await screen.findByText('按 API 文档重跑失败')).toBeInTheDocument();
    expect(screen.getByTestId('recovery-config-dialog')).toBeInTheDocument();
  });

  it('RecoveryConfigDialog: a missing iteration hides the caption and defaults to feishu-doc', () => {
    const snapshot = createFixedDemoSnapshot('clarify');
    const api = new MockStoryPilotApi(snapshot);
    renderApp({
      snapshot,
      api,
      streamSnapshot: { ...snapshot, rev: 999 },
      dialog: { kind: 'recovery-config', iterationId: 'it-missing' },
    });
    const dialog = screen.getByTestId('recovery-config-dialog');
    expect(dialog).toBeInTheDocument();
    expect(dialog).not.toHaveTextContent('当前迭代：');
    expect(screen.getByTestId('recovery-source-feishu-doc')).toHaveAttribute('aria-pressed', 'true');
  });

  it('CredentialDialog: failed save/import keep the dialog open and a missing tail shows a dash', async () => {
    const snapshot = createFixedDemoSnapshot('clarify');
    snapshot.settings.connectors.find((item) => item.kind === 'apifox')!.tail = null;
    const api = new MockStoryPilotApi(snapshot);
    api.saveCredential = async () => {
      throw new Error('保存失败');
    };
    const first = renderApp({
      snapshot,
      api,
      route: { page: 'settings', section: 'connectors' },
      dialog: { kind: 'credential', connectorKind: 'apifox' },
    });
    expect(screen.getByTestId('credential-dialog')).toHaveTextContent('当前已配置（尾号 —）');
    await first.user.type(screen.getByTestId('credential-value'), 'sk-1234');
    await first.user.click(screen.getByTestId('credential-save'));
    expect(await screen.findByText('凭证保存失败')).toBeInTheDocument();
    expect(screen.getByTestId('credential-dialog')).toBeInTheDocument();
    first.view.unmount();

    const snapshot2 = createFixedDemoSnapshot('clarify');
    const api2 = new MockStoryPilotApi(snapshot2);
    api2.importGlobalFeishu = async () => {
      throw new Error('导入失败');
    };
    const second = renderApp({
      snapshot: snapshot2,
      api: api2,
      route: { page: 'settings', section: 'connectors' },
      dialog: { kind: 'credential', connectorKind: 'feishuProject' },
    });
    await second.user.click(screen.getByTestId('credential-import-global'));
    expect(await screen.findByText('导入全局 Token 失败')).toBeInTheDocument();
    expect(screen.getByTestId('credential-dialog')).toBeInTheDocument();
  });

  it('LogDialog: non-Error rejection and settlement after close', async () => {
    const route = wbRoute('clarify');
    const makeApi = () => {
      const snapshot = createFixedDemoSnapshot('clarify');
      return { snapshot, api: new MockStoryPilotApi(snapshot) };
    };

    // Non-Error rejection uses String(err).
    {
      const { snapshot, api } = makeApi();
      api.readLog = () => Promise.reject('raw-log-failure');
      const user = userEvent.setup();
      const view = render(
        <StoryPilotApp
          api={api}
          initialSnapshot={snapshot}
          initialRoute={route}
          initialDialog={{ kind: 'log', iterationId: 'it-712374811', title: '迭代日志' }}
          syncHash={false}
        />,
      );
      expect(await screen.findByText('raw-log-failure')).toBeInTheDocument();
      await user.keyboard('{Escape}');
      view.unmount();
    }

    // Resolution after the dialog closed must not update state.
    {
      const { snapshot, api } = makeApi();
      let resolveRead: ((value: LogResult) => void) | null = null;
      api.readLog = () =>
        new Promise<LogResult>((resolve) => {
          resolveRead = resolve;
        });
      const view = render(
        <StoryPilotApp
          api={api}
          initialSnapshot={snapshot}
          initialRoute={route}
          initialDialog={{ kind: 'log', iterationId: 'it-712374811', title: '迭代日志' }}
          syncHash={false}
        />,
      );
      expect(screen.getByText('正在读取日志…')).toBeInTheDocument();
      await userEvent.setup().keyboard('{Escape}');
      expect(screen.queryByTestId('log-dialog')).toBeNull();
      await act(async () => {
        resolveRead!({ path: 'p', content: 'c', format: 'text', exists: true });
      });
      view.unmount();
    }

    // Rejection after the dialog closed is ignored.
    {
      const { snapshot, api } = makeApi();
      let rejectRead: ((error: Error) => void) | null = null;
      api.readLog = () =>
        new Promise<LogResult>((_resolve, reject) => {
          rejectRead = reject;
        });
      const view = render(
        <StoryPilotApp
          api={api}
          initialSnapshot={snapshot}
          initialRoute={route}
          initialDialog={{ kind: 'log', iterationId: 'it-712374811', title: '迭代日志' }}
          syncHash={false}
        />,
      );
      expect(screen.getByText('正在读取日志…')).toBeInTheDocument();
      await userEvent.setup().keyboard('{Escape}');
      expect(screen.queryByTestId('log-dialog')).toBeNull();
      await act(async () => {
        rejectRead!(new Error('late error'));
      });
      view.unmount();
    }
  });

  it('SkillContentDialog: non-Error rejection and settlement after close', async () => {
    const route: AppRoute = { page: 'settings', section: 'skills' };
    const makeApi = () => {
      const snapshot = createFixedDemoSnapshot('clarify');
      return { snapshot, api: new MockStoryPilotApi(snapshot) };
    };

    {
      const { snapshot, api } = makeApi();
      api.readSkill = () => Promise.reject('raw-skill-failure');
      const view = render(
        <StoryPilotApp
          api={api}
          initialSnapshot={snapshot}
          initialRoute={route}
          initialDialog={{ kind: 'skill-content', skillId: 'story-clarify' }}
          syncHash={false}
        />,
      );
      expect(await screen.findByText('raw-skill-failure')).toBeInTheDocument();
      view.unmount();
    }

    {
      const { snapshot, api } = makeApi();
      let resolveSkill: ((value: SkillContent) => void) | null = null;
      api.readSkill = () =>
        new Promise<SkillContent>((resolve) => {
          resolveSkill = resolve;
        });
      const view = render(
        <StoryPilotApp
          api={api}
          initialSnapshot={snapshot}
          initialRoute={route}
          initialDialog={{ kind: 'skill-content', skillId: 'story-clarify' }}
          syncHash={false}
        />,
      );
      expect(screen.getByText('正在读取技能内容…')).toBeInTheDocument();
      await userEvent.setup().keyboard('{Escape}');
      expect(screen.queryByTestId('skill-content-dialog')).toBeNull();
      await act(async () => {
        resolveSkill!({
          skillId: 'story-clarify',
          version: '1.0.0',
          source: 'builtin',
          files: [{ path: 'SKILL.md', content: 'x' }],
        });
      });
      view.unmount();
    }

    {
      const { snapshot, api } = makeApi();
      let rejectSkill: ((error: Error) => void) | null = null;
      api.readSkill = () =>
        new Promise<SkillContent>((_resolve, reject) => {
          rejectSkill = reject;
        });
      const view = render(
        <StoryPilotApp
          api={api}
          initialSnapshot={snapshot}
          initialRoute={route}
          initialDialog={{ kind: 'skill-content', skillId: 'story-clarify' }}
          syncHash={false}
        />,
      );
      expect(screen.getByText('正在读取技能内容…')).toBeInTheDocument();
      await userEvent.setup().keyboard('{Escape}');
      expect(screen.queryByTestId('skill-content-dialog')).toBeNull();
      await act(async () => {
        rejectSkill!(new Error('late skill error'));
      });
      view.unmount();
    }
  });

  it('SkillUploadDialog: marks a matching package file as unchanged', async () => {
    const snapshot = createFixedDemoSnapshot('clarify');
    const api = new MockStoryPilotApi(snapshot);
    const content = await api.readSkill('api-apifox');
    const files = Object.fromEntries(content.files.map((file) => [file.path, file.content]));
    const entry = content.files[0]!.path;
    const pkg = JSON.stringify({ skillId: 'api-apifox', version: '9.9.9', entry, files });
    const { user } = renderApp({
      snapshot,
      api,
      route: { page: 'settings', section: 'skills' },
    });
    await user.upload(
      screen.getByTestId('skill-upload-input'),
      new File([pkg], 'same.json', { type: 'application/json' }),
    );
    const dialog = await screen.findByTestId('skill-upload-dialog');
    await within(dialog).findByText('校验通过');
    expect(dialog).toHaveTextContent('未变化');
    expect(dialog).toHaveTextContent('未变');
    expect(dialog.querySelector('.sign')?.textContent).toContain('=');
    expect(dialog).toHaveTextContent(/未变 \d+ 个文件/);
    expect(within(dialog).getByTestId('skill-upload-confirm')).not.toBeDisabled();
  });

  it('DialogHost: an unknown dialog kind renders nothing', () => {
    const snapshot = createFixedDemoSnapshot('clarify');
    const state = createInitialState({ route: { page: 'projects' }, snapshot });
    state.dialog = { kind: 'bogus' } as unknown as DialogState;
    const { container } = renderStub(state, <DialogHost />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe('WizardPage branch coverage', () => {
  it('rail: falls back to a dash for an empty development branch; step 2 handles dirty and agent labels', () => {
    const snapshot = createFixedDemoSnapshot('clarify');
    const project = snapshot.projects.find((item) => item.id === 'p-panda')!;
    project.dirty = true;
    snapshot.settings.agents = [
      { kind: 'codex', label: 'Codex', available: true, version: '1.2.3', detail: null },
      { kind: 'claude', label: 'Claude Code', available: false, version: null, detail: null },
      { kind: 'dsh', label: 'DSH', available: true, version: null, detail: null },
    ];
    renderApp({
      snapshot,
      route: { page: 'wizard', projectId: 'p-panda', step: 2 },
      wizard: makeWizard({ step: 2, agent: 'codex', developmentBranch: '', targetBranch: 'qa' }),
    });
    expect(screen.getByText('Codex · —')).toBeInTheDocument();
    const codex = screen.getByTestId('wizard-agent-codex');
    expect(codex).toHaveTextContent('已选择');
    expect(codex).toHaveTextContent('v1.2.3');
    const claude = screen.getByTestId('wizard-agent-claude');
    expect(claude).toBeDisabled();
    expect(claude).toHaveTextContent('不可用');
    expect(claude).toHaveTextContent('本机未探测到该 Agent');
    const dsh = screen.getByTestId('wizard-agent-dsh');
    expect(dsh).toHaveTextContent('可用');
    expect(dsh).toHaveTextContent('v—');
    expect(screen.getByText(/当前工作区有未提交改动，插件不会自动 stash \/ reset。/)).toBeInTheDocument();
  });

  it('step 1: marks already-linked stories', async () => {
    const snapshot = createFixedDemoSnapshot('clarify');
    const api = new MockStoryPilotApi(snapshot);
    api.loadMyStories = async () => [
      {
        workItemId: '712399999',
        projectKey: 'chapanda_project',
        title: '曾关联需求',
        url: 'https://project.feishu.cn/chapanda_project/story/detail/712399999',
        status: '待开发',
        alreadyLinked: true,
        activeIterationId: null,
      },
    ];
    renderApp({ snapshot, api, route: { page: 'wizard', projectId: 'p-panda', step: 1 } });
    const story = await screen.findByTestId('wizard-story-712399999');
    expect(story).toHaveTextContent('本地：曾关联');
    expect(story).not.toBeDisabled();
  });

  it('step 3: a link source shows doc labels and an empty reference list', () => {
    renderApp({
      route: { page: 'wizard', projectId: 'p-panda', step: 3 },
      wizard: makeWizard({
        step: 3,
        apiSource: 'feishu-doc',
        apiLocation: 'https://doc.example/spec',
        referenceFiles: [],
      }),
    });
    expect(screen.getByLabelText('文档链接')).toBe(screen.getByTestId('wizard-api-location'));
    expect(screen.getByTestId('wizard-api-location')).toHaveAttribute('placeholder', 'https://…');
    expect(screen.getByText('还没有参考文件；可以留空，Agent 将只依据 API 来源与项目代码。')).toBeInTheDocument();
  });

  it('step 4: real mode prefix and a missing skills list', () => {
    const snapshot = createFixedDemoSnapshot('clarify');
    (snapshot.settings as { skills?: unknown }).skills = undefined;
    renderApp({
      snapshot,
      route: { page: 'wizard', projectId: 'p-panda', step: 4 },
      wizard: makeWizard({
        step: 4,
        workItemId: '712374812',
        storyTitle: '商品详情页推荐位',
        prdUrl: 'https://chapanda.feishu.cn/docx/NewStoryPrd',
        apiSource: 'apifox',
        apiLocation: '商品中心',
        apiMode: 'real',
        referenceFiles: ['packages/a.ts'],
      }),
    });
    expect(screen.getByText('/api/ · 参考文件 1 个')).toBeInTheDocument();
    expect(screen.queryByText(/其余 .*个技能按同样规则冻结/)).toBeNull();
    expect(screen.getByText('生效技能版本')).toBeInTheDocument();
  });

  it('rendered outside the wizard route with no draft shows the empty state', () => {
    const snapshot = createFixedDemoSnapshot('clarify');
    const state = createInitialState({ route: { page: 'projects' }, snapshot });
    renderStub(state, <WizardPage />);
    expect(screen.getByText('找不到要启动迭代的项目')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '全部项目' })).toBeInTheDocument();
  });
});

describe('SettingsPage branch coverage', () => {
  it('connectors: missing tail/verification metadata and no available agents', async () => {
    const snapshot = createFixedDemoSnapshot('clarify');
    const feishu = snapshot.settings.connectors.find((item) => item.kind === 'feishuProject')!;
    feishu.configured = true;
    feishu.detail = null;
    feishu.tail = null;
    feishu.verifiedAt = null;
    snapshot.settings.agents = snapshot.settings.agents.map((agent) => ({ ...agent, available: false }));
    const { user } = renderApp({ snapshot, route: { page: 'settings', section: 'connectors' } });
    const card = screen.getByTestId('connector-feishuProject');
    expect(card).toHaveTextContent('尾号 —');
    expect(card).not.toHaveTextContent('验证于');
    expect(screen.getByTestId('connector-agents')).toHaveTextContent('当前默认：无可用 Agent');
    await user.click(screen.getByRole('button', { name: '查看状态' }));
    const section = await screen.findByTestId('agents-section');
    expect(section).toHaveTextContent('0 个可用');
    expect(section).toHaveTextContent('不可用');
  });

  it('skills: ignores an empty file selection and hides rollback after a first upload', async () => {
    const snapshot = createFixedDemoSnapshot('clarify');
    const { user } = renderApp({ snapshot, route: { page: 'settings', section: 'skills' } });
    fireEvent.change(screen.getByTestId('skill-upload-input'));
    expect(screen.queryByTestId('skill-upload-dialog')).toBeNull();

    const pkg = JSON.stringify({
      skillId: 'api-apifox',
      version: '2.0.0',
      entry: 'SKILL.md',
      files: { 'SKILL.md': '# new skill\n' },
    });
    await user.upload(
      screen.getByTestId('skill-upload-input'),
      new File([pkg], 'api-apifox.json', { type: 'application/json' }),
    );
    const dialog = await screen.findByTestId('skill-upload-dialog');
    await within(dialog).findByText('校验通过');
    await user.click(within(dialog).getByTestId('skill-upload-confirm'));
    await waitFor(() => expect(screen.queryByTestId('skill-upload-dialog')).toBeNull());
    const row = screen.getByTestId('skill-api-apifox');
    expect(row).toHaveTextContent('v2.0.0');
    expect(row).toHaveTextContent('上传覆盖');
    expect(screen.getByTestId('skill-restore-api-apifox')).toBeInTheDocument();
    expect(screen.queryByTestId('skill-rollback-api-apifox')).toBeNull();
  });

  it('defaults: saving an empty global prompt stores null', async () => {
    const snapshot = createFixedDemoSnapshot('clarify');
    const api = new MockStoryPilotApi(snapshot);
    const { user } = renderApp({ snapshot, api, route: { page: 'settings', section: 'defaults' } });
    fireEvent.change(screen.getByTestId('global-selfcheck-prompt'), { target: { value: '   ' } });
    await user.click(screen.getByTestId('save-global-defaults'));
    await waitFor(() => expect(api.getSnapshot().settings.globalSelfCheckPrompt).toBeNull());
    await waitFor(() => expect(screen.getByTestId('global-selfcheck-prompt')).toHaveValue(''));
  });

  it('defaults: failed save and restore keep the local prompt text', async () => {
    const snapshot = createFixedDemoSnapshot('clarify');
    const api = new MockStoryPilotApi(snapshot);
    const failSettings = vi.fn(async () => {
      throw new Error('保存失败');
    });
    api.setSettings = failSettings as unknown as typeof api.setSettings;
    const { user } = renderApp({ snapshot, api, route: { page: 'settings', section: 'defaults' } });
    const prompt = screen.getByTestId('global-selfcheck-prompt');
    fireEvent.change(prompt, { target: { value: '保留的全局提示词' } });
    await user.click(screen.getByTestId('save-global-defaults'));
    await waitFor(() => expect(failSettings).toHaveBeenCalledTimes(1));
    expect(prompt).toHaveValue('保留的全局提示词');

    await user.click(screen.getByTestId('restore-global-defaults'));
    await waitFor(() => expect(failSettings).toHaveBeenCalledTimes(2));
    expect(screen.getByTestId('global-selfcheck-prompt')).toHaveValue('保留的全局提示词');
    expect(api.getSnapshot().settings.globalSelfCheckPrompt).not.toBeNull();
  });

  it('renders nothing when the snapshot has no settings', () => {
    const snapshot = createFixedDemoSnapshot('clarify');
    const broken = { ...snapshot, settings: undefined as unknown as Snapshot['settings'] };
    const state = createInitialState({ route: { page: 'settings', section: 'connectors' }, snapshot: broken });
    const { container } = renderStub(state, <SettingsPage />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe('ApiView branch coverage', () => {
  it('waiting: real prefix, empty source label fallback, no questions and no files', () => {
    const snapshot = createFixedDemoSnapshot('api');
    const iteration = primary(snapshot);
    iteration.stage = 'api';
    iteration.config.apiMode = 'real';
    iteration.config.realPrefix = '/real/';
    iteration.config.apiSource = 'local-md';
    iteration.config.apiSourceLabel = '';
    const stage: StageState = {
      key: 'api',
      status: 'waiting',
      gate: 'waiting',
      round: 1,
      questions: [],
      files: undefined as unknown as StageState['files'],
    };
    iteration.stages.api = stage;
    renderApp({ snapshot, route: wbRoute('api') });
    const summary = screen.getByTestId('simple-summary');
    expect(summary).toHaveTextContent('API 实现等待证据');
    expect(summary).toHaveTextContent('来源：本地 Markdown | 模式：真实接口 · /real/');
    const files = screen.getByTestId('api-files');
    expect(files).toHaveTextContent('尚无生成文件；API 阶段完成后会出现在这里。');
    expect(files.querySelectorAll('.diff-row')).toHaveLength(0);
  });

  it('running: shows the generating placeholder while files are still empty', () => {
    const snapshot = createFixedDemoSnapshot('api');
    const iteration = primary(snapshot);
    iteration.stage = 'api';
    iteration.stages.api = {
      ...iteration.stages.api!,
      status: 'running',
      questions: [],
      files: undefined as unknown as StageState['files'],
    };
    renderApp({ snapshot, route: wbRoute('api') });
    expect(screen.getByTestId('simple-summary')).toHaveTextContent('API 实现运行中');
    expect(screen.getByTestId('api-files')).toHaveTextContent('Agent 正在生成接口类型与统一函数…');
  });

  it('skipped: falls back to the default skip description', () => {
    const snapshot = createFixedDemoSnapshot('api');
    const iteration = primary(snapshot);
    iteration.stage = 'api';
    iteration.stages.api = { key: 'api', status: 'skipped', gate: 'skipped', round: 1, files: [], skipReason: null };
    renderApp({ snapshot, route: wbRoute('api') });
    expect(screen.getByText('本迭代无需接口实现')).toBeInTheDocument();
    expect(
      screen.getByText('任务清单中没有需要接口 / 业务逻辑 / 集成的任务，本阶段自动跳过并留痕。'),
    ).toBeInTheDocument();
  });

  it('files: renders added/modified/deleted rows with missing summaries and file dialog fallbacks', async () => {
    const snapshot = createFixedDemoSnapshot('api');
    const iteration = primary(snapshot);
    iteration.stage = 'api';
    iteration.stages.api = {
      ...iteration.stages.api!,
      questions: [],
      files: [
        { path: 'packages/added.ts', change: 'added' },
        { path: 'packages/modified.ts', change: 'modified', summary: '摘要文案', content: null },
        { path: 'packages/deleted.ts', change: 'deleted' },
      ],
    };
    const { user } = renderApp({ snapshot, route: wbRoute('api') });
    const rows = screen.getByTestId('api-files').querySelectorAll('.diff-row');
    expect(rows).toHaveLength(3);
    expect(rows[0]).toHaveClass('add');
    expect(rows[1]).toHaveClass('mod');
    expect(rows[2]).toHaveClass('del');
    expect(rows[0]!.querySelector('.sign')).toHaveTextContent('+');
    expect(rows[1]!.querySelector('.sign')).toHaveTextContent('M');
    expect(rows[2]!.querySelector('.sign')).toHaveTextContent('−');
    expect(rows[0]).toHaveTextContent('新增文件');
    expect(rows[1]).toHaveTextContent('摘要文案');
    expect(rows[2]).toHaveTextContent('修改文件');

    await user.click(within(rows[0] as HTMLElement).getByRole('button', { name: '查看' }));
    let info = await screen.findByTestId('info-dialog');
    expect(info).toHaveTextContent('（该文件未保存内容快照，请在本地 worktree 中查看）');
    await user.click(screen.getByTestId('info-close'));

    await user.click(within(rows[1] as HTMLElement).getByRole('button', { name: '查看' }));
    info = await screen.findByTestId('info-dialog');
    expect(info).toHaveTextContent('摘要文案');
    await user.click(screen.getByTestId('info-close'));
  });

  it('feedback: a failed submission keeps the typed text', async () => {
    const snapshot = createFixedDemoSnapshot('api');
    const api = new MockStoryPilotApi(snapshot);
    api.submitApiFeedback = async () => {
      throw new Error('提交失败');
    };
    const { user } = renderApp({ snapshot, api, route: wbRoute('api') });
    await user.type(screen.getByTestId('api-feedback'), '分页类型应该复用 PageResult');
    await user.click(screen.getByTestId('submit-api-feedback'));
    expect(await screen.findByText('提交 API 修改说明失败')).toBeInTheDocument();
    expect(screen.getByTestId('api-feedback')).toHaveValue('分页类型应该复用 PageResult');
  });
});
