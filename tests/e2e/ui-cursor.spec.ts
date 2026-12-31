import { expect, test, type Page } from '@playwright/test';
import { goto, openProject } from './helpers';

const INTERACTIVE_SELECTOR = [
  'a[href]',
  'button:not(:disabled)',
  'select:not(:disabled)',
  '[role="button"]:not([aria-disabled="true"])',
  '[role="radio"]:not([aria-disabled="true"])',
  '[role="switch"]:not([aria-disabled="true"])',
  '[role="tab"]',
  '[data-slot="select-trigger"]',
].join(',');

async function pointerOffenders(page: Page): Promise<Array<{ tag: string; text: string; cursor: string }>> {
  return page.evaluate((selector) => {
    const root = document.querySelector('[data-testid="story-pilot-app"]');
    if (!root) return [];
    const out: Array<{ tag: string; text: string; cursor: string }> = [];
    for (const el of Array.from(root.querySelectorAll<HTMLElement>(selector))) {
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      const style = getComputedStyle(el);
      if (style.visibility === 'hidden' || style.display === 'none') continue;
      if (style.cursor !== 'pointer') {
        out.push({
          tag: el.tagName.toLowerCase(),
          text: (el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 40),
          cursor: style.cursor,
        });
      }
    }
    return out;
  }, INTERACTIVE_SELECTOR);
}

test.describe('交互反馈 · cursor pointer 自检', () => {
  test('首页、项目详情、设置各分区与提醒中心的可点击控件均为 pointer', async ({ page }) => {
    const routes = [
      { scenario: 'clarify' as const, hash: '#/projects' },
      { scenario: 'clarify' as const, hash: '#/projects/p-panda' },
      { scenario: 'clarify' as const, hash: '#/settings/connectors' },
      { scenario: 'clarify' as const, hash: '#/settings/skills' },
      { scenario: 'clarify' as const, hash: '#/settings/self-check' },
      { scenario: 'clarify' as const, hash: '#/settings/reminders' },
      { scenario: 'clarify' as const, hash: '#/reminders' },
      { scenario: 'clarify' as const, hash: '#/projects/p-panda/wizard?step=1' },
      { scenario: 'clarify' as const, hash: '#/projects/p-panda/wizard?step=2' },
      { scenario: 'clarify' as const, hash: '#/projects/p-panda/iterations/it-712374811/clarify' },
    ];
    for (const route of routes) {
      await goto(page, route.scenario, route.hash);
      expect(await pointerOffenders(page), `可点击但未显示 pointer：${route.hash}`).toEqual([]);
    }
  });

  test('项目设置抽屉、任务抽屉、弹窗与原生选择器覆盖层保持 pointer', async ({ page }) => {
    await openProject(page, 'clarify', 'p-panda');
    await page.getByTestId('open-project-settings').click();
    await expect(page.getByTestId('project-settings-drawer')).toBeVisible();
    expect(await pointerOffenders(page), '项目设置抽屉').toEqual([]);

    // A native <select> overlay lies over the GlassSelect trigger for form/tests, not a visible cursor target.
    const overlays = await page.locator('.fsp-select-native').evaluateAll((nodes) =>
      nodes.map((node) => ({
        cursor: getComputedStyle(node).cursor,
        pointerEvents: getComputedStyle(node).pointerEvents,
      })),
    );
    expect(overlays.length).toBeGreaterThan(0);
    for (const overlay of overlays) expect(overlay).toEqual({ cursor: 'pointer', pointerEvents: 'none' });

    // Inputs are the official GlassInput (kit GlassLayer canvas) and the textarea uses the same
    // kit GlassLayer; every clear action sits inside its input field, not as an external droplet.
    const surfaces = await page.evaluate(() => {
      const drawer = document.querySelector('[data-testid="project-settings-drawer"]');
      if (!drawer) return null;
      const inputs = Array.from(drawer.querySelectorAll<HTMLElement>('.fsp-input[data-glass-host]'));
      const textarea = drawer.querySelector<HTMLElement>('.fsp-glass-textarea[data-glass-host]');
      const clears = inputs.flatMap((host) => {
        const hostBox = host.getBoundingClientRect();
        return Array.from(host.querySelectorAll<HTMLElement>('.fsp-input-clear')).map((button) => {
          const style = getComputedStyle(button);
          const box = button.getBoundingClientRect();
          return {
            background: style.backgroundColor,
            cursor: style.cursor,
            width: Math.round(box.width),
            height: Math.round(box.height),
            inside:
              box.left >= hostBox.left &&
              box.right <= hostBox.right &&
              box.top >= hostBox.top &&
              box.bottom <= hostBox.bottom,
            rightInset: Math.round(hostBox.right - box.right),
          };
        });
      });
      return {
        inputCount: inputs.length,
        inputCanvases: inputs.filter((host) => host.querySelector(':scope > canvas')?.getClientRects().length).length,
        inputSlots: inputs.map((host) => host.getAttribute('data-slot')).filter(Boolean),
        textareaCanvas: Boolean(textarea?.querySelector(':scope > canvas')?.getClientRects().length),
        externalDroplets: drawer.querySelectorAll('[data-glass-drop]').length,
        clears,
      };
    });
    expect(surfaces).not.toBeNull();
    expect(surfaces!.inputCount).toBeGreaterThanOrEqual(4);
    // Every field is drawn by the official kit (GlassInput / GlassLayer), not a CSS-only fake.
    expect(surfaces!.inputCanvases).toBe(surfaces!.inputCount);
    expect(surfaces!.inputSlots).toEqual(Array(surfaces!.inputCount).fill('input-group'));
    expect(surfaces!.textareaCanvas).toBe(true);
    expect(surfaces!.externalDroplets).toBe(0);
    expect(surfaces!.clears.length).toBeGreaterThanOrEqual(4);
    for (const button of surfaces!.clears) {
      expect(button).toMatchObject({ cursor: 'pointer', background: 'rgba(0, 0, 0, 0)', inside: true });
      expect(button.width).toBeLessThanOrEqual(28);
      expect(button.height).toBeLessThanOrEqual(28);
      expect(button.rightInset).toBeGreaterThanOrEqual(4);
    }

    await page.keyboard.press('Escape');
    await goto(page, 'clarify', '#/projects/p-panda/iterations/it-712374811/clarify');
    await page.getByTestId('clarify-task-T-02').locator('button.task-title').click();
    await expect(page.getByTestId('task-drawer')).toBeVisible();
    expect(await pointerOffenders(page), '任务抽屉').toEqual([]);

    await page.getByTestId('drawer-approve-task').click();
    await expect(page.getByTestId('task-drawer')).toBeVisible();
    expect(await pointerOffenders(page), '审批抽屉').toEqual([]);
  });
});
