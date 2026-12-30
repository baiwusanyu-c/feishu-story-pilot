import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { StoryPilotApp } from '@/App';
import { createFixedDemoSnapshot, type DemoScenario } from '@/lib/fixtures';
import { MockStoryPilotApi } from '@/lib/mockApi';
import type { DrawerState } from '@/state/appReducer';
import type { FlowNodeKey, Snapshot, Task } from '@/types';

interface SetupOptions {
  scenario?: DemoScenario;
  snapshot?: Snapshot;
  node?: FlowNodeKey;
  api?: MockStoryPilotApi;
  drawer: NonNullable<DrawerState>;
}

function setupDrawer(options: SetupOptions) {
  const snapshot = options.snapshot ?? createFixedDemoSnapshot(options.scenario ?? 'clarify');
  const api = options.api ?? new MockStoryPilotApi(snapshot);
  const user = userEvent.setup();
  render(
    <StoryPilotApp
      api={api}
      initialSnapshot={snapshot}
      initialRoute={{
        page: 'workbench',
        projectId: 'p-panda',
        iterationId: 'it-712374811',
        ...(options.node ? { node: options.node } : {}),
      }}
      initialDrawer={options.drawer}
      syncHash={false}
    />,
  );
  return { api, snapshot, user };
}

function taskOf(api: MockStoryPilotApi, taskId: string): Task {
  return api
    .getSnapshot()
    .iterations.find((iteration) => iteration.id === 'it-712374811')!
    .tasks.find((task) => task.taskId === taskId)!;
}

function drawer() {
  return screen.getByTestId('task-drawer');
}

function drawerMode() {
  return screen.getByTestId('task-drawer-mode');
}

describe('TaskDrawer detail mode', () => {
  it('shows the task summary, copies the base prompt and unlocks an approved task', async () => {
    const { api, user } = setupDrawer({
      scenario: 'clarify',
      node: 'clarify',
      drawer: { kind: 'task', taskId: 'T-01', mode: 'detail' },
    });
    expect(drawer()).toBeInTheDocument();
    expect(drawerMode()).toHaveAttribute('data-mode', 'detail');
    expect(within(drawer()).getByText('页面骨架与路由接入')).toBeInTheDocument();
    expect(drawer()).toHaveTextContent('任务详情 · 预估 2.0h');
    expect(drawer()).toHaveTextContent('任务摘要');
    expect(drawer()).toHaveTextContent('接入路由、页面壳与权限边界，让后续页面和弹窗有稳定挂载点。');
    expect(drawer()).toHaveTextContent('2.0h · 页面 / 工程配置');
    expect(drawer()).toHaveTextContent('路由、页面壳、权限守卫与入口挂载。');
    expect(drawer()).toHaveTextContent('不实现列表筛选、SKU 弹窗与接口逻辑。');
    expect(drawer()).toHaveTextContent('需页面设计');
    expect(drawer()).toHaveTextContent('v2');
    expect(within(drawer()).getByText('路由可进入且刷新后保持当前页')).toBeInTheDocument();
    expect(within(drawer()).getByText('未授权角色看不到入口')).toBeInTheDocument();
    expect(within(drawer()).getByText('页面壳无控制台报错')).toBeInTheDocument();
    expect(drawer()).toHaveTextContent('只实现 T-01「页面骨架与路由接入」');

    // Approved tasks can only be unlocked from the detail drawer.
    expect(screen.queryByTestId('drawer-edit-task')).toBeNull();
    expect(screen.queryByTestId('drawer-approve-task')).toBeNull();
    expect(screen.queryByTestId('drawer-reject-task')).toBeNull();
    expect(screen.getByTestId('drawer-unlock-task')).toBeInTheDocument();

    // Copy the base prompt.
    const writeText = vi.fn(async () => undefined);
    const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    try {
      await user.click(within(drawer()).getByRole('button', { name: '复制' }));
      await waitFor(() => expect(writeText).toHaveBeenCalledWith(taskOf(api, 'T-01').basePrompt));
    } finally {
      if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard);
      else delete (navigator as { clipboard?: unknown }).clipboard;
    }

    await user.click(screen.getByTestId('drawer-unlock-task'));
    await waitFor(() => expect(screen.queryByTestId('drawer-unlock-task')).toBeNull());
    expect(taskOf(api, 'T-01').approval).toBe('pending');
    expect(taskOf(api, 'T-01').unlocked).toBe(true);
    expect(screen.getByTestId('drawer-edit-task')).toBeInTheDocument();
    expect(screen.getByTestId('drawer-approve-task')).toBeInTheDocument();
    expect(screen.getByTestId('drawer-reject-task')).toBeInTheDocument();

    // Approving from the detail drawer keeps the drawer open and locks the task again.
    await user.click(screen.getByTestId('drawer-approve-task'));
    await waitFor(() => expect(screen.queryByTestId('drawer-approve-task')).toBeNull());
    expect(taskOf(api, 'T-01').approval).toBe('approved');
    expect(screen.getByTestId('drawer-unlock-task')).toBeInTheDocument();
    await user.click(screen.getByTestId('drawer-unlock-task'));
    await waitFor(() => expect(screen.getByTestId('drawer-edit-task')).toBeInTheDocument());

    // The drawer can switch to edit mode in place.
    await user.click(screen.getByTestId('drawer-edit-task'));
    expect(drawerMode()).toHaveAttribute('data-mode', 'edit');
    expect(within(drawer()).getByText('修改任务')).toBeInTheDocument();
  });

  it('shows pending/rejected affordances, dependency chips and non-design chips', () => {
    const snapshot = createFixedDemoSnapshot('clarify');
    const iteration = snapshot.iterations.find((item) => item.id === 'it-712374811')!;
    const task = iteration.tasks.find((item) => item.taskId === 'T-02')!;
    task.approval = 'rejected';
    task.rejectionFeedback = '补充边界说明';
    const { user } = setupDrawer({
      snapshot,
      node: 'clarify',
      drawer: { kind: 'task', taskId: 'T-02', mode: 'detail' },
    });
    const content = drawer();
    expect(content).toHaveTextContent('依赖 T-04');
    expect(content).toHaveTextContent('退回意见：补充边界说明');
    expect(content).toHaveTextContent('需页面设计');
    expect(screen.getByTestId('drawer-edit-task')).toBeInTheDocument();
    expect(screen.queryByTestId('drawer-approve-task')).toBeNull();
    expect(screen.queryByTestId('drawer-reject-task')).toBeNull();
    expect(screen.queryByTestId('drawer-unlock-task')).toBeNull();
    void user;
  });

  it('shows the non-design chip for T-04', () => {
    setupDrawer({ scenario: 'clarify', node: 'clarify', drawer: { kind: 'task', taskId: 'T-04', mode: 'detail' } });
    expect(drawer()).toHaveTextContent('无需页面设计');
    expect(within(drawer()).queryByText('需页面设计')).toBeNull();
  });

  it('freezes the detail actions after the list is approved', () => {
    setupDrawer({ scenario: 'design', node: 'clarify', drawer: { kind: 'task', taskId: 'T-01', mode: 'detail' } });
    expect(drawer()).toHaveTextContent('任务清单已冻结；修改请通过验收反馈或 Mock 回收提交。');
    expect(screen.queryByTestId('drawer-edit-task')).toBeNull();
    expect(screen.queryByTestId('drawer-approve-task')).toBeNull();
    expect(screen.queryByTestId('drawer-reject-task')).toBeNull();
    expect(screen.queryByTestId('drawer-unlock-task')).toBeNull();
  });

  it('hides the drawer when the task is no longer part of the iteration', () => {
    setupDrawer({ scenario: 'clarify', node: 'clarify', drawer: { kind: 'task', taskId: 'T-99', mode: 'detail' } });
    expect(screen.queryByTestId('task-drawer')).toBeNull();
    expect(screen.getByTestId('node-view')).toHaveAttribute('data-node', 'clarify');
  });
});

