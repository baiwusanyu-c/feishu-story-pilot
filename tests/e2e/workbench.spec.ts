import { expect, test, type Page } from '@playwright/test';
import {
  appToast,
  chooseRadio,
  clickFlowNode,
  closeTaskDrawerWithEsc,
  dismissToast,
  expectFlowVisuals,
  expectNodeView,
  expectTaskDrawer,
  FLOW_NODES,
  flowNode,
  openTaskDetail,
  openWorkbench,
  readIteration,
  taskDrawer,
  taskRow,
  type DemoScenario,
  type FlowNodeKey,
} from './helpers';

type Visuals = Record<FlowNodeKey, string>;

interface ScenarioCase {
  scenario: DemoScenario;
  node: FlowNodeKey;
  visuals: Visuals;
  keyCheck: (page: Page) => Promise<void>;
}

const SCENARIOS: ScenarioCase[] = [
  {
    scenario: 'design',
    node: 'design',
    visuals: {
      clarify: 'done',
      design: 'waiting',
      api: 'running',
      implement: 'future',
      accept: 'future',
      'self-check': 'future',
      recovery: 'future',
      submit: 'future',
    },
    keyCheck: async (page) => {
      await expect(page.getByTestId('simple-summary')).toContainText('在 Artideck 中查看并标注');
      await expect(page.getByTestId('design-panel')).toContainText('Artideck 设计稿');
      await expect(page.getByTestId('design-panel')).toContainText('3 个页面');
      await expect(page.getByTestId('design-panel')).toContainText('版本 v3');
      await expect(page.getByTestId('approve-design')).toHaveText(/审批通过页面设计（3）/);
      await expect(page.getByTestId('open-artideck')).toHaveAttribute(
        'href',
        'https://artideck.dev/a/H4RXccHd0dg5i3bev4XPq',
      );
      await expect(page.getByTestId('design-feedback')).toBeEnabled();
    },
  },
  {
    scenario: 'api',
    node: 'api',
    visuals: {
      clarify: 'done',
      design: 'running',
      api: 'waiting',
      implement: 'future',
      accept: 'future',
      'self-check': 'future',
      recovery: 'future',
      submit: 'future',
    },
    keyCheck: async (page) => {
      await expect(page.getByTestId('simple-summary')).toContainText('已生成 3 个文件，2 个问题待补充');
      await expect(page.getByTestId('simple-summary')).toContainText('来源：Apifox · 商品中心');
      await expect(page.getByTestId('simple-summary')).toContainText('Mock · /mock/');
      await expect(page.getByTestId('api-questions')).toContainText('2 个未决');
      await expect(page.getByTestId('api-questions')).toContainText('STOCK_SHORTAGE');
      await expect(page.getByTestId('api-questions')).toContainText('skuList');
      await expect(page.getByTestId('api-files')).toContainText('packages/panel/src/api/commodity.ts');
      await expect(page.getByTestId('api-files')).toContainText('已阻塞');
      await expect(page.getByTestId('api-feedback')).toBeEnabled();
    },
  },
  {
    scenario: 'parallel',
    node: 'design',
    visuals: {
      clarify: 'done',
      design: 'waiting',
      api: 'running',
      implement: 'future',
      accept: 'future',
      'self-check': 'future',
      recovery: 'future',
      submit: 'future',
    },
    keyCheck: async (page) => {
      await expect(page.getByTestId('design-panel')).toBeVisible();
      await expect(page.getByTestId('approve-design')).toHaveText(/审批通过页面设计（3）/);
      // 并行中的 API 节点：运行中视图
      await page.getByTestId('flow-board').locator('[data-node="api"]').click();
      await expect(page.getByTestId('node-view')).toHaveAttribute('data-node', 'api');
      await expect(page.getByTestId('simple-summary')).toContainText('API 实现运行中');
      await expect(page.getByTestId('api-files')).toContainText('运行中');
      await expect(page.getByTestId('api-files')).toContainText('packages/panel/src/api/commodity.ts');
      await expect(page.getByTestId('api-questions')).toHaveCount(0);
    },
  },
  {
    scenario: 'implement',
    node: 'implement',
    visuals: {
      clarify: 'done',
      design: 'done',
      api: 'done',
      implement: 'running',
      accept: 'future',
      'self-check': 'future',
      recovery: 'future',
      submit: 'future',
    },
    keyCheck: async (page) => {
      await expect(page.getByTestId('simple-summary')).toContainText('4 个任务展示，2 个正在实现');
      await expect(page.getByTestId('implement-task-T-01')).toContainText('已完成');
      await expect(page.getByTestId('implement-task-T-02')).toContainText('实现中');
      await expect(page.getByTestId('implement-task-T-03')).toContainText('未开始');
      await expect(page.getByTestId('implement-task-T-04')).toContainText('实现中');
      await expect(page.getByTestId('start-implementation')).toHaveCount(0);

      // 任务抽屉：执行上下文与运行记录
      await page.getByTestId('implement-detail-T-02').click();
      await expectTaskDrawer(page, 'implement');
      const drawer = taskDrawer(page);
      await expect(drawer).toContainText('执行上下文');
      await expect(drawer).toContainText('story/712374811/task-02');
      await expect(drawer).toContainText('#s-04 · 已复用 0 次');
      await expect(drawer).toContainText('运行记录');
      await expect(drawer).toContainText('最终提示词快照');
      await drawer.getByRole('button', { name: '查看会话' }).click();
      await expect(page.getByTestId('info-dialog')).toBeVisible();
      await expect(page.getByTestId('info-dialog')).toContainText('sessionId：s-04');
      await page.getByTestId('info-close').click();
      await expect(page.getByTestId('info-dialog')).toBeHidden();
      await closeTaskDrawerWithEsc(page);
      await expect(page.getByTestId('node-view')).toHaveAttribute('data-node', 'implement');
    },
  },
  {
    scenario: 'accept',
    node: 'accept',
    visuals: {
      clarify: 'done',
      design: 'done',
      api: 'done',
      implement: 'done',
      accept: 'waiting',
      'self-check': 'future',
      recovery: 'future',
      submit: 'future',
    },
    keyCheck: async (page) => {
      await expect(page.getByTestId('simple-summary')).toContainText('4 个任务展示，1 个返工中');
      await expect(page.getByTestId('simple-summary')).toContainText('verify/2026-12-28_id_712374811');
      await expect(page.getByTestId('accept-task-T-01')).toContainText('已通过');
      await expect(page.getByTestId('accept-task-T-02')).toContainText('待验收');
      await expect(page.getByTestId('accept-task-T-03')).toContainText('待验收');
      await expect(page.getByTestId('accept-task-T-04')).toContainText('返工中');
      await expect(page.getByTestId('accept-task-T-04')).toContainText('已填写反馈：分页类型应复用 PageResult');
      await expect(page.getByTestId('accept-T-02')).toBeVisible();
      await expect(page.getByTestId('accept-T-01')).toHaveCount(0);
      await expect(page.getByTestId('copy-switch-command')).toBeVisible();
    },
  },
  {
    scenario: 'self-check',
    node: 'self-check',
    visuals: {
      clarify: 'done',
      design: 'done',
      api: 'done',
      implement: 'done',
      accept: 'done',
      'self-check': 'waiting',
      recovery: 'future',
      submit: 'future',
    },
    keyCheck: async (page) => {
      await expect(page.getByTestId('selfcheck-list')).toContainText('任务自检');
      await expect(page.getByTestId('selfcheck-task-T-03')).toContainText('自检中');
      await expect(page.getByTestId('selfcheck-task-T-03')).toContainText('第 2 轮');
      await expect(page.getByTestId('selfcheck-task-T-03')).toContainText('任务级已设置');
      await expect(page.getByTestId('selfcheck-task-T-01')).toContainText('未开始');
      await expect(page.getByTestId('selfcheck-task-T-02')).toContainText('未开始');
      await expect(page.getByTestId('selfcheck-progress-T-03')).toBeVisible();
      await expect(page.getByTestId('start-selfcheck-T-01')).toBeVisible();
      await expect(page.getByTestId('start-all-selfcheck')).toBeEnabled();
    },
  },
  {
    scenario: 'recovery',
    node: 'recovery',
    visuals: {
      clarify: 'done',
      design: 'done',
      api: 'done',
      implement: 'done',
      accept: 'done',
      'self-check': 'done',
      recovery: 'waiting',
      submit: 'future',
    },
    keyCheck: async (page) => {
      await expect(page.getByTestId('recovery-card-prefix')).toContainText('直接把前缀改为真实前缀');
      await expect(page.getByTestId('recovery-card-docs')).toContainText('提供真实 API 文档');
      await expect(page.getByTestId('recovery-switch-prefix')).toBeEnabled();
      await expect(page.getByTestId('recovery-configure-docs')).toBeEnabled();
      await expect(page.getByTestId('recovery-skip')).toBeEnabled();
      await expect(page.getByTestId('recovery-approve')).toBeDisabled();
      await expect(page.getByTestId('node-view')).toContainText('尚未执行任何回收场景');
      await expect(page.getByTestId('recovery-results')).toHaveCount(0);
    },
  },
  {
    scenario: 'submit',
    node: 'submit',
    visuals: {
      clarify: 'done',
      design: 'done',
      api: 'done',
      implement: 'done',
      accept: 'done',
      'self-check': 'done',
      recovery: 'done',
      submit: 'waiting',
    },
    keyCheck: async (page) => {
      await expect(page.getByTestId('node-view')).toContainText('开发主分支已包含全部任务与 Trellis 文件');
      await expect(page.getByTestId('node-view')).toContainText('全部通过');
      await expect(page.getByTestId('create-mr')).toBeEnabled();
      await expect(page.getByTestId('mr-result')).toHaveCount(0);
      await expect(page.getByTestId('open-submit-log')).toBeVisible();
      await expect(page.getByTestId('node-view')).toContainText('feat: 商品筛选与 SKU 弹窗 [712374811]');
    },
  },
];

