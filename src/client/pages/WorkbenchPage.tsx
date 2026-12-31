import { useMemo } from 'react';
import { ExternalLink, GitBranch, TriangleAlert } from 'lucide-react';
import { ActionButton } from '../components/ActionButton';
import { Chip } from '../components/Chip';
import { Crumb } from '../components/PageHeader';
import { EmptyState } from '../components/EmptyState';
import { FlowBoard } from '../components/FlowBoard';
import { AgentRunProgress } from '../components/AgentRunProgress';
import { StageRetryBanner } from '../components/StageRetryBanner';
import { SimpleSummary } from '../components/SimpleSummary';
import { useApp } from '../state/AppContext';
import { NODE_LABELS, NODE_TAGLINES, deriveFlow, resolveActiveNode } from '../lib/flow';
import { snapshotNowMs } from '../lib/progress';
import { agentLabel, platformLabel } from '../lib/format';
import { ClarifyView } from './workbench/ClarifyView';
import { DesignView } from './workbench/DesignView';
import { ApiView } from './workbench/ApiView';
import { ImplementView } from './workbench/ImplementView';
import { AcceptView } from './workbench/AcceptView';
import { SelfCheckView } from './workbench/SelfCheckView';
import { RecoveryView } from './workbench/RecoveryView';
import { SubmitView } from './workbench/SubmitView';
import type { FlowNodeKey, Iteration } from '../types';
import type { FlowNodeView } from '../lib/flow';

const NODE_CAPTIONS: Record<FlowNodeKey, string> = {
  clarify: '查看或修改任务在抽屉中完成；全部通过后再同时启动页面设计和 API 实现',
  design: '点击顶部流程图「页面设计」进入本视图；在 Artideck 中标注，再用文字告诉 Agent 怎么改',
  api: '点击顶部流程图「API 实现」进入本视图；查看生成文件，结果不符合预期时填写修改说明',
  implement: '每个任务使用独立 worktree、分支和会话；点击「详情」在抽屉中查看执行信息',
  accept: '逐项确认验证点；点击「验收」在抽屉中查看详情、通过或填写反馈',
  'self-check': '在任务行设置任务级自检提示词，再手动批量触发或单个触发；Agent 在任务 worktree 内完成自检与修复',
  recovery: '本阶段只有两个动作：直接切真实前缀，或配置真实 API 文档后重跑 API 实现并同步改代码',
  submit: '从开发主分支创建 MR / PR；默认目标 qa',
};

function FutureNode({ iteration, node }: { iteration: Iteration; node: FlowNodeKey }) {
  const { actions } = useApp();
  const next = iteration.stage;
  return (
    <>
      <SimpleSummary
        kicker="尚未到达"
        title={`${NODE_LABELS[node]} 尚未开始`}
        description={`当前阶段是「${NODE_LABELS[next]}」；完成前置门禁后会自动进入本阶段。点击流程图只会切换视图，不会改变流程状态。`}
      />
      {next !== node ? (
        <div className="panel mt14">
          <div className="panel-body row between">
            <div>
              <div className="strong">回到当前阶段：{NODE_LABELS[next]}</div>
              <div className="caption mt6">顶部流程图上的节点始终可以点击；未到达的节点只展示说明。</div>
            </div>
            <ActionButton
              tone="primary"
              size="sm"
              onClick={() => actions.openNode(next)}
              data-testid="back-to-current-stage"
            >
              回到当前阶段 →
            </ActionButton>
          </div>
        </div>
      ) : null}
    </>
  );
}

function nodeView(iteration: Iteration, node: FlowNodeKey, flowNode: FlowNodeView | undefined) {
  const reached = flowNode && flowNode.visual !== 'future';
  if (!reached && node !== 'clarify') return <FutureNode iteration={iteration} node={node} />;
  switch (node) {
    case 'clarify':
      return <ClarifyView iteration={iteration} />;
    case 'design':
      return <DesignView iteration={iteration} />;
    case 'api':
      return <ApiView iteration={iteration} />;
    case 'implement':
      return <ImplementView iteration={iteration} />;
    case 'accept':
      return <AcceptView iteration={iteration} />;
    case 'self-check':
      return <SelfCheckView iteration={iteration} />;
    case 'recovery':
      return <RecoveryView iteration={iteration} />;
    case 'submit':
      return <SubmitView iteration={iteration} />;
    default:
      return null;
  }
}

