import { expect, test } from '@playwright/test';
import {
  appToast,
  chooseRadio,
  clickFlowNode,
  dismissToast,
  expectFlowVisuals,
  expectTaskDrawer,
  flowNode,
  openWorkbench,
  readIteration,
  submitAcceptance,
  taskDrawer,
  taskRow,
} from './helpers';

const ALL_FLOW_VISUALS = {
  clarify: 'done',
  design: 'done',
  api: 'done',
  implement: 'done',
  accept: 'done',
  'self-check': 'done',
  recovery: 'done',
  submit: 'done',
} as const;

test.describe('黄金旅程（clarify → 设计 → 验收 → 自检 → 回收 → 提测）', () => {
  test('从 clarify 场景通过 UI 一路推进到创建 MR', async ({ page }) => {
    await openWorkbench(page, 'clarify', 'clarify');
    await expectFlowVisuals(page, {
      clarify: 'waiting',
      design: 'future',
      api: 'future',
      implement: 'future',
      accept: 'future',
      'self-check': 'future',
      recovery: 'future',
      submit: 'future',
    });

    // 1) 需求澄清：一键通过剩余待审批任务 → 设计与 API 同时等待
    await page.getByTestId('approve-all-tasks').click();
    await expectFlowVisuals(page, {
      clarify: 'done',
      design: 'waiting',
      api: 'waiting',
      implement: 'future',
      accept: 'future',
      'self-check': 'future',
      recovery: 'future',
      submit: 'future',
    });
    await expect(page.getByTestId('node-view')).toContainText('4 个任务已全部通过并冻结');

    // 2) 页面设计：审批通过全部 3 个设计稿（设计通过不会自动汇合，API 仍有未决问题）
    await clickFlowNode(page, 'design');
    await expect(page.getByTestId('design-panel')).toContainText('版本 v1');
    await expect(page.getByTestId('approve-design')).toBeEnabled();
    await page.getByTestId('approve-design').click();
    await expect(flowNode(page, 'design')).toHaveAttribute('data-visual', 'done');
    await expect(flowNode(page, 'api')).toHaveAttribute('data-visual', 'waiting');
    await expect(flowNode(page, 'implement')).toHaveAttribute('data-visual', 'future');

    // 3) API 实现：回答 2 个未决问题 → API 通过 → 自动汇合到验收
    await clickFlowNode(page, 'api');
    await expect(page.getByTestId('api-questions')).toContainText('2 个未决');
    await page.getByTestId('api-answer-q-1').fill('STOCK_SHORTAGE');
    await page.getByTestId('api-answer-q-2').fill('统一改为 skus');
    await page.getByTestId('submit-api-answers').click();
    await expectFlowVisuals(page, {
      clarify: 'done',
      design: 'done',
      api: 'done',
      implement: 'done',
      accept: 'waiting',
      'self-check': 'future',
      recovery: 'future',
      submit: 'future',
    });
    const afterConverge = await readIteration(page);
    expect(afterConverge.stage).toBe('accept');
    expect(afterConverge.tasks.every((task) => task.execution?.status === 'implemented')).toBe(true);

    // 4) 实现验收：逐个通过 T-01..T-04；只有最后一个任务通过时才弹“自检与合入待触发”强提醒
    await clickFlowNode(page, 'accept');
    await expect(page.locator('[data-testid^="accept-task-"]')).toHaveCount(4);
    const acceptTasks = ['T-01', 'T-02', 'T-03', 'T-04'];
    for (let index = 0; index < acceptTasks.length; index += 1) {
      const taskId = acceptTasks[index]!;
      await submitAcceptance(page, taskId, 'pass');
      await expect(taskRow(page, `accept-task-${taskId}`)).toContainText('已通过');
      if (index < acceptTasks.length - 1) {
        await expect(page.getByTestId('strong-toast')).toHaveCount(0);
      } else {
        await expect(page.getByTestId('strong-toast')).toBeVisible();
        await expect(page.getByTestId('strong-toast')).toContainText('自检与合入待触发');
        await dismissToast(page);
      }
    }
    await expectFlowVisuals(page, {
      clarify: 'done',
      design: 'done',
      api: 'done',
      implement: 'done',
      accept: 'done',
      'self-check': 'waiting',
      recovery: 'future',
      submit: 'future',
    });
    await expect(page.getByTestId('node-view')).toContainText('4 个任务已全部通过验收');
    await expect(appToast(page, '验收已全部通过')).toBeVisible();

    // 5) 自检与合入：批量开始 → 全部通过 → 进入 Mock 回收
    await clickFlowNode(page, 'self-check');
    await expect(page.getByTestId('start-all-selfcheck')).toBeEnabled();
    await page.getByTestId('start-all-selfcheck').click();
    await expect(page.getByTestId('strong-toast')).toBeVisible();
    await expect(page.getByTestId('strong-toast')).toContainText('自检与合入已完成');
    await dismissToast(page);
    await expectFlowVisuals(page, {
      clarify: 'done',
      design: 'done',
      api: 'done',
      implement: 'done',
      accept: 'done',
      'self-check': 'done',
      recovery: 'waiting',
      submit: 'future',
    });
    await expect(page.getByTestId('node-view')).toContainText('全部任务已自检通过并归档');
    await expect(page.getByTestId('start-all-selfcheck')).toBeDisabled();

    // 6) Mock 回收：直接切换真实前缀 → 审批通过 → 进入完成提测
    await clickFlowNode(page, 'recovery');
    await expect(page.getByTestId('recovery-approve')).toBeDisabled();
    await page.getByTestId('recovery-switch-prefix').click();
    await expect(page.getByTestId('recovery-results')).toBeVisible();
    await expect(page.getByTestId('recovery-results')).toContainText('已切换真实前缀');
    await expect(page.getByTestId('recovery-results')).toContainText('packages/panel/src/api/commodity.ts');
    await expect(page.getByTestId('strong-toast')).toBeVisible();
    await expect(page.getByTestId('strong-toast')).toContainText('Mock 回收已完成');
    await dismissToast(page);
    await expect(page.getByTestId('recovery-approve')).toBeEnabled();
    await page.getByTestId('recovery-approve').click();
    await expectFlowVisuals(page, {
      clarify: 'done',
      design: 'done',
      api: 'done',
      implement: 'done',
      accept: 'done',
      'self-check': 'done',
      recovery: 'done',
      submit: 'waiting',
    });
    await expect(page.getByTestId('recovery-approved-banner')).toBeVisible();

    // 7) 完成提测：创建 MR
    await clickFlowNode(page, 'submit');
    await expect(page.getByTestId('create-mr')).toBeEnabled();
    await expect(page.getByTestId('mr-result')).toHaveCount(0);
    await page.getByTestId('create-mr').click();
    await expect(page.getByTestId('mr-result')).toBeVisible();
    await expect(page.getByTestId('mr-result')).toContainText('MR #2481');
    await expect(page.getByTestId('mr-result')).toContainText('feat: 商品筛选与 SKU 弹窗 [712374811]');
    await expect(page.getByTestId('open-mr')).toHaveAttribute(
      'href',
      'https://codeup.aliyun.com/chapanda/panda-claw-web/change/2481',
    );
    await expect(page.getByTestId('create-mr')).toBeDisabled();
    await expect(flowNode(page, 'submit')).toHaveAttribute('data-visual', 'done');
    await expect(page.getByTestId('strong-toast')).toContainText('已提测');
    await dismissToast(page);

    const final = await readIteration(page);
    expect(final.status).toBe('completed');
    expect(final.stage).toBe('submit');
    expect(final.submit?.status).toBe('created');
    expect(final.submit?.mr?.number).toBe(2481);
    expect(final.recovery?.status).toBe('approved');
    expect(
      final.tasks.every((task) => task.acceptance?.status === 'passed' && task.selfCheck?.status === 'passed'),
    ).toBe(true);
  });
});

