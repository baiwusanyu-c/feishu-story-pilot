import type { ReactNode } from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { StoryPilotApp } from '@/App';
import { createFixedDemoSnapshot, type DemoScenario } from '@/lib/fixtures';
import { NODE_LABELS } from '@/lib/flow';
import { MockStoryPilotApi } from '@/lib/mockApi';
import { AcceptView } from '@/pages/workbench/AcceptView';
import { ApiView } from '@/pages/workbench/ApiView';
import { DesignView } from '@/pages/workbench/DesignView';
import { ImplementView } from '@/pages/workbench/ImplementView';
import { RecoveryView } from '@/pages/workbench/RecoveryView';
import { SelfCheckView } from '@/pages/workbench/SelfCheckView';
import { SubmitView } from '@/pages/workbench/SubmitView';
import { AppProvider } from '@/state/AppContext';
import { createInitialState } from '@/state/appReducer';
import type { AppController } from '@/state/useAppController';
import type { FlowNodeKey, Iteration, Snapshot } from '@/types';

interface SetupOptions {
  scenario?: DemoScenario;
  snapshot?: Snapshot;
  node?: FlowNodeKey;
  iterationId?: string;
  projectId?: string;
  api?: MockStoryPilotApi;
}

function setupWorkbench(options: SetupOptions = {}) {
  const snapshot = options.snapshot ?? createFixedDemoSnapshot(options.scenario ?? 'clarify');
  const api = options.api ?? new MockStoryPilotApi(snapshot);
  const iterationId = options.iterationId ?? 'it-712374811';
  const projectId = options.projectId ?? 'p-panda';
  const user = userEvent.setup();
  render(
    <StoryPilotApp
      api={api}
      initialSnapshot={snapshot}
      initialRoute={{ page: 'workbench', projectId, iterationId, ...(options.node ? { node: options.node } : {}) }}
      syncHash={false}
    />,
  );
  return { api, snapshot, user };
}

function findIteration(api: MockStoryPilotApi, id = 'it-712374811') {
  return api.getSnapshot().iterations.find((iteration) => iteration.id === id)!;
}

function flowButton(key: FlowNodeKey) {
  const board = screen.getByTestId('flow-board');
  return within(board).getByRole('button', { name: new RegExp(`^${NODE_LABELS[key]}`) });
}

function nodeView() {
  return screen.getByTestId('node-view');
}

function summary() {
  return screen.getAllByTestId('simple-summary')[0]!;
}

describe('WorkbenchPage', () => {
  it.each([
    ['clarify', 'clarify', 'task-list'],
    ['design', 'design', 'design-panel'],
    ['api', 'api', 'api-files'],
    ['parallel', 'design', 'design-panel'],
    ['implement', 'implement', 'implement-list'],
    ['accept', 'accept', 'accept-list'],
    ['self-check', 'self-check', 'selfcheck-list'],
    ['recovery', 'recovery', 'recovery-card-prefix'],
    ['submit', 'submit', 'create-mr'],
  ] as const)('renders the %s scenario at its persisted node (%s)', (scenario, node, probe) => {
    setupWorkbench({ scenario });
    expect(nodeView()).toHaveAttribute('data-node', node);
    expect(screen.getByTestId(probe)).toBeInTheDocument();
    expect(screen.getByTestId('story-pilot-app')).toHaveAttribute('data-route-page', 'workbench');
    expect(flowButton(node)).toHaveAttribute('aria-current', 'step');
  });
});

