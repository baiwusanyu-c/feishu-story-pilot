import { useMemo } from 'react';
import { Clock, Folder, Plus, AlertCircle, Settings } from 'lucide-react';
import { ActionButton } from '../components/ActionButton';
import { Chip } from '../components/Chip';
import { EmptyState } from '../components/EmptyState';
import { TaskRow } from '../components/TaskRow';
import { StoryPilotMark } from '../components/StoryPilotMark';
import { Crumb } from '../components/PageHeader';
import { useApp } from '../state/AppContext';
import { pendingTodoOf } from '../lib/flow';
import { agentLabel, formatDateTime, platformLabel } from '../lib/format';
import { assignProjectTones, type ProjectTone } from '../lib/projectTone';
import type { Project } from '../types';

function ProjectCard({ project, tone }: { project: Project; tone: ProjectTone }) {
  const { state, actions } = useApp();
  const iterations = state.snapshot?.iterations ?? [];
  const ownActive = iterations.filter(
    (iteration) => iteration.projectId === project.id && iteration.status === 'active',
  );
  const active = project.activeIterations > 0;
  const latestBranch = ownActive[0]?.developmentBranch ?? project.defaultBranch;
  return (
    <article
      className={`card project-card${active ? ' is-primary' : ''}`}
      data-testid={`project-card-${project.id}`}
      aria-labelledby={`project-title-${project.id}`}
      onClick={() => actions.openProject(project.id)}
    >
      <div className="pc-glow" aria-hidden />
      <div className="project-head">
        <div className="project-icon" data-tone={tone} data-testid={`project-icon-${project.id}`}>
          <Folder size={19} aria-hidden />
        </div>
        <div className="grow">
          <button
            type="button"
            className="project-title fsp-plain-btn"
            id={`project-title-${project.id}`}
            onClick={(event) => {
              event.stopPropagation();
              actions.openProject(project.id);
            }}
            data-testid={`open-project-${project.id}`}
          >
            {project.title}
          </button>
          <div className="project-path">{project.path}</div>
        </div>
        {active ? <Chip tone="brand">有活跃迭代</Chip> : <Chip tone="neutral">空闲</Chip>}
      </div>
      <div className="row wrap mt12">
        <Chip tone={project.trellisOk ? 'green' : 'red'}>
          {project.trellisOk ? `Trellis ${project.trellisVersion ?? ''}`.trim() : 'Trellis 未就绪'}
        </Chip>
        <Chip tone="neutral">{platformLabel(project.platform)}</Chip>
        <Chip tone="brand">{agentLabel(project.defaults.agent)}</Chip>
      </div>
      <div className="project-stats">
        <div className="project-stat">
          <b>{project.activeIterations}</b>
          <span>活跃迭代</span>
        </div>
        <div className="project-stat">
          <b>{project.totalIterations}</b>
          <span>历史迭代</span>
        </div>
        <div className="project-stat">
          <b>{project.pendingCount}</b>
          <span>待我处理</span>
        </div>
      </div>
      <div className="project-foot">
        <span className="mono-code">{latestBranch}</span>
        {ownActive.length > 0 ? (
          <button
            type="button"
            className="quiet-link is-primary right fsp-plain-btn"
            onClick={(event) => {
              event.stopPropagation();
              actions.openWorkbench(project.id, ownActive[0]!.id, ownActive[0]!.stage);
            }}
            data-testid={`open-workbench-${project.id}`}
          >
            打开工作台 →
          </button>
        ) : (
          <button
            type="button"
            className="quiet-link right fsp-plain-btn"
            onClick={(event) => {
              event.stopPropagation();
              actions.openWizard(project.id);
            }}
            data-testid={`new-iteration-${project.id}`}
          >
            新建迭代 →
          </button>
        )}
      </div>
    </article>
  );
}

