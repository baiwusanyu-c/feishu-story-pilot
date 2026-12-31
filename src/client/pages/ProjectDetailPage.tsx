import { useState } from 'react';
import { Plus, SlidersHorizontal, GitBranch, Folder, ExternalLink } from 'lucide-react';
import { ActionButton } from '../components/ActionButton';
import { Chip } from '../components/Chip';
import { Crumb, PageHeader } from '../components/PageHeader';
import { EmptyState } from '../components/EmptyState';
import { TaskRow } from '../components/TaskRow';
import { ProjectSettingsDrawer } from '../components/ProjectSettings';
import { useApp } from '../state/AppContext';
import { CONNECTOR_STATUS_CHIP, NODE_LABEL, agentLabel, formatShortDate, platformLabel } from '../lib/format';
import type { Iteration } from '../types';

function IterationRow({ iteration }: { iteration: Iteration }) {
  const { actions } = useApp();
  const stage = iteration.stages[iteration.stage];
  const waiting = iteration.status === 'active' && stepWaiting(iteration);
  const completed = iteration.status === 'completed';
  const cancelled = iteration.status === 'cancelled';
  const orb = completed ? '✓' : waiting ? '!' : cancelled ? '–' : String(iteration.tasks.length || '·');
  const orbTone = completed ? 'done' : waiting ? 'wait' : 'default';
  const detail =
    iteration.stage === 'accept' && iteration.validationBranch
      ? `${iteration.validationBranch} · ${stage?.summary ?? '等待验收'}`
      : `${iteration.developmentBranch} · ${stage?.summary ?? (waiting ? '等待人工' : '处理中')}`;
  return (
    <TaskRow
      orb={orb}
      orbTone={orbTone}
      title={`#${iteration.workItemId} · ${iteration.title}`}
      chips={
        <>
          {completed ? (
            <Chip tone="green">已提测</Chip>
          ) : cancelled ? (
            <Chip tone="neutral">已取消</Chip>
          ) : (
            <Chip tone="blue">{NODE_LABEL[iteration.stage]}</Chip>
          )}
          <span className="caption">{formatShortDate(iteration.updatedAt)}</span>
        </>
      }
      description={detail}
      testId={`iteration-row-${iteration.id}`}
      onOpen={() => actions.openWorkbench(iteration.projectId, iteration.id, iteration.stage)}
      actions={
        completed && iteration.submit?.mr ? (
          <a className="quiet-link" href={iteration.submit.mr.url} target="_blank" rel="noreferrer">
            打开 {iteration.submit.mr.platform === 'yunxiao' ? 'MR' : 'PR'} →
          </a>
        ) : cancelled ? (
          <button
            type="button"
            className="quiet-link fsp-plain-btn"
            onClick={() => actions.openWorkbench(iteration.projectId, iteration.id, iteration.stage)}
          >
            查看 →
          </button>
        ) : (
          <button
            type="button"
            className="quiet-link is-primary fsp-plain-btn"
            onClick={() => actions.openWorkbench(iteration.projectId, iteration.id, iteration.stage)}
          >
            {waiting ? '继续处理 →' : '查看 →'}
          </button>
        )
      }
    />
  );
}

function stepWaiting(iteration: Iteration): boolean {
  return Object.values(iteration.stages).some((stage) => stage?.status === 'waiting') || iteration.stage === 'clarify';
}

