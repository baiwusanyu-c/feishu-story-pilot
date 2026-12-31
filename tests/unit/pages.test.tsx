import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { StoryPilotApp } from '@/App';
import { createFixedDemoSnapshot } from '@/lib/fixtures';
import { MockStoryPilotApi } from '@/lib/mockApi';
import type { AppRoute } from '@/lib/route';
import type { WizardState } from '@/state/appReducer';
import type { Snapshot } from '@/types';

type Scenario =
  'clarify' | 'design' | 'api' | 'parallel' | 'implement' | 'accept' | 'self-check' | 'recovery' | 'submit' | 'empty';

interface SetupOptions {
  scenario?: Scenario;
  snapshot?: Snapshot;
  route?: AppRoute;
  api?: MockStoryPilotApi;
  initialWizard?: WizardState | null;
}

function setupApp(options: SetupOptions = {}) {
  const snapshot = options.snapshot ?? createFixedDemoSnapshot(options.scenario ?? 'clarify');
  const api = options.api ?? new MockStoryPilotApi(snapshot);
  const user = userEvent.setup();
  render(
    <StoryPilotApp
      api={api}
      initialSnapshot={snapshot}
      initialRoute={options.route ?? { page: 'projects' }}
      initialWizard={options.initialWizard}
      syncHash={false}
    />,
  );
  return { api, snapshot, user };
}

function staleRoute(route: AppRoute, snapshot = createFixedDemoSnapshot('clarify')) {
  const api = new MockStoryPilotApi(snapshot);
  const view = render(
    <StoryPilotApp api={api} initialSnapshot={{ ...snapshot, rev: 999 }} initialRoute={route} syncHash={false} />,
  );
  return { api, view, user: userEvent.setup() };
}

const STORY_URL = 'https://chapanda.feishu.cn/docx/NewStoryPrd';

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

async function pickStoryAndPrd(user: ReturnType<typeof userEvent.setup>) {
  const story = await screen.findByTestId('wizard-story-712374812');
  await user.click(story);
  const prd = screen.getByTestId('wizard-prd-input');
  await user.type(prd, STORY_URL);
  return story;
}

describe('ProjectsPage', () => {
  it('lists project cards and pending todos for the fixed clarify snapshot', () => {
    setupApp();
    expect(screen.getByTestId('project-grid')).toBeInTheDocument();
    expect(screen.getByTestId('pending-panel')).toBeInTheDocument();
    expect(screen.getByTestId('todo-it-712374811')).toHaveTextContent('需求澄清待审批');
    expect(screen.getByTestId('todo-it-712374788')).toHaveTextContent('实现验收已就绪');
    expect(screen.getByTestId('todo-it-712374801')).toHaveTextContent('Mock 回收待确认');
    expect(screen.getByTestId('project-card-p-panda')).toHaveTextContent('有活跃迭代');
    expect(screen.getByTestId('project-card-p-data')).toHaveTextContent('空闲');
    expect(screen.getByTestId('open-workbench-p-panda')).toBeInTheDocument();
    expect(screen.getByTestId('new-iteration-p-data')).toBeInTheDocument();
    expect(screen.getByTestId('open-project-p-data')).toHaveTextContent('data-panel-front');
    expect(screen.getByRole('heading', { level: 1, name: '需求领航员' })).toBeInTheDocument();
    expect(screen.getByTestId('home-metrics')).toHaveTextContent('2 个项目');
    expect(screen.getByTestId('home-pending-metric')).toHaveTextContent('3 个待我处理');
    expect(screen.getByTestId('open-settings')).toBeInTheDocument();
  });

  it('opens settings from the homepage masthead', async () => {
    const { user } = setupApp();
    await user.click(screen.getByTestId('open-settings'));
    expect(await screen.findByTestId('connectors-section')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: '连接器与凭证' })).toBeInTheDocument();
  });

  it('renders the empty scenario with an empty state that opens the add-project dialog', async () => {
    const { user } = setupApp({ scenario: 'empty' });
    expect(screen.getByText('还没有本地项目')).toBeInTheDocument();
    expect(screen.getByText(/当前没有等待你处理的事项/)).toBeInTheDocument();
    expect(screen.queryByTestId('project-grid')).toBeNull();
    const emptyState = screen.getByText('还没有本地项目').closest('.fsp-empty') as HTMLElement;
    await user.click(within(emptyState).getByRole('button', { name: /添加本地项目/ }));
    expect(screen.getByTestId('add-project-dialog')).toBeInTheDocument();
  });

  it('opens the add-project dialog from the header action and the reminders page from view-all', async () => {
    const { user } = setupApp();
    await user.click(screen.getByTestId('add-project-button'));
    expect(screen.getByTestId('add-project-dialog')).toBeInTheDocument();
    await user.click(screen.getByTestId('add-project-cancel'));
    expect(screen.queryByTestId('add-project-dialog')).toBeNull();
    await user.click(screen.getByRole('button', { name: '查看全部 →' }));
    expect(await screen.findByTestId('notification-center')).toBeInTheDocument();
  });

  it('opens a new iteration for an idle project and the workbench for an active one', async () => {
    const { user } = setupApp();
    await user.click(screen.getByTestId('new-iteration-p-data'));
    expect(await screen.findByTestId('wizard-step-1')).toBeInTheDocument();
    expect(screen.getByTestId('story-pilot-app')).toHaveAttribute('data-route-page', 'wizard');
  });

  it('opens the workbench from a project card and from the todo action', async () => {
    const { user } = setupApp();
    await user.click(screen.getByTestId('open-workbench-p-panda'));
    await waitFor(() => expect(screen.getByTestId('story-pilot-app')).toHaveAttribute('data-route-page', 'workbench'));
    expect(screen.getByTestId('story-pilot-app')).toHaveAttribute('data-route-node', 'clarify');
  });

  it('navigates to the workbench from the todo action link', async () => {
    const { user } = setupApp();
    const row = screen.getByTestId('todo-it-712374788');
    await user.click(within(row).getByRole('button', { name: '去验收 →' }));
    await waitFor(() => expect(screen.getByTestId('story-pilot-app')).toHaveAttribute('data-route-page', 'workbench'));
    expect(screen.getByTestId('story-pilot-app')).toHaveAttribute('data-route-node', 'accept');
    expect(screen.getByTestId('node-view')).toHaveAttribute('data-node', 'accept');
  });
});