describe('TaskDrawer approve mode', () => {
  it('approves a pending task and closes the drawer', async () => {
    const { api, user } = setupDrawer({
      scenario: 'clarify',
      node: 'clarify',
      drawer: { kind: 'task', taskId: 'T-02', mode: 'approve' },
    });
    expect(drawerMode()).toHaveAttribute('data-mode', 'approve');
    expect(within(drawer()).getByText('审批任务')).toBeInTheDocument();
    expect(drawer()).toHaveTextContent('通过后任务规格会锁定');
    expect(drawer()).toHaveTextContent('范围：筛选条件、分页、URL 同步、空态与错误态。');
    expect(within(drawer()).getByText('切换分页不清空筛选，参数与 Mock 一致')).toBeInTheDocument();
    const group = screen.getByRole('radiogroup', { name: '审批结果' });
    expect(within(group).getByRole('radio', { name: '通过并锁定' })).toBeChecked();
    expect(within(group).getByRole('radio', { name: '退回修改' })).not.toBeChecked();
    expect(screen.getByTestId('approve-feedback')).toHaveValue('');
    expect(drawer()).toHaveTextContent('通过并锁定');

    // Detail link switches the drawer mode without closing it.
    await user.click(within(drawer()).getByRole('button', { name: '查看任务详情' }));
    expect(drawerMode()).toHaveAttribute('data-mode', 'detail');
    // A pending task's detail view offers the reject path.
    await user.click(screen.getByTestId('drawer-reject-task'));
    expect(drawerMode()).toHaveAttribute('data-mode', 'approve');

    await user.click(screen.getByTestId('submit-approval'));
    await waitFor(() => expect(screen.queryByTestId('task-drawer')).toBeNull());
    expect(taskOf(api, 'T-02').approval).toBe('approved');
    expect(screen.getByTestId('clarify-task-T-02')).toHaveTextContent('已通过');
    expect(screen.queryByTestId('approve-T-02')).toBeNull();
  });

  it('requires feedback for rejection, clears the error when switching, and rejects the task', async () => {
    const { api, user } = setupDrawer({
      scenario: 'clarify',
      node: 'clarify',
      drawer: { kind: 'task', taskId: 'T-02', mode: 'approve' },
    });
    await user.click(within(drawer()).getByRole('radio', { name: '退回修改' }));
    expect(drawer()).toHaveTextContent('退回修改');
    await user.click(screen.getByTestId('submit-approval'));
    expect(within(drawer()).getByRole('alert')).toHaveTextContent('退回修改时必须填写修改意见');
    expect(screen.getByTestId('task-drawer')).toBeInTheDocument();

    // Switching the decision clears the inline error.
    await user.click(within(drawer()).getByRole('radio', { name: '通过并锁定' }));
    expect(within(drawer()).queryByText('退回修改时必须填写修改意见')).toBeNull();
    await user.click(within(drawer()).getByRole('radio', { name: '退回修改' }));

    await user.type(screen.getByTestId('approve-feedback'), '请补充验收边界');
    await user.click(screen.getByTestId('submit-approval'));
    await waitFor(() => expect(screen.queryByTestId('task-drawer')).toBeNull());
    const rejected = taskOf(api, 'T-02');
    expect(rejected.approval).toBe('rejected');
    expect(rejected.rejectionFeedback).toBe('请补充验收边界');
    expect(screen.getByText(/1 个任务已退回修改。/)).toBeInTheDocument();
    expect(screen.getByTestId('rework-clarify')).toBeInTheDocument();
    expect(screen.getByTestId('clarify-task-T-02')).toHaveTextContent('已退回');

    // Re-open the task detail: the rejection feedback is preserved as a chip.
    await user.click(
      within(screen.getByTestId('clarify-task-T-02')).getByRole('button', { name: /商品列表筛选与分页/ }),
    );
    expect(drawerMode()).toHaveAttribute('data-mode', 'detail');
    expect(drawer()).toHaveTextContent('退回意见：请补充验收边界');
  });
});

