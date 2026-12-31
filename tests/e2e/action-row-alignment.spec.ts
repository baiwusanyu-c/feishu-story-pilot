import { expect, test, type Page } from '@playwright/test';
import { goto, openProject, openReminders, openSettings, openWorkbench } from './helpers';

const END_ALIGN = ['flex-end', 'flow-end', 'end'];

async function groupMetrics(page: Page, groupSelector: string, containerSelector: string) {
  return page.evaluate(
    ({ groupSelector, containerSelector }) => {
      const group = document.querySelector<HTMLElement>(groupSelector);
      const container = group?.closest<HTMLElement>(containerSelector);
      if (!group || !container) return null;
      const buttons = [...group.querySelectorAll<HTMLElement>('button, a')];
      const rect = container.getBoundingClientRect();
      const style = getComputedStyle(container);
      const contentRight = rect.right - Number.parseFloat(style.paddingRight || '0');
      return {
        justify: getComputedStyle(group).justifyContent,
        gap: buttons.length
          ? Math.round(contentRight - Math.max(...buttons.map((button) => button.getBoundingClientRect().right)))
          : null,
        order: buttons.map((button) => button.getAttribute('data-testid') ?? button.textContent?.trim() ?? ''),
      };
    },
    { groupSelector, containerSelector },
  );
}

function expectTrailing(metrics: Awaited<ReturnType<typeof groupMetrics>>, expectedOrder?: string[]): void {
  expect(metrics).not.toBeNull();
  expect(END_ALIGN).toContain(metrics!.justify);
  expect(Math.abs(metrics!.gap ?? 99)).toBeLessThanOrEqual(2);
  if (expectedOrder) expect(metrics!.order).toEqual(expectedOrder);
}

test.describe('按钮组右对齐', () => {
  test('设置页：配置指引为玻璃主按钮，连接器、自检与提醒操作组靠右', async ({ page }) => {
    await openSettings(page, 'connectors');

    const guide = page.getByTestId('configure-agent');
    await expect(guide).toContainText('配置指引');
    await expect(guide).toHaveAttribute('data-glass-host', '');
    await expect(guide).toHaveClass(/fsp-gbtn-primary/);

    const connectors = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>('[data-testid="connectors-section"] .fsp-connector-actions')].map(
        (group) => {
          const card = group.closest<HTMLElement>('.connector');
          const buttons = [...group.querySelectorAll<HTMLElement>('button')];
          if (!card || buttons.length === 0) return null;
          const rect = card.getBoundingClientRect();
          const style = getComputedStyle(card);
          return {
            count: buttons.length,
            gap: Math.round(
              rect.right -
                Number.parseFloat(style.paddingRight || '0') -
                Math.max(...buttons.map((button) => button.getBoundingClientRect().right)),
            ),
          };
        },
      ),
    );
    expect(connectors).toHaveLength(6);
    expect(connectors.every((item) => item !== null && item.count >= 1 && Math.abs(item.gap) <= 2)).toBe(true);

    await page.locator('nav.setting-nav').getByRole('link', { name: '全局自检配置' }).click();
    await expect(page.getByTestId('self-check-section')).toBeVisible();
    expectTrailing(
      await groupMetrics(
        page,
        '[data-testid="self-check-section"] .side-actions',
        '[data-testid="self-check-section"]',
      ),
      ['restore-global-defaults', 'save-global-defaults'],
    );

    await page.locator('nav.setting-nav').getByRole('link', { name: '提醒设置' }).click();
    await expect(page.getByTestId('reminder-toggle-section')).toBeVisible();
    expectTrailing(
      await groupMetrics(
        page,
        '[data-testid="reminder-toggle-section"] .row.fsp-action-row',
        '[data-testid="reminder-toggle-section"]',
      ),
    );
  });

  test('项目设置 Apifox 与向导操作行靠右，组内次要操作在左', async ({ page }) => {
    await openProject(page, 'clarify');
    await page.getByTestId('open-project-settings').click();
    await page.getByTestId('project-settings-drawer').waitFor();
    await page.getByTestId('project-apifox-section').scrollIntoViewIfNeeded();
    expectTrailing(
      await groupMetrics(
        page,
        '[data-testid="project-apifox-section"] .row.fsp-action-row',
        '[data-testid="project-apifox-section"] .panel-body',
      ),
      ['project-apifox-test', 'project-apifox-save'],
    );

    await goto(page, 'clarify', '#/projects/p-panda/wizard?step=1');
    await expect(page.getByTestId('wizard-step-1')).toBeVisible();
    const wizardFoot = await groupMetrics(page, '.wizard-foot .row', '.wizard-foot');
    expect(wizardFoot).not.toBeNull();
    expect(Math.abs(wizardFoot!.gap ?? 99)).toBeLessThanOrEqual(2);
    const refresh = await page.evaluate(() => {
      const button = document.querySelector<HTMLElement>('[data-testid="wizard-step-1"] .fsp-divider-action');
      const divider = button?.closest<HTMLElement>('.divider-title');
      if (!button || !divider) return null;
      return { gap: Math.round(divider.getBoundingClientRect().right - button.getBoundingClientRect().right) };
    });
    expect(refresh).not.toBeNull();
    expect(Math.abs(refresh!.gap)).toBeLessThanOrEqual(2);
  });

  test('提测、Mock 回收与强提醒按钮组靠右，次要操作在左', async ({ page }) => {
    await openWorkbench(page, 'submit', 'submit');
    expectTrailing(await groupMetrics(page, '.side-actions.fsp-action-row', '.panel-body'), [
      'open-submit-log',
      'create-mr',
    ]);

    await openWorkbench(page, 'recovery', 'recovery');
    expectTrailing(
      await groupMetrics(page, '[data-testid="recovery-card-docs"] .rc-foot', '[data-testid="recovery-card-docs"]'),
    );

    await openReminders(page, 'clarify');
    await page.getByTestId('send-test-notification').click();
    await expect(page.getByTestId('strong-toast')).toBeVisible();
    expectTrailing(await groupMetrics(page, '.toast-actions', '[data-testid="strong-toast"]'), [
      'reminder-later',
      'reminder-action',
    ]);
  });

  test('窄屏：页头、首页与凭据导入按钮仍靠右', async ({ page }) => {
    await page.setViewportSize({ width: 800, height: 1000 });
    await openProject(page, 'clarify');
    expectTrailing(await groupMetrics(page, '.head-actions', '.page-head'));

    await page.setViewportSize({ width: 700, height: 1000 });
    await goto(page, 'clarify', '#/projects');
    await expect(page.getByTestId('pending-panel')).toBeVisible();
    expectTrailing(await groupMetrics(page, '.fsp-home-actions', '.fsp-home-top'));

    await page.setViewportSize({ width: 650, height: 1000 });
    await openSettings(page, 'connectors');
    await page.getByTestId('configure-connector-feishuProject').click();
    const dialog = page.getByTestId('credential-dialog');
    await expect(dialog).toBeVisible();
    const alignSelf = await dialog.evaluate((element) => {
      const button = element.querySelector<HTMLElement>('.fsp-cred-import-btn');
      return button ? getComputedStyle(button).alignSelf : null;
    });
    expect(['flex-end', 'flow-end']).toContain(alignSelf);
  });
});
