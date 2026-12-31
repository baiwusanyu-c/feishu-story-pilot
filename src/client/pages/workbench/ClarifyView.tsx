import { Check, FileText, Layers, Play, RotateCcw } from 'lucide-react';
import { ActionButton } from '../../components/ActionButton';
import { Chip } from '../../components/Chip';
import { TaskRow } from '../../components/TaskRow';
import { SimpleSummary } from '../../components/SimpleSummary';
import { useApp } from '../../state/AppContext';
import { APPROVAL_CHIP, TASK_TYPE_LABELS, formatHours } from '../../lib/format';
import { pendingApprovalCount } from '../../lib/flow';
import type { Iteration } from '../../types';

export function ClarifyView({ iteration }: { iteration: Iteration }) {
  const { state, actions } = useApp();
  const stage = iteration.stages.clarify;
  const clarifyPassed = stage?.status === 'passed';
  const running = stage?.status === 'running' || Boolean(state.busy[`clarify:${iteration.id}`]);
  const pending = pendingApprovalCount(iteration.tasks);
  const approved = iteration.tasks.filter((task) => task.approval === 'approved').length;
  const rejected = iteration.tasks.filter((task) => task.approval === 'rejected').length;
  const version = Math.max(1, stage?.round ?? 1);

  if (!stage || stage.status === 'not_started') {
    return (
      <>
        <SimpleSummary
          kicker="需求澄清"
          title={running ? 'Agent 正在拆解需求…' : '还没有任务清单'}
          description="使用选定 Agent 与「需求澄清任务拆分」技能，以架构师视角阅读 PRD 与项目上下文，输出结构化任务清单草案。"
        />
        <section className="panel mt14">
          <div className="panel-body row between">
            <div>
              <div className="strong">开始需求澄清</div>
              <div className="caption mt6">PRD 快照已冻结；拆解完成后需要你逐条审批。</div>
            </div>
            <ActionButton
              tone="primary"
              size="sm"
              loading={running}
              icon={<Play size={13} aria-hidden />}
              onClick={() => void actions.startClarify(iteration.id)}
              data-testid="start-clarify"
            >
              开始需求澄清
            </ActionButton>
          </div>
        </section>
      </>
    );
  }

  if (stage.status === 'running' && iteration.tasks.length === 0) {
    return (
      <>
        <SimpleSummary
          kicker="需求澄清 · Agent 运行中"
          title="正在读取 PRD 并拆解任务…"
          description="进度显示在流程导航下方；完成后任务清单会出现在这里，由你逐条审批。"
        />
        <section className="panel mt14">
          <div className="panel-body">
            <div className="caption">
              本阶段只读取 PRD 与项目代码，不修改任何文件。PRD 由 Agent 直接读取链接中的最新正文。
            </div>
          </div>
        </section>
      </>
    );
  }

  return (
    <>
      <SimpleSummary
        kicker={`任务清单 v${version}`}
        title={
          clarifyPassed
            ? `${iteration.tasks.length} 个任务已全部通过并冻结`
            : `${iteration.tasks.length} 个任务展示，${pending} 个待你审批`
        }
        description={
          clarifyPassed
            ? '清单版本与基础提示词已冻结；页面设计与 API 实现已同时启动（无需设计的任务自动跳过）。'
            : '点击「查看」看详情，点击「修改」进入编辑抽屉；审批通过的任务会锁定。'
        }
        metrics={[
          { value: iteration.tasks.length, label: '当前任务' },
          { value: pending, label: '待审批', tone: pending > 0 ? 'wait' : undefined },
          { value: approved, label: '已通过', tone: 'ok' },
        ]}
      />

      {rejected > 0 && !clarifyPassed ? (
        <div className="banner warn mt14" role="status">
          <RotateCcw size={14} aria-hidden />
          <div className="grow">
            <b>{rejected} 个任务已退回修改。</b> 重新拆解只会处理退回任务与修改意见，已通过任务保持锁定。
          </div>
          <ActionButton
            tone="clear"
            size="sm"
            onClick={() => void actions.reworkClarify(iteration.id)}
            data-testid="rework-clarify"
          >
            重新拆解退回任务
          </ActionButton>
        </div>
      ) : null}

      <section className="panel mt14" data-testid="task-list">
        <div className="panel-head">
          <div>
            <div className="panel-title">
              <Layers size={15} aria-hidden /> 任务清单
            </div>
            <div className="panel-sub">
              每个任务至少包含验证点、预估工时、是否需设计、基础提示词；详情与审批在抽屉中完成。
            </div>
          </div>
          <div className="row">
            <Chip tone="neutral">{iteration.tasks.length} 个任务</Chip>
          </div>
        </div>
        <div className="task-list">
          {iteration.tasks.length === 0 ? (
            <div className="task-row compact">
              <div className="task-main">
                <div className="task-desc">任务清单为空；请重新开始需求澄清。</div>
              </div>
            </div>
          ) : (
            iteration.tasks.map((task) => {
              const approval = APPROVAL_CHIP[task.approval];
              const typeLabel = task.types.map((type) => TASK_TYPE_LABELS[type] ?? type).join(' / ');
              const orb =
                task.approval === 'approved' ? '✓' : task.approval === 'rejected' ? '!' : String(task.index + 1);
              const orbTone = task.approval === 'approved' ? 'done' : task.approval === 'rejected' ? 'error' : 'wait';
              const locked = task.approval === 'approved' && !task.unlocked;
              return (
                <TaskRow
                  key={task.taskId}
                  orb={orb}
                  orbTone={orbTone}
                  testId={`clarify-task-${task.taskId}`}
                  title={
                    <>
                      <span className="task-id">{task.taskId}</span>
                      <span>{task.title}</span>
                    </>
                  }
                  chips={
                    <>
                      <Chip tone={approval.tone}>{approval.label}</Chip>
                      {task.unlocked ? <Chip tone="blue">已解锁</Chip> : null}
                      {task.needsDesign ? <Chip tone="brand">需设计</Chip> : null}
                    </>
                  }
                  description={
                    <>
                      {task.description} · {formatHours(task.estimateHours)} · {typeLabel || '任务'}
                      {task.dependencies.length > 0 ? ` · 依赖 ${task.dependencies.join('、')}` : ''}
                    </>
                  }
                  onOpen={() => actions.openDrawer(task.taskId, 'detail')}
                  actions={
                    clarifyPassed ? (
                      <button
                        type="button"
                        className="quiet-link fsp-plain-btn"
                        onClick={() => actions.openDrawer(task.taskId, 'detail')}
                      >
                        查看
                      </button>
                    ) : (
                      <>
                        {task.approval === 'pending' ? (
                          <button
                            type="button"
                            className="quiet-link is-primary fsp-plain-btn"
                            onClick={() => actions.openDrawer(task.taskId, 'approve')}
                            data-testid={`approve-${task.taskId}`}
                          >
                            审批
                          </button>
                        ) : null}
                        <button
                          type="button"
                          className="quiet-link fsp-plain-btn"
                          onClick={() => actions.openDrawer(task.taskId, 'detail')}
                        >
                          查看
                        </button>
                        {locked ? (
                          <button
                            type="button"
                            className="quiet-link fsp-plain-btn"
                            onClick={() => void actions.unlockTask(iteration.id, task.taskId)}
                            data-testid={`unlock-${task.taskId}`}
                          >
                            解锁
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="quiet-link fsp-plain-btn"
                            onClick={() => actions.openDrawer(task.taskId, 'edit')}
                            data-testid={`edit-${task.taskId}`}
                          >
                            修改
                          </button>
                        )}
                      </>
                    )
                  }
                />
              );
            })
          )}
        </div>
      </section>

      {!clarifyPassed && !running ? (
        <div className="row between mt14">
          <div className="caption">
            {rejected > 0 ? '退回任务需要重新拆解后才能审批。' : '你可以逐条审批，也可以一键通过全部待审批任务。'}
          </div>
          <ActionButton
            tone="primary"
            size="sm"
            icon={<Check size={13} aria-hidden />}
            disabled={pending === 0 || rejected > 0}
            onClick={() => void actions.approveAllTasks(iteration.id)}
            data-testid="approve-all-tasks"
          >
            通过全部待审批任务
          </ActionButton>
        </div>
      ) : null}

      <div className="subtle-note mt14">
        <FileText size={13} aria-hidden /> PRD：{iteration.prd.title ?? iteration.prd.url} · 由 Agent 现场读取 | Agent：
        {iteration.agent} | 分支：{iteration.developmentBranch}
      </div>
    </>
  );
}