test.describe('工作台：各场景的 8 个流程节点', () => {
  for (const scenarioCase of SCENARIOS) {
    test(`${scenarioCase.scenario} 场景：流程状态与节点视图`, async ({ page }) => {
      await openWorkbench(page, scenarioCase.scenario, scenarioCase.node);
      await expect(page.getByTestId('flow-board')).toBeVisible();

      // 8 个节点的状态
      await expectFlowVisuals(page, scenarioCase.visuals);
      await expectNodeView(page, scenarioCase.node, scenarioCase.visuals[scenarioCase.node]);
      await scenarioCase.keyCheck(page);

      // 点击每个节点都能切换视图，且视图的视觉状态与流程节点一致
      for (const node of FLOW_NODES) {
        await clickFlowNode(page, node);
        await expectNodeView(page, node, scenarioCase.visuals[node]);
        if (scenarioCase.visuals[node] === 'future') {
          await expect(page.getByTestId('node-view')).toContainText('尚未到达');
          await expect(page.getByTestId('node-view')).toContainText('点击流程图只会切换视图，不会改变流程状态');
          if (node !== scenarioCase.node) {
            await expect(page.getByTestId('back-to-current-stage')).toBeVisible();
          }
        }
      }

      // 切换节点不会改变任何流程状态
      await expectFlowVisuals(page, scenarioCase.visuals);
    });
  }

  test('各场景的流程节点都带可访问名称', async ({ page }) => {
    await openWorkbench(page, 'clarify', 'clarify');
    const expectedLabels: Record<FlowNodeKey, RegExp> = {
      clarify: /需求澄清/,
      design: /页面设计/,
      api: /API 实现/,
      implement: /需求实现/,
      accept: /实现验收/,
      'self-check': /自检与合入/,
      recovery: /Mock 回收/,
      submit: /完成提测/,
    };
    for (const node of FLOW_NODES) {
      const button = flowNode(page, node);
      await expect(button).toHaveRole('button');
      await expect(button).toHaveAttribute('aria-label', expectedLabels[node]);
    }
  });
});

