/**
 * Runner — orchestrates the delivery pipeline for one iteration.
 *
 *   clarify → design ∥ api → sync → implement → accept → self-check → recovery → submit
 *
 * Responsibilities are split from the Service:
 *   - Service owns synchronous gates and RPC-visible state transitions (approve, reject, unlock,
 *     acceptance verdicts, recovery approve/skip, settings, skills).
 *   - Runner owns the asynchronous executions: stage sessions, git worktrees/branches, merges,
 *     validation branch, task worktrees, self-check rounds, Feishu task sync, push and MR/PR.
 *
 * Every long action runs in a single-flight job (`_run(key, fn)`); callers get the iteration
 * immediately in its `running` state, tests await `waitForIdle()`. After a Host restart,
 * `reconcile()` re-attaches to DSH sessions (which DSH auto-resumes) and keeps monitoring them;
 * only work that cannot be re-attached is marked interrupted for the explicit node retry.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { StoryPilotError, sanitizeMessage } from './errors.js';
import { sha256Hex } from './skills.js';
import { resolveTaskSelfCheckPrompt } from './self-check.js';
import { logDirName } from './logstore.js';

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

function taskNumber(task) {
  return String((task?.index ?? 0) + 1).padStart(2, '0');
}

function taskBranch(storyKey, task) {
  return `story/${storyKey}/task-${taskNumber(task)}`;
}

function taskWorktreeName(storyKey, task) {
  return `wt-story-${storyKey}-task-${taskNumber(task)}`;
}

const DEFAULT_STAGE_ROUNDS = Object.freeze({
  clarify: 0,
  design: 0,
  api: 0,
  sync: 0,
  implement: 0,
  accept: 0,
  'self-check': 0,
  integration: 0,
  recovery: 0,
  submit: 0,
});

function emptyStage(key, patch = {}) {
  return { key, status: 'not_started', gate: 'pending', round: DEFAULT_STAGE_ROUNDS[key] ?? 0, files: [], ...patch };
}

function normalizeTaskDraft(raw, index) {
  const taskId = `T-${String(index + 1).padStart(2, '0')}`;
  const errors = [];
  const title = String(raw?.title ?? '').trim();
  if (!title) errors.push(`${taskId} 缺少标题`);
  const pointsRaw = raw?.verificationPoints ?? raw?.verification_points;
  const verificationPoints = Array.isArray(pointsRaw) ? pointsRaw.map((p) => String(p).trim()).filter(Boolean) : [];
  if (verificationPoints.length === 0) errors.push(`${taskId} 缺少验证点（至少一条）`);
  const rawBasePrompt = raw?.basePrompt ?? raw?.base_prompt;
  let basePrompt = String(rawBasePrompt ?? '').trim();
  if (!basePrompt)
    basePrompt = `只实现 ${taskId}「${title || '未命名任务'}」，在任务 worktree 中运行 trellis-start，按验证点回传证据。`;
  const hoursRaw = Number(raw?.estimateHours ?? raw?.estimate_hours ?? 0);
  const estimateHours = Number.isFinite(hoursRaw) && hoursRaw > 0 ? hoursRaw : 1;
  const types = Array.isArray(raw?.types) ? raw.types.map((t) => String(t).trim()).filter(Boolean) : [];
  const dependencies = Array.isArray(raw?.dependencies)
    ? raw.dependencies.map((d) => String(d).trim()).filter(Boolean)
    : [];
  return {
    task: {
      taskId,
      index,
      version: 1,
      title,
      goal: String(raw?.goal ?? '').trim() || title,
      types,
      scope: String(raw?.scope ?? '').trim() || title,
      nonGoals: String(raw?.nonGoals ?? raw?.non_goals ?? '').trim() || '不修改本任务范围之外的功能',
      description: String(raw?.description ?? '').trim() || title,
      verificationPoints,
      estimateHours,
      needsDesign: Boolean(raw?.needsDesign ?? raw?.needs_design),
      basePrompt,
      dependencies,
      approval: 'pending',
      rejectionFeedback: null,
      unlocked: false,
      needsUnlock: null,
      execution: null,
      acceptance: null,
      selfCheck: null,
    },
    errors,
  };
}

function stageSkillRefs(iteration, stageKey, apiSource = null) {
  const refs = iteration?.config?.skills ?? [];
  if (stageKey === 'clarify') return refs.filter((ref) => ref.skillId === 'story-clarify');
  if (stageKey === 'api') {
    const wanted =
      apiSource === 'apifox'
        ? 'api-apifox'
        : apiSource === 'yunxiao'
          ? 'api-yunxiao'
          : apiSource === 'local-md'
            ? 'api-local-md'
            : apiSource === 'feishu-doc'
              ? 'api-feishu-doc'
              : 'api-infer';
    return refs.filter((ref) => ref.skillId === wanted);
  }
  return [];
}

export class Runner {
  constructor({
    registry,
    config,
    logger = null,
    git,
    trellis = null,
    agentDriver,
    logStore = null,
    notifications = null,
    prompts,
    getFeishuProject = () => null,
    getReviewClient = () => null,
    now = () => new Date(),
  }) {
    this.registry = registry;
    this.config = config;
    this.logger = logger;
    this.git = git;
    this.trellis = trellis;
    this.agentDriver = agentDriver;
    this.logStore = logStore;
    this.notifications = notifications;
    this.prompts = prompts;
    this.getFeishuProject = getFeishuProject;
    this.getReviewClient = getReviewClient;
    this.now = now;
    this.inFlight = new Map();
    this.abortControllers = new Map();
    this.syncingFeishu = new Set();
    this.resumeGraceMs = Number.isFinite(Number(config?.resumeGraceMs)) ? Number(config.resumeGraceMs) : 12_000;
    this.resumePollMs = Number.isFinite(Number(config?.resumePollMs)) ? Number(config.resumePollMs) : 2_000;
  }

  /* -------------------------------------------------------------- plumbing */

  _nowIso() {
    return this.now() instanceof Date ? this.now().toISOString() : new Date(this.now()).toISOString();
  }

  _iteration(iterationId) {
    return this.registry.state.iterations.find((item) => item.id === iterationId) ?? null;
  }

  _project(projectId) {
    return this.registry.state.projects.find((item) => item.id === projectId) ?? null;
  }

  _context(iterationId) {
    const iteration = this._iteration(iterationId);
    if (!iteration) throw new StoryPilotError('iteration_not_found', `迭代不存在：${iterationId}`);
    const project = this._project(iteration.projectId);
    if (!project) throw new StoryPilotError('project_not_found', `项目不存在：${iteration.projectId}`);
    return { iteration: clone(iteration), project: clone(project) };
  }

  _logDir(iteration) {
    return logDirName({
      date: String(iteration.createdAt ?? this._nowIso()).slice(0, 10),
      workItemId: iteration.workItemId,
      revision: iteration.revision ?? 1,
    });
  }

  async _mutateIteration(iterationId, mutator) {
    return this.registry.mutate((draft) => {
      const iteration = draft.iterations.find((item) => item.id === iterationId);
      if (!iteration) throw new StoryPilotError('iteration_not_found', `迭代不存在：${iterationId}`);
      const result = mutator(iteration, draft);
      iteration.updatedAt = this._nowIso();
      return result;
    });
  }

  _run(key, fn) {
    const existing = this.inFlight.get(key);
    if (existing) return existing;
    const promise = Promise.resolve()
      .then(fn)
      .catch((error) => {
        try {
          this.logger?.warn?.(`[feishu-story-pilot] job ${key} failed: ${sanitizeMessage(error?.message ?? error)}`);
        } catch {
          /* logging is best effort */
        }
      })
      .finally(() => {
        this.inFlight.delete(key);
        this.abortControllers.delete(key);
      });
    this.inFlight.set(key, promise);
    return promise;
  }

  async waitForIdle() {
    for (;;) {
      const pending = [...this.inFlight.values()];
      if (pending.length === 0) return;
      await Promise.allSettled(pending);
    }
  }

  isInFlight(key) {
    return this.inFlight.has(key);
  }

  async shutdown() {
    for (const [key, controller] of this.abortControllers) {
      try {
        controller.abort();
        void key;
      } catch {
        /* ignore */
      }
    }
    await this.waitForIdle().catch(() => undefined);
  }

  /**
   * On plugin start: re-attach to DSH sessions that were running before the restart and keep
   * monitoring them (DSH auto-resumes interrupted turns). Only work that cannot be re-attached is
   * marked interrupted so the user can retry it explicitly; queued tasks resume with their stage.
   */
  async reconcile() {
    const plans = [];
    const canAttach = typeof this.agentDriver?.attach === 'function';
    await this.registry.mutate((draft) => {
      for (const iteration of draft.iterations) {
        if (iteration.status !== 'active') continue;
        let changed = false;
        const resumeStageKeys = new Set();
        const resumeKinds = new Set();
        const now = this._nowIso();

        // Single-Agent stages: clarify / design / api / recovery.
        for (const key of ['clarify', 'design', 'api', 'recovery']) {
          const stage = iteration.stages?.[key];
          if (!stage || stage.status !== 'running') continue;
          if (canAttach && stage.sessionId) {
            stage.progress = {
              ...(stage.progress ?? {}),
              message: 'DSH 重启，正在续接会话监控…',
              updatedAt: now,
            };
            resumeStageKeys.add(key);
            plans.push({ iterationId: iteration.id, kind: 'stage', stageKey: key });
            changed = true;
          } else {
            stage.status = 'interrupted';
            stage.gate = 'blocked';
            stage.error = stage.error ?? '应用重启：运行中的阶段已中断，请重试本节点';
            stage.summary = stage.error;
            stage.progress = null;
            stage.finishedAt = now;
            changed = true;
          }
        }

        // Implement: resume the running task session (if any) and the queued remainder.
        const implement = iteration.stages?.implement;
        if (implement?.status === 'running') {
          let resumable = false;
          let pending = false;
          for (const task of iteration.tasks ?? []) {
            const execution = task.execution;
            if (!execution) continue;
            if (['running', 'reworking'].includes(execution.status)) {
              if (canAttach && execution.sessionId) {
                execution.progress = {
                  ...(execution.progress ?? {}),
                  message: 'DSH 重启，正在续接会话监控…',
                  updatedAt: now,
                };
                resumable = true;
              } else {
                execution.status = 'interrupted';
                execution.error = execution.error ?? '应用重启：运行中的任务已中断，请重试需求实现';
                execution.progress = null;
              }
            } else if (['queued', 'not_started'].includes(execution.status)) {
              pending = true;
            }
          }
          if (resumable || pending) {
            resumeKinds.add('implement');
            plans.push({ iterationId: iteration.id, kind: 'implement' });
            changed = true;
          } else {
            implement.status = 'interrupted';
            implement.gate = 'blocked';
            implement.error = implement.error ?? '应用重启：运行中的阶段已中断，请重试需求实现';
            implement.summary = implement.error;
            implement.progress = null;
            implement.finishedAt = now;
            changed = true;
          }
        }

        // Self-check: resume the running batch only when the stage itself was running.
        const selfCheckStage = iteration.stages?.['self-check'];
        if (selfCheckStage?.status === 'running') {
          const runningTasks = (iteration.tasks ?? []).filter((task) => task.selfCheck?.status === 'running');
          if (runningTasks.length > 0) {
            for (const task of runningTasks) {
              if (task.selfCheck.progress?.sessionId) {
                task.selfCheck.progress = {
                  ...task.selfCheck.progress,
                  message: 'DSH 重启，正在续接会话监控…',
                  updatedAt: now,
                };
              }
            }
            resumeKinds.add('self-check');
            plans.push({ iterationId: iteration.id, kind: 'self-check' });
            changed = true;
          } else {
            selfCheckStage.status = 'interrupted';
            selfCheckStage.gate = 'blocked';
            selfCheckStage.error = selfCheckStage.error ?? '应用重启：运行中的阶段已中断，请重试自检与合入';
            selfCheckStage.progress = null;
            selfCheckStage.finishedAt = now;
            changed = true;
          }
        } else {
          for (const task of iteration.tasks ?? []) {
            if (task.selfCheck?.status !== 'running') continue;
            task.selfCheck.status = 'interrupted';
            const active = [...(task.selfCheck.rounds ?? [])].reverse().find((round) => round.status === 'running');
            if (active) {
              active.status = 'failed';
              active.summary = active.summary ?? '应用重启：本轮自检被中断';
            }
            task.selfCheck.progress = null;
            changed = true;
          }
        }

        // Sync / accept / integration / submit cannot be replayed safely; they get explicit retry.
        const handled = new Set(['clarify', 'design', 'api', 'recovery', 'implement', 'self-check']);
        for (const [key, stage] of Object.entries(iteration.stages ?? {})) {
          if (!stage || handled.has(key)) continue;
          if (stage.status !== 'running') continue;
          stage.status = 'interrupted';
          stage.gate = 'blocked';
          stage.error = stage.error ?? '应用重启：运行中的阶段已中断，请重试本节点';
          stage.progress = null;
          stage.finishedAt = now;
          changed = true;
        }

        // createMr() leaves submit.status = creating if the process died mid-request.
        if (iteration.submit?.status === 'creating') {
          const error = '应用重启：提测创建被中断，请重试';
          iteration.submit = { ...iteration.submit, status: 'failed', error };
          const stage = iteration.stages?.submit ?? emptyStage('submit');
          iteration.stages.submit = {
            ...stage,
            status: 'failed',
            gate: 'blocked',
            error,
            summary: error,
            progress: null,
          };
          iteration.blockedReason = iteration.blockedReason ?? error;
          changed = true;
        }

        // Keep jobs only for work that is being resumed; interrupt the rest.
        const keepJobKeys = new Set([...resumeKinds, ...resumeStageKeys]);
        for (const [jobKey, job] of Object.entries(iteration.jobs ?? {})) {
          if (!job || !['queued', 'running'].includes(job.status)) continue;
          if (keepJobKeys.has(jobKey)) {
            job.status = 'running';
            continue;
          }
          const derived =
            (resumeKinds.has('implement') && /^(task:|queue:|sync:)/.test(jobKey)) ||
            (resumeKinds.has('self-check') && (jobKey === 'self-check' || jobKey.startsWith('self-check:')));
          if (derived) continue;
          job.status = 'interrupted';
          job.finishedAt = now;
          job.error = '应用重启：运行中的任务已中断';
          changed = true;
        }

        const interruptedStage = Object.values(iteration.stages ?? {}).some((stage) => stage?.status === 'interrupted');
        const interruptedTask = (iteration.tasks ?? []).some(
          (task) => task.execution?.status === 'interrupted' || task.selfCheck?.status === 'interrupted',
        );
        if ((interruptedStage || interruptedTask) && !iteration.blockedReason) {
          iteration.blockedReason = '应用重启后存在已中断的运行动作；请重试对应节点或任务。';
          changed = true;
        }
        if (changed) iteration.updatedAt = now;
      }
    });

    // Schedule resumption without blocking startup; each unit keeps its own single-flight job.
    for (const plan of plans) {
      if (plan.kind === 'stage') {
        this._run(`${plan.stageKey}:${plan.iterationId}`, () =>
          this._resumeSingleStage(plan.iterationId, plan.stageKey),
        );
      } else if (plan.kind === 'implement') {
        this._run(`queue:${plan.iterationId}`, () => this._resumeImplementation(plan.iterationId));
      } else if (plan.kind === 'self-check') {
        this._run(`self-check:${plan.iterationId}`, () => this._resumeSelfCheck(plan.iterationId));
      }
    }
  }

  async _setJob(iterationId, jobKey, patch) {
    await this._mutateIteration(iterationId, (iteration) => {
      iteration.jobs = iteration.jobs ?? {};
      iteration.jobs[jobKey] = { ...(iteration.jobs[jobKey] ?? {}), ...patch };
    });
  }

  /** Shape one AgentDriver progress event into the persisted `AgentProgress` fields. */
  _agentProgress(info, extra = {}) {
    const patch = { ...extra };
    if (Number.isFinite(info?.steps)) patch.steps = info.steps;
    if (Number.isFinite(info?.cursor)) patch.cursor = info.cursor;
    if (Number.isFinite(info?.elapsedMs)) patch.elapsedMs = info.elapsedMs;
    return patch;
  }

  /** Best-effort live progress for a running stage (never breaks the stage itself). */
  async _writeStageProgress(iterationId, stageKey, patch) {
    try {
      const at = this._nowIso();
      await this._mutateIteration(iterationId, (iteration) => {
        const stage = iteration.stages?.[stageKey];
        if (!stage || stage.status !== 'running') return;
        stage.progress = { ...(stage.progress ?? {}), ...patch, updatedAt: at };
      });
    } catch (error) {
      this.logger?.warn?.(`[feishu-story-pilot] stage progress failed: ${sanitizeMessage(error?.message ?? error)}`);
    }
  }

  /** Best-effort live progress for a running task execution or self-check. */
  async _writeTaskProgress(iterationId, taskId, patch, { selfCheck = false } = {}) {
    try {
      const at = this._nowIso();
      await this._mutateIteration(iterationId, (iteration) => {
        const task = iteration.tasks?.find((item) => item.taskId === taskId);
        if (!task) return;
        if (selfCheck) {
          if (task.selfCheck?.status !== 'running') return;
          task.selfCheck.progress = { ...(task.selfCheck.progress ?? {}), ...patch, updatedAt: at };
        } else {
          if (!task.execution || !['running', 'reworking'].includes(task.execution.status)) return;
          task.execution.progress = { ...(task.execution.progress ?? {}), ...patch, updatedAt: at };
        }
      });
    } catch (error) {
      this.logger?.warn?.(`[feishu-story-pilot] task progress failed: ${sanitizeMessage(error?.message ?? error)}`);
    }
  }

  /**
   * Re-attach to an existing DSH session, retrying briefly so DSH's own session auto-resume has
   * time to continue the interrupted turn. Returns the AgentDriver result (which may carry
   * `report: null` when the session ended without a structured report) or null when unbound.
   */
  async _attachWithGrace({ agent, sessionId, cwd, project, onProgress, onSession }) {
    if (!sessionId || !cwd || typeof this.agentDriver?.attach !== 'function') return null;
    const deadline = Date.now() + Math.max(0, this.resumeGraceMs);
    let last;
    for (;;) {
      try {
        last = await this.agentDriver.attach({ agent, sessionId, cwd, project, onProgress, onSession });
      } catch (error) {
        this.logger?.warn?.(`[feishu-story-pilot] attach failed: ${sanitizeMessage(error?.message ?? error)}`);
        last = null;
      }
      if (last?.report) return last;
      if (Date.now() >= deadline) return last;
      await sleep(Math.min(this.resumePollMs, Math.max(0, deadline - Date.now())));
    }
  }

  /** Mark a resumed single-Agent stage interrupted when its session cannot be re-attached. */
  async _markStageInterrupted(iterationId, stageKey, message) {
    const at = this._nowIso();
    await this._mutateIteration(iterationId, (it) => {
      const stage = it.stages?.[stageKey];
      if (!stage || stage.status !== 'running') return;
      stage.status = 'interrupted';
      stage.gate = 'blocked';
      stage.error = message;
      stage.summary = message;
      stage.progress = null;
      stage.finishedAt = at;
      it.blockedReason = message;
      it.jobs = {
        ...(it.jobs ?? {}),
        [stageKey]: { ...(it.jobs?.[stageKey] ?? {}), status: 'interrupted', finishedAt: at, error: message },
      };
    });
  }

  /** Continue monitoring a clarify / design / api / recovery session after a Host restart. */
  async _resumeSingleStage(iterationId, stageKey) {
    const { iteration, project } = this._context(iterationId);
    const stage = iteration.stages?.[stageKey];
    if (!stage || stage.status !== 'running') return;
    const sessionId = stage.sessionId;
    const cwd = stageKey === 'clarify' ? project.path : stage.worktree;
    if (!sessionId || !cwd) {
      return this._markStageInterrupted(
        iterationId,
        stageKey,
        '应用重启后缺少会话或工作目录，节点已中断，可重试本节点',
      );
    }
    const attached = await this._attachWithGrace({
      agent: iteration.agent,
      sessionId,
      cwd,
      project,
      onProgress: (info) =>
        this._writeStageProgress(iterationId, stageKey, this._agentProgress(info, { message: '重启后继续监控会话' })),
    });
    if (!attached) {
      return this._markStageInterrupted(
        iterationId,
        stageKey,
        'DSH 重启后未能续接该节点的会话（会话可能已失效），可重试本节点',
      );
    }
    if (stageKey === 'clarify') {
      const rejected = iteration.tasks.filter((task) => task.approval === 'rejected');
      return this._executeClarify(iterationId, { rework: rejected.length > 0, resumeResult: attached });
    }
    if (stageKey === 'design') {
      return this._executeDesign(iterationId, { feedback: '', resumeResult: attached });
    }
    if (stageKey === 'api') {
      return this._executeApi(iterationId, {
        feedback: '',
        answers: [],
        rerun: false,
        resumeResult: attached,
      });
    }
    return this._executeRecovery(iterationId, {
      action: iteration.recovery?.action ?? 'prefix',
      input: iteration.recovery?.lastInput ?? {},
      resumeResult: attached,
    });
  }

  /**
   * Resume the task queue after a Host restart: re-attach to the running task's session (if any),
   * then continue with queued tasks and the normal finalization (validation branch).
   */
  async _resumeImplementation(iterationId) {
    const iteration = this._iteration(iterationId);
    if (!iteration) return;
    const project = this._project(iteration.projectId);
    if (!project) return;
    const active = (iteration.tasks ?? []).find((task) =>
      ['running', 'reworking'].includes(task.execution?.status ?? ''),
    );
    if (active) {
      const sessionId = active.execution?.sessionId;
      const cwd = active.execution?.worktree;
      const attached = await this._attachWithGrace({
        agent: iteration.agent,
        sessionId,
        cwd,
        project,
        onProgress: (info) =>
          this._writeTaskProgress(
            iterationId,
            active.taskId,
            this._agentProgress(info, { message: `${active.taskId} 重启后继续实现` }),
          ),
      });
      if (!attached) {
        const message = 'DSH 重启后未能续接该任务的会话，任务已中断，可重试需求实现';
        await this._mutateIteration(iterationId, (it) => {
          const task = it.tasks.find((item) => item.taskId === active.taskId);
          if (task?.execution) {
            task.execution.status = 'interrupted';
            task.execution.error = message;
            task.execution.progress = null;
          }
        });
      } else {
        await this._run(`task:${iterationId}:${active.taskId}`, () =>
          this._executeTask(iterationId, active.taskId, {
            rework: active.execution?.status === 'reworking',
            resumeResult: attached,
          }),
        );
        await this._maybeFinishImplementation(iterationId);
      }
    }
    await this._drainTaskQueue(iterationId);
    await this._maybeFinishImplementation(iterationId);
  }

  /** Resume a self-check batch after a Host restart: re-attach to the active round, then continue. */
  async _resumeSelfCheck(iterationId) {
    for (;;) {
      const iteration = this._iteration(iterationId);
      if (!iteration) return;
      const running = (iteration.tasks ?? []).find((task) => task.selfCheck?.status === 'running');
      if (!running) break;
      await this._run(`self-check:${iterationId}:${running.taskId}`, () =>
        this._executeSelfCheck(iterationId, running.taskId, { resume: true }),
      );
      const after = this._iteration(iterationId)?.tasks.find((task) => task.taskId === running.taskId);
      if (after?.selfCheck?.status === 'running') {
        // Defensive: never spin on a task that did not settle.
        await this._mutateIteration(iterationId, (it) => {
          const task = it.tasks.find((item) => item.taskId === running.taskId);
          if (!task?.selfCheck) return;
          task.selfCheck.status = 'failed';
          task.selfCheck.finishedAt = this._nowIso();
          task.selfCheck.residual = [...(task.selfCheck.residual ?? []), '自检恢复未完成，请重试'];
        });
      }
    }
    await this._afterSelfCheckBatch(iterationId);
  }

  async _drainTaskQueue(iterationId) {
    for (;;) {
      const iteration = this._iteration(iterationId);
      if (!iteration) return;
      const next = iteration.tasks.find(
        (task) => task.execution && ['queued', 'not_started'].includes(task.execution.status),
      );
      if (!next) break;
      await this._runTask(iterationId, next.taskId);
    }
  }

  async _notify(input) {
    if (!this.notifications || typeof this.notifications.emit !== 'function') return null;
    try {
      return await this.notifications.emit(input);
    } catch (error) {
      this.logger?.warn?.(`[feishu-story-pilot] notification failed: ${sanitizeMessage(error?.message ?? error)}`);
      return null;
    }
  }

  async _notifyFor(iteration, stage, kind, title, body, actionLabel = null) {
    let round;
    try {
      const current = this._iteration(iteration.id);
      round = current?.stages?.[stage]?.round ?? 1;
    } catch {
      round = 1;
    }
    return this._notify({
      iterationId: iteration.id,
      projectId: iteration.projectId,
      projectTitle: iteration.projectTitle,
      storyTitle: iteration.title,
      workItemId: iteration.workItemId,
      stage,
      kind,
      title,
      body,
      actionLabel,
      dedupeKey: `${iteration.id}:${stage}:${kind}:${round}`,
    });
  }

  async _writeStageLog(project, iteration, stageKey, round, doc) {
    if (!this.logStore) return;
    try {
      await this.logStore.writeStageRound(project.path, this._logDir(iteration), stageKey, round, {
        schemaVersion: 1,
        storyId: iteration.workItemId,
        iterationId: iteration.id,
        stageKey,
        round,
        status: doc.status,
        startedAt: doc.startedAt ?? null,
        finishedAt: doc.finishedAt ?? null,
        skillRefs: doc.skillRefs ?? stageSkillRefs(iteration, stageKey, doc.apiSource ?? null),
        evidence: doc.evidence ?? [],
        error: doc.error ?? null,
        summary: doc.summary ?? null,
        sessionId: doc.sessionId ?? null,
        branch: doc.branch ?? null,
        worktree: doc.worktree ?? null,
      });
    } catch (error) {
      this.logger?.warn?.(`[feishu-story-pilot] stage log failed: ${sanitizeMessage(error?.message ?? error)}`);
    }
  }

  async _writeTaskLog(project, iteration, task, round, doc) {
    if (!this.logStore) return;
    try {
      await this.logStore.writeTaskRound(project.path, this._logDir(iteration), task.taskId, round, {
        schemaVersion: 1,
        storyId: iteration.workItemId,
        iterationId: iteration.id,
        taskId: task.taskId,
        round,
        status: doc.status,
        startedAt: doc.startedAt ?? null,
        finishedAt: doc.finishedAt ?? null,
        skillRefs: doc.skillRefs ?? [],
        evidence: doc.evidence ?? [],
        error: doc.error ?? null,
        summary: doc.summary ?? null,
        selfCheck: doc.selfCheck ?? null,
        sessionId: doc.sessionId ?? null,
        branch: doc.branch ?? null,
        worktree: doc.worktree ?? null,
        promptSha256: doc.promptSha256 ?? null,
        feishuTaskId: doc.feishuTaskId ?? null,
      });
    } catch (error) {
      this.logger?.warn?.(`[feishu-story-pilot] task log failed: ${sanitizeMessage(error?.message ?? error)}`);
    }
  }

  /* -------------------------------------------------------------- clarify */

  /**
   * Start (or rework) the clarify stage. Returns immediately; the stage runs in the background.
   * @param {string} iterationId
   * @param {{rework?: boolean}} [options]
   */
  async startClarify(iterationId, { rework = false } = {}) {
    const { iteration } = this._context(iterationId);
    if (iteration.stages.clarify?.status === 'passed') {
      throw new StoryPilotError('clarify_locked', '任务清单已全部通过并冻结，不能重新拆解');
    }
    if (rework) {
      const rejected = iteration.tasks.filter((task) => task.approval === 'rejected');
      if (rejected.length === 0) throw new StoryPilotError('nothing_to_rework', '没有已退回的任务需要重新拆解');
    }
    await this._mutateIteration(iterationId, (it) => {
      const previous = it.stages.clarify ?? emptyStage('clarify');
      it.stages.clarify = {
        ...previous,
        key: 'clarify',
        status: 'running',
        gate: 'pending',
        round: (previous.round ?? 0) + 1,
        startedAt: this._nowIso(),
        finishedAt: null,
        error: null,
        summary: rework ? '正在按退回意见重拆任务清单…' : '正在以架构师视角拆解任务清单…',
        files: previous.files ?? [],
        progress: {
          message: rework ? '按退回意见重新拆解任务清单' : '读取 PRD 与项目代码，拆解任务清单',
          startedAt: this._nowIso(),
          updatedAt: this._nowIso(),
        },
      };
      it.stage = 'clarify';
      it.blockedReason = null;
      it.jobs = { ...(it.jobs ?? {}), clarify: { status: 'running', startedAt: this._nowIso() } };
    });
    this._run(`clarify:${iterationId}`, () => this._executeClarify(iterationId, { rework }));
    return this._iteration(iterationId);
  }

  async _executeClarify(iterationId, { rework, resumeResult = null } = {}) {
    const { iteration, project } = this._context(iterationId);
    const stage = iteration.stages.clarify;
    const round = stage?.round ?? 1;
    const startedAt = stage?.startedAt ?? this._nowIso();
    const rejected = iteration.tasks.filter((task) => task.approval === 'rejected');
    const lockedSummary = iteration.tasks.filter((task) => task.approval === 'approved');

    const prompt = this.prompts.buildClarifyPrompt({ iteration, project, rework: { rejected, locked: lockedSummary } });
    let result;
    try {
      result =
        resumeResult ??
        (await this.agentDriver.launch({
          agent: iteration.agent,
          cwd: project.path,
          project,
          title: `[${iteration.workItemId}] ${iteration.title} · clarify`,
          prompt,
          sessionId: stage?.sessionId ?? null,
          reworkCount: Math.max(0, (stage?.round ?? 1) - 1),
          onProgress: (info) => this._writeStageProgress(iterationId, 'clarify', this._agentProgress(info)),
          onSession: async (sessionId) => {
            await this._mutateIteration(iterationId, (it) => {
              if (it.stages.clarify) it.stages.clarify.sessionId = sessionId;
            }).catch(() => undefined);
          },
        }));
    } catch (error) {
      result = {
        sessionId: stage?.sessionId ?? null,
        outcome: 'failed',
        summary: '',
        data: null,
        evidence: [],
        error: sanitizeMessage(error?.message ?? error),
      };
    }

    let tasks = null;
    let validationError = null;
    if (result.outcome === 'completed') {
      const rawTasks = Array.isArray(result.data?.tasks)
        ? result.data.tasks
        : Array.isArray(result.data?.taskList)
          ? result.data.taskList
          : [];
      const normalized = [];
      const errors = [];
      rawTasks.forEach((raw) => {
        const item = normalizeTaskDraft(raw, normalized.length);
        normalized.push(item.task);
        errors.push(...item.errors);
      });
      if (rawTasks.length === 0) errors.push('Agent 未返回任何任务（data.tasks 为空）');
      if (errors.length > 0) validationError = `任务清单校验失败：${errors.join('；')}`;
      if (rework) {
        // Keep approved tasks locked; merge returned tasks by taskId.
        const byId = new Map(
          rawTasks.map((raw, index) => [
            String(raw?.taskId ?? raw?.task_id ?? `T-${String(index + 1).padStart(2, '0')}`),
            { raw, index },
          ]),
        );
        const nextTasks = [];
        for (const existing of iteration.tasks) {
          const incoming = byId.get(existing.taskId);
          if (existing.approval === 'approved') {
            const candidate = incoming ? normalized[incoming.index] : null;
            const changed =
              (candidate &&
                [
                  'title',
                  'goal',
                  'scope',
                  'nonGoals',
                  'description',
                  'estimateHours',
                  'needsDesign',
                  'basePrompt',
                  'verificationPoints',
                  'types',
                ]
                  .filter((key) => key !== 'verificationPoints')
                  .some((key) => JSON.stringify(existing[key] ?? null) !== JSON.stringify(candidate[key] ?? null))) ||
              (candidate &&
                JSON.stringify(existing.verificationPoints) !== JSON.stringify(candidate.verificationPoints));
            nextTasks.push({
              ...existing,
              needsUnlock: changed
                ? {
                    reason: `重新拆解建议修改已通过任务「${existing.title}」；已通过任务保持锁定，需你显式解锁后重新审批。`,
                  }
                : (existing.needsUnlock ?? null),
            });
            if (incoming) byId.delete(existing.taskId);
            continue;
          }
          if (incoming) {
            const candidate = normalized[incoming.index];
            nextTasks.push({
              ...existing,
              ...candidate,
              taskId: existing.taskId,
              index: existing.index,
              version: (existing.version ?? 1) + 1,
              approval: 'pending',
              rejectionFeedback: null,
              unlocked: false,
              needsUnlock: null,
            });
            byId.delete(existing.taskId);
          } else {
            nextTasks.push(existing);
          }
        }
        // Remaining returned tasks: only those with an explicit new taskId are appended.
        for (const [id, entry] of byId) {
          if (!/^T-\d+$/.test(id)) continue;
          const candidate = normalized[entry.index];
          nextTasks.push({ ...candidate, taskId: id, index: nextTasks.length, version: 1 });
        }
        tasks = nextTasks.map((task, index) => ({ ...task, index }));
      } else {
        tasks = normalized;
      }
    }

    const finishedAt = this._nowIso();
    const failed = result.outcome !== 'completed' || Boolean(validationError);
    const failureMessage = validationError ?? result.error ?? result.summary ?? '需求澄清未能完成';

    await this._mutateIteration(iterationId, (it, draft) => {
      const current = it.stages.clarify ?? emptyStage('clarify');
      current.round = round;
      current.startedAt = startedAt;
      current.finishedAt = finishedAt;
      if (result.sessionId) current.sessionId = result.sessionId;
      current.evidence = result.evidence ?? [];
      current.progress = null;
      if (failed) {
        current.status = result.outcome === 'blocked' && !validationError ? 'blocked' : 'failed';
        current.gate = 'blocked';
        current.error = failureMessage;
        current.summary = failureMessage;
        it.blockedReason = failureMessage;
      } else {
        current.status = 'waiting';
        current.gate = 'waiting';
        current.error = null;
        current.summary = result.summary || `以架构师视角完成拆解，${tasks.length} 个任务等待逐条审批。`;
        it.tasks = tasks;
        it.blockedReason = null;
      }
      it.stages.clarify = current;
      it.jobs = {
        ...(it.jobs ?? {}),
        clarify: {
          status: failed ? 'failed' : 'succeeded',
          startedAt,
          finishedAt,
          error: failed ? failureMessage : null,
        },
      };
      void draft;
    });
    await this._writeStageLog(project, iteration, 'clarify', round, {
      status: failed ? 'failed' : 'waiting',
      startedAt,
      finishedAt,
      evidence: result.evidence ?? [],
      error: failed ? failureMessage : null,
      summary: failed ? failureMessage : (result.summary ?? null),
      sessionId: result.sessionId ?? null,
    });
    if (failed) {
      await this._notifyFor(
        iteration,
        'clarify',
        'blocked',
        '需求澄清需要处理',
        `${project.title} / ${iteration.title}：${failureMessage}`,
        '查看需求澄清',
      );
    } else {
      await this._notifyFor(
        iteration,
        'clarify',
        'waiting',
        '需求澄清已完成',
        `${project.title} / ${iteration.title}：任务清单已生成，等待你逐条审批`,
        '去审批',
      );
    }
  }

  /* -------------------------------------------------------------- design ∥ api */

  async startDesign(iterationId, { feedback = '' } = {}) {
    const { iteration } = this._context(iterationId);
    if (!iteration.tasks.some((task) => task.needsDesign)) {
      await this._mutateIteration(iterationId, (it) => {
        it.stages.design = emptyStage('design', {
          status: 'skipped',
          gate: 'skipped',
          round: 1,
          skipReason: '清单中没有需要页面设计的任务',
          summary: '无需页面设计',
        });
      });
      await this._maybeConverge(iterationId);
      return this._iteration(iterationId);
    }
    await this._mutateIteration(iterationId, (it) => {
      const previous = it.stages.design ?? emptyStage('design');
      it.stages.design = {
        ...previous,
        key: 'design',
        status: 'running',
        gate: 'pending',
        round: (previous.round ?? 0) + 1,
        startedAt: this._nowIso(),
        finishedAt: null,
        error: null,
        summary: feedback ? '正在按修改说明重新读取 Artideck 并迭代设计…' : '正在使用 Artideck 产出页面设计…',
        files: previous.files ?? [],
        designs: previous.designs ?? [],
        progress: {
          message: feedback ? '读取 Artideck 最新工程并迭代设计' : '使用 Artideck 产出页面设计',
          startedAt: this._nowIso(),
          updatedAt: this._nowIso(),
        },
      };
      it.jobs = { ...(it.jobs ?? {}), design: { status: 'running', startedAt: this._nowIso() } };
    });
    this._run(`design:${iterationId}`, () => this._executeDesign(iterationId, { feedback }));
    return this._iteration(iterationId);
  }

  async _executeDesign(iterationId, { feedback, resumeResult = null } = {}) {
    const { iteration, project } = this._context(iterationId);
    const stage = iteration.stages.design;
    const round = stage?.round ?? 1;
    const startedAt = stage?.startedAt ?? this._nowIso();
    let worktree = stage?.worktree ?? null;
    let branch = stage?.branch ?? null;
    let sessionId = stage?.sessionId ?? null;
    let evidence = [];
    let error = null;
    let designs = null;
    let link = stage?.link ?? null;
    let summary = '';
    let status = 'waiting';

    try {
      if (this.trellis && typeof this.trellis.gate === 'function') {
        const gate = await this.trellis.gate(project.path);
        if (!gate?.ok) {
          throw new StoryPilotError(
            'trellis_missing',
            `Trellis 门禁未通过：${(gate?.missing ?? gate?.warnings ?? []).join('；') || '缺少 .trellis'}`,
          );
        }
      }
      const ensured = await this.git.ensureStageWorktree({
        project,
        iteration,
        stageKey: 'design',
        baseBranch: iteration.developmentBranch,
      });
      worktree = ensured.worktree;
      branch = ensured.branch;
      await this._mutateIteration(iterationId, (it) => {
        if (it.stages.design) {
          it.stages.design.worktree = worktree;
          it.stages.design.branch = branch;
        }
      });
      const prompt = this.prompts.buildDesignPrompt({
        iteration,
        project,
        feedback,
        mode: feedback ? 'rework' : 'initial',
      });
      const result =
        resumeResult ??
        (await this.agentDriver.launch({
          agent: iteration.agent,
          cwd: worktree,
          project,
          title: `[${iteration.workItemId}] ${iteration.title} · design`,
          prompt,
          sessionId,
          reworkCount: Math.max(0, round - 1),
          onProgress: (info) => this._writeStageProgress(iterationId, 'design', this._agentProgress(info)),
          onSession: async (id) => {
            await this._mutateIteration(iterationId, (it) => {
              if (it.stages.design) it.stages.design.sessionId = id;
            }).catch(() => undefined);
          },
        }));
      sessionId = result.sessionId ?? sessionId;
      evidence = result.evidence ?? [];
      if (result.outcome !== 'completed') {
        throw new StoryPilotError(
          result.outcome === 'blocked' ? 'design_blocked' : 'design_failed',
          result.error ?? result.summary ?? '页面设计未能完成',
        );
      }
      const rawDesigns = Array.isArray(result.data?.designs) ? result.data.designs : [];
      const designTasks = iteration.tasks.filter((task) => task.needsDesign);
      const previousDesigns = stage?.designs ?? [];
      designs = designTasks.map((task) => {
        const raw = rawDesigns.find((item) => String(item?.taskId ?? item?.task_id ?? '') === task.taskId) ?? {};
        const previous = previousDesigns.find((item) => item.taskId === task.taskId);
        const designLink = String(raw.link ?? raw.url ?? result.data?.link ?? previous?.link ?? link ?? '').trim();
        const version = (previous?.version ?? 0) + 1;
        const files = Array.isArray(raw.files)
          ? raw.files.map((file) => ({
              path: String(file?.path ?? ''),
              change: ['added', 'modified', 'deleted'].includes(file?.change) ? file.change : 'added',
              summary: file?.summary ? String(file.summary) : 'Artideck 设计产物',
              content: file?.content ? String(file.content).slice(0, 4000) : null,
            }))
          : (previous?.files ?? []);
        if (!designLink)
          throw new StoryPilotError('design_link_missing', `Agent 未回传 ${task.taskId} 的 Artideck 链接`);
        return {
          taskId: task.taskId,
          version,
          link: designLink,
          summary: String(raw.summary ?? previous?.summary ?? `设计稿 · ${task.title}`),
          files,
          approved: false,
          approvedAt: null,
        };
      });
      link = designs[0]?.link ?? link;
      // Cross-check real changes in the design worktree.
      const realChanges =
        (await this.git.changedFiles(worktree, iteration.developmentBranch, 'HEAD').catch(() => [])) ?? [];
      if (realChanges.length === 0) {
        const gitStatus = await this.git.status(worktree).catch(() => null);
        if (!gitStatus?.dirty) {
          throw new StoryPilotError(
            'design_no_evidence',
            '页面设计阶段未产生可核对的提交或文件改动（Agent 声明的完成不算完成）',
          );
        }
      }
      const mergedFiles = new Map();
      for (const design of designs) for (const file of design.files ?? []) mergedFiles.set(file.path, file);
      for (const change of realChanges) {
        if (!mergedFiles.has(change.path)) {
          mergedFiles.set(change.path, {
            path: change.path,
            change: 'added',
            summary: '设计工作区改动',
            content: null,
          });
        }
      }
      summary = result.summary || `${designs.length} 个页面设计已就绪，等待你在 Artideck 查看 / 标注。`;
      void mergedFiles;
      void feedback;
    } catch (caught) {
      error = sanitizeMessage(caught?.message ?? caught);
      status = 'failed';
    }

    const finishedAt = this._nowIso();
    const failed = status === 'failed';
    await this._mutateIteration(iterationId, (it) => {
      const current = it.stages.design ?? emptyStage('design');
      current.round = round;
      current.startedAt = startedAt;
      current.finishedAt = finishedAt;
      current.sessionId = sessionId;
      current.branch = branch;
      current.worktree = worktree;
      current.evidence = evidence;
      current.progress = null;
      current.files = designs ? designs.flatMap((design) => design.files ?? []) : (current.files ?? []);
      if (failed) {
        current.status = 'failed';
        current.gate = 'blocked';
        current.error = error;
        current.summary = error;
        it.blockedReason = error;
      } else {
        current.status = 'waiting';
        current.gate = 'waiting';
        current.error = null;
        current.summary = summary;
        current.designs = designs;
        current.link = link;
        it.blockedReason = null;
      }
      it.stages.design = current;
      it.jobs = {
        ...(it.jobs ?? {}),
        design: { status: failed ? 'failed' : 'succeeded', startedAt, finishedAt, error },
      };
    });
    await this._writeStageLog(project, iteration, 'design', round, {
      status: failed ? 'failed' : 'waiting',
      startedAt,
      finishedAt,
      evidence,
      error,
      summary: failed ? error : summary,
      sessionId,
      branch,
      worktree,
    });
    if (failed) {
      await this._notifyFor(
        iteration,
        'design',
        'blocked',
        '页面设计需要处理',
        `${project.title} / ${iteration.title}：${error}`,
        '查看页面设计',
      );
    } else {
      await this._notifyFor(
        iteration,
        'design',
        'waiting',
        '页面设计已完成',
        `${project.title} / ${iteration.title}：设计稿已就绪，等待你在 Artideck 查看 / 标注`,
        '查看设计',
      );
    }
  }

  async startApi(iterationId, { feedback = '', answers = [], rerun = false } = {}) {
    const { iteration } = this._context(iterationId);
    const apiNeeded = iteration.tasks.some(
      (task) => task.types.includes('api') || task.types.includes('integration') || task.types.includes('logic'),
    );
    if (!apiNeeded && !rerun) {
      await this._mutateIteration(iterationId, (it) => {
        it.stages.api = emptyStage('api', {
          status: 'skipped',
          gate: 'skipped',
          round: 1,
          skipReason: '任务清单不需要接口实现',
          summary: '无需接口实现',
        });
      });
      await this._maybeConverge(iterationId);
      return this._iteration(iterationId);
    }
    await this._mutateIteration(iterationId, (it) => {
      const previous = it.stages.api ?? emptyStage('api');
      it.stages.api = {
        ...previous,
        key: 'api',
        status: 'running',
        gate: 'pending',
        round: (previous.round ?? 0) + 1,
        startedAt: this._nowIso(),
        finishedAt: null,
        error: null,
        summary: rerun ? '正在按补充的 API 资料重跑接口实现…' : '正在生成接口类型与统一函数…',
        files: previous.files ?? [],
        questions: previous.questions ?? [],
        progress: {
          message: rerun ? '按补充资料重跑 API 实现' : '生成接口类型与统一函数',
          startedAt: this._nowIso(),
          updatedAt: this._nowIso(),
        },
      };
      it.jobs = { ...(it.jobs ?? {}), api: { status: 'running', startedAt: this._nowIso() } };
    });
    this._run(`api:${iterationId}`, () => this._executeApi(iterationId, { feedback, answers, rerun }));
    return this._iteration(iterationId);
  }

  async _executeApi(iterationId, { feedback, answers, rerun, resumeResult = null } = {}) {
    const { iteration, project } = this._context(iterationId);
    const stage = iteration.stages.api;
    const round = stage?.round ?? 1;
    const startedAt = stage?.startedAt ?? this._nowIso();
    let worktree = stage?.worktree ?? null;
    let branch = stage?.branch ?? null;
    let sessionId = stage?.sessionId ?? null;
    let evidence = [];
    let files = [];
    let questions = [];
    let endpoints = { total: 0, done: 0 };
    let summary = '';
    let error = null;
    let failed = false;

    try {
      if (this.trellis && typeof this.trellis.gate === 'function') {
        const gate = await this.trellis.gate(project.path);
        if (!gate?.ok)
          throw new StoryPilotError(
            'trellis_missing',
            `Trellis 门禁未通过：${(gate?.missing ?? gate?.warnings ?? []).join('；') || '缺少 .trellis'}`,
          );
      }
      const ensured = await this.git.ensureStageWorktree({
        project,
        iteration,
        stageKey: 'api',
        baseBranch: iteration.developmentBranch,
      });
      worktree = ensured.worktree;
      branch = ensured.branch;
      await this._mutateIteration(iterationId, (it) => {
        if (it.stages.api) {
          it.stages.api.worktree = worktree;
          it.stages.api.branch = branch;
        }
      });
      const prompt = this.prompts.buildApiPrompt({ iteration, project, feedback, answers, rerun });
      const result =
        resumeResult ??
        (await this.agentDriver.launch({
          agent: iteration.agent,
          cwd: worktree,
          project,
          title: `[${iteration.workItemId}] ${iteration.title} · api`,
          prompt,
          sessionId,
          reworkCount: Math.max(0, round - 1),
          onProgress: (info) => this._writeStageProgress(iterationId, 'api', this._agentProgress(info)),
          onSession: async (id) => {
            await this._mutateIteration(iterationId, (it) => {
              if (it.stages.api) it.stages.api.sessionId = id;
            }).catch(() => undefined);
          },
        }));
      sessionId = result.sessionId ?? sessionId;
      evidence = result.evidence ?? [];
      if (result.outcome !== 'completed') {
        throw new StoryPilotError(
          result.outcome === 'blocked' ? 'api_blocked' : 'api_failed',
          result.error ?? result.summary ?? 'API 接口实现未能完成',
        );
      }
      const rawFiles = Array.isArray(result.data?.files) ? result.data.files : [];
      const realChanges =
        (await this.git.changedFiles(worktree, iteration.developmentBranch, 'HEAD').catch(() => [])) ?? [];
      const relevantReal = realChanges.filter((change) => !String(change.path ?? '').startsWith('.story-pilot/'));
      if (rawFiles.length === 0 && relevantReal.length === 0) {
        throw new StoryPilotError('api_no_evidence', 'API 阶段未产生可核对的文件改动（Agent 声明的完成不算完成）');
      }
      if (rawFiles.length > 0 && relevantReal.length === 0) {
        throw new StoryPilotError('api_no_evidence', 'Agent 声明已生成 API 文件，但 Git 未在工作区发现任何改动');
      }
      const realByPath = new Map(relevantReal.map((change) => [String(change.path), change]));
      const reportedByPath = new Map(rawFiles.map((file) => [String(file?.path ?? ''), file]));
      const paths = new Set([...realByPath.keys(), ...reportedByPath.keys()]);
      const collected = [];
      for (const filePath of paths) {
        if (!filePath) continue;
        const real = realByPath.get(filePath);
        const reported = reportedByPath.get(filePath);
        let content = reported?.content ? String(reported.content).slice(0, 4000) : null;
        if (!content && worktree) {
          try {
            const text = await fs.readFile(path.join(worktree, filePath), 'utf8');
            content = text.slice(0, 4000);
          } catch {
            content = null;
          }
        }
        const status = String(real?.status ?? '').toUpperCase();
        const change =
          status.startsWith('A') || reported?.change === 'added'
            ? 'added'
            : status.startsWith('D') || reported?.change === 'deleted'
              ? 'deleted'
              : 'modified';
        collected.push({
          path: filePath,
          change,
          summary: reported?.summary ? String(reported.summary) : change === 'added' ? '新增文件' : '修改文件',
          content,
        });
      }
      files = collected;
      rawFiles.forEach((file) => {
        if (file?.path && !files.some((item) => item.path === String(file.path))) {
          files.push({
            path: String(file.path),
            change: 'added',
            summary: file.summary ? String(file.summary) : '新增文件',
            content: file.content ? String(file.content).slice(0, 4000) : null,
          });
        }
      });
      const rawQuestions = Array.isArray(result.data?.questions)
        ? result.data.questions
        : Array.isArray(result.openQuestions)
          ? result.openQuestions
          : [];
      questions = rawQuestions
        .filter((question) => question && (question.question || question.text))
        .map((question, index) => ({
          id: String(question.id ?? `q-${index + 1}`),
          question: String(question.question ?? question.text),
          context: question.context ? String(question.context) : null,
          status: 'open',
          answer: null,
        }));
      const rawEndpoints = Array.isArray(result.data?.endpoints) ? result.data.endpoints : [];
      const total = rawEndpoints.length || files.length;
      const done = rawEndpoints.length
        ? rawEndpoints.filter(
            (endpoint) => !['pending', 'todo', 'open'].includes(String(endpoint?.status ?? '').toLowerCase()),
          ).length || (questions.length === 0 ? total : 0)
        : questions.length === 0
          ? total
          : Math.max(0, total - 1);
      endpoints = { total, done };
      summary =
        result.summary ||
        (questions.length > 0
          ? `已生成 ${files.length} 个文件，${questions.length} 个问题待补充。`
          : `已生成 ${total} 个接口与统一函数。`);
      if (questions.length > 0) {
        summary = result.summary || `已生成 ${files.length} 个文件，${questions.length} 个问题待补充。`;
      }
      if (rerun && feedback) evidence = [...evidence, `按修改说明重跑：${feedback.slice(0, 120)}`];
    } catch (caught) {
      failed = true;
      error = sanitizeMessage(caught?.message ?? caught);
    }

    const finishedAt = this._nowIso();
    const waiting = !failed && questions.length > 0;
    await this._mutateIteration(iterationId, (it) => {
      const current = it.stages.api ?? emptyStage('api');
      current.round = round;
      current.startedAt = startedAt;
      current.finishedAt = finishedAt;
      current.sessionId = sessionId;
      current.branch = branch;
      current.worktree = worktree;
      current.evidence = evidence;
      current.progress = null;
      if (failed) {
        current.status = 'failed';
        current.gate = 'blocked';
        current.error = error;
        current.summary = error;
        it.blockedReason = error;
      } else if (waiting) {
        current.status = 'waiting';
        current.gate = 'waiting';
        current.error = null;
        current.summary = summary;
        current.files = files;
        current.questions = questions;
        current.endpoints = endpoints;
        it.blockedReason = null;
      } else {
        current.status = 'passed';
        current.gate = 'passed';
        current.error = null;
        current.summary = summary;
        current.files = files;
        current.questions = questions.map((question) => ({
          ...question,
          status: 'answered',
          answer: question.answer ?? '按实现处理',
        }));
        current.endpoints = endpoints;
        it.blockedReason = null;
      }
      it.stages.api = current;
      it.jobs = { ...(it.jobs ?? {}), api: { status: failed ? 'failed' : 'succeeded', startedAt, finishedAt, error } };
    });
    await this._writeStageLog(project, iteration, 'api', round, {
      status: failed ? 'failed' : waiting ? 'waiting' : 'passed',
      startedAt,
      finishedAt,
      evidence,
      error,
      summary: failed ? error : summary,
      sessionId,
      branch,
      worktree,
      apiSource: iteration.config.apiSource,
    });
    if (failed) {
      await this._notifyFor(
        iteration,
        'api',
        'blocked',
        'API 实现需要处理',
        `${project.title} / ${iteration.title}：${error}`,
        '查看 API 实现',
      );
    } else if (waiting) {
      await this._notifyFor(
        iteration,
        'api',
        'blocked',
        'API 实现需要补充',
        `${project.title} / ${iteration.title}：${questions.length} 个未决问题，点击回到 API 节点补充`,
        '查看问题',
      );
    } else {
      await this._notifyFor(
        iteration,
        'api',
        'done',
        'API 实现已完成',
        `${project.title} / ${iteration.title}：接口与统一函数已通过证据门禁`,
        '查看 API 实现',
      );
      await this._maybeConverge(iterationId);
    }
  }

  /** Both parallel gates passed/skipped → run sync (single-flight). */
  async onParallelGatePassed(iterationId) {
    await this._maybeConverge(iterationId);
  }

  async _maybeConverge(iterationId) {
    const iteration = this._iteration(iterationId);
    if (!iteration) return;
    const designDone = ['passed', 'skipped'].includes(iteration.stages.design?.status ?? '');
    const apiDone = ['passed', 'skipped'].includes(iteration.stages.api?.status ?? '');
    if (!designDone || !apiDone) return;
    if (iteration.stage !== 'design' && iteration.stage !== 'api') return;
    this._run(`sync:${iterationId}`, () => this._executeSync(iterationId));
  }

  /* -------------------------------------------------------------- sync → implement */

  async _executeSync(iterationId) {
    let iteration = this._iteration(iterationId);
    if (!iteration) return;
    const { project } = this._context(iterationId);
    const previous = iteration.stages.sync ?? emptyStage('sync');
    const round = (previous.round ?? 0) + 1;
    const startedAt = this._nowIso();
    await this._mutateIteration(iterationId, (it) => {
      it.stages.sync = {
        ...previous,
        key: 'sync',
        status: 'running',
        gate: 'pending',
        round,
        startedAt,
        finishedAt: null,
        error: null,
        summary: '正在把页面设计与 API 实现结果合入开发主分支…',
      };
      it.jobs = { ...(it.jobs ?? {}), sync: { status: 'running', startedAt } };
    });

    const branches = [];
    if (iteration.stages.design?.status === 'passed' && iteration.stages.design.branch)
      branches.push(iteration.stages.design.branch);
    if (iteration.stages.api?.status === 'passed' && iteration.stages.api.branch)
      branches.push(iteration.stages.api.branch);
    let error = null;
    let head = null;
    try {
      if (branches.length > 0) {
        const merged = await this._mergeIntoBranch({
          project,
          iteration,
          targetBranch: iteration.developmentBranch,
          branches,
          label: 'sync',
        });
        head = merged.head;
      }
      // Freeze downstream input and build final task prompts.
      for (const task of iteration.tasks) {
        const design = (iteration.stages.design?.designs ?? []).find((item) => item.taskId === task.taskId) ?? null;
        const apiFiles = iteration.stages.api?.files ?? [];
        const promptSnapshot = this.prompts.buildTaskPrompt({ iteration, task, design, apiFiles });
        task.execution = {
          ...(task.execution ?? {}),
          branch: taskBranch(iteration.storyKey, task),
          worktree: `${this.git.worktreesRootFor(project)}/${taskWorktreeName(iteration.storyKey, task)}`,
          promptSnapshot,
          promptSha256: sha256Hex(promptSnapshot),
          status: 'queued',
          commits: 0,
          changedFiles: [],
          sessionId: task.execution?.sessionId ?? null,
          reworkCount: task.execution?.reworkCount ?? 0,
        };
      }
    } catch (caught) {
      error = sanitizeMessage(caught?.message ?? caught);
    }

    if (error) {
      const finishedAt = this._nowIso();
      await this._mutateIteration(iterationId, (it) => {
        const current = it.stages.sync ?? emptyStage('sync');
        current.status = 'failed';
        current.gate = 'blocked';
        current.finishedAt = finishedAt;
        current.error = error;
        current.summary = error;
        it.stages.sync = current;
        it.stage = 'implement';
        it.stages.implement = emptyStage('implement', {
          status: 'blocked',
          gate: 'blocked',
          round: 1,
          startedAt,
          finishedAt,
          error,
          summary: error,
        });
        it.blockedReason = error;
        it.jobs = { ...(it.jobs ?? {}), sync: { status: 'failed', startedAt, finishedAt, error } };
      });
      await this._writeStageLog(project, iteration, 'sync', round, {
        status: 'failed',
        startedAt,
        finishedAt,
        error,
        summary: error,
      });
      await this._notifyFor(
        iteration,
        'implement',
        'blocked',
        '需求实现需要处理',
        `${project.title} / ${iteration.title}：阶段结果合入失败：${error}`,
        '查看需求实现',
      );
      return;
    }

    // Create Feishu development tasks (non-blocking; failure is shown as an independent warning).
    await this._syncFeishuTasksInternal(iterationId).catch(() => null);

    const finishedAt = this._nowIso();
    iteration = this._iteration(iterationId);
    await this._mutateIteration(iterationId, (it) => {
      const current = it.stages.sync ?? emptyStage('sync');
      current.status = 'passed';
      current.gate = 'passed';
      current.round = round;
      current.startedAt = startedAt;
      current.finishedAt = finishedAt;
      current.error = null;
      current.summary = '阶段结果已合入开发主分支，任务提示词已装配，飞书开发联调任务已创建或待重试。';
      current.evidence = head ? [`开发主分支最新提交 ${head}`] : ['阶段产物已冻结'];
      it.stages.sync = current;
      it.stage = 'implement';
      it.tasks = iteration.tasks;
      it.stages.implement = emptyStage('implement', {
        status: 'running',
        gate: 'pending',
        round: 1,
        startedAt: finishedAt,
        finishedAt: null,
        summary: `0/${it.tasks.length} 任务已实现，正在排队执行。`,
      });
      it.blockedReason = null;
      it.jobs = { ...(it.jobs ?? {}), sync: { status: 'succeeded', startedAt, finishedAt } };
    });
    await this._writeStageLog(project, iteration, 'sync', round, {
      status: 'passed',
      startedAt,
      finishedAt,
      summary: '阶段结果已合入开发主分支，任务提示词已装配',
      evidence: head ? [`开发主分支最新提交 ${head}`] : [],
    });
    // Freeze artifacts index for the iteration.
    if (this.logStore && typeof this.logStore.writeArtifactsIndex === 'function') {
      try {
        await this.logStore.writeArtifactsIndex(project.path, this._logDir(iteration), {
          schemaVersion: 1,
          storyId: iteration.workItemId,
          iterationId: iteration.id,
          designs: (iteration.stages.design?.designs ?? []).map((design) => ({
            taskId: design.taskId,
            version: design.version,
            link: design.link,
            summary: design.summary,
          })),
          api: (iteration.stages.api?.files ?? []).map((file) => ({
            path: file.path,
            change: file.change,
            summary: file.summary,
          })),
          tasks: iteration.tasks.map((task) => ({
            taskId: task.taskId,
            version: task.version,
            title: task.title,
            basePromptSha256: sha256Hex(task.basePrompt),
          })),
        });
      } catch (caught) {
        this.logger?.warn?.(
          `[feishu-story-pilot] artifacts index failed: ${sanitizeMessage(caught?.message ?? caught)}`,
        );
      }
    }
    // Launch the task queue in the background.
    this._launchTaskQueue(iterationId);
  }

  /** Merge source branches into `targetBranch` via a temporary integration worktree (agent resolves conflicts). */
  async _mergeIntoBranch({ project, iteration, targetBranch, branches, label }) {
    const info = await this.git.ensureIntegrationWorktree({
      project,
      branch: targetBranch,
      baseBranch: targetBranch,
      label,
    });
    const worktree = info.worktree;
    try {
      for (const branch of branches) {
        const merge = await this.git.mergeBranchInto({
          project,
          worktree,
          sourceBranch: branch,
          message: `merge ${branch} into ${targetBranch}`,
        });
        if (merge.conflict) {
          const prompt = this.prompts.buildConflictResolvePrompt({
            iteration,
            project,
            conflicts: merge.conflicts ?? [],
            sourceBranch: branch,
            targetBranch,
          });
          const result = await this.agentDriver.launch({
            agent: iteration.agent,
            cwd: worktree,
            project,
            title: `[${iteration.workItemId}] ${iteration.title} · conflict`,
            prompt,
          });
          if (result.outcome !== 'completed') {
            throw new StoryPilotError(
              'merge_conflict_unresolved',
              `合并 ${branch} 的冲突未能解决：${result.error ?? result.summary ?? 'Agent 未完成冲突处理'}`,
            );
          }
          await this.git.completeValidationMerge({
            project,
            worktree,
            sourceBranch: branch,
            message: `merge ${branch} into ${targetBranch}`,
          });
        }
        void label;
      }
      const head = await this.git.head(worktree);
      if (info.temporaryBranch && typeof this.git.finalizeIntegrationWorktree === 'function') {
        const finalized = await this.git.finalizeIntegrationWorktree({
          project,
          worktree,
          targetBranch: info.targetBranch ?? targetBranch,
          temporaryBranch: info.branch,
        });
        return { head: finalized.head ?? head };
      }
      return { head };
    } finally {
      try {
        await this.git.removeWorktree({ project, worktree });
      } catch (caught) {
        this.logger?.warn?.(
          `[feishu-story-pilot] remove integration worktree failed: ${sanitizeMessage(caught?.message ?? caught)}`,
        );
      }
      if (info.temporaryBranch && typeof this.git.deleteBranch === 'function') {
        try {
          await this.git.deleteBranch(project.path, info.branch, { force: true });
        } catch {
          /* the temporary integration branch is best-effort cleanup */
        }
      }
    }
  }

  /* -------------------------------------------------------------- tasks */

  /** Start (or resume) the task queue for an iteration that is in the implement stage. */
  async startImplementation(iterationId) {
    this._launchTaskQueue(iterationId);
    return this._iteration(iterationId);
  }

  /** Retry a failed stage sync (after a merge conflict was resolved or a transient git error). */
  async retrySync(iterationId) {
    const iteration = this._iteration(iterationId);
    if (!iteration) return;
    if (iteration.stages.sync?.status === 'passed') return;
    const designDone = ['passed', 'skipped'].includes(iteration.stages.design?.status ?? '');
    const apiDone = ['passed', 'skipped'].includes(iteration.stages.api?.status ?? '');
    if (!designDone || !apiDone)
      throw new StoryPilotError('stage_unavailable', '并行阶段尚未全部通过，不能执行阶段同步');
    this._run(`sync:${iterationId}`, () => this._executeSync(iterationId));
  }

  _launchTaskQueue(iterationId) {
    if (this.isInFlight(`queue:${iterationId}`)) return;
    this._run(`queue:${iterationId}`, async () => {
      await this._drainTaskQueue(iterationId);
      await this._maybeFinishImplementation(iterationId);
    });
  }

  /** Re-run one task (retry after failure/interrupt). */
  async retryTask(iterationId, taskId) {
    const { iteration } = this._context(iterationId);
    const task = iteration.tasks.find((item) => item.taskId === taskId);
    if (!task) throw new StoryPilotError('task_not_found', `任务不存在：${taskId}`);
    if (['running', 'queued', 'reworking'].includes(task.execution?.status ?? '')) {
      throw new StoryPilotError('task_running', `${taskId} 正在执行，不能重复启动`);
    }
    await this._mutateIteration(iterationId, (it) => {
      const current = it.tasks.find((item) => item.taskId === taskId);
      if (!current) return;
      current.execution = {
        ...(current.execution ?? {}),
        branch: current.execution?.branch ?? taskBranch(it.storyKey, current),
        worktree:
          current.execution?.worktree ??
          `${this.git.worktreesRootFor(this._project(it.projectId))}/${taskWorktreeName(it.storyKey, current)}`,
        status: 'queued',
        error: null,
        progress: null,
      };
      const implement = it.stages.implement ?? emptyStage('implement');
      it.stages.implement = { ...implement, status: 'running', gate: 'pending', error: null };
      it.stage = 'implement';
      it.blockedReason = null;
    });
    this._run(`queue:${iterationId}`, async () => this._runTask(iterationId, taskId));
    return this._iteration(iterationId);
  }

  async _runTask(iterationId, taskId) {
    await this._run(`task:${iterationId}:${taskId}`, () => this._executeTask(iterationId, taskId));
    await this._maybeFinishImplementation(iterationId);
  }

  async _executeTask(iterationId, taskId, { feedback = '', rework = false, resumeResult = null } = {}) {
    const { iteration, project } = this._context(iterationId);
    const task = iteration.tasks.find((item) => item.taskId === taskId);
    if (!task) return;
    const execution = task.execution ?? {};
    const startedAt = this._nowIso();
    await this._mutateIteration(iterationId, (it) => {
      const current = it.tasks.find((item) => item.taskId === taskId);
      if (!current) return;
      current.execution = {
        ...(current.execution ?? {}),
        status: rework ? 'reworking' : 'running',
        error: null,
        startedAt: current.execution?.startedAt ?? startedAt,
        finishedAt: null,
        progress: {
          message: rework ? `${taskId} 按反馈返工` : `${taskId} 实现中`,
          startedAt,
          updatedAt: startedAt,
        },
      };
    });
    const priorSessionId = execution.sessionId ?? null;
    let worktree = execution.worktree;
    let branch = execution.branch;
    let sessionId = execution.sessionId ?? null;
    let error = null;
    let outcome = 'completed';
    let evidence = [];
    let changed = [];
    let commits = [];
    let summary = '';

    try {
      const ensured = await this.git
        .ensureTaskWorktree({
          project,
          iteration,
          task,
          baseBranch: iteration.developmentBranch,
          taskNumber: task.index + 1,
        })
        .catch(async (caught) => {
          // Fake/older GitOps without taskNumber support: retry without it.
          if (/taskNumber|unknown/i.test(String(caught?.message ?? ''))) {
            return this.git.ensureTaskWorktree({ project, iteration, task, baseBranch: iteration.developmentBranch });
          }
          throw caught;
        });
      worktree = ensured.worktree;
      branch = ensured.branch;
      const design = (iteration.stages.design?.designs ?? []).find((item) => item.taskId === task.taskId) ?? null;
      const apiFiles = iteration.stages.api?.files ?? [];
      const prompt = this.prompts.buildTaskPrompt({ iteration, task, design, apiFiles, feedback });
      const result =
        resumeResult ??
        (await this.agentDriver.launch({
          agent: iteration.agent,
          cwd: worktree,
          project,
          title: `[${iteration.workItemId}] ${iteration.title} · task-${taskNumber(task)} ${task.title}`,
          prompt,
          sessionId,
          reworkCount: execution.reworkCount ?? 0,
          onProgress: (info) => this._writeTaskProgress(iterationId, taskId, this._agentProgress(info)),
          onSession: async (id) => {
            await this._mutateIteration(iterationId, (it) => {
              const current = it.tasks.find((item) => item.taskId === taskId);
              if (current?.execution) current.execution.sessionId = id;
            }).catch(() => undefined);
          },
        }));
      sessionId = result.sessionId ?? sessionId;
      evidence = result.evidence ?? [];
      summary = result.summary ?? '';
      if (result.outcome !== 'completed') {
        outcome = result.outcome === 'blocked' ? 'blocked' : 'failed';
        error = result.error ?? result.summary ?? `${taskId} 未能完成`;
      } else {
        // Cross-check git: a completion claim needs commits or real file changes.
        changed = (await this.git.changedFiles(worktree, iteration.developmentBranch, 'HEAD').catch(() => [])) ?? [];
        commits = (await this.git.commitsBetween(worktree, iteration.developmentBranch, 'HEAD').catch(() => [])) ?? [];
        if (commits.length === 0 && changed.length === 0) {
          const status = await this.git.status(worktree).catch(() => null);
          if (!status?.dirty) {
            outcome = 'failed';
            error = `${taskId} 未产生提交或文件改动证据（Agent 声明的完成不算完成）`;
          }
        }
      }
    } catch (caught) {
      outcome = 'failed';
      error = sanitizeMessage(caught?.message ?? caught);
    }

    const finishedAt = this._nowIso();
    try {
      if (worktree && this.git) {
        const info = await this.git.commitInfo(worktree).catch(() => null);
        void info;
      }
    } catch {
      /* read-only diagnostic */
    }
    await this._mutateIteration(iterationId, (it) => {
      const current = it.tasks.find((item) => item.taskId === taskId);
      if (!current) return;
      const previous = current.execution ?? {};
      current.execution = {
        ...previous,
        branch: branch ?? previous.branch ?? null,
        worktree: worktree ?? previous.worktree ?? null,
        sessionId: sessionId ?? previous.sessionId ?? null,
        sessionReused: (previous.sessionReused ?? 0) + (result0Reused(sessionId, priorSessionId) ? 1 : 0),
        status: outcome === 'completed' ? 'implemented' : outcome === 'blocked' ? 'blocked' : 'failed',
        commits: commits.length || previous.commits || 0,
        changedFiles: changed.map((item) => item.path ?? String(item)),
        evidence: [
          ...evidence,
          ...(commits.length ? [`Git 核对：${commits.length} 个提交`] : []),
          ...(changed.length ? [`改动文件：${changed.map((item) => item.path ?? String(item)).join('、')}`] : []),
        ],
        promptSnapshot: previous.promptSnapshot ?? null,
        promptSha256: previous.promptSha256 ?? null,
        error: error ?? null,
        reworkCount: (previous.reworkCount ?? 0) + (rework ? 1 : 0),
        startedAt: previous.startedAt ?? startedAt,
        finishedAt,
        progress: null,
      };
      if (outcome !== 'completed') {
        it.stages.implement = {
          ...(it.stages.implement ?? emptyStage('implement')),
          status: 'blocked',
          gate: 'blocked',
          error: error ?? `${taskId} 未能完成`,
          summary: error ?? `${taskId} 未能完成`,
        };
        it.blockedReason = error ?? `${taskId} 未能完成`;
      } else if (it.stages.implement) {
        const done = it.tasks.filter((item) => item.execution?.status === 'implemented').length;
        it.stages.implement.summary = `${done}/${it.tasks.length} 任务已实现。`;
      }
      void project;
    });
    await this._writeTaskLog(project, iteration, task, (task.execution?.reworkCount ?? 0) + 1, {
      status: outcome === 'completed' ? 'implemented' : outcome,
      startedAt,
      finishedAt,
      evidence,
      error: error ?? null,
      summary: summary || null,
      sessionId: sessionId ?? null,
      branch: branch ?? null,
      worktree: worktree ?? null,
      promptSha256: task.execution?.promptSha256 ?? null,
      feishuTaskId: task.execution?.feishuTaskId ?? null,
    });
    void feedback;
  }

  async _maybeFinishImplementation(iterationId) {
    const iteration = this._iteration(iterationId);
    if (!iteration) return;
    if (iteration.stage !== 'implement' && iteration.stage !== 'accept') return;
    const tasks = iteration.tasks;
    if (tasks.length === 0) return;
    if (!tasks.every((task) => task.execution?.status === 'implemented')) {
      const running = tasks.some((task) => ['running', 'queued', 'reworking'].includes(task.execution?.status ?? ''));
      const failed = tasks.filter((task) =>
        ['failed', 'blocked', 'interrupted'].includes(task.execution?.status ?? ''),
      );
      if (!running && failed.length > 0) {
        await this._mutateIteration(iterationId, (it) => {
          const message = `${failed.map((task) => task.taskId).join('、')} 未能完成，请在任务抽屉中查看并重试。`;
          it.stages.implement = {
            ...(it.stages.implement ?? emptyStage('implement')),
            status: 'blocked',
            gate: 'blocked',
            error: message,
            summary: message,
          };
          it.blockedReason = message;
        });
      }
      return;
    }
    if (iteration.validationBranch) return;
    if (this.isInFlight(`validate:${iterationId}`)) return;
    this._run(`validate:${iterationId}`, () => this._finalizeValidation(iterationId));
  }

  async _finalizeValidation(iterationId) {
    const { iteration, project } = this._context(iterationId);
    if (iteration.stage !== 'implement' && iteration.stage !== 'accept') return;
    if (!iteration.tasks.every((task) => task.execution?.status === 'implemented')) return;
    const branches = iteration.tasks.map((task) => task.execution?.branch ?? taskBranch(iteration.storyKey, task));
    const date = String(iteration.createdAt ?? this._nowIso()).slice(0, 10);
    const startedAt = this._nowIso();
    let validation = null;
    let error = null;
    try {
      const result = await this.git.ensureValidationBranch({ project, iteration, taskBranches: branches, date });
      let head = result.commit;
      if (result.conflicts && result.conflicts.length > 0) {
        const worktree = result.integrationWorktree;
        if (!worktree)
          throw new StoryPilotError('validation_conflict', `验证分支合并冲突：${result.conflicts.join('、')}`);
        const prompt = this.prompts.buildConflictResolvePrompt({
          iteration,
          project,
          conflicts: result.conflicts,
          sourceBranch: result.conflictSource ?? branches[0],
          targetBranch: result.branch,
        });
        const resolved = await this.agentDriver.launch({
          agent: iteration.agent,
          cwd: worktree,
          project,
          title: `[${iteration.workItemId}] ${iteration.title} · conflict`,
          prompt,
        });
        if (resolved.outcome !== 'completed')
          throw new StoryPilotError(
            'validation_conflict',
            `验证分支冲突未能解决：${resolved.error ?? resolved.summary ?? 'Agent 未完成'}`,
          );
        await this.git.completeValidationMerge({
          project,
          worktree,
          sourceBranch: result.conflictSource ?? branches[0],
          message: `merge ${result.conflictSource ?? branches[0]} into ${result.branch}`,
        });
        const mergedSet = new Set(result.merged ?? []);
        mergedSet.add(result.conflictSource ?? branches[0]);
        for (const branch of branches) {
          if (mergedSet.has(branch)) continue;
          const merge = await this.git.mergeBranchInto({
            project,
            worktree,
            sourceBranch: branch,
            message: `merge ${branch} into ${result.branch}`,
          });
          if (merge.conflict) {
            const conflictPrompt = this.prompts.buildConflictResolvePrompt({
              iteration,
              project,
              conflicts: merge.conflicts ?? [],
              sourceBranch: branch,
              targetBranch: result.branch,
            });
            const res = await this.agentDriver.launch({
              agent: iteration.agent,
              cwd: worktree,
              project,
              title: `[${iteration.workItemId}] ${iteration.title} · conflict`,
              prompt: conflictPrompt,
            });
            if (res.outcome !== 'completed')
              throw new StoryPilotError(
                'validation_conflict',
                `验证分支冲突未能解决（${branch}）：${res.error ?? res.summary ?? 'Agent 未完成'}`,
              );
            await this.git.completeValidationMerge({
              project,
              worktree,
              sourceBranch: branch,
              message: `merge ${branch} into ${result.branch}`,
            });
          }
        }
        head = await this.git.head(worktree);
        await this.git.removeWorktree({ project, worktree });
      }
      validation = { branch: result.branch, commit: head };
    } catch (caught) {
      error = sanitizeMessage(caught?.message ?? caught);
    }

    const finishedAt = this._nowIso();
    if (error) {
      await this._mutateIteration(iterationId, (it) => {
        it.stages.accept = emptyStage('accept', {
          status: 'blocked',
          gate: 'blocked',
          round: 0,
          startedAt,
          finishedAt,
          error,
          summary: error,
        });
        it.stages.implement = {
          ...(it.stages.implement ?? emptyStage('implement')),
          status: 'blocked',
          gate: 'blocked',
          error,
          summary: error,
        };
        it.blockedReason = error;
      });
      await this._notifyFor(
        iteration,
        'accept',
        'blocked',
        '实现验收需要处理',
        `${project.title} / ${iteration.title}：创建本地验证分支失败：${error}`,
        '查看实现验收',
      );
      return;
    }
    await this._mutateIteration(iterationId, (it) => {
      it.validationBranch = validation.branch;
      it.validationCommit = validation.commit;
      it.stages.implement = {
        ...(it.stages.implement ?? emptyStage('implement')),
        status: 'passed',
        gate: 'passed',
        finishedAt,
        summary: `${it.tasks.length}/${it.tasks.length} 任务已实现，验证分支 ${validation.branch} 已更新。`,
        evidence: [`refs/heads/${validation.branch} 存在`],
      };
      const previousAccept = it.stages.accept ?? emptyStage('accept');
      it.stages.accept = {
        ...previousAccept,
        key: 'accept',
        status: 'waiting',
        gate: 'waiting',
        round: Math.max(1, previousAccept.round ?? 1),
        startedAt: previousAccept.startedAt ?? startedAt,
        finishedAt,
        branch: validation.branch,
        error: null,
        summary: `${it.tasks.length} 个任务待验收，验证分支 ${validation.branch} 已更新。`,
        evidence: [`refs/heads/${validation.branch} 存在`, '任务分支已依次合并'],
      };
      it.stage = 'accept';
      it.blockedReason = null;
      for (const task of it.tasks) {
        if (!task.acceptance) task.acceptance = { status: 'pending', feedback: null, decidedAt: null };
      }
    });
    await this._writeStageLog(project, iteration, 'accept', 1, {
      status: 'waiting',
      startedAt,
      finishedAt,
      summary: `验证分支 ${validation.branch} 已就绪`,
      evidence: [`${validation.branch} @ ${String(validation.commit ?? '').slice(0, 8)}`],
      branch: validation.branch,
    });
    await this._notifyFor(
      iteration,
      'accept',
      'done',
      '实现验收已就绪',
      `${project.title} / ${iteration.title}：${iteration.tasks.length} 个任务等待验收，验证分支 ${validation.branch}`,
      '去验收',
    );
  }

  /** Rework a task after a failed acceptance: same worktree/session, then refresh the validation branch. */
  async reworkTask(iterationId, taskId, feedback) {
    this._run(`rework:${iterationId}:${taskId}`, async () => {
      await this._run(`task:${iterationId}:${taskId}`, () =>
        this._executeTask(iterationId, taskId, { feedback, rework: true }),
      );
      const iteration = this._iteration(iterationId);
      if (!iteration) return;
      const task = iteration.tasks.find((item) => item.taskId === taskId);
      if (!task || task.execution?.status !== 'implemented') return;
      // Refresh validation branch with the new task commits.
      await this._refreshValidation(iterationId, taskId);
    });
    return this._iteration(iterationId);
  }

  async _refreshValidation(iterationId, reworkedTaskId = null) {
    const { iteration, project } = this._context(iterationId);
    if (!iteration.validationBranch) {
      await this._finalizeValidation(iterationId);
      return;
    }
    const branches = iteration.tasks.map((task) => task.execution?.branch ?? taskBranch(iteration.storyKey, task));
    try {
      const merged = await this._mergeIntoBranch({
        project,
        iteration,
        targetBranch: iteration.validationBranch,
        branches,
        label: 'validation-refresh',
      });
      await this._mutateIteration(iterationId, (it) => {
        it.validationCommit = merged.head;
        const previous = it.stages.accept ?? emptyStage('accept');
        it.stages.accept = {
          ...previous,
          key: 'accept',
          status: 'waiting',
          gate: 'waiting',
          round: Math.max(1, previous.round ?? 1),
          finishedAt: this._nowIso(),
          branch: it.validationBranch,
          error: null,
          summary: `${it.tasks.filter((task) => task.acceptance?.status === 'passed').length}/${it.tasks.length} 任务验收通过，验证分支 ${it.validationBranch} 已更新。`,
        };
        it.stage = 'accept';
        it.blockedReason = null;
        for (const task of it.tasks) {
          if (reworkedTaskId && task.taskId === reworkedTaskId && task.acceptance?.status === 'rejected') {
            task.acceptance = { status: 'pending', feedback: task.acceptance.feedback ?? null, decidedAt: null };
          }
        }
      });
    } catch (caught) {
      const error = sanitizeMessage(caught?.message ?? caught);
      await this._mutateIteration(iterationId, (it) => {
        it.stages.accept = {
          ...(it.stages.accept ?? emptyStage('accept')),
          status: 'blocked',
          gate: 'blocked',
          error,
          summary: error,
        };
        it.blockedReason = error;
      });
      await this._notifyFor(
        iteration,
        'accept',
        'blocked',
        '实现验收需要处理',
        `${project.title} / ${iteration.title}：返工后更新验证分支失败：${error}`,
        '查看实现验收',
      );
    }
  }

  /* -------------------------------------------------------------- self-check */

  /**
   * Start self-check for one task or for every not-yet-passed task. Returns immediately.
   * @param {string} iterationId
   * @param {string} [taskId]
   */
  async startSelfCheck(iterationId, taskId) {
    const { iteration } = this._context(iterationId);
    if (iteration.stage !== 'self-check' && iteration.stages['self-check']?.status !== 'waiting') {
      throw new StoryPilotError('stage_unavailable', '当前不在自检与合入阶段');
    }
    const targets = taskId
      ? [iteration.tasks.find((task) => task.taskId === taskId)].filter(Boolean)
      : iteration.tasks.filter((task) => task.selfCheck?.status !== 'passed');
    if (targets.length === 0)
      throw new StoryPilotError(
        'nothing_to_check',
        taskId ? `任务不存在或已完成自检：${taskId}` : '所有任务都已完成自检',
      );
    await this._mutateIteration(iterationId, (it) => {
      const stage = it.stages['self-check'] ?? emptyStage('self-check');
      it.stages['self-check'] = {
        ...stage,
        key: 'self-check',
        status: 'running',
        gate: 'pending',
        round: (stage.round ?? 0) + 1,
        startedAt: this._nowIso(),
        error: null,
        summary: `正在自检 ${targets.map((task) => task.taskId).join('、')}…`,
        progress: {
          message: `自检 ${targets.map((task) => task.taskId).join('、')}`,
          startedAt: this._nowIso(),
          updatedAt: this._nowIso(),
        },
      };
      for (const task of targets) {
        const current = it.tasks.find((item) => item.taskId === task.taskId);
        if (!current) continue;
        current.selfCheck = {
          ...(current.selfCheck ?? {}),
          status: 'running',
          rounds: [],
          passed: false,
          residual: [],
          behaviorChanged: false,
          startedAt: this._nowIso(),
          finishedAt: null,
          finishWork: null,
          progress: {
            phase: 'starting',
            message: '准备自检',
            round: 1,
            startedAt: this._nowIso(),
            updatedAt: this._nowIso(),
          },
        };
      }
      it.jobs = { ...(it.jobs ?? {}), 'self-check': { status: 'running', startedAt: this._nowIso() } };
    });
    this._run(`self-check:${iterationId}`, async () => {
      for (const task of targets) {
        await this._run(`self-check:${iterationId}:${task.taskId}`, () =>
          this._executeSelfCheck(iterationId, task.taskId),
        );
      }
      await this._afterSelfCheckBatch(iterationId);
    });
    return this._iteration(iterationId);
  }

  async _executeSelfCheck(iterationId, taskId, { resume = false } = {}) {
    const { iteration, project } = this._context(iterationId);
    const task = iteration.tasks.find((item) => item.taskId === taskId);
    if (!task) return;
    const baseline = iteration.config.selfCheck;
    const resolved = resolveTaskSelfCheckPrompt({ taskPrompt: task.selfCheck?.prompt ?? null, baseline });
    const maxRounds = baseline.maxRounds ?? this.config.selfCheckMaxRounds ?? 3;
    const worktree = task.execution?.worktree ?? null;
    const resumeState = resume ? (task.selfCheck?.progress ?? null) : null;
    const resumable = Boolean(resumeState?.phase && resumeState?.sessionId);
    const rounds = resumable ? clone(task.selfCheck?.rounds ?? []) : [];
    if (!resumable) {
      await this._mutateIteration(iterationId, (it) => {
        const current = it.tasks.find((item) => item.taskId === taskId);
        if (!current) return;
        current.selfCheck = {
          ...(current.selfCheck ?? {}),
          prompt: current.selfCheck?.prompt ?? null,
          source: resolved.source,
          promptSha256: resolved.promptSha256,
          maxRounds,
          status: 'running',
          rounds: [],
          residual: [],
          passed: false,
          behaviorChanged: false,
          startedAt: this._nowIso(),
          finishedAt: null,
          finishWork: null,
          progress: {
            phase: 'starting',
            message: '准备自检',
            round: 1,
            startedAt: this._nowIso(),
            updatedAt: this._nowIso(),
          },
        };
      });
    }
    let passed = false;
    let residual = resumable ? clone(task.selfCheck?.residual ?? []) : [];
    let behaviorChanged = resumable ? Boolean(task.selfCheck?.behaviorChanged) : false;
    let finishWork = resumable ? (task.selfCheck?.finishWork ?? null) : null;
    let hardError = null;
    const trackSession = (id) => this._writeTaskProgress(iterationId, taskId, { sessionId: id }, { selfCheck: true });
    const attachSession = async (phase, round) => {
      const sessionId = resumeState?.sessionId ?? null;
      if (!sessionId) return null;
      return this._attachWithGrace({
        agent: iteration.agent,
        sessionId,
        cwd: worktree,
        project,
        onProgress: (info) =>
          this._writeTaskProgress(iterationId, taskId, this._agentProgress(info, { phase, round }), {
            selfCheck: true,
          }),
        onSession: trackSession,
      });
    };

    try {
      if (!worktree) throw new StoryPilotError('worktree_missing', `${taskId} 缺少任务 worktree，无法自检`);
      let startRound = 1;
      let pendingReview = null;
      if (resumable) {
        const phase = resumeState.phase;
        const resumedRound = Number.isFinite(Number(resumeState.round))
          ? Number(resumeState.round)
          : rounds.length || 1;
        if (phase === 'finish-work') {
          const finish = await attachSession('finish-work', resumedRound);
          if (!finish || !finish.report) {
            throw new Error('DSH 重启后未能续接自检归档会话，请重试任务自检');
          }
          if (finish.outcome === 'completed') {
            passed = true;
            finishWork = {
              status: 'done',
              message: finish.summary || 'trellis-finish-work 已完成，任务文件已归档。',
            };
          } else {
            finishWork = {
              status: 'failed',
              message: finish.error ?? finish.summary ?? 'trellis-finish-work 未完成',
            };
            passed = false;
            hardError = finishWork.message;
          }
          startRound = maxRounds + 1;
        } else if (phase === 'fix') {
          const fix = await attachSession('fix', resumedRound);
          if (!fix || !fix.report) {
            throw new Error('DSH 重启后未能续接自检修复会话，请重试任务自检');
          }
          if (fix.outcome !== 'completed') {
            const priorFindings = rounds.find((item) => item.round === resumedRound)?.findings ?? [];
            residual = priorFindings.length ? priorFindings : [fix.error ?? 'Agent 未能完成自动修复'];
            startRound = maxRounds + 1;
          } else {
            startRound = resumedRound + 1;
          }
        } else if (phase === 'review') {
          pendingReview = { round: resumedRound };
          startRound = resumedRound;
        }
      }
      for (let round = startRound; round <= maxRounds; round += 1) {
        let review;
        if (pendingReview && pendingReview.round === round) {
          pendingReview = null;
          review = await attachSession('review', round);
          if (!review || !review.report) {
            hardError = 'DSH 重启后未能续接自检评审会话，请重试任务自检';
            residual = residual.length ? residual : [hardError];
            break;
          }
        } else {
          const reviewStartedAt = this._nowIso();
          await this._writeTaskProgress(
            iterationId,
            taskId,
            {
              phase: 'review',
              message: `独立评审 · 第 ${round}/${maxRounds} 轮`,
              round,
              sessionId: null,
              startedAt: reviewStartedAt,
              elapsedMs: 0,
              steps: 0,
              cursor: null,
            },
            { selfCheck: true },
          );
          const reviewPrompt = this.prompts.buildSelfCheckReviewPrompt({
            iteration,
            task,
            prompt: resolved.prompt,
            round,
            maxRounds,
          });
          review = await this.agentDriver.launch({
            agent: iteration.agent,
            cwd: worktree,
            project,
            title: `[${iteration.workItemId}] ${iteration.title} · task-${taskNumber(task)} self-check review`,
            prompt: reviewPrompt,
            onProgress: (info) =>
              this._writeTaskProgress(iterationId, taskId, this._agentProgress(info, { phase: 'review', round }), {
                selfCheck: true,
              }),
            onSession: trackSession,
          });
        }
        const reviewData = review.data ?? {};
        const roundPassed = review.outcome === 'completed' && reviewData.passed === true;
        const findings = Array.isArray(reviewData.findings) ? reviewData.findings.map(String) : [];
        const summary = String(reviewData.summary ?? review.summary ?? '');
        behaviorChanged = behaviorChanged || Boolean(reviewData.behaviorChanged ?? review.behaviorChanged ?? false);
        rounds.push({
          round,
          status: roundPassed ? 'passed' : 'failed',
          summary: summary || (roundPassed ? '自检通过' : '自检不通过'),
          findings: roundPassed ? [] : findings,
          at: this._nowIso(),
        });
        await this._mutateIteration(iterationId, (it) => {
          const current = it.tasks.find((item) => item.taskId === taskId);
          if (current?.selfCheck) current.selfCheck.rounds = clone(rounds);
        });
        if (roundPassed) {
          passed = true;
          residual = [];
          // trellis-finish-work after a passing self-check.
          finishWork = { status: 'running', message: null };
          await this._writeTaskProgress(
            iterationId,
            taskId,
            {
              phase: 'finish-work',
              message: 'trellis-finish-work 归档',
              round,
              sessionId: null,
              startedAt: this._nowIso(),
              elapsedMs: 0,
              steps: 0,
              cursor: null,
            },
            { selfCheck: true },
          );
          const finishPrompt = this.prompts.buildFinishWorkPrompt({ iteration, task });
          const finish = await this.agentDriver.launch({
            agent: iteration.agent,
            cwd: worktree,
            project,
            title: `[${iteration.workItemId}] ${iteration.title} · task-${taskNumber(task)} finish-work`,
            prompt: finishPrompt,
            sessionId: task.execution?.sessionId ?? review.sessionId ?? null,
            onProgress: (info) =>
              this._writeTaskProgress(iterationId, taskId, this._agentProgress(info, { phase: 'finish-work', round }), {
                selfCheck: true,
              }),
            onSession: trackSession,
          });
          if (finish.outcome === 'completed') {
            finishWork = { status: 'done', message: finish.summary || 'trellis-finish-work 已完成，任务文件已归档。' };
          } else {
            finishWork = { status: 'failed', message: finish.error ?? finish.summary ?? 'trellis-finish-work 未完成' };
            passed = false;
            hardError = finishWork.message;
            break;
          }
          break;
        }
        // Not passed: if this was the last allowed round, stop with residuals.
        if (round >= maxRounds) {
          residual = findings.length ? findings : ['达到最大自检轮次仍未通过'];
          break;
        }
        // Ask the agent to fix in the SAME task worktree/session, then re-review.
        await this._writeTaskProgress(
          iterationId,
          taskId,
          {
            phase: 'fix',
            message: `按评审意见修复 · 第 ${round}/${maxRounds} 轮`,
            round,
            sessionId: null,
            startedAt: this._nowIso(),
            elapsedMs: 0,
            steps: 0,
            cursor: null,
          },
          { selfCheck: true },
        );
        const fixPrompt = this.prompts.buildSelfCheckFixPrompt({
          iteration,
          task,
          prompt: resolved.prompt,
          findings,
          round,
        });
        const fix = await this.agentDriver.launch({
          agent: iteration.agent,
          cwd: worktree,
          project,
          title: `[${iteration.workItemId}] ${iteration.title} · task-${taskNumber(task)} self-check fix`,
          prompt: fixPrompt,
          sessionId: task.execution?.sessionId ?? null,
          onProgress: (info) =>
            this._writeTaskProgress(iterationId, taskId, this._agentProgress(info, { phase: 'fix', round }), {
              selfCheck: true,
            }),
          onSession: trackSession,
        });
        if (fix.sessionId && fix.sessionId !== task.execution?.sessionId) {
          await this._mutateIteration(iterationId, (it) => {
            const current = it.tasks.find((item) => item.taskId === taskId);
            if (current?.execution) current.execution.sessionId = fix.sessionId;
          });
        }
        if (fix.outcome !== 'completed') {
          residual = findings.length ? findings : [fix.error ?? 'Agent 未能完成自动修复'];
          break;
        }
      }
    } catch (caught) {
      hardError = sanitizeMessage(caught?.message ?? caught);
      residual = residual.length ? residual : [hardError];
    }

    const finishedAt = this._nowIso();
    const finalStatus = passed ? 'passed' : 'failed';
    const selfCheck = {
      prompt: task.selfCheck?.prompt ?? null,
      source: resolved.source,
      promptSha256: resolved.promptSha256,
      maxRounds,
      status: finalStatus,
      rounds,
      passed,
      residual: passed ? [] : residual,
      behaviorChanged,
      startedAt: task.selfCheck?.startedAt ?? finishedAt,
      finishedAt,
      finishWork: finishWork ?? { status: 'pending', message: hardError ?? null },
    };
    await this._mutateIteration(iterationId, (it) => {
      const current = it.tasks.find((item) => item.taskId === taskId);
      if (!current) return;
      current.selfCheck = selfCheck;
      const stage = it.stages['self-check'] ?? emptyStage('self-check');
      const running = it.tasks.some((item) => item.selfCheck?.status === 'running');
      const failed = it.tasks.filter((item) => item.selfCheck?.status === 'failed');
      it.stages['self-check'] = {
        ...stage,
        key: 'self-check',
        status: running ? 'running' : failed.length > 0 ? 'blocked' : 'passed',
        gate: running ? 'pending' : failed.length > 0 ? 'blocked' : 'passed',
        error: failed.length > 0 ? `${failed.map((item) => item.taskId).join('、')} 自检未通过` : null,
        summary: running
          ? `正在自检：${it.tasks
              .filter((item) => item.selfCheck?.status === 'running')
              .map((item) => item.taskId)
              .join('、')}`
          : failed.length > 0
            ? `${failed.map((item) => item.taskId).join('、')} 自检未通过；结果保留在任务日志与抽屉中。`
            : '全部任务自检通过并完成 trellis-finish-work 归档。',
        finishedAt: running ? null : finishedAt,
      };
      if (failed.length > 0 && !running)
        it.blockedReason = `${failed.map((item) => item.taskId).join('、')} 自检未通过，请查看任务自检进度后重试。`;
    });
    await this._writeTaskLog(project, iteration, task, (task.execution?.reworkCount ?? 0) + 1, {
      status: finalStatus,
      startedAt: selfCheck.startedAt,
      finishedAt,
      evidence: [`自检轮次 ${rounds.length}/${maxRounds}`],
      error: passed ? hardError : (hardError ?? residual.join('；')),
      summary: passed ? '自检通过并归档' : '自检未通过',
      selfCheck: {
        source: selfCheck.source,
        promptSha256: selfCheck.promptSha256,
        maxRounds,
        rounds: selfCheck.rounds,
        passed,
        residual: selfCheck.residual,
        behaviorChanged,
      },
      sessionId: task.execution?.sessionId ?? null,
      branch: task.execution?.branch ?? null,
      worktree,
    });
  }

  async _afterSelfCheckBatch(iterationId) {
    const iteration = this._iteration(iterationId);
    if (!iteration) return;
    const tasks = iteration.tasks;
    const anyRunning = tasks.some((task) => task.selfCheck?.status === 'running');
    if (anyRunning) return;
    const failed = tasks.filter((task) => task.selfCheck?.status !== 'passed');
    const { project } = this._context(iterationId);
    const finishedAt = this._nowIso();
    if (failed.length > 0) {
      await this._mutateIteration(iterationId, (it) => {
        const stage = it.stages['self-check'] ?? emptyStage('self-check');
        it.stages['self-check'] = {
          ...stage,
          status: 'blocked',
          gate: 'blocked',
          finishedAt,
          error: `${failed.map((item) => item.taskId).join('、')} 自检未通过`,
          summary: `${failed.map((item) => item.taskId).join('、')} 自检未通过；可在任务抽屉查看进度并重试。`,
        };
        it.blockedReason = `${failed.map((item) => item.taskId).join('、')} 自检未通过，请查看任务自检进度后重试。`;
        it.jobs = { ...(it.jobs ?? {}), 'self-check': { status: 'failed', finishedAt, error: it.blockedReason } };
      });
      await this._notifyFor(
        iteration,
        'self-check',
        'blocked',
        '自检与合入需要处理',
        `${project.title} / ${iteration.title}：${failed.map((item) => item.taskId).join('、')} 自检未通过`,
        '查看自检进度',
      );
      return;
    }

    // Behavior changed during self-check → go back to acceptance for re-verification.
    const affected = tasks.filter((task) => task.selfCheck?.behaviorChanged);
    if (affected.length > 0) {
      await this._mutateIteration(iterationId, (it) => {
        for (const task of it.tasks) {
          if (affected.some((item) => item.taskId === task.taskId)) {
            task.acceptance = {
              status: 'pending',
              feedback: '自检改变了用户可感知行为，请复验该任务。',
              decidedAt: null,
            };
            task.selfCheck = {
              ...(task.selfCheck ?? {}),
              status: 'not_started',
              passed: false,
              rounds: [],
              residual: [],
              behaviorChanged: false,
            };
          }
        }
        const accept = it.stages.accept ?? emptyStage('accept');
        it.stages.accept = {
          ...accept,
          status: 'waiting',
          gate: 'waiting',
          summary: `${affected.map((item) => item.taskId).join('、')} 行为在自检中发生变化，需要回到验收复验。`,
          error: null,
        };
        const stage = it.stages['self-check'] ?? emptyStage('self-check');
        it.stages['self-check'] = {
          ...stage,
          status: 'waiting',
          gate: 'waiting',
          summary: '自检改变了用户可感知行为，回到验收复验后再继续。',
          finishedAt: null,
        };
        it.stage = 'accept';
        it.blockedReason = `${affected.map((item) => item.taskId).join('、')} 在自检中发生行为变化，请回到验收复验。`;
        it.jobs = { ...(it.jobs ?? {}), 'self-check': { status: 'succeeded', finishedAt } };
      });
      await this._notifyFor(
        iteration,
        'accept',
        'blocked',
        '实现验收需要复验',
        `${project.title} / ${iteration.title}：自检改变了用户可感知行为，请回到验收复验`,
        '去验收',
      );
      return;
    }

    // All tasks passed + archived → merge everything (incl. Trellis files) back into the development branch.
    let error = null;
    let head = null;
    try {
      const branches = tasks.map((task) => task.execution?.branch ?? taskBranch(iteration.storyKey, task));
      const merged = await this._mergeIntoBranch({
        project,
        iteration,
        targetBranch: iteration.developmentBranch,
        branches,
        label: 'self-check',
      });
      head = merged.head;
    } catch (caught) {
      error = sanitizeMessage(caught?.message ?? caught);
    }

    if (error) {
      await this._mutateIteration(iterationId, (it) => {
        it.stages['self-check'] = {
          ...(it.stages['self-check'] ?? emptyStage('self-check')),
          status: 'blocked',
          gate: 'blocked',
          error,
          summary: error,
          finishedAt,
        };
        it.stages.integration = emptyStage('integration', {
          status: 'blocked',
          gate: 'blocked',
          round: 1,
          startedAt: finishedAt,
          finishedAt,
          error,
          summary: error,
        });
        it.blockedReason = error;
        it.jobs = { ...(it.jobs ?? {}), 'self-check': { status: 'failed', finishedAt, error } };
      });
      await this._notifyFor(
        iteration,
        'self-check',
        'blocked',
        '自检与合入需要处理',
        `${project.title} / ${iteration.title}：合回开发主分支失败：${error}`,
        '查看自检与合入',
      );
      return;
    }

    await this._mutateIteration(iterationId, (it) => {
      const stage = it.stages['self-check'] ?? emptyStage('self-check');
      it.stages['self-check'] = {
        ...stage,
        status: 'passed',
        gate: 'passed',
        finishedAt,
        summary: '全部任务自检通过并完成 trellis-finish-work 归档，已合回开发主分支。',
        error: null,
      };
      it.stages.integration = emptyStage('integration', {
        status: 'passed',
        gate: 'passed',
        round: 1,
        startedAt: finishedAt,
        finishedAt,
        summary: '全部任务改动（含 Trellis 任务文件）已合并回开发主分支。',
        evidence: head ? [`开发主分支最新提交 ${head}`] : [],
      });
      it.stages.recovery = emptyStage('recovery', {
        status: 'waiting',
        gate: 'pending',
        round: 0,
        summary: '可选阶段：两个场景二选一，也可直接跳过。',
      });
      it.recovery = {
        status: 'pending',
        action: null,
        mode: it.config.apiMode,
        apiSource: it.config.apiSource,
        apiLocation: it.config.apiLocation ?? null,
        changedFiles: [],
        summary: null,
        error: null,
        updatedAt: finishedAt,
      };
      it.stage = 'recovery';
      it.blockedReason = null;
      it.jobs = { ...(it.jobs ?? {}), 'self-check': { status: 'succeeded', finishedAt } };
    });
    await this._writeStageLog(project, iteration, 'integration', 1, {
      status: 'passed',
      startedAt: finishedAt,
      finishedAt,
      summary: '全部任务改动已合并回开发主分支',
      evidence: head ? [`开发主分支最新提交 ${head}`] : [],
    });
    await this._notifyFor(
      iteration,
      'recovery',
      'done',
      '自检与合入已完成',
      `${project.title} / ${iteration.title}：所有任务已归档并合入开发主分支，下一步 Mock 回收`,
      '查看 Mock 回收',
    );
  }

  /* -------------------------------------------------------------- recovery */

  async recoverySwitchPrefix(iterationId) {
    return this._startRecovery(iterationId, { action: 'prefix', input: null });
  }

  async recoveryConfigureDocs(iterationId, input) {
    return this._startRecovery(iterationId, { action: 'docs', input });
  }

  _startRecovery(iterationId, { action, input }) {
    this._run(`recovery:${iterationId}`, () => this._executeRecovery(iterationId, { action, input }));
    return this._iteration(iterationId);
  }

  async _executeRecovery(iterationId, { action, input, resumeResult = null } = {}) {
    const { iteration, project } = this._context(iterationId);
    const startedAt = this._nowIso();
    const round = (iteration.stages.recovery?.round ?? 0) + 1;
    await this._mutateIteration(iterationId, (it) => {
      it.stage = 'recovery';
      it.stages.recovery = {
        ...(it.stages.recovery ?? emptyStage('recovery')),
        key: 'recovery',
        status: 'running',
        gate: 'pending',
        round,
        startedAt,
        finishedAt: null,
        error: null,
        summary: action === 'prefix' ? '正在把 Mock 前缀切换为真实前缀…' : '正在按真实 API 文档重跑并更新项目代码…',
        files: it.stages.recovery?.files ?? [],
        progress: {
          message: action === 'prefix' ? '切换 Mock 前缀为真实前缀' : '按真实 API 文档重跑并更新代码',
          startedAt,
          updatedAt: startedAt,
        },
      };
      it.recovery = {
        ...(it.recovery ?? {}),
        status: 'running',
        action,
        lastInput: action === 'docs' ? input : null,
        error: null,
        updatedAt: startedAt,
      };
      it.jobs = { ...(it.jobs ?? {}), recovery: { status: 'running', startedAt } };
    });
    let error = null;
    let summary = '';
    let changedFiles = [];
    let evidence = [];
    let worktree = iteration.stages.recovery?.worktree ?? null;
    let branch = iteration.stages.recovery?.branch ?? null;
    let sessionId = iteration.stages.recovery?.sessionId ?? null;
    try {
      const ensured = await this.git.ensureStageWorktree({
        project,
        iteration,
        stageKey: 'recovery',
        baseBranch: iteration.developmentBranch,
      });
      worktree = ensured.worktree;
      branch = ensured.branch;
      const prompt =
        action === 'prefix'
          ? this.prompts.buildRecoveryPrefixPrompt({ iteration, project })
          : this.prompts.buildRecoveryDocsPrompt({ iteration, project, input });
      const result =
        resumeResult ??
        (await this.agentDriver.launch({
          agent: iteration.agent,
          cwd: worktree,
          project,
          title: `[${iteration.workItemId}] ${iteration.title} · recovery`,
          prompt,
          sessionId,
          reworkCount: Math.max(0, round - 1),
          onProgress: (info) => this._writeStageProgress(iterationId, 'recovery', this._agentProgress(info)),
          onSession: async (id) => {
            await this._mutateIteration(iterationId, (it) => {
              if (it.stages.recovery) it.stages.recovery.sessionId = id;
            }).catch(() => undefined);
          },
        }));
      sessionId = result.sessionId ?? sessionId;
      evidence = result.evidence ?? [];
      if (result.outcome !== 'completed') {
        throw new StoryPilotError('recovery_failed', result.error ?? result.summary ?? 'Mock 回收未能完成');
      }
      const changed =
        (await this.git.changedFiles(worktree, iteration.developmentBranch, 'HEAD').catch(() => [])) ?? [];
      if (changed.length === 0) {
        const status = await this.git.status(worktree).catch(() => null);
        if (!status?.dirty) throw new StoryPilotError('recovery_no_evidence', 'Mock 回收未产生可核对的代码改动');
      }
      changedFiles = changed.map((item) => ({
        path: item.path ?? String(item),
        change: String(item.status ?? 'M').startsWith('A')
          ? 'added'
          : String(item.status ?? 'M').startsWith('D')
            ? 'deleted'
            : 'modified',
        summary: '按 Mock 回收结果修改',
        content: null,
      }));
      // Merge the recovery branch back into the development branch.
      const merged = await this._mergeIntoBranch({
        project,
        iteration,
        targetBranch: iteration.developmentBranch,
        branches: [branch],
        label: 'recovery',
      });
      evidence = [...evidence, `开发主分支最新提交 ${merged.head}`];
      summary =
        result.summary ||
        (action === 'prefix'
          ? `接口前缀已从 ${iteration.config.mockPrefix} 切换为 ${iteration.config.realPrefix}。`
          : '已按真实 API 文档重跑 API 实现，并同步更新类型、统一函数与调用点。');
    } catch (caught) {
      error = sanitizeMessage(caught?.message ?? caught);
    }
    const finishedAt = this._nowIso();
    if (error) {
      await this._mutateIteration(iterationId, (it) => {
        const stage = it.stages.recovery ?? emptyStage('recovery');
        it.stages.recovery = {
          ...stage,
          key: 'recovery',
          status: 'blocked',
          gate: 'blocked',
          round,
          startedAt,
          finishedAt,
          worktree,
          branch,
          sessionId,
          error,
          summary: error,
          progress: null,
        };
        it.recovery = { ...(it.recovery ?? {}), status: 'pending', action, error, updatedAt: finishedAt };
        it.blockedReason = error;
        it.jobs = { ...(it.jobs ?? {}), recovery: { status: 'failed', startedAt, finishedAt, error } };
      });
      await this._notifyFor(
        iteration,
        'recovery',
        'blocked',
        'Mock 回收需要处理',
        `${project.title} / ${iteration.title}：${error}`,
        '查看 Mock 回收',
      );
      return;
    }
    await this._mutateIteration(iterationId, (it) => {
      const stage = it.stages.recovery ?? emptyStage('recovery');
      it.stages.recovery = {
        ...stage,
        key: 'recovery',
        status: 'waiting',
        gate: 'waiting',
        round,
        startedAt,
        finishedAt,
        worktree,
        branch,
        sessionId,
        error: null,
        summary,
        files: changedFiles,
        evidence,
        progress: null,
      };
      it.recovery = {
        ...(it.recovery ?? {}),
        status: 'done',
        action,
        mode: action === 'prefix' ? 'real' : it.config.apiMode,
        apiSource: action === 'docs' ? (input?.apiSource ?? it.config.apiSource) : it.config.apiSource,
        apiLocation:
          action === 'docs' ? (input?.apiLocation ?? it.config.apiLocation ?? null) : (it.config.apiLocation ?? null),
        apiLink: action === 'docs' ? (input?.apiLink ?? null) : null,
        changedFiles,
        summary,
        error: null,
        updatedAt: finishedAt,
      };
      it.blockedReason = null;
      it.jobs = { ...(it.jobs ?? {}), recovery: { status: 'succeeded', startedAt, finishedAt } };
    });
    await this._writeStageLog(project, iteration, 'recovery', round, {
      status: 'waiting',
      startedAt,
      finishedAt,
      evidence,
      summary,
      sessionId,
      branch,
      worktree,
    });
    await this._notifyFor(
      iteration,
      'recovery',
      'waiting',
      'Mock 回收已完成',
      `${project.title} / ${iteration.title}：${action === 'prefix' ? '接口切换' : '文档重跑与代码修改'}已完成，等待你确认差异`,
      '查看差异',
    );
  }

  /* -------------------------------------------------------------- submit */

  async createMr(iterationId) {
    const { iteration } = this._context(iterationId);
    if (iteration.stage !== 'submit') throw new StoryPilotError('stage_unavailable', '当前还不能创建 MR / PR');
    const submitStatus = iteration.stages.submit?.status;
    if (submitStatus !== 'waiting' && iteration.submit?.status !== 'failed') {
      throw new StoryPilotError('stage_unavailable', '当前还不能创建 MR / PR');
    }
    if (iteration.submit?.mr || iteration.submit?.status === 'creating') return iteration;
    await this._mutateIteration(iterationId, (it) => {
      it.submit = { ...(it.submit ?? {}), status: 'creating', error: null, updatedAt: this._nowIso() };
      it.jobs = { ...(it.jobs ?? {}), submit: { status: 'running', startedAt: this._nowIso() } };
    });
    await this._run(`submit:${iterationId}`, () => this._executeSubmit(iterationId));
    return this._iteration(iterationId);
  }

  async _executeSubmit(iterationId) {
    const { iteration, project } = this._context(iterationId);
    const startedAt = this._nowIso();
    const checks = { clean: true, push: true, api: true, target: true };
    let error = null;
    let mr = null;
    try {
      const target = await this.getReviewClient(iteration.projectId);
      if (!target || !target.client) {
        throw new StoryPilotError(
          'platform_unsupported',
          project.platform === 'unsupported'
            ? '远端平台不受支持，不能自动创建 MR / PR'
            : '所选平台的连接器尚未配置，无法创建 MR / PR',
        );
      }
      const status = await this.git.status(project.path).catch(() => ({ dirty: false }));
      checks.clean = !status?.dirty;
      if (!checks.clean)
        throw new StoryPilotError('worktree_dirty', '开发主分支工作区有未提交改动，请先处理后再创建 MR / PR');
      try {
        await this.git.push({ project, worktree: project.path, branch: iteration.developmentBranch });
      } catch (pushError) {
        checks.push = false;
        throw new StoryPilotError(
          'push_failed',
          `推送开发主分支失败（远端分叉或权限不足）：${sanitizeMessage(pushError?.message ?? pushError)}`,
        );
      }
      const title = this.prompts.buildMrTitle({ iteration });
      const description = this.prompts.buildMrDescription({ iteration, project });
      if (target.platform === 'yunxiao') {
        const created = await target.client.createChangeRequest({
          orgId: target.orgId ?? project.org,
          repo: target.repo ?? project.repo,
          repoName: target.repoName ?? project.repo,
          title,
          description,
          sourceBranch: iteration.developmentBranch,
          targetBranch: iteration.targetBranch,
        });
        mr = {
          platform: 'yunxiao',
          id: String(created.id),
          number: created.number ? Number(created.number) || null : null,
          url: String(created.url ?? ''),
          title,
          sourceBranch: iteration.developmentBranch,
          targetBranch: iteration.targetBranch,
          createdAt: this._nowIso(),
        };
      } else {
        let existing = null;
        if (typeof target.client.findOpenPull === 'function') {
          existing = await target.client.findOpenPull({
            owner: target.owner ?? project.org ?? '',
            repo: target.repoName ?? project.repo ?? '',
            head: iteration.developmentBranch,
            base: iteration.targetBranch,
          });
        }
        const created =
          existing ??
          (await target.client.createPullRequest({
            owner: target.owner ?? project.org ?? '',
            repo: target.repoName ?? project.repo ?? '',
            title,
            head: iteration.developmentBranch,
            base: iteration.targetBranch,
            body: description,
          }));
        mr = {
          platform: 'github',
          id: String(created.id ?? created.number ?? ''),
          number: created.number ? Number(created.number) || null : null,
          url: String(created.url ?? ''),
          title,
          sourceBranch: iteration.developmentBranch,
          targetBranch: iteration.targetBranch,
          createdAt: this._nowIso(),
        };
      }
      checks.api = true;
      checks.target = true;
      void target;
    } catch (caught) {
      error = sanitizeMessage(caught?.message ?? caught);
    }
    const finishedAt = this._nowIso();

    if (error) {
      await this._mutateIteration(iterationId, (it) => {
        it.submit = { ...(it.submit ?? {}), status: 'failed', checks, error, updatedAt: finishedAt };
        it.stages.submit = {
          ...(it.stages.submit ?? emptyStage('submit')),
          key: 'submit',
          status: 'blocked',
          gate: 'blocked',
          round: (it.stages.submit?.round ?? 0) + 1,
          startedAt,
          finishedAt,
          error,
          summary: error,
        };
        it.blockedReason = error;
        it.jobs = { ...(it.jobs ?? {}), submit: { status: 'failed', startedAt, finishedAt, error } };
      });
      await this._writeStageLog(project, iteration, 'submit', (iteration.stages.submit?.round ?? 0) + 1, {
        status: 'failed',
        startedAt,
        finishedAt,
        error,
        summary: error,
        evidence: [],
      });
      await this._notifyFor(
        iteration,
        'submit',
        'failed',
        '提测失败',
        `${project.title} / ${iteration.title}：${error}`,
        '查看完成提测',
      );
      return;
    }
    await this._mutateIteration(iterationId, (it) => {
      it.submit = { status: 'created', mr, checks, error: null, updatedAt: finishedAt };
      it.stages.submit = {
        ...(it.stages.submit ?? emptyStage('submit')),
        key: 'submit',
        status: 'passed',
        gate: 'passed',
        round: (it.stages.submit?.round ?? 0) + 1,
        startedAt,
        finishedAt,
        error: null,
        summary: `${mr.platform === 'github' ? 'PR' : 'MR'} #${mr.number ?? mr.id} 已创建。`,
        evidence: [`${mr.platform} ${mr.url}`],
      };
      it.status = 'completed';
      it.finishedAt = finishedAt;
      it.blockedReason = null;
      it.jobs = { ...(it.jobs ?? {}), submit: { status: 'succeeded', startedAt, finishedAt } };
    });
    await this._writeStageLog(project, iteration, 'submit', (iteration.stages.submit?.round ?? 0) + 1, {
      status: 'passed',
      startedAt,
      finishedAt,
      summary: `${mr.platform} ${mr.url}`,
      evidence: [`${mr.platform} ${mr.url}`],
    });
    if (this.logStore && typeof this.logStore.writeExternal === 'function') {
      try {
        const latest = this._iteration(iterationId);
        const dir = this._logDir(latest);
        await this.logStore.writeExternal(project.path, dir, {
          schemaVersion: 1,
          storyId: latest.workItemId,
          iterationId: latest.id,
          feishu: latest.tasks.map((task) => ({
            taskId: task.taskId,
            feishuTaskId: task.execution?.feishuTaskId ?? null,
            status: task.execution?.feishuTaskStatus ?? null,
          })),
          mr: latest.submit?.mr ?? null,
        });
      } catch (caught) {
        this.logger?.warn?.(
          `[feishu-story-pilot] external receipt log failed: ${sanitizeMessage(caught?.message ?? caught)}`,
        );
      }
    }
    await this._notifyFor(
      iteration,
      'submit',
      'submitted',
      '已提测',
      `${project.title} / ${iteration.title}：${mr.platform === 'github' ? 'PR' : 'MR'} #${mr.number ?? mr.id} 已创建 → ${mr.targetBranch}`,
      '打开 MR',
    );
  }

  /* -------------------------------------------------------------- feishu task sync */

  async syncFeishuTasks(iterationId) {
    await this._syncFeishuTasksInternal(iterationId);
    return this._iteration(iterationId);
  }

  async _syncFeishuTasksInternal(iterationId) {
    const { iteration, project } = this._context(iterationId);
    if (this.syncingFeishu.has(iterationId)) return null;
    this.syncingFeishu.add(iterationId);
    try {
      const feishu = await this.getFeishuProject(iteration.projectId);
      let warning = null;
      for (const task of iteration.tasks) {
        const execution = task.execution ?? {};
        if (execution.feishuTaskId && execution.feishuTaskStatus === 'synced') continue;
        try {
          if (!feishu || typeof feishu.createDevTask !== 'function') {
            throw new StoryPilotError(
              'feishu_unavailable',
              '尚未绑定飞书项目空间 / 连接器未配置，无法创建开发联调任务',
            );
          }
          const created = await feishu.createDevTask({
            projectKey: project.binding?.projectKey ?? iteration.config.projectKey ?? '',
            devNodeId: project.binding?.devNodeId ?? iteration.config.devNodeId ?? '',
            storyId: iteration.workItemId,
            storyUrl: iteration.url,
            title: task.title,
            estimateHours: task.estimateHours,
            verificationPoints: task.verificationPoints,
            idempotencyKey: `${iteration.id}:${task.taskId}`,
          });
          if (!created?.ok) throw new Error(created?.message ?? '飞书任务创建失败');
          await this._mutateIteration(iterationId, (it) => {
            const current = it.tasks.find((item) => item.taskId === task.taskId);
            if (!current) return;
            current.execution = {
              ...(current.execution ?? {}),
              feishuTaskId: String(created.id ?? ''),
              feishuTaskStatus: 'synced',
              feishuTaskError: null,
            };
          });
        } catch (caught) {
          const message = sanitizeMessage(caught?.message ?? caught);
          warning = warning ?? message;
          await this._mutateIteration(iterationId, (it) => {
            const current = it.tasks.find((item) => item.taskId === task.taskId);
            if (!current) return;
            current.execution = { ...(current.execution ?? {}), feishuTaskStatus: 'failed', feishuTaskError: message };
          });
        }
      }
      return warning;
    } finally {
      this.syncingFeishu.delete(iterationId);
    }
  }
}

/** Count a reused session: the new id equals the previous id and is non-empty. */
function result0Reused(nextSessionId, previousSessionId) {
  return Boolean(nextSessionId && previousSessionId && nextSessionId === previousSessionId);
}

export { normalizeTaskDraft, taskBranch, taskWorktreeName, taskNumber };