describe('TaskDrawer edit mode', () => {
  it('validates fields and saves edited task values', async () => {
    const { api, user } = setupDrawer({
      scenario: 'clarify',
      node: 'clarify',
      drawer: { kind: 'task', taskId: 'T-02', mode: 'edit' },
    });
    expect(drawerMode()).toHaveAttribute('data-mode', 'edit');
    expect(within(drawer()).getByText('修改任务')).toBeInTheDocument();
    expect(drawer()).toHaveTextContent('保存后回到待审批；已通过的其他任务不受影响。');
    const content = drawer();
    expect(within(content).getByLabelText('标题')).toHaveValue('商品列表筛选与分页');
    expect(within(content).getByLabelText('预估工时')).toHaveValue(2.5);
    expect(within(content).getByRole('switch', { name: '需要页面设计' })).toHaveAttribute('aria-checked', 'true');
    expect(within(content).getByLabelText('目标')).toHaveValue('交付可用的商品列表筛选、分页、URL 同步与空态。');
    expect(within(content).getByLabelText('范围')).toHaveValue('筛选条件、分页、URL 同步、空态与错误态。');
    expect(within(content).getByLabelText('非目标')).toHaveValue('不改 SKU 弹窗，不改接口契约定义。');
    expect(within(content).getByLabelText('任务说明与边界')).toHaveValue('筛选、分页、URL 同步与空态');
    expect(within(content).getByLabelText('建议依赖')).toHaveValue('T-04');
    expect(within(content).getByLabelText('验证点')).toHaveValue(
      '筛选条件同步到 URL，刷新后可恢复\n切换分页不清空筛选，参数与 Mock 一致\n无数据与请求失败显示不同空态',
    );
    expect(within(content).getByLabelText('基础提示词')).toHaveValue(
      '只实现 T-02「商品列表筛选与分页」。复用 T-04 的统一接口函数与类型，不新增状态库；在任务 worktree 中运行 trellis-start，按验证点回传证据。',
    );
    const typeButton = (name: string) => within(content).getByRole('button', { name });
    expect(typeButton('页面')).toHaveAttribute('aria-pressed', 'true');
    expect(typeButton('业务逻辑')).toHaveAttribute('aria-pressed', 'true');
    expect(typeButton('集成')).toHaveAttribute('aria-pressed', 'true');
    expect(typeButton('API')).toHaveAttribute('aria-pressed', 'false');
    expect(typeButton('测试')).toHaveAttribute('aria-pressed', 'false');

    // Title validation.
    await user.clear(within(content).getByTestId('edit-task-title'));
    await user.click(screen.getByTestId('save-task-edit'));
    expect(within(content).getByRole('alert')).toHaveTextContent('任务标题不能为空');
    expect(taskOf(api, 'T-02').version).toBe(2);
    await user.type(within(content).getByTestId('edit-task-title'), '新标题');

    // Base prompt validation.
    await user.clear(within(content).getByTestId('edit-task-prompt'));
    await user.click(screen.getByTestId('save-task-edit'));
    expect(within(content).getByRole('alert')).toHaveTextContent('基础提示词不能为空');
    await user.type(within(content).getByTestId('edit-task-prompt'), '新提示词');

    // Hours validation (0 and blank both fail).
    await user.clear(within(content).getByTestId('edit-task-hours'));
    await user.click(screen.getByTestId('save-task-edit'));
    expect(within(content).getByRole('alert')).toHaveTextContent('预估工时必须大于 0');
    await user.type(within(content).getByTestId('edit-task-hours'), '3.5');

    // Verification point validation.
    await user.clear(within(content).getByTestId('edit-task-points'));
    await user.click(screen.getByTestId('save-task-edit'));
    expect(within(content).getByRole('alert')).toHaveTextContent('至少保留一条验证点');
    fireEvent.change(within(content).getByTestId('edit-task-points'), { target: { value: '验证点 A\n验证点 B' } });
    expect(within(content).getByText('2 条')).toBeInTheDocument();

    // Toggle design, types, text areas and dependencies.
    await user.click(within(content).getByRole('switch', { name: '需要页面设计' }));
    expect(within(content).getByRole('switch', { name: '需要页面设计' })).toHaveAttribute('aria-checked', 'false');
    expect(within(content).getByText('否')).toBeInTheDocument();
    await user.click(typeButton('集成'));
    await user.click(typeButton('测试'));
    fireEvent.change(within(content).getByLabelText('目标'), { target: { value: '新目标' } });
    fireEvent.change(within(content).getByLabelText('范围'), { target: { value: '新范围' } });
    fireEvent.change(within(content).getByLabelText('非目标'), { target: { value: '新非目标' } });
    fireEvent.change(within(content).getByLabelText('任务说明与边界'), { target: { value: '新任务说明' } });
    fireEvent.change(within(content).getByLabelText('建议依赖'), { target: { value: 'T-01, T-03' } });

    await user.click(screen.getByTestId('save-task-edit'));
    await waitFor(() => expect(screen.queryByTestId('task-drawer')).toBeNull());
    const updated = taskOf(api, 'T-02');
    expect(updated).toMatchObject({
      title: '新标题',
      goal: '新目标',
      types: ['page', 'logic', 'test'],
      scope: '新范围',
      nonGoals: '新非目标',
      description: '新任务说明',
      verificationPoints: ['验证点 A', '验证点 B'],
      estimateHours: 3.5,
      needsDesign: false,
      basePrompt: '新提示词',
      dependencies: ['T-01', 'T-03'],
      approval: 'pending',
      version: 3,
    });
    const row = screen.getByTestId('clarify-task-T-02');
    expect(row).toHaveTextContent('新标题');
    expect(row).toHaveTextContent('新任务说明 · 3.5h · 页面 / 业务逻辑 / 测试 · 依赖 T-01、T-03');
    expect(row).not.toHaveTextContent('需设计');
  });

  it('closes without saving from the cancel action', async () => {
    const { api, user } = setupDrawer({
      scenario: 'clarify',
      node: 'clarify',
      drawer: { kind: 'task', taskId: 'T-02', mode: 'edit' },
    });
    await user.clear(screen.getByTestId('edit-task-title'));
    await user.type(screen.getByTestId('edit-task-title'), '未保存标题');
    await user.click(within(drawer()).getByRole('button', { name: '取消' }));
    expect(screen.queryByTestId('task-drawer')).toBeNull();
    expect(taskOf(api, 'T-02').title).toBe('商品列表筛选与分页');
  });
});

