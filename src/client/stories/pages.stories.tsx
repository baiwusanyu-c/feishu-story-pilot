import type { Meta, StoryObj } from '@storybook/react-vite';
import { AppStory, appStoryParameters, demoWizardDraft, workbenchRoute } from './story-harness';

/**
 * The real production `StoryPilotApp` at each deep link, over a fresh stateful fixture snapshot.
 * Stories are interactive: approve tasks, switch flow nodes, open drawers, change settings, etc.
 * Every scenario keeps the surrounding projects/iterations stable and stages one story at each
 * pipeline state.
 */
const meta: Meta = {
  title: '01 业务页面/页面与流程',
  parameters: { ...appStoryParameters },
};

export default meta;
type Story = StoryObj;

/* ------------------------------------------------------------------ P1 / P2 projects */

export const Projects: Story = {
  name: 'P1 项目列表 · 有活跃迭代',
  render: () => <AppStory scenario="clarify" route={{ page: 'projects' }} />,
};

export const ProjectsEmpty: Story = {
  name: 'P1 项目列表 · 无项目',
  render: () => <AppStory scenario="empty" route={{ page: 'projects' }} />,
};

export const ProjectDetail: Story = {
  name: 'P2 项目详情 · panda-claw-web',
  render: () => <AppStory scenario="clarify" route={{ page: 'project', projectId: 'p-panda' }} />,
};

/* ------------------------------------------------------------------ P3 wizard steps */

export const WizardStep1: Story = {
  name: 'P3 新建迭代 · 步骤 1 需求与 PRD（自动加载我参与的需求）',
  render: () => <AppStory scenario="clarify" route={{ page: 'wizard', projectId: 'p-panda', step: 1 }} />,
};

export const WizardStep1Selected: Story = {
  name: 'P3 新建迭代 · 步骤 1 已选需求',
  render: () => (
    <AppStory
      scenario="clarify"
      route={{ page: 'wizard', projectId: 'p-panda', step: 1 }}
      wizard={demoWizardDraft(1)}
    />
  ),
};

export const WizardStep2: Story = {
  name: 'P3 新建迭代 · 步骤 2 Agent 与分支',
  render: () => (
    <AppStory
      scenario="clarify"
      route={{ page: 'wizard', projectId: 'p-panda', step: 2 }}
      wizard={demoWizardDraft(2)}
    />
  ),
};

export const WizardStep3: Story = {
  name: 'P3 新建迭代 · 步骤 3 API 配置',
  render: () => (
    <AppStory
      scenario="clarify"
      route={{ page: 'wizard', projectId: 'p-panda', step: 3 }}
      wizard={demoWizardDraft(3)}
    />
  ),
};

export const WizardStep4: Story = {
  name: 'P3 新建迭代 · 步骤 4 确认并启动',
  render: () => (
    <AppStory
      scenario="clarify"
      route={{ page: 'wizard', projectId: 'p-panda', step: 4 }}
      wizard={demoWizardDraft(4)}
    />
  ),
};

/* ------------------------------------------------------------------ P4 workbench nodes */

export const WorkbenchClarify: Story = {
  name: 'P4 工作台 · 需求澄清（clarify）',
  render: () => <AppStory scenario="clarify" route={workbenchRoute('clarify')} />,
};

export const WorkbenchDesign: Story = {
  name: 'P4 工作台 · 页面设计（design）',
  render: () => <AppStory scenario="design" route={workbenchRoute('design')} />,
};

export const WorkbenchApi: Story = {
  name: 'P4 工作台 · API 实现（api）',
  render: () => <AppStory scenario="api" route={workbenchRoute('api')} />,
};

export const WorkbenchParallel: Story = {
  name: 'P4 工作台 · 页面设计 + API 并行（parallel，停页面设计）',
  render: () => <AppStory scenario="parallel" route={workbenchRoute('design')} />,
};

export const WorkbenchImplement: Story = {
  name: 'P4 工作台 · 需求实现（implement）',
  render: () => <AppStory scenario="implement" route={workbenchRoute('implement')} />,
};

export const WorkbenchAccept: Story = {
  name: 'P4 工作台 · 实现验收（accept）',
  render: () => <AppStory scenario="accept" route={workbenchRoute('accept')} />,
};

export const WorkbenchSelfCheck: Story = {
  name: 'P4 工作台 · 自检与合入（self-check）',
  render: () => <AppStory scenario="self-check" route={workbenchRoute('self-check')} />,
};

export const WorkbenchRecovery: Story = {
  name: 'P4 工作台 · Mock 回收（recovery）',
  render: () => <AppStory scenario="recovery" route={workbenchRoute('recovery')} />,
};

export const WorkbenchSubmit: Story = {
  name: 'P4 工作台 · 完成提测（submit）',
  render: () => <AppStory scenario="submit" route={workbenchRoute('submit')} />,
};

export const WorkbenchSubmitCreated: Story = {
  name: 'P4 工作台 · 完成提测（已创建 MR）',
  render: () => <AppStory scenario="submit" route={workbenchRoute('submit', 'it-712374766')} />,
};

/* ------------------------------------------------------------------ P5 settings */

export const SettingsConnectors: Story = {
  name: 'P5 设置 · 连接器与凭证',
  render: () => <AppStory scenario="clarify" route={{ page: 'settings', section: 'connectors' }} />,
};

export const SettingsSkills: Story = {
  name: 'P5 设置 · 内置技能',
  render: () => <AppStory scenario="clarify" route={{ page: 'settings', section: 'skills' }} />,
};

export const SettingsDefaults: Story = {
  name: 'P5 设置 · 全局默认与提醒',
  render: () => <AppStory scenario="clarify" route={{ page: 'settings', section: 'self-check' }} />,
};

export const SettingsAgents: Story = {
  name: 'P5 设置 · Agent 状态',
  render: () => <AppStory scenario="clarify" route={{ page: 'settings', section: 'connectors' }} />,
};

/* ------------------------------------------------------------------ P6 reminders */

export const Reminders: Story = {
  name: 'P6 提醒中心 · 有未读提醒',
  render: () => <AppStory scenario="clarify" route={{ page: 'reminders' }} />,
};