export function ProjectsPage() {
  const { state, actions } = useApp();
  const snapshot = state.snapshot;
  const projectTones = useMemo(() => assignProjectTones(snapshot?.projects ?? []), [snapshot?.projects]);
  const todos = useMemo(() => {
    if (!snapshot) return [];
    const out: Array<{
      iterationId: string;
      projectId: string;
      node: string;
      title: string;
      description: string;
      chip: string;
      chipTone: string;
      actionLabel: string;
    }> = [];
    for (const iteration of snapshot.iterations) {
      const todo = pendingTodoOf(iteration, iteration.projectTitle);
      if (todo) out.push(todo);
    }
    return out;
  }, [snapshot]);

  if (!snapshot) return null;

  const pendingCount = todos.length;
  const visibleTodos = todos.slice(0, 4);
  const activeIterations = snapshot.iterations.filter((iteration) => iteration.status === 'active').length;
  const syncTime = formatDateTime(snapshot.generatedAt);
  const syncLabel = syncTime === '—' ? '—' : syncTime.slice(11);

  return (
    <div className="fsp-home-page" data-testid="home-page">
      <Crumb items={[{ label: '项目' }]} />
      <header className="fsp-home-hero" aria-label="需求领航员首页">
        <div className="fsp-home-top">
          <div className="fsp-home-brand">
            <StoryPilotMark size={64} className="fsp-home-icon" />
            <div>
              <h1 className="fsp-home-title">需求领航员</h1>
              <p className="fsp-home-tagline">把一条飞书需求，从 PRD 领航到可提测。</p>
            </div>
          </div>
          <div className="fsp-home-actions">
            <ActionButton
              tone="clear"
              size="md"
              icon={<Settings size={15} aria-hidden />}
              onClick={() => actions.goSettings()}
              data-testid="open-settings"
            >
              设置
            </ActionButton>
            <ActionButton
              tone="primary"
              size="md"
              icon={<Plus size={15} aria-hidden />}
              onClick={() => actions.openAddProject()}
              data-testid="add-project-button"
            >
              添加本地项目
            </ActionButton>
          </div>
        </div>
        <div className="fsp-home-brief">
          <div className="fsp-home-metrics" data-testid="home-metrics">
            <span className="fsp-home-metric">
              <b>{snapshot.projects.length}</b>
              <span> 个项目</span>
            </span>
            <span className="fsp-home-metric">
              <b>{activeIterations}</b>
              <span> 个活跃迭代</span>
            </span>
            <span className="fsp-home-metric fsp-home-metric-attn" data-testid="home-pending-metric">
              <span className="fsp-home-metric-dot" aria-hidden />
              <b>{pendingCount}</b>
              <span> 个待我处理</span>
            </span>
          </div>
          <span className="fsp-home-last-sync">最后同步 {syncLabel}</span>
        </div>
      </header>

      <section className="panel mt16" data-testid="pending-panel">
        <div className="panel-head">
          <div>
            <div className="panel-title">
              <Clock size={15} aria-hidden /> 待我处理
            </div>
          </div>
          <button type="button" className="quiet-link fsp-plain-btn" onClick={() => actions.goReminders()}>
            查看全部 →
          </button>
        </div>
        <div className="task-list">
          {visibleTodos.length === 0 ? (
            <div className="task-row compact">
              <div className="task-main">
                <div className="task-desc">当前没有等待你处理的事项。你可以从下方任意项目新建迭代。</div>
              </div>
            </div>
          ) : (
            visibleTodos.map((todo) => (
              <TaskRow
                key={todo.iterationId}
                orb="!"
                orbTone="wait"
                title={todo.title}
                chips={<Chip tone={todo.chipTone as 'amber'}>{todo.chip}</Chip>}
                description={todo.description}
                testId={`todo-${todo.iterationId}`}
                onOpen={() => actions.openWorkbench(todo.projectId, todo.iterationId, todo.node as 'clarify')}
                actions={
                  <button
                    type="button"
                    className="quiet-link is-primary fsp-plain-btn"
                    onClick={() => actions.openWorkbench(todo.projectId, todo.iterationId, todo.node as 'clarify')}
                  >
                    {todo.actionLabel}
                  </button>
                }
              />
            ))
          )}
        </div>
      </section>

      {snapshot.projects.length === 0 ? (
        <div className="mt16">
          <EmptyState
            icon={<Folder size={20} aria-hidden />}
            title="还没有本地项目"
            description="选择一个本地 Git 仓库接入：插件会探测远端平台、Trellis 与可用 Agent，然后把一条飞书需求从 PRD 推进到可提测的 MR / PR。"
            action={
              <ActionButton
                tone="primary"
                size="md"
                icon={<Plus size={13} aria-hidden />}
                onClick={() => actions.openAddProject()}
              >
                添加本地项目
              </ActionButton>
            }
          />
        </div>
      ) : (
        <>
          <div className="fsp-home-list-head">
            <h2 id="fsp-projects-heading">项目</h2>
            <span>{snapshot.projects.length} 个项目</span>
            <span className="fsp-home-list-rule" aria-hidden="true" />
          </div>
          <div className="project-grid" data-testid="project-grid" aria-labelledby="fsp-projects-heading">
            {snapshot.projects.map((project) => (
              <ProjectCard key={project.id} project={project} tone={projectTones.get(project.id) ?? 'jade'} />
            ))}
          </div>
        </>
      )}
      <div className="subtle-note mt14">
        <AlertCircle size={13} aria-hidden />
        未提交的改动只会提醒，不会自动 stash / reset；工作区被占用前，插件不会自动切分支或覆盖你的改动。
      </div>
    </div>
  );
}