export function WorkbenchPage({ projectId, iterationId }: { projectId: string; iterationId: string }) {
  const { state, actions } = useApp();
  const snapshot = state.snapshot;
  const iteration = snapshot?.iterations.find((item) => item.id === iterationId) ?? null;
  const flow = useMemo(() => (iteration ? deriveFlow(iteration) : []), [iteration]);
  const requested = state.route.page === 'workbench' ? state.route.node : undefined;

  if (!snapshot) return null;
  if (!iteration || iteration.projectId !== projectId) {
    const project = snapshot.projects.find((item) => item.id === projectId);
    return (
      <>
        <Crumb
          items={[
            ...(project ? [{ label: project.title, onClick: () => actions.openProject(project.id) }] : []),
            { label: '迭代' },
          ]}
          onHome={() => actions.goProjects()}
        />
        <EmptyState
          icon={<TriangleAlert size={19} aria-hidden />}
          title="这个迭代已不在项目里"
          description="它可能刚被取消或移除。回到项目详情重新进入即可。"
          action={
            <ActionButton
              tone="primary"
              size="sm"
              onClick={() => (project ? actions.openProject(project.id) : actions.goProjects())}
            >
              {project ? '回到项目详情' : '回到项目列表'}
            </ActionButton>
          }
        />
      </>
    );
  }

  const active = resolveActiveNode(iteration, requested ?? null);
  const activeFlow = flow.find((node) => node.key === active);
  const project = snapshot.projects.find((item) => item.id === projectId);
  const platform = project?.platform ?? 'unsupported';

  return (
    <>
      <Crumb
        items={[
          { label: project?.title ?? iteration.projectTitle, onClick: () => actions.openProject(projectId) },
          { label: `#${iteration.workItemId} · ${iteration.title}` },
        ]}
        onHome={() => actions.goProjects()}
      />
      <div className="workbench-head">
        <div>
          <div className="tagline">{NODE_TAGLINES[active]}</div>
          <h1>{iteration.title}</h1>
          <div className="meta-line">
            <span className="path">#{iteration.workItemId}</span>
            <Chip tone="neutral">{platformLabel(platform)}</Chip>
            <Chip tone="brand">{agentLabel(iteration.agent)}</Chip>
            <Chip tone="outline">
              <GitBranch size={11} aria-hidden /> {iteration.developmentBranch}
            </Chip>
            {iteration.status === 'completed' ? <Chip tone="green">已提测</Chip> : null}
            {iteration.status === 'cancelled' ? <Chip tone="neutral">已取消</Chip> : null}
          </div>
          <div className="caption mt6">{NODE_CAPTIONS[active]}</div>
        </div>
        <div className="head-actions">
          <a className="btn" href={iteration.url} target="_blank" rel="noreferrer" data-testid="open-feishu-story">
            <ExternalLink size={13} aria-hidden /> 飞书需求
          </a>
          {iteration.status === 'active' ? (
            <button
              type="button"
              className="quiet-link fsp-plain-btn"
              onClick={() => actions.requestCancelIteration(iteration.id)}
              data-testid="cancel-iteration"
            >
              取消迭代
            </button>
          ) : null}
        </div>
      </div>

      <FlowBoard flow={flow} active={active} onSelect={(key) => actions.openNode(key)} />
      <AgentRunProgress iteration={iteration} nowMs={snapshotNowMs(snapshot)} />
      <StageRetryBanner iteration={iteration} node={active} />

      <div data-testid="node-view" data-node={active} data-visual={activeFlow?.visual ?? 'future'}>
        {nodeView(iteration, active, activeFlow)}
      </div>
    </>
  );
}