test.describe('实现验收（accept 场景）', () => {
  test('反馈必填校验；退回 T-02 后返工完成回到待验收；通过 T-02/T-03；T-04 返工夹具无法提交', async ({ page }) => {
    await openWorkbench(page, 'accept', 'accept');
    await expectFlowVisuals(page, {
      clarify: 'done',
      design: 'done',
      api: 'done',
      implement: 'done',
      accept: 'waiting',
      'self-check': 'future',
      recovery: 'future',
      submit: 'future',
    });
    await expect(taskRow(page, 'accept-task-T-01')).toContainText('已通过');
    await expect(page.getByTestId('accept-T-01')).toHaveCount(0);
    await expect(page.getByTestId('accept-T-02')).toBeVisible();
    await expect(taskRow(page, 'accept-task-T-04')).toContainText('返工中');
    await expect(taskRow(page, 'accept-task-T-04')).toContainText('已填写反馈：分页类型应复用 PageResult');

    // 选择“验证不通过”但不填反馈：提交被拒绝，抽屉保持打开
    await page.getByTestId('accept-T-02').click();
    await expectTaskDrawer(page, 'accept');
    await chooseRadio(page, '验收结果', '验证不通过');
    await page.getByTestId('submit-acceptance').click();
    await expect(taskDrawer(page).getByRole('alert')).toContainText('验证不通过时必须填写反馈');
    await expect(taskDrawer(page)).toBeVisible();
    await expect(page.getByTestId('task-drawer-mode')).toHaveAttribute('data-mode', 'accept');
    await expect(taskRow(page, 'accept-task-T-02')).toContainText('待验收');

    // 填写反馈后提交：T-02 在 Mock 中完成返工（reworkCount/commits +1）并回到待验收
    await page.getByTestId('accept-feedback').fill('分页参数未同步到 URL，请修复后重验');
    await page.getByTestId('submit-acceptance').click();
    await expect(taskDrawer(page)).toBeHidden();
    await expect(appToast(page, 'T-02 已退回返工')).toBeVisible();
    await expect(taskRow(page, 'accept-task-T-02')).toContainText('待验收');
    await expect(page.getByTestId('accept-T-02')).toBeVisible();
    // 尚有任务未通过验收：不应触发“自检与合入待触发”强提醒
    await expect(page.getByTestId('strong-toast')).toHaveCount(0);

    let iteration = await readIteration(page);
    let t02 = iteration.tasks.find((task) => task.taskId === 'T-02');
    expect(t02?.acceptance?.status).toBe('pending');
    expect(t02?.acceptance?.feedback).toBe('分页参数未同步到 URL，请修复后重验');
    expect(t02?.execution?.reworkCount).toBe(1);
    expect(t02?.execution?.commits).toBe(3);

    // 重新打开抽屉能看到上次验收反馈
    await page.getByTestId('accept-T-02').click();
    await expectTaskDrawer(page, 'accept');
    await expect(taskDrawer(page)).toContainText('上次验收反馈：分页参数未同步到 URL，请修复后重验');
    await page.keyboard.press('Escape');
    await expect(taskDrawer(page)).toBeHidden();

    // T-02 / T-03 通过
    for (const taskId of ['T-02', 'T-03']) {
      await submitAcceptance(page, taskId, 'pass');
      await expect(taskRow(page, `accept-task-${taskId}`)).toContainText('已通过');
      await expect(page.getByTestId(`accept-${taskId}`)).toHaveCount(0);
    }
    await expect(page.locator('[data-testid^="accept-task-"]').filter({ hasText: '已通过' })).toHaveCount(3);

    // T-04 的执行状态在夹具中是 reworking：验收抽屉禁用，无法提交 → 夹具限制导致无法全部通过
    await page.getByTestId('accept-T-04').click();
    await expectTaskDrawer(page, 'accept');
    await expect(taskDrawer(page)).toContainText('返工中：已携带反馈回到原 worktree 与原会话');
    await expect(page.getByTestId('submit-acceptance')).toBeDisabled();
    await expect(page.getByTestId('accept-feedback')).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(taskDrawer(page)).toBeHidden();

    iteration = await readIteration(page);
    t02 = iteration.tasks.find((task) => task.taskId === 'T-02');
    expect(t02?.acceptance?.status).toBe('passed');
    expect(iteration.tasks.find((task) => task.taskId === 'T-03')?.acceptance?.status).toBe('passed');
    expect(iteration.tasks.find((task) => task.taskId === 'T-04')?.execution?.status).toBe('reworking');
    // 由于 T-04 卡在返工中，验收阶段仍是 waiting，未进入自检
    expect(iteration.stage).toBe('accept');
    expect(iteration.stages.accept?.status).toBe('waiting');
    expect(iteration.stages['self-check']).toBeUndefined();
    await expect(flowNode(page, 'accept')).toHaveAttribute('data-visual', 'waiting');
    await expect(flowNode(page, 'self-check')).toHaveAttribute('data-visual', 'future');
  });

  test('验收摘要展示验证分支与 git switch 命令', async ({ page }) => {
    await openWorkbench(page, 'accept', 'accept');
    await expect(page.getByTestId('simple-summary')).toContainText('验证分支已更新');
    await expect(page.getByTestId('simple-summary')).toContainText('4 个任务展示，1 个返工中');
    await expect(page.getByTestId('simple-summary')).toContainText('verify/2026-12-28_id_712374811');
    await expect(page.getByTestId('simple-summary')).toContainText('git switch verify/2026-12-28_id_712374811');
    await expect(page.getByTestId('accept-list')).toContainText('验收清单');
    await expect(page.getByTestId('accept-list')).toContainText('不通过必须填写反馈');
  });
});

