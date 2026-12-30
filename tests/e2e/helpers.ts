import { expect, type Locator, type Page } from '@playwright/test';

export const BASE_URL = 'http://127.0.0.1:4173';
export const PROJECT_ID = 'p-panda';
export const ITERATION_ID = 'it-712374811';

export type DemoScenario =
  'clarify' | 'design' | 'api' | 'parallel' | 'implement' | 'accept' | 'self-check' | 'recovery' | 'submit' | 'empty';

export type FlowNodeKey = 'clarify' | 'design' | 'api' | 'implement' | 'accept' | 'self-check' | 'recovery' | 'submit';

export const FLOW_NODES: FlowNodeKey[] = [
  'clarify',
  'design',
  'api',
  'implement',
  'accept',
  'self-check',
  'recovery',
  'submit',
];

export type ExtraQuery = Record<string, string>;

/**
 * Open the preview app with a scenario and hash route and wait until the real App shell has mounted.
 * The scenario is read once during module boot, so every call performs a full page load.
 */
export async function goto(
  page: Page,
  scenario: DemoScenario,
  hash = '#/projects',
  extraQuery: ExtraQuery = {},
): Promise<void> {
  const query = new URLSearchParams({ scenario, ...extraQuery });
  await page.goto(`/?${query.toString()}${hash}`, { waitUntil: 'domcontentloaded' });
  await expect(page.getByTestId('story-pilot-app')).toBeVisible();
}

/** Dismiss the bottom-left strong reminder toast when it is currently on screen. */
export async function dismissToast(page: Page): Promise<void> {
  const toast = page.getByTestId('strong-toast');
  if (await toast.isVisible().catch(() => false)) {
    await toast.getByTestId('reminder-later').click();
    await expect(toast).toBeHidden();
  }
}

/** The app-owned transient toasts rendered by the liquid-glass toaster. */
export function appToast(page: Page, text: string | RegExp): Locator {
  return page.locator('[data-glass-toast]').filter({ hasText: text });
}

export async function openProjects(
  page: Page,
  scenario: DemoScenario = 'clarify',
  extraQuery: ExtraQuery = {},
): Promise<void> {
  await goto(page, scenario, '#/projects', extraQuery);
  await expect(page.getByTestId('pending-panel')).toBeVisible();
}

export async function openProject(
  page: Page,
  scenario: DemoScenario = 'clarify',
  projectId = PROJECT_ID,
): Promise<void> {
  await goto(page, scenario, `#/projects/${projectId}`);
  await expect(page.getByTestId('project-iterations')).toBeVisible();
}

export async function openReminders(
  page: Page,
  scenario: DemoScenario = 'clarify',
  extraQuery: ExtraQuery = {},
): Promise<void> {
  await goto(page, scenario, '#/reminders', extraQuery);
  await expect(page.getByTestId('notification-center')).toBeVisible();
}

export async function openSettings(
  page: Page,
  section: 'connectors' | 'skills' | 'defaults' | 'agents' = 'connectors',
  scenario: DemoScenario = 'clarify',
  extraQuery: ExtraQuery = {},
): Promise<void> {
  await goto(page, scenario, `#/settings/${section}`, extraQuery);
  await expect(page.getByTestId('page-header')).toBeVisible();
}

export async function openWizardFromProject(
  page: Page,
  scenario: DemoScenario = 'clarify',
  projectId = PROJECT_ID,
): Promise<void> {
  await openProject(page, scenario, projectId);
  await page.getByTestId('new-iteration-button').click();
  await expect(page.getByTestId('wizard-step-1')).toBeVisible();
}

export async function openWorkbench(
  page: Page,
  scenario: DemoScenario,
  node?: FlowNodeKey,
  options: { iterationId?: string; projectId?: string; extraQuery?: ExtraQuery } = {},
): Promise<void> {
  const projectId = options.projectId ?? PROJECT_ID;
  const iterationId = options.iterationId ?? ITERATION_ID;
  const hash = `#/projects/${projectId}/iterations/${iterationId}${node ? `/${node}` : ''}`;
  await goto(page, scenario, hash, options.extraQuery);
  await expect(page.getByTestId('node-view')).toBeVisible();
}

/** A node button in the fixed top flow navigator. */
export function flowNode(page: Page, node: FlowNodeKey): Locator {
  return page.locator(`[data-testid="flow-board"] [data-node="${node}"]`);
}

export async function expectFlowVisuals(page: Page, expected: Partial<Record<FlowNodeKey, string>>): Promise<void> {
  for (const [node, visual] of Object.entries(expected) as Array<[FlowNodeKey, string]>) {
    await expect(flowNode(page, node)).toHaveAttribute('data-visual', visual);
  }
}