describe('TaskDrawer implement mode', () => {
  it('renders the execution context, session info and logs, without a retry action while running', async () => {
    const { user } = setupDrawer({
      scenario: 'implement',
      node: 'implement',
      drawer: { kind: 'task', taskId: 'T-02', mode: 'implement' },
    });
    expect(drawerMode()).toHaveAttribute('data-mode', 'implement');
    expect(within(drawer()).getByText('商品列表筛选与分页')).toBeInTheDocument();
    expect(drawer()).toHaveTextContent('worktree · session · 最终提示词 · 运行记录');
    expect(drawer()).toHaveTextContent('实现中');
    expect(drawer()).toHaveTextContent('story/712374811/task-02');
    expect(drawer()).toHaveTextContent('D:/chapanda-project/.fsp-worktrees/panda-claw-web/wt-story-712374811-task-02');
    expect(drawer()).toHaveTextContent('#s-04 · 已复用 0 次');
    expect(drawer()).toHaveTextContent('98712 · 已同步');
    expect(drawer()).toHaveTextContent('0 个提交 / 0 个文件');
    expect(drawer()).toHaveTextContent('0 次 /');
    expect(drawer()).toHaveTextContent('待生成');
    expect(drawer()).toHaveTextContent('任务：T-02 商品列表筛选与分页');
    expect(drawer()).toHaveTextContent('（实现准备完成后会冻结最终提示词快照');
    expect(drawer()).toHaveTextContent('暂无运行记录。');
    expect(screen.queryByTestId('retry-task')).toBeNull();

    // Session info dialog.
    await user.click(within(drawer()).getByRole('button', { name: '查看会话' }));
    const info = await screen.findByTestId('info-dialog');
    expect(info).toHaveTextContent('T-02 会话');
    const sessionText = screen.getByTestId('info-content').textContent ?? '';
    expect(sessionText).toContain('sessionId：s-04');
    expect(sessionText).toContain(
      'worktree：D:/chapanda-project/.fsp-worktrees/panda-claw-web/wt-story-712374811-task-02',
    );
    await user.click(screen.getByTestId('info-close'));

    // Logs from both the panel link and the footer link.
    await user.click(within(drawer()).getByRole('button', { name: '完整日志 →' }));
    expect(await screen.findByTestId('log-dialog')).toBeInTheDocument();
    expect(screen.getByTestId('log-dialog')).toHaveTextContent('tasks/task-02/round-01.json');
    expect(await screen.findByTestId('log-content')).toHaveTextContent('"stageKey": "implement"');
    await user.click(screen.getByTestId('log-close'));
    await user.click(within(drawer()).getByRole('button', { name: '查看日志' }));
    expect(await screen.findByTestId('log-dialog')).toBeInTheDocument();
    await user.click(screen.getByTestId('log-close'));
    expect(screen.queryByTestId('log-dialog')).toBeNull();
  });

  it('shows errors, evidence, prompt snapshots and retries a failed task', async () => {
    const snapshot = createFixedDemoSnapshot('implement');
    const iteration = snapshot.iterations.find((item) => item.id === 'it-712374811')!;
    const task = iteration.tasks.find((item) => item.taskId === 'T-02')!;
    task.execution = {
      ...task.execution!,
      status: 'failed',
      commits: 3,
      changedFiles: ['packages/a.ts', 'packages/b.ts'],
      evidence: ['任务启动证据', '第二轮证据'],
      promptSnapshot: '冻结的最终提示词内容',
      promptSha256: 'abcdef0123456789abcdef',
      sessionReused: 2,
      reworkCount: 2,
      error: '编译失败：缺少类型',
      feishuTaskStatus: 'synced',
    };
    const { api, user } = setupDrawer({
      snapshot,
      node: 'implement',
      drawer: { kind: 'task', taskId: 'T-02', mode: 'implement' },
    });
    expect(drawer()).toHaveTextContent('失败');
    expect(drawer()).toHaveTextContent('编译失败：缺少类型');
    expect(drawer()).toHaveTextContent('#s-04 · 已复用 2 次');
    expect(drawer()).toHaveTextContent('3 个提交 / 2 个文件');
    expect(drawer()).toHaveTextContent('2 次 /');
    expect(drawer()).toHaveTextContent('只读');
    expect(drawer()).toHaveTextContent('冻结的最终提示词内容');
    expect(drawer()).toHaveTextContent('摘要：abcdef0123456789');
    expect(drawer()).toHaveTextContent('任务启动');
    expect(drawer()).toHaveTextContent('任务启动证据');
    expect(drawer()).toHaveTextContent('证据 2');
    expect(drawer()).toHaveTextContent('第二轮证据');
    expect(drawer()).toHaveTextContent('packages/a.ts');
    expect(drawer()).toHaveTextContent('packages/b.ts');
    const retry = screen.getByTestId('retry-task');
    expect(retry).toBeInTheDocument();

    await user.click(retry);
    await waitFor(() => expect(screen.queryByTestId('retry-task')).toBeNull());
    await waitFor(() => expect(drawer()).toHaveTextContent('已完成'));
    const retried = taskOf(api, 'T-02');
    expect(retried.execution?.status).toBe('implemented');
    expect(retried.execution?.commits).toBe(4);
    expect(retried.execution?.error).toBeNull();
    expect(retried.execution?.changedFiles).toEqual(['packages/a.ts', 'packages/b.ts']);
    expect(drawer()).not.toHaveTextContent('编译失败：缺少类型');
  });

  it('handles a task without any execution or session yet', async () => {
    const { user } = setupDrawer({
      scenario: 'implement',
      node: 'implement',
      drawer: { kind: 'task', taskId: 'T-03', mode: 'implement' },
    });
    expect(drawer()).toHaveTextContent('未开始');
    expect(drawer()).toHaveTextContent('未创建');
    expect(drawer()).toHaveTextContent('任务尚未启动；运行时会在 worktree 内调用 trellis-start 并保存提示词与证据。');
    expect(drawer()).toHaveTextContent('任务：T-03 SKU 规格弹窗状态联动');
    expect(drawer()).not.toHaveTextContent('已复用');

    await user.click(within(drawer()).getByRole('button', { name: '查看会话' }));
    const info = await screen.findByTestId('info-dialog');
    expect(info).toHaveTextContent('该任务尚未创建会话。');
    await user.click(screen.getByTestId('info-close'));
  });
});

