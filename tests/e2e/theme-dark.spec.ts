import { expect, test, type Page } from '@playwright/test';
import { goto } from './helpers';

function rgbLuminance(color: string): number {
  const srgb = /color\(srgb\s+([^)]+)\)/.exec(color);
  if (srgb) {
    const [r, g, b] = srgb[1]!
      .trim()
      .split(/\s+/)
      .map((part) => Number.parseFloat(part) * 255);
    return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0);
  }
  const match = /rgba?\(([^)]+)\)/.exec(color);
  if (!match) return 255;
  const [r, g, b] = match[1]!.split(',').map((part) => Number.parseFloat(part.trim()));
  return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0);
}

async function rootTheme(page: Page) {
  return page.evaluate(() => {
    const root = document.querySelector<HTMLElement>('.fsp-root');
    const card = document.querySelector<HTMLElement>('[data-testid="project-settings-card"]');
    const crumb = document.querySelector<HTMLElement>('.crumb-home');
    return {
      htmlTheme: document.documentElement.getAttribute('data-theme'),
      htmlAppearance: document.documentElement.getAttribute('data-appearance'),
      rootScheme: root ? getComputedStyle(root).colorScheme : null,
      cardBg: card ? getComputedStyle(card).backgroundColor : null,
      crumbBg: crumb ? getComputedStyle(crumb).backgroundColor : null,
      crumbColor: crumb ? getComputedStyle(crumb).color : null,
    };
  });
}

test.describe('外观 · Liquid Glass v4 dark mode 桥接', () => {
  test('dark 主题写入 data-theme / data-appearance，玻璃面板与面包屑胶囊跟随深色 token', async ({ page }) => {
    await goto(page, 'clarify', '#/projects/p-panda', { theme: 'dark' });
    await page.getByTestId('project-settings-card').waitFor();
    const dark = await rootTheme(page);
    expect(dark.htmlTheme).toBe('dark');
    expect(dark.htmlAppearance).toBe('dark');
    expect(dark.rootScheme).toBe('dark');
    expect(rgbLuminance(dark.cardBg ?? '')).toBeLessThan(70);
    expect(dark.crumbBg).not.toBe('rgba(255, 255, 255, 0.62)');
    expect(rgbLuminance(dark.crumbBg ?? '')).toBeLessThan(100);
    expect(rgbLuminance(dark.crumbColor ?? '')).toBeGreaterThan(100);
  });

  test('GlassDialog 与 GlassSelect 在 dark 下使用 kit 的深色玻璃，不退回白底', async ({ page }) => {
    await goto(page, 'clarify', '#/settings/connectors', { theme: 'dark' });
    await page.getByTestId('configure-agent').click();
    const dialog = page.getByTestId('agent-config-dialog');
    await expect(dialog).toBeVisible();
    const dialogTheme = await dialog.evaluate((el) => {
      const style = getComputedStyle(el);
      return { hasGlassCanvas: Boolean(el.querySelector(':scope > canvas')), scheme: style.colorScheme };
    });
    expect(dialogTheme.hasGlassCanvas).toBe(true);
    expect(dialogTheme.scheme).toBe('dark');
    await page.getByTestId('agent-config-close').click();
    await expect(dialog).toBeHidden();

    // The transparent native select overlay sits over the real kit GlassSelect trigger.
    await goto(page, 'clarify', '#/projects/p-panda', { theme: 'dark' });
    await page.getByTestId('open-project-settings').click();
    const trigger = page.locator('[data-testid="project-settings-drawer"] [data-slot="select-trigger"]');
    await expect(trigger).toBeVisible();
    expect(await trigger.evaluate((el) => Boolean(el.querySelector('canvas')))).toBe(true);
    await page.keyboard.press('Escape');
  });

  test('light 主题恢复 light 标记，不残留 dark', async ({ page }) => {
    await goto(page, 'clarify', '#/projects', { theme: 'light' });
    const light = await page.evaluate(() => ({
      htmlTheme: document.documentElement.getAttribute('data-theme'),
      htmlAppearance: document.documentElement.getAttribute('data-appearance'),
      rootScheme: getComputedStyle(document.querySelector<HTMLElement>('.fsp-root')!).colorScheme,
    }));
    expect(light.htmlTheme).toBe('light');
    expect(light.htmlAppearance).toBe('light');
    expect(light.rootScheme).toBe('light');
  });
});
