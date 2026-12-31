import { expect, test, type Locator } from '@playwright/test';
import { expectTaskDrawer, goto, openProject, openWorkbench, taskDrawer } from './helpers';

async function shellMetrics(root: Locator) {
  return root.evaluate((el) => {
    const head = el.querySelector<HTMLElement>('.drawer-head, .modal-head');
    const body = el.querySelector<HTMLElement>('.drawer-body, .modal-body');
    const foot = el.querySelector<HTMLElement>('.drawer-foot, .modal-foot');
    if (!head || !body || !foot) return null;
    const bodyRect = body.getBoundingClientRect();
    const footRect = foot.getBoundingClientRect();
    const buttons = Array.from(foot.querySelectorAll<HTMLButtonElement>('button'));
    const close = head.querySelector<HTMLButtonElement>('button[aria-label="关闭"]');
    return {
      headTop: Math.round(head.getBoundingClientRect().top),
      footTop: Math.round(footRect.top),
      footBottom: Math.round(footRect.bottom),
      bodyTop: Math.round(bodyRect.top),
      bodyBottom: Math.round(bodyRect.bottom),
      bodyOverflowX: getComputedStyle(body).overflowX,
      bodyOverflowY: getComputedStyle(body).overflowY,
      bodyScrollTop: body.scrollTop,
      bodyScrollHeight: body.scrollHeight,
      bodyClientHeight: body.clientHeight,
      buttonsInBody: buttons.filter((button) => body.contains(button)).length,
      footerButtonTexts: buttons.map((button) => button.textContent?.trim() ?? ''),
      footerButtonClasses: buttons.map((button) => button.className),
      footerQuietLinks: foot.querySelectorAll('.quiet-link').length,
      footerRightGaps: buttons.map((button) => Math.round(footRect.right - button.getBoundingClientRect().right)),
      footerRightGap: buttons.length
        ? Math.min(...buttons.map((button) => Math.round(footRect.right - button.getBoundingClientRect().right)))
        : null,
      closeText: close?.textContent?.trim() ?? null,
      closeHasIcon: Boolean(close?.querySelector('svg')),
      closeUsesSharedStyle: close?.classList.contains('fsp-dialog-close') ?? false,
      footerOutsideBody: !body.contains(foot),
    };
  });
}