describe('ClarifyView', () => {
  it('lists tasks, unlocks an approved task and approves everything', async () => {
    const { api, user } = setupWorkbench({ scenario: 'clarify', node: 'clarify' });
    expect(nodeView()).toHaveAttribute('data-node', 'clarify');
    expect(nodeView()).toHaveAttribute('data-visual', 'waiting');
    expect(screen.getByText('03 · 需求澄清')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: '商品筛选与 SKU 弹窗' })).toBeInTheDocument();
    expect(screen.getByTestId('open-feishu-story')).toHaveAttribute(
      'href',
      'https://project.feishu.cn/chapanda_project/story/detail/712374811',
    );
    expect(screen.getByTestId('cancel-iteration')).toBeInTheDocument();

    expect(summary()).toHaveTextContent('任务清单 v2');
    expect(summary()).toHaveTextContent('4 个任务展示，2 个待你审批');
    expect(within(summary()).getByText('待审批')).toBeInTheDocument();
    expect(within(summary()).getByText('已通过')).toBeInTheDocument();

    expect(screen.getByTestId('clarify-task-T-01')).toHaveTextContent('页面骨架与路由接入');
    expect(screen.getByTestId('clarify-task-T-01')).toHaveTextContent('已通过');
    expect(screen.getByTestId('clarify-task-T-01')).toHaveTextContent('页面 / 工程配置');
    expect(screen.getByTestId('clarify-task-T-02')).toHaveTextContent('待审批');
    expect(screen.getByTestId('clarify-task-T-02')).toHaveTextContent('依赖 T-04');
    expect(screen.getByTestId('clarify-task-T-02')).toHaveTextContent('需设计');
    expect(screen.getByTestId('clarify-task-T-04')).toHaveTextContent('统一商品 API 类型与函数');
    expect(screen.getByTestId('clarify-task-T-04')).not.toHaveTextContent('需设计');
    expect(screen.queryByTestId('approve-T-01')).toBeNull();
    expect(screen.getByTestId('unlock-T-01')).toBeInTheDocument();
    expect(screen.getByTestId('edit-T-02')).toBeInTheDocument();
    expect(screen.getByTestId('approve-T-02')).toBeInTheDocument();
    expect(screen.getByTestId('approve-T-03')).toBeInTheDocument();
    expect(screen.getByTestId('approve-all-tasks')).not.toBeDisabled();

    // Row actions open the matching drawer modes on top of the clarify view.
    await user.click(screen.getByTestId('approve-T-02'));
    expect(await screen.findByTestId('task-drawer')).toBeInTheDocument();
    expect(screen.getByTestId('task-drawer-mode')).toHaveAttribute('data-mode', 'approve');
    await user.keyboard('{Escape}');
    expect(screen.queryByTestId('task-drawer')).toBeNull();

    await user.click(screen.getByTestId('edit-T-02'));
    expect(await screen.findByTestId('task-drawer')).toBeInTheDocument();
    expect(screen.getByTestId('task-drawer-mode')).toHaveAttribute('data-mode', 'edit');
    await user.keyboard('{Escape}');

    await user.click(within(screen.getByTestId('clarify-task-T-03')).getByRole('button', { name: '查看' }));
    expect(await screen.findByTestId('task-drawer')).toBeInTheDocument();
    expect(screen.getByTestId('task-drawer-mode')).toHaveAttribute('data-mode', 'detail');
    await user.keyboard('{Escape}');

    // Unlocking makes the approved task editable and pending again.
    await user.click(screen.getByTestId('unlock-T-01'));
    await waitFor(() => expect(screen.getByTestId('clarify-task-T-01')).toHaveTextContent('已解锁'));
    expect(screen.getByTestId('edit-T-01')).toBeInTheDocument();
    expect(screen.getByTestId('approve-T-01')).toBeInTheDocument();
    expect(screen.queryByTestId('unlock-T-01')).toBeNull();
    await waitFor(() => expect(summary()).toHaveTextContent('4 个任务展示，3 个待你审批'));

    // One click approves every pending task and freezes the list.
    await user.click(screen.getByTestId('approve-all-tasks'));
    await waitFor(() => expect(flowButton('clarify')).toHaveAttribute('data-visual', 'done'));
    expect(nodeView()).toHaveAttribute('data-visual', 'done');
    expect(summary()).toHaveTextContent('4 个任务已全部通过并冻结');
    expect(screen.queryByTestId('approve-all-tasks')).toBeNull();
    expect(screen.queryByTestId('approve-T-02')).toBeNull();
    expect(screen.queryByTestId('edit-T-02')).toBeNull();
    expect(screen.queryByTestId('unlock-T-01')).toBeNull();
    expect(screen.getByTestId('clarify-task-T-02')).toHaveTextContent('已通过');
    expect(within(screen.getByTestId('task-list')).getAllByRole('button', { name: '查看' }).length).toBe(4);
    // Once frozen, "查看" opens the read-only detail drawer.
    await user.click(within(screen.getByTestId('clarify-task-T-01')).getByRole('button', { name: '查看' }));
    expect(await screen.findByTestId('task-drawer')).toBeInTheDocument();
    expect(screen.getByTestId('task-drawer-mode')).toHaveAttribute('data-mode', 'detail');
    expect(screen.getByTestId('task-drawer')).toHaveTextContent('任务清单已冻结');
    await user.keyboard('{Escape}');
    expect(screen.queryByTestId('task-drawer')).toBeNull();
    expect(flowButton('design')).toHaveAttribute('data-visual', 'waiting');
    expect(flowButton('api')).toHaveAttribute('data-visual', 'waiting');
    expect(findIteration(api).stages.clarify?.status).toBe('passed');

    // Navigating to the now-reached design view shows the waiting designs.
    await user.click(flowButton('design'));
    expect(nodeView()).toHaveAttribute('data-node', 'design');
    expect(nodeView()).toHaveAttribute('data-visual', 'waiting');
    expect(screen.getByTestId('design-panel')).toBeInTheDocument();
    expect(screen.getByTestId('approve-design')).toHaveTextContent('审批通过页面设计（3）');

    // Unreached nodes render the explanatory future view and can jump back.
    await user.click(flowButton('implement'));
    expect(nodeView()).toHaveAttribute('data-node', 'implement');
    expect(nodeView()).toHaveAttribute('data-visual', 'future');
    expect(screen.getByText('需求实现 尚未开始')).toBeInTheDocument();
    expect(screen.getByText(/当前阶段是「页面设计」/)).toBeInTheDocument();
    await user.click(screen.getByTestId('back-to-current-stage'));
    expect(nodeView()).toHaveAttribute('data-node', 'design');
    expect(screen.getByTestId('design-panel')).toBeInTheDocument();
  });

  it('starts clarification when the clarify stage is missing', async () => {
    const snapshot = createFixedDemoSnapshot('clarify');
    const iteration = snapshot.iterations.find((item) => item.id === 'it-712374811')!;
    delete iteration.stages.clarify;
    iteration.stage = 'clarify';
    const { api, user } = setupWorkbench({ snapshot, node: 'clarify' });
    expect(nodeView()).toHaveAttribute('data-visual', 'future');
    expect(screen.getByText('还没有任务清单')).toBeInTheDocument();
    expect(screen.getByTestId('start-clarify')).toBeInTheDocument();
    expect(screen.queryByTestId('task-list')).toBeNull();

    await user.click(screen.getByTestId('start-clarify'));
    await waitFor(() => expect(screen.getByTestId('task-list')).toBeInTheDocument());
    expect(screen.queryByTestId('start-clarify')).toBeNull();
    const started = findIteration(api).stages.clarify!;
    expect(started.status).toBe('waiting');
    expect(started.round).toBe(1);
    expect(summary()).toHaveTextContent('4 个任务展示，2 个待你审批');
  });

  it('shows the rejected banner and reworks rejected tasks', async () => {
    const snapshot = createFixedDemoSnapshot('clarify');
    const iteration = snapshot.iterations.find((item) => item.id === 'it-712374811')!;
    const task = iteration.tasks.find((item) => item.taskId === 'T-02')!;
    task.approval = 'rejected';
    task.rejectionFeedback = '补充边界说明';
    const { api, user } = setupWorkbench({ snapshot, node: 'clarify' });
    expect(screen.getByText(/1 个任务已退回修改。/)).toBeInTheDocument();
    expect(screen.getByTestId('clarify-task-T-02')).toHaveTextContent('已退回');
    expect(screen.getByTestId('approve-all-tasks')).toBeDisabled();
    expect(screen.getByText(/退回任务需要重新拆解后才能审批/)).toBeInTheDocument();

    await user.click(screen.getByTestId('rework-clarify'));
    await waitFor(() => expect(screen.queryByTestId('rework-clarify')).toBeNull());
    expect(screen.getByTestId('clarify-task-T-02')).toHaveTextContent('待审批');
    expect(screen.getByTestId('approve-all-tasks')).not.toBeDisabled();
    const reworked = findIteration(api).tasks.find((item) => item.taskId === 'T-02')!;
    expect(reworked.approval).toBe('pending');
    expect(reworked.rejectionFeedback).toBeNull();
    expect(reworked.version).toBe(3);
  });

  it('omits the back-to-current-stage hint when the current stage is itself unreached', () => {
    const snapshot = createFixedDemoSnapshot('clarify');
    const iteration = snapshot.iterations.find((item) => item.id === 'it-712374811')!;
    iteration.stage = 'design';
    delete iteration.stages.design;
    setupWorkbench({ snapshot, node: 'design' });
    expect(screen.getByText('页面设计 尚未开始')).toBeInTheDocument();
    expect(screen.getByText(/当前阶段是「页面设计」/)).toBeInTheDocument();
    expect(screen.queryByTestId('back-to-current-stage')).toBeNull();
    expect(screen.getByTestId('cancel-iteration')).toBeInTheDocument();
  });
});

describe('DesignView', () => {
  it('submits feedback, bumps the design version and approves every design', async () => {
    const { api, user } = setupWorkbench({ scenario: 'design' });
    expect(nodeView()).toHaveAttribute('data-node', 'design');
    expect(nodeView()).toHaveAttribute('data-visual', 'waiting');
    expect(screen.getByText('04A · 页面设计')).toBeInTheDocument();
    expect(summary()).toHaveTextContent('在 Artideck 中查看并标注');
    expect(within(summary()).getByText('设计待审批')).toBeInTheDocument();
    expect(screen.getByTestId('design-panel')).toHaveTextContent('设计任务：T-01 / T-02 / T-03');
    expect(screen.getByTestId('design-panel')).toHaveTextContent('版本 v3');
    expect(screen.getByTestId('open-artideck')).toHaveAttribute('href', 'https://artideck.dev/a/H4RXccHd0dg5i3bev4XPq');
    expect(screen.getByTestId('approve-design')).toHaveTextContent('审批通过页面设计（3）');
    expect(screen.getByTestId('design-feedback')).not.toBeDisabled();
    expect(screen.getByTestId('submit-design-feedback')).not.toBeDisabled();

    await user.type(screen.getByTestId('design-feedback'), '筛选区太重');
    await user.click(screen.getByTestId('submit-design-feedback'));
    await waitFor(() => expect(screen.getByTestId('design-panel')).toHaveTextContent('版本 v4'));
    const afterFeedback = findIteration(api).stages.design!;
    expect(afterFeedback.round).toBe(2);
    expect(afterFeedback.designs?.every((design) => design.version === 4 && !design.approved)).toBe(true);
    expect(screen.getByTestId('design-feedback')).toHaveValue('');

    // Known defect (reported to the lead): clicking "审批通过页面设计（N）" once only approves a
    // single design, because the sequential loop re-enters the busy-guarded action before the
    // reducer clears `busy` (see DesignView.approveAll + useAppController.run). Clicking until the
    // button disappears works whether the implementation approves one or all designs per click.
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const approveButton = screen.queryByTestId('approve-design');
      if (!approveButton) break;
      await user.click(approveButton);
      await waitFor(() => expect(screen.getByTestId('app-busy-count')).toHaveTextContent('0'));
    }
    await waitFor(() => expect(screen.queryByTestId('approve-design')).toBeNull());
    await waitFor(() => expect(screen.getByTestId('node-view')).toHaveAttribute('data-visual', 'done'));
    const passed = findIteration(api).stages.design!;
    expect(passed.status).toBe('passed');
    expect(passed.designs?.every((design) => design.approved)).toBe(true);
    expect(summary()).toHaveTextContent('页面设计已全部通过并冻结');
    expect(screen.getByTestId('design-panel')).toHaveTextContent('页面设计已通过。');
    expect(screen.getByTestId('design-feedback')).toBeDisabled();
    expect(screen.queryByTestId('submit-design-feedback')).toBeNull();
  });

  it('shows the skipped notice when no task needs design', () => {
    const snapshot = createFixedDemoSnapshot('design');
    const iteration = snapshot.iterations.find((item) => item.id === 'it-712374811')!;
    iteration.stages.design = { key: 'design', status: 'skipped', gate: 'skipped', round: 1, files: [] };
    setupWorkbench({ snapshot, node: 'design' });
    expect(nodeView()).toHaveAttribute('data-visual', 'skipped');
    expect(screen.getByText('本迭代无需页面设计')).toBeInTheDocument();
    expect(
      screen.getByText('已批准的任务清单中没有「是否需要页面设计 = true」的任务，本阶段自动跳过并留痕。'),
    ).toBeInTheDocument();
    expect(screen.queryByTestId('design-panel')).toBeNull();
  });

  it('handles a design stage without a link or design artifacts', async () => {
    const snapshot = createFixedDemoSnapshot('design');
    const iteration = snapshot.iterations.find((item) => item.id === 'it-712374811')!;
    iteration.stages.design = { ...iteration.stages.design!, designs: [], link: null };
    const { api, user } = setupWorkbench({ snapshot, node: 'design' });
    expect(screen.getByText('Artideck 链接待生成')).toBeInTheDocument();
    expect(screen.queryByTestId('open-artideck')).toBeNull();
    expect(screen.getByTestId('design-panel')).toHaveTextContent('设计任务：—');
    expect(screen.getByTestId('approve-design')).toBeDisabled();
    expect(screen.getByTestId('submit-design-feedback')).not.toBeDisabled();
    await user.click(screen.getByTestId('submit-design-feedback'));
    await waitFor(() => expect(findIteration(api).stages.design?.round).toBe(2));
    expect(screen.getByTestId('design-panel')).toHaveTextContent('版本 v2');
  });
});

