import { expect, test } from '@playwright/test';
import {
  appToast,
  expectNodeView,
  flowNode,
  goto,
  openProject,
  openProjects,
  openWorkbench,
  PROJECT_ID,
  tabUntilFocused,
} from './helpers';

test.describe('项目列表与项目详情', () => {
  test('clarify 场景：展示 3 条待办与两张项目卡片', async ({ page }) => {
    await openProjects(page, 'clarify');

    await expect(page.getByRole('heading', { level: 1, name: '需求领航员' })).toBeVisible();
    await expect(page.getByTestId('open-settings')).toBeVisible();
    await expect(page.getByTestId('home-pending-metric')).toBeVisible();
    await expect(page.getByTestId('add-project-button')).toHaveCSS('color', 'rgb(255, 255, 255)');
    await expect(page.getByTestId('app-project-count')).toHaveText('2');

    // 待我处理：需求澄清待审批 / 实现验收已就绪 / Mock 回收待确认
    const todos = page.locator('[data-testid^="todo-"]');
    await expect(todos).toHaveCount(3);
    await expect(page.getByTestId('todo-it-712374811')).toContainText('需求澄清待审批 · #712374811');
    await expect(page.getByTestId('todo-it-712374811')).toContainText('2 项待审批');
    await expect(page.getByTestId('todo-it-712374788')).toContainText('实现验收已就绪 · #712374788');
    await expect(page.getByTestId('todo-it-712374801')).toContainText('Mock 回收待确认 · #712374801');

    // 项目卡片
    await expect(page.getByTestId('project-grid').locator('[data-testid^="project-card-"]')).toHaveCount(2);
    const panda = page.getByTestId('project-card-p-panda');
    await expect(panda).toContainText('panda-claw-web');
    await expect(panda).toContainText('D:\\chapanda-project\\panda-claw-web');
    await expect(panda).toContainText('有活跃迭代');
    await expect(panda).toContainText('Trellis 0.6.17');
    const data = page.getByTestId('project-card-p-data');
    await expect(data).toContainText('data-panel-front');
    await expect(data).toContainText('空闲');
    await expect(data.getByTestId('new-iteration-p-data')).toBeVisible();
    await expect(page.getByTestId('open-workbench-p-panda')).toBeVisible();

    await page.getByTestId('open-settings').click();
    await expect(page).toHaveURL(/#\/settings/);
    await expect(page.getByRole('heading', { level: 1, name: '连接器与凭证' })).toBeVisible();
  });

  test('empty 场景：展示空项目列表与空待办提示', async ({ page }) => {
    await openProjects(page, 'empty');

    await expect(page.getByTestId('app-project-count')).toHaveText('0');
    await expect(page.getByTestId('project-grid')).toHaveCount(0);
    await expect(page.getByRole('status').filter({ hasText: '还没有本地项目' })).toBeVisible();
    await expect(page.getByTestId('pending-panel')).toContainText('当前没有等待你处理的事项');
    await expect(page.locator('[data-testid^="todo-"]')).toHaveCount(0);
    await expect(page.getByTestId('add-project-button')).toBeVisible();
  });

  test('项目卡片整卡可点击进入详情，卡片内按钮保持各自动作', async ({ page }) => {
    await openProjects(page, 'clarify');
    const card = page.getByTestId('project-card-p-data');
    await expect(card).toHaveCSS('cursor', 'pointer');
    await card.click({ position: { x: 18, y: 18 } });
    await expect(page).toHaveURL(/#\/projects\/p-data$/);
    await expect(page.getByTestId('page-header')).toContainText('data-panel-front');
    await expect(page.getByTestId('project-settings-card')).toBeVisible();

    // 胶囊 home 返回项目列表
    await page.getByRole('link', { name: '需求领航员' }).click();
    await expect(page).toHaveURL(/#\/projects$/);

    // 新建迭代按钮不会冒泡成整卡跳转，仍直接进入向导
    await page.getByTestId('new-iteration-p-data').click();
    await expect(page).toHaveURL(/#\/projects\/p-data\/wizard/);
  });

  test('添加项目：非法路径报错，合法路径探测后关联并进入项目详情', async ({ page }) => {
    await openProjects(page, 'clarify');

    await page.getByTestId('add-project-button').click();
    const dialog = page.getByTestId('add-project-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAttribute('role', 'dialog');
    await expect(page.getByTestId('add-project-submit')).toBeDisabled();

    // 不存在的仓库：探测报错，不能提交
    await page.getByTestId('add-project-path').fill('D:\\chapanda-project\\missing-repo');
    await page.getByTestId('add-project-probe').click();
    await expect(page.getByTestId('add-project-error')).toContainText('不是 Git 仓库');
    await expect(page.getByTestId('add-project-probe-result')).toHaveCount(0);
    await expect(page.getByTestId('add-project-submit')).toBeDisabled();

    // 合法的新路径：探测结果展示仓库信息，提交后进入项目详情
    const path = 'D:\\chapanda-project\\new-project';
    await page.getByTestId('add-project-path').fill(path);
    await page.getByTestId('add-project-probe').click();
    const probe = page.getByTestId('add-project-probe-result');
    await expect(probe).toBeVisible();
    await expect(probe).toContainText('new-project');
    await expect(probe).toContainText('云效');
    await expect(probe).toContainText('Trellis');
    await expect(probe).toContainText('可用 0.6.17');
    await expect(page.getByTestId('add-project-error')).toHaveCount(0);
    await expect(page.getByTestId('add-project-submit')).toBeEnabled();

    await page.getByTestId('add-project-submit').click();
    await expect(dialog).toBeHidden();
    await expect(appToast(page, '项目已关联')).toBeVisible();
    await expect(page).toHaveURL(/#\/projects\/p-\d+-/);
    await expect(page.getByRole('heading', { level: 1, name: 'new-project' })).toBeVisible();
    await expect(page.getByTestId('project-iterations')).toContainText('还没有迭代');
    await expect(page.getByTestId('page-header')).toContainText('D:\\chapanda-project\\new-project');

    // 返回列表后新项目卡片出现
    await page.getByRole('link', { name: '需求领航员' }).click();
    await expect(page.getByTestId('app-project-count')).toHaveText('3');
    await expect(page.getByTestId('project-grid').locator('[data-testid^="project-card-"]')).toHaveCount(3);
    await expect(page.getByTestId('project-grid')).toContainText('new-project');
  });

  test('添加项目：重复路径报错且不能关联', async ({ page }) => {
    await openProjects(page, 'clarify');
    await page.getByTestId('add-project-button').click();
    await expect(page.getByTestId('add-project-dialog')).toBeVisible();

    await page.getByTestId('add-project-path').fill('D:\\chapanda-project\\panda-claw-web');
    await page.getByTestId('add-project-probe').click();

    await expect(page.getByTestId('add-project-error')).toContainText('同一路径已经加载过：p-panda');
    await expect(page.getByTestId('add-project-probe-result')).toContainText('panda-claw-web');
    await expect(page.getByTestId('add-project-submit')).toBeDisabled();

    // Esc 关闭弹窗，焦点归还
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('add-project-dialog')).toBeHidden();
    await expect(page.getByTestId('add-project-button')).toBeFocused();
    await expect(page.getByTestId('app-project-count')).toHaveText('2');
  });

  test('添加项目：选择文件夹（?pick=）自动填入路径并探测', async ({ page }) => {
    await goto(page, 'clarify', '#/projects', { pick: 'D:\\chapanda-project\\picked-project' });
    await page.getByTestId('add-project-button').click();
    await page.getByTestId('add-project-pick').click();

    await expect(page.getByTestId('add-project-path')).toHaveValue('D:\\chapanda-project\\picked-project');
    await expect(page.getByTestId('add-project-probe-result')).toContainText('picked-project');
    await expect(page.getByTestId('add-project-submit')).toBeEnabled();
    await page.getByTestId('add-project-cancel').click();
    await expect(page.getByTestId('add-project-dialog')).toBeHidden();
  });

  test('项目详情：展示设置卡片与 4 个迭代行，可进入工作台', async ({ page }) => {
    await openProject(page, 'clarify', PROJECT_ID);

    await expect(page.getByRole('heading', { level: 1, name: 'panda-claw-web' })).toBeVisible();
    const settingsCard = page.getByTestId('project-settings-card');
    await expect(settingsCard).toHaveClass(/pcd-card/);
    await expect(settingsCard).toContainText('Chapanda 前端');
    await expect(settingsCard).toContainText('开发联调');
    await expect(settingsCard).toContainText('新迭代继承');
    await expect(settingsCard.locator('.pcd-col')).toHaveCount(2);
    await expect(settingsCard.locator('.pcd-row')).toHaveCount(6);
    await expect(settingsCard.locator('.pcd-state')).toHaveCount(3);
    await expect(settingsCard.getByRole('button')).toHaveCount(0);
    await expect(page.getByTestId('project-iterations')).toContainText('3 个活跃 · 共 4 个');
    await expect(page.locator('[data-testid^="iteration-row-"]')).toHaveCount(4);

    const primary = page.getByTestId('iteration-row-it-712374811');
    await expect(primary).toContainText('#712374811 · 商品筛选与 SKU 弹窗');
    await expect(primary).toContainText('需求澄清');
    await expect(primary).toContainText('继续处理 →');
    const acceptRow = page.getByTestId('iteration-row-it-712374788');
    await expect(acceptRow).toContainText('#712374788 · 订单列表状态重构');
    await expect(acceptRow).toContainText('实现验收');
    const recoveryRow = page.getByTestId('iteration-row-it-712374801');
    await expect(recoveryRow).toContainText('#712374801 · 报表导出');
    const completed = page.getByTestId('iteration-row-it-712374766');
    await expect(completed).toContainText('#712374766 · 批量操作工具栏');
    await expect(completed).toContainText('已提测');
    await expect(completed.getByRole('link', { name: '打开 MR →' })).toHaveAttribute(
      'href',
      'https://codeup.aliyun.com/chapanda/panda-claw-web/change/2481',
    );

    // 点迭代标题进入对应工作台节点
    await acceptRow.locator('button.task-title').click();
    await expect(page).toHaveURL(/#\/projects\/p-panda\/iterations\/it-712374788\/accept$/);
    await expect(page.getByTestId('node-view')).toHaveAttribute('data-node', 'accept');
    await expect(page.getByRole('heading', { level: 1, name: '订单列表状态重构' })).toBeVisible();
    await expect(page.getByTestId('accept-list')).toBeVisible();
    await expect(page.getByRole('button', { name: '验收' }).first()).toBeVisible();
  });

  test('项目详情：项目设置抽屉保存默认配置与项目级自检提示词', async ({ page }) => {
    await openProject(page, 'clarify', PROJECT_ID);
    await page.getByTestId('open-project-settings').click();
    const drawer = page.getByTestId('project-settings-drawer');
    await expect(drawer).toBeVisible();
    await expect(drawer).toHaveAttribute('role', 'dialog');

    await drawer.getByLabel('提测目标分支').fill('staging');
    await drawer.getByLabel('Mock 前缀').fill('/mock-v2/');
    await drawer.getByLabel('真实前缀').fill('/gateway/');
    await drawer.getByLabel('默认 Code Agent').selectOption('claude');
    const refInput = drawer.getByTestId('project-ref-input');
    await expect(refInput).toHaveValue(
      'packages/panel/src/api/commodity.ts\npackages/panel/src/api/types/commodity.d.ts',
    );
    await refInput.fill(
      'packages/panel/src/api/commodity.ts\npackages/panel/src/api/types/commodity.d.ts\nsrc/custom/api.ts',
    );
    await drawer.getByTestId('project-ref-pick').click();
    await expect(refInput).toHaveValue(
      'packages/panel/src/api/commodity.ts\npackages/panel/src/api/types/commodity.d.ts\nsrc/custom/api.ts\npackages/panel/src/pages/sku/SkuDialog.tsx',
    );
    await drawer.getByLabel('项目级自检提示词').fill('项目级自检：核对路由与权限边界。');
    await page.getByTestId('save-project-settings').click();

    await expect(drawer).toBeHidden();
    const card = page.getByTestId('project-settings-card');
    await expect(card).toContainText('Claude Code');
    await expect(card).toContainText('staging');
    await expect(card).toContainText('/mock-v2/');
    await expect(card).toContainText('/gateway/');
    await expect(card).toContainText('4 个');
    await expect(card).toContainText('项目覆盖');
    await expect(card).toContainText('.story-pilot/self-check.md');
    await expect(card.getByRole('button', { name: '编辑设置 →' })).toHaveCount(0);

    // 再次打开抽屉，回填已保存的值
    await page.getByTestId('open-project-settings').click();
    await expect(page.getByTestId('project-settings-drawer').getByLabel('项目级自检提示词')).toHaveValue(
      '项目级自检：核对路由与权限边界。',
    );
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('project-settings-drawer')).toBeHidden();
  });

  test('从待办打开工作台，并从待办面板进入提醒中心', async ({ page }) => {
    await openProjects(page, 'clarify');

    await page.getByTestId('todo-it-712374811').locator('button.task-title').click();
    await expect(page).toHaveURL(/#\/projects\/p-panda\/iterations\/it-712374811\/clarify$/);
    await expect(page.getByTestId('node-view')).toHaveAttribute('data-node', 'clarify');
    await expect(page.getByTestId('node-view')).toHaveAttribute('data-visual', 'waiting');
    await expect(page.getByRole('heading', { level: 1, name: '商品筛选与 SKU 弹窗' })).toBeVisible();
    await expect(page.getByTestId('approve-all-tasks')).toBeEnabled();

    // 面包屑回到项目列表，再进入提醒中心
    await page.getByRole('link', { name: '需求领航员' }).click();
    await expect(page).toHaveURL(/#\/projects$/);
    await page.getByTestId('pending-panel').getByRole('button', { name: '查看全部 →' }).click();
    await expect(page).toHaveURL(/#\/reminders$/);
    await expect(page.getByRole('heading', { level: 1, name: '阶段强提醒' })).toBeVisible();
    await expect(page.getByTestId('notification-center').locator('[data-testid^="notification-"]')).toHaveCount(4);
    await expect(page.getByTestId('notification-ntf-1')).toContainText('页面设计已完成，等待你审批');
    await expect(page.getByTestId('notification-ntf-1')).toHaveAttribute('data-unread', 'true');
    await expect(page.getByTestId('notification-ntf-3')).toHaveAttribute('data-unread', 'false');

    // 从提醒中心点一条通知可直达对应节点
    await page.getByTestId('notification-ntf-2').click();
    await expect(page).toHaveURL(/#\/projects\/p-panda\/iterations\/it-712374788\/accept$/);
    await expect(page.getByTestId('node-view')).toHaveAttribute('data-node', 'accept');
    await expect(page.getByRole('heading', { level: 1, name: '订单列表状态重构' })).toBeVisible();
  });

  test('键盘：Tab 可聚焦第一个流程节点，Enter 切换节点视图', async ({ page }) => {
    // 先落在尚未到达的 submit 节点，再用键盘切回第一个流程节点 clarify。
    await openWorkbench(page, 'clarify', 'submit');
    await expectNodeView(page, 'submit', 'future');
    await expect(page.getByTestId('node-view')).toContainText('尚未到达');
    await expect(page.getByTestId('back-to-current-stage')).toBeVisible();

    await tabUntilFocused(page, '[data-testid="flow-board"] [data-node="clarify"]');
    await expect(flowNode(page, 'clarify')).toBeFocused();
    await expect(flowNode(page, 'clarify')).toHaveAttribute('aria-label', /需求澄清/);
    await page.keyboard.press('Enter');

    await expectNodeView(page, 'clarify', 'waiting');
    await expect(page.getByTestId('task-list')).toBeVisible();
    await expect(flowNode(page, 'clarify')).toHaveAttribute('aria-current', 'step');
    // 只是切换视图，流程状态没有改变
    await expect(page.getByTestId('node-view')).toContainText('任务清单 v2');
    await expect(page.getByTestId('approve-all-tasks')).toBeEnabled();
  });

  test('任务详情抽屉：查看 T-02 只读详情，Esc 关闭且焦点回到打开按钮', async ({ page }) => {
    await openWorkbench(page, 'clarify', 'clarify');
    const row = page.getByTestId('clarify-task-T-02');
    const openButton = row.locator('button.task-title');
    await openButton.click();

    await expect(page.getByTestId('task-drawer')).toBeVisible();
    await expect(page.getByTestId('task-drawer-mode')).toHaveAttribute('data-mode', 'detail');
    await expect(page.getByTestId('task-drawer')).toContainText('任务摘要');
    await expect(page.getByTestId('drawer-approve-task')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('task-drawer')).toBeHidden();
    await expect(openButton).toBeFocused();
  });
});