describe('ProjectDetailPage', () => {
  it('shows the settings summary and iteration rows for the primary project', () => {
    setupApp({ route: { page: 'project', projectId: 'p-panda' } });
    expect(screen.getByRole('heading', { level: 1, name: 'panda-claw-web' })).toBeInTheDocument();
    const card = screen.getByTestId('project-settings-card');
    expect(card).toHaveTextContent('Chapanda 前端 · 开发联调');
    expect(card).toHaveTextContent('Codex');
    expect(card).toHaveTextContent('qa');
    expect(card).toHaveTextContent('Mock');
    expect(card).toHaveTextContent('/mock/');
    expect(card).toHaveTextContent('真实');
    expect(card).toHaveTextContent('/api/');
    expect(card).toHaveTextContent('已连接');
    expect(card).toHaveTextContent('chapanda-website-service');
    expect(card).toHaveTextContent('默认参考文件');
    expect(card).toHaveTextContent('2 个');
    expect(card).toHaveTextContent('继承全局');
    expect(card).toHaveTextContent('.story-pilot/self-check.md');
    expect(within(card).queryByRole('button', { name: '编辑设置 →' })).toBeNull();

    const iterations = screen.getByTestId('project-iterations');
    expect(iterations).toHaveTextContent('3 个活跃 · 共 4 个');
    expect(screen.getByTestId('iteration-row-it-712374811')).toHaveTextContent('需求澄清');
    expect(screen.getByTestId('iteration-row-it-712374811')).toHaveTextContent('继续处理 →');
    expect(screen.getByTestId('iteration-row-it-712374788')).toHaveTextContent('实现验收');
    expect(screen.getByTestId('iteration-row-it-712374788')).toHaveTextContent(
      'verify/2026-12-28_id_712374788 · 3 个任务待验收。',
    );
    const completed = screen.getByTestId('iteration-row-it-712374766');
    expect(completed).toHaveTextContent('已提测');
    expect(within(completed).getByRole('link', { name: '打开 MR →' })).toHaveAttribute(
      'href',
      'https://codeup.aliyun.com/chapanda/panda-claw-web/change/2481',
    );
    expect(screen.queryByTestId('iteration-row-it-712374700')).toBeNull();
  });

  it('edits and saves project defaults plus the project self-check prompt', async () => {
    const { api, user } = setupApp({ route: { page: 'project', projectId: 'p-panda' } });
    await user.click(screen.getByTestId('open-project-settings'));
    const drawer = screen.getByTestId('project-settings-drawer');
    expect(drawer).toHaveTextContent('项目设置');
    expect(within(drawer).getByText(/项目默认不会影响进行中的迭代/)).toBeInTheDocument();

    await user.selectOptions(screen.getByLabelText('默认 Code Agent'), 'claude');
    const target = screen.getByLabelText('提测目标分支');
    await user.clear(target);
    await user.type(target, 'release');
    const mockPrefix = screen.getByLabelText('Mock 前缀');
    await user.clear(mockPrefix);
    await user.type(mockPrefix, '/mock2/');
    const realPrefix = screen.getByLabelText('真实前缀');
    await user.clear(realPrefix);
    await user.type(realPrefix, '/real2/');
    const refInput = screen.getByLabelText('默认参考文件');
    expect(refInput).toHaveValue('packages/panel/src/api/commodity.ts\npackages/panel/src/api/types/commodity.d.ts');
    await user.click(screen.getByTestId('project-ref-pick'));
    await waitFor(() =>
      expect(screen.getByTestId('project-ref-input')).toHaveValue(
        'packages/panel/src/api/commodity.ts\npackages/panel/src/api/types/commodity.d.ts\npackages/panel/src/pages/sku/SkuDialog.tsx',
      ),
    );
    await user.type(screen.getByLabelText('项目级自检提示词'), '项目自检规则');

    await user.click(screen.getByTestId('save-project-settings'));
    await waitFor(() => expect(screen.queryByTestId('project-settings-drawer')).toBeNull());

    const project = api.getSnapshot().projects.find((item) => item.id === 'p-panda')!;
    expect(project.defaults).toMatchObject({
      agent: 'claude',
      targetBranch: 'release',
      apiMockPrefix: '/mock2/',
      apiRealPrefix: '/real2/',
      referenceFiles: [
        'packages/panel/src/api/commodity.ts',
        'packages/panel/src/api/types/commodity.d.ts',
        'packages/panel/src/pages/sku/SkuDialog.tsx',
      ],
    });
    expect(project.selfCheckPrompt).toBe('项目自检规则');
    const card = screen.getByTestId('project-settings-card');
    expect(card).toHaveTextContent('Claude Code');
    expect(card).toHaveTextContent('release');
    expect(card).toHaveTextContent('/mock2/');
    expect(card).toHaveTextContent('/real2/');
    expect(card).toHaveTextContent('3 个');
    expect(card).toHaveTextContent('项目覆盖');
    expect(card).toHaveTextContent('.story-pilot/self-check.md');
  });

  it('accepts handwritten multiline reference paths, trims blank lines and merges local picks without duplicates', async () => {
    const { api, user } = setupApp({ route: { page: 'project', projectId: 'p-panda' } });
    await user.click(screen.getByTestId('open-project-settings'));
    const refInput = screen.getByTestId('project-ref-input');
    fireEvent.change(refInput, {
      target: { value: '  src/api/custom.ts  \n\nsrc/api/custom.ts\nsrc/api/other.ts\n' },
    });
    await user.click(screen.getByTestId('project-ref-pick'));
    await waitFor(() =>
      expect(screen.getByTestId('project-ref-input')).toHaveValue(
        'src/api/custom.ts\nsrc/api/other.ts\npackages/panel/src/pages/sku/SkuDialog.tsx',
      ),
    );
    await user.click(screen.getByTestId('save-project-settings'));
    await waitFor(() => expect(screen.queryByTestId('project-settings-drawer')).toBeNull());
    expect(api.getSnapshot().projects.find((item) => item.id === 'p-panda')!.defaults.referenceFiles).toEqual([
      'src/api/custom.ts',
      'src/api/other.ts',
      'packages/panel/src/pages/sku/SkuDialog.tsx',
    ]);
  });

  it('refuses to save prefixes without a leading slash and falls back to qa for an empty target branch', async () => {
    const { api, user } = setupApp({ route: { page: 'project', projectId: 'p-panda' } });
    await user.click(screen.getByTestId('open-project-settings'));
    const mockPrefix = screen.getByLabelText('Mock 前缀');
    await user.clear(mockPrefix);
    await user.type(mockPrefix, 'no-slash');
    await user.click(screen.getByTestId('save-project-settings'));
    expect(screen.getByTestId('project-settings-drawer')).toBeInTheDocument();
    expect(api.getSnapshot().projects.find((item) => item.id === 'p-panda')!.defaults.apiMockPrefix).toBe('/mock/');

    await user.clear(mockPrefix);
    await user.type(mockPrefix, '/mock/');
    await user.clear(screen.getByLabelText('提测目标分支'));
    await user.click(screen.getByTestId('save-project-settings'));
    await waitFor(() => expect(screen.queryByTestId('project-settings-drawer')).toBeNull());
    expect(api.getSnapshot().projects.find((item) => item.id === 'p-panda')!.defaults.targetBranch).toBe('qa');
    expect(api.getSnapshot().projects.find((item) => item.id === 'p-panda')!.selfCheckPrompt).toBeNull();
  });

  it('keeps the drawer open when saving project defaults fails', async () => {
    const snapshot = createFixedDemoSnapshot('clarify');
    const api = new MockStoryPilotApi(snapshot);
    api.updateProjectConfig = async () => {
      throw new Error('写入失败');
    };
    const user = userEvent.setup();
    render(
      <StoryPilotApp
        api={api}
        initialSnapshot={snapshot}
        initialRoute={{ page: 'project', projectId: 'p-panda' }}
        syncHash={false}
      />,
    );
    await user.click(screen.getByTestId('open-project-settings'));
    await user.click(screen.getByTestId('save-project-settings'));
    await waitFor(() => expect(screen.getByTestId('app-busy-count')).toHaveTextContent('0'));
    expect(screen.getByTestId('project-settings-drawer')).toBeInTheDocument();
    expect(api.getSnapshot().projects.find((item) => item.id === 'p-panda')!.defaults.targetBranch).toBe('qa');
  });

  it('cancels the settings drawer without saving', async () => {
    const { api, user } = setupApp({ route: { page: 'project', projectId: 'p-panda' } });
    await user.click(screen.getByTestId('open-project-settings'));
    const target = screen.getByLabelText('提测目标分支');
    await user.clear(target);
    await user.type(target, 'changed');
    await user.click(within(screen.getByTestId('project-settings-drawer')).getByRole('button', { name: '取消' }));
    expect(screen.queryByTestId('project-settings-drawer')).toBeNull();
    expect(api.getSnapshot().projects.find((item) => item.id === 'p-panda')!.defaults.targetBranch).toBe('qa');

    // The header's 项目设置 button reopens the drawer; the duplicate shortcut is gone.
    await user.click(screen.getByTestId('open-project-settings'));
    expect(screen.getByTestId('project-settings-drawer')).toBeInTheDocument();
  });

  it('opens the binding dialog and starts the iteration wizard from the header', async () => {
    const { user } = setupApp({ route: { page: 'project', projectId: 'p-panda' } });
    await user.click(screen.getByTestId('open-project-settings'));
    const drawer = screen.getByTestId('project-settings-drawer');
    expect(drawer).toHaveTextContent('飞书绑定');
    await user.click(within(drawer).getByTestId('project-settings-binding'));
    expect(screen.getByTestId('binding-dialog')).toBeInTheDocument();
    await user.click(screen.getByTestId('binding-cancel'));
    expect(screen.queryByTestId('binding-dialog')).toBeNull();
    await user.click(within(drawer).getByRole('button', { name: '取消' }));
    expect(screen.queryByTestId('project-settings-drawer')).toBeNull();

    await user.click(screen.getByTestId('new-iteration-button'));
    expect(await screen.findByTestId('wizard-step-1')).toBeInTheDocument();
    expect(screen.getByTestId('story-pilot-app')).toHaveAttribute('data-route-page', 'wizard');
  });

  it('opens the iteration workbench from an iteration row', async () => {
    const { user } = setupApp({ route: { page: 'project', projectId: 'p-panda' } });
    await user.click(
      within(screen.getByTestId('iteration-row-it-712374788')).getByRole('button', { name: /#712374788/ }),
    );
    await waitFor(() => expect(screen.getByTestId('story-pilot-app')).toHaveAttribute('data-route-page', 'workbench'));
    expect(screen.getByTestId('story-pilot-app')).toHaveAttribute('data-route-node', 'accept');
    expect(screen.getByRole('heading', { level: 1, name: '订单列表状态重构' })).toBeInTheDocument();
    expect(screen.getByTestId('node-view')).toHaveAttribute('data-node', 'accept');
  });

  it('renders cancelled and non-waiting active iterations with their own row affordances', async () => {
    const snapshot = createFixedDemoSnapshot('clarify');
    const primary = snapshot.iterations.find((item) => item.id === 'it-712374811')!;
    primary.status = 'cancelled';
    primary.stages.clarify = { ...primary.stages.clarify!, status: 'interrupted', summary: '已取消，保留现场。' };
    const secondary = snapshot.iterations.find((item) => item.id === 'it-712374788')!;
    secondary.stage = 'implement';
    delete secondary.stages.accept;
    secondary.stages.implement = {
      key: 'implement',
      status: 'passed',
      gate: 'passed',
      round: 1,
      summary: '4/4 任务已实现。',
      files: [],
    };
    const { user } = setupApp({ snapshot, route: { page: 'project', projectId: 'p-panda' } });
    const cancelled = screen.getByTestId('iteration-row-it-712374811');
    expect(cancelled).toHaveTextContent('已取消');
    expect(cancelled.querySelector('.task-orb')?.textContent).toBe('–');
    expect(within(cancelled).getByRole('button', { name: '查看 →' })).toBeInTheDocument();
    expect(cancelled).toHaveTextContent('已取消，保留现场。');

    const active = screen.getByTestId('iteration-row-it-712374788');
    expect(within(active).getByRole('button', { name: '查看 →' })).toBeInTheDocument();
    expect(active).toHaveTextContent('feature/712374788-order-state · 4/4 任务已实现。');
    expect(screen.getByTestId('project-iterations')).toHaveTextContent('2 个活跃 · 共 4 个');

    // The non-waiting active row's "查看 →" opens its persisted stage node.
    await user.click(within(active).getByRole('button', { name: '查看 →' }));
    await waitFor(() => expect(screen.getByTestId('story-pilot-app')).toHaveAttribute('data-route-page', 'workbench'));
    expect(screen.getByTestId('story-pilot-app')).toHaveAttribute('data-route-node', 'implement');
    expect(screen.getByTestId('node-view')).toHaveAttribute('data-node', 'implement');

    // Back to the project list, open the project via its card and use the project breadcrumb too.
    await user.click(screen.getByRole('link', { name: '需求领航员' }));
    await waitFor(() => expect(screen.getByTestId('story-pilot-app')).toHaveAttribute('data-route-page', 'projects'));
    await user.click(screen.getByTestId('open-project-p-panda'));
    await waitFor(() => expect(screen.getByTestId('story-pilot-app')).toHaveAttribute('data-route-page', 'project'));
    await user.click(screen.getByRole('link', { name: '需求领航员' }));
    await waitFor(() => expect(screen.getByTestId('story-pilot-app')).toHaveAttribute('data-route-page', 'projects'));
    await user.click(screen.getByTestId('open-project-p-panda'));
    await waitFor(() => expect(screen.getByTestId('story-pilot-app')).toHaveAttribute('data-route-page', 'project'));

    const cancelledAgain = screen.getByTestId('iteration-row-it-712374811');
    await user.click(within(cancelledAgain).getByRole('button', { name: '查看 →' }));
    await waitFor(() => expect(screen.getByTestId('story-pilot-app')).toHaveAttribute('data-route-page', 'workbench'));
    expect(screen.getByTestId('story-pilot-app')).toHaveAttribute('data-route-node', 'clarify');
  });

  it('blocks iteration start for unsupported or non-trellis projects and shows warnings', () => {
    const snapshot = createFixedDemoSnapshot('clarify');
    const project = snapshot.projects.find((item) => item.id === 'p-panda')!;
    project.platform = 'unsupported';
    project.trellisOk = false;
    project.trellisVersion = null;
    project.trellisWarnings = ['缺少 .trellis'];
    project.dirty = true;
    project.binding = null;
    project.selfCheckPrompt = '项目自检';
    setupApp({ snapshot, route: { page: 'project', projectId: 'p-panda' } });
    const newButton = screen.getByTestId('new-iteration-button');
    expect(newButton).toBeDisabled();
    expect(newButton).toHaveAttribute('title', 'Trellis 未就绪或远端平台不受支持，不能启动迭代');
    const banner = screen.getByText(/Trellis 未就绪：缺少 \.trellis/).closest('[role="alert"]') as HTMLElement;
    expect(banner).not.toBeNull();
    expect(banner).toHaveTextContent('暂不能启动迭代：');
    expect(banner).toHaveTextContent('远端平台不受支持');
    expect(banner).toHaveTextContent('Trellis 未就绪：缺少 .trellis');
    expect(screen.getByText('Trellis 未就绪')).toBeInTheDocument();
    expect(screen.getByText('未支持的远端')).toBeInTheDocument();
    expect(screen.getByText('工作区有未提交改动')).toBeInTheDocument();
    expect(screen.getByText('未绑定飞书')).toBeInTheDocument();
    const card = screen.getByTestId('project-settings-card');
    expect(card).toHaveTextContent('未绑定');
    expect(within(card).queryByRole('button')).toBeNull();
    expect(card).toHaveTextContent('项目覆盖');
    expect(card).toHaveTextContent('.story-pilot/self-check.md');
    // The project-level warnings are repeated in the subtle note under the iterations panel.
    expect(screen.getAllByText(/缺少 \.trellis/).length).toBeGreaterThanOrEqual(2);
  });

  it('uses the fallback trellis warning text and handles a project with no iterations', () => {
    const snapshot = createFixedDemoSnapshot('clarify');
    const project = snapshot.projects.find((item) => item.id === 'p-panda')!;
    project.trellisOk = false;
    project.trellisWarnings = [];
    snapshot.iterations = snapshot.iterations.filter((item) => item.projectId !== 'p-data');
    setupApp({ snapshot, route: { page: 'project', projectId: 'p-panda' } });
    const banner = screen
      .getByText(/Trellis 未就绪：缺少 \.trellis 或技能视图/)
      .closest('[role="alert"]') as HTMLElement;
    expect(banner).not.toBeNull();
    expect(banner).toHaveTextContent('暂不能启动迭代：');
    expect(screen.getByTestId('new-iteration-button')).toBeDisabled();

    // Re-render the data project, which now has no iterations at all.
    const second = render(
      <StoryPilotApp
        api={new MockStoryPilotApi({ ...snapshot, rev: 999 })}
        initialSnapshot={{ ...snapshot, rev: 999 }}
        initialRoute={{ page: 'project', projectId: 'p-data' }}
        syncHash={false}
      />,
    );
    expect(within(second.container).getByText(/还没有迭代/)).toBeInTheDocument();
    expect(within(second.container).getByTestId('project-iterations')).toHaveTextContent('0 个活跃 · 共 0 个');
  });

  it('shows an empty state for a stale project route', async () => {
    const { user, view } = staleRoute({ page: 'project', projectId: 'p-gone' });
    expect(screen.getByText('这个项目已不在关联列表里')).toBeInTheDocument();
    // The breadcrumb's "全部项目" link returns to the project list.
    await user.click(screen.getByRole('link', { name: '需求领航员' }));
    await waitFor(() => expect(screen.getByTestId('story-pilot-app')).toHaveAttribute('data-route-page', 'projects'));
    expect(view.container.querySelector('[data-testid="project-grid"]')).not.toBeNull();
  });
});

describe('WizardPage', () => {
  it('walks through steps 1–3 and creates an iteration that lands on the clarify workbench', async () => {
    const { api, user } = setupApp({ route: { page: 'project', projectId: 'p-panda' } });
    await user.click(screen.getByTestId('new-iteration-button'));
    expect(await screen.findByTestId('wizard-step-1')).toBeInTheDocument();

    // Stories auto-load for a bound project.
    const story = await screen.findByTestId('wizard-story-712374812');
    expect(story).toHaveAttribute('aria-pressed', 'false');
    expect(story).toHaveTextContent('本地：待关联');
    const busyStory = screen.getByTestId('wizard-story-712374811');
    expect(busyStory).toBeDisabled();
    expect(busyStory).toHaveTextContent('已有迭代');
    expect(screen.getByTestId('wizard-story-712374788')).toBeDisabled();

    await user.click(story);
    expect(story).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('已选 1 条')).toBeInTheDocument();
    const prd = screen.getByTestId('wizard-prd-input');
    await user.type(prd, 'not-a-link');
    await user.click(screen.getByTestId('wizard-next'));
    expect(screen.getByTestId('wizard-errors')).toHaveTextContent('PRD 需要是飞书云文档链接（https://…）');
    expect(screen.getByTestId('wizard-step-1')).toBeInTheDocument();

    await user.clear(prd);
    await user.type(prd, STORY_URL);
    await user.click(screen.getByTestId('wizard-next'));
    expect(await screen.findByTestId('wizard-step-2')).toBeInTheDocument();

    // Agent / target branch / prefixes are project-level now and shown read-only.
    expect(screen.queryByTestId('wizard-agent-claude')).toBeNull();
    expect(screen.getByTestId('wizard-project-inherited')).toHaveTextContent('Codex');
    expect(screen.getByTestId('wizard-project-inherited')).toHaveTextContent('目标 qa');
    expect(screen.getByTestId('wizard-project-inherited')).toHaveTextContent('Mock /mock/');
    const devBranch = screen.getByTestId('wizard-dev-branch');
    expect(devBranch).toHaveValue('main');
    await user.selectOptions(devBranch, 'verify/2026-12-28_id_712374788');
    expect(devBranch).toHaveValue('verify/2026-12-28_id_712374788');
    await user.selectOptions(devBranch, 'main');
    expect(devBranch).toHaveValue('main');
    await user.click(screen.getByTestId('wizard-next'));
    expect(await screen.findByTestId('wizard-step-3')).toBeInTheDocument();

    expect(screen.getByTestId('wizard-step-3')).toHaveTextContent('启动门禁通过');
    expect(screen.getAllByText(/#712374812 商品详情页推荐位/).length).toBeGreaterThan(0);
    expect(screen.getByText(STORY_URL)).toBeInTheDocument();
    expect(screen.getByTestId('wizard-step-3')).toHaveTextContent('Codex');
    expect(screen.getByTestId('wizard-step-3')).toHaveTextContent('qa');
    expect(screen.getByText('chapanda-website-service')).toBeInTheDocument();
    expect(screen.getByText('其余 3 个技能按同样规则冻结。')).toBeInTheDocument();

    await user.click(screen.getByTestId('wizard-submit'));
    await waitFor(() => expect(screen.getByTestId('story-pilot-app')).toHaveAttribute('data-route-page', 'workbench'));
    expect(screen.getByTestId('story-pilot-app')).toHaveAttribute('data-route-node', 'clarify');
    expect(screen.getByTestId('node-view')).toHaveAttribute('data-node', 'clarify');
    expect(screen.getByRole('heading', { level: 1, name: '商品详情页推荐位' })).toBeInTheDocument();
    expect(screen.getByTestId('task-list')).toBeInTheDocument();
    expect(screen.queryByTestId('wizard-step-3')).toBeNull();

    const created = api.getSnapshot().iterations.find((item) => item.id === 'it-712374812')!;
    expect(created).toBeTruthy();
    expect(created.title).toBe('商品详情页推荐位');
    expect(created.agent).toBe('codex');
    expect(created.developmentBranch).toBe('main');
    expect(created.targetBranch).toBe('qa');
    expect(created.config.apiSource).toBe('apifox');
    expect(created.prd.url).toBe(STORY_URL);
    expect(created.tasks).toHaveLength(4);
  });

  it('directly opens step 2 and validates API source, mode and location', async () => {
    const { api, user } = setupApp({ route: { page: 'wizard', projectId: 'p-panda', step: 2 } });
    expect(await screen.findByTestId('wizard-step-2')).toBeInTheDocument();
    expect(screen.getByTestId('wizard-source-apifox')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('wizard-apifox-summary')).toHaveTextContent('chapanda-website-service');
    expect(screen.queryByTestId('wizard-mock-prefix')).toBeNull();
    expect(screen.queryByTestId('wizard-target-branch')).toBeNull();
    expect(screen.queryByTestId('wizard-ref-input')).toBeNull();

    // Mode segment.
    await user.click(screen.getByTestId('wizard-mode-real'));
    expect(screen.getByTestId('wizard-mode-real')).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByTestId('wizard-mode-mock')).toHaveAttribute('aria-checked', 'false');
    await user.click(screen.getByTestId('wizard-mode-mock'));
    expect(screen.getByTestId('wizard-mode-mock')).toHaveAttribute('aria-checked', 'true');

    // Source switching and location.
    await user.click(screen.getByTestId('wizard-source-local-md'));
    expect(screen.getByLabelText('本地 Markdown 路径')).toBe(screen.getByTestId('wizard-api-location'));
    await user.click(screen.getByTestId('wizard-next'));
    expect(screen.getByTestId('wizard-errors')).toHaveTextContent('请填写文档链接或文件定位');
    await user.type(screen.getByTestId('wizard-api-location'), 'docs/api/commodity.md');
    await user.click(screen.getByTestId('wizard-source-infer'));
    expect(screen.getByLabelText('无需额外资料')).toBe(screen.getByTestId('wizard-api-location'));
    expect(screen.getByTestId('wizard-api-location')).toBeDisabled();
    expect(screen.getByTestId('wizard-api-location')).toHaveValue('');
    await user.click(screen.getByTestId('wizard-source-local-md'));
    expect(screen.getByTestId('wizard-api-doc-pick')).toBeInTheDocument();
    await user.click(screen.getByTestId('wizard-api-doc-pick'));
    await waitFor(() => expect(screen.getByTestId('wizard-api-location')).toHaveValue('docs/api/commodity.md'));
    await user.click(screen.getByTestId('wizard-next'));
    expect(await screen.findByTestId('wizard-step-3')).toBeInTheDocument();

    // Step 3 aggregates all step errors and blocks submit until they are fixed.
    expect(screen.getByTestId('wizard-step-3')).toHaveTextContent('配置待补齐');
    await user.click(screen.getByTestId('wizard-submit'));
    const gate = (await screen.findByText('启动门禁未通过：')).closest('[role="alert"]') as HTMLElement;
    expect(gate).not.toBeNull();
    expect(gate).toHaveTextContent('启动门禁未通过：');
    expect(gate).toHaveTextContent('请选择一条飞书需求');
    expect(gate).toHaveTextContent('PRD 需要是飞书云文档链接（https://…）');
    expect(screen.getByTestId('wizard-step-3')).toBeInTheDocument();

    // Editing step 2 and going back keeps the wizard open and the values intact.
    await user.click(screen.getByTestId('wizard-back'));
    expect(await screen.findByTestId('wizard-step-2')).toBeInTheDocument();
    expect(screen.getByTestId('wizard-api-location')).toHaveValue('docs/api/commodity.md');
    expect(api.getSnapshot().iterations.filter((item) => item.projectId === 'p-panda')).toHaveLength(4);
  });

  it('opens project settings as a modal from the wizard without losing the current step', async () => {
    const wizard = makeWizard({
      step: 2,
      workItemId: '712374812',
      storyTitle: '商品详情页推荐位',
      prdUrl: STORY_URL,
    });
    const { api, user } = setupApp({
      route: { page: 'wizard', projectId: 'p-panda', step: 2 },
      initialWizard: wizard,
    });
    expect(await screen.findByTestId('wizard-step-2')).toBeInTheDocument();
    await user.click(screen.getByTestId('wizard-open-project-settings'));
    const dialog = await screen.findByTestId('wizard-project-settings-dialog');
    expect(screen.getByTestId('wizard-step-2')).toBeInTheDocument();
    expect(screen.getByTestId('story-pilot-app')).toHaveAttribute('data-route-page', 'wizard');
    expect(within(dialog).queryByTestId('project-settings-binding')).toBeNull();
    expect(within(dialog).queryByTestId('project-apifox-section')).toBeNull();
    expect(within(dialog).queryByLabelText('项目级自检提示词')).toBeNull();

    const target = within(dialog).getByLabelText('提测目标分支');
    await user.clear(target);
    await user.type(target, 'release');
    await user.click(within(dialog).getByTestId('save-project-settings'));
    await waitFor(() => expect(screen.queryByTestId('wizard-project-settings-dialog')).toBeNull());
    expect(screen.getByTestId('wizard-step-2')).toBeInTheDocument();
    expect(screen.getByTestId('wizard-project-inherited')).toHaveTextContent('目标 release');
    expect(api.getSnapshot().projects.find((item) => item.id === 'p-panda')!.defaults.targetBranch).toBe('release');

    await user.click(screen.getByTestId('wizard-back'));
    expect(await screen.findByTestId('wizard-step-1')).toBeInTheDocument();
    expect(screen.getByTestId('wizard-prd-input')).toHaveValue(STORY_URL);
  });

  it('refreshes project branches from the wizard and selects a newly created branch', async () => {
    const { api, user } = setupApp({ route: { page: 'wizard', projectId: 'p-panda', step: 2 } });
    expect(await screen.findByTestId('wizard-step-2')).toBeInTheDocument();
    const branch = screen.getByTestId('wizard-dev-branch');
    expect(branch).not.toHaveTextContent('dev-v2.8-next');
    await user.click(screen.getByTestId('wizard-refresh-branches'));
    await waitFor(() => expect(branch).toHaveTextContent('dev-v2.8-next'));
    await user.selectOptions(branch, 'dev-v2.8-next');
    expect(branch).toHaveValue('dev-v2.8-next');
    expect(api.getSnapshot().projects.find((item) => item.id === 'p-panda')!.branches).toContain('dev-v2.8-next');
  });

  it('renders a complete step 3 draft and lets review cards jump between steps', async () => {
    const wizard = makeWizard({
      step: 3,
      workItemId: '712374812',
      storyTitle: '商品详情页推荐位',
      storyUrl: 'https://project.feishu.cn/chapanda_project/story/detail/712374812',
      prdUrl: STORY_URL,
      apiLocation: '商品中心',
    });
    const { user } = setupApp({
      route: { page: 'wizard', projectId: 'p-panda', step: 3 },
      initialWizard: wizard,
    });
    expect(screen.getByTestId('wizard-step-3')).toBeInTheDocument();
    expect(screen.getByTestId('wizard-step-3')).toHaveTextContent('chapanda-website-service');
    expect(screen.getByTestId('wizard-step-3')).toHaveTextContent('Codex');
    expect(screen.getByTestId('wizard-step-3')).toHaveTextContent('qa');

    await user.click(screen.getByRole('button', { name: /^开发分支与 API/ }));
    expect(await screen.findByTestId('wizard-step-2')).toBeInTheDocument();
    await user.click(screen.getByTestId('wizard-next'));
    expect(await screen.findByTestId('wizard-step-3')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^需求与 PRD/ }));
    expect(await screen.findByTestId('wizard-step-1')).toBeInTheDocument();
    expect(screen.getByTestId('wizard-prd-input')).toHaveValue(STORY_URL);
  });

  it('supports cancel and back navigation', async () => {
    const { user } = setupApp({ route: { page: 'project', projectId: 'p-panda' } });
    await user.click(screen.getByTestId('new-iteration-button'));
    await screen.findByTestId('wizard-step-1');
    await user.click(screen.getByTestId('wizard-cancel'));
    await waitFor(() => expect(screen.getByTestId('story-pilot-app')).toHaveAttribute('data-route-page', 'project'));

    await user.click(screen.getByTestId('new-iteration-button'));
    await pickStoryAndPrd(user);
    await user.click(screen.getByTestId('wizard-next'));
    expect(await screen.findByTestId('wizard-step-2')).toBeInTheDocument();
    await user.click(screen.getByTestId('wizard-back'));
    expect(await screen.findByTestId('wizard-step-1')).toBeInTheDocument();
    await user.click(screen.getByTestId('wizard-cancel-foot'));
    await waitFor(() => expect(screen.getByTestId('story-pilot-app')).toHaveAttribute('data-route-page', 'project'));
    expect(screen.getByTestId('project-settings-card')).toBeInTheDocument();
  });

  it('shows the binding prompt when the project has no feishu binding and does not load stories', async () => {
    const snapshot = createFixedDemoSnapshot('clarify');
    snapshot.projects.find((item) => item.id === 'p-panda')!.binding = null;
    const api = new MockStoryPilotApi(snapshot);
    const loadSpy = vi.fn(async () => []);
    api.loadMyStories = loadSpy;
    const user = userEvent.setup();
    render(
      <StoryPilotApp
        api={api}
        initialSnapshot={snapshot}
        initialRoute={{ page: 'wizard', projectId: 'p-panda', step: 1 }}
        syncHash={false}
      />,
    );
    expect(await screen.findByTestId('wizard-step-1')).toBeInTheDocument();
    expect(screen.getByText(/还没有绑定飞书项目空间/)).toBeInTheDocument();
    expect(screen.queryByTestId('wizard-story-712374812')).toBeNull();
    expect(screen.queryByText('暂无需求；点击「重新获取」。')).toBeNull();
    expect(loadSpy).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: '去配置飞书绑定 →' }));
    expect(screen.getByTestId('binding-dialog')).toBeInTheDocument();
  });

  it('surfaces story loading and load errors', async () => {
    const snapshot = createFixedDemoSnapshot('clarify');
    const api = new MockStoryPilotApi(snapshot);
    let rejectLoad: ((error: Error) => void) | null = null;
    const loadSpy = vi.fn(
      () =>
        new Promise<never>((_resolve, reject) => {
          rejectLoad = reject;
        }),
    );
    api.loadMyStories = loadSpy;
    const user = userEvent.setup();
    render(
      <StoryPilotApp
        api={api}
        initialSnapshot={snapshot}
        initialRoute={{ page: 'wizard', projectId: 'p-panda', step: 1 }}
        syncHash={false}
      />,
    );
    expect(await screen.findByText('正在通过飞书项目接口获取“我参与的需求”…')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '获取中…' })).toBeDisabled();

    rejectLoad!(new Error('接口 500'));
    expect(await screen.findByText('获取需求列表失败：接口 500')).toBeInTheDocument();

    // Retrying flips back to the loading state; a second failure is surfaced too.
    await user.click(screen.getByRole('button', { name: '重新获取' }));
    expect(loadSpy).toHaveBeenCalledTimes(2);
    expect(await screen.findByText('正在通过飞书项目接口获取“我参与的需求”…')).toBeInTheDocument();
    rejectLoad!(new Error('第二次失败'));
    expect(await screen.findByText('获取需求列表失败：第二次失败')).toBeInTheDocument();
  });

  it('shows the empty story message when the API returns no stories', async () => {
    const snapshot = createFixedDemoSnapshot('clarify');
    const api = new MockStoryPilotApi(snapshot);
    api.loadMyStories = async () => [];
    render(
      <StoryPilotApp
        api={api}
        initialSnapshot={snapshot}
        initialRoute={{ page: 'wizard', projectId: 'p-panda', step: 1 }}
        syncHash={false}
      />,
    );
    expect(await screen.findByText('暂无需求；点击「重新获取」。')).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: '重新获取' }));
    expect(screen.getByTestId('wizard-step-1')).toBeInTheDocument();
  });

  it('reports an unavailable project agent and a missing development branch on step 2', async () => {
    const snapshot = createFixedDemoSnapshot('clarify');
    snapshot.settings.agents = snapshot.settings.agents.map((agent) =>
      agent.kind === 'codex' ? { ...agent, available: false } : agent,
    );
    const wizard = makeWizard({ step: 2, agent: 'codex', developmentBranch: 'no-such-branch' });
    const { user } = setupApp({
      snapshot,
      route: { page: 'wizard', projectId: 'p-panda', step: 2 },
      initialWizard: wizard,
    });
    expect(screen.getByTestId('wizard-step-2')).toBeInTheDocument();
    await user.click(screen.getByTestId('wizard-next'));
    const errors = screen.getByTestId('wizard-errors');
    expect(errors).toHaveTextContent('项目默认 Agent 当前不可用，请到项目设置更换');
    expect(errors).toHaveTextContent('开发主分支必须是项目中已存在的分支');
    expect(screen.getByTestId('wizard-step-2')).toBeInTheDocument();
  });

  it('opens project detail from the wizard breadcrumb', async () => {
    const { user } = setupApp({ route: { page: 'wizard', projectId: 'p-panda', step: 1 } });
    await screen.findByTestId('wizard-step-1');
    await user.click(screen.getByRole('link', { name: 'panda-claw-web' }));
    await waitFor(() => expect(screen.getByTestId('story-pilot-app')).toHaveAttribute('data-route-page', 'project'));
    expect(screen.getByTestId('project-settings-card')).toBeInTheDocument();
  });

  it('returns to the project list from the missing-project breadcrumb', async () => {
    const { user } = staleRoute({ page: 'wizard', projectId: 'p-gone', step: 1 });
    expect(screen.getByText('找不到要启动迭代的项目')).toBeInTheDocument();
    await user.click(screen.getByRole('link', { name: '需求领航员' }));
    await waitFor(() => expect(screen.getByTestId('story-pilot-app')).toHaveAttribute('data-route-page', 'projects'));
    expect(screen.getByTestId('project-grid')).toBeInTheDocument();
  });

  it('shows an empty state for a wizard route whose project no longer exists', async () => {
    const { user } = staleRoute({ page: 'wizard', projectId: 'p-gone', step: 1 });
    expect(screen.getByText('找不到要启动迭代的项目')).toBeInTheDocument();
    expect(screen.getByTestId('story-pilot-app')).toHaveAttribute('data-route-page', 'wizard');
    await user.click(screen.getByRole('button', { name: '回到项目列表' }));
    await waitFor(() => expect(screen.getByTestId('story-pilot-app')).toHaveAttribute('data-route-page', 'projects'));
    expect(screen.getByTestId('project-grid')).toBeInTheDocument();
  });
});