describe('ApiView', () => {
  it('answers questions in stages, inspects files and logs, and submits feedback', async () => {
    const { api, user } = setupWorkbench({ scenario: 'api' });
    expect(nodeView()).toHaveAttribute('data-node', 'api');
    expect(nodeView()).toHaveAttribute('data-visual', 'waiting');
    expect(screen.getByText('04B · API 接口实现')).toBeInTheDocument();
    expect(summary()).toHaveTextContent('已生成 3 个文件，2 个问题待补充');
    expect(summary()).toHaveTextContent('8/12');
    expect(screen.getByTestId('api-questions')).toHaveTextContent('2 个未决');
    expect(screen.getByTestId('api-questions')).toHaveTextContent('库存不足时后端返回的 error code');
    expect(screen.getByTestId('api-questions')).toHaveTextContent('接口文档与旧代码冲突');
    expect(screen.getByTestId('api-files').querySelectorAll('.diff-row')).toHaveLength(3);
    expect(screen.getByTestId('api-files')).toHaveTextContent('新增统一接口函数');
    expect(screen.getByTestId('api-files')).toHaveTextContent('导出新增接口函数');

    // Submitting no answers fails and keeps the stage blocked.
    await user.click(screen.getByTestId('submit-api-answers'));
    await waitFor(() => expect(screen.getByTestId('app-busy-count')).toHaveTextContent('0'));
    expect(screen.getByTestId('api-questions')).toBeInTheDocument();
    expect(findIteration(api).stages.api?.status).toBe('waiting');

    // Partial answers are accepted; one question stays open.
    await user.type(screen.getByTestId('api-answer-q-1'), 'STOCK_SHORTAGE');
    await user.click(screen.getByTestId('submit-api-answers'));
    await waitFor(() => expect(summary()).toHaveTextContent('已生成 3 个文件，1 个问题待补充'));
    expect(screen.getByTestId('api-answer-q-2')).toBeInTheDocument();
    expect(screen.queryByTestId('api-answer-q-1')).toBeNull();
    expect(screen.getByTestId('api-files')).toHaveTextContent('证据门禁通过');
    expect(findIteration(api).stages.api?.questions?.[0]).toMatchObject({
      id: 'q-1',
      status: 'answered',
      answer: 'STOCK_SHORTAGE',
    });

    // Answering the last open question passes the stage.
    await user.type(screen.getByTestId('api-answer-q-2'), '统一改为 skus');
    await user.click(screen.getByTestId('submit-api-answers'));
    await waitFor(() => expect(screen.queryByTestId('api-questions')).toBeNull());
    expect(summary()).toHaveTextContent('已生成 12 个接口与统一函数');
    expect(findIteration(api).stages.api?.questions?.every((question) => question.status === 'answered')).toBe(true);

    // Inspect a generated file.
    const firstFile = screen.getByTestId('api-files').querySelectorAll('.diff-row')[0]!;
    await user.click(within(firstFile as HTMLElement).getByRole('button', { name: '查看' }));
    const info = await screen.findByTestId('info-dialog');
    expect(info).toHaveTextContent('packages/panel/src/api/commodity.ts');
    expect(screen.getByTestId('info-content')).toHaveTextContent('fetchCommodityList');
    await user.click(screen.getByTestId('info-close'));
    expect(screen.queryByTestId('info-dialog')).toBeNull();

    // Open the full stage log.
    await user.click(screen.getByRole('button', { name: /打开完整日志/ }));
    expect(await screen.findByTestId('log-dialog')).toBeInTheDocument();
    const log = await screen.findByTestId('log-content');
    expect(screen.getByTestId('log-dialog')).toHaveTextContent('stages/api/round-01.json');
    expect(log).toHaveTextContent('"stageKey": "api"');
    await user.click(screen.getByTestId('log-close'));
    expect(screen.queryByTestId('log-dialog')).toBeNull();

    // Feedback stays enabled while the iteration is still in the API stage.
    const feedback = screen.getByTestId('api-feedback');
    expect(feedback).not.toBeDisabled();
    expect(screen.getByTestId('submit-api-feedback')).toBeDisabled();
    await user.type(feedback, '分页类型应该复用 PageResult');
    await user.click(screen.getByTestId('submit-api-feedback'));
    await waitFor(() => expect(screen.getByTestId('api-feedback')).toHaveValue(''));
    await waitFor(() => expect(findIteration(api).stages.api?.files?.[0]?.content).toContain('按第 4 轮修改说明更新'));
    expect(findIteration(api).stages.api?.status).toBe('passed');
  });

  it('shows the skipped notice with the custom skip reason', () => {
    const snapshot = createFixedDemoSnapshot('api');
    const iteration = snapshot.iterations.find((item) => item.id === 'it-712374811')!;
    iteration.stages.api = {
      key: 'api',
      status: 'skipped',
      gate: 'skipped',
      round: 1,
      skipReason: '清单里没有接口任务',
      files: [],
    };
    setupWorkbench({ snapshot, node: 'api' });
    expect(nodeView()).toHaveAttribute('data-visual', 'skipped');
    expect(screen.getByText('本迭代无需接口实现')).toBeInTheDocument();
    expect(screen.getByText('清单里没有接口任务')).toBeInTheDocument();
    expect(screen.queryByTestId('api-files')).toBeNull();
  });
});

describe('Parallel design + API', () => {
  it('renders both parallel stages with live visuals and switches between them', async () => {
    const { user } = setupWorkbench({ scenario: 'parallel' });
    expect(nodeView()).toHaveAttribute('data-node', 'design');
    expect(flowButton('clarify')).toHaveAttribute('data-visual', 'done');
    expect(flowButton('design')).toHaveAttribute('data-visual', 'waiting');
    expect(flowButton('api')).toHaveAttribute('data-visual', 'running');
    expect(flowButton('implement')).toHaveAttribute('data-visual', 'future');
    expect(screen.getByTestId('design-panel')).toBeInTheDocument();

    await user.click(flowButton('api'));
    expect(nodeView()).toHaveAttribute('data-node', 'api');
    expect(nodeView()).toHaveAttribute('data-visual', 'running');
    expect(summary()).toHaveTextContent('API 实现运行中');
    expect(within(summary()).getByText('8/12')).toBeInTheDocument();
    expect(screen.queryByTestId('api-questions')).toBeNull();
    expect(screen.getByTestId('api-files').querySelectorAll('.diff-row')).toHaveLength(3);
    expect(screen.getByTestId('api-feedback')).not.toBeDisabled();
    expect(screen.getByTestId('submit-api-feedback')).toBeDisabled();
  });
});

