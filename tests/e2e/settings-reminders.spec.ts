import { expect, test, type Page } from '@playwright/test';
import { appToast, openReminders, openSettings, readConnector, readSettings } from './helpers';

const SKILL_TOKEN = 'story-clarify';

function skillPackage(version: string, marker: string): string {
  return JSON.stringify({
    skillId: SKILL_TOKEN,
    version,
    entry: 'SKILL.md',
    files: {
      'SKILL.md': `# Story Clarify v${version}\n\n${marker}\n`,
      'references/checklist.md': `- ${marker}\n- 核对验证点与范围\n`,
    },
  });
}

async function uploadSkill(page: Page, name: string, content: string): Promise<void> {
  await page.getByTestId('skill-upload-input').setInputFiles({
    name,
    mimeType: 'application/json',
    buffer: Buffer.from(content, 'utf8'),
  });
  await expect(page.getByTestId('skill-upload-dialog')).toBeVisible();
}

test.describe('设置 · 连接器与凭证', () => {
  test('连接器：逐个测试连接均提示成功，展示尾号与 Git push 状态', async ({ page }) => {
    await openSettings(page, 'connectors');
    await expect(page.getByRole('heading', { level: 1, name: '连接器与凭证' })).toBeVisible();
    await expect(page.getByTestId('connectors-section')).toBeVisible();

    await expect(page.getByTestId('connector-feishuProject')).toContainText('已连接');
    await expect(page.getByTestId('connector-feishuProject')).toContainText('尾号 ab12 · 全局 MCP 导入');
    await expect(page.getByTestId('connector-feishuDoc')).toContainText('OpenAPI · chenzhihui');
    await expect(page.getByTestId('connector-yunxiao')).toContainText('Git push ✓');
    await expect(page.getByTestId('connector-github')).toContainText('Git push ✓');
    await expect(page.getByTestId('connector-agents')).toContainText('Code Agent');
    await expect(page.getByTestId('connector-agents')).toContainText('配置指引');
    await expect(page.getByTestId('connector-agents')).toContainText('可用 3/3');
    const verifyFeishu = page.getByTestId('verify-connector-feishuProject');
    await expect(verifyFeishu).toHaveAttribute('data-glass-host', '');
    await expect(verifyFeishu).toHaveClass(/fsp-gbtn-clear/);
    await expect(page.getByTestId('connector-apifox')).toContainText('已连接');
    await expect(page.getByTestId('connector-apifox')).toContainText('MCP 可用');

    const connectors: Array<[string, string]> = [
      ['feishuProject', '飞书项目'],
      ['feishuDoc', '飞书云文档'],
      ['apifox', 'Apifox MCP'],
      ['yunxiao', '云效 Codeup'],
      ['github', 'GitHub'],
    ];
    for (const [kind, label] of connectors) {
      await page.getByTestId(`verify-connector-${kind}`).click();
      const toastPattern = new RegExp(`${label}\\s*连接正常`);
      await expect(appToast(page, toastPattern)).toBeVisible();
      await expect(page.getByTestId(`connector-${kind}`)).toContainText('已连接');
    }

    // 侧边导航切换到全局自检配置 / 提醒设置
    await page.locator('nav.setting-nav').getByRole('link', { name: '全局自检配置' }).click();
    await expect(page.getByTestId('self-check-section')).toBeVisible();
    await expect(page).toHaveURL(/#\/settings\/self-check$/);
    await page.locator('nav.setting-nav').getByRole('link', { name: '提醒设置' }).click();
    await expect(page.getByTestId('reminder-toggle-section')).toBeVisible();
    await expect(page).toHaveURL(/#\/settings\/reminders$/);
  });

  test('配置凭证：保存后更新脱敏尾号与状态，弹窗关闭', async ({ page }) => {
    await openSettings(page, 'connectors');
    await page.getByTestId('configure-connector-github').click();
    const dialog = page.getByTestId('credential-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAttribute('role', 'dialog');
    await expect(dialog).toContainText('GitHub · 连接配置');
    await expect(page.getByTestId('credential-save')).toBeDisabled();
    await expect(dialog).toContainText('当前已配置（尾号 4c8e）；保存新值会覆盖。');

    await page.getByTestId('credential-value').fill('ghp_e2e_secret_token_9z3k');
    await expect(page.getByTestId('credential-save')).toBeEnabled();
    await page.getByTestId('credential-save').click();
    await expect(dialog).toBeHidden();
    await expect(appToast(page, '凭证已保存')).toBeVisible();

    const connector = await readConnector(page, 'github');
    expect(connector?.configured).toBe(true);
    expect(connector?.status).toBe('connected');
    expect(connector?.tail).toBe('9z3k');
    expect(connector?.message).toBe('已保存，等待测试连接');
    // 敏感值不回显
    await expect(page.locator('body')).not.toContainText('ghp_e2e_secret_token_9z3k');

    await page.getByTestId('verify-connector-github').click();
    await expect(appToast(page, 'GitHub 连接正常')).toBeVisible();
    expect((await readConnector(page, 'github'))?.apiOk).toBe(true);
  });

  test('empty 状态：未配置连接器可从全局 MCP 导入飞书项目凭证', async ({ page }) => {
    await openSettings(page, 'connectors', 'empty');
    await expect(page.getByTestId('connector-feishuProject')).toContainText('未配置');
    await expect(page.getByTestId('connector-feishuDoc')).toContainText('未配置');
    await expect(page.getByTestId('connector-agents')).toContainText('Code Agent');
    await expect(page.getByTestId('connector-apifox')).toContainText('未配置');

    await page.getByTestId('configure-connector-feishuProject').click();
    const dialog = page.getByTestId('credential-dialog');
    await expect(dialog).toContainText('从全局 MCP 导入');
    await page.getByTestId('credential-import-global').click();
    await expect(dialog).toBeHidden();
    await expect(page.getByTestId('connector-feishuProject')).toContainText('已连接');
    await expect(page.getByTestId('connector-feishuProject')).toContainText('尾号 ab12 · 全局 MCP 导入');
    await expect(appToast(page, '已导入全局飞书项目 Token')).toBeVisible();

    const connector = await readConnector(page, 'feishuProject');
    expect(connector?.configured).toBe(true);
    expect(connector?.tail).toBe('ab12');
    await expect(page.getByTestId('connector-feishuDoc')).toContainText('未配置');
  });

  test('飞书云文档与飞书项目分开配置：说明两种凭证差异、提供官方文档链接并支持导入全局 OpenAPI MCP', async ({
    page,
  }) => {
    await openSettings(page, 'connectors', 'empty');
    await expect(page.getByTestId('connector-feishuDoc')).toContainText('需单独配置飞书云文档凭证');
    await page.getByTestId('configure-connector-feishuDoc').click();
    const dialog = page.getByTestId('credential-dialog');
    await expect(dialog).toContainText('飞书云文档 · 连接配置');
    await expect(dialog).not.toContainText('为什么不能复用飞书项目 MCP');
    await expect(dialog).toContainText('从全局 OpenAPI MCP 导入');
    await expect(dialog).not.toContainText('云效 / GitHub 的 API token');

    const links = dialog.getByRole('link');
    await expect(links).toHaveCount(3);
    const hrefs = await links.evaluateAll((nodes) => nodes.map((node) => node.getAttribute('href') ?? ''));
    expect(hrefs.some((href) => href.includes('open.feishu.cn/document'))).toBe(true);
    expect(hrefs.some((href) => href.includes('16c6475a'))).toBe(true);
    for (const node of await links.all()) {
      await expect(node).toHaveAttribute('target', '_blank');
      await expect(node).toHaveAttribute('rel', 'noreferrer');
    }

    // 手动填写 App ID / App Secret：两个字段都齐全后才能保存
    await expect(page.getByTestId('credential-save')).toBeDisabled();
    await page.getByTestId('credential-app-id').fill('cli_e2e_app_1234');
    await expect(page.getByTestId('credential-save')).toBeDisabled();
    await page.getByTestId('credential-app-secret').fill('e2e-app-secret-5678');
    await expect(page.getByTestId('credential-save')).toBeEnabled();
    await page.getByTestId('credential-save').click();
    await expect(dialog).toBeHidden();
    await expect(appToast(page, '凭证已保存')).toBeVisible();
    await expect(page.getByTestId('connector-feishuDoc')).toContainText('飞书开放平台应用 · App ID 尾号 1234');

    // 从全局 OpenAPI MCP（本机 lark-mcp）导入
    await page.getByTestId('configure-connector-feishuDoc').click();
    await page.getByTestId('credential-import-global').click();
    await expect(dialog).toBeHidden();
    await expect(appToast(page, '已导入全局飞书开放平台应用凭证')).toBeVisible();
    await expect(page.getByTestId('connector-feishuDoc')).toContainText('飞书开放平台应用 · App ID 尾号 lark');
  });

  test('云效 / GitHub 配置按官方方式展示并提供文档链接，Code Agent 配置指引弹窗从设置页打开', async ({ page }) => {
    await openSettings(page, 'connectors');

    const connectorCases = [
      {
        kind: 'yunxiao',
        title: '云效 Codeup · 连接配置',
        text: '代码仓库：只读',
        host: 'help.aliyun.com',
      },
      {
        kind: 'github',
        title: 'GitHub · 连接配置',
        text: 'Pull requests: Read and write',
        host: 'docs.github.com',
      },
    ] as const;

    for (const item of connectorCases) {
      await page.getByTestId(`configure-connector-${item.kind}`).click();
      const dialog = page.getByTestId('credential-dialog');
      await expect(dialog).toContainText(item.title);
      await expect(dialog).toContainText(item.text);
      const hrefs = await dialog
        .locator('a')
        .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('href') ?? ''));
      expect(hrefs.some((href) => href.includes(item.host))).toBe(true);
      await page.getByTestId('credential-cancel').click();
      await expect(dialog).toBeHidden();
    }
    await expect(page.getByTestId('configure-agent')).toBeVisible();
    await expect(page.getByTestId('connector-agents')).toBeVisible();
    await expect(page.getByTestId('connector-agents')).toContainText('可用 3/3');
    await expect(page.getByTestId('agent-status-codex')).toHaveCount(0);
    await page.getByTestId('configure-agent').click();
    await expect(page.getByTestId('agent-config-dialog')).toBeVisible();
    await expect(page.getByTestId('agent-config-dialog')).toContainText('Code Agent · 配置指引');
    const closeBox = await page.getByTestId('agent-config-close').boundingBox();
    const dialogBox = await page.getByTestId('agent-config-dialog').boundingBox();
    expect(closeBox).not.toBeNull();
    expect(dialogBox).not.toBeNull();
    expect((closeBox?.x ?? 0) + (closeBox?.width ?? 0)).toBeGreaterThan(
      (dialogBox?.x ?? 0) + (dialogBox?.width ?? 0) - 80,
    );
    await page.getByTestId('agent-config-close').click();
    await expect(page.getByTestId('agent-config-dialog')).toBeHidden();
  });

  test('布局回归：内容区更宽、连接器操作按钮字号不低于 12px 且无横向溢出', async ({ page }) => {
    await openSettings(page, 'connectors');
    const metrics = await page.evaluate(() => {
      const content = document.querySelector<HTMLElement>('.fsp-root .content');
      const action = document.querySelector<HTMLElement>('[data-testid="configure-connector-github"]');
      return {
        contentWidth: content?.getBoundingClientRect().width ?? 0,
        actionFontSize: action ? Number.parseFloat(getComputedStyle(action).fontSize) : 0,
        overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      };
    });
    expect(metrics.contentWidth).toBeGreaterThan(1300);
    expect(metrics.actionFontSize).toBeGreaterThanOrEqual(12);
    expect(metrics.overflowX).toBeLessThanOrEqual(1);
  });
});

test.describe('设置 · 内置技能', () => {
  test('列表展示 6 个技能与生效版本；非法包与错误 skillId 均被校验拦截', async ({ page }) => {
    await openSettings(page, 'skills');
    const section = page.getByTestId('skills-section');
    await expect(page.getByRole('heading', { level: 1, name: '内置技能' })).toBeVisible();
    await expect(page.getByTestId('page-header')).toContainText('1 个覆盖生效');
    await expect(section.locator('.skill-card')).toHaveCount(6);
    await expect(page.getByTestId('skill-story-clarify')).toContainText('v1.4.0');
    await expect(page.getByTestId('skill-story-clarify')).toContainText('上传覆盖');
    await expect(page.getByTestId('skill-api-apifox')).toContainText('v1.2.0');
    await expect(page.getByTestId('skill-api-apifox')).toContainText('内置默认');

    // 非 JSON 文件
    await uploadSkill(page, 'bad.json', '{ not-json');
    const dialog = page.getByTestId('skill-upload-dialog');
    await expect(dialog).toContainText('校验未通过');
    await expect(dialog).toContainText('技能包不是合法的 JSON 文件');
    await expect(page.getByTestId('skill-upload-confirm')).toBeDisabled();
    await page.getByTestId('skill-upload-cancel').click();
    await expect(dialog).toBeHidden();

    // 合法 JSON 但 skillId 不在目录内
    await uploadSkill(
      page,
      'unknown-skill.json',
      JSON.stringify({
        skillId: 'not-a-builtin',
        version: '1.0.0',
        entry: 'SKILL.md',
        files: { 'SKILL.md': '# unknown' },
      }),
    );
    await expect(dialog).toContainText('校验未通过');
    await expect(dialog).toContainText('skillId 不匹配：只能覆盖六个内置技能之一');
    await expect(page.getByTestId('skill-upload-confirm')).toBeDisabled();
    await page.getByTestId('skill-upload-cancel').click();
    await expect(dialog).toBeHidden();

    // 当前生效版本未被替换
    await expect(page.getByTestId('skill-story-clarify')).toContainText('v1.4.0');
  });

  test('上传覆盖 1.5.0 → 预览差异 → 确认 → 编辑 → 再上传 1.6.0', async ({ page }) => {
    await openSettings(page, 'skills');
    const row = page.getByTestId('skill-story-clarify');
    const dialog = page.getByTestId('skill-upload-dialog');

    // Each skill is a card: icon-only edit and upload override; view and old upload zone are gone.
    await expect(page.getByTestId('skill-upload-button')).toHaveCount(0);
    await expect(row.getByTestId('skill-view-story-clarify')).toHaveCount(0);
    await expect(row.getByTestId('skill-edit-story-clarify')).toBeVisible();
    await expect(row.getByTestId('skill-edit-story-clarify')).toHaveAttribute('aria-label', '编辑');
    await expect(row.getByTestId('skill-edit-story-clarify')).not.toContainText('编辑');
    await expect(row.getByTestId('skill-upload-story-clarify')).toBeVisible();

    // 上传 1.5.0：预览显示版本、文件差异与新增/修改状态
    await uploadSkill(page, 'story-clarify-1.5.0.json', skillPackage('1.5.0', 'E2E marker 1.5.0'));
    await expect(dialog).toContainText('版本 v1.5.0（当前生效 v1.4.0）');
    await expect(dialog).toContainText('校验通过');
    await expect(dialog).toContainText('新增 1 个文件，修改 1 个文件，未变 0 个文件');
    await expect(dialog.locator('.diff-row')).toHaveCount(2);
    const skillMdRow = dialog.locator('.diff-row').filter({ hasText: 'SKILL.md' });
    await expect(skillMdRow).toContainText('修改');
    await expect(skillMdRow).toContainText('M');
    const checklistRow = dialog.locator('.diff-row').filter({ hasText: 'references/checklist.md' });
    await expect(checklistRow).toContainText('新增');
    await expect(checklistRow).toContainText('+');
    await expect(page.getByTestId('skill-upload-confirm')).toBeEnabled();
    await page.getByTestId('skill-upload-confirm').click();
    await expect(dialog).toBeHidden();
    await expect(appToast(page, '内置技能已覆盖')).toBeVisible();
    await expect(row).toContainText('v1.5.0');
    await expect(row.locator('.chip')).toHaveText(['上传覆盖']);
    await expect(row).toContainText('内置 v1.3.0');

    // 编辑当前生效版本 → 自动生成下一个补丁版本
    await page.getByTestId(`skill-edit-${SKILL_TOKEN}`).click();
    const editDialog = page.getByTestId('skill-edit-dialog');
    await expect(editDialog).toBeVisible();
    const editor = editDialog.getByTestId('skill-edit-content');
    await expect(editor).toHaveValue(/E2E marker 1.5.0/);
    await editor.fill('# Story Clarify 编辑后的内容\n\n- 核对验证点与范围\n');
    await page.getByTestId('skill-edit-save').click();
    await expect(editDialog).toBeHidden();
    await expect(appToast(page, '技能内容已保存')).toBeVisible();
    await expect(row).toContainText('v1.5.1');
    await expect(row.locator('.chip')).toHaveText(['上传覆盖']);
    await expect(page.getByTestId(`skill-restore-${SKILL_TOKEN}`)).toHaveCount(0);
    await expect(page.getByTestId(`skill-rollback-${SKILL_TOKEN}`)).toHaveCount(0);

    // 再上传 1.6.0，最新上传覆盖生效
    await uploadSkill(page, 'story-clarify-1.6.0.json', skillPackage('1.6.0', 'E2E marker 1.6.0'));
    await expect(dialog).toContainText('版本 v1.6.0（当前生效 v1.5.1）');
    await page.getByTestId('skill-upload-confirm').click();
    await expect(dialog).toBeHidden();
    await expect(row).toContainText('v1.6.0');
  });
});

test.describe('设置 · 全局自检配置', () => {
  test('保存全局自检提示词与最大轮次；非法轮次被拦截；可恢复内置默认', async ({ page }) => {
    await openSettings(page, 'self-check');
    await expect(page.getByRole('heading', { level: 1, name: '全局自检配置' })).toBeVisible();
    const prompt = page.getByTestId('global-selfcheck-prompt');
    const rounds = page.getByTestId('selfcheck-max-rounds');
    await expect(prompt).toHaveValue(/检查需求边界、验证点、组件与类型规范/);
    await expect(rounds).toHaveValue('3');

    await prompt.fill('E2E 全局自检提示词：检查边界与验证点。');
    await rounds.fill('5');
    await page.getByTestId('save-global-defaults').click();
    await expect(appToast(page, '设置已保存')).toBeVisible();
    await expect(prompt).toHaveValue('E2E 全局自检提示词：检查边界与验证点。');
    await expect(rounds).toHaveValue('5');
    let settings = await readSettings(page);
    expect(settings.globalSelfCheckPrompt).toBe('E2E 全局自检提示词：检查边界与验证点。');
    expect(settings.selfCheckMaxRounds).toBe(5);

    // 最大轮次越界：提示错误并禁用保存
    await rounds.fill('11');
    await expect(page.getByTestId('self-check-section')).toContainText('最大轮次必须是 1–10 的整数');
    await expect(page.getByTestId('save-global-defaults')).toBeDisabled();
    await rounds.fill('5');
    await expect(page.getByTestId('save-global-defaults')).toBeEnabled();

    // 恢复内置默认：清空自定义提示词，轮次保持不变
    await page.getByTestId('restore-global-defaults').click();
    await expect(prompt).toHaveValue('');
    await expect(appToast(page, '设置已保存').last()).toBeVisible();
    settings = await readSettings(page);
    expect(settings.globalSelfCheckPrompt).toBeNull();
    expect(settings.selfCheckMaxRounds).toBe(5);

    // 留空保存也回退内置模板
    await prompt.fill('临时提示词');
    await rounds.fill('2');
    await page.getByTestId('save-global-defaults').click();
    await expect(rounds).toHaveValue('2');
    expect((await readSettings(page)).selfCheckMaxRounds).toBe(2);
    await prompt.fill('');
    await page.getByTestId('save-global-defaults').click();
    await expect(prompt).toHaveValue('');
    expect((await readSettings(page)).globalSelfCheckPrompt).toBeNull();
  });

  test('提醒总开关：默认关闭后提醒页同步、测试通知不弹；重新开启后测试通知弹强提醒并可直达节点', async ({ page }) => {
    await openSettings(page, 'reminders');
    await expect(page.getByRole('heading', { level: 1, name: '提醒设置' })).toBeVisible();
    const toggle = page.getByTestId('reminder-toggle-section').getByRole('switch');
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
    await expect(page.getByTestId('reminder-toggle-section')).toContainText('已关闭');
    await expect(appToast(page, '阶段强提醒已关闭')).toBeVisible();
    expect((await readSettings(page)).notificationsEnabled).toBe(false);

    await page.getByTestId('reminder-toggle-section').getByRole('button', { name: '打开提醒中心 →' }).click();
    await expect(page).toHaveURL(/#\/reminders$/);
    await expect(page.getByTestId('page-header')).toContainText('强提醒已关闭');
    const rows = page.locator('[data-testid^="notification-ntf-"]');
    await expect(rows).toHaveCount(4);

    // 关闭状态下发送测试通知：不产生记录与强提醒
    await page.getByTestId('send-test-notification').click();
    await expect(appToast(page, '阶段强提醒已关闭，未发送通知')).toBeVisible();
    await expect(page.getByTestId('strong-toast')).toHaveCount(0);
    await expect(rows).toHaveCount(4);

    // 在提醒页重新开启
    const remindersToggle = page.getByRole('switch');
    await expect(remindersToggle).toHaveAttribute('aria-checked', 'false');
    await remindersToggle.click();
    await expect(remindersToggle).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByTestId('page-header')).toContainText('强提醒已开启');
    await expect(appToast(page, '阶段强提醒已开启')).toBeVisible();
    expect((await readSettings(page)).notificationsEnabled).toBe(true);

    await page.getByTestId('send-test-notification').click();
    const toast = page.getByTestId('strong-toast');
    await expect(toast).toBeVisible();
    await expect(toast).toContainText('需求领航员 · 测试通知');
    await expect(rows).toHaveCount(5);
    await expect(rows.first()).toContainText('需求领航员 · 测试通知');
    await expect(rows.first()).toHaveAttribute('data-unread', 'true');

    await toast.getByTestId('reminder-action').click();
    await expect(toast).toBeHidden();
    await expect(page).toHaveURL(/#\/projects\/p-panda\/iterations\/it-712374811\/clarify$/);
    await expect(page.getByTestId('node-view')).toHaveAttribute('data-node', 'clarify');
    await expect(page.getByTestId('task-list')).toBeVisible();
  });
});

test.describe('提醒中心', () => {
  test('列出 4 条通知、标记全部已读，点击记录直达对应流程节点', async ({ page }) => {
    await openReminders(page, 'clarify');
    await expect(page.getByRole('heading', { level: 1, name: '阶段强提醒' })).toBeVisible();
    await expect(page.getByTestId('page-header')).toContainText('强提醒已开启');

    const rows = page.locator('[data-testid^="notification-ntf-"]');
    await expect(rows).toHaveCount(4);
    await expect(page.getByTestId('notification-ntf-1')).toContainText('页面设计已完成，等待你审批');
    await expect(page.getByTestId('notification-ntf-1')).toContainText(
      'panda-claw-web · #712374811 商品筛选与 SKU 弹窗',
    );
    await expect(page.getByTestId('notification-ntf-1')).toHaveAttribute('data-unread', 'true');
    await expect(page.getByTestId('notification-ntf-2')).toHaveAttribute('data-unread', 'true');
    await expect(page.getByTestId('notification-ntf-3')).toHaveAttribute('data-unread', 'false');
    await expect(page.getByTestId('notification-ntf-4')).toHaveAttribute('data-unread', 'false');

    // 标记全部已读
    await page.getByTestId('mark-all-read').click();
    await expect(page.getByTestId('mark-all-read')).toBeDisabled();
    for (const id of ['ntf-1', 'ntf-2', 'ntf-3', 'ntf-4']) {
      await expect(page.getByTestId(`notification-${id}`)).toHaveAttribute('data-unread', 'false');
    }
    await expect(appToast(page, '全部提醒已标为已读')).toBeVisible();

    // 点击一条回收通知 → 对应迭代的 recovery 节点
    await page.getByTestId('notification-ntf-4').click();
    await expect(page).toHaveURL(/#\/projects\/p-panda\/iterations\/it-712374801\/recovery$/);
    await expect(page.getByTestId('node-view')).toHaveAttribute('data-node', 'recovery');
    await expect(page.getByRole('heading', { level: 1, name: '报表导出' })).toBeVisible();
    await expect(page.getByTestId('recovery-card-prefix')).toBeVisible();
    await expect(page.getByTestId('recovery-skipped-banner')).toHaveCount(0);
  });

  test('发送测试通知：强提醒出现；稍后处理关闭并已读，查看跳转到节点', async ({ page }) => {
    await openReminders(page, 'clarify');
    const rows = page.locator('[data-testid^="notification-ntf-"]');
    await expect(rows).toHaveCount(4);
    await expect(page.getByTestId('strong-toast')).toHaveCount(0);

    // 第一次：稍后处理 → 关闭提醒、标记已读、留在提醒中心
    await page.getByTestId('send-test-notification').click();
    const toast = page.getByTestId('strong-toast');
    await expect(toast).toBeVisible();
    await expect(toast).toHaveAttribute('role', 'alert');
    await expect(toast).toContainText('需求领航员 · 测试通知');
    await expect(toast).toContainText('这是一条测试强提醒，点击可回到对应流程节点。');
    await expect(rows).toHaveCount(5);
    await expect(rows.first()).toContainText('需求领航员 · 测试通知');
    await expect(rows.first()).toHaveAttribute('data-unread', 'true');
    await toast.getByTestId('reminder-later').click();
    await expect(toast).toBeHidden();
    await expect(page).toHaveURL(/#\/reminders$/);
    await expect(rows.first()).toHaveAttribute('data-unread', 'false');

    // 第二次：查看 → 关闭提醒并跳转到工作台对应节点
    await page.getByTestId('send-test-notification').click();
    await expect(toast).toBeVisible();
    await expect(rows).toHaveCount(6);
    await toast.getByTestId('reminder-action').click();
    await expect(toast).toBeHidden();
    await expect(page).toHaveURL(/#\/projects\/p-panda\/iterations\/it-712374811\/clarify$/);
    await expect(page.getByTestId('node-view')).toHaveAttribute('data-node', 'clarify');
    await expect(page.getByTestId('node-view')).toHaveAttribute('data-visual', 'waiting');
    await expect(page.getByTestId('approve-all-tasks')).toBeEnabled();
  });

  test('empty 状态：提醒中心展示空态，全部已读按钮禁用', async ({ page }) => {
    await openReminders(page, 'clarify', { state: 'empty' });
    await expect(page.getByTestId('notification-center')).toContainText('还没有提醒记录');
    await expect(page.getByTestId('mark-all-read')).toBeDisabled();
    await expect(page.locator('[data-testid^="notification-ntf-"]')).toHaveCount(0);
  });
});
