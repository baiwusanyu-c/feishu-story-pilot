import { useMemo, useState } from 'react';
import { Check, CircleCheck, Play, RotateCcw } from 'lucide-react';
import { ActionButton } from './ActionButton';
import { Chip } from './Chip';
import { DialogFooter, Drawer } from './Drawer';
import { FormField, Input, RadioRow, Textarea, Toggle } from './Form';
import { useApp } from '../state/AppContext';
import { currentIteration, currentTask } from '../state/appReducer';
import { toast } from '@/toast';
import { copyText } from '../lib/clipboard';
import {
  ACCEPTANCE_CHIP,
  APPROVAL_CHIP,
  EXECUTION_CHIP,
  SELF_CHECK_CHIP,
  TASK_TYPE_LABELS,
  formatDateTime,
  formatHours,
  parseVerificationPoints,
  shortSha,
} from '../lib/format';
import { selfCheckSourceLabel } from '../pages/workbench/SelfCheckView';
import type { Iteration, SelfCheckBaseline, Task, TaskPatch } from '../types';

function baselinePrompt(baseline: SelfCheckBaseline): string {
  if (baseline.source === 'project' && baseline.projectPrompt) return baseline.projectPrompt;
  if (baseline.source === 'global' && baseline.globalPrompt) return baseline.globalPrompt;
  return baseline.builtinPrompt;
}

function TaskDetailBody({ iteration, task }: { iteration: Iteration; task: Task }) {
  const { state, actions } = useApp();
  const frozen = iteration.stages.clarify?.status === 'passed';
  const approved = task.approval === 'approved';
  const busy = Boolean(state.busy[`task:${task.taskId}`]);
  const pending = task.approval === 'pending';
  return (
    <>
      <section className="panel inset">
        <div className="panel-head no-border">
          <div>
            <div className="panel-title">任务摘要</div>
          </div>
          <Chip tone="outline">v{task.version}</Chip>
        </div>
        <div className="panel-body">
          <div className="kv-grid">
            <div className="kv">
              <div className="k">目标</div>
              <div className="v">{task.goal}</div>
            </div>
            <div className="kv">
              <div className="k">预估工时 / 类型</div>
              <div className="v">
                {formatHours(task.estimateHours)} ·{' '}
                {task.types.map((type) => TASK_TYPE_LABELS[type] ?? type).join(' / ') || '任务'}
              </div>
            </div>
            <div className="kv">
              <div className="k">范围</div>
              <div className="v">{task.scope}</div>
            </div>
            <div className="kv">
              <div className="k">非目标</div>
              <div className="v">{task.nonGoals}</div>
            </div>
          </div>
          <div className="row wrap mt10">
            {task.needsDesign ? <Chip tone="brand">需页面设计</Chip> : <Chip tone="neutral">无需页面设计</Chip>}
            {task.dependencies.length > 0 ? <Chip tone="neutral">依赖 {task.dependencies.join('、')}</Chip> : null}
            {task.approval === 'rejected' && task.rejectionFeedback ? (
              <Chip tone="red">退回意见：{task.rejectionFeedback}</Chip>
            ) : null}
          </div>
          <div className="task-desc mt10">{task.description}</div>
        </div>
      </section>
      <section className="panel inset">
        <div className="panel-head no-border">
          <div>
            <div className="panel-title">验证点</div>
          </div>
          <span className="caption">{task.verificationPoints.length} 条</span>
        </div>
        <div className="panel-body">
          <div className="checklist">
            {task.verificationPoints.map((point, index) => (
              <div key={`${point}-${index}`} className="check-item">
                <i>{index + 1}</i>
                <span>{point}</span>
              </div>
            ))}
          </div>
        </div>
      </section>
      <section className="panel inset">
        <div className="panel-head no-border">
          <div>
            <div className="panel-title">基础提示词</div>
          </div>
          <button
            type="button"
            className="quiet-link fsp-plain-btn"
            onClick={() => {
              void copyText(task.basePrompt).then((ok) =>
                ok ? toast.success('已复制基础提示词') : toast.error('复制失败'),
              );
            }}
          >
            复制
          </button>
        </div>
        <div className="panel-body">
          <div className="code-block">{task.basePrompt}</div>
        </div>
      </section>
      <DialogFooter>
        <div className="side-actions">
          {!frozen && !approved ? (
            <ActionButton
              tone="clear"
              size="sm"
              onClick={() => actions.openDrawer(task.taskId, 'edit')}
              data-testid="drawer-edit-task"
            >
              编辑任务
            </ActionButton>
          ) : null}
          {!frozen && pending ? (
            <ActionButton
              tone="clear"
              size="sm"
              onClick={() => actions.openDrawer(task.taskId, 'approve')}
              data-testid="drawer-reject-task"
            >
              退回修改
            </ActionButton>
          ) : null}
          {!frozen && pending ? (
            <ActionButton
              tone="primary"
              size="sm"
              loading={busy}
              icon={<CircleCheck size={13} aria-hidden />}
              onClick={() => void actions.approveTask(iteration.id, task.taskId)}
              data-testid="drawer-approve-task"
            >
              审批通过
            </ActionButton>
          ) : null}
          {!frozen && approved ? (
            <ActionButton
              tone="clear"
              size="sm"
              onClick={() => void actions.unlockTask(iteration.id, task.taskId)}
              data-testid="drawer-unlock-task"
            >
              解锁修改
            </ActionButton>
          ) : null}
          {frozen ? <span className="caption">任务清单已冻结；修改请通过验收反馈或 Mock 回收提交。</span> : null}
        </div>
      </DialogFooter>
    </>
  );
}

