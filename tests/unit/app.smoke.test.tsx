import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { StoryPilotApp } from '@/App';
import { createFixedDemoSnapshot } from '@/lib/fixtures';
import { MockStoryPilotApi } from '@/lib/mockApi';
import type { AppRoute } from '@/lib/route';
import type { Snapshot, SnapshotFrame } from '@/types';

function demoScreen(route?: AppRoute) {
  const snapshot = createFixedDemoSnapshot('clarify');
  const api = new MockStoryPilotApi(snapshot);
  render(<StoryPilotApp api={api} initialSnapshot={snapshot} initialRoute={route} syncHash={false} />);
  return { snapshot, api, user: userEvent.setup() };
}

function staleRouteScreen(route: AppRoute) {
  const snapshot = createFixedDemoSnapshot('clarify');
  const api = new MockStoryPilotApi(snapshot);
  // A higher initial rev makes the reducer ignore the first stream frame, so the stale route
  // is not reconciled away before the page gets a chance to show its "missing" state.
  const initialSnapshot: Snapshot = { ...snapshot, rev: 999 };
  render(<StoryPilotApp api={api} initialSnapshot={initialSnapshot} initialRoute={route} syncHash={false} />);
  return { snapshot, api, user: userEvent.setup() };
}

describe('StoryPilotApp smoke', () => {
  it('renders the projects page from a fixed clarify snapshot', () => {
    demoScreen();
    const app = screen.getByTestId('story-pilot-app');
    expect(app).toHaveAttribute('data-route-page', 'projects');
    expect(app).not.toHaveAttribute('data-route-node');
    expect(screen.getByTestId('route-announcer')).toHaveTextContent('本地项目');
    expect(screen.getByTestId('app-project-count')).toHaveTextContent('2');
    expect(screen.getByTestId('app-busy-count')).toHaveTextContent('0');

    expect(screen.getByTestId('project-grid')).toBeInTheDocument();
    expect(screen.getByTestId('project-card-p-panda')).toBeInTheDocument();
    expect(screen.getByTestId('project-card-p-data')).toBeInTheDocument();
    expect(screen.getByTestId('open-project-p-panda')).toHaveTextContent('panda-claw-web');
    expect(screen.getByTestId('project-card-p-panda')).toHaveTextContent('有活跃迭代');
    expect(screen.getByTestId('project-card-p-data')).toHaveTextContent('空闲');
    expect(screen.getByTestId('project-card-p-panda')).toHaveTextContent('Trellis 0.6.17');
    expect(screen.getByTestId('project-card-p-panda')).toHaveTextContent('云效');
    expect(screen.getByTestId('open-workbench-p-panda')).toHaveTextContent('打开工作台 →');
    expect(screen.getByTestId('new-iteration-p-data')).toHaveTextContent('新建迭代 →');

    const panel = screen.getByTestId('pending-panel');
    expect(panel).toHaveTextContent('待我处理');
    expect(screen.getByTestId('todo-it-712374811')).toHaveTextContent('需求澄清待审批 · #712374811');
    expect(screen.getByTestId('todo-it-712374811')).toHaveTextContent('2 项待审批');
    expect(screen.getByTestId('todo-it-712374788')).toHaveTextContent('实现验收已就绪 · #712374788');
    expect(screen.getByTestId('todo-it-712374801')).toHaveTextContent('Mock 回收待确认 · #712374801');
    expect(within(panel).getByText('查看全部 →')).toBeInTheDocument();
  });

  it('navigates projects → project detail → workbench → projects → reminders by clicking', async () => {
    const { user } = demoScreen();
    await user.click(screen.getByTestId('open-project-p-panda'));
    await waitFor(() => expect(screen.getByTestId('story-pilot-app')).toHaveAttribute('data-route-page', 'project'));
    expect(screen.getByTestId('project-settings-card')).toBeInTheDocument();
    expect(screen.getByTestId('project-iterations')).toBeInTheDocument();
    expect(screen.getByTestId('iteration-row-it-712374811')).toBeInTheDocument();
    expect(screen.getByTestId('route-announcer')).toHaveTextContent('项目详情');

    await user.click(
      within(screen.getByTestId('iteration-row-it-712374811')).getByRole('button', { name: /#712374811/ }),
    );
    await waitFor(() => expect(screen.getByTestId('story-pilot-app')).toHaveAttribute('data-route-page', 'workbench'));
    expect(screen.getByTestId('story-pilot-app')).toHaveAttribute('data-route-node', 'clarify');
    expect(screen.getByTestId('node-view')).toHaveAttribute('data-node', 'clarify');
    expect(screen.getByTestId('route-announcer')).toHaveTextContent('迭代工作台');
    expect(screen.getByRole('heading', { level: 1, name: '商品筛选与 SKU 弹窗' })).toBeInTheDocument();
    expect(screen.getByTestId('flow-board')).toBeInTheDocument();

    // Breadcrumb goes back to the project list.
    await user.click(screen.getByRole('link', { name: '需求领航员' }));
    await waitFor(() => expect(screen.getByTestId('story-pilot-app')).toHaveAttribute('data-route-page', 'projects'));
    expect(screen.getByTestId('project-grid')).toBeInTheDocument();

    // "查看全部 →" opens the reminders page.
    await user.click(screen.getByRole('button', { name: '查看全部 →' }));
    await waitFor(() => expect(screen.getByTestId('story-pilot-app')).toHaveAttribute('data-route-page', 'reminders'));
    expect(screen.getByTestId('route-announcer')).toHaveTextContent('提醒中心');
    expect(screen.getByTestId('notification-center')).toBeInTheDocument();
  });

  it('opens a project workbench directly from a project card', async () => {
    const { user } = demoScreen();
    await user.click(screen.getByTestId('open-workbench-p-panda'));
    await waitFor(() => expect(screen.getByTestId('story-pilot-app')).toHaveAttribute('data-route-page', 'workbench'));
    expect(screen.getByTestId('story-pilot-app')).toHaveAttribute('data-route-node', 'clarify');
    expect(screen.getByTestId('node-view')).toHaveAttribute('data-node', 'clarify');
  });

  it('lands on the clarify task list when clicking a pending todo title', async () => {
    const { user } = demoScreen();
    const todo = screen.getByTestId('todo-it-712374811');
    await user.click(within(todo).getByRole('button', { name: /需求澄清待审批/ }));
    await waitFor(() => expect(screen.getByTestId('story-pilot-app')).toHaveAttribute('data-route-page', 'workbench'));
    expect(screen.getByTestId('story-pilot-app')).toHaveAttribute('data-route-node', 'clarify');
    expect(screen.getByTestId('task-list')).toBeInTheDocument();
    expect(screen.getByTestId('clarify-task-T-01')).toBeInTheDocument();
  });

  it('renders the wizard route from an initial route (controller rebuilds the draft)', () => {
    demoScreen({ page: 'wizard', projectId: 'p-panda', step: 1 });
    const app = screen.getByTestId('story-pilot-app');
    expect(app).toHaveAttribute('data-route-page', 'wizard');
    expect(screen.getByTestId('route-announcer')).toHaveTextContent('新建迭代');
    expect(screen.getByTestId('wizard-step-1')).toBeInTheDocument();
  });

  it('renders the settings section from an initial route', () => {
    demoScreen({ page: 'settings', section: 'connectors' });
    expect(screen.getByTestId('story-pilot-app')).toHaveAttribute('data-route-page', 'settings');
    expect(screen.getByTestId('route-announcer')).toHaveTextContent('设置');
    expect(screen.getByTestId('connectors-section')).toBeInTheDocument();
  });
});

describe('StoryPilotApp route reconciliation and error states', () => {
  it('shows the canonical empty state for a stale project route', async () => {
    const { user } = staleRouteScreen({ page: 'project', projectId: 'p-gone' });
    expect(screen.getByText('这个项目已不在关联列表里')).toBeInTheDocument();
    expect(screen.getByText(/它可能刚被移出/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '回到项目列表' }));
    await waitFor(() => expect(screen.getByTestId('story-pilot-app')).toHaveAttribute('data-route-page', 'projects'));
    expect(screen.getByTestId('project-grid')).toBeInTheDocument();
  });

  it('shows the canonical empty state for a stale iteration route and returns to project detail', async () => {
    const { user } = staleRouteScreen({ page: 'workbench', projectId: 'p-panda', iterationId: 'it-missing' });
    expect(screen.getByText('这个迭代已不在项目里')).toBeInTheDocument();
    expect(screen.queryByTestId('node-view')).toBeNull();
    await user.click(screen.getByRole('button', { name: '回到项目详情' }));
    await waitFor(() => expect(screen.getByTestId('story-pilot-app')).toHaveAttribute('data-route-page', 'project'));
    expect(screen.getByTestId('project-settings-card')).toBeInTheDocument();
  });

  it('links back to project detail from the stale-iteration breadcrumb', async () => {
    const { user } = staleRouteScreen({ page: 'workbench', projectId: 'p-panda', iterationId: 'it-missing' });
    expect(screen.getByText('这个迭代已不在项目里')).toBeInTheDocument();
    await user.click(screen.getByRole('link', { name: 'panda-claw-web' }));
    await waitFor(() => expect(screen.getByTestId('story-pilot-app')).toHaveAttribute('data-route-page', 'project'));
    expect(screen.getByTestId('project-settings-card')).toBeInTheDocument();
  });

  it('links to the project list from the stale-iteration breadcrumb', async () => {
    const { user } = staleRouteScreen({ page: 'workbench', projectId: 'p-panda', iterationId: 'it-missing' });
    expect(screen.getByText('这个迭代已不在项目里')).toBeInTheDocument();
    await user.click(screen.getByRole('link', { name: '需求领航员' }));
    await waitFor(() => expect(screen.getByTestId('story-pilot-app')).toHaveAttribute('data-route-page', 'projects'));
    expect(screen.getByTestId('project-grid')).toBeInTheDocument();
  });

  it('returns to the project list when both iteration and project are missing', async () => {
    const { user } = staleRouteScreen({ page: 'workbench', projectId: 'p-gone', iterationId: 'it-missing' });
    expect(screen.getByText('这个迭代已不在项目里')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '回到项目列表' }));
    await waitFor(() => expect(screen.getByTestId('story-pilot-app')).toHaveAttribute('data-route-page', 'projects'));
    expect(screen.getByTestId('project-grid')).toBeInTheDocument();
  });

  it('rejects an iteration that belongs to another project', () => {
    staleRouteScreen({ page: 'workbench', projectId: 'p-data', iterationId: 'it-712374811' });
    expect(screen.getByText('这个迭代已不在项目里')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '回到项目详情' })).toBeInTheDocument();
  });

  it('shows the loading skeleton until the first snapshot arrives', () => {
    const snapshot = createFixedDemoSnapshot('clarify');
    const api = new MockStoryPilotApi(snapshot);
    api.watchSnapshot = () => new Promise<void>(() => undefined);
    render(<StoryPilotApp api={api} syncHash={false} />);
    expect(screen.getByTestId('page-loading')).toBeInTheDocument();
    expect(screen.getByText('正在加载需求领航员…')).toBeInTheDocument();
    expect(screen.queryByTestId('story-pilot-app')).toBeNull();
  });

  it('shows the fatal error surface when the snapshot stream cannot connect', async () => {
    const snapshot = createFixedDemoSnapshot('clarify');
    const api = new MockStoryPilotApi(snapshot);
    api.watchSnapshot = () => Promise.reject(new Error('boom'));
    render(<StoryPilotApp api={api} syncHash={false} />);
    expect(screen.getByTestId('page-loading')).toBeInTheDocument();
    expect(await screen.findByText('无法读取需求领航员的数据')).toBeInTheDocument();
    expect(screen.getByText(/Host 侧暂时没有响应：boom/)).toBeInTheDocument();
    expect(screen.queryByTestId('story-pilot-app')).toBeNull();
    // Reconnect triggers a page reload.
    expect(() => screen.getByRole('button', { name: /重新连接/ })).not.toThrow();
    await userEvent.setup().click(screen.getByRole('button', { name: /重新连接/ }));
  });

  it('keeps the last snapshot visible with a reconnect banner when the stream drops', async () => {
    const snapshot = createFixedDemoSnapshot('clarify');
    const api = new MockStoryPilotApi(snapshot);
    api.watchSnapshot = () => Promise.reject(new Error('network down'));
    render(<StoryPilotApp api={api} initialSnapshot={snapshot} syncHash={false} />);
    expect(screen.getByTestId('story-pilot-app')).toBeInTheDocument();
    expect(await screen.findByText('实时数据连接中断')).toBeInTheDocument();
    expect(screen.getByText(/当前展示的是最近一次快照/)).toBeInTheDocument();
    expect(screen.getByTestId('project-grid')).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: '重新连接 →' }));
    expect(screen.getByTestId('project-grid')).toBeInTheDocument();
  });

  it('ignores an initial drawer when the route is not the workbench', () => {
    const snapshot = createFixedDemoSnapshot('clarify');
    const api = new MockStoryPilotApi(snapshot);
    render(
      <StoryPilotApp
        api={api}
        initialSnapshot={snapshot}
        initialRoute={{ page: 'projects' }}
        initialDrawer={{ kind: 'task', taskId: 'T-01', mode: 'detail' }}
        syncHash={false}
      />,
    );
    expect(screen.queryByTestId('task-drawer')).toBeNull();
    expect(screen.getByTestId('project-grid')).toBeInTheDocument();
  });

  it('opens an initial dialog through DialogHost', async () => {
    const user = userEvent.setup();
    const snapshot = createFixedDemoSnapshot('clarify');
    const api = new MockStoryPilotApi(snapshot);
    render(
      <StoryPilotApp
        api={api}
        initialSnapshot={snapshot}
        initialDialog={{ kind: 'info', title: '提示', message: '初始弹窗内容' }}
        syncHash={false}
      />,
    );
    expect(screen.getByTestId('info-dialog')).toBeInTheDocument();
    expect(screen.getByText('初始弹窗内容')).toBeInTheDocument();
    await user.click(screen.getByTestId('info-close'));
    expect(screen.queryByTestId('info-dialog')).toBeNull();
  });
});