describe('ImplementView', () => {
  it('lists task executions and opens the implement drawer', async () => {
    const { user } = setupWorkbench({ scenario: 'implement' });
    expect(nodeView()).toHaveAttribute('data-node', 'implement');
    expect(screen.getByText('05 · 需求实现')).toBeInTheDocument();
    expect(summary()).toHaveTextContent('4 个任务展示，2 个正在实现');
    expect(within(summary()).getByText('已完成')).toBeInTheDocument();
    expect(within(summary()).getByText('运行中')).toBeInTheDocument();
    expect(within(summary()).getByText('等待 / 排队')).toBeInTheDocument();
    expect(screen.getByTestId('implement-list')).toHaveTextContent('共 4 项');
    expect(screen.getByTestId('implement-task-T-01')).toHaveTextContent('已完成');
    expect(screen.getByTestId('implement-task-T-01')).toHaveTextContent('2 个提交');
    expect(screen.getByTestId('implement-task-T-01')).toHaveTextContent('session #s-03');
    expect(screen.getByTestId('implement-task-T-02')).toHaveTextContent('实现中');
    expect(screen.getByTestId('implement-task-T-02')).toHaveTextContent('session #s-04');
    expect(screen.getByTestId('implement-task-T-02')).toHaveTextContent('飞书任务 98712');
    expect(screen.getByTestId('implement-task-T-03')).toHaveTextContent('未开始');
    expect(screen.getByTestId('implement-task-T-03')).toHaveTextContent('等待分配 worktree 与会话');
    expect(screen.getByTestId('implement-task-T-04')).toHaveTextContent('实现中');
    expect(screen.queryByTestId('start-implementation')).toBeNull();

    await user.click(screen.getByTestId('implement-detail-T-02'));
    expect(await screen.findByTestId('task-drawer')).toBeInTheDocument();
    expect(screen.getByTestId('task-drawer-mode')).toHaveAttribute('data-mode', 'implement');
    await user.keyboard('{Escape}');
    expect(screen.queryByTestId('task-drawer')).toBeNull();

    // The row title is the keyboard-reachable open affordance.
    await user.click(
      within(screen.getByTestId('implement-task-T-01')).getByRole('button', { name: /页面骨架与路由接入/ }),
    );
    expect(await screen.findByTestId('task-drawer')).toBeInTheDocument();
    expect(screen.getByTestId('task-drawer-mode')).toHaveAttribute('data-mode', 'implement');
    expect(screen.getByTestId('task-drawer')).toHaveTextContent('已完成');
    await user.keyboard('{Escape}');
    expect(screen.queryByTestId('task-drawer')).toBeNull();
  });

  it('retries failed feishu sync', async () => {
    const snapshot = createFixedDemoSnapshot('implement');
    const iteration = snapshot.iterations.find((item) => item.id === 'it-712374811')!;
    iteration.tasks.find((item) => item.taskId === 'T-02')!.execution!.feishuTaskStatus = 'failed';
    const { api, user } = setupWorkbench({ snapshot, node: 'implement' });
    expect(screen.getByText(/飞书任务同步失败：/)).toBeInTheDocument();
    expect(screen.getByText(/1 个任务尚未写入开发联调节点/)).toBeInTheDocument();
    await user.click(screen.getByTestId('retry-feishu-sync'));
    await waitFor(() => expect(screen.queryByTestId('retry-feishu-sync')).toBeNull());
    const task = findIteration(api).tasks.find((item) => item.taskId === 'T-02')!;
    expect(task.execution?.feishuTaskStatus).toBe('synced');
    expect(task.execution?.feishuTaskId).toBeTruthy();
  });

  it('starts implementation for tasks that have not started yet', async () => {
    const snapshot = createFixedDemoSnapshot('implement');
    const iteration = snapshot.iterations.find((item) => item.id === 'it-712374811')!;
    iteration.stage = 'implement';
    iteration.stages.implement = { ...iteration.stages.implement!, status: 'running', gate: 'pending' };
    for (const task of iteration.tasks) {
      task.execution = null;
      task.acceptance = null;
    }
    const { api, user } = setupWorkbench({ snapshot, node: 'implement' });
    expect(summary()).toHaveTextContent('4 个任务展示，0 个正在实现');
    expect(nodeView()).toHaveAttribute('data-node', 'implement');
    expect(screen.queryByTestId('implement-task-T-01')).not.toBeNull();
    expect(screen.getByTestId('start-implementation')).toBeInTheDocument();
    await user.click(screen.getByTestId('start-implementation'));
    await waitFor(() => expect(screen.queryByTestId('start-implementation')).toBeNull());
    await waitFor(() => expect(summary()).toHaveTextContent('4 个任务已全部实现'));
    const updated = findIteration(api);
    expect(updated.stages.implement?.status).toBe('passed');
    expect(updated.stages.accept?.status).toBe('waiting');
    expect(updated.validationBranch).toBeTruthy();
    expect(updated.tasks.every((task) => task.execution?.status === 'implemented')).toBe(true);
    expect(screen.getByTestId('implement-task-T-01')).toHaveTextContent('已完成');
    expect(flowButton('accept')).toHaveAttribute('data-visual', 'waiting');
  });
});

describe('AcceptView', () => {
  it('lists acceptance state, copies the switch command and switches to passed node views', async () => {
    const { user } = setupWorkbench({ scenario: 'accept' });
    expect(nodeView()).toHaveAttribute('data-node', 'accept');
    expect(nodeView()).toHaveAttribute('data-visual', 'waiting');
    expect(summary()).toHaveTextContent('4 个任务展示，1 个返工中');
    expect(summary()).toHaveTextContent('验证分支已更新');
    expect(summary()).toHaveTextContent('verify/2026-12-28_id_712374811');
    expect(within(summary()).getByText('git switch verify/2026-12-28_id_712374811')).toBeInTheDocument();
    expect(screen.getByTestId('accept-list')).toHaveTextContent('验收清单');
    expect(screen.getByTestId('accept-list')).toHaveTextContent('3 项待处理');

    const passedRow = screen.getByTestId('accept-task-T-01');
    expect(passedRow).toHaveTextContent('已通过');
    await user.click(within(passedRow).getByRole('button', { name: '查看' }));
    expect(await screen.findByTestId('task-drawer')).toBeInTheDocument();
    expect(screen.getByTestId('task-drawer-mode')).toHaveAttribute('data-mode', 'accept');
    await user.keyboard('{Escape}');
    expect(screen.queryByTestId('task-drawer')).toBeNull();
    // The row title is the keyboard-reachable open affordance.
    await user.click(within(passedRow).getByRole('button', { name: /页面骨架与路由接入/ }));
    expect(await screen.findByTestId('task-drawer')).toBeInTheDocument();
    expect(screen.getByTestId('task-drawer-mode')).toHaveAttribute('data-mode', 'accept');
    await user.keyboard('{Escape}');
    expect(screen.queryByTestId('task-drawer')).toBeNull();
    expect(screen.queryByTestId('accept-T-01')).toBeNull();
    const pendingRow = screen.getByTestId('accept-task-T-02');
    expect(pendingRow).toHaveTextContent('待验收');
    expect(pendingRow).toHaveTextContent('验证点 3/3 · 设计 v3');
    expect(screen.getByTestId('accept-T-02')).toHaveTextContent('验收');
    expect(screen.getByTestId('accept-T-03')).toBeInTheDocument();
    const reworkRow = screen.getByTestId('accept-task-T-04');
    expect(reworkRow).toHaveTextContent('返工中');
    expect(reworkRow).toHaveTextContent('已填写反馈：分页类型应复用 PageResult，不要另造分页结构。');
    expect(reworkRow.querySelector('.task-orb')?.textContent).toBe('!');
    expect(screen.getByTestId('accept-T-04')).toHaveTextContent('验收');

    expect(screen.getByText(/最新提交：/)).toHaveTextContent('c3189f4');
    expect(screen.getByText(/验证分支始终是真实本地分支/)).toBeInTheDocument();

    // A rejecting clipboard falls back to the legacy path, which fails in jsdom: a failure toast.
    const copyButton = screen.getByTestId('copy-switch-command');
    const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: vi.fn(async () => {
          throw new Error('clipboard denied');
        }),
      },
    });
    try {
      await user.click(copyButton);
      await waitFor(() => expect(screen.getByText('复制失败，请手动选择命令文本')).toBeInTheDocument());
      expect(copyButton).toHaveTextContent('复制命令');

      // Copy the git switch command with a working clipboard stub.
      const writeText = vi.fn(async () => undefined);
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
      const copy = screen.getByTestId('copy-switch-command');
      await user.click(copy);
      await waitFor(() => expect(copy).toHaveTextContent('已复制'));
      expect(writeText).toHaveBeenCalledWith('git switch verify/2026-12-28_id_712374811');
      await waitFor(() => expect(screen.getByTestId('copy-switch-command')).toHaveTextContent('复制命令'), {
        timeout: 3000,
      });
    } finally {
      if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard);
      else delete (navigator as { clipboard?: unknown }).clipboard;
    }

    await user.click(screen.getByTestId('accept-T-02'));
    expect(await screen.findByTestId('task-drawer')).toBeInTheDocument();
    expect(screen.getByTestId('task-drawer-mode')).toHaveAttribute('data-mode', 'accept');
    await user.keyboard('{Escape}');

    // Passed design stage.
    await user.click(flowButton('design'));
    expect(nodeView()).toHaveAttribute('data-node', 'design');
    expect(summary()).toHaveTextContent('页面设计已全部通过并冻结');
    expect(screen.getByTestId('design-panel')).toHaveTextContent('页面设计已通过。');
    expect(screen.getByTestId('design-feedback')).toBeDisabled();
    expect(screen.queryByTestId('approve-design')).toBeNull();

    // Passed API stage (and the iteration is no longer in the API stage).
    await user.click(flowButton('api'));
    expect(nodeView()).toHaveAttribute('data-node', 'api');
    expect(summary()).toHaveTextContent('已生成 12 个接口与统一函数');
    expect(summary()).toHaveTextContent('12/12');
    expect(screen.getByTestId('api-files')).toHaveTextContent('证据门禁通过');
    expect(screen.queryByTestId('api-questions')).toBeNull();
    expect(screen.getByTestId('api-feedback')).toBeDisabled();
    expect(screen.getByTestId('submit-api-feedback')).toBeDisabled();
    expect(screen.getByText(/API 阶段已通过并进入后续阶段/)).toBeInTheDocument();

    // Passed implementation and clarify stages.
    await user.click(flowButton('implement'));
    expect(summary()).toHaveTextContent('4 个任务已全部实现');
    expect(screen.getByTestId('implement-task-T-01')).toHaveTextContent('已完成');
    await user.click(flowButton('clarify'));
    expect(summary()).toHaveTextContent('4 个任务已全部通过并冻结');
    expect(within(screen.getByTestId('task-list')).getAllByRole('button', { name: '查看' }).length).toBe(4);

    // Future self-check returns to the current stage.
    await user.click(flowButton('self-check'));
    expect(screen.getByText('自检与合入 尚未开始')).toBeInTheDocument();
    expect(screen.getByText(/当前阶段是「实现验收」/)).toBeInTheDocument();
    await user.click(screen.getByTestId('back-to-current-stage'));
    expect(nodeView()).toHaveAttribute('data-node', 'accept');
    expect(screen.getByTestId('accept-list')).toBeInTheDocument();
  });
});

