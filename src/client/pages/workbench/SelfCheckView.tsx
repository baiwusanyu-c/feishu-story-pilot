import { CircleCheck, Info, Play } from 'lucide-react';
import { ActionButton } from '../../components/ActionButton';
import { Chip } from '../../components/Chip';
import { TaskRow } from '../../components/TaskRow';
import { SimpleSummary } from '../../components/SimpleSummary';
import { useApp } from '../../state/AppContext';
import { SELF_CHECK_CHIP } from '../../lib/format';
import { selfCheckTaskHint, snapshotNowMs } from '../../lib/progress';
import type { Iteration, TaskSelfCheck } from '../../types';

export function selfCheckSourceLabel(source: TaskSelfCheck['source'] | undefined): string {
  switch (source) {
    case 'task':
      return '任务级已设置';
    case 'project':
      return '继承项目设置';
    case 'global':
      return '继承全局默认';
    default:
      return '内置模板';
  }
}

export function SelfCheckView({ iteration }: { iteration: Iteration }) {
  const { state, actions } = useApp();
  const stage = iteration.stages['self-check'];
  const tasks = iteration.tasks;
  const passed = tasks.filter((task) => task.selfCheck?.status === 'passed').length;
  const running = tasks.filter((task) => task.selfCheck?.status === 'running').length;
  const overrides = tasks.filter((task) => Boolean(task.selfCheck?.prompt)).length;
  const notStarted = tasks.filter((task) => (task.selfCheck?.status ?? 'not_started') !== 'passed');
  const busy = Boolean(state.busy[`selfcheck:all:${iteration.id}`]);
  const nowMs = snapshotNowMs(state.snapshot);

  if (!stage) return null;

  return (
    <>
      <SimpleSummary
        kicker="手动触发"
        title={stage.status === 'passed' ? '全部任务已自检通过并归档' : '先确认任务级自检，再选择批量或单个开始'}
        description="项目级自检在「项目设置」中维护；此处只配置任务级覆盖。自检不会自动开始。"
        metrics={[
          { value: tasks.length, label: '任务' },
          { value: running, label: '自检中', tone: running > 0 ? 'info' : undefined },
          { value: overrides, label: '任务级覆盖' },
        ]}
      />

      <section className="panel mt14" data-testid="selfcheck-list">
        <div className="panel-head">
          <div>
            <div className="panel-title">
              <CircleCheck size={15} aria-hidden /> 任务自检
            </div>
            <div className="panel-sub">
              每个任务在自己的 worktree 内运行自检：独立评审只评不改，不通过时由 Agent
              自动修改并重检，达到最大轮次后保留结果。
            </div>
          </div>
          <ActionButton
            tone="primary"
            size="sm"
            loading={busy}
            icon={<Play size={13} aria-hidden />}
            disabled={notStarted.length === 0 || stage.status === 'passed'}
            onClick={() => void actions.startSelfCheck(iteration.id)}
            data-testid="start-all-selfcheck"
          >
            批量开始自检
          </ActionButton>
        </div>
        <div className="task-list">
          {tasks.map((task) => {
            const selfCheck = task.selfCheck;
            const status = selfCheck?.status ?? 'not_started';
            const chip = SELF_CHECK_CHIP[status];
            const orb =
              status === 'passed' ? '✓' : status === 'running' ? String(task.index + 1) : String(task.index + 1);
            const orbTone = status === 'passed' ? 'done' : status === 'running' ? 'wait' : 'default';
            const rounds = selfCheck?.rounds ?? [];
            const runningRound = [...rounds].reverse().find((round) => round.status === 'running');
            const source = selfCheck?.source ?? 'project';
            const live = selfCheckTaskHint(task, nowMs);
            const baseDesc =
              status === 'running'
                ? `自检规则：${selfCheckSourceLabel(source)} · 第 ${runningRound?.round ?? rounds.length} 轮`
                : `自检规则：${selfCheckSourceLabel(source)}${selfCheck?.promptSha256 ? ` · 提示词 ${selfCheck.promptSha256.slice(0, 8)}` : ''}`;
            return (
              <TaskRow
                key={task.taskId}
                orb={orb}
                orbTone={orbTone}
                testId={`selfcheck-task-${task.taskId}`}
                title={
                  <>
                    <span className="task-id">{task.taskId}</span>
                    <span>{task.title}</span>
                  </>
                }
                chips={
                  <>
                    <Chip tone={chip.tone}>{chip.label}</Chip>
                    {selfCheck?.behaviorChanged ? <Chip tone="amber">行为已变化</Chip> : null}
                  </>
                }
                description={
                  live ? (
                    <>
                      {baseDesc} · <span className="task-live-hint">{live}</span>
                    </>
                  ) : (
                    baseDesc
                  )
                }
                actions={
                  <>
                    <button
                      type="button"
                      className="quiet-link fsp-plain-btn"
                      onClick={() => actions.openDrawer(task.taskId, 'self-check-settings')}
                      data-testid={`selfcheck-settings-${task.taskId}`}
                    >
                      自检设置
                    </button>
                    {status === 'not_started' || status === 'failed' || status === 'interrupted' ? (
                      <button
                        type="button"
                        className="quiet-link is-primary fsp-plain-btn"
                        onClick={() => void actions.startSelfCheck(iteration.id, task.taskId)}
                        data-testid={`start-selfcheck-${task.taskId}`}
                      >
                        开始自检
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="quiet-link fsp-plain-btn"
                        onClick={() => actions.openDrawer(task.taskId, 'self-check-progress')}
                        data-testid={`selfcheck-progress-${task.taskId}`}
                      >
                        查看进度
                      </button>
                    )}
                  </>
                }
              />
            );
          })}
        </div>
      </section>

      {passed === tasks.length && tasks.length > 0 ? (
        <div className="banner success mt14">
          <CircleCheck size={14} aria-hidden />
          <div>
            <b>全部任务已完成自检与 trellis-finish-work 归档。</b> 全部改动（含 Trellis
            任务文件）已合回开发主分支；如果自检改变了用户可感知行为，请回到验收复验。
          </div>
        </div>
      ) : null}

      <div className="subtle-note mt14">
        <Info size={13} aria-hidden /> 自检不通过时由 Agent 在当前任务 worktree 内自动修改并重检；达到最大轮次（
        {iteration.config.selfCheck.maxRounds} 轮）后停止并保留结果，仅在对应任务日志 / 抽屉中查看。
      </div>
    </>
  );
}