describe('TaskDrawer accept mode', () => {
  it('validates the decision and feedback, then submits a failed acceptance', async () => {
    const { api, user } = setupDrawer({
      scenario: 'accept',
      node: 'accept',
      drawer: { kind: 'task', taskId: 'T-02', mode: 'accept' },
    });
    expect(drawerMode()).toHaveAttribute('data-mode', 'accept');
    expect(within(drawer()).getByText('商品列表筛选与分页')).toBeInTheDocument();
    expect(drawer()).toHaveTextContent('验证分支 verify/2026-12-28_id_712374811 · commit c3189f4a');
    expect(drawer()).toHaveTextContent('待验收');
    expect(within(drawer()).getByText('筛选条件同步到 URL，刷新后可恢复')).toBeInTheDocument();
    expect(drawer()).toHaveTextContent('Artideck v3');
    expect(drawer()).toHaveTextContent('改动 2 文件');
    expect(drawer()).toHaveTextContent('2 个提交');
    expect(drawer()).not.toHaveTextContent('API 契约');
    expect(drawer()).toHaveTextContent('待提交');
    expect(drawer()).toHaveTextContent('验证对象是本地 Git 分支（verify/2026-12-28_id_712374811）');
    expect(screen.getByTestId('submit-acceptance')).not.toBeDisabled();

    // No decision yet.
    await user.click(screen.getByTestId('submit-acceptance'));
    expect(within(drawer()).getByRole('alert')).toHaveTextContent('请选择「验证通过」或「验证不通过」');

    // Reject without feedback.
    await user.click(within(drawer()).getByRole('radio', { name: '验证不通过' }));
    await user.click(screen.getByTestId('submit-acceptance'));
    expect(within(drawer()).getByRole('alert')).toHaveTextContent('验证不通过时必须填写反馈');
    expect(screen.getByTestId('task-drawer')).toBeInTheDocument();

    // Session dialog and log dialog remain available.
    await user.click(within(drawer()).getByRole('button', { name: '查看会话' }));
    await screen.findByTestId('info-dialog');
    expect(screen.getByTestId('info-content').textContent).toContain('sessionId：s-04');
    expect(screen.getByTestId('info-content').textContent).toContain('返工会在原 worktree');
    await user.click(screen.getByTestId('info-close'));
    await user.click(within(drawer()).getByRole('button', { name: '查看日志' }));
    expect(await screen.findByTestId('log-dialog')).toBeInTheDocument();
    expect(screen.getByTestId('log-dialog')).toHaveTextContent('tasks/task-02/round-01.json');
    await user.click(screen.getByTestId('log-close'));

    await user.type(screen.getByTestId('accept-feedback'), '分页参数未同步到 URL');
    await user.click(screen.getByTestId('submit-acceptance'));
    await waitFor(() => expect(screen.queryByTestId('task-drawer')).toBeNull());
    const rejected = taskOf(api, 'T-02');
    expect(rejected.acceptance).toMatchObject({ status: 'pending', feedback: '分页参数未同步到 URL' });
    expect(rejected.execution?.reworkCount).toBe(1);
    expect(rejected.execution?.commits).toBe(3);
    expect(screen.getByTestId('accept-task-T-02')).toHaveTextContent('待验收');
  });

  it('passes a task, closes the drawer and leaves the stage waiting for the rest', async () => {
    const { api, user } = setupDrawer({
      scenario: 'accept',
      node: 'accept',
      drawer: { kind: 'task', taskId: 'T-02', mode: 'accept' },
    });
    await user.click(within(drawer()).getByRole('radio', { name: '验证通过' }));
    await user.click(screen.getByTestId('submit-acceptance'));
    await waitFor(() => expect(screen.queryByTestId('task-drawer')).toBeNull());
    expect(taskOf(api, 'T-02').acceptance?.status).toBe('passed');
    expect(screen.getByTestId('accept-task-T-02')).toHaveTextContent('已通过');
    expect(screen.queryByTestId('accept-T-02')).toBeNull();
    expect(screen.getByTestId('accept-T-03')).toBeInTheDocument();
    expect(findStageStatus(api, 'accept')).toBe('waiting');
  });

  it('shows feedback and rework state for a rejected task, with a missing session', async () => {
    const snapshot = createFixedDemoSnapshot('accept');
    const iteration = snapshot.iterations.find((item) => item.id === 'it-712374811')!;
    const task = iteration.tasks.find((item) => item.taskId === 'T-04')!;
    task.execution = null;
    const { user } = setupDrawer({
      snapshot,
      node: 'accept',
      drawer: { kind: 'task', taskId: 'T-04', mode: 'accept' },
    });
    expect(drawer()).toHaveTextContent('返工中');
    expect(drawer()).toHaveTextContent('上次验收反馈：');
    expect(drawer()).toHaveTextContent('分页类型应复用 PageResult，不要另造分页结构。');
    expect(drawer()).toHaveTextContent('返工中：已携带反馈回到原 worktree 与原会话');
    expect(drawer()).toHaveTextContent('API 契约');
    expect(drawer()).not.toHaveTextContent('Artideck v');
    expect(drawer()).toHaveTextContent('改动 0 文件');
    expect(within(drawer()).getByRole('radio', { name: '验证通过' })).toHaveAttribute('aria-disabled', 'true');
    expect(within(drawer()).getByRole('radio', { name: '验证不通过' })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByTestId('accept-feedback')).toBeDisabled();
    expect(screen.getByTestId('submit-acceptance')).toBeDisabled();
    expect(screen.getByTestId('accept-feedback')).toHaveValue('分页类型应复用 PageResult，不要另造分页结构。');

    await user.click(within(drawer()).getByRole('button', { name: '查看会话' }));
    const info = await screen.findByTestId('info-dialog');
    expect(info).toHaveTextContent('该任务尚未创建会话。');
    await user.click(screen.getByTestId('info-close'));
  });

  it('shows the already-passed hint for a task passed before the whole stage', async () => {
    setupDrawer({ scenario: 'accept', node: 'accept', drawer: { kind: 'task', taskId: 'T-01', mode: 'accept' } });
    expect(drawer()).toHaveTextContent('已通过');
    expect(drawer()).toHaveTextContent('你已标记通过；在全部任务通过前仍可修改自己的判断。');
    expect(within(drawer()).getByRole('radio', { name: '验证通过' })).toBeChecked();
    expect(screen.getByTestId('submit-acceptance')).not.toBeDisabled();
    expect(screen.getByTestId('submit-acceptance')).toBeInTheDocument();
  });

  it('disables the form once the whole acceptance stage has passed', () => {
    setupDrawer({ scenario: 'self-check', node: 'accept', drawer: { kind: 'task', taskId: 'T-02', mode: 'accept' } });
    const content = drawer();
    expect(content).toHaveTextContent('已通过');
    expect(content).toHaveTextContent('已通过');
    expect(within(content).getByRole('radio', { name: '验证通过' })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByTestId('submit-acceptance')).toBeDisabled();
    expect(screen.getByTestId('accept-feedback')).toBeDisabled();
    expect(content).not.toHaveTextContent('你已标记通过');
  });
});