test.describe('自检与合入（self-check 场景）', () => {
  test('T-03 自检进行中：打开进度抽屉查看 2 轮记录', async ({ page }) => {
    await openWorkbench(page, 'self-check', 'self-check');
    await expectFlowVisuals(page, {
      clarify: 'done',
      design: 'done',
      api: 'done',
      implement: 'done',
      accept: 'done',
      'self-check': 'waiting',
      recovery: 'future',
      submit: 'future',
    });
    await expect(taskRow(page, 'selfcheck-task-T-03')).toContainText('自检中');
    await expect(taskRow(page, 'selfcheck-task-T-03')).toContainText('第 2 轮');
    await expect(page.getByTestId('selfcheck-progress-T-03')).toBeVisible();
    await page.getByTestId('selfcheck-progress-T-03').click();

    await expectTaskDrawer(page, 'self-check-progress');
    const drawer = taskDrawer(page);
    await expect(drawer).toContainText('自检进度');
    await expect(drawer).toContainText('2 / 3 轮');
    await expect(drawer).toContainText('任务级已设置');
    await expect(drawer).toContainText('自检不通过 → Agent 自动修改');
    await expect(drawer).toContainText('发现旧请求回填问题，已在当前 worktree 修复。');
    await expect(drawer).toContainText('规格 A 切到规格 B 时，旧的库存请求晚返回覆盖了当前库存。');
    await expect(drawer).toContainText('正在重新自检：检查竞态修复、验证点与移动端滚动。');
    await expect(drawer).toContainText('状态：自检中');
    await page.keyboard.press('Escape');
    await expect(taskDrawer(page)).toBeHidden();
  });

  test('自检设置抽屉：保存任务级提示词并开始自检 → T-01 通过；再批量开始 → 进入 Mock 回收', async ({ page }) => {
    await openWorkbench(page, 'self-check', 'self-check');
    await page.getByTestId('selfcheck-settings-T-01').click();
    await expectTaskDrawer(page, 'self-check-settings');
    const drawer = taskDrawer(page);
    await expect(drawer).toContainText('任务级自检提示词');
    await expect(drawer).toContainText('继承全局默认');
    await expect(page.getByTestId('selfcheck-prompt')).toHaveValue(/检查需求边界、验证点、组件与类型规范/);

    const prompt = 'E2E 任务级提示词：额外检查路由权限与空态。';
    await page.getByTestId('selfcheck-prompt').fill(prompt);
    await page.getByTestId('save-and-start-selfcheck').click();
    await expect(drawer).toBeHidden();
    await expect(taskRow(page, 'selfcheck-task-T-01')).toContainText('已通过');
    await expect(page.getByTestId('selfcheck-progress-T-01')).toBeVisible();
    await expect(taskRow(page, 'selfcheck-task-T-03')).toContainText('自检中');
    // 单个任务开始自检时 Mock 会推一条强提醒
    await dismissToast(page);

    let iteration = await readIteration(page);
    const t01 = iteration.tasks.find((task) => task.taskId === 'T-01');
    expect(t01?.selfCheck?.prompt).toBe(prompt);
    expect(t01?.selfCheck?.source).toBe('task');
    expect(t01?.selfCheck?.status).toBe('passed');
    expect(iteration.stages['self-check']?.status).toBe('waiting');

    await expect(page.getByTestId('start-all-selfcheck')).toBeEnabled();
    await page.getByTestId('start-all-selfcheck').click();
    await expectFlowVisuals(page, {
      clarify: 'done',
      design: 'done',
      api: 'done',
      implement: 'done',
      accept: 'done',
      'self-check': 'done',
      recovery: 'waiting',
      submit: 'future',
    });
    await expect(page.getByTestId('node-view')).toContainText('全部任务已自检通过并归档');
    await expect(page.getByTestId('start-all-selfcheck')).toBeDisabled();

    iteration = await readIteration(page);
    expect(iteration.stage).toBe('recovery');
    expect(iteration.recovery?.status).toBe('pending');
    expect(iteration.tasks.every((task) => task.selfCheck?.status === 'passed')).toBe(true);
  });

  test('自检场景：仅保存任务级提示词不启动自检；批量开始后可跳过 Mock 回收进入提测', async ({ page }) => {
    await openWorkbench(page, 'self-check', 'self-check');
    await page.getByTestId('selfcheck-settings-T-02').click();
    await expectTaskDrawer(page, 'self-check-settings');
    await page.getByTestId('selfcheck-prompt').fill('E2E：仅保存的任务级提示词');
    await page.getByTestId('save-selfcheck-only').click();
    await expect(taskDrawer(page)).toBeHidden();
    await expect(taskRow(page, 'selfcheck-task-T-02')).toContainText('任务级已设置');
    await expect(taskRow(page, 'selfcheck-task-T-02')).toContainText('未开始');
    await expect(page.getByTestId('start-selfcheck-T-02')).toBeVisible();

    let iteration = await readIteration(page);
    const t02 = iteration.tasks.find((task) => task.taskId === 'T-02');
    expect(t02?.selfCheck?.prompt).toBe('E2E：仅保存的任务级提示词');
    expect(t02?.selfCheck?.status).toBe('not_started');
    expect(iteration.stage).toBe('self-check');

    await page.getByTestId('start-all-selfcheck').click();
    await expectFlowVisuals(page, {
      clarify: 'done',
      design: 'done',
      api: 'done',
      implement: 'done',
      accept: 'done',
      'self-check': 'done',
      recovery: 'waiting',
      submit: 'future',
    });
    await dismissToast(page);

    // 跳过 Mock 回收 → 进入完成提测
    await clickFlowNode(page, 'recovery');
    await expect(page.getByTestId('recovery-approve')).toBeDisabled();
    await page.getByTestId('recovery-skip').click();
    await expect(page.getByTestId('recovery-skipped-banner')).toBeVisible();
    await expect(page.getByTestId('recovery-skip')).toBeDisabled();
    await expect(page.getByTestId('recovery-approve')).toBeDisabled();
    await expectFlowVisuals(page, {
      clarify: 'done',
      design: 'done',
      api: 'done',
      implement: 'done',
      accept: 'done',
      'self-check': 'done',
      recovery: 'skipped',
      submit: 'waiting',
    });
    iteration = await readIteration(page);
    expect(iteration.stage).toBe('submit');
    expect(iteration.recovery?.status).toBe('skipped');

    await clickFlowNode(page, 'submit');
    await expect(page.getByTestId('create-mr')).toBeEnabled();
    await expect(page.getByTestId('node-view')).toContainText('开发主分支已包含全部任务与 Trellis 文件');
  });
});