test.describe('需求澄清（clarify）交互', () => {
  test('尚未到达的节点只展示说明，可一键回到当前阶段', async ({ page }) => {
    await openWorkbench(page, 'clarify', 'clarify');
    await clickFlowNode(page, 'submit');
    await expectNodeView(page, 'submit', 'future');
    await expect(page.getByTestId('node-view')).toContainText('尚未到达');
    await expect(page.getByTestId('node-view')).toContainText('当前阶段是「需求澄清」');
    await expect(page.getByTestId('create-mr')).toHaveCount(0);
    // 只是切换视图，流程仍处于 clarify waiting
    await expect(flowNode(page, 'clarify')).toHaveAttribute('data-visual', 'waiting');

    await page.getByTestId('back-to-current-stage').click();
    await expectNodeView(page, 'clarify', 'waiting');
    await expect(page.getByTestId('task-list')).toBeVisible();
    await expect(page.getByTestId('approve-all-tasks')).toBeEnabled();
  });

  test('任务详情抽屉：查看 T-02 只读详情，Esc 关闭且焦点回到打开按钮', async ({ page }) => {
    await openWorkbench(page, 'clarify', 'clarify');
    const row = taskRow(page, 'clarify-task-T-02');
    const openButton = row.locator('button.task-title');
    await openButton.click();

    await expectTaskDrawer(page, 'detail');
    await expect(taskDrawer(page)).toContainText('商品列表筛选与分页');
    await expect(taskDrawer(page)).toContainText('任务摘要');
    await expect(taskDrawer(page)).toContainText('v2');
    await expect(taskDrawer(page)).toContainText('筛选条件同步到 URL，刷新后可恢复');
    await expect(taskDrawer(page)).toContainText('基础提示词');
    await expect(page.getByTestId('drawer-edit-task')).toBeVisible();
    await expect(page.getByTestId('drawer-approve-task')).toBeVisible();
    await expect(page.getByTestId('drawer-reject-task')).toBeVisible();

    await closeTaskDrawerWithEsc(page);
    await expect(openButton).toBeFocused();
  });

  test('审批抽屉通过 T-02：任务锁定，待审批数减一', async ({ page }) => {
    await openWorkbench(page, 'clarify', 'clarify');
    await page.getByTestId('approve-T-02').click();
    await expectTaskDrawer(page, 'approve');
    await expect(page.getByTestId('approve-feedback')).toBeVisible();
    await expect(page.getByRole('radio', { name: '通过并锁定', exact: true })).toBeChecked();

    await page.getByTestId('submit-approval').click();
    await expect(taskDrawer(page)).toBeHidden();

    const row = taskRow(page, 'clarify-task-T-02');
    await expect(row).toContainText('已通过');
    await expect(row).not.toContainText('待审批');
    await expect(page.getByTestId('approve-T-02')).toHaveCount(0);
    await expect(page.getByTestId('unlock-T-02')).toBeVisible();
    await expect(page.getByTestId('approve-T-03')).toBeVisible();
    await expect(page.getByTestId('node-view')).toContainText('4 个任务展示，1 个待你审批');
    await expect(appToast(page, 'T-02 已通过并锁定')).toBeVisible();
    await expect(flowNode(page, 'clarify')).toHaveAttribute('data-visual', 'waiting');
    await expect(flowNode(page, 'design')).toHaveAttribute('data-visual', 'future');
  });

  test('退回抽屉：空反馈阻止提交，填写反馈后退回任务', async ({ page }) => {
    await openWorkbench(page, 'clarify', 'clarify');
    await page.getByTestId('approve-T-03').click();
    await expectTaskDrawer(page, 'approve');

    await chooseRadio(page, '审批结果', '退回修改');
    await page.getByTestId('submit-approval').click();
    await expect(taskDrawer(page).getByRole('alert')).toContainText('退回修改时必须填写修改意见');
    await expect(taskDrawer(page)).toBeVisible();
    await expect(page.getByTestId('task-drawer-mode')).toHaveAttribute('data-mode', 'approve');
    await expect(taskRow(page, 'clarify-task-T-03')).toContainText('待审批');

    await page.getByTestId('approve-feedback').fill('范围需要补充库存不足时的兜底');
    await page.getByTestId('submit-approval').click();
    await expect(taskDrawer(page)).toBeHidden();

    const row = taskRow(page, 'clarify-task-T-03');
    await expect(row).toContainText('已退回');
    await expect(page.getByTestId('rework-clarify')).toBeVisible();
    await expect(page.getByTestId('approve-all-tasks')).toBeDisabled();
    await expect(page.getByTestId('node-view')).toContainText('1 个任务已退回修改');

    // 退回意见可在详情抽屉看到
    await openTaskDetail(page, 'clarify-task-T-03');
    await expect(taskDrawer(page)).toContainText('退回意见：范围需要补充库存不足时的兜底');
    await expect(page.getByTestId('drawer-approve-task')).toHaveCount(0);
    await closeTaskDrawerWithEsc(page);
  });

  test('编辑任务：校验标题必填，保存标题/工时/验证点后回到待审批且版本 +1', async ({ page }) => {
    await openWorkbench(page, 'clarify', 'clarify');
    await page.getByTestId('edit-T-02').click();
    await expectTaskDrawer(page, 'edit');
    const drawer = taskDrawer(page);
    await expect(page.getByTestId('edit-task-title')).toHaveValue('商品列表筛选与分页');
    await expect(page.getByTestId('edit-task-hours')).toHaveValue('2.5');

    // 标题为空被拦截，抽屉不关闭
    await page.getByTestId('edit-task-title').fill('');
    await page.getByTestId('save-task-edit').click();
    await expect(drawer.getByRole('alert')).toContainText('任务标题不能为空');
    await expect(drawer).toBeVisible();

    const newTitle = '商品列表筛选、分页与 URL 同步';
    const newPoints =
      '筛选条件同步到 URL，刷新后可恢复\n切换分页不清空筛选\n无数据与请求失败显示不同空态\n空态文案可配置';
    await page.getByTestId('edit-task-title').fill(newTitle);
    await page.getByTestId('edit-task-hours').fill('3.5');
    await page.getByTestId('edit-task-points').fill(newPoints);
    await page.getByTestId('save-task-edit').click();
    await expect(drawer).toBeHidden();

    const row = taskRow(page, 'clarify-task-T-02');
    await expect(row).toContainText(newTitle);
    await expect(row).toContainText('3.5h');
    await expect(row).toContainText('待审批');
    await expect(page.getByTestId('approve-T-02')).toBeVisible();
    await expect(appToast(page, '已保存 T-02')).toBeVisible();

    // 详情抽屉显示版本 v3 与新验证点
    await openTaskDetail(page, 'clarify-task-T-02');
    await expect(taskDrawer(page)).toContainText('v3');
    await expect(taskDrawer(page)).toContainText('空态文案可配置');
    await expect(taskDrawer(page)).toContainText('4 条');
    await closeTaskDrawerWithEsc(page);

    const iteration = await readIteration(page);
    const task = iteration.tasks.find((item) => item.taskId === 'T-02');
    expect(task?.version).toBe(3);
    expect(task?.approval).toBe('pending');
    expect(task?.title).toBe(newTitle);
  });

  test('解锁已通过任务 T-01：回到待审批并可重新编辑', async ({ page }) => {
    await openWorkbench(page, 'clarify', 'clarify');
    await expect(taskRow(page, 'clarify-task-T-01')).toContainText('已通过');
    await expect(page.getByTestId('unlock-T-01')).toBeVisible();

    await page.getByTestId('unlock-T-01').click();
    const row = taskRow(page, 'clarify-task-T-01');
    await expect(row).toContainText('待审批');
    await expect(row).toContainText('已解锁');
    await expect(page.getByTestId('unlock-T-01')).toHaveCount(0);
    await expect(page.getByTestId('edit-T-01')).toBeVisible();
    await expect(page.getByTestId('approve-T-01')).toBeVisible();
    await expect(page.getByTestId('node-view')).toContainText('4 个任务展示，3 个待你审批');

    await page.getByTestId('approve-T-01').click();
    await expectTaskDrawer(page, 'approve');
    await page.getByTestId('submit-approval').click();
    await expect(taskDrawer(page)).toBeHidden();
    await expect(taskRow(page, 'clarify-task-T-01')).toContainText('已通过');
    await expect(page.getByTestId('unlock-T-01')).toHaveCount(0);
    await expect(page.getByTestId('edit-T-01')).toBeVisible();
    await expect(flowNode(page, 'clarify')).toHaveAttribute('data-visual', 'waiting');
  });

  test('审批全部 → 设计阶段：提交修改说明使版本递增，再审批全部设计；API 回答后汇合到验收', async ({ page }) => {
    await openWorkbench(page, 'clarify', 'clarify');

    // 先逐条通过 T-02，再用“通过全部待审批任务”通过 T-03
    await page.getByTestId('approve-T-02').click();
    await expectTaskDrawer(page, 'approve');
    await page.getByTestId('submit-approval').click();
    await expect(taskDrawer(page)).toBeHidden();
    await expect(taskRow(page, 'clarify-task-T-02')).toContainText('已通过');
    await expect(page.getByTestId('approve-all-tasks')).toBeEnabled();

    await page.getByTestId('approve-all-tasks').click();
    await expect(appToast(page, '清单已全部通过并冻结')).toBeVisible();
    await expectFlowVisuals(page, { clarify: 'done', design: 'waiting', api: 'waiting' });
    await expect(page.getByTestId('node-view')).toContainText('4 个任务已全部通过并冻结');
    await expect(page.getByTestId('approve-all-tasks')).toHaveCount(0);

    // 设计阶段：查看设计稿 → 提交修改说明 → 版本 v1 → v2
    await clickFlowNode(page, 'design');
    const panel = page.getByTestId('design-panel');
    await expect(panel).toContainText('版本 v1');
    await expect(panel).toContainText('设计任务：T-01 / T-02 / T-03');
    await expect(panel).toContainText('3 个页面');
    await expect(panel).toContainText('审批通过页面设计（3）');

    await page.getByTestId('design-feedback').fill('筛选区太重，只保留关键字与状态筛选');
    await page.getByTestId('submit-design-feedback').click();
    await expect(panel).toContainText('版本 v2');
    await expect(panel).toContainText('审批通过页面设计（3）');
    await expect(page.getByTestId('design-feedback')).toHaveValue('');
    await expect(appToast(page, '已提交给 Agent 修改')).toBeVisible();

    let iteration = await readIteration(page);
    expect(iteration.stages.design?.round).toBe(2);
    expect(iteration.stages.design?.designs?.map((design) => design.version)).toEqual([2, 2, 2]);

    // 审批全部设计：设计通过，但 API 仍有 2 个未决问题 → 不会自动汇合
    await page.getByTestId('approve-design').click();
    await expect(flowNode(page, 'design')).toHaveAttribute('data-visual', 'done');
    await expect(flowNode(page, 'api')).toHaveAttribute('data-visual', 'waiting');
    await expect(page.getByTestId('simple-summary')).toContainText('页面设计已全部通过并冻结');
    await expect(panel).toContainText('页面设计已通过');
    await expect(page.getByTestId('approve-design')).toHaveCount(0);
    await expect(page.getByTestId('design-feedback')).toBeDisabled();
    await expect(flowNode(page, 'implement')).toHaveAttribute('data-visual', 'future');

    // API 阶段：回答两个未决问题 → API 通过 → 汇合到需求实现/验收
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
    await expect(page.getByTestId('api-questions')).toHaveCount(0);
    await expect(page.getByTestId('api-files')).toContainText('证据门禁通过');
    await expect(page.getByTestId('simple-summary')).toContainText('已生成 12 个接口与统一函数');

    iteration = await readIteration(page);
    expect(iteration.stage).toBe('accept');
    expect(iteration.stages.api?.status).toBe('passed');
    expect(iteration.tasks.every((task) => task.execution?.status === 'implemented')).toBe(true);

    await clickFlowNode(page, 'accept');
    await expect(page.getByTestId('accept-list')).toBeVisible();
    await expect(page.locator('[data-testid^="accept-task-"]')).toHaveCount(4);
    await expect(page.getByTestId('accept-T-01')).toBeVisible();
    await expect(page.getByTestId('copy-switch-command')).toBeVisible();
    await expect(page.getByTestId('simple-summary')).toContainText('verify/');
    await dismissToast(page);
  });
});

