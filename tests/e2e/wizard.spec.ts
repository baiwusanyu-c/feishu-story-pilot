import { expect, test } from '@playwright/test';
import { appToast, fillWizardAndSubmit, goto, openWizardFromProject, readIteration } from './helpers';

const PRD_URL = 'https://chapanda.feishu.cn/docx/NewStoryPrd';
const API_LOCATION = 'https://chapanda.feishu.cn/docx/NewStoryApiSpec';

test.describe('新建迭代向导（3 步）', () => {
  test('完整走完 3 步：选需求、校验 PRD、选择开发分支与 API 并继承项目级配置', async ({ page }) => {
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

    // 步骤 2：仅选开发分支与 API 来源/模式；Agent、目标分支、前缀等继承项目设置
    await expect(page.getByTestId('wizard-agent-codex')).toHaveCount(0);
    await expect(page.getByTestId('wizard-target-branch')).toHaveCount(0);
    await expect(page.getByTestId('wizard-mock-prefix')).toHaveCount(0);
    await expect(page.getByTestId('wizard-ref-input')).toHaveCount(0);
    await expect(page.getByTestId('wizard-project-inherited')).toContainText('Codex');
    await expect(page.getByTestId('wizard-project-inherited')).toContainText('目标 qa');
    await expect(page.getByTestId('wizard-project-inherited')).toContainText('Mock /mock/');
    await expect(page.getByTestId('wizard-dev-branch').locator('option')).toContainText([
      'main',
      'feature/712374811-product-filter',
      'feature/712374788-order-state',
      'feature/712374801-report-export',
      'verify/2026-12-28_id_712374788',
    ]);
    await page.getByTestId('wizard-refresh-branches').click();
    await expect(page.getByTestId('wizard-dev-branch').locator('option[value="dev-v2.8-next"]')).toHaveCount(1);
    await page.getByTestId('wizard-dev-branch').selectOption('dev-v2.8-next');
    await expect(page.getByTestId('wizard-dev-branch')).toHaveValue('dev-v2.8-next');
    await page.getByTestId('wizard-dev-branch').selectOption('main');
    await page.getByTestId('wizard-source-local-md').click();
    await expect(page.getByTestId('wizard-api-doc-pick')).toBeVisible();
    await page.getByTestId('wizard-api-doc-pick').click();
    await expect(page.getByTestId('wizard-api-location')).toHaveValue('docs/api/commodity.md');
    await page.getByTestId('wizard-source-feishu-doc').click();
    await expect(page.getByTestId('wizard-source-feishu-doc')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('wizard-mode-mock')).toHaveAttribute('aria-checked', 'true');
    await page.getByTestId('wizard-mode-real').click();
    await expect(page.getByTestId('wizard-mode-real')).toHaveAttribute('aria-checked', 'true');
    await page.getByTestId('wizard-api-location').fill(API_LOCATION);
    await page.getByTestId('wizard-next').click();
    await expect(page.getByTestId('wizard-step-3')).toBeVisible();

    // 步骤 3：确认摘要（项目级配置只读继承）
    const step3 = page.getByTestId('wizard-step-3');
    await expect(step3).toContainText('#712374812 商品详情页推荐位');
    await expect(step3).toContainText(PRD_URL);
    await expect(step3).toContainText('Codex');
    await expect(step3).toContainText('qa');
    await expect(step3).toContainText('飞书云文档 · 真实');
    await expect(step3).toContainText(API_LOCATION);
    await expect(step3).toContainText('参考文件：');
    await expect(step3).toContainText('v1.4.0 · 上传覆盖');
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
    expect(iteration.agent).toBe('codex');
    expect(iteration.developmentBranch).toBe('main');
    expect(iteration.targetBranch).toBe('qa');
    expect(iteration.config.apiSource).toBe('feishu-doc');
    expect(iteration.config.apiMode).toBe('real');
    expect(iteration.config.apiLocation).toBe(API_LOCATION);
    expect(iteration.config.referenceFiles).toEqual([
      'packages/panel/src/api/commodity.ts',
      'packages/panel/src/api/types/commodity.d.ts',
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

  test('向导内以弹窗修改项目设置：保存后停留在当前步骤并保留已填内容', async ({ page }) => {
    await openWizardFromProject(page, 'clarify');
    await page.getByTestId('wizard-story-712374812').click();
    await page.getByTestId('wizard-prd-input').fill(PRD_URL);
    await page.getByTestId('wizard-next').click();
    await expect(page.getByTestId('wizard-step-2')).toBeVisible();
    await page.getByTestId('wizard-open-project-settings').click();
    const dialog = page.getByTestId('wizard-project-settings-dialog');
    await expect(dialog).toBeVisible();
    await expect(page).toHaveURL(/#\/projects\/p-panda\/wizard\?step=2$/);
    await expect(dialog).toContainText('默认 Code Agent');
    await expect(dialog).toContainText('默认参考文件');
    await expect(dialog).not.toContainText('飞书绑定');
    await expect(dialog).not.toContainText('Apifox MCP');
    await expect(dialog).not.toContainText('项目级自检提示词');

    await dialog.getByLabel('提测目标分支').fill('staging');
    await dialog.getByTestId('save-project-settings').click();
    await expect(dialog).toBeHidden();
    await expect(page.getByTestId('wizard-step-2')).toBeVisible();
    await expect(page.getByTestId('wizard-project-inherited')).toContainText('目标 staging');

    await page.getByTestId('wizard-back').click();
    await expect(page.getByTestId('wizard-step-1')).toBeVisible();
    await expect(page.getByTestId('wizard-prd-input')).toHaveValue(PRD_URL);
  });

  test('深链 #/projects/p-panda/wizard?step=2 直接进入第 2 步，可返回第 1 步加载需求', async ({ page }) => {
    await goto(page, 'clarify', '#/projects/p-panda/wizard?step=2');
    await expect(page.getByTestId('wizard-step-2')).toBeVisible();
    await expect(page.getByTestId('wizard-project-inherited')).toContainText('Codex');
    await expect(page.getByTestId('wizard-project-inherited')).toContainText('目标 qa');
    await expect(page.getByTestId('wizard-dev-branch')).toHaveValue('main');
    await expect(page.getByTestId('wizard-agent-codex')).toHaveCount(0);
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
      developmentBranch: 'main',
      apiSource: 'feishu-doc',
      apiMode: 'real',
      apiLocation: API_LOCATION,
    });
    await expect(page).toHaveURL(/#\/projects\/p-panda\/iterations\/it-712374812\/clarify$/);
    await expect(page.getByTestId('clarify-task-T-01')).toBeVisible();
    const iteration = await readIteration(page, 'it-712374812');
    expect(iteration.agent).toBe('codex');
    expect(iteration.config.apiMode).toBe('real');
    expect(iteration.config.referenceFiles).toEqual([
      'packages/panel/src/api/commodity.ts',
      'packages/panel/src/api/types/commodity.d.ts',
    ]);
  });
});
