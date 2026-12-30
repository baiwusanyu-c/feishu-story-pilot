import { useEffect, useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { AppStory, appStoryParameters, workbenchRoute } from './story-harness';
import type { PickDirectory } from '@/directory-picker';
import { createFixedDemoSnapshot } from '@/lib/fixtures';
import { MockStoryPilotApi } from '@/lib/mockApi';
import type { SkillUploadPreview } from '@/types';

/**
 * Task drawers (detail / approve / edit / implement / accept / self-check) and every dialog kind,
 * each opened on first paint over the right route and scenario. Both are driven by the real
 * `TaskDrawer` / `DialogHost` inside `StoryPilotApp`; `initialDrawer` / `initialDialog` accept the
 * reducer shapes directly, so no `play` interaction is required.
 */
const meta: Meta = {
  title: '02 抽屉与弹窗',
  parameters: { ...appStoryParameters },
};

export default meta;
type Story = StoryObj;

/* ------------------------------------------------------------------ drawers */

export const TaskDetailDrawer: Story = {
  name: '抽屉 · 任务详情（clarify / T-02 待审批）',
  render: () => (
    <AppStory
      scenario="clarify"
      route={workbenchRoute('clarify')}
      drawer={{ kind: 'task', taskId: 'T-02', mode: 'detail' }}
    />
  ),
};

export const TaskApproveDrawer: Story = {
  name: '抽屉 · 审批任务（clarify / T-02 通过或退回）',
  render: () => (
    <AppStory
      scenario="clarify"
      route={workbenchRoute('clarify')}
      drawer={{ kind: 'task', taskId: 'T-02', mode: 'approve' }}
    />
  ),
};

export const TaskEditDrawer: Story = {
  name: '抽屉 · 编辑任务（clarify / T-02）',
  render: () => (
    <AppStory
      scenario="clarify"
      route={workbenchRoute('clarify')}
      drawer={{ kind: 'task', taskId: 'T-02', mode: 'edit' }}
    />
  ),
};

export const ImplementRunningDrawer: Story = {
  name: '抽屉 · 实现执行中（implement / T-02 running）',
  render: () => (
    <AppStory
      scenario="implement"
      route={workbenchRoute('implement')}
      drawer={{ kind: 'task', taskId: 'T-02', mode: 'implement' }}
    />
  ),
};

export const ImplementDoneDrawer: Story = {
  name: '抽屉 · 实现已完成（implement / T-01 implemented）',
  render: () => (
    <AppStory
      scenario="implement"
      route={workbenchRoute('implement')}
      drawer={{ kind: 'task', taskId: 'T-01', mode: 'implement' }}
    />
  ),
};

export const AcceptDrawer: Story = {
  name: '抽屉 · 验收待提交（accept / T-02）',
  render: () => (
    <AppStory
      scenario="accept"
      route={workbenchRoute('accept')}
      drawer={{ kind: 'task', taskId: 'T-02', mode: 'accept' }}
    />
  ),
};

export const AcceptReworkDrawer: Story = {
  name: '抽屉 · 验收返工中（accept / T-04 已填写反馈）',
  render: () => (
    <AppStory
      scenario="accept"
      route={workbenchRoute('accept')}
      drawer={{ kind: 'task', taskId: 'T-04', mode: 'accept' }}
    />
  ),
};

export const SelfCheckSettingsDrawer: Story = {
  name: '抽屉 · 任务级自检设置（self-check / T-01 继承项目设置）',
  render: () => (
    <AppStory
      scenario="self-check"
      route={workbenchRoute('self-check')}
      drawer={{ kind: 'task', taskId: 'T-01', mode: 'self-check-settings' }}
    />
  ),
};

export const SelfCheckProgressDrawer: Story = {
  name: '抽屉 · 自检进度（self-check / T-03 运行中，2 轮）',
  render: () => (
    <AppStory
      scenario="self-check"
      route={workbenchRoute('self-check')}
      drawer={{ kind: 'task', taskId: 'T-03', mode: 'self-check-progress' }}
    />
  ),
};

/* ------------------------------------------------------------------ dialogs */

const pickDirectory: PickDirectory = async () => 'D:\\chapanda-project\\picked-project';

export const AddProjectDialog: Story = {
  name: '弹窗 · 添加本地项目（pickDirectory stub 可点）',
  render: () => (
    <AppStory
      scenario="clarify"
      route={{ page: 'projects' }}
      dialog={{ kind: 'add-project' }}
      pickDirectory={pickDirectory}
    />
  ),
};

export const BindingDialog: Story = {
  name: '弹窗 · 配置飞书绑定（p-panda 已绑定）',
  render: () => (
    <AppStory
      scenario="clarify"
      route={{ page: 'project', projectId: 'p-panda' }}
      dialog={{ kind: 'binding', projectId: 'p-panda' }}
    />
  ),
};

export const RecoveryConfigDialog: Story = {
  name: '弹窗 · 配置 API 文档并重跑（recovery）',
  render: () => (
    <AppStory
      scenario="recovery"
      route={workbenchRoute('recovery')}
      dialog={{ kind: 'recovery-config', iterationId: 'it-712374811' }}
    />
  ),
};

export const CredentialDialog: Story = {
  name: '弹窗 · 连接器凭证（飞书项目，可从全局 MCP 导入）',
  render: () => (
    <AppStory
      scenario="clarify"
      route={{ page: 'settings', section: 'connectors' }}
      dialog={{ kind: 'credential', connectorKind: 'feishuProject' }}
    />
  ),
};

export const LogDialog: Story = {
  name: '弹窗 · 运行日志（iteration.json）',
  render: () => (
    <AppStory
      scenario="submit"
      route={workbenchRoute('submit')}
      dialog={{ kind: 'log', iterationId: 'it-712374811', title: '迭代日志', relPath: 'iteration.json' }}
    />
  ),
};

export const SkillContentDialog: Story = {
  name: '弹窗 · 技能内容只读查看（story-clarify）',
  render: () => (
    <AppStory
      scenario="clarify"
      route={{ page: 'settings', section: 'skills' }}
      dialog={{ kind: 'skill-content', skillId: 'story-clarify' }}
    />
  ),
};

/** A valid skill package: the mock turns it into a real `SkillUploadPreview` registered for confirm. */
const SKILL_UPLOAD_PACKAGE = {
  fileName: 'story-clarify-1.5.0.json',
  content: JSON.stringify(
    {
      skillId: 'story-clarify',
      version: '1.5.0',
      entry: 'SKILL.md',
      scripts: ['scripts/split-tasks.mjs'],
      files: {
        'SKILL.md': [
          '# 需求澄清任务拆分',
          '',
          '按 PRD 与项目代码把需求拆成可审批、可验证的任务清单。',
          '',
          '## 输出要求',
          '- 每个任务包含目标、范围、非目标、验证点、预估工时与基础提示词。',
          '- 标记是否需要页面设计；同一依赖链上的任务按 T-01… 编号。',
        ].join('\n'),
        'scripts/split-tasks.mjs': [
          'export function splitTasks(prd, context) {',
          '  // 将 PRD 与项目上下文拆分为结构化任务',
          '  return [];',
          '}',
        ].join('\n'),
        'references/task-rules.md': [
          '# 任务粒度规则',
          '',
          '- 一个任务只交付一条可独立验收的用户路径。',
          '- 验证点必须可观察、可复现。',
        ].join('\n'),
      },
    },
    null,
    2,
  ),
};

/**
 * Uploads the package through the real mock API before mounting the app, so the preset dialog
 * carries a registered preview: "确认覆盖" genuinely applies the override and refreshes the list.
 */
function SkillUploadStory() {
  const [instance] = useState(() => {
    const snapshot = createFixedDemoSnapshot('clarify');
    return { snapshot, api: new MockStoryPilotApi(snapshot) };
  });
  const [preview, setPreview] = useState<SkillUploadPreview | null>(null);

  useEffect(() => {
    let alive = true;
    void instance.api.previewSkillUpload(SKILL_UPLOAD_PACKAGE).then((next) => {
      if (alive) setPreview(next);
    });
    return () => {
      alive = false;
    };
  }, [instance]);

  if (!preview) return null;
  return (
    <AppStory
      snapshot={instance.snapshot}
      api={instance.api}
      route={{ page: 'settings', section: 'skills' }}
      dialog={{
        kind: 'skill-upload',
        fileName: SKILL_UPLOAD_PACKAGE.fileName,
        content: SKILL_UPLOAD_PACKAGE.content,
        preview,
        loading: false,
        error: null,
      }}
    />
  );
}

export const SkillUploadDialog: Story = {
  name: '弹窗 · 技能包上传预览（真实 mock 预览，可确认覆盖）',
  render: () => <SkillUploadStory />,
};

export const ConfirmRemoveProject: Story = {
  name: '弹窗 · 确认移除本地项目（危险操作）',
  render: () => (
    <AppStory
      scenario="clarify"
      route={{ page: 'projects' }}
      dialog={{
        kind: 'confirm',
        title: '移除本地项目？',
        description: '只删除插件侧记录（panda-claw-web）；仓库文件、分支、worktree 与日志都不会被删除。',
        confirmLabel: '移除项目',
        tone: 'danger',
        action: { type: 'removeProject', projectId: 'p-panda' },
      }}
    />
  ),
};

export const ConfirmCancelIteration: Story = {
  name: '弹窗 · 确认取消迭代（危险操作）',
  render: () => (
    <AppStory
      scenario="clarify"
      route={workbenchRoute('clarify')}
      dialog={{
        kind: 'confirm',
        title: '取消这个迭代？',
        description:
          '停止后续调度并保留已有产物、分支与日志（商品筛选与 SKU 弹窗）；不会自动删除 worktree、飞书任务或远端分支。',
        confirmLabel: '取消迭代',
        tone: 'danger',
        action: { type: 'cancelIteration', iterationId: 'it-712374811' },
      }}
    />
  ),
};

export const InfoSessionDialog: Story = {
  name: '弹窗 · 任务会话信息（implement / T-02）',
  render: () => (
    <AppStory
      scenario="implement"
      route={workbenchRoute('implement')}
      dialog={{
        kind: 'info',
        title: 'T-02 会话',
        message:
          'sessionId：s-04\nworktree：D:/chapanda-project/.fsp-worktrees/panda-claw-web/wt-story-712374811-task-02\n会话 ID 由 Code Agent 返回并原样保存；返工与自检优先恢复同一会话。',
      }}
    />
  ),
};

export const InfoMrDescription: Story = {
  name: '弹窗 · MR / PR 描述预览（submit）',
  render: () => (
    <AppStory
      scenario="submit"
      route={workbenchRoute('submit')}
      dialog={{
        kind: 'info',
        title: 'MR / PR 描述预览',
        message: [
          '# feat: 商品筛选与 SKU 弹窗 [712374811]',
          '',
          '- 飞书需求：#712374811 商品筛选与 SKU 弹窗',
          '- PRD：商品列表二期 PRD（sha256 9c1d…）',
          '- 任务清单：4 个任务；验收 4/4 通过',
          '- 自检：4/4 通过；Mock 回收：approved',
          '- 验证分支：verify/2026-12-28_id_712374811',
        ].join('\n'),
      }}
    />
  ),
};