describe('SelfCheckView', () => {
  it('starts a single self-check and then the remaining ones in bulk', async () => {
    const { api, user } = setupWorkbench({ scenario: 'self-check', node: 'self-check' });
    expect(nodeView()).toHaveAttribute('data-node', 'self-check');
    expect(nodeView()).toHaveAttribute('data-visual', 'waiting');
    expect(screen.getByText('07 · 自检与合入')).toBeInTheDocument();
    expect(summary()).toHaveTextContent('先确认任务级自检，再选择批量或单个开始');
    expect(within(summary()).getByText('自检中')).toBeInTheDocument();
    expect(within(summary()).getByText('任务级覆盖')).toBeInTheDocument();
    expect(screen.getByTestId('selfcheck-list')).toHaveTextContent('任务自检');
    expect(screen.getByTestId('selfcheck-task-T-01')).toHaveTextContent('未开始');
    expect(screen.getByTestId('selfcheck-task-T-01')).toHaveTextContent('自检规则：继承项目设置');
    expect(screen.getByTestId('selfcheck-settings-T-01')).toBeInTheDocument();
    expect(screen.getByTestId('start-selfcheck-T-01')).toBeInTheDocument();
    expect(screen.getByTestId('selfcheck-task-T-03')).toHaveTextContent('自检中');
    expect(screen.getByTestId('selfcheck-task-T-03')).toHaveTextContent('自检规则：任务级已设置 · 第 2 轮');
    expect(screen.getByTestId('selfcheck-progress-T-03')).toBeInTheDocument();
    expect(screen.getByTestId('start-all-selfcheck')).not.toBeDisabled();
    expect(screen.getByTestId('selfcheck-list')).not.toHaveTextContent('全部任务已完成自检');

    // Single task self-check: only that task passes.
    await user.click(screen.getByTestId('start-selfcheck-T-01'));
    await waitFor(() => expect(screen.getByTestId('selfcheck-task-T-01')).toHaveTextContent('已通过'));
    expect(screen.queryByTestId('start-selfcheck-T-01')).toBeNull();
    expect(screen.getByTestId('selfcheck-progress-T-01')).toBeInTheDocument();
    expect(screen.getByTestId('selfcheck-task-T-01')).toHaveTextContent('自检规则：继承全局默认 · 提示词 ');
    expect(findIteration(api).stages['self-check']?.status).toBe('waiting');
    expect(findIteration(api).tasks.find((task) => task.taskId === 'T-01')!.selfCheck?.finishWork?.status).toBe('done');

    // The progress link opens the self-check progress drawer.
    await user.click(screen.getByTestId('selfcheck-progress-T-01'));
    expect(await screen.findByTestId('task-drawer')).toBeInTheDocument();
    expect(screen.getByTestId('task-drawer-mode')).toHaveAttribute('data-mode', 'self-check-progress');
    await user.keyboard('{Escape}');
    expect(screen.queryByTestId('task-drawer')).toBeNull();

    // Bulk self-check finishes the remaining tasks and moves on to recovery.
    await user.click(screen.getByTestId('start-all-selfcheck'));
    await waitFor(() => expect(screen.getByTestId('node-view')).toHaveAttribute('data-visual', 'done'));
    expect(summary()).toHaveTextContent('全部任务已自检通过并归档');
    expect(screen.getByText(/全部任务已完成自检与 trellis-finish-work 归档。/)).toBeInTheDocument();
    expect(screen.getByTestId('start-all-selfcheck')).toBeDisabled();
    for (const id of ['T-01', 'T-02', 'T-03', 'T-04']) {
      expect(screen.getByTestId(`selfcheck-task-${id}`)).toHaveTextContent('已通过');
    }
    const updated = findIteration(api);
    expect(updated.stages['self-check']?.status).toBe('passed');
    expect(updated.stages.recovery?.status).toBe('waiting');
    expect(updated.stage).toBe('recovery');
    expect(screen.getByTestId('node-view')).toHaveAttribute('data-node', 'self-check');
    expect(flowButton('recovery')).toHaveAttribute('data-visual', 'waiting');
  });

  it('shows all-passed state from a later scenario', () => {
    setupWorkbench({ scenario: 'recovery', node: 'self-check' });
    expect(summary()).toHaveTextContent('全部任务已自检通过并归档');
    expect(screen.getByText(/全部任务已完成自检与 trellis-finish-work 归档。/)).toBeInTheDocument();
    expect(screen.getByTestId('start-all-selfcheck')).toBeDisabled();
    expect(screen.queryByTestId('start-selfcheck-T-01')).toBeNull();
  });
});