export async function expectNodeView(page: Page, node: FlowNodeKey, visual?: string): Promise<void> {
  const view = page.getByTestId('node-view');
  await expect(view).toHaveAttribute('data-node', node);
  if (visual) await expect(view).toHaveAttribute('data-visual', visual);
}

/** Click a flow node and assert the view switched; the flow state itself must not change. */
export async function clickFlowNode(page: Page, node: FlowNodeKey): Promise<void> {
  await flowNode(page, node).click();
  await expect(page.getByTestId('node-view')).toHaveAttribute('data-node', node);
}

export function taskRow(page: Page, testId: string): Locator {
  return page.getByTestId(testId);
}

/** Open a task row's title affordance (the keyboard-reachable "查看" equivalent). */
export async function openTaskDetail(page: Page, rowTestId: string, expectedMode: string = 'detail'): Promise<void> {
  const row = taskRow(page, rowTestId);
  await row.locator('button.task-title').click();
  await expectTaskDrawer(page, expectedMode);
}

export function taskDrawer(page: Page): Locator {
  return page.getByTestId('task-drawer');
}

export async function expectTaskDrawer(page: Page, mode?: string): Promise<void> {
  await expect(taskDrawer(page)).toBeVisible();
  if (mode) await expect(page.getByTestId('task-drawer-mode')).toHaveAttribute('data-mode', mode);
}

export async function closeTaskDrawerWithEsc(page: Page): Promise<void> {
  await page.keyboard.press('Escape');
  await expect(taskDrawer(page)).toBeHidden();
}

/** Press Tab until the element matching `selector` owns focus. */
export async function tabUntilFocused(page: Page, selector: string, maxPresses = 40): Promise<void> {
  for (let index = 0; index < maxPresses; index += 1) {
    await page.keyboard.press('Tab');
    const focused = await page.evaluate((sel) => document.activeElement?.matches(sel) ?? false, selector);
    if (focused) return;
  }
  throw new Error(`Tab did not reach ${selector} within ${maxPresses} presses`);
}

/**
 * Choose a radio option inside a radiogroup by clicking its visible label
 * (the native input is a 1px visually-hidden control; e.g. 验证通过 / 验证不通过 / 退回修改).
 */
export async function chooseRadio(page: Page, groupName: string, optionLabel: string): Promise<void> {
  const group = page.getByRole('radiogroup', { name: groupName });
  await group.getByText(optionLabel, { exact: true }).click();
  await expect(group.getByRole('radio', { name: optionLabel, exact: true })).toBeChecked();
}

export interface SnapshotConnector {
  kind: string;
  configured: boolean;
  status: string;
  tail: string | null;
  detail: string | null;
  message: string | null;
  apiOk: boolean | null;
  gitPushOk: boolean | null;
}

/**
 * Read the in-memory mock snapshot exposed by `src/client/dev/main.tsx`
 * (`window.__storyPilotApi`) for values the UI does not render (e.g. the masked credential tail).
 */
export async function readConnector(page: Page, kind: string): Promise<SnapshotConnector | null> {
  return page.evaluate((connectorKind) => {
    const exposed = (
      window as unknown as {
        __storyPilotApi?: { getSnapshot: () => { settings: { connectors: SnapshotConnector[] } } };
      }
    ).__storyPilotApi;
    return exposed?.getSnapshot().settings.connectors.find((item) => item.kind === connectorKind) ?? null;
  }, kind);
}

export async function readSettings(
  page: Page,
): Promise<{ notificationsEnabled: boolean; globalSelfCheckPrompt: string | null; selfCheckMaxRounds: number }> {
  return page.evaluate(() => {
    const exposed = (
      window as unknown as {
        __storyPilotApi?: {
          getSnapshot: () => {
            settings: {
              notificationsEnabled: boolean;
              globalSelfCheckPrompt: string | null;
              selfCheckMaxRounds: number;
            };
          };
        };
      }
    ).__storyPilotApi;
    const settings = exposed!.getSnapshot().settings;
    return {
      notificationsEnabled: settings.notificationsEnabled,
      globalSelfCheckPrompt: settings.globalSelfCheckPrompt,
      selfCheckMaxRounds: settings.selfCheckMaxRounds,
    };
  });
}

