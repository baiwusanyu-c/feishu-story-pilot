import type { Meta, StoryObj } from '@storybook/react-vite';
import { AppStory, appStoryParameters, workbenchRoute } from './story-harness';
import { createFixedDemoSnapshot, type DemoScenario } from '@/lib/fixtures';
import type { Snapshot, StageKey, StageState } from '@/types';

/**
 * Edge and empty states of the real app: empty fixture, unconfigured connectors, not-yet-reached
 * flow nodes, skipped design/API stages, an empty reminder center, reminders switched off and an
 * unbound project in the wizard. Snapshots are cloned from the fixed fixtures and edited in place.
 */
const meta: Meta = {
  title: '04 空态与异常',
  parameters: { ...appStoryParameters },
};

export default meta;
type Story = StoryObj;

function withSnapshot(scenario: DemoScenario, edit: (draft: Snapshot) => void): Snapshot {
  const snapshot = createFixedDemoSnapshot(scenario);
  edit(snapshot);
  return snapshot;
}

function demoIteration(snapshot: Snapshot) {
  return snapshot.iterations.find((iteration) => iteration.id === 'it-712374811');
}

function skippedStage(key: StageKey, skipReason: string): StageState {
  return { key, status: 'skipped', gate: 'skipped', round: 1, files: [], skipReason, summary: '无需该阶段' };
}

/** Acceptance scenario with both parallel stages skipped (converged straight to acceptance). */
const SKIPPED_STAGES_SNAPSHOT = withSnapshot('accept', (draft) => {
  const iteration = demoIteration(draft);
  if (!iteration) return;
  iteration.stages.design = skippedStage(
    'design',
    '已批准的任务清单中没有「需要页面设计 = true」的任务，本阶段自动跳过并留痕。',
  );
  iteration.stages.api = skippedStage('api', '任务清单中没有需要接口 / 业务逻辑 / 集成的任务，本阶段自动跳过并留痕。');
});

/** Reminder center with no records yet. */
const NO_NOTIFICATIONS_SNAPSHOT = withSnapshot('clarify', (draft) => {
  draft.notifications = [];
});

/** Stage reminders switched off; every record is read so "全部标为已读" is disabled too. */
const NOTIFICATIONS_OFF_SNAPSHOT = withSnapshot('clarify', (draft) => {
  draft.settings.notificationsEnabled = false;
  draft.notifications = draft.notifications.map((record) => ({ ...record, read: true }));
});

/** Demo project without a Feishu binding. */
const UNBOUND_PROJECT_SNAPSHOT = withSnapshot('clarify', (draft) => {
  const project = draft.projects.find((item) => item.id === 'p-panda');
  if (project) project.binding = null;
});

/* ------------------------------------------------------------------ empty fixture */

export const EmptyProjects: Story = {
  name: '空态 · 还没有本地项目（empty 场景）',
  render: () => <AppStory scenario="empty" route={{ page: 'projects' }} />,
};

export const UnconfiguredConnectors: Story = {
  name: '空态 · 连接器全部未配置（empty 场景）',
  render: () => <AppStory scenario="empty" route={{ page: 'settings', section: 'connectors' }} />,
};

/* ------------------------------------------------------------------ flow edge states */

export const FutureNodeSubmit: Story = {
  name: '未到达 · 完成提测（clarify 场景点在 submit 节点）',
  render: () => <AppStory scenario="clarify" route={workbenchRoute('submit')} />,
};

export const SkippedDesignStage: Story = {
  name: '已跳过 · 页面设计（无需页面设计）',
  render: () => <AppStory snapshot={SKIPPED_STAGES_SNAPSHOT} route={workbenchRoute('design')} />,
};

export const SkippedApiStage: Story = {
  name: '已跳过 · API 实现（无需接口实现）',
  render: () => <AppStory snapshot={SKIPPED_STAGES_SNAPSHOT} route={workbenchRoute('api')} />,
};

/* ------------------------------------------------------------------ reminder states */

export const NoNotifications: Story = {
  name: '空态 · 提醒中心还没有记录',
  render: () => <AppStory snapshot={NO_NOTIFICATIONS_SNAPSHOT} route={{ page: 'reminders' }} />,
};

export const NotificationsOff: Story = {
  name: '关闭 · 阶段强提醒已关闭（通知全部已读）',
  render: () => <AppStory snapshot={NOTIFICATIONS_OFF_SNAPSHOT} route={{ page: 'reminders' }} />,
};

/* ------------------------------------------------------------------ wizard edge state */

export const WizardNoBinding: Story = {
  name: '异常 · 项目未绑定飞书（向导步骤 1）',
  render: () => (
    <AppStory snapshot={UNBOUND_PROJECT_SNAPSHOT} route={{ page: 'wizard', projectId: 'p-panda', step: 1 }} />
  ),
};