describe('SettingsPage', () => {
  it('renders connectors, verifies, opens configuration and imports credentials', async () => {
    const { api, user } = setupApp({ route: { page: 'settings', section: 'connectors' } });
    expect(screen.getByRole('heading', { level: 1, name: '连接器与凭证' })).toBeInTheDocument();
    expect(screen.getByText('5 / 5 已连接')).toBeInTheDocument();
    const section = screen.getByTestId('connectors-section');
    expect(section).toHaveTextContent('外部连接器');
    expect(screen.queryByTestId('add-connector')).toBeNull();
    expect(section).not.toHaveTextContent('添加连接器');
    expect(screen.getByTestId('connector-feishuProject')).toHaveTextContent('已连接');
    expect(screen.getByTestId('connector-feishuProject')).toHaveTextContent('尾号 ab12 · 全局 MCP 导入');
    expect(screen.getByTestId('connector-yunxiao')).toHaveTextContent('Git push ✓');
    expect(screen.getByTestId('connector-github')).toHaveTextContent('Git push ✓');
    expect(screen.getByTestId('connector-agents')).toHaveTextContent('Code Agent');
    expect(screen.getByTestId('connector-agents')).toHaveTextContent('配置指引');
    expect(screen.getByTestId('connector-agents')).toHaveTextContent('可用 3/3');
    expect(screen.getByTestId('connector-agents').querySelector('.chip')).toHaveAttribute('data-tone', 'green');
    const verifyFeishu = screen.getByTestId('verify-connector-feishuProject');
    expect(verifyFeishu).toHaveAttribute('data-glass-host');
    expect(verifyFeishu).toHaveClass('fsp-gbtn', 'fsp-gbtn-clear');
    expect(verifyFeishu).not.toHaveClass('bg-[var(--fsp-brand-bg)]');
    expect(screen.queryByTestId('agent-status-codex')).toBeNull();
    expect(screen.getByTestId('connector-apifox')).toHaveTextContent('Apifox MCP');
    expect(screen.getByTestId('connector-apifox')).toHaveTextContent('已连接');

    const before = api.getSnapshot().settings.connectors.find((item) => item.kind === 'yunxiao')!.verifiedAt;
    await user.click(screen.getByTestId('verify-connector-yunxiao'));
    await waitFor(() =>
      expect(api.getSnapshot().settings.connectors.find((item) => item.kind === 'yunxiao')!.verifiedAt).not.toBe(
        before,
      ),
    );

    await user.click(screen.getByTestId('configure-connector-github'));
    expect(await screen.findByTestId('credential-dialog')).toBeInTheDocument();
    expect(screen.getByText('GitHub · 连接配置')).toBeInTheDocument();
    await user.click(screen.getByTestId('credential-cancel'));
    expect(screen.queryByTestId('credential-dialog')).toBeNull();

    await user.click(screen.getByTestId('configure-connector-feishuProject'));
    expect(await screen.findByTestId('credential-dialog')).toBeInTheDocument();
    expect(screen.getByText('飞书项目 · 连接配置')).toBeInTheDocument();
    await user.click(screen.getByTestId('credential-import-global'));
    await waitFor(() => expect(screen.queryByTestId('credential-dialog')).toBeNull());

    await user.click(screen.getByRole('link', { name: '内置技能' }));
    expect(await screen.findByTestId('skills-section')).toBeInTheDocument();

    // The settings breadcrumb returns to the projects list.
    await user.click(screen.getByRole('link', { name: '需求领航员' }));
    await waitFor(() => expect(screen.getByTestId('story-pilot-app')).toHaveAttribute('data-route-page', 'projects'));
    expect(screen.getByTestId('project-grid')).toBeInTheDocument();
  });

  it('renders unconfigured connectors and imports the global feishu token', async () => {
    const { api, user } = setupApp({ scenario: 'empty', route: { page: 'settings', section: 'connectors' } });
    expect(screen.getByText('0 / 5 已连接')).toBeInTheDocument();
    expect(screen.getByTestId('connector-feishuProject')).toHaveTextContent('未配置：可导入全局飞书项目 MCP');
    expect(screen.getByTestId('connector-feishuDoc')).toHaveTextContent('未配置：需单独配置飞书云文档凭证');
    await user.click(screen.getByTestId('verify-connector-feishuDoc'));
    await waitFor(() => expect(screen.getByTestId('app-busy-count')).toHaveTextContent('0'));
    expect(api.getSnapshot().settings.connectors.find((item) => item.kind === 'feishuDoc')!.configured).toBe(false);

    await user.click(screen.getByTestId('configure-connector-feishuProject'));
    const dialog = await screen.findByTestId('credential-dialog');
    expect(dialog).toHaveTextContent('飞书项目 · 连接配置');
    expect(dialog).toHaveTextContent('尚未配置');
    await user.click(screen.getByTestId('credential-import-global'));
    await waitFor(() => expect(screen.queryByTestId('credential-dialog')).toBeNull());
    await waitFor(() => expect(screen.getByTestId('connector-feishuProject')).toHaveTextContent('已连接'));
    expect(api.getSnapshot().settings.connectors.find((item) => item.kind === 'feishuProject')!.tail).toBe('ab12');
  });

  it('renders connector fallbacks for detail, git-push state and unknown statuses', () => {
    const snapshot = createFixedDemoSnapshot('clarify');
    const connector = (kind: string) => snapshot.settings.connectors.find((item) => item.kind === kind)!;
    const project = connector('feishuProject');
    project.status = 'auth_failed';
    project.detail = null;
    project.tail = 'zz99';
    project.verifiedAt = '2026-12-29T09:10:00+08:00';
    const yunxiao = connector('yunxiao');
    yunxiao.gitPushOk = null;
    const github = connector('github');
    github.gitPushOk = false;
    const doc = connector('feishuDoc');
    doc.status = 'weird' as never;
    setupApp({ snapshot, route: { page: 'settings', section: 'connectors' } });
    expect(screen.getByTestId('connector-feishuProject')).toHaveTextContent('认证失效');
    expect(screen.getByTestId('connector-feishuProject')).toHaveTextContent(/尾号 zz99 · 验证于/);
    expect(screen.getByTestId('connector-yunxiao')).toHaveTextContent('Git push 未验证');
    expect(screen.getByTestId('connector-github')).toHaveTextContent('Git push ✗');
    expect(screen.getByTestId('connector-feishuDoc')).toHaveTextContent('待验证');
    expect(screen.getByTestId('connector-apifox')).toHaveTextContent('Apifox MCP');
  });

  it('counts only available agents in the agent card chip', () => {
    const snapshot = createFixedDemoSnapshot('clarify');
    const agents = snapshot.settings.agents;
    agents[0].available = false;
    agents[1].available = false;
    setupApp({ snapshot, route: { page: 'settings', section: 'connectors' } });
    const card = screen.getByTestId('connector-agents');
    expect(card).toHaveTextContent('可用 1/3');
    expect(card.querySelector('.chip')).toHaveAttribute('data-tone', 'amber');
  });

  it('shows a red agent chip when every agent is unavailable', () => {
    const snapshot = createFixedDemoSnapshot('clarify');
    snapshot.settings.agents.forEach((agent) => {
      agent.available = false;
    });
    setupApp({ snapshot, route: { page: 'settings', section: 'connectors' } });
    const card = screen.getByTestId('connector-agents');
    expect(card).toHaveTextContent('可用 0/3');
    expect(card.querySelector('.chip')).toHaveAttribute('data-tone', 'red');
  });

  it('uploads a valid skill package and confirms two versions with the new glass action buttons', async () => {
    const { api, user } = setupApp({ route: { page: 'settings', section: 'skills' } });
    expect(screen.getByRole('heading', { level: 1, name: '内置技能' })).toBeInTheDocument();
    expect(screen.getByText('1 个覆盖生效')).toBeInTheDocument();
    const row = screen.getByTestId('skill-story-clarify');
    expect(row).toHaveTextContent('v1.4.0');
    expect(row).toHaveTextContent('上传覆盖');
    expect(screen.getByTestId('skill-api-apifox')).toHaveTextContent('内置默认');
    expect(screen.getByTestId('skill-api-apifox')).toHaveTextContent('v1.2.0');

    // Each skill is a card with an icon-only edit action and the green upload override action.
    expect(screen.queryByTestId('skill-upload-button')).toBeNull();
    expect(within(row).queryByTestId('skill-view-story-clarify')).toBeNull();
    expect(within(row).getByTestId('skill-edit-story-clarify')).toBeInTheDocument();
    expect(within(row).getByTestId('skill-edit-story-clarify')).toHaveAttribute('aria-label', '编辑');
    expect(within(row).getByTestId('skill-upload-story-clarify')).toBeInTheDocument();
    expect(screen.queryByTestId('skill-restore-story-clarify')).toBeNull();
    expect(screen.queryByTestId('skill-rollback-story-clarify')).toBeNull();
    expect(screen.getByTestId('skills-section')).not.toHaveTextContent('无在线代码编辑器');

    const input = screen.getByTestId('skill-upload-input');
    const packageOne = JSON.stringify({
      skillId: 'story-clarify',
      version: '1.5.0',
      entry: 'SKILL.md',
      files: { 'SKILL.md': '# skill v1.5\n', 'extra.md': 'extra', 'run.sh': 'echo hi' },
      scripts: ['run.sh'],
    });
    await user.upload(input, new File([packageOne], 'skill-1.5.json', { type: 'application/json' }));
    let dialog = await screen.findByTestId('skill-upload-dialog');
    expect(await within(dialog).findByText('校验通过')).toBeInTheDocument();
    expect(dialog).toHaveTextContent('需求澄清任务拆分 · story-clarify');
    expect(dialog).toHaveTextContent('版本 v1.5.0（当前生效 v1.4.0）');
    expect(dialog).toHaveTextContent('新增 2 个文件，修改 1 个文件，未变 0 个文件');
    expect(dialog).toHaveTextContent('包含可执行脚本：run.sh');
    expect(dialog).toHaveTextContent('这些脚本会被选定 Code Agent 执行');
    expect(within(dialog).getByTestId('skill-upload-confirm')).not.toBeDisabled();
    await user.click(within(dialog).getByTestId('skill-upload-confirm'));
    await waitFor(() => expect(screen.queryByTestId('skill-upload-dialog')).toBeNull());
    expect(screen.getByTestId('skill-story-clarify')).toHaveTextContent('v1.5.0');

    const packageTwo = JSON.stringify({
      skillId: 'story-clarify',
      version: '1.6.0',
      entry: 'SKILL.md',
      files: { 'SKILL.md': '# skill v1.6\n' },
    });
    await user.upload(input, new File([packageTwo], 'skill-1.6.json', { type: 'application/json' }));
    dialog = await screen.findByTestId('skill-upload-dialog');
    expect(await within(dialog).findByText('校验通过')).toBeInTheDocument();
    expect(dialog).toHaveTextContent('版本 v1.6.0（当前生效 v1.5.0）');
    await user.click(within(dialog).getByTestId('skill-upload-confirm'));
    await waitFor(() => expect(screen.queryByTestId('skill-upload-dialog')).toBeNull());
    expect(api.getSnapshot().settings.skills.find((item) => item.skillId === 'story-clarify')!.version).toBe('1.6.0');
    expect(screen.getByTestId('skill-story-clarify')).toHaveTextContent('v1.6.0');
  });

  it('rejects an invalid skill package and surfaces parse failures', async () => {
    const { api, user } = setupApp({ route: { page: 'settings', section: 'skills' } });
    const input = screen.getByTestId('skill-upload-input');
    await user.upload(input, new File(['{}'], 'invalid.json', { type: 'application/json' }));
    let dialog = await screen.findByTestId('skill-upload-dialog');
    expect(await within(dialog).findByText('校验未通过')).toBeInTheDocument();
    expect(dialog).toHaveTextContent('不能覆盖当前版本：');
    expect(dialog).toHaveTextContent('skillId 不匹配：只能覆盖六个内置技能之一');
    expect(dialog).toHaveTextContent('缺少入口文件 entry');
    expect(dialog).toHaveTextContent('技能包至少需要一个文件');
    expect(within(dialog).getByTestId('skill-upload-confirm')).toBeDisabled();
    await user.click(within(dialog).getByTestId('skill-upload-cancel'));
    await waitFor(() => expect(screen.queryByTestId('skill-upload-dialog')).toBeNull());
    expect(screen.getByTestId('skill-story-clarify')).toHaveTextContent('v1.4.0');

    api.previewSkillUpload = async () => {
      throw new Error('解析服务不可用');
    };
    await user.upload(input, new File(['{}'], 'boom.json', { type: 'application/json' }));
    dialog = await screen.findByTestId('skill-upload-dialog');
    await waitFor(() => expect(dialog).toHaveTextContent('技能包校验失败：解析服务不可用'));
    expect(within(dialog).getByTestId('skill-upload-confirm')).toBeDisabled();
    await user.click(within(dialog).getByTestId('skill-upload-cancel'));
  });

  it('edits and restores global self-check, toggles reminders in their own section and opens the reminders page', async () => {
    const { api, user } = setupApp({ route: { page: 'settings', section: 'self-check' } });
    expect(screen.getByRole('heading', { level: 1, name: '全局自检配置' })).toBeInTheDocument();
    const prompt = screen.getByTestId('global-selfcheck-prompt');
    expect(prompt).toHaveValue(api.getSnapshot().settings.globalSelfCheckPrompt);
    const rounds = screen.getByTestId('selfcheck-max-rounds');
    expect(rounds).toHaveValue(3);
    expect(screen.getByTestId('restore-global-defaults')).toBeInTheDocument();

    fireEvent.change(rounds, { target: { value: '0' } });
    expect(screen.getByText('最大轮次必须是 1–10 的整数')).toBeInTheDocument();
    expect(screen.getByTestId('save-global-defaults')).toBeDisabled();
    fireEvent.change(rounds, { target: { value: '11' } });
    expect(screen.getByText('最大轮次必须是 1–10 的整数')).toBeInTheDocument();
    fireEvent.change(rounds, { target: { value: '4' } });
    expect(screen.queryByText('最大轮次必须是 1–10 的整数')).toBeNull();
    fireEvent.change(prompt, { target: { value: '自定义全局提示词' } });
    await user.click(screen.getByTestId('save-global-defaults'));
    await waitFor(() => {
      const settings = api.getSnapshot().settings;
      expect(settings.globalSelfCheckPrompt).toBe('自定义全局提示词');
      expect(settings.selfCheckMaxRounds).toBe(4);
    });

    await user.click(screen.getByTestId('restore-global-defaults'));
    await waitFor(() => expect(api.getSnapshot().settings.globalSelfCheckPrompt).toBeNull());
    await waitFor(() => expect(screen.getByTestId('global-selfcheck-prompt')).toHaveValue(''));

    await user.click(screen.getByRole('link', { name: '提醒设置' }));
    expect(await screen.findByRole('heading', { level: 1, name: '提醒设置' })).toBeInTheDocument();
    const toggleSection = screen.getByTestId('reminder-toggle-section');
    expect(toggleSection).toHaveTextContent('已开启');
    await user.click(screen.getByRole('switch'));
    await waitFor(() => expect(api.getSnapshot().settings.notificationsEnabled).toBe(false));
    expect(within(toggleSection).getByText('已关闭')).toBeInTheDocument();
    await user.click(screen.getByRole('switch'));
    await waitFor(() => expect(api.getSnapshot().settings.notificationsEnabled).toBe(true));
    expect(within(toggleSection).getByText('已开启')).toBeInTheDocument();

    // The shared settings nav switches sections without leaving the page.
    await user.click(screen.getByRole('link', { name: '内置技能' }));
    expect(await screen.findByTestId('skills-section')).toBeInTheDocument();
    await user.click(screen.getByRole('link', { name: '全局自检配置' }));
    expect(await screen.findByTestId('self-check-section')).toBeInTheDocument();
    await user.click(screen.getByRole('link', { name: '提醒设置' }));
    expect(await screen.findByTestId('reminder-toggle-section')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '打开提醒中心 →' }));
    expect(await screen.findByTestId('notification-center')).toBeInTheDocument();
    expect(screen.getByTestId('story-pilot-app')).toHaveAttribute('data-route-page', 'reminders');
  });

  it('keeps the agent status card inside connectors and opens the agent config dialog', async () => {
    const { user } = setupApp({ route: { page: 'settings', section: 'connectors' } });
    const section = screen.getByTestId('connectors-section');
    expect(section).toHaveTextContent('Code Agent');
    expect(screen.getByTestId('connector-agents')).toBeInTheDocument();
    expect(screen.getByTestId('configure-agent')).toBeInTheDocument();
    // Apifox access credentials are global again; the project only selects an Apifox project.
    expect(screen.getByTestId('connector-apifox')).toBeInTheDocument();
    await user.click(screen.getByTestId('configure-agent'));
    expect(await screen.findByTestId('agent-config-dialog')).toBeInTheDocument();
    await user.click(screen.getByTestId('agent-config-close'));
    await user.click(screen.getByRole('link', { name: '内置技能' }));
    expect(await screen.findByTestId('skills-section')).toBeInTheDocument();
  });
});