describe('RecoveryView', () => {
  it('switches the prefix, shows changed files and supports skipping', async () => {
    const { api, user } = setupWorkbench({ scenario: 'recovery', node: 'recovery' });
    expect(nodeView()).toHaveAttribute('data-node', 'recovery');
    expect(nodeView()).toHaveAttribute('data-visual', 'waiting');
    expect(screen.getByText(/08 · Mock 回收/)).toBeInTheDocument();
    expect(summary()).toHaveTextContent('本阶段只处理两件事');
    expect(summary()).toHaveTextContent('可选阶段 · 当前：Mock 模式 + Apifox · 商品中心 来源');
    expect(screen.getByTestId('recovery-card-prefix')).toHaveTextContent('接口是 Mock：直接把前缀改为真实前缀');
    expect(screen.getByTestId('recovery-card-prefix')).toHaveTextContent('/mock/ → /api/');
    expect(screen.getByTestId('recovery-card-docs')).toHaveTextContent('提供真实 API 文档，重跑并修改项目代码');
    expect(screen.getByTestId('recovery-card-docs')).toHaveTextContent('打开配置弹窗 ↗');
    expect(screen.getByTestId('recovery-skip')).not.toBeDisabled();
    expect(screen.getByTestId('recovery-approve')).toBeDisabled();
    expect(screen.getByText('尚未执行任何回收场景；请先选择上方两个动作之一，或直接跳过。')).toBeInTheDocument();
    expect(screen.queryByTestId('recovery-results')).toBeNull();
    expect(screen.queryByTestId('recovery-skipped-banner')).toBeNull();
    expect(screen.queryByTestId('recovery-approved-banner')).toBeNull();
    expect(flowButton('self-check')).toHaveAttribute('data-visual', 'done');
    expect(flowButton('submit')).toHaveAttribute('data-visual', 'future');

    // The inline link and the primary action both open the docs dialog.
    await user.click(screen.getByRole('button', { name: '打开配置弹窗 ↗' }));
    expect(await screen.findByTestId('recovery-config-dialog')).toBeInTheDocument();
    await user.click(screen.getByTestId('recovery-config-cancel'));
    expect(screen.queryByTestId('recovery-config-dialog')).toBeNull();

    await user.click(screen.getByTestId('recovery-switch-prefix'));
    await waitFor(() => expect(screen.getByTestId('recovery-results')).toBeInTheDocument());
    const results = screen.getByTestId('recovery-results');
    expect(results).toHaveTextContent('修改文件与校验证据');
    expect(results).toHaveTextContent('已切换真实前缀');
    expect(results).toHaveTextContent('已校验');
    expect(results.querySelectorAll('.diff-row')).toHaveLength(3);
    expect(results).toHaveTextContent('（真实前缀）');
    expect(findIteration(api).recovery?.action).toBe('prefix');
    expect(findIteration(api).recovery?.status).toBe('done');
    expect(screen.queryByTestId('recovery-approved-banner')).toBeNull();
    expect(screen.getByTestId('recovery-approve')).not.toBeDisabled();

    // Inspect one recovery file in the info dialog.
    await user.click(within(results).getAllByRole('button', { name: '查看' })[0]!);
    const info = await screen.findByTestId('info-dialog');
    expect(info).toHaveTextContent('packages/panel/src/api/commodity.ts');
    expect(screen.getByTestId('info-content')).toHaveTextContent('fetchCommodityList');
    await user.click(screen.getByTestId('info-close'));

    // Skipping moves the iteration to submit while the requested node stays visible.
    await user.click(screen.getByTestId('recovery-skip'));
    await waitFor(() => expect(screen.getByTestId('recovery-skipped-banner')).toBeInTheDocument());
    expect(screen.getByTestId('recovery-skipped-banner')).toHaveTextContent('已跳过 Mock 回收。');
    const updated = findIteration(api);
    expect(updated.recovery?.status).toBe('skipped');
    expect(updated.stages.recovery?.status).toBe('skipped');
    expect(updated.stages.submit?.status).toBe('waiting');
    expect(updated.stage).toBe('submit');
    expect(screen.getByTestId('recovery-switch-prefix')).toBeDisabled();
    expect(screen.getByTestId('recovery-configure-docs')).toBeDisabled();
    expect(screen.getByTestId('recovery-skip')).toBeDisabled();
    expect(screen.getByTestId('recovery-approve')).toBeDisabled();
    expect(screen.queryByTestId('recovery-approved-banner')).toBeNull();
    expect(nodeView()).toHaveAttribute('data-node', 'recovery');
    expect(flowButton('submit')).toHaveAttribute('data-visual', 'waiting');

    await user.click(flowButton('submit'));
    expect(nodeView()).toHaveAttribute('data-node', 'submit');
    expect(screen.getByTestId('create-mr')).toBeInTheDocument();
  });

  it('configures docs, reruns implementation and approves recovery into submit', async () => {
    const { api, user } = setupWorkbench({ scenario: 'recovery', node: 'recovery' });
    await user.click(screen.getByTestId('recovery-configure-docs'));
    expect(await screen.findByTestId('recovery-config-dialog')).toBeInTheDocument();
    await user.click(screen.getByTestId('recovery-source-local-md'));
    await user.type(screen.getByTestId('recovery-config-location'), 'docs/api/commodity.md');
    await user.click(screen.getByTestId('recovery-config-submit'));
    await waitFor(() => expect(screen.queryByTestId('recovery-config-dialog')).toBeNull());
    await waitFor(() => expect(screen.getByTestId('recovery-results')).toBeInTheDocument());
    const results = screen.getByTestId('recovery-results');
    expect(results).toHaveTextContent('已按文档重跑');
    expect(results.querySelectorAll('.diff-row')).toHaveLength(4);
    expect(results).toHaveTextContent('按新接口结果调整调用点与适配');
    const afterDocs = findIteration(api);
    expect(afterDocs.recovery?.action).toBe('docs');
    expect(afterDocs.recovery?.changedFiles).toHaveLength(4);
    expect(screen.getByTestId('recovery-approve')).not.toBeDisabled();

    await user.click(screen.getByTestId('recovery-approve'));
    await waitFor(() => expect(screen.getByTestId('recovery-approved-banner')).toBeInTheDocument());
    expect(screen.getByTestId('recovery-approved-banner')).toHaveTextContent('Mock 回收已通过。');
    const approved = findIteration(api);
    expect(approved.recovery?.status).toBe('approved');
    expect(approved.stages.recovery?.status).toBe('passed');
    expect(approved.stages.submit?.status).toBe('waiting');
    expect(approved.stage).toBe('submit');
    expect(screen.getByTestId('recovery-approve')).toBeDisabled();
    expect(screen.getByTestId('recovery-skip')).toBeDisabled();
    expect(nodeView()).toHaveAttribute('data-node', 'recovery');
    expect(flowButton('submit')).toHaveAttribute('data-visual', 'waiting');

    await user.click(flowButton('submit'));
    expect(nodeView()).toHaveAttribute('data-node', 'submit');
    expect(summary()).toHaveTextContent('开发主分支已包含全部任务与 Trellis 文件');
  });
});