function TaskApproveBody({ iteration, task }: { iteration: Iteration; task: Task }) {
  const { state, actions } = useApp();
  const [decision, setDecision] = useState<'approve' | 'reject'>('approve');
  const [feedback, setFeedback] = useState('');
  const [error, setError] = useState<string | null>(null);
  const busy = Boolean(state.busy[`task:${task.taskId}`]);

  const submit = async () => {
    if (decision === 'approve') {
      const ok = await actions.approveTask(iteration.id, task.taskId);
      if (ok) actions.closeDrawer();
      return;
    }
    if (!feedback.trim()) {
      setError('退回修改时必须填写修改意见');
      return;
    }
    const ok = await actions.rejectTask(iteration.id, task.taskId, feedback.trim());
    if (ok) actions.closeDrawer();
  };

  return (
    <>
      <section className="panel inset">
        <div className="panel-head no-border">
          <div>
            <div className="panel-title">任务摘要</div>
          </div>
          <Chip tone="outline">{formatHours(task.estimateHours)}</Chip>
        </div>
        <div className="panel-body">
          <div className="task-desc">
            范围：{task.scope}；非目标：{task.nonGoals}
          </div>
          <div className="divider-title mt12">
            <span>验证点</span>
          </div>
          <div className="checklist">
            {task.verificationPoints.map((point, index) => (
              <div key={`${point}-${index}`} className="check-item">
                <i>{index + 1}</i>
                <span>{point}</span>
              </div>
            ))}
          </div>
        </div>
      </section>
      <section className="panel inset">
        <div className="panel-head no-border">
          <div>
            <div className="panel-title">审批结果</div>
          </div>
          <Chip tone={decision === 'approve' ? 'green' : 'amber'}>
            {decision === 'approve' ? '通过并锁定' : '退回修改'}
          </Chip>
        </div>
        <div className="panel-body">
          <RadioRow
            name={`approve-${task.taskId}`}
            ariaLabel="审批结果"
            value={decision}
            onChange={(next) => {
              setDecision(next);
              setError(null);
            }}
            options={[
              { value: 'approve', label: '通过并锁定' },
              { value: 'reject', label: '退回修改' },
            ]}
          />
          <div className="feedback-box mt10">
            <Textarea
              aria-label="退回意见"
              data-testid="approve-feedback"
              placeholder="退回修改时填写修改意见；通过时可不填"
              rows={3}
              value={feedback}
              onChange={(event) => setFeedback(event.target.value)}
            />
          </div>
          {error ? (
            <div className="caption error-text mt6" role="alert">
              {error}
            </div>
          ) : null}
        </div>
      </section>
      <DialogFooter>
        <div className="side-actions">
          <ActionButton tone="clear" size="sm" onClick={() => actions.openDrawer(task.taskId, 'detail')}>
            查看任务详情
          </ActionButton>
          <ActionButton
            tone="primary"
            size="sm"
            loading={busy}
            icon={<CircleCheck size={13} aria-hidden />}
            onClick={() => void submit()}
            data-testid="submit-approval"
          >
            提交审批
          </ActionButton>
        </div>
      </DialogFooter>
    </>
  );
}