export interface SnapshotIteration {
  stage: string;
  status: string;
  agent: string;
  developmentBranch: string;
  targetBranch: string;
  workItemId: string;
  title: string;
  config: {
    agent: string;
    developmentBranch: string;
    targetBranch: string;
    apiSource: string;
    apiMode: string;
    apiLocation: string | null;
    mockPrefix: string;
    realPrefix: string;
    referenceFiles: string[];
  };
  stages: Record<
    string,
    | {
        status?: string;
        round?: number;
        designs?: Array<{ taskId: string; version: number; approved: boolean }>;
        questions?: Array<{ id: string; status?: string; answer?: string }>;
      }
    | undefined
  >;
  tasks: Array<{
    taskId: string;
    approval: string;
    version: number;
    unlocked?: boolean;
    title: string;
    acceptance?: { status?: string; feedback?: string | null } | null;
    execution?: { status?: string; reworkCount?: number; commits?: number } | null;
    selfCheck?: { status?: string; prompt?: string | null; source?: string; rounds?: unknown[] } | null;
  }>;
  recovery?: { status?: string; action?: string | null } | null;
  submit?: { status?: string; mr?: { id?: string; url?: string; number?: number } | null } | null;
}

export async function readIteration(page: Page, iterationId = ITERATION_ID): Promise<SnapshotIteration> {
  return page.evaluate((id) => {
    const exposed = (window as unknown as { __storyPilotApi?: { getSnapshot: () => { iterations: unknown[] } } })
      .__storyPilotApi;
    return exposed!.getSnapshot().iterations.find((item) => (item as { id: string }).id === id) as SnapshotIteration;
  }, iterationId);
}

/** Fill the wizard through all four steps and submit. Returns the new iteration's id. */
export async function fillWizardAndSubmit(
  page: Page,
  options: {
    storyId: string;
    prdUrl: string;
    agent?: 'codex' | 'claude' | 'dsh';
    developmentBranch?: string;
    targetBranch?: string;
    apiSource?: 'apifox' | 'yunxiao' | 'local-md' | 'feishu-doc' | 'infer';
    apiMode?: 'mock' | 'real';
    apiLocation?: string;
    referenceFiles?: string[];
  },
): Promise<void> {
  const {
    storyId,
    prdUrl,
    agent = 'claude',
    developmentBranch = 'main',
    targetBranch = 'qa',
    apiSource = 'feishu-doc',
    apiMode = 'real',
    apiLocation = 'https://chapanda.feishu.cn/docx/E2eApiSpec',
    referenceFiles = [],
  } = options;

  await expect(page.getByTestId('wizard-step-1')).toBeVisible();
  // Stories load asynchronously after the wizard opens.
  await expect(page.getByTestId(`wizard-story-${storyId}`)).toBeVisible();
  await expect(page.getByTestId(`wizard-story-${storyId}`)).toBeEnabled();
  await page.getByTestId(`wizard-story-${storyId}`).click();
  await expect(page.getByTestId(`wizard-story-${storyId}`)).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('wizard-prd-input').fill(prdUrl);
  await page.getByTestId('wizard-next').click();
  await expect(page.getByTestId('wizard-step-2')).toBeVisible();

  await page.getByTestId(`wizard-agent-${agent}`).click();
  await page.getByTestId('wizard-dev-branch').selectOption(developmentBranch);
  await page.getByTestId('wizard-target-branch').fill(targetBranch);
  await page.getByTestId('wizard-next').click();
  await expect(page.getByTestId('wizard-step-3')).toBeVisible();

  await page.getByTestId(`wizard-source-${apiSource}`).click();
  await page.getByTestId(`wizard-mode-${apiMode}`).click();
  if (apiLocation) await page.getByTestId('wizard-api-location').fill(apiLocation);
  for (const file of referenceFiles) {
    await page.getByTestId('wizard-ref-input').fill(file);
    await page.getByTestId('wizard-ref-add').click();
  }
  await page.getByTestId('wizard-next').click();
  await expect(page.getByTestId('wizard-step-4')).toBeVisible();
  await page.getByTestId('wizard-submit').click();
}

/**
 * Open a task's acceptance drawer from the 验收 list, choose the verdict, optionally fill feedback and submit.
 * Waits for the drawer to close; callers are responsible for dismissing the strong toast the mock emits.
 */
export async function submitAcceptance(
  page: Page,
  taskId: string,
  decision: 'pass' | 'reject',
  feedback?: string,
): Promise<void> {
  await page.getByTestId(`accept-${taskId}`).click();
  await expectTaskDrawer(page, 'accept');
  const drawer = taskDrawer(page);
  await chooseRadio(page, '验收结果', decision === 'pass' ? '验证通过' : '验证不通过');
  if (feedback !== undefined) await drawer.getByTestId('accept-feedback').fill(feedback);
  await page.getByTestId('submit-acceptance').click();
  await expect(drawer).toBeHidden();
}
