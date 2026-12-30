import { useState } from 'react';
import { Check, CircleCheck, Copy, GitBranch, GitMerge, Laptop } from 'lucide-react';
import { ActionButton } from '../../components/ActionButton';
import { Chip } from '../../components/Chip';
import { TaskRow } from '../../components/TaskRow';
import { SimpleSummary } from '../../components/SimpleSummary';
import { useApp } from '../../state/AppContext';
import { toast } from '@/toast';
import { copyText } from '../../lib/clipboard';
import { ACCEPTANCE_CHIP } from '../../lib/format';
import type { Iteration } from '../../types';

export function AcceptView({ iteration }: { iteration: Iteration }) {
  const { state, actions } = useApp();
  const stage = iteration.stages.accept;
  const tasks = iteration.tasks;
  const pendingCount = tasks.filter((task) => task.acceptance?.status === 'pending').length;
  const reworking = tasks.filter(
    (task) =>
      task.acceptance?.status === 'rejected' ||
      task.acceptance?.status === 'reworking' ||
      task.execution?.status === 'reworking',
  ).length;
  const branch = iteration.validationBranch ?? null;
  const busy = Boolean(state.busy[`accept-start:${iteration.id}`]);
  const [copied, setCopied] = useState(false);

  if (!stage) {
    return (
      <>
        <SimpleSummary
          kicker="实现验收"
          title="验证分支尚未创建"
          description="当所有任务至少达到「已实现」后，会创建或更新本迭代的本地验证分支（refs/heads/verify/...）；它不是 worktree，也不推送。"
        />
        <div className="panel mt14">
          <div className="panel-body row between">
            <div>
              <div className="strong">创建或更新本地验证分支</div>
              <div className="caption mt6">
                验证分支以开发主分支为起点，依次合并各任务分支；冲突由选定 Agent 解决并复核。
              </div>
            </div>
            <ActionButton
              tone="primary"
              size="sm"
              loading={busy}
              icon={<GitMerge size={13} aria-hidden />}
              onClick={() => void actions.startAcceptance(iteration.id)}
              data-testid="start-acceptance"
            >
              生成验证分支
            </ActionButton>
          </div>
        </div>
      </>
    );
  }

  const command = branch ? `git switch ${branch}` : '';
  const copy = async () => {
    if (!command) return;
    const ok = await copyText(command);
    if (ok) {
      setCopied(true);
      toast.success('已复制 git switch 命令');
      setTimeout(() => setCopied(false), 1500);
    } else {
      toast.error('复制失败，请手动选择命令文本');
    }
  };

  return (
    <>
      <SimpleSummary
        kicker={stage.status === 'passed' ? '验收已全部通过' : '验证分支已更新'}
        title={
          stage.status === 'passed'
            ? `${tasks.length} 个任务已全部通过验收`
            : `${tasks.length} 个任务展示，${reworking} 个返工中`
        }
        description="点「验收」打开抽屉；返工继续使用原 worktree / 会话，验证对象是本地分支而不是 worktree。"
      >
        {branch ? (
          <div className="context-line">
            <span className="branch-code accent">{branch}</span>
            <Chip tone="neutral">仅本地</Chip>
            <span className="mono-code">{command}</span>
            <button
              type="button"
              className="quiet-link is-primary fsp-plain-btn"
              onClick={() => void copy()}
              aria-label="复制 git switch 命令"
              data-testid="copy-switch-command"
            >
              {copied ? <Check size={12} aria-hidden /> : <Copy size={12} aria-hidden />}{' '}
              {copied ? '已复制' : '复制命令'}
            </button>
          </div>
        ) : null}
      </SimpleSummary>

      <section className="panel mt14" data-testid="accept-list">
        <div className="panel-head">
          <div>
            <div className="panel-title">
              <CircleCheck size={15} aria-hidden /> 验收清单
            </div>
            <div className="panel-sub">逐项确认验证点；不通过必须填写反馈，返工完成后回到同一任务的待验收。</div>
          </div>
          <div className="row">
            {stage.status === 'passed' ? (
              <Chip tone="green">全部通过</Chip>
            ) : (
              <Chip tone="amber">{pendingCount + reworking} 项待处理</Chip>
            )}
          </div>
        </div>
        <div className="task-list">
          {tasks.map((task) => {
            const acceptance = task.acceptance ?? { status: 'pending' as const };
            const chip = ACCEPTANCE_CHIP[acceptance.status];
            const passed = acceptance.status === 'passed';
            const rework =
              acceptance.status === 'rejected' ||
              acceptance.status === 'reworking' ||
              task.execution?.status === 'reworking';
            const orb = passed ? '✓' : rework ? '!' : String(task.index + 1);
            const orbTone = passed ? 'done' : rework ? 'error' : 'wait';
            const designCount = (iteration.stages.design?.designs ?? []).find((d) => d.taskId === task.taskId);
            const detail = [
              `验证点 ${task.verificationPoints.length}/${task.verificationPoints.length}`,
              designCount ? `设计 v${designCount.version}` : null,
              task.types.includes('api') ? 'API 契约' : null,
            ]
              .filter(Boolean)
              .join(' · ');
            return (
              <TaskRow
                key={task.taskId}
                orb={orb}
                orbTone={orbTone}
                testId={`accept-task-${task.taskId}`}
                title={
                  <>
                    <span className="task-id">{task.taskId}</span>
                    <span>{task.title}</span>
                  </>
                }
                chips={<Chip tone={chip.tone}>{chip.label}</Chip>}
                description={rework && acceptance.feedback ? `已填写反馈：${acceptance.feedback}` : detail}
                onOpen={() => actions.openDrawer(task.taskId, 'accept')}
                actions={
                  passed ? (
                    <button
                      type="button"
                      className="quiet-link fsp-plain-btn"
                      onClick={() => actions.openDrawer(task.taskId, 'accept')}
                    >
                      查看
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="quiet-link is-primary fsp-plain-btn"
                      onClick={() => actions.openDrawer(task.taskId, 'accept')}
                      data-testid={`accept-${task.taskId}`}
                    >
                      验收
                    </button>
                  )
                }
              />
            );
          })}
        </div>
      </section>

      <div className="subtle-note mt14">
        <Laptop size={13} aria-hidden /> 在本地验证分支上启动开发服务器；插件只展示分支名、最新提交与 git switch
        命令，不替你启动服务。
        {iteration.validationCommit ? (
          <>
            {' '}
            最新提交：<span className="mono-code">{iteration.validationCommit.slice(0, 7)}</span>
          </>
        ) : null}
      </div>
      <div className="subtle-note mt10">
        <GitBranch size={13} aria-hidden /> 验证分支始终是真实本地分支 refs/heads/verify/...；不会推送，也不会创建汇总
        MR / PR。
      </div>
    </>
  );
}