test.describe('API 实现（api 场景）交互', () => {
  test('未回答问题提交会被拒绝；回答后 API 通过；修改说明可提交并更新文件轮次', async ({ page }) => {
    await openWorkbench(page, 'api', 'api');
    await expectFlowVisuals(page, { clarify: 'done', design: 'running', api: 'waiting' });

    // 未填写任何回答：提交失败，阶段不变
    await page.getByTestId('submit-api-answers').click();
    await expect(appToast(page, '提交 API 问题答案失败')).toBeVisible();
    await expect(page.getByTestId('api-questions')).toBeVisible();
    await expect(flowNode(page, 'api')).toHaveAttribute('data-visual', 'waiting');

    // 修改说明为空时按钮禁用
    await expect(page.getByTestId('submit-api-feedback')).toBeDisabled();
    await page.getByTestId('api-feedback').fill('分页类型应该复用 PageResult');
    await expect(page.getByTestId('submit-api-feedback')).toBeEnabled();
    await page.getByTestId('api-feedback').fill('');

    // 回答两个问题
    await page.getByTestId('api-answer-q-1').fill('STOCK_SHORTAGE');
    await page.getByTestId('api-answer-q-2').fill('统一改为 skus');
    await page.getByTestId('submit-api-answers').click();

    await expect(page.getByTestId('api-questions')).toHaveCount(0);
    await expect(flowNode(page, 'api')).toHaveAttribute('data-visual', 'done');
    await expect(page.getByTestId('api-files')).toContainText('证据门禁通过');
    await expect(page.getByTestId('simple-summary')).toContainText('已生成 12 个接口与统一函数');
    await expect(appToast(page, '已补充 API 问题答案')).toBeVisible();

    // 夹具中 design 阶段为 running 且没有设计稿，无法继续汇合；仅验证状态保持
    await expect(flowNode(page, 'design')).toHaveAttribute('data-visual', 'running');
    await expect(page.getByTestId('node-view')).toHaveAttribute('data-node', 'api');
    await clickFlowNode(page, 'design');
    await expect(page.getByTestId('design-panel')).toBeVisible();
    await expect(page.getByTestId('approve-design')).toBeDisabled();
    await expect(page.getByTestId('design-panel')).toContainText('Artideck 链接待生成');
    await clickFlowNode(page, 'api');

    // API 通过后（stage 仍为 api）可提交修改说明：说明被消费，文件内容标记第 2 轮
    await page.getByTestId('api-feedback').fill('分页类型应该复用 PageResult');
    await expect(page.getByTestId('submit-api-feedback')).toBeEnabled();
    await page.getByTestId('submit-api-feedback').click();
    await expect(appToast(page, '已提交给 Agent 修改')).toBeVisible();
    await expect(page.getByTestId('api-feedback')).toHaveValue('');

    const iteration = await readIteration(page);
    expect(iteration.stages.api?.status).toBe('passed');
    expect(iteration.stages.api?.round).toBe(3);
    expect(iteration.stages.api?.questions?.every((question) => question.status === 'answered')).toBe(true);

    await page.getByTestId('api-files').getByRole('button', { name: '查看' }).first().click();
    await expect(page.getByTestId('info-dialog')).toBeVisible();
    // 回答未决问题使 API round=2，再提交修改说明使 round=3，文件内容标记第 3 轮
    await expect(page.getByTestId('info-content')).toContainText('按第 3 轮修改说明更新');
    await page.getByTestId('info-close').click();
    await expect(page.getByTestId('info-dialog')).toBeHidden();
  });

  test('并行（parallel）场景：API 运行中提交修改说明 → API 通过 → 审批全部设计后汇合到验收', async ({ page }) => {
    await openWorkbench(page, 'parallel', 'design');
    await expectFlowVisuals(page, { clarify: 'done', design: 'waiting', api: 'running' });

    await clickFlowNode(page, 'api');
    await expect(page.getByTestId('simple-summary')).toContainText('API 实现运行中');
    await page.getByTestId('api-feedback').fill('统一复用 PageResult 分页类型');
    await page.getByTestId('submit-api-feedback').click();

    await expect(flowNode(page, 'api')).toHaveAttribute('data-visual', 'done');
    await expect(page.getByTestId('api-files')).toContainText('证据门禁通过');
    // 设计尚未通过，不会汇合
    await expect(flowNode(page, 'design')).toHaveAttribute('data-visual', 'waiting');
    await expect(flowNode(page, 'implement')).toHaveAttribute('data-visual', 'future');

    await clickFlowNode(page, 'design');
    await page.getByTestId('approve-design').click();
    await expect(flowNode(page, 'design')).toHaveAttribute('data-visual', 'done');
    await expect(flowNode(page, 'api')).toHaveAttribute('data-visual', 'done');
    await expect(flowNode(page, 'implement')).toHaveAttribute('data-visual', 'done');
    await expect(flowNode(page, 'accept')).toHaveAttribute('data-visual', 'waiting');

    const iteration = await readIteration(page);
    expect(iteration.stage).toBe('accept');
    expect(iteration.tasks.every((task) => task.acceptance?.status === 'pending')).toBe(true);
  });
});