test.describe('弹窗与抽屉一致性', () => {
  test('项目设置抽屉：header/body/footer 固定，按钮右对齐，关闭按钮为图标按钮', async ({ page }) => {
    await page.setViewportSize({ width: 960, height: 560 });
    await openProject(page, 'clarify');
    await page.getByTestId('open-project-settings').click();
    const drawer = page.getByTestId('project-settings-drawer');
    await expect(drawer).toBeVisible();
    const before = await shellMetrics(drawer);
    expect(before).not.toBeNull();
    expect(before!.bodyOverflowX).toBe('hidden');
    expect(before!.bodyOverflowY).toBe('auto');
    expect(before!.bodyScrollHeight).toBeGreaterThan(before!.bodyClientHeight);
    expect(before!.footerOutsideBody).toBe(true);
    expect(before!.buttonsInBody).toBe(0);
    expect(before!.footerButtonTexts).toEqual(['取消', '保存项目设置']);
    expect(before!.footerButtonClasses[0]).toContain('fsp-gbtn-clear');
    expect(before!.footerButtonClasses.at(-1)).toContain('fsp-gbtn-primary');
    expect(before!.footerQuietLinks).toBe(0);
    expect(before!.footerRightGap).toBeGreaterThanOrEqual(24);
    expect(before!.footerRightGap).toBeLessThanOrEqual(28);
    expect(before!.closeText).toBe('');
    expect(before!.closeHasIcon).toBe(true);
    expect(before!.closeUsesSharedStyle).toBe(true);

    await drawer.locator('.drawer-body').evaluate((el) => {
      el.scrollTop = 240;
    });
    const after = await shellMetrics(drawer);
    expect(after!.bodyScrollTop).toBeGreaterThan(0);
    expect(after!.headTop).toBe(before!.headTop);
    expect(after!.footTop).toBe(before!.footTop);
    expect(after!.footBottom).toBeLessThanOrEqual(560);
  });

  test('任务抽屉：footer 独立于滚动 body，操作按钮右对齐，关闭按钮为图标按钮', async ({ page }) => {
    await page.setViewportSize({ width: 960, height: 560 });
    await openWorkbench(page, 'clarify', 'clarify');
    await page.getByTestId('approve-T-02').click();
    await expectTaskDrawer(page, 'approve');
    const metrics = await shellMetrics(taskDrawer(page));
    expect(metrics).not.toBeNull();
    expect(metrics!.bodyOverflowX).toBe('hidden');
    expect(metrics!.bodyOverflowY).toBe('auto');
    expect(metrics!.footerOutsideBody).toBe(true);
    expect(metrics!.buttonsInBody).toBe(0);
    expect(metrics!.footerButtonTexts).toEqual(['查看任务详情', '提交审批']);
    expect(metrics!.footerButtonClasses[0]).toContain('fsp-gbtn-clear');
    expect(metrics!.footerButtonClasses.at(-1)).toContain('fsp-gbtn-primary');
    expect(metrics!.footerQuietLinks).toBe(0);
    expect(metrics!.footerRightGap).toBeGreaterThanOrEqual(24);
    expect(metrics!.footerRightGap).toBeLessThanOrEqual(28);
    expect(metrics!.closeText).toBe('');
    expect(metrics!.closeHasIcon).toBe(true);
    expect(metrics!.closeUsesSharedStyle).toBe(true);
  });

  test('单按钮日志弹窗：关闭按钮右对齐，body 不产生横向滚动条', async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 560 });
    await openWorkbench(page, 'submit', 'submit');
    await page.getByTestId('open-submit-log').click();
    const dialog = page.getByTestId('log-dialog');
    await expect(dialog).toBeVisible();
    const metrics = await shellMetrics(dialog);
    expect(metrics).not.toBeNull();
    expect(metrics!.bodyOverflowX).toBe('hidden');
    expect(metrics!.bodyOverflowY).toBe('auto');
    expect(metrics!.footerOutsideBody).toBe(true);
    expect(metrics!.buttonsInBody).toBe(0);
    expect(metrics!.footerButtonTexts).toEqual(['关闭']);
    expect(metrics!.footerButtonClasses.at(-1)).toContain('fsp-gbtn-primary');
    expect(metrics!.footerRightGap).toBeGreaterThanOrEqual(20);
    expect(metrics!.footerRightGap).toBeLessThanOrEqual(24);
    expect(metrics!.closeText).toBe('');
    expect(metrics!.closeHasIcon).toBe(true);
    expect(metrics!.closeUsesSharedStyle).toBe(true);
  });

  test('多按钮弹窗：说明保留在左侧，操作按钮统一靠右', async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 620 });
    await openProject(page, 'clarify');
    await page.getByTestId('open-project-settings').click();
    await page.getByTestId('project-settings-binding').click();
    const dialog = page.getByTestId('binding-dialog');
    await expect(dialog).toBeVisible();
    const metrics = await shellMetrics(dialog);
    expect(metrics).not.toBeNull();
    expect(metrics!.bodyOverflowX).toBe('hidden');
    expect(metrics!.footerOutsideBody).toBe(true);
    expect(metrics!.buttonsInBody).toBe(0);
    expect(metrics!.footerButtonTexts).toEqual(['取消', '保存绑定']);
    expect(metrics!.footerButtonClasses[0]).toContain('fsp-gbtn-clear');
    expect(metrics!.footerButtonClasses.at(-1)).toContain('fsp-gbtn-primary');
    expect(metrics!.footerRightGap).toBeGreaterThanOrEqual(20);
    expect(metrics!.footerRightGap).toBeLessThanOrEqual(24);
    expect(metrics!.closeText).toBe('');
    expect(metrics!.closeHasIcon).toBe(true);
    expect(metrics!.closeUsesSharedStyle).toBe(true);
    await expect(dialog.locator('.modal-foot')).toContainText('保存前会校验空间与节点可访问');
  });

  test('向导项目级配置弹窗：保存操作位于 footer 且靠右', async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 620 });
    await goto(page, 'clarify', '#/projects/p-panda/wizard?step=2');
    await page.getByTestId('wizard-open-project-settings').click();
    const dialog = page.getByTestId('wizard-project-settings-dialog');
    await expect(dialog).toBeVisible();
    const metrics = await shellMetrics(dialog);
    expect(metrics).not.toBeNull();
    expect(metrics!.bodyOverflowX).toBe('hidden');
    expect(metrics!.footerOutsideBody).toBe(true);
    expect(metrics!.buttonsInBody).toBe(0);
    expect(metrics!.footerButtonTexts).toEqual(['取消', '保存配置']);
    expect(metrics!.footerButtonClasses[0]).toContain('fsp-gbtn-clear');
    expect(metrics!.footerButtonClasses.at(-1)).toContain('fsp-gbtn-primary');
    expect(metrics!.footerQuietLinks).toBe(0);
    expect(metrics!.footerRightGap).toBeGreaterThanOrEqual(20);
    expect(metrics!.footerRightGap).toBeLessThanOrEqual(24);
    expect(dialog.locator('.modal-body [data-testid="save-project-settings"]')).toHaveCount(0);
    await expect(dialog.locator('.modal-foot [data-testid="save-project-settings"]')).toBeVisible();
    expect(metrics!.closeText).toBe('');
    expect(metrics!.closeHasIcon).toBe(true);
    expect(metrics!.closeUsesSharedStyle).toBe(true);
  });
});