function TaskEditBody({ iteration, task }: { iteration: Iteration; task: Task }) {
  const { state, actions } = useApp();
  const [draft, setDraft] = useState<TaskPatch & { needsDesign: boolean; types: string[] }>({
    title: task.title,
    goal: task.goal,
    types: [...task.types],
    scope: task.scope,
    nonGoals: task.nonGoals,
    description: task.description,
    verificationPoints: [...task.verificationPoints],
    estimateHours: task.estimateHours,
    needsDesign: task.needsDesign,
    basePrompt: task.basePrompt,
    dependencies: [...task.dependencies],
  });
  const [pointsText, setPointsText] = useState(task.verificationPoints.join('\n'));
  const [depsText, setDepsText] = useState(task.dependencies.join(', '));
  const [error, setError] = useState<string | null>(null);
  const busy = Boolean(state.busy[`task:${task.taskId}`]);

  const save = async () => {
    const points = parseVerificationPoints(pointsText);
    if (!draft.title?.trim()) return setError('任务标题不能为空');
    if (!draft.basePrompt?.trim()) return setError('基础提示词不能为空');
    if (!Number.isFinite(Number(draft.estimateHours)) || Number(draft.estimateHours) <= 0)
      return setError('预估工时必须大于 0');
    if (points.length === 0) return setError('至少保留一条验证点');
    setError(null);
    const patch: TaskPatch = {
      title: draft.title?.trim(),
      goal: draft.goal?.trim(),
      types: draft.types,
      scope: draft.scope?.trim(),
      nonGoals: draft.nonGoals?.trim(),
      description: draft.description?.trim(),
      verificationPoints: points,
      estimateHours: Number(draft.estimateHours),
      needsDesign: draft.needsDesign,
      basePrompt: draft.basePrompt?.trim(),
      dependencies: depsText
        .split(/[,，\s]+/)
        .map((item) => item.trim())
        .filter(Boolean),
    };
    const ok = await actions.updateTask(iteration.id, task.taskId, patch);
    if (ok) actions.closeDrawer();
  };

  return (
    <>
      <section className="panel inset">
        <div className="panel-body">
          <FormField label="标题">
            <Input
              aria-label="标题"
              value={draft.title ?? ''}
              onChange={(event) => setDraft({ ...draft, title: event.target.value })}
              data-testid="edit-task-title"
            />
          </FormField>
          <FormField label="目标">
            <Textarea
              aria-label="目标"
              rows={2}
              value={draft.goal ?? ''}
              onChange={(event) => setDraft({ ...draft, goal: event.target.value })}
            />
          </FormField>
          <div className="form-grid">
            <FormField label="预估工时（小时）">
              <Input
                aria-label="预估工时"
                type="number"
                min={0.5}
                step={0.5}
                value={draft.estimateHours ?? 0}
                onChange={(event) => setDraft({ ...draft, estimateHours: Number(event.target.value) })}
                data-testid="edit-task-hours"
              />
            </FormField>
            <FormField label="需要页面设计">
              <div className="row">
                <Toggle
                  checked={Boolean(draft.needsDesign)}
                  onChange={(next) => setDraft({ ...draft, needsDesign: next })}
                  label="需要页面设计"
                />
                <span className="caption">{draft.needsDesign ? '是' : '否'}</span>
              </div>
            </FormField>
          </div>
          <FormField label="类型（可多选）">
            <div className="row wrap">
              {Object.entries(TASK_TYPE_LABELS).map(([type, label]) => {
                const on = draft.types?.includes(type) ?? false;
                return (
                  <button
                    key={type}
                    type="button"
                    className={`chip ${on ? 'chip-brand' : 'chip-outline'} fsp-plain-btn`}
                    aria-pressed={on}
                    onClick={() =>
                      setDraft({
                        ...draft,
                        types: on
                          ? (draft.types ?? []).filter((item) => item !== type)
                          : [...(draft.types ?? []), type],
                      })
                    }
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          </FormField>
          <div className="form-grid">
            <FormField label="范围">
              <Textarea
                aria-label="范围"
                rows={2}
                value={draft.scope ?? ''}
                onChange={(event) => setDraft({ ...draft, scope: event.target.value })}
              />
            </FormField>
            <FormField label="非目标">
              <Textarea
                aria-label="非目标"
                rows={2}
                value={draft.nonGoals ?? ''}
                onChange={(event) => setDraft({ ...draft, nonGoals: event.target.value })}
              />
            </FormField>
          </div>
          <FormField label="任务说明与边界">
            <Textarea
              aria-label="任务说明与边界"
              rows={3}
              value={draft.description ?? ''}
              onChange={(event) => setDraft({ ...draft, description: event.target.value })}
            />
          </FormField>
          <FormField label="建议依赖（T-01, T-02）">
            <Input
              aria-label="建议依赖"
              value={depsText}
              onChange={(event) => setDepsText(event.target.value)}
              placeholder="留空表示无依赖"
            />
          </FormField>
          <div className="divider-title mt14">
            <span>验证点（每行一条）</span>
            <span className="caption">{parseVerificationPoints(pointsText).length} 条</span>
          </div>
          <Textarea
            aria-label="验证点"
            rows={Math.max(3, parseVerificationPoints(pointsText).length + 1)}
            value={pointsText}
            onChange={(event) => setPointsText(event.target.value)}
            data-testid="edit-task-points"
          />
          <FormField label="基础提示词">
            <Textarea
              aria-label="基础提示词"
              rows={4}
              value={draft.basePrompt ?? ''}
              onChange={(event) => setDraft({ ...draft, basePrompt: event.target.value })}
              data-testid="edit-task-prompt"
            />
          </FormField>
        </div>
      </section>
      {error ? (
        <div className="banner error" role="alert">
          <div>{error}</div>
        </div>
      ) : null}
      <DialogFooter>
        <div className="side-actions">
          <ActionButton tone="clear" size="sm" onClick={() => actions.closeDrawer()}>
            取消
          </ActionButton>
          <ActionButton
            tone="primary"
            size="sm"
            loading={busy}
            icon={<CircleCheck size={13} aria-hidden />}
            onClick={() => void save()}
            data-testid="save-task-edit"
          >
            保存修改
          </ActionButton>
        </div>
      </DialogFooter>
    </>
  );
}

function TaskImplementBody({ iteration, task }: { iteration: Iteration; task: Task }) {
  const { state, actions } = useApp();
  const execution = task.execution;
  const busy = Boolean(state.busy[`task:${task.taskId}`]);
  const status = execution?.status ?? 'not_started';
  const chip = EXECUTION_CHIP[status];
  const retryable = ['blocked', 'failed', 'interrupted'].includes(status);
  return (
    <>
      <section className="panel inset">
        <div className="panel-head no-border">
          <div>
            <div className="panel-title">执行上下文</div>
          </div>
          <Chip tone={chip.tone}>{chip.label}</Chip>
        </div>
        <div className="panel-body">
          <div className="kv-grid">
            <div className="kv">
              <div className="k">分支</div>
              <div className="v mono" style={{ fontSize: 10 }}>
                {execution?.branch ?? '—'}
              </div>
            </div>
            <div className="kv">
              <div className="k">Worktree</div>
              <div className="v mono" style={{ fontSize: 10 }}>
                {execution?.worktree ?? '—'}
              </div>
            </div>
            <div className="kv">
              <div className="k">会话</div>
              <div className="v">
                {execution?.sessionId ? `#${execution.sessionId} · 已复用 ${execution.sessionReused ?? 0} 次` : '—'}
              </div>
            </div>
            <div className="kv">
              <div className="k">飞书任务</div>
              <div className="v">
                {execution?.feishuTaskId
                  ? `${execution.feishuTaskId} · ${execution.feishuTaskStatus === 'synced' ? '已同步' : execution.feishuTaskStatus === 'failed' ? '同步失败' : '待同步'}`
                  : '未创建'}
              </div>
            </div>
            <div className="kv">
              <div className="k">提交 / 改动文件</div>
              <div className="v">
                {execution?.commits ?? 0} 个提交 / {execution?.changedFiles?.length ?? 0} 个文件
              </div>
            </div>
            <div className="kv">
              <div className="k">返工次数 / 最近更新</div>
              <div className="v">
                {execution?.reworkCount ?? 0} 次 /{' '}
                {formatDateTime(execution?.finishedAt ?? execution?.startedAt ?? null)}
              </div>
            </div>
          </div>
          {execution?.error ? (
            <div className="banner error mt10" role="alert">
              <div>{execution.error}</div>
            </div>
          ) : null}
        </div>
      </section>
      <section className="panel inset">
        <div className="panel-head no-border">
          <div>
            <div className="panel-title">最终提示词快照</div>
          </div>
          <Chip tone={execution?.promptSnapshot ? 'green' : 'neutral'}>
            {execution?.promptSnapshot ? '只读' : '待生成'}
          </Chip>
        </div>
        <div className="panel-body">
          <div className="code-block">
            {execution?.promptSnapshot ??
              `任务：${task.taskId} ${task.title}\n基础提示词：\n${task.basePrompt}\n\n（实现准备完成后会冻结最终提示词快照：PRD + 设计产物 + API 契约 + 约束）`}
          </div>
          {execution?.promptSha256 ? (
            <div className="caption mt6">
              摘要：<span className="mono-code">{execution.promptSha256.slice(0, 16)}</span>
            </div>
          ) : null}
        </div>
      </section>
      <section className="panel inset">
        <div className="panel-head no-border">
          <div>
            <div className="panel-title">运行记录</div>
          </div>
          <button
            type="button"
            className="quiet-link fsp-plain-btn"
            onClick={() =>
              void actions.openLog(
                iteration.id,
                `${task.taskId} 运行日志`,
                `tasks/task-${String(task.index + 1).padStart(2, '0')}/round-01.json`,
              )
            }
          >
            完整日志 →
          </button>
        </div>
        <div className="panel-body">
          {(execution?.evidence ?? []).length === 0 ? (
            <div className="caption">
              {status === 'not_started' || status === 'queued'
                ? '任务尚未启动；运行时会在 worktree 内调用 trellis-start 并保存提示词与证据。'
                : '暂无运行记录。'}
            </div>
          ) : (
            (execution?.evidence ?? []).map((item, index) => (
              <div key={`${item}-${index}`} className="check-round">
                <div className="round-num">{index + 1}</div>
                <div>
                  <div className="strong">{index === 0 ? '任务启动' : `证据 ${index + 1}`}</div>
                  <div className="task-desc">{item}</div>
                </div>
              </div>
            ))
          )}
          {execution?.changedFiles && execution.changedFiles.length > 0 ? (
            <>
              <div className="divider-title mt12">
                <span>改动文件</span>
              </div>
              <div className="stack gap8">
                {execution.changedFiles.map((file) => (
                  <span key={file} className="mono-code">
                    {file}
                  </span>
                ))}
              </div>
            </>
          ) : null}
        </div>
      </section>
      <DialogFooter>
        <div className="side-actions">
          <ActionButton
            tone="clear"
            size="sm"
            onClick={() =>
              actions.openDialog({
                kind: 'info',
                title: `${task.taskId} 会话`,
                message: execution?.sessionId
                  ? `sessionId：${execution.sessionId}\nworktree：${execution.worktree ?? '—'}\n会话 ID 由 Code Agent 返回并原样保存；返工与自检优先恢复同一会话。`
                  : '该任务尚未创建会话。',
              })
            }
          >
            查看会话
          </ActionButton>
          <ActionButton
            tone="clear"
            size="sm"
            onClick={() =>
              void actions.openLog(
                iteration.id,
                `${task.taskId} 运行日志`,
                `tasks/task-${String(task.index + 1).padStart(2, '0')}/round-01.json`,
              )
            }
          >
            查看日志
          </ActionButton>
          {retryable ? (
            <ActionButton
              tone="primary"
              size="sm"
              loading={busy}
              icon={<RotateCcw size={13} aria-hidden />}
              onClick={() => void actions.retryTask(iteration.id, task.taskId)}
              data-testid="retry-task"
            >
              重试任务
            </ActionButton>
          ) : null}
        </div>
      </DialogFooter>
    </>
  );
}

function TaskAcceptBody({ iteration, task }: { iteration: Iteration; task: Task }) {
  const { state, actions } = useApp();
  const acceptance = task.acceptance;
  const stagePassed = iteration.stages.accept?.status === 'passed';
  const reworking = acceptance?.status === 'rejected' || task.execution?.status === 'reworking';
  const [decision, setDecision] = useState<'pass' | 'reject' | null>(
    acceptance?.status === 'passed' ? 'pass' : acceptance?.status === 'rejected' ? 'reject' : null,
  );
  const [feedback, setFeedback] = useState(acceptance?.feedback ?? '');
  const [error, setError] = useState<string | null>(null);
  const busy = Boolean(state.busy[`accept:${task.taskId}`]);
  const design = (iteration.stages.design?.designs ?? []).find((item) => item.taskId === task.taskId);
  const disabled = stagePassed || reworking;

  const submit = async () => {
    if (!decision) return setError('请选择「验证通过」或「验证不通过」');
    if (decision === 'reject' && !feedback.trim()) return setError('验证不通过时必须填写反馈');
    setError(null);
    const ok = await actions.submitAcceptance(
      iteration.id,
      task.taskId,
      decision === 'pass',
      decision === 'reject' ? feedback.trim() : undefined,
    );
    if (ok) actions.closeDrawer();
  };

  return (
    <>
      <section className="panel inset">
        <div className="panel-head no-border">
          <div>
            <div className="panel-title">验证点</div>
          </div>
          <Chip tone={ACCEPTANCE_CHIP[acceptance?.status ?? 'pending'].tone}>
            {ACCEPTANCE_CHIP[acceptance?.status ?? 'pending'].label}
          </Chip>
        </div>
        <div className="panel-body">
          <div className="checklist">
            {task.verificationPoints.map((point, index) => (
              <div key={`${point}-${index}`} className="check-item">
                <i>{index + 1}</i>
                <span>{point}</span>
              </div>
            ))}
          </div>
          <div className="row wrap mt10">
            {design ? <Chip tone="brand">Artideck v{design.version}</Chip> : null}
            {task.types.includes('api') ? <Chip tone="blue">API 契约</Chip> : null}
            <Chip tone="neutral">改动 {task.execution?.changedFiles?.length ?? 0} 文件</Chip>
            {task.execution?.commits ? <Chip tone="neutral">{task.execution.commits} 个提交</Chip> : null}
          </div>
          {acceptance?.feedback ? (
            <div className="banner warn mt10">
              <div>
                <b>上次验收反馈：</b>
                {acceptance.feedback}
              </div>
            </div>
          ) : null}
        </div>
      </section>
      <section className="panel inset">
        <div className="panel-head no-border">
          <div>
            <div className="panel-title">你的验收</div>
          </div>
          <Chip tone={stagePassed ? 'green' : reworking ? 'red' : 'amber'}>
            {stagePassed ? '已通过' : reworking ? '返工中' : '待提交'}
          </Chip>
        </div>
        <div className="panel-body">
          {reworking && !stagePassed ? (
            <div className="banner warn mb10" role="status">
              <div>
                <b>返工中：</b>已携带反馈回到原 worktree 与原会话；完成后会更新验证分支并回到待验收。
              </div>
            </div>
          ) : null}
          <RadioRow
            name={`accept-${task.taskId}`}
            ariaLabel="验收结果"
            value={decision}
            disabled={disabled || busy}
            onChange={(next) => {
              setDecision(next);
              setError(null);
            }}
            options={[
              { value: 'pass', label: '验证通过' },
              { value: 'reject', label: '验证不通过' },
            ]}
          />
          <div className="feedback-box mt10">
            <Textarea
              aria-label="验收反馈"
              data-testid="accept-feedback"
              placeholder="不通过时填写复现步骤或未满足的验证点"
              rows={3}
              value={feedback}
              disabled={disabled || busy}
              onChange={(event) => setFeedback(event.target.value)}
            />
          </div>
          {error ? (
            <div className="caption error-text mt6" role="alert">
              {error}
            </div>
          ) : null}
          {acceptance?.status === 'passed' && !stagePassed ? (
            <div className="caption mt8">你已标记通过；在全部任务通过前仍可修改自己的判断。</div>
          ) : null}
        </div>
      </section>
      <div className="subtle-note">
        <Check size={13} aria-hidden /> 验证对象是本地 Git 分支（{iteration.validationBranch ?? '—'}），不是
        worktree；不通过会回到原 worktree 与会话返工。
      </div>
      <DialogFooter>
        <div className="side-actions">
          <ActionButton
            tone="clear"
            size="sm"
            onClick={() =>
              actions.openDialog({
                kind: 'info',
                title: `${task.taskId} 会话`,
                message: task.execution?.sessionId
                  ? `sessionId：${task.execution.sessionId}\n返工会在原 worktree（${task.execution.worktree ?? '—'}）与原会话中携带反馈继续。`
                  : '该任务尚未创建会话。',
              })
            }
          >
            查看会话
          </ActionButton>
          <ActionButton
            tone="clear"
            size="sm"
            onClick={() =>
              void actions.openLog(
                iteration.id,
                `${task.taskId} 运行日志`,
                `tasks/task-${String(task.index + 1).padStart(2, '0')}/round-01.json`,
              )
            }
          >
            查看日志
          </ActionButton>
          <ActionButton
            tone="primary"
            size="sm"
            loading={busy}
            disabled={disabled}
            icon={<CircleCheck size={13} aria-hidden />}
            onClick={() => void submit()}
            data-testid="submit-acceptance"
          >
            提交验收
          </ActionButton>
        </div>
      </DialogFooter>
    </>
  );
}

function SelfCheckSettingsBody({ iteration, task }: { iteration: Iteration; task: Task }) {
  const { state, actions } = useApp();
  const baseline = iteration.config.selfCheck;
  const effective = task.selfCheck?.prompt?.trim() ? task.selfCheck.prompt : baselinePrompt(baseline);
  const [text, setText] = useState(effective);
  const [error, setError] = useState<string | null>(null);
  const busy = Boolean(state.busy[`self-check:${task.taskId}`]);
  const hasOverride = Boolean(task.selfCheck?.prompt);
  return (
    <>
      <section className="panel inset">
        <div className="panel-head no-border">
          <div>
            <div className="panel-title">任务级自检提示词</div>
          </div>
          <Chip tone={hasOverride ? 'brand' : 'neutral'}>
            {hasOverride ? '当前覆盖' : selfCheckSourceLabel(baseline.source)}
          </Chip>
        </div>
        <div className="panel-body">
          <div className="feedback-box">
            <Textarea
              aria-label="任务级自检提示词"
              data-testid="selfcheck-prompt"
              rows={6}
              value={text}
              onChange={(event) => setText(event.target.value)}
            />
          </div>
          <div className="caption mt8">
            留空表示继承项目设置；保存后只影响该任务。编辑时已预填当前生效提示词；清空即恢复继承。
          </div>
          {error ? (
            <div className="caption error-text mt6" role="alert">
              {error}
            </div>
          ) : null}
        </div>
      </section>
      <div className="subtle-note">
        解析优先级：任务级 &gt; 项目级（.story-pilot/self-check.md）&gt; 全局自定义 &gt;
        内置模板；任务开始自检时快照最终生效提示词及来源。
      </div>
      <DialogFooter>
        <div className="side-actions">
          <ActionButton
            tone="clear"
            size="sm"
            disabled={busy}
            onClick={async () => {
              setError(null);
              const ok = await actions.saveTaskSelfCheck(iteration.id, task.taskId, text.trim() ? text : null, false);
              if (ok) actions.closeDrawer();
            }}
            data-testid="save-selfcheck-only"
          >
            仅保存
          </ActionButton>
          <ActionButton
            tone="primary"
            size="sm"
            loading={busy}
            icon={<Play size={13} aria-hidden />}
            onClick={async () => {
              if (!text.trim() && hasOverride) {
                // Clearing returns to inherit and still starts the check.
              }
              const ok = await actions.saveTaskSelfCheck(iteration.id, task.taskId, text.trim() ? text : null, true);
              if (ok) actions.closeDrawer();
            }}
            data-testid="save-and-start-selfcheck"
          >
            保存并开始自检
          </ActionButton>
        </div>
      </DialogFooter>
    </>
  );
}

function SelfCheckProgressBody({ iteration, task }: { iteration: Iteration; task: Task }) {
  const { actions } = useApp();
  const selfCheck = task.selfCheck;
  const rounds = selfCheck?.rounds ?? [];
  const source = selfCheck?.source ?? 'project';
  const maxRounds = selfCheck?.maxRounds ?? iteration.config.selfCheck.maxRounds;
  const status = selfCheck?.status ?? 'not_started';
  return (
    <>
      <section className="panel inset">
        <div className="panel-head no-border">
          <div>
            <div className="panel-title">自检进度</div>
            <div className="panel-sub">
              规则来源：{selfCheckSourceLabel(source)} · 最大轮次 {maxRounds}
              {selfCheck?.promptSha256 ? ` · 摘要 ${selfCheck.promptSha256.slice(0, 8)}` : ''}
            </div>
          </div>
          <span className="quiet-link">
            {rounds.length} / {maxRounds} 轮
          </span>
        </div>
        <div className="panel-body">
          {rounds.length === 0 ? (
            <div className="caption">还未开始自检。点击任务行的「开始自检」，或先设置任务级提示词。</div>
          ) : (
            rounds.map((round) => (
              <div key={round.round} className="check-round">
                <div className={`round-num${round.status === 'running' || round.status === 'fixing' ? ' warn' : ''}`}>
                  {round.round}
                </div>
                <div>
                  <div className="strong">
                    {round.status === 'passed'
                      ? '自检通过 → 运行 trellis-finish-work'
                      : round.status === 'failed'
                        ? '自检不通过 → Agent 自动修改'
                        : round.status === 'fixing'
                          ? 'Agent 正在当前 worktree 修改'
                          : '正在重新自检'}
                  </div>
                  <div className="task-desc">{round.summary ?? '—'}</div>
                  {round.findings && round.findings.length > 0 ? (
                    <div className="caption mt6">发现：{round.findings.join('；')}</div>
                  ) : null}
                  {round.changedFiles && round.changedFiles.length > 0 ? (
                    <div className="caption mt6">改动：{round.changedFiles.join('、')}</div>
                  ) : null}
                </div>
              </div>
            ))
          )}
          {selfCheck?.residual && selfCheck.residual.length > 0 ? (
            <div className="banner warn mt10">
              <div>
                <b>残留问题：</b>
                {selfCheck.residual.join('；')}
              </div>
            </div>
          ) : null}
          {selfCheck?.behaviorChanged ? (
            <div className="banner warn mt10">
              <div>
                <b>自检改变了用户可感知行为。</b> 需要回到验收复验，而不是静默带入提测。
              </div>
            </div>
          ) : null}
          {selfCheck?.finishWork ? (
            <div className={`banner mt10${selfCheck.finishWork.status === 'done' ? ' success' : ''}`}>
              <div>
                <b>trellis-finish-work：</b>
                {selfCheck.finishWork.status === 'done'
                  ? (selfCheck.finishWork.message ?? '已完成，任务文件已归档。')
                  : selfCheck.finishWork.status === 'failed'
                    ? (selfCheck.finishWork.message ?? '运行失败，可在任务日志中查看原因。')
                    : '等待或正在运行…'}
              </div>
            </div>
          ) : null}
        </div>
      </section>
      <DialogFooter>
        <div className="side-actions">
          <span className="caption">状态：{SELF_CHECK_CHIP[status].label}</span>
          <ActionButton
            tone="clear"
            size="sm"
            onClick={() =>
              void actions.openLog(
                iteration.id,
                `${task.taskId} 自检日志`,
                `tasks/task-${String(task.index + 1).padStart(2, '0')}/round-01.json`,
              )
            }
          >
            查看日志
          </ActionButton>
          {status === 'failed' || status === 'interrupted' ? (
            <ActionButton
              tone="primary"
              size="sm"
              icon={<Play size={13} aria-hidden />}
              onClick={() => {
                void actions.startSelfCheck(iteration.id, task.taskId);
                actions.closeDrawer();
              }}
            >
              重新开始自检
            </ActionButton>
          ) : null}
        </div>
      </DialogFooter>
    </>
  );
}

export function TaskDrawer() {
  const { state, actions } = useApp();
  const drawer = state.drawer;
  const iteration = currentIteration(state);
  const task = currentTask(state);
  const mode = drawer?.kind === 'task' ? drawer.mode : 'detail';

  const header = useMemo(() => {
    if (!task || !iteration) return null;
    const approval = APPROVAL_CHIP[task.approval];
    const execution = EXECUTION_CHIP[task.execution?.status ?? 'not_started'];
    const acceptance = ACCEPTANCE_CHIP[task.acceptance?.status ?? 'pending'];
    const selfCheck = SELF_CHECK_CHIP[task.selfCheck?.status ?? 'not_started'];
    switch (mode) {
      case 'approve':
        return {
          title: '审批任务',
          caption: `${task.title} · 通过后任务规格会锁定`,
          chips: <Chip tone={approval.tone}>{approval.label}</Chip>,
        };
      case 'edit':
        return {
          title: '修改任务',
          caption: '保存后回到待审批；已通过的其他任务不受影响。',
          chips: <Chip tone="brand">编辑中</Chip>,
        };
      case 'implement':
        return {
          title: task.title,
          caption: 'worktree · session · 最终提示词 · 运行记录',
          chips: <Chip tone={execution.tone}>{execution.label}</Chip>,
        };
      case 'accept':
        return {
          title: task.title,
          caption: `验证分支 ${iteration.validationBranch ?? '—'} · commit ${shortSha(iteration.validationCommit)}`,
          chips: <Chip tone={acceptance.tone}>{acceptance.label}</Chip>,
        };
      case 'self-check-settings':
        return {
          title: '自检设置',
          caption: `${task.title} · 继承项目级 .story-pilot/self-check.md`,
          chips: <Chip tone={selfCheck.tone}>{selfCheck.label}</Chip>,
        };
      case 'self-check-progress':
        return {
          title: '自检进度',
          caption: `${task.title} · 第 ${(task.selfCheck?.rounds ?? []).length} 轮 / 最多 ${task.selfCheck?.maxRounds ?? iteration.config.selfCheck.maxRounds} 轮`,
          chips: <Chip tone={selfCheck.tone}>{selfCheck.label}</Chip>,
        };
      default:
        return {
          title: task.title,
          caption: `任务详情 · 预估 ${formatHours(task.estimateHours)}${task.dependencies.length ? ` · 依赖 ${task.dependencies.join('、')}` : ''}`,
          chips: (
            <>
              <Chip tone={approval.tone}>{approval.label}</Chip>
              {task.needsDesign ? <Chip tone="brand">需页面设计</Chip> : null}
            </>
          ),
        };
    }
  }, [task, iteration, mode]);

  if (!drawer || drawer.kind !== 'task' || !iteration || !task || !header) return null;
  return (
    <Drawer
      title={header.title}
      caption={header.caption}
      top={
        <>
          <span className="task-id">{task.taskId}</span>
          {header.chips}
        </>
      }
      onClose={() => actions.closeDrawer()}
      testId="task-drawer"
      closeLabel="关闭"
    >
      <div data-testid="task-drawer-mode" data-mode={mode} hidden>
        {mode}
      </div>
      {mode === 'approve' ? <TaskApproveBody iteration={iteration} task={task} /> : null}
      {mode === 'edit' ? <TaskEditBody iteration={iteration} task={task} /> : null}
      {mode === 'implement' ? <TaskImplementBody iteration={iteration} task={task} /> : null}
      {mode === 'accept' ? <TaskAcceptBody iteration={iteration} task={task} /> : null}
      {mode === 'self-check-settings' ? <SelfCheckSettingsBody iteration={iteration} task={task} /> : null}
      {mode === 'self-check-progress' ? <SelfCheckProgressBody iteration={iteration} task={task} /> : null}
      {mode === 'detail' ? <TaskDetailBody iteration={iteration} task={task} /> : null}
    </Drawer>
  );
}