test.describe('Mock 回收（recovery 场景）', () => {
  test('配置文档弹窗：选择来源、填写定位、提交 → 展示结果并审批进入提测', async ({ page }) => {
    await openWorkbench(page, 'recovery', 'recovery');
    await expectFlowVisuals(page, {
      clarify: 'done',
      design: 'done',
      api: 'done',
      implement: 'done',
      accept: 'done',
      'self-check': 'done',
      recovery: 'waiting',
      submit: 'future',
    });
    await expect(page.getByTestId('recovery-approve')).toBeDisabled();
    await expect(page.getByTestId('recovery-results')).toHaveCount(0);

    await page.getByTestId('recovery-configure-docs').click();
    const dialog = page.getByTestId('recovery-config-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAttribute('role', 'dialog');
    await expect(page.getByTestId('recovery-config-submit')).toBeDisabled();

    // 默认来源与迭代已有来源一致（apifox）；切换到飞书云文档并填写定位
    await expect(page.getByTestId('recovery-source-apifox')).toHaveAttribute('aria-pressed', 'true');
    await page.getByTestId('recovery-source-feishu-doc').click();
    await expect(page.getByTestId('recovery-source-feishu-doc')).toHaveAttribute('aria-pressed', 'true');
    await expect(dialog).toContainText('飞书云文档链接');
    await page.getByTestId('recovery-config-location').fill('https://chapanda.feishu.cn/docx/RealCommodityApiSpec');
    await expect(page.getByTestId('recovery-config-submit')).toBeEnabled();
    await page.getByTestId('recovery-config-submit').click();

    await expect(dialog).toBeHidden();
    const results = page.getByTestId('recovery-results');
    await expect(results).toBeVisible();
    await expect(results).toContainText('已按文档重跑');
    await expect(results).toContainText('packages/panel/src/api/commodity.ts');
    await expect(results).toContainText('packages/panel/src/pages/commodity/ListPage.tsx');
    await expect(appToast(page, '已重跑 API 实现并更新项目代码')).toBeVisible();
    await expect(page.getByTestId('strong-toast')).toContainText('Mock 回收已完成');
    await dismissToast(page);

    let iteration = await readIteration(page);
    expect(iteration.recovery?.status).toBe('done');
    expect(iteration.recovery?.action).toBe('docs');
    await expect(page.getByTestId('recovery-approve')).toBeEnabled();

    await page.getByTestId('recovery-approve').click();
    await expect(page.getByTestId('recovery-approved-banner')).toBeVisible();
    await expect(page.getByTestId('recovery-switch-prefix')).toBeDisabled();
    await expect(page.getByTestId('recovery-configure-docs')).toBeDisabled();
    await expect(page.getByTestId('recovery-skip')).toBeDisabled();
    await expect(page.getByTestId('recovery-approve')).toBeDisabled();
    await expectFlowVisuals(page, {
      clarify: 'done',
      design: 'done',
      api: 'done',
      implement: 'done',
      accept: 'done',
      'self-check': 'done',
      recovery: 'done',
      submit: 'waiting',
    });
    iteration = await readIteration(page);
    expect(iteration.stage).toBe('submit');
    expect(iteration.recovery?.status).toBe('approved');

    await clickFlowNode(page, 'submit');
    await expect(page.getByTestId('create-mr')).toBeEnabled();
    await expect(page.getByTestId('node-view')).toContainText('开发主分支已包含全部任务与 Trellis 文件');
  });

  test('配置文档弹窗可取消（Esc），不改变回收状态', async ({ page }) => {
    await openWorkbench(page, 'recovery', 'recovery');
    await page.getByTestId('recovery-configure-docs').click();
    await expect(page.getByTestId('recovery-config-dialog')).toBeVisible();
    await page.getByTestId('recovery-source-local-md').click();
    await expect(page.getByTestId('recovery-config-dialog')).toContainText('本地 Markdown 路径');
    await page.getByTestId('recovery-config-cancel').click();
    await expect(page.getByTestId('recovery-config-dialog')).toBeHidden();

    const iteration = await readIteration(page);
    expect(iteration.recovery?.status).toBe('pending');
    expect(iteration.stage).toBe('recovery');
    await expect(page.getByTestId('recovery-approve')).toBeDisabled();
    await expect(page.getByTestId('recovery-results')).toHaveCount(0);
  });
});

test.describe('完成提测（submit 场景）', () => {
  test('查看本地日志、创建 MR、展示链接与幂等', async ({ page }) => {
    await openWorkbench(page, 'submit', 'submit');
    await expectFlowVisuals(page, { ...ALL_FLOW_VISUALS, submit: 'waiting' });
    await expect(page.getByTestId('create-mr')).toBeEnabled();
    await expect(page.getByTestId('mr-result')).toHaveCount(0);
    await expect(page.getByTestId('node-view')).toContainText('全部通过');

    // 打开本地日志对话框
    await page.getByTestId('open-submit-log').click();
    const logDialog = page.getByTestId('log-dialog');
    await expect(logDialog).toBeVisible();
    await expect(page.getByTestId('log-content')).toContainText('"storyId": "712374811"');
    await expect(page.getByTestId('log-content')).toContainText('"stageKey": "submit"');
    await page.getByTestId('log-close').click();
    await expect(logDialog).toBeHidden();

    // 创建 MR
    await page.getByTestId('create-mr').click();
    const result = page.getByTestId('mr-result');
    await expect(result).toBeVisible();
    await expect(result).toContainText('Merge Request 已创建');
    await expect(result).toContainText('MR #2481');
    await expect(result).toContainText('feat: 商品筛选与 SKU 弹窗 [712374811]');
    await expect(result).toContainText('feature/712374811-product-filter → qa');
    const openMr = page.getByTestId('open-mr');
    await expect(openMr).toBeVisible();
    await expect(openMr).toHaveAttribute('href', 'https://codeup.aliyun.com/chapanda/panda-claw-web/change/2481');
    await expect(openMr).toHaveAttribute('target', '_blank');
    await expect(page.getByTestId('create-mr')).toBeDisabled();
    await expect(page.getByTestId('create-mr')).toContainText('已创建');
    await expect(flowNode(page, 'submit')).toHaveAttribute('data-visual', 'done');
    await expect(page.getByTestId('node-view')).toContainText('已提测');
    await expect(appToast(page, 'MR 已创建')).toBeVisible();
    await expect(page.getByTestId('strong-toast')).toContainText('已提测');
    await dismissToast(page);

    // 创建后按钮禁用（已创建）且结果面板只有一个 MR；重复点击不会再次提交
    const created = await readIteration(page);
    expect(created.status).toBe('completed');
    expect(created.submit?.status).toBe('created');
    expect(created.submit?.mr?.number).toBe(2481);
    await expect(page.getByTestId('mr-result')).toHaveCount(1);
    await expect(page.getByTestId('open-mr')).toHaveAttribute(
      'href',
      'https://codeup.aliyun.com/chapanda/panda-claw-web/change/2481',
    );
    // 关闭强提醒后按钮仍保持禁用（已创建）
    await expect(page.getByTestId('create-mr')).toBeDisabled();
    await expect(page.getByTestId('mr-result')).toHaveCount(1);
  });

  test('快速双击创建 MR：只创建一个 MR，不出现失败提示，重复调用幂等', async ({ page }) => {
    await openWorkbench(page, 'submit', 'submit');
    const button = page.getByTestId('create-mr');
    await button.scrollIntoViewIfNeeded();
    await expect(button).toBeEnabled();

    // 同一事件循环内连续两次点击：第二次发生在按钮禁用重渲染之前，验证 Mock 的幂等分支
    await page.evaluate(() => {
      const trigger = document.querySelector<HTMLButtonElement>('[data-testid="create-mr"]');
      trigger?.click();
      trigger?.click();
    });

    await expect(page.getByTestId('mr-result')).toHaveCount(1);
    await expect(page.getByTestId('mr-result')).toContainText('MR #2481');
    await expect(page.getByTestId('open-mr')).toHaveAttribute(
      'href',
      'https://codeup.aliyun.com/chapanda/panda-claw-web/change/2481',
    );
    await expect(button).toBeDisabled();
    await expect(appToast(page, 'MR 已创建')).toBeVisible();
    // 不出现“创建 MR / PR 失败”的错误 toast
    await expect(page.locator('[data-glass-toast]').filter({ hasText: '创建 MR / PR 失败' })).toHaveCount(0);
    await expect(page.getByTestId('strong-toast')).toHaveCount(1);
    await expect(page.getByTestId('strong-toast')).toContainText('已提测');
    await dismissToast(page);

    // 直接重复调用 Mock API 同样复用同一 MR，不重复创建
    const again = await page.evaluate(() => {
      const api = (
        window as unknown as {
          __storyPilotApi: {
            createMr: (id: string) => Promise<{ submit?: { mr?: { number?: number }; status?: string } }>;
          };
        }
      ).__storyPilotApi;
      return api.createMr('it-712374811');
    });
    expect(again.submit?.mr?.number).toBe(2481);
    expect(again.submit?.status).toBe('created');
    await expect(page.getByTestId('mr-result')).toHaveCount(1);
    await expect(page.locator('[data-glass-toast]').filter({ hasText: '创建 MR / PR 失败' })).toHaveCount(0);
  });
});