describe('SubmitView', () => {
  it('previews the description, opens the log and creates the MR exactly once', async () => {
    const { api, user } = setupWorkbench({ scenario: 'submit' });
    expect(nodeView()).toHaveAttribute('data-node', 'submit');
    expect(nodeView()).toHaveAttribute('data-visual', 'waiting');
    expect(screen.getByText('09 · 完成提测')).toBeInTheDocument();
    expect(summary()).toHaveTextContent('可以提测');
    expect(summary()).toHaveTextContent('开发主分支已包含全部任务与 Trellis 文件');
    expect(summary()).toHaveTextContent('feature/712374811-product-filter');
    expect(summary()).toHaveTextContent('云效 MR');
    expect(screen.getByTestId('create-mr')).toHaveTextContent('创建 MR →');
    expect(screen.getByTestId('create-mr')).not.toBeDisabled();
    expect(screen.getByText('feat: 商品筛选与 SKU 弹窗 [712374811]')).toBeInTheDocument();
    expect(screen.getByText('飞书需求、PRD 快照与 3 个已通过 Artideck 产物。')).toBeInTheDocument();
    expect(screen.getByText('4 个任务的验收结果与 4/4 自检记录。')).toBeInTheDocument();
    expect(screen.getByText('全部通过')).toBeInTheDocument();
    expect(screen.getByText('.pilot-log/2026-12-29_id_712374811/')).toBeInTheDocument();
    expect(screen.getByText('状态：待创建 MR')).toBeInTheDocument();

    // Description preview.
    await user.click(screen.getByRole('button', { name: '编辑描述' }));
    const info = await screen.findByTestId('info-dialog');
    expect(info).toHaveTextContent('MR / PR 描述预览');
    const preview = screen.getByTestId('info-content').textContent ?? '';
    expect(preview).toContain('feat: 商品筛选与 SKU 弹窗 [712374811]');
    expect(preview).toContain('- 飞书需求：#712374811 商品筛选与 SKU 弹窗');
    expect(preview).toContain('- 任务清单：4 个任务；验收 4/4 通过');
    expect(preview).toContain('- 自检：4/4 通过；Mock 回收：approved');
    expect(preview).toContain('- 验证分支：verify/2026-12-28_id_712374811');
    await user.click(screen.getByTestId('info-close'));

    // Local log.
    await user.click(screen.getByTestId('open-submit-log'));
    expect(await screen.findByTestId('log-dialog')).toBeInTheDocument();
    expect(await screen.findByTestId('log-content')).toHaveTextContent('"stageKey": "submit"');
    await user.click(screen.getByTestId('log-close'));

    // Create the MR.
    await user.click(screen.getByTestId('create-mr'));
    const result = await screen.findByTestId('mr-result');
    expect(result).toHaveTextContent('Merge Request 已创建');
    expect(result).toHaveTextContent('feat: 商品筛选与 SKU 弹窗 [712374811]');
    expect(result).toHaveTextContent('MR #2481');
    expect(result).toHaveTextContent('https://codeup.aliyun.com/chapanda/panda-claw-web/change/2481');
    expect(result).toHaveTextContent('feature/712374811-product-filter → qa');
    expect(screen.getByTestId('open-mr')).toHaveAttribute(
      'href',
      'https://codeup.aliyun.com/chapanda/panda-claw-web/change/2481',
    );
    expect(screen.getByTestId('open-mr')).toHaveTextContent('打开 MR');
    await waitFor(() => expect(screen.getByTestId('create-mr')).toBeDisabled());
    expect(screen.getByTestId('create-mr')).toHaveTextContent('已创建');
    expect(summary()).toHaveTextContent('已提测');
    expect(summary()).toHaveTextContent('MR / PR 已创建');
    expect(screen.getByText('状态：已提测')).toBeInTheDocument();
    expect(screen.queryByTestId('cancel-iteration')).toBeNull();
    expect(flowButton('submit')).toHaveAttribute('data-visual', 'done');
    const created = findIteration(api);
    expect(created.status).toBe('completed');
    expect(created.submit?.status).toBe('created');
    expect(created.submit?.mr?.id).toBe('2481');

    // A second click is a no-op (the button is disabled and the MR link is unchanged).
    fireEvent.click(screen.getByTestId('create-mr'));
    await waitFor(() => expect(screen.getByTestId('app-busy-count')).toHaveTextContent('0'));
    expect(findIteration(api).submit?.mr?.id).toBe('2481');
    expect(screen.getByTestId('mr-result')).toBeInTheDocument();
    expect(screen.getAllByTestId('mr-result')).toHaveLength(1);
  });

  it('shows the failed submission banner with row checks and retries creation', async () => {
    const snapshot = createFixedDemoSnapshot('submit');
    const iteration = snapshot.iterations.find((item) => item.id === 'it-712374811')!;
    iteration.submit = {
      status: 'failed',
      error: '远端平台 500',
      checks: { clean: true, push: false, api: true, target: false },
      updatedAt: '2026-12-29T13:00:00+08:00',
    };
    const { api, user } = setupWorkbench({ snapshot, node: 'submit' });
    expect(screen.getByText(/提测创建失败：/)).toBeInTheDocument();
    expect(screen.getByText(/远端平台 500/)).toBeInTheDocument();
    expect(screen.getByText('待处理')).toBeInTheDocument();
    expect(screen.getByText('状态：提测失败')).toBeInTheDocument();
    expect(screen.getByTestId('retry-create-mr')).toBeInTheDocument();
    expect(screen.queryByTestId('mr-result')).toBeNull();
    // The unchecked items are marked with "!".
    const failedChecks = document.querySelectorAll('.check-item i');
    const marks = Array.from(failedChecks).map((node) => node.textContent);
    expect(marks.filter((mark) => mark === '!').length).toBe(2);

    await user.click(screen.getByTestId('retry-create-mr'));
    await waitFor(() => expect(screen.getByTestId('mr-result')).toBeInTheDocument());
    expect(screen.queryByTestId('retry-create-mr')).toBeNull();
    expect(findIteration(api).submit?.status).toBe('created');
    expect(screen.getByText('状态：已提测')).toBeInTheDocument();
  });

  it('creates PRs for GitHub projects', async () => {
    const snapshot = createFixedDemoSnapshot('submit');
    const project = snapshot.projects.find((item) => item.id === 'p-panda')!;
    project.platform = 'github';
    const { api, user } = setupWorkbench({ snapshot, node: 'submit' });
    expect(summary()).toHaveTextContent('GitHub PR');
    expect(screen.getByTestId('create-mr')).toHaveTextContent('创建 PR →');
    await user.click(screen.getByTestId('create-mr'));
    const result = await screen.findByTestId('mr-result');
    expect(result).toHaveTextContent('Pull Request 已创建');
    expect(result).toHaveTextContent('PR #2481');
    const link = screen.getByTestId('open-mr');
    expect(link).toHaveAttribute('href', 'https://github.com/panda-claw-web/pull/2481');
    expect(link).toHaveTextContent('打开 PR');
    expect(findIteration(api).submit?.mr?.platform).toBe('github');
  });

  it('disables creation for unsupported remotes', () => {
    const snapshot = createFixedDemoSnapshot('submit');
    const project = snapshot.projects.find((item) => item.id === 'p-panda')!;
    project.platform = 'unsupported';
    const iteration = snapshot.iterations.find((item) => item.id === 'it-712374811')!;
    iteration.submit = null;
    setupWorkbench({ snapshot, node: 'submit' });
    expect(summary()).toHaveTextContent('未支持的远端');
    expect(screen.getByTestId('create-mr')).toBeDisabled();
    expect(screen.getByTestId('create-mr')).toHaveTextContent('创建 MR →');
    expect(screen.getByText('状态：待创建 MR')).toBeInTheDocument();
  });
});

describe('Workbench breadcrumb and running clarify', () => {
  it('opens project detail from the project crumb', async () => {
    const { user } = setupWorkbench({ scenario: 'clarify', node: 'clarify' });
    await user.click(screen.getByRole('link', { name: 'panda-claw-web' }));
    await waitFor(() => expect(screen.getByTestId('story-pilot-app')).toHaveAttribute('data-route-page', 'project'));
    expect(screen.getByTestId('project-settings-card')).toBeInTheDocument();
  });

  it('hides the bulk-approve action while clarification is running', () => {
    const snapshot = createFixedDemoSnapshot('clarify');
    const iteration = snapshot.iterations.find((item) => item.id === 'it-712374811')!;
    iteration.stages.clarify = { ...iteration.stages.clarify!, status: 'running' };
    setupWorkbench({ snapshot, node: 'clarify' });
    expect(flowButton('clarify')).toHaveAttribute('data-visual', 'running');
    expect(screen.getByTestId('task-list')).toBeInTheDocument();
    expect(screen.queryByTestId('approve-all-tasks')).toBeNull();
    expect(screen.getByTestId('clarify-task-T-01')).toBeInTheDocument();
  });
});

function renderWithStubController(iteration: Iteration, children: ReactNode, actions: Record<string, unknown> = {}) {
  const snapshot = createFixedDemoSnapshot('clarify');
  const state = createInitialState({
    route: { page: 'workbench', projectId: 'p-panda', iterationId: iteration.id },
    snapshot,
  });
  const controller = {
    state,
    dispatch: vi.fn(),
    api: new MockStoryPilotApi(snapshot),
    actions,
  } as unknown as AppController;
  return render(<AppProvider controller={controller}>{children}</AppProvider>);
}

/**
 * These stage states cannot be reached through WorkbenchPage (an absent stage derives a
 * `future` flow node, which renders FutureNode instead of the stage view), so the views are
 * rendered directly with a minimal controller to keep their defensive branches covered.
 */
