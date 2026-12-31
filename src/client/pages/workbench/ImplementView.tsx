import { GitBranch, Layers, Play, RefreshCw } from 'lucide-react';
import { ActionButton } from '../../components/ActionButton';
import { Chip } from '../../components/Chip';
import { TaskRow } from '../../components/TaskRow';
import { SimpleSummary } from '../../components/SimpleSummary';
import { useApp } from '../../state/AppContext';
import { EXECUTION_CHIP } from '../../lib/format';
import { snapshotNowMs, taskRunHint } from '../../lib/progress';
import type { Iteration } from '../../types';

export function ImplementView({ iteration }: { iteration: Iteration }) {
  const { state, actions } = useApp();
  const stage = iteration.stages.implement;
  const tasks = iteration.tasks;
  const done = tasks.filter((task) => task.execution?.status === 'implemented').length;
  const runningCount = tasks.filter((task) => ['running', 'reworking'].includes(task.execution?.status ?? '')).length;
  const queued = tasks.filter((task) =>
    ['not_started', 'queued', 'blocked', 'failed', 'interrupted'].includes(task.execution?.status ?? 'not_started'),
  ).length;
  const syncPassed = iteration.stages.sync?.status === 'passed';
  const anyStarted = tasks.some((task) => task.execution && task.execution.status !== 'not_started');
  const feishuFailed = tasks.filter((task) => task.execution?.feishuTaskStatus === 'failed').length;
  const busy = Boolean(state.busy[`implement:${iteration.id}`]);
  const nowMs = snapshotNowMs(state.snapshot);

  if (!stage || stage.status === 'not_started') {
    return (
      <>
        <SimpleSummary
          kicker="需求实现"
          title="等待页面设计与 API 实现汇合"
          description="两边的门禁都通过后，才把阶段结果合入开发主分支、生成最终任务提示词并创建任务执行上下文。"
        />
        <div className="banner mt14">
          <GitBranch size={14} aria-hidden />
          <div>
            <b>当前汇合门禁：</b>页面设计 {iteration.stages.design?.status ?? 'not_started'} · API 实现{' '}
            {iteration.stages.api?.status ?? 'not_started'}。两项都完成后自动进入实现准备。
          </div>
        </div>
      </>
    );
  }

  return (
    <>
      <SimpleSummary
        kicker={syncPassed ? '阶段产物已合入基线' : '需求实现'}
        title={
          stage.status === 'passed'
            ? `${tasks.length} 个任务已全部实现`
            : `${tasks.length} 个任务展示，${runningCount} 个正在实现`
        }
        description="每个任务固定 worktree 与会话；执行信息在任务抽屉中查看。"
        metrics={[
          { value: done, label: '已完成', tone: 'ok' },
          { value: runningCount, label: '运行中', tone: runningCount > 0 ? 'info' : undefined },
          { value: queued, label: '等待 / 排队' },
        ]}
      />

      {feishuFailed > 0 ? (
        <div className="banner warn mt14" role="alert">
          <RefreshCw size={14} aria-hidden />
          <div className="grow">
            <b>飞书任务同步失败：</b>
            {feishuFailed} 个任务尚未写入开发联调节点。本地实现不受影响；重试前会先查既有映射，不会重复创建任务。
          </div>
          <ActionButton
            tone="clear"
            size="sm"
            onClick={() => void actions.syncFeishuTasks(iteration.id)}
            data-testid="retry-feishu-sync"
          >
            重试同步
          </ActionButton>
        </div>
      ) : null}

      {!anyStarted && stage.status !== 'passed' ? (
        <div className="panel mt14">
          <div className="panel-body row between">
            <div>
              <div className="strong">开始任务实现</div>
              <div className="caption mt6">
                每个任务从开发主分支切出独立分支与 worktree，并绑定一个 Code Agent 会话。
              </div>
            </div>
            <ActionButton
              tone="primary"
              size="sm"
              loading={busy}
              icon={<Play size={13} aria-hidden />}
              onClick={() => void actions.startImplementation(iteration.id)}
              data-testid="start-implementation"
            >
              开始任务实现
            </ActionButton>
          </div>
        </div>
      ) : null}

      <section className="panel mt14" data-testid="implement-list">
        <div className="panel-head">
          <div>
            <div className="panel-title">
              <Layers size={15} aria-hidden /> 任务执行
            </div>
            <div className="panel-sub">同一任务同一时刻只允许一个运行实例；不同任务可并行，合并操作串行。</div>
          </div>
          <span className="caption">共 {tasks.length} 项</span>
        </div>
        <div className="task-list">
          {tasks.map((task) => {
            const chip = EXECUTION_CHIP[task.execution?.status ?? 'not_started'];
            const implemented = task.execution?.status === 'implemented';
            const orb = implemented ? '✓' : String(task.index + 1);
            const orbTone = implemented
              ? 'done'
              : task.execution?.status === 'blocked' || task.execution?.status === 'failed'
                ? 'error'
                : 'wait';
            const meta = [
              task.execution?.branch,
              task.execution?.sessionId ? `session #${task.execution.sessionId}` : null,
              task.execution?.feishuTaskId ? `飞书任务 ${task.execution.feishuTaskId}` : null,
              task.execution?.commits ? `${task.execution.commits} 个提交` : null,
            ]
              .filter(Boolean)
              .join(' · ');
            const live = taskRunHint(task, nowMs);
            return (
              <TaskRow
                key={task.taskId}
                orb={orb}
                orbTone={orbTone}
                testId={`implement-task-${task.taskId}`}
                title={
                  <>
                    <span className="task-id">{task.taskId}</span>
                    <span>{task.title}</span>
                  </>
                }
                chips={<Chip tone={chip.tone}>{chip.label}</Chip>}
                description={
                  live ? (
                    <>
                      {meta || '等待分配 worktree 与会话'} · <span className="task-live-hint">{live}</span>
                    </>
                  ) : (
                    meta || '等待分配 worktree 与会话'
                  )
                }
                onOpen={() => actions.openDrawer(task.taskId, 'implement')}
                actions={
                  <button
                    type="button"
                    className="quiet-link fsp-plain-btn"
                    onClick={() => actions.openDrawer(task.taskId, 'implement')}
                    data-testid={`implement-detail-${task.taskId}`}
                  >
                    详情
                  </button>
                }
              />
            );
          })}
        </div>
      </section>

      <div className="subtle-note mt14">
        <GitBranch size={13} aria-hidden /> Worktree 根：.fsp-worktrees/{iteration.projectTitle} | 最终提示词已加入
        PRD、设计、API 与自检快照
      </div>
    </>
  );
}