function findStageStatus(api: MockStoryPilotApi, key: 'accept' | 'clarify' | 'design' | 'self-check') {
  return api.getSnapshot().iterations.find((iteration) => iteration.id === 'it-712374811')!.stages[key]?.status;
}

describe('TaskDrawer self-check settings mode', () => {
  it('prefills the inherited prompt, saves an override and then saves-and-starts', async () => {
    const { api, user } = setupDrawer({
      scenario: 'self-check',
      node: 'self-check',
      drawer: { kind: 'task', taskId: 'T-01', mode: 'self-check-settings' },
    });
    expect(drawerMode()).toHaveAttribute('data-mode', 'self-check-settings');
    expect(within(drawer()).getByText('自检设置')).toBeInTheDocument();
    expect(drawer()).toHaveTextContent('页面骨架与路由接入 · 继承项目级 .story-pilot/self-check.md');
    expect(drawer()).toHaveTextContent('未开始');
    expect(drawer()).toHaveTextContent('全局默认');
    const prompt = screen.getByTestId('selfcheck-prompt');
    expect(prompt).toHaveValue('检查需求边界、验证点、组件与类型规范；不新增过度设计，必要时补充文档与测试。');
    expect(drawer()).toHaveTextContent(
      '解析优先级：任务级 > 项目级（.story-pilot/self-check.md）> 全局自定义 > 内置模板',
    );

    // "仅保存" stores a task-level override and closes.
    await user.clear(prompt);
    await user.type(prompt, '任务级自检规则');
    await user.click(screen.getByTestId('save-selfcheck-only'));
    await waitFor(() => expect(screen.queryByTestId('task-drawer')).toBeNull());
    let task = taskOf(api, 'T-01');
    expect(task.selfCheck?.prompt).toBe('任务级自检规则');
    expect(task.selfCheck?.source).toBe('task');
    expect(task.selfCheck?.status).toBe('not_started');

    // Re-open: the override is prefilled and marked as the active override.
    await user.click(screen.getByTestId('selfcheck-settings-T-01'));
    expect(drawer()).toHaveTextContent('当前覆盖');
    expect(screen.getByTestId('selfcheck-prompt')).toHaveValue('任务级自检规则');

    // Clearing the prompt restores inheritance, and save-and-start runs the self-check.
    await user.clear(screen.getByTestId('selfcheck-prompt'));
    await user.click(screen.getByTestId('save-and-start-selfcheck'));
    await waitFor(() => expect(screen.queryByTestId('task-drawer')).toBeNull());
    task = taskOf(api, 'T-01');
    expect(task.selfCheck?.prompt).toBeNull();
    expect(task.selfCheck?.status).toBe('passed');
    expect(task.selfCheck?.source).toBe('global');
    expect(task.selfCheck?.finishWork?.status).toBe('done');
    expect(screen.getByTestId('selfcheck-task-T-01')).toHaveTextContent('已通过');
  });

  it('prefills a project-level baseline prompt', () => {
    const snapshot = createFixedDemoSnapshot('self-check');
    const iteration = snapshot.iterations.find((item) => item.id === 'it-712374811')!;
    iteration.config.selfCheck = {
      ...iteration.config.selfCheck,
      source: 'project',
      projectPrompt: '项目级自检提示词',
      builtinPrompt: '内置自检模板',
    };
    setupDrawer({
      snapshot,
      node: 'self-check',
      drawer: { kind: 'task', taskId: 'T-01', mode: 'self-check-settings' },
    });
    expect(screen.getByTestId('selfcheck-prompt')).toHaveValue('项目级自检提示词');
    expect(drawer()).toHaveTextContent('项目设置');
  });

  it('falls back to the builtin baseline prompt', () => {
    const snapshot = createFixedDemoSnapshot('self-check');
    const iteration = snapshot.iterations.find((item) => item.id === 'it-712374811')!;
    iteration.config.selfCheck = {
      ...iteration.config.selfCheck,
      source: 'project',
      projectPrompt: null,
      globalPrompt: null,
      builtinPrompt: '内置自检模板',
    };
    setupDrawer({
      snapshot,
      node: 'self-check',
      drawer: { kind: 'task', taskId: 'T-01', mode: 'self-check-settings' },
    });
    expect(screen.getByTestId('selfcheck-prompt')).toHaveValue('内置自检模板');
    expect(drawer()).toHaveTextContent('项目设置');
  });

  it('saves a prompt and starts the self-check in one action', async () => {
    const { api, user } = setupDrawer({
      scenario: 'self-check',
      node: 'self-check',
      drawer: { kind: 'task', taskId: 'T-02', mode: 'self-check-settings' },
    });
    const prompt = screen.getByTestId('selfcheck-prompt');
    await user.clear(prompt);
    await user.type(prompt, '仅 T-02 的规则');
    await user.click(screen.getByTestId('save-and-start-selfcheck'));
    await waitFor(() => expect(screen.queryByTestId('task-drawer')).toBeNull());
    const task = taskOf(api, 'T-02');
    expect(task.selfCheck?.prompt).toBe('仅 T-02 的规则');
    expect(task.selfCheck?.source).toBe('task');
    expect(task.selfCheck?.status).toBe('passed');
    expect(task.selfCheck?.promptSha256).toBeTruthy();
    expect(screen.getByTestId('selfcheck-task-T-02')).toHaveTextContent('已通过');
    expect(screen.getByTestId('selfcheck-task-T-02')).toHaveTextContent('自检规则：任务级已设置 · 提示词');
  });
});

