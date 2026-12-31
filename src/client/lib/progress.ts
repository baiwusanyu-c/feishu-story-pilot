import type { AgentProgress, Iteration, Task } from '../types';

/** One live Agent run shown in the workbench progress strip. */
export interface RunProgressView {
  key: 'clarify' | 'design' | 'api' | 'implement' | 'self-check' | 'recovery';
  label: string;
  /** 0–100 for queued work (tasks / rounds); null for a single Agent session. */
  percent: number | null;
  message: string;
  steps: number | null;
  elapsedMs: number | null;
  done: number | null;
  total: number | null;
  round: number | null;
  maxRounds: number | null;
}

const RUN_LABELS: Record<RunProgressView['key'], string> = {
  clarify: '需求澄清',
  design: '页面设计',
  api: 'API 实现',
  implement: '需求实现',
  'self-check': '自检与合入',
  recovery: 'Mock 回收',
};

const SELF_CHECK_PHASES: Record<string, string> = {
  starting: '准备自检',
  review: '独立评审',
  fix: '按评审意见修复',
  'finish-work': 'trellis-finish-work 归档',
};

/** Human-readable labels for self-check sub-phases (also used by the task rows). */
export const SELF_CHECK_PHASE_LABELS = SELF_CHECK_PHASES;

function parseIso(value: string | null | undefined): number | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/** `mm:ss` (or `h:mm:ss` past an hour). Returns `—` when no duration is known. */
export function formatElapsed(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms < 0) return '—';
  const totalSeconds = Math.floor(ms / 1000);
  const seconds = totalSeconds % 60;
  const minutes = Math.floor(totalSeconds / 60) % 60;
  const hours = Math.floor(totalSeconds / 3600);
  const pad = (value: number): string => String(value).padStart(2, '0');
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${pad(minutes)}:${pad(seconds)}`;
}

/**
 * Elapsed time from the persisted progress when present, otherwise from the stage/task start.
 * `nowMs` comes from the snapshot (`snapshot.now`) so previews/tests stay deterministic.
 */
export function elapsedOf(
  progress: AgentProgress | null | undefined,
  startedAt: string | null | undefined,
  nowMs: number,
): number | null {
  if (progress && Number.isFinite(progress.elapsedMs)) {
    const updatedAt = parseIso(progress.updatedAt);
    const sinceUpdate = updatedAt === null ? 0 : Math.max(0, nowMs - updatedAt);
    return Math.max(0, Number(progress.elapsedMs) + sinceUpdate);
  }
  const start = parseIso(progress?.startedAt ?? startedAt);
  if (start === null) return null;
  return Math.max(0, nowMs - start);
}

function stepsOf(progress: AgentProgress | null | undefined): number | null {
  return progress && Number.isFinite(progress.steps) ? Number(progress.steps) : null;
}

type SingleAgentKey = 'clarify' | 'design' | 'api' | 'recovery';

function singleAgentRun(
  key: SingleAgentKey,
  stage: Iteration['stages'][SingleAgentKey],
  fallbackMessage: string,
  nowMs: number,
): RunProgressView | null {
  if (!stage || stage.status !== 'running') return null;
  const progress = stage.progress ?? null;
  return {
    key,
    label: RUN_LABELS[key],
    percent: null,
    message: String(progress?.message ?? stage.summary ?? fallbackMessage),
    steps: stepsOf(progress),
    elapsedMs: elapsedOf(progress, stage.startedAt, nowMs),
    done: null,
    total: null,
    round: null,
    maxRounds: null,
  };
}

const ACTIVE_EXECUTION = new Set(['running', 'reworking']);

function implementRun(iteration: Iteration, nowMs: number): RunProgressView | null {
  const stage = iteration.stages.implement;
  const tasks = iteration.tasks ?? [];
  const activeTask = tasks.find((task) => ACTIVE_EXECUTION.has(task.execution?.status ?? '')) ?? null;
  const stageRunning = stage?.status === 'running';
  if (!stageRunning && !activeTask) return null;
  const total = tasks.length;
  const done = tasks.filter((task) => task.execution?.status === 'implemented').length;
  const queued = tasks.filter((task) =>
    ['not_started', 'queued'].includes(task.execution?.status ?? 'not_started'),
  ).length;
  const progress = activeTask?.execution?.progress ?? null;
  const message = activeTask
    ? `${activeTask.taskId} · ${activeTask.title}`
    : queued > 0
      ? `${queued} 个任务排队中`
      : String(stage?.summary ?? '任务实现中');
  return {
    key: 'implement',
    label: RUN_LABELS.implement,
    percent: total > 0 ? Math.round((done / total) * 100) : null,
    message,
    steps: activeTask ? stepsOf(progress) : null,
    elapsedMs: activeTask
      ? elapsedOf(progress, activeTask.execution?.startedAt ?? stage?.startedAt, nowMs)
      : elapsedOf(null, stage?.startedAt, nowMs),
    done,
    total,
    round: null,
    maxRounds: null,
  };
}

function selfCheckRun(iteration: Iteration, nowMs: number): RunProgressView | null {
  const stage = iteration.stages['self-check'];
  const tasks = iteration.tasks ?? [];
  const activeTask = tasks.find((task) => task.selfCheck?.status === 'running') ?? null;
  if (!activeTask && stage?.status !== 'running') return null;
  const total = tasks.length;
  const done = tasks.filter((task) => task.selfCheck?.status === 'passed').length;
  const progress = activeTask?.selfCheck?.progress ?? null;
  const runningRound = activeTask
    ? [...(activeTask.selfCheck?.rounds ?? [])].reverse().find((item) => item.status === 'running')
    : null;
  const round = progress && Number.isFinite(progress.round) ? Number(progress.round) : (runningRound?.round ?? null);
  const maxRounds = activeTask?.selfCheck?.maxRounds ?? null;
  const phase = progress?.phase ? SELF_CHECK_PHASES[progress.phase] : null;
  const message = activeTask
    ? `${activeTask.taskId}${round ? ` 第 ${round}/${maxRounds ?? '?'} 轮` : ''}${phase ? ` · ${phase}` : ''}`
    : String(stage?.summary ?? '准备下一个自检任务');
  return {
    key: 'self-check',
    label: RUN_LABELS['self-check'],
    percent: total > 0 ? Math.round((done / total) * 100) : null,
    message,
    steps: activeTask ? stepsOf(progress) : null,
    elapsedMs: activeTask
      ? elapsedOf(progress, activeTask.selfCheck?.startedAt ?? stage?.startedAt, nowMs)
      : elapsedOf(null, stage?.startedAt, nowMs),
    done,
    total,
    round,
    maxRounds,
  };
}

/**
 * Derive the live progress strip from persisted iteration state. Only work that is actually
 * running (an Agent session, a task queue or a self-check) yields a row; idle iterations return [].
 */
export function deriveRunProgress(iteration: Iteration, nowMs: number): RunProgressView[] {
  const runs: RunProgressView[] = [];
  const clarify = singleAgentRun('clarify', iteration.stages.clarify, '读取 PRD 并拆解任务清单', nowMs);
  if (clarify) runs.push(clarify);
  const design = singleAgentRun('design', iteration.stages.design, '使用 Artideck 产出页面设计', nowMs);
  if (design) runs.push(design);
  const api = singleAgentRun('api', iteration.stages.api, '生成接口类型与统一函数', nowMs);
  if (api) runs.push(api);
  const implement = implementRun(iteration, nowMs);
  if (implement) runs.push(implement);
  const selfCheck = selfCheckRun(iteration, nowMs);
  if (selfCheck) runs.push(selfCheck);
  const recovery = singleAgentRun('recovery', iteration.stages.recovery, '按真实 API 文档重跑', nowMs);
  if (recovery) runs.push(recovery);
  return runs;
}

/** One-line live hint for a task row (empty while the task is not running). */
export function taskRunHint(task: Task, nowMs: number): string {
  const execution = task.execution;
  if (!execution || !ACTIVE_EXECUTION.has(execution.status)) return '';
  const progress = execution.progress ?? null;
  const parts: string[] = [];
  const steps = stepsOf(progress);
  if (steps !== null && steps > 0) parts.push(`Agent 第 ${steps} 步`);
  const elapsed = elapsedOf(progress, execution.startedAt, nowMs);
  if (elapsed !== null) parts.push(formatElapsed(elapsed));
  return parts.join(' · ');
}

/** One-line live hint for a running self-check task row. */
export function selfCheckTaskHint(task: Task, nowMs: number): string {
  const selfCheck = task.selfCheck;
  if (!selfCheck || selfCheck.status !== 'running') return '';
  const progress = selfCheck.progress ?? null;
  const parts: string[] = [];
  if (progress && Number.isFinite(progress.round)) {
    parts.push(`第 ${progress.round}/${selfCheck.maxRounds ?? '?'} 轮`);
  }
  const phase = progress?.phase ? SELF_CHECK_PHASES[progress.phase] : null;
  if (phase) parts.push(phase);
  const steps = stepsOf(progress);
  if (steps !== null && steps > 0) parts.push(`第 ${steps} 步`);
  const elapsed = elapsedOf(progress, selfCheck.startedAt, nowMs);
  if (elapsed !== null) parts.push(formatElapsed(elapsed));
  return parts.join(' · ');
}

/** Parse the snapshot clock used by the progress strip (falls back to the wall clock). */
export function snapshotNowMs(
  snapshot: { now?: string | null; generatedAt?: string | null } | null | undefined,
): number {
  const parsed = parseIso(snapshot?.now) ?? parseIso(snapshot?.generatedAt);
  return parsed ?? Date.now();
}