export function ProjectDetailPage({ projectId }: { projectId: string }) {
  const { state, actions } = useApp();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const snapshot = state.snapshot;
  if (!snapshot) return null;
  const project = snapshot.projects.find((item) => item.id === projectId);
  if (!project) {
    return (
      <>
        <Crumb items={[{ label: '项目' }]} onHome={() => actions.goProjects()} />
        <EmptyState
          icon={<Folder size={20} aria-hidden />}
          title="这个项目已不在关联列表里"
          description="它可能刚被移出，或者链接已经过期。回到项目列表重新进入即可。"
          action={
            <ActionButton tone="primary" size="sm" onClick={() => actions.goProjects()}>
              回到项目列表
            </ActionButton>
          }
        />
      </>
    );
  }

  const iterations = snapshot.iterations
    .filter((iteration) => iteration.projectId === project.id)
    .sort((a, b) => {
      if (a.status === 'active' && b.status !== 'active') return -1;
      if (b.status === 'active' && a.status !== 'active') return 1;
      return b.updatedAt.localeCompare(a.updatedAt);
    });
  const activeCount = iterations.filter((iteration) => iteration.status === 'active').length;
  const binding = project.binding;
  const blocked = project.platform === 'unsupported' || !project.trellisOk;

  return (
    <>
      <Crumb items={[{ label: project.title }]} onHome={() => actions.goProjects()} />
      <PageHeader
        tagline="PROJECT DETAIL"
        title={project.title}
        meta={
          <>
            <span className="path">{project.path}</span>
            <Chip tone={project.trellisOk ? 'green' : 'red'}>
              {project.trellisOk ? `Trellis ${project.trellisVersion ?? ''}`.trim() : 'Trellis 未就绪'}
            </Chip>
            <Chip tone="neutral">{platformLabel(project.platform)}</Chip>
            {project.dirty ? <Chip tone="amber">工作区有未提交改动</Chip> : null}
            {!binding ? <Chip tone="amber">未绑定飞书</Chip> : null}
          </>
        }
        actions={
          <>
            <ActionButton
              tone="clear"
              size="md"
              icon={<SlidersHorizontal size={13} aria-hidden />}
              onClick={() => setSettingsOpen(true)}
              data-testid="open-project-settings"
            >
              项目设置
            </ActionButton>
            <ActionButton
              tone="primary"
              size="md"
              icon={<Plus size={13} aria-hidden />}
              disabled={blocked}
              onClick={() => actions.openWizard(project.id)}
              data-testid="new-iteration-button"
              title={blocked ? 'Trellis 未就绪或远端平台不受支持，不能启动迭代' : undefined}
            >
              新建迭代
            </ActionButton>
          </>
        }
      />

      <section className="project-settings-card pcd-card" data-testid="project-settings-card">
        <header className="pcd-head">
          <div className="pcd-head-icon" aria-hidden>
            <SlidersHorizontal size={18} />
          </div>
          <div className="pcd-headtext">
            <h2 className="pcd-title">项目设置</h2>
            <p className="pcd-sub">飞书绑定、默认 Agent、API 前缀、提测目标、Apifox 项目与项目级自检提示词。</p>
          </div>
          <Chip tone="brand">新迭代继承</Chip>
        </header>
        <dl className="project-config-desc">
          <div className="pcd-col">
            <div className="pcd-row">
              <dt>飞书绑定</dt>
              <dd>
                {binding ? (
                  <>
                    <span className="pcd-state is-ok">
                      <i aria-hidden /> 已绑定
                    </span>
                    <span className="pcd-strong">
                      {binding.projectName ?? binding.projectKey} · {binding.devNodeName ?? binding.devNodeId}
                    </span>
                  </>
                ) : (
                  <span className="pcd-state">
                    <i aria-hidden /> 未绑定
                  </span>
                )}
              </dd>
            </div>
            <div className="pcd-row">
              <dt>默认 Agent / 提测目标</dt>
              <dd>
                <span className="pcd-strong">{agentLabel(project.defaults.agent)}</span>
                <span className="pcd-dot" aria-hidden />
                <span className="pcd-code">{project.defaults.targetBranch}</span>
              </dd>
            </div>
            <div className="pcd-row">
              <dt>API 前缀</dt>
              <dd>
                <span className="pcd-muted">Mock</span>
                <span className="pcd-code">{project.defaults.apiMockPrefix}</span>
                <span className="pcd-muted">真实</span>
                <span className="pcd-code">{project.defaults.apiRealPrefix}</span>
              </dd>
            </div>
          </div>
          <div className="pcd-col">
            <div className="pcd-row">
              <dt>Apifox MCP</dt>
              <dd>
                {project.apifox?.configured && project.apifox.projectId ? (
                  <>
                    <span className={`pcd-state${project.apifox.status === 'connected' ? ' is-ok' : ' is-warn'}`}>
                      <i aria-hidden />
                      {(CONNECTOR_STATUS_CHIP[project.apifox.status] ?? CONNECTOR_STATUS_CHIP.unknown!).label}
                    </span>
                    <span className="pcd-strong">{project.apifox.projectName ?? `#${project.apifox.projectId}`}</span>
                    {project.apifox.branch ? <span className="pcd-muted">分支 {project.apifox.branch}</span> : null}
                  </>
                ) : project.apifox?.configured ? (
                  <>
                    <span className="pcd-state is-warn">
                      <i aria-hidden /> 待选择项目
                    </span>
                    <span className="pcd-muted">全局访问令牌已配置</span>
                  </>
                ) : (
                  <span className="pcd-state">
                    <i aria-hidden /> 未配置
                  </span>
                )}
              </dd>
            </div>
            <div className="pcd-row">
              <dt>默认参考文件</dt>
              <dd>
                {project.defaults.referenceFiles.length > 0 ? (
                  <>
                    <span className="pcd-strong">{project.defaults.referenceFiles.length} 个文件</span>
                    <span className="pcd-muted pcd-truncate">{project.defaults.referenceFiles[0]}</span>
                  </>
                ) : (
                  <span className="pcd-muted">未选择</span>
                )}
              </dd>
            </div>
            <div className="pcd-row">
              <dt>项目级自检提示词</dt>
              <dd>
                <span className={`pcd-state${project.selfCheckPrompt ? ' is-ok' : ''}`}>
                  <i aria-hidden /> {project.selfCheckPrompt ? '项目覆盖' : '继承全局'}
                </span>
                <span className="pcd-code">.story-pilot/self-check.md</span>
              </dd>
            </div>
          </div>
        </dl>
      </section>

      {blocked ? (
        <div className="banner error mt14" role="alert">
          <div>
            <b>暂不能启动迭代：</b>
            {project.platform === 'unsupported' ? '远端平台不受支持；可以查看项目，但不能自动提交 MR / PR。' : null}
            {!project.trellisOk
              ? `Trellis 未就绪：${project.trellisWarnings.join('；') || '缺少 .trellis 或技能视图'}`
              : null}
          </div>
        </div>
      ) : null}

      <section className="panel mt16" data-testid="project-iterations">
        <div className="panel-head">
          <div>
            <div className="panel-title">
              <GitBranch size={15} aria-hidden /> 需求与迭代
            </div>
          </div>
          <span className="caption">
            {activeCount} 个活跃 · 共 {iterations.length} 个
          </span>
        </div>
        <div className="task-list">
          {iterations.length === 0 ? (
            <div className="task-row compact">
              <div className="task-main">
                <div className="task-desc">还没有迭代。新建迭代会从一条飞书需求开始，启动后配置冻结。</div>
              </div>
            </div>
          ) : (
            iterations.map((iteration) => <IterationRow key={iteration.id} iteration={iteration} />)
          )}
        </div>
      </section>

      {project.trellisWarnings.length > 0 ? (
        <div className="subtle-note mt14">
          <ExternalLink size={13} aria-hidden /> {project.trellisWarnings.join('；')}
        </div>
      ) : null}

      {settingsOpen ? <ProjectSettingsDrawer project={project} onClose={() => setSettingsOpen(false)} /> : null}
    </>
  );
}
