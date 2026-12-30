import { useMemo } from 'react';
import { StoryPilotApp } from '@/App';
import { createFixedDemoSnapshot, type DemoScenario } from '@/lib/fixtures';
import { MockStoryPilotApi } from '@/lib/mockApi';
import type { AppRoute } from '@/lib/route';
import type { FlowNodeKey, Snapshot } from '@/types';
import type { DialogState, DrawerState, WizardState } from '@/state/appReducer';
import type { PickDirectory } from '@/directory-picker';

/**
 * Shared Storybook parameters for stories that mount the real `StoryPilotApp`: the app renders
 * its own `.fsp-root`, so the preview decorator only supplies the frame + theme.
 */
export const appStoryParameters = { layout: 'fullscreen', fspRoot: false } as const;

export const DEMO_PROJECT_ID = 'p-panda';
export const DEMO_ITERATION_ID = 'it-712374811';

/** Build a fresh stateful mock for a fixture scenario. Every call returns an independent instance. */
export function createStoryApi(scenario: DemoScenario = 'clarify'): MockStoryPilotApi {
  return new MockStoryPilotApi(createFixedDemoSnapshot(scenario));
}

/** Deep link for the demo iteration workbench; `node` selects the visible flow node. */
export function workbenchRoute(
  node?: FlowNodeKey,
  iterationId: string = DEMO_ITERATION_ID,
  projectId: string = DEMO_PROJECT_ID,
): AppRoute {
  return { page: 'workbench', projectId, iterationId, ...(node ? { node } : {}) };
}

/**
 * A populated wizard draft aligned with the fixed fixtures. The route auto-seed is intentionally
 * blank (no story/PRD selected), so steps 2–4 use this draft to show a complete, passing config.
 * The chosen story #712374812 is not linked to an active iteration, so "创建迭代并启动澄清" works.
 */
export function demoWizardDraft(step: number, overrides: Partial<WizardState> = {}): WizardState {
  return {
    projectId: DEMO_PROJECT_ID,
    step,
    workItemId: '712374812',
    storyTitle: '商品详情页推荐位',
    storyUrl: 'https://project.feishu.cn/chapanda_project/story/detail/712374812',
    prdUrl: 'https://chapanda.feishu.cn/docx/CommodityDetailRecommend',
    agent: 'codex',
    developmentBranch: 'main',
    targetBranch: 'qa',
    apiSource: 'apifox',
    apiLocation: 'Apifox · 商品中心 / 商品 / SKU / 库存',
    apiLink: '',
    apiMode: 'mock',
    mockPrefix: '/mock/',
    realPrefix: '/api/',
    referenceFiles: ['packages/panel/src/api/commodity.ts', 'packages/panel/src/api/types/commodity.d.ts'],
    stories: [],
    storiesLoading: false,
    storiesError: null,
    ...overrides,
  };
}

/** Deterministic stand-in for the native DSH folder chooser. */
const defaultPickDirectory: PickDirectory = async () => 'D:\\chapanda-project\\picked-project';

export interface AppStoryProps {
  /** Fixture scenario used for `initialSnapshot` (ignored when `snapshot` is provided). */
  scenario?: DemoScenario;
  /** Custom snapshot for edge states; defaults to `createFixedDemoSnapshot(scenario)`. */
  snapshot?: Snapshot;
  /** Deep link the app opens on. Hash routing is off: the story fully owns the initial state. */
  route: AppRoute;
  /** Open a dialog on first paint (same shape as the reducer's `DialogState`). */
  dialog?: DialogState | null;
  /** Open a task drawer on first paint; only valid on a workbench route. */
  drawer?: DrawerState;
  /** Optional populated wizard draft for wizard routes. */
  wizard?: WizardState | null;
  /** Stand-in for the native folder chooser used by the "添加本地项目" dialog. */
  pickDirectory?: PickDirectory;
  /**
   * Optional preconfigured stateful mock. Use it when a story must register state on the API
   * before first paint (e.g. a skill-upload preview) instead of the default fresh fixture mock.
   */
  api?: MockStoryPilotApi;
}

/**
 * Mounts the real production `StoryPilotApp` over a fresh stateful `MockStoryPilotApi`.
 * Every mount gets its own API instance, so approvals, drawer actions or dialogs in one story
 * never leak into another. Stories stay interactive: all mock methods are implemented.
 */
export function AppStory({
  scenario = 'clarify',
  snapshot,
  route,
  dialog = null,
  drawer = null,
  wizard = null,
  pickDirectory,
  api,
}: AppStoryProps) {
  const instance = useMemo(() => {
    if (api) return { snapshot: snapshot ?? api.getSnapshot(), api };
    if (snapshot) return { snapshot, api: new MockStoryPilotApi(snapshot) };
    const created = createStoryApi(scenario);
    return { snapshot: created.getSnapshot(), api: created };
  }, [api, scenario, snapshot]);

  return (
    <StoryPilotApp
      api={instance.api}
      initialSnapshot={instance.snapshot}
      initialRoute={route}
      initialDialog={dialog ?? null}
      initialDrawer={drawer ?? null}
      initialWizard={wizard ?? null}
      syncHash={false}
      pickDirectory={pickDirectory ?? defaultPickDirectory}
    />
  );
}