describe('TaskDrawer self-check progress mode', () => {
  it('renders rounds, residual issues, behavior changes and a failed finish-work, then restarts', async () => {
    const snapshot = createFixedDemoSnapshot('self-check');
    const iteration = snapshot.iterations.find((item) => item.id === 'it-712374811')!;
    const task = iteration.tasks.find((item) => item.taskId === 'T-02')!;
    task.selfCheck = {
      prompt: null,
      source: 'task',
      promptSha256: 'abcdef0123456789',
      maxRounds: 5,
      status: 'failed',
      rounds: [
        {
          round: 1,
          status: 'failed',
          summary: '发现 2 个问题',
          findings: ['问题一', '问题二'],
          changedFiles: ['a.ts', 'b.ts'],
        },
        { round: 2, status: 'fixing', summary: '正在修改' },
        { round: 3, status: 'running', summary: '重新自检中' },
        { round: 4, status: 'passed', summary: '全部通过' },
      ],
      residual: ['残留 A', '残留 B'],
      behaviorChanged: true,
      finishWork: { status: 'failed', message: '归档失败原因' },
    };
    const { api, user } = setupDrawer({
      snapshot,
      node: 'self-check',
      drawer: { kind: 'task', taskId: 'T-02', mode: 'self-check-progress' },
    });
    expect(drawerMode()).toHaveAttribute('data-mode', 'self-check-progress');
    expect(within(drawer()).getAllByText('自检进度').length).toBeGreaterThan(0);
    expect(drawer()).toHaveTextContent('商品列表筛选与分页 · 第 4 轮 / 最多 5 轮');
    expect(drawer()).toHaveTextContent('未通过');
    expect(drawer()).toHaveTextContent('规则来源：任务级已设置 · 最大轮次 5 · 摘要 abcdef01');
    expect(drawer()).toHaveTextContent('4 / 5 轮');
    expect(drawer()).toHaveTextContent('自检不通过 → Agent 自动修改');
    expect(drawer()).toHaveTextContent('发现 2 个问题');
    expect(drawer()).toHaveTextContent('发现：问题一；问题二');
    expect(drawer()).toHaveTextContent('改动：a.ts、b.ts');
    expect(drawer()).toHaveTextContent('Agent 正在当前 worktree 修改');
    expect(drawer()).toHaveTextContent('正在重新自检');
    expect(drawer()).toHaveTextContent('自检通过 → 运行 trellis-finish-work');
    expect(drawer()).toHaveTextContent('全部通过');
    expect(drawer()).toHaveTextContent('残留问题：残留 A；残留 B');
    expect(drawer()).toHaveTextContent('自检改变了用户可感知行为。');
    expect(drawer()).toHaveTextContent('trellis-finish-work：归档失败原因');
    expect(drawer()).toHaveTextContent('状态：未通过');
    expect(drawer()).toHaveTextContent('重新开始自检');

    await user.click(within(drawer()).getByRole('button', { name: '查看日志' }));
    expect(await screen.findByTestId('log-dialog')).toBeInTheDocument();
    expect(screen.getByTestId('log-dialog')).toHaveTextContent('T-02 自检日志');
    expect(screen.getByTestId('log-dialog')).toHaveTextContent('tasks/task-02/round-01.json');
    await user.click(screen.getByTestId('log-close'));

    await user.click(within(drawer()).getByRole('button', { name: '重新开始自检' }));
    await waitFor(() => expect(screen.queryByTestId('task-drawer')).toBeNull());
    const restarted = taskOf(api, 'T-02');
    expect(restarted.selfCheck?.status).toBe('passed');
    expect(restarted.selfCheck?.rounds).toHaveLength(1);
    expect(restarted.selfCheck?.rounds[0]?.status).toBe('passed');
  });

  it('shows the not-started placeholder with no rounds', () => {
    setupDrawer({
      scenario: 'self-check',
      node: 'self-check',
      drawer: { kind: 'task', taskId: 'T-01', mode: 'self-check-progress' },
    });
    expect(drawer()).toHaveTextContent('第 0 轮 / 最多 3 轮');
    expect(drawer()).toHaveTextContent('0 / 3 轮');
    expect(drawer()).toHaveTextContent('还未开始自检。点击任务行的「开始自检」，或先设置任务级提示词。');
    expect(drawer()).toHaveTextContent('状态：未开始');
    expect(within(drawer()).queryByRole('button', { name: '重新开始自检' })).toBeNull();
    expect(drawer()).not.toHaveTextContent('残留问题');
    expect(drawer()).not.toHaveTextContent('trellis-finish-work');
  });

  it('shows passed rounds and a completed finish-work', () => {
    setupDrawer({
      scenario: 'recovery',
      node: 'self-check',
      drawer: { kind: 'task', taskId: 'T-01', mode: 'self-check-progress' },
    });
    expect(drawer()).toHaveTextContent('第 1 轮 / 最多 3 轮');
    expect(drawer()).toHaveTextContent('1 / 3 轮');
    expect(drawer()).toHaveTextContent('自检通过 → 运行 trellis-finish-work');
    expect(drawer()).toHaveTextContent('trellis-finish-work：trellis-finish-work 已完成，任务文件已归档。');
    expect(drawer()).toHaveTextContent('状态：已通过');
    expect(within(drawer()).queryByRole('button', { name: '重新开始自检' })).toBeNull();
  });

  it('shows a pending finish-work and offers a restart for interrupted checks', () => {
    const snapshot = createFixedDemoSnapshot('self-check');
    const iteration = snapshot.iterations.find((item) => item.id === 'it-712374811')!;
    const task = iteration.tasks.find((item) => item.taskId === 'T-03')!;
    task.selfCheck = {
      prompt: null,
      source: 'project',
      maxRounds: 3,
      status: 'interrupted',
      rounds: [],
      residual: [],
      behaviorChanged: false,
      finishWork: { status: 'pending', message: null },
    };
    setupDrawer({
      snapshot,
      node: 'self-check',
      drawer: { kind: 'task', taskId: 'T-03', mode: 'self-check-progress' },
    });
    expect(drawer()).toHaveTextContent('状态：已中断');
    expect(drawer()).toHaveTextContent('trellis-finish-work：等待或正在运行…');
    expect(within(drawer()).getByRole('button', { name: '重新开始自检' })).toBeInTheDocument();
  });
});