describe('RemindersPage', () => {
  it('lists notifications, marks one read on click, navigates to the node and marks all read', async () => {
    const { api, user } = setupApp({ route: { page: 'reminders' } });
    expect(screen.getByRole('heading', { level: 1, name: '阶段强提醒' })).toBeInTheDocument();
    // The home breadcrumb returns to the projects list; "查看全部 →" brings us back here.
    await user.click(screen.getByRole('link', { name: '需求领航员' }));
    await waitFor(() => expect(screen.getByTestId('story-pilot-app')).toHaveAttribute('data-route-page', 'projects'));
    await user.click(screen.getByRole('button', { name: '查看全部 →' }));
    await screen.findByTestId('notification-center');
    const center = screen.getByTestId('notification-center');
    expect(center).toHaveTextContent('应用内提醒中心');
    expect(screen.getByTestId('notification-ntf-1')).toHaveAttribute('data-unread', 'true');
    expect(screen.getByTestId('notification-ntf-3')).toHaveAttribute('data-unread', 'false');
    const markAll = screen.getByTestId('mark-all-read');
    expect(markAll).not.toBeDisabled();

    await user.click(screen.getByTestId('notification-ntf-1'));
    await waitFor(() => expect(screen.getByTestId('story-pilot-app')).toHaveAttribute('data-route-page', 'workbench'));
    expect(screen.getByTestId('story-pilot-app')).toHaveAttribute('data-route-node', 'design');
    expect(api.getSnapshot().notifications.find((item) => item.id === 'ntf-1')!.read).toBe(true);

    await user.click(screen.getByRole('link', { name: '需求领航员' }));
    await waitFor(() => expect(screen.getByTestId('story-pilot-app')).toHaveAttribute('data-route-page', 'projects'));
    await user.click(screen.getByRole('button', { name: '查看全部 →' }));
    await screen.findByTestId('notification-center');
    expect(screen.getByTestId('notification-ntf-1')).toHaveAttribute('data-unread', 'false');

    await user.click(screen.getByTestId('mark-all-read'));
    await waitFor(() => expect(api.getSnapshot().notifications.every((item) => item.read)).toBe(true));
    await waitFor(() => expect(screen.getByTestId('mark-all-read')).toBeDisabled());
    expect(screen.getByTestId('notification-ntf-2')).toHaveAttribute('data-unread', 'false');
  });

  it('toggles strong reminders and sends a test notification only while enabled', async () => {
    const { api, user } = setupApp({ route: { page: 'reminders' } });
    const count = api.getSnapshot().notifications.length;
    const toggle = screen.getByRole('switch');
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByText('强提醒已开启')).toBeInTheDocument();

    await user.click(toggle);
    await waitFor(() => expect(api.getSnapshot().settings.notificationsEnabled).toBe(false));
    expect(screen.getByText('强提醒已关闭')).toBeInTheDocument();
    await user.click(screen.getByTestId('send-test-notification'));
    await waitFor(() => expect(screen.getByTestId('app-busy-count')).toHaveTextContent('0'));
    expect(api.getSnapshot().notifications).toHaveLength(count);
    expect(screen.queryByTestId('strong-toast')).toBeNull();

    await user.click(screen.getByRole('switch'));
    await waitFor(() => expect(api.getSnapshot().settings.notificationsEnabled).toBe(true));
    expect(screen.getByText('强提醒已开启')).toBeInTheDocument();
    await user.click(screen.getByTestId('send-test-notification'));
    await waitFor(() => expect(api.getSnapshot().notifications.length).toBe(count + 1));
    expect(await screen.findByTestId('strong-toast')).toHaveTextContent('需求领航员 · 测试通知');
    await user.click(screen.getByTestId('reminder-later'));
    expect(screen.queryByTestId('strong-toast')).toBeNull();
  });

  it('shows the empty notifications state', () => {
    const snapshot = createFixedDemoSnapshot('clarify');
    snapshot.notifications = [];
    setupApp({ snapshot, route: { page: 'reminders' } });
    expect(screen.getByText('还没有提醒记录')).toBeInTheDocument();
    expect(screen.getByTestId('mark-all-read')).toBeDisabled();
  });

  it('renders a warning dot for failed notifications with an empty body', async () => {
    const snapshot = createFixedDemoSnapshot('clarify');
    snapshot.notifications = [
      {
        id: 'ntf-failed',
        iterationId: 'it-712374811',
        projectId: 'p-panda',
        projectTitle: 'panda-claw-web',
        storyTitle: '商品筛选与 SKU 弹窗',
        workItemId: '712374811',
        stage: 'submit',
        kind: 'failed',
        title: '提测创建失败',
        body: '',
        actionLabel: null,
        createdAt: '2026-12-29T13:00:00+08:00',
        read: false,
        dedupeKey: 'it-712374811:submit:1:failed',
      },
    ];
    const { user } = setupApp({ snapshot, route: { page: 'reminders' } });
    const row = screen.getByTestId('notification-ntf-failed');
    expect(row.querySelector('.nc-dot.warn')).not.toBeNull();
    expect(row).toHaveTextContent('提测创建失败');
    expect(row).toHaveTextContent('panda-claw-web · #712374811 商品筛选与 SKU 弹窗');
    expect(row).not.toHaveTextContent(' · · ');
    await user.click(row);
    await waitFor(() => expect(screen.getByTestId('story-pilot-app')).toHaveAttribute('data-route-page', 'workbench'));
    expect(screen.getByTestId('story-pilot-app')).toHaveAttribute('data-route-node', 'submit');
  });
});
