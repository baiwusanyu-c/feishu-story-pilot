import { expect, test } from '@playwright/test';
import { expectNodeView, expectTaskDrawer, flowNode, goto, openProjects, openWorkbench, taskDrawer } from './helpers';

test.describe('边界与无障碍', () => {
  test('?state=empty：项目列表空态与提醒中心空态', async ({ page }) => {
    await goto(page, 'clarify', '#/projects', { state: 'empty' });
    await expect(page.getByTestId('app-project-count')).toHaveText('0');
    await expect(page.getByTestId('project-grid')).toHaveCount(0);
    await expect(page.getByRole('status').filter({ hasText: '还没有本地项目' })).toBeVisible();
    await expect(page.getByRole('status').filter({ hasText: '还没有本地项目' })).toContainText(
      '选择一个本地 Git 仓库接入',
    );
    await expect(page.getByTestId('pending-panel')).toContainText('当前没有等待你处理的事项');
    await expect(page.locator('[data-testid^="todo-"]')).toHaveCount(0);
    // 空态下仍可打开“添加本地项目”弹窗
    await page.getByTestId('add-project-button').click();
    await expect(page.getByTestId('add-project-dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('add-project-dialog')).toBeHidden();

    // 提醒中心同样为空
    await page.getByTestId('pending-panel').getByRole('button', { name: '查看全部 →' }).click();
    await expect(page).toHaveURL(/#\/reminders$/);
    await expect(page.getByTestId('notification-center')).toContainText('还没有提醒记录');
    await expect(page.getByTestId('mark-all-read')).toBeDisabled();
    await expect(page.locator('[data-testid^="notification-ntf-"]')).toHaveCount(0);
  });

  test('深色主题：?theme=dark 在 body 写入 data-ds-dark-theme；light 不写入', async ({ page }) => {
    await goto(page, 'clarify', '#/projects', { theme: 'dark' });
    await expect(page.locator('body')).toHaveAttribute('data-ds-dark-theme', '');
    await expect(page.locator('html')).toHaveAttribute('style', /color-scheme:\s*dark/);
    await expect(page.getByRole('heading', { level: 1, name: '需求领航员' })).toBeVisible();
    await expect(page.getByTestId('project-card-p-panda')).toBeVisible();
    await expect(page).toHaveURL(/theme=dark/);

    await goto(page, 'clarify', '#/projects', { theme: 'light' });
    await expect(page.locator('body')).not.toHaveAttribute('data-ds-dark-theme', '');
    await expect(page.locator('html')).toHaveAttribute('style', /color-scheme:\s*light/);
    await expect(page.getByTestId('project-card-p-panda')).toBeVisible();
    await expect(page).toHaveURL(/theme=light/);
  });

  test('抽屉：role=dialog + aria-modal + aria-labelledby，背景 inert，Esc 关闭并归还焦点', async ({ page }) => {
    await openWorkbench(page, 'clarify', 'clarify');
    const opener = page.getByTestId('approve-T-02');
    await opener.click();
    await expectTaskDrawer(page, 'approve');
    const drawer = taskDrawer(page);
    await expect(drawer).toHaveAttribute('role', 'dialog');
    await expect(drawer).toHaveAttribute('aria-modal', 'true');
    const labelledBy = await drawer.getAttribute('aria-labelledby');
    expect(labelledBy).toBeTruthy();
    await expect(page.locator(`[id="${labelledBy}"]`)).toHaveText('审批任务');

    // 打开抽屉时背景滚动容器 inert / aria-hidden；焦点进入抽屉
    const scroll = page.locator('#fsp-scroll');
    await expect(scroll).toHaveAttribute('inert', '');
    await expect(scroll).toHaveAttribute('aria-hidden', 'true');
    await expect
      .poll(() => page.evaluate(() => Boolean(document.activeElement?.closest('[role="dialog"]'))))
      .toBe(true);

    // 焦点被困在抽屉内
    for (let index = 0; index < 6; index += 1) {
      await page.keyboard.press('Tab');
      await expect
        .poll(() => page.evaluate(() => Boolean(document.activeElement?.closest('[role="dialog"]'))))
        .toBe(true);
    }

    await page.keyboard.press('Escape');
    await expect(drawer).toBeHidden();
    await expect(scroll).not.toHaveAttribute('inert', '');
    await expect(opener).toBeFocused();
  });

  test('弹窗：添加项目对话框语义正确、焦点受困、Esc 关闭并归还焦点', async ({ page }) => {
    await openProjects(page, 'clarify');
    const opener = page.getByTestId('add-project-button');
    await opener.click();
    const dialog = page.getByTestId('add-project-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAttribute('role', 'dialog');
    await expect(dialog).toHaveAttribute('aria-modal', 'true');
    const labelledBy = await dialog.getAttribute('aria-labelledby');
    expect(labelledBy).toBeTruthy();
    await expect(page.locator(`[id="${labelledBy}"]`)).toHaveText('添加本地项目');
    await expect(page.locator('#fsp-scroll')).toHaveAttribute('inert', '');
    await expect
      .poll(() => page.evaluate(() => Boolean(document.activeElement?.closest('[role="dialog"]'))))
      .toBe(true);

    for (let index = 0; index < 6; index += 1) {
      await page.keyboard.press('Tab');
      await expect
        .poll(() => page.evaluate(() => Boolean(document.activeElement?.closest('[role="dialog"]'))))
        .toBe(true);
    }

    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(page.locator('#fsp-scroll')).not.toHaveAttribute('inert', '');
    await expect(opener).toBeFocused();
    await expect(page.getByTestId('app-project-count')).toHaveText('2');
  });

  test('弹窗：header / body / footer 固定，只有 body 滚动且不出现外层面板滚动条', async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 420 });
    await goto(page, 'clarify', '#/projects/p-panda');
    await page.getByTestId('open-project-settings').click();
    await page.getByTestId('project-settings-binding').click();
    const dialog = page.getByTestId('binding-dialog');
    await expect(dialog).toBeVisible();
    const layout = await dialog.evaluate((panel) => {
      const head = panel.querySelector('.modal-head') as HTMLElement | null;
      const body = panel.querySelector('.modal-body') as HTMLElement | null;
      const foot = panel.querySelector('.modal-foot') as HTMLElement | null;
      const panelRect = panel.getBoundingClientRect();
      const headRect = head?.getBoundingClientRect();
      const bodyRect = body?.getBoundingClientRect();
      const footRect = foot?.getBoundingClientRect();
      return {
        panelOverflow: getComputedStyle(panel).overflowY,
        bodyOverflow: body ? getComputedStyle(body).overflowY : '',
        bodyClientHeight: body?.clientHeight ?? 0,
        bodyScrollHeight: body?.scrollHeight ?? 0,
        headTop: headRect?.top ?? -1,
        bodyTop: bodyRect?.top ?? -1,
        footBottom: footRect?.bottom ?? -1,
        panelTop: panelRect.top,
        panelBottom: panelRect.bottom,
        viewportHeight: window.innerHeight,
      };
    });
    // GlassDialog keeps its pane overflow visible so the glass shadow can paint outside it; the
    // header/footer stay fixed and only the body scrolls.
    expect(['hidden', 'visible']).toContain(layout.panelOverflow);
    expect(layout.bodyOverflow).toBe('auto');
    expect(layout.bodyScrollHeight).toBeGreaterThan(layout.bodyClientHeight);
    expect(layout.headTop).toBeGreaterThanOrEqual(layout.panelTop);
    expect(layout.bodyTop).toBeGreaterThanOrEqual(layout.headTop);
    expect(layout.footBottom).toBeLessThanOrEqual(layout.panelBottom + 1);
    expect(layout.panelTop).toBeGreaterThanOrEqual(0);
    expect(layout.panelBottom).toBeLessThanOrEqual(layout.viewportHeight);
  });

  test('流程节点键盘可操作：focus 后 Enter / Space 切换节点，aria-current 跟随', async ({ page }) => {
    await openWorkbench(page, 'clarify', 'clarify');
    await expectNodeView(page, 'clarify', 'waiting');
    await expect(flowNode(page, 'clarify')).toHaveAttribute('aria-current', 'step');

    const api = flowNode(page, 'api');
    await api.focus();
    await expect(api).toBeFocused();
    await page.keyboard.press('Enter');
    await expectNodeView(page, 'api', 'future');
    await expect(api).toHaveAttribute('aria-current', 'step');
    await expect(flowNode(page, 'clarify')).not.toHaveAttribute('aria-current', 'step');
    await expect(page.getByTestId('node-view')).toContainText('尚未到达');

    const clarify = flowNode(page, 'clarify');
    await clarify.focus();
    await page.keyboard.press('Space');
    await expectNodeView(page, 'clarify', 'waiting');
    await expect(clarify).toHaveAttribute('aria-current', 'step');
    // 键盘操作同样不改变流程状态
    await expect(flowNode(page, 'clarify')).toHaveAttribute('data-visual', 'waiting');
    await expect(page.getByTestId('approve-all-tasks')).toBeEnabled();
  });

  test('默认 reduced-motion 生效，1440×1000 视口下关键页面无横向溢出', async ({ page }) => {
    // playwright.config.ts 默认 reducedMotion: 'reduce'（PW_MOTION=full 时例外）
    await openWorkbench(page, 'submit', 'submit');
    expect(page.viewportSize()).toEqual({ width: 1440, height: 1000 });
    const reduced = await page.evaluate(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    expect(reduced).toBe(process.env.PW_MOTION !== 'full');

    const root = page.getByTestId('story-pilot-app');
    const box = await root.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(1440);
    const scrollOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(scrollOverflow).toBeLessThanOrEqual(0);
    const containerOverflow = await page
      .locator('#fsp-scroll')
      .evaluate((element) => element.scrollWidth - element.clientWidth);
    expect(containerOverflow).toBeLessThanOrEqual(0);
    await expect(page.getByTestId('mr-result')).toHaveCount(0);
    await expect(page.getByTestId('flow-board')).toBeInViewport();
    await page.getByTestId('create-mr').scrollIntoViewIfNeeded();
    await expect(page.getByTestId('create-mr')).toBeInViewport();

    // 项目列表同样无横向溢出
    await openProjects(page, 'clarify');
    const listOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(listOverflow).toBeLessThanOrEqual(0);
    const listContainerOverflow = await page
      .locator('#fsp-scroll')
      .evaluate((element) => element.scrollWidth - element.clientWidth);
    expect(listContainerOverflow).toBeLessThanOrEqual(0);
    await expect(page.getByTestId('project-card-p-panda')).toBeInViewport();
  });
});