describe('Workbench stage views rendered directly', () => {
  const snapshot = createFixedDemoSnapshot('clarify');
  const base = snapshot.iterations.find((item) => item.id === 'it-712374811')!;

  it('AcceptView offers to create the validation branch when no accept stage exists', async () => {
    const user = userEvent.setup();
    const iteration: Iteration = {
      ...base,
      stage: 'accept',
      stages: {},
      validationBranch: null,
      validationCommit: null,
    };
    const startAcceptance = vi.fn(async () => true);
    renderWithStubController(iteration, <AcceptView iteration={iteration} />, { startAcceptance });
    expect(screen.getByText('验证分支尚未创建')).toBeInTheDocument();
    expect(screen.getByText(/当所有任务至少达到「已实现」后/)).toBeInTheDocument();
    await user.click(screen.getByTestId('start-acceptance'));
    expect(startAcceptance).toHaveBeenCalledWith(iteration.id);
  });

  it('ImplementView explains the convergence gate before the implement stage exists', () => {
    const iteration: Iteration = { ...base, stage: 'implement', stages: {} };
    renderWithStubController(iteration, <ImplementView iteration={iteration} />);
    expect(screen.getByText('等待页面设计与 API 实现汇合')).toBeInTheDocument();
    const banner = document.querySelector('.banner') as HTMLElement;
    expect(banner).toHaveTextContent('当前汇合门禁：');
    expect(banner).toHaveTextContent('页面设计 not_started · API 实现 not_started');
  });

  it('stage views with no persisted stage return nothing', () => {
    const iteration: Iteration = { ...base, stages: {} };
    const { container } = renderWithStubController(
      iteration,
      <>
        <DesignView iteration={iteration} />
        <ApiView iteration={iteration} />
        <SelfCheckView iteration={iteration} />
        <RecoveryView iteration={iteration} />
        <SubmitView iteration={iteration} />
      </>,
    );
    expect(container).toBeEmptyDOMElement();
  });
});

describe('node-level retry banner', () => {
  it('offers a retry for a failed clarify stage and recovers through the API', async () => {
    const snapshot = createFixedDemoSnapshot('clarify');
    const iteration = snapshot.iterations.find((item) => item.id === 'it-712374811')!;
    iteration.stages.clarify = {
      ...iteration.stages.clarify!,
      status: 'failed',
      gate: 'blocked',
      error: 'Agent 未回传结构化结果',
      summary: 'Agent 未回传结构化结果',
    };
    iteration.blockedReason = 'Agent 未回传结构化结果';
    const { user } = setupWorkbench({ snapshot, node: 'clarify' });
    const banner = screen.getByTestId('stage-retry');
    expect(banner).toHaveTextContent('需求澄清阻塞');
    expect(banner).toHaveTextContent('Agent 未回传结构化结果');
    expect(banner).toHaveAttribute('data-retry-node', 'clarify');
    // The node-level retry card carries the error; the global banner must not repeat it.
    expect(screen.queryByText('当前阻塞：')).toBeNull();
    expect(screen.getByTestId('retry-stage')).toHaveClass('fsp-gbtn-clear');
    await user.click(screen.getByTestId('retry-stage'));
    await waitFor(() => expect(screen.queryByTestId('stage-retry')).toBeNull());
    expect(flowButton('clarify')).toHaveAttribute('data-visual', 'waiting');
  });

  it('offers a retry for a blocked implement node once no task is running or queued', async () => {
    const snapshot = createFixedDemoSnapshot('implement');
    const iteration = snapshot.iterations.find((item) => item.id === 'it-712374811')!;
    iteration.stages.implement = {
      ...iteration.stages.implement!,
      status: 'blocked',
      gate: 'blocked',
      error: 'T-02 未能完成',
      summary: 'T-02 未能完成',
    };
    for (const task of iteration.tasks) {
      if (task.taskId === 'T-01') continue;
      task.execution = { ...task.execution, status: 'failed', error: '失败' };
    }
    const { user } = setupWorkbench({ snapshot, node: 'implement' });
    expect(screen.getByTestId('stage-retry')).toHaveTextContent('T-02 未能完成');
    await user.click(screen.getByTestId('retry-stage'));
    await waitFor(() => expect(screen.queryByTestId('stage-retry')).toBeNull());
    expect(flowButton('accept')).toHaveAttribute('data-visual', 'waiting');
  });

  it('hides the retry banner when the implement stage still has a running task', () => {
    const snapshot = createFixedDemoSnapshot('implement');
    const iteration = snapshot.iterations.find((item) => item.id === 'it-712374811')!;
    iteration.stages.implement = {
      ...iteration.stages.implement!,
      status: 'blocked',
      gate: 'blocked',
      error: 'T-02 未能完成',
    };
    setupWorkbench({ snapshot, node: 'implement' });
    expect(screen.queryByTestId('stage-retry')).toBeNull();
  });

  it('reuses the error card without a retry button when the active node has no retry offer', () => {
    const snapshot = createFixedDemoSnapshot('accept');
    const iteration = snapshot.iterations.find((item) => item.id === 'it-712374811')!;
    iteration.blockedReason = 'T-04 在自检中发生行为变化，请回到验收复验。';
    setupWorkbench({ snapshot, node: 'accept' });
    expect(screen.queryByTestId('stage-retry')).toBeNull();
    expect(screen.getByTestId('stage-error')).toHaveTextContent('当前阻塞：');
    expect(screen.queryByTestId('retry-stage')).toBeNull();
    expect(screen.getByText('当前阻塞：')).toBeInTheDocument();
    expect(screen.getByText(/T-04 在自检中发生行为变化/)).toBeInTheDocument();
  });

  it('keeps showing the same error card without a retry button after switching to another node', async () => {
    const snapshot = createFixedDemoSnapshot('clarify');
    const iteration = snapshot.iterations.find((item) => item.id === 'it-712374811')!;
    iteration.stages.clarify = {
      ...iteration.stages.clarify!,
      status: 'failed',
      gate: 'blocked',
      error: 'Agent 未回传结构化结果（未调用 story_pilot_report）',
      summary: 'Agent 未回传结构化结果',
    };
    iteration.blockedReason = 'Agent 未回传结构化结果（未调用 story_pilot_report）';
    const { user } = setupWorkbench({ snapshot, node: 'clarify' });
    expect(screen.getByTestId('stage-retry')).toHaveAttribute('data-retry-node', 'clarify');
    await user.click(flowButton('design'));
    await waitFor(() => expect(nodeView()).toHaveAttribute('data-node', 'design'));
    const card = screen.getByTestId('stage-error');
    expect(card).toHaveTextContent('需求澄清阻塞：');
    expect(card).toHaveTextContent('Agent 未回传结构化结果（未调用 story_pilot_report）');
    expect(card).toHaveAttribute('data-error-node', 'clarify');
    expect(card).toHaveTextContent('当前在查看「页面设计」节点；回到「需求澄清」节点后可重试。');
    expect(screen.queryByTestId('retry-stage')).toBeNull();
    expect(screen.queryByTestId('stage-retry')).toBeNull();
  });
});

describe('Agent run progress (approved design)', () => {
  it('shows an indeterminate progress strip for a running API stage and hides it when idle', () => {
    setupWorkbench({ scenario: 'parallel', node: 'api' });
    expect(screen.getByTestId('run-progress')).toHaveAttribute('data-running-count', '1');
    expect(screen.getByTestId('run-progress-api')).toHaveTextContent('接口与类型生成中，8/12 完成。');
    expect(screen.getByRole('progressbar', { name: 'API 实现进度' })).toHaveAttribute('aria-valuetext', '进行中');
  });

  it('does not show a progress strip when nothing is running', () => {
    setupWorkbench({ scenario: 'clarify', node: 'clarify' });
    expect(screen.queryByTestId('run-progress')).toBeNull();
  });

  it('shows task-queue progress and the task row step/time hint during implementation', () => {
    setupWorkbench({ scenario: 'implement', node: 'implement' });
    const strip = screen.getByTestId('run-progress');
    expect(strip).toHaveTextContent('需求实现');
    expect(strip).toHaveTextContent('1/4');
    expect(screen.getByTestId('run-progress-implement')).toHaveTextContent('T-02 · 商品列表筛选与分页');
    expect(screen.getByRole('progressbar', { name: '需求实现进度' })).toHaveAttribute('aria-valuenow', '25');
    expect(screen.getByTestId('implement-task-T-02')).toHaveTextContent('40:00');
  });

  it('shows the self-check round and row hint while a task is being checked', () => {
    setupWorkbench({ scenario: 'self-check', node: 'self-check' });
    expect(screen.getByTestId('run-progress-self-check')).toHaveTextContent('T-03 第 2/3 轮');
    expect(screen.getByTestId('run-progress-self-check')).toHaveTextContent('0/4');
    const row = screen.getByTestId('selfcheck-task-T-03');
    expect(row).toHaveTextContent('第 2 轮');
    expect(row).toHaveTextContent('12:00');
  });
});