describe('ReminderToast', () => {
  function setupControlledNotification() {
    const snapshot = createFixedDemoSnapshot('clarify');
    const api = new MockStoryPilotApi(snapshot);
    let emitFrame: ((frame: SnapshotFrame) => void) | null = null;
    api.watchSnapshot = (_signal, onFrame) => {
      emitFrame = onFrame;
      onFrame({ type: 'snapshot', rev: snapshot.rev, at: snapshot.generatedAt, snapshot });
    };
    render(<StoryPilotApp api={api} initialSnapshot={snapshot} syncHash={false} />);
    return {
      snapshot,
      emit: (frame: SnapshotFrame) => {
        act(() => emitFrame?.(frame));
      },
    };
  }

  const baseNotification = {
    id: 'ntf-runtime',
    iterationId: 'it-712374811',
    projectId: 'p-panda',
    projectTitle: 'panda-claw-web',
    storyTitle: '商品筛选与 SKU 弹窗',
    workItemId: '712374811',
    stage: 'design' as const,
    kind: 'waiting' as const,
    title: '页面设计已完成，等待你审批',
    body: '3 个 Artideck 设计',
    actionLabel: null,
    createdAt: '2026-12-29T13:09:00+08:00',
    read: false,
    dedupeKey: 'it-712374811:design:1',
  };

  it('shows a notification frame with a fallback action label and dismisses it', async () => {
    const user = userEvent.setup();
    const { emit } = setupControlledNotification();
    expect(screen.queryByTestId('strong-toast')).toBeNull();

    emit({ type: 'notification', rev: 8, at: '2026-12-29T13:09:00+08:00', notification: baseNotification });
    const toast = screen.getByTestId('strong-toast');
    expect(toast).toHaveAttribute('role', 'alert');
    expect(toast).toHaveTextContent('页面设计已完成，等待你审批');
    expect(toast).toHaveTextContent('3 个 Artideck 设计');
    expect(screen.getByTestId('reminder-action')).toHaveTextContent('查看');

    // Reminder action dismisses and navigates to the notification's stage.
    await user.click(screen.getByTestId('reminder-action'));
    await waitFor(() => expect(screen.getByTestId('story-pilot-app')).toHaveAttribute('data-route-page', 'workbench'));
    expect(screen.getByTestId('story-pilot-app')).toHaveAttribute('data-route-node', 'design');
    expect(screen.queryByTestId('strong-toast')).toBeNull();
  });

  it('dismisses without navigating, and remembers the dismissed id across frames', async () => {
    const user = userEvent.setup();
    const { emit } = setupControlledNotification();
    emit({ type: 'notification', rev: 8, at: '2026-12-29T13:09:00+08:00', notification: baseNotification });
    expect(screen.getByTestId('strong-toast')).toBeInTheDocument();
    await user.click(screen.getByTestId('reminder-later'));
    expect(screen.queryByTestId('strong-toast')).toBeNull();
    expect(screen.getByTestId('story-pilot-app')).toHaveAttribute('data-route-page', 'projects');

    emit({ type: 'notification', rev: 9, at: '2026-12-29T13:09:05+08:00', notification: baseNotification });
    expect(screen.queryByTestId('strong-toast')).toBeNull();

    // The header close button also dismisses a fresh reminder.
    emit({
      type: 'notification',
      rev: 10,
      at: '2026-12-29T13:09:10+08:00',
      notification: { ...baseNotification, id: 'ntf-runtime-2', title: '新的提醒', actionLabel: '去审批' },
    });
    expect(screen.getByTestId('strong-toast')).toHaveTextContent('新的提醒');
    expect(screen.getByTestId('reminder-action')).toHaveTextContent('去审批');
    await user.click(screen.getByRole('button', { name: '关闭提醒' }));
    expect(screen.queryByTestId('strong-toast')).toBeNull();
  });

  it('ignores frames without payloads and keeps the revision monotonic', () => {
    const { emit } = setupControlledNotification();
    expect(screen.queryByTestId('strong-toast')).toBeNull();
    emit({ type: 'notification', rev: 8, at: '2026-12-29T13:09:00+08:00' });
    expect(screen.queryByTestId('strong-toast')).toBeNull();
    emit({ type: 'heartbeat', rev: 9, at: '2026-12-29T13:09:05+08:00' });
    expect(screen.getByTestId('story-pilot-app')).toBeInTheDocument();
    // Older snapshot frames are ignored.
    emit({ type: 'snapshot', rev: 1, at: '2026-12-29T13:00:00+08:00', snapshot: createFixedDemoSnapshot('empty') });
    expect(screen.getByTestId('project-grid')).toBeInTheDocument();
  });

  it('sends a test notification from reminders and surfaces it as a strong toast', async () => {
    const user = userEvent.setup();
    const snapshot = createFixedDemoSnapshot('clarify');
    const api = new MockStoryPilotApi(snapshot);
    render(
      <StoryPilotApp api={api} initialSnapshot={snapshot} initialRoute={{ page: 'reminders' }} syncHash={false} />,
    );
    await user.click(screen.getByTestId('send-test-notification'));
    const toast = await screen.findByTestId('strong-toast');
    expect(toast).toHaveTextContent('需求领航员 · 测试通知');
    expect(toast).toHaveTextContent('这是一条测试强提醒');
    // Dismiss for the next assertion without navigating.
    await user.click(screen.getByTestId('reminder-later'));
    expect(screen.queryByTestId('strong-toast')).toBeNull();
    expect(screen.getByTestId('notification-center')).toBeInTheDocument();
  });
});
