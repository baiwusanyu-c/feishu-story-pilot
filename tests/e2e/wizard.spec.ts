import { expect, test } from '@playwright/test';
import { appToast, fillWizardAndSubmit, goto, openWizardFromProject, readIteration } from './helpers';

const PRD_URL = 'https://chapanda.feishu.cn/docx/NewStoryPrd';
const API_LOCATION = 'https://chapanda.feishu.cn/docx/NewStoryApiSpec';

test.describe('新建迭代向导（4 步）', () => {
  test('完整走完 4 步：选需求、校验 PRD、配置 Agent/API 并启动到澄清', async ({ page }) => {
    await openWizardFromProject(page, 'clarify');
    await expect(page).toHaveURL(/#\/projects\/p-panda\/wizard\?step=1$/);
    await expect(page.getByTestId('wizard-step-1')).toBeVisible();
    await expect(page.getByRole('heading', { level: 1, name: '新建迭代' })).toBeVisible();

    // 步骤 1：自动加载“我参与的需求”；已有活跃迭代的需求被禁用，待开发的需求可选
    await expect(page.getByTestId('wizard-story-712374812')).toBeVisible();
    await expect(page.getByTestId('wizard-story-712374812')).toBeEnabled();
    await expect(page.getByTestId('wizard-story-712374811')).toBeDisabled();
    await expect(page.getByTestId('wizard-story-712374811')).toContainText('已有迭代');
    await expect(page.getByTestId('wizard-story-712374788')).toBeDisabled();
    await expect(page.getByTestId('wizard-story-712374812')).toContainText('商品详情页推荐位');
    await expect(page.getByTestId('wizard-story-712374812')).toContainText('本地：待关联');

    // 未选需求且 PRD 非法：Next 被拦截并给出错误
    await page.getByTestId('wizard-next').click();
    await expect(page.getByTestId('wizard-errors')).toContainText('请选择一条飞书需求');
    await expect(page.getByTestId('wizard-errors')).toContainText('PRD 需要是飞书云文档链接');
    await expect(page.getByTestId('wizard-step-1')).toBeVisible();

    // 选中 #712374812，先填非法 PRD 仍被拦截
    await page.getByTestId('wizard-story-712374812').click();
    await expect(page.getByTestId('wizard-story-712374812')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.ss-main')).toContainText('#712374812 商品详情页推荐位');
    await page.getByTestId('wizard-prd-input').fill('not-a-url');
    await page.getByTestId('wizard-next').click();
    await expect(page.getByTestId('wizard-errors')).toContainText('PRD 需要是飞书云文档链接');
    await expect(page.getByTestId('wizard-errors')).not.toContainText('请选择一条飞书需求');

    await page.getByTestId('wizard-prd-input').fill(PRD_URL);
    await page.getByTestId('wizard-next').click();
    await expect(page.getByTestId('wizard-step-2')).toBeVisible();

    // 步骤 2：Agent / 分支 / 目标分支
    await expect(page.getByTestId('wizard-agent-codex')).toHaveAttribute('aria-pressed', 'true');
    await page.getByTestId('wizard-agent-claude').click();
    await expect(page.getByTestId('wizard-agent-claude')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('wizard-agent-codex')).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByTestId('wizard-dev-branch').locator('option')).toContainText([
      'main',
      'feature/712374811-product-filter',
      'feature/712374788-order-state',
      'feature/712374801-report-export',
      'verify/2026-12-28_id_712374788',
    ]);
    await page.getByTestId('wizard-dev-branch').selectOption('main');
    await page.getByTestId('wizard-target-branch').fill('');
    await page.getByTestId('wizard-next').click();
    await expect(page.getByTestId('wizard-errors')).toContainText('请填写提测目标分支');
    await page.getByTestId('wizard-target-branch').fill('qa');
    await page.getByTestId('wizard-next').click();
    await expect(page.getByTestId('wizard-step-3')).toBeVisible();

    // 步骤 3：数据来源、模式、前缀与参考文件
    await expect(page.getByTestId('wizard-step-3')).toContainText('packages/panel/src/api/commodity.ts');
    await expect(page.getByTestId('wizard-step-3')).toContainText('packages/panel/src/api/types/commodity.d.ts');
    await page.getByTestId('wizard-source-feishu-doc').click();
    await expect(page.getByTestId('wizard-source-feishu-doc')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('wizard-mode-mock')).toHaveAttribute('aria-checked', 'true');
    await page.getByTestId('wizard-mode-real').click();
    await expect(page.getByTestId('wizard-mode-real')).toHaveAttribute('aria-checked', 'true');
    await page.getByTestId('wizard-api-location').fill(API_LOCATION);

    // 添加参考文件（按钮），再移除；最后用回车添加一个
    const addedFile = 'packages/panel/src/pages/commodity/ListPage.tsx';
    await page.getByTestId('wizard-ref-input').fill(addedFile);
    await page.getByTestId('wizard-ref-add').click();
    await expect(page.getByTestId('wizard-step-3')).toContainText(addedFile);
    await page.getByRole('button', { name: `移除参考文件 ${addedFile}` }).click();
    await expect(page.getByTestId('wizard-step-3')).not.toContainText(addedFile);

    const keptFile = 'packages/panel/src/pages/sku/SkuDialog.tsx';
    await page.getByTestId('wizard-ref-input').fill(keptFile);
    await page.getByTestId('wizard-ref-input').press('Enter');
    await expect(page.getByTestId('wizard-step-3')).toContainText(keptFile);
    await expect(page.getByTestId('wizard-step-3').getByRole('button', { name: /^移除参考文件 / })).toHaveCount(3);

    // 前缀校验：空 Mock 前缀被拦截
    await page.getByTestId('wizard-mock-prefix').fill('');
    await page.getByTestId('wizard-next').click();
    await expect(page.getByTestId('wizard-errors')).toContainText('Mock 前缀必须以 / 开头');
    await page.getByTestId('wizard-mock-prefix').fill('/mock/');
    await page.getByTestId('wizard-next').click();
    await expect(page.getByTestId('wizard-step-4')).toBeVisible();

    // 步骤 4：确认摘要
    const step4 = page.getByTestId('wizard-step-4');
    await expect(step4).toContainText('#712374812 商品详情页推荐位');
    await expect(step4).toContainText(PRD_URL);
    await expect(step4).toContainText('Claude Code · main · qa');
    await expect(step4).toContainText(`飞书云文档 · ${API_LOCATION}`);
    await expect(step4).toContainText('参考文件 3 个');
    await expect(step4).toContainText('v1.4.0 · 上传覆盖');
    await expect(page.getByTestId('wizard-submit')).toBeEnabled();
    await page.getByTestId('wizard-submit').click();

    // 进入新迭代的工作台 clarify，任务全部待审批
    await expect(page).toHaveURL(/#\/projects\/p-panda\/iterations\/it-712374812\/clarify$/);
    await expect(page.getByTestId('story-pilot-app')).toHaveAttribute('data-route-node', 'clarify');
    await expect(page.getByRole('heading', { level: 1, name: '商品详情页推荐位' })).toBeVisible();
    await expect(page.getByTestId('node-view')).toHaveAttribute('data-node', 'clarify');
    await expect(page.getByTestId('node-view')).toHaveAttribute('data-visual', 'waiting');
    await expect(appToast(page, '迭代已启动')).toBeVisible();
    for (const taskId of ['T-01', 'T-02', 'T-03', 'T-04']) {
      await expect(page.getByTestId(`clarify-task-${taskId}`)).toContainText('待审批');
    }
    await expect(page.getByTestId('approve-all-tasks')).toBeEnabled();

    const iteration = await readIteration(page, 'it-712374812');
    expect(iteration.agent).toBe('claude');
    expect(iteration.developmentBranch).toBe('main');
    expect(iteration.targetBranch).toBe('qa');
    expect(iteration.config.apiSource).toBe('feishu-doc');
    expect(iteration.config.apiMode).toBe('real');
    expect(iteration.config.apiLocation).toBe(API_LOCATION);
    expect(iteration.config.referenceFiles).toEqual([
      'packages/panel/src/api/commodity.ts',
      'packages/panel/src/api/types/commodity.d.ts',
      keptFile,
    ]);
    expect(iteration.tasks.map((task) => task.approval)).toEqual(['pending', 'pending', 'pending', 'pending']);
    expect(iteration.stage).toBe('clarify');
  });

  test('取消向导回到项目详情；上一步保留已选需求与 PRD', async ({ page }) => {
    await openWizardFromProject(page, 'clarify');
    await page.getByTestId('wizard-cancel').click();
    await expect(page).toHaveURL(/#\/projects\/p-panda$/);
    await expect(page.getByTestId('project-iterations')).toBeVisible();
    await expect(page.getByTestId('wizard-step-1')).toHaveCount(0);

    // 再次进入，填写第 1 步后前进再返回，值保留
    await page.getByTestId('new-iteration-button').click();
    await expect(page.getByTestId('wizard-step-1')).toBeVisible();
    await expect(page.getByTestId('wizard-story-712374812')).toBeVisible();
    await page.getByTestId('wizard-story-712374812').click();
    await page.getByTestId('wizard-prd-input').fill(PRD_URL);
    await page.getByTestId('wizard-next').click();
    await expect(page.getByTestId('wizard-step-2')).toBeVisible();
    await page.getByTestId('wizard-back').click();
    await expect(page.getByTestId('wizard-step-1')).toBeVisible();
    await expect(page.getByTestId('wizard-story-712374812')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('wizard-prd-input')).toHaveValue(PRD_URL);
    await expect(page.locator('.ss-main')).toContainText('#712374812 商品详情页推荐位');

    // 底部取消同样回到项目详情，不产生新迭代
    await page.getByTestId('wizard-cancel-foot').click();
    await expect(page).toHaveURL(/#\/projects\/p-panda$/);
    await expect(page.getByTestId('project-iterations')).toContainText('共 4 个');
    await expect(page.locator('[data-testid^="iteration-row-"]')).toHaveCount(4);
  });

  test('深链 #/projects/p-panda/wizard?step=2 直接进入第 2 步，可返回第 1 步加载需求', async ({ page }) => {
    await goto(page, 'clarify', '#/projects/p-panda/wizard?step=2');
    await expect(page.getByTestId('wizard-step-2')).toBeVisible();
    await expect(page.getByTestId('wizard-agent-codex')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('wizard-dev-branch')).toHaveValue('main');
    await expect(page.getByTestId('wizard-target-branch')).toHaveValue('qa');
    await expect(page.getByTestId('wizard-step-1')).toHaveCount(0);

    await page.getByTestId('wizard-back').click();
    await expect(page.getByTestId('wizard-step-1')).toBeVisible();
    await expect(page.getByTestId('wizard-story-712374812')).toBeVisible();
    await expect(page.getByTestId('wizard-story-712374812')).toBeEnabled();
  });

  test('通过公共 helper 走完向导也可启动（helper 与页面行为一致）', async ({ page }) => {
    await openWizardFromProject(page, 'clarify');
    await fillWizardAndSubmit(page, {
      storyId: '712374812',
      prdUrl: PRD_URL,
      agent: 'claude',
      developmentBranch: 'main',
      targetBranch: 'qa',
      apiSource: 'feishu-doc',
      apiMode: 'real',
      apiLocation: API_LOCATION,
      referenceFiles: ['packages/panel/src/pages/sku/SkuDialog.tsx'],
    });
    await expect(page).toHaveURL(/#\/projects\/p-panda\/iterations\/it-712374812\/clarify$/);
    await expect(page.getByTestId('clarify-task-T-01')).toBeVisible();
    const iteration = await readIteration(page, 'it-712374812');
    expect(iteration.agent).toBe('claude');
    expect(iteration.config.apiMode).toBe('real');
    expect(iteration.config.referenceFiles).toEqual([
      'packages/panel/src/api/commodity.ts',
      'packages/panel/src/api/types/commodity.d.ts',
      'packages/panel/src/pages/sku/SkuDialog.tsx',
    ]);
  });
});
