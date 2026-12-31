/**
 * Code Agent driver.
 *
 * - `dsh`: drives DSH `sessionController` (create / prompt / wait / cancel) and reads the
 *   structured result from the `story_pilot_report` tool store (or `.story-pilot/result.json`).
 * - `claude` / `codex`: runs the configured CLI in the worktree, with the same prompt and the
 *   `.story-pilot/result.json` fallback.
 *
 * Every dependency is injectable so tests can script exact outcomes without spawning anything.
 * A missing Agent throws AgentUnavailableError; the runner turns that into a blocked stage with a
 * clear message instead of crashing.
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomRequestId } from './util/ids.js';
import { sanitizeMessage } from './errors.js';

/**
 * Promise wrapper around `execFile` that also supports piping a prompt through stdin.
 * (The promisified version has no handle on the child process, so it cannot write stdin.)
 */
function defaultExecFile(file, args, options = {}) {
  return new Promise((resolve, reject) => {
    const { input, ...execOptions } = options ?? {};
    const child = execFile(
      file,
      args,
      { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, ...execOptions },
      (error, stdout, stderr) => {
        if (error) {
          error.stdout = stdout;
          error.stderr = stderr;
          reject(error);
          return;
        }
        resolve({ stdout, stderr });
      },
    );
    if (child?.stdin) {
      child.stdin.on('error', () => {});
      if (input !== undefined && input !== null) child.stdin.end(String(input));
    }
  });
}

/** True when the command could not be started at all (missing binary / Windows shim without a shell). */
function isSpawnResolutionError(error) {
  return error?.code === 'ENOENT' || error?.code === 'EINVAL' || error?.code === 'ENOTDIR';
}

/** Quote one argument for a `cmd.exe /c` command line (best effort; prompts go through stdin). */
function quoteCmdArg(value) {
  const text = String(value ?? '');
  if (text === '') return '""';
  if (!/[\s"&|<>^()%!]/.test(text)) return text;
  return `"${text.replace(/"/g, '""')}"`;
}

/** Build the single command-line string that `cmd.exe /d /s /c` expects. */
function cmdCommandLine(command, args) {
  return [command, ...args].map(quoteCmdArg).join(' ');
}

export class AgentUnavailableError extends Error {
  constructor(message = '所选 Code Agent 不可用，无法启动会话') {
    super(message);
    this.name = 'AgentUnavailableError';
    this.code = 'agent_unavailable';
  }
}

function abortError() {
  const error = new Error('The operation was aborted');
  error.name = 'AbortError';
  return error;
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener?.('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    signal?.addEventListener?.('abort', onAbort, { once: true });
  });
}

function extractSessionId(value) {
  return String(value?.sessionId ?? value?.session_id ?? value?.value?.sessionId ?? value?.id ?? '').trim();
}

export const RESULT_DIR = '.story-pilot';
export const RESULT_FILE = 'result.json';
/** Reuse a task's session for rework; fork it once the task has been reworked more than this many times. */
export const SESSION_FORK_AFTER_REWORKS = 10;

/** Path where a CLI agent (or a tools-less DSH session) writes its structured result. */
export function resultFilePath(cwd) {
  return path.join(cwd, RESULT_DIR, RESULT_FILE);
}

/** Read `.story-pilot/result.json` from a worktree/cwd; returns null when missing or invalid. */
export async function readResultFile(cwd, fsImpl = fs) {
  try {
    const text = await fsImpl.readFile(resultFilePath(cwd), 'utf8');
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function normalizeOutcome(raw) {
  const status = String(raw?.status ?? '').trim();
  if (status === 'completed' || status === 'blocked' || status === 'failed') return status;
  return 'failed';
}

function reportToResult(sessionId, report, base = {}) {
  if (!report || typeof report !== 'object') {
    return {
      sessionId,
      outcome: 'failed',
      summary: '',
      data: null,
      evidence: [],
      changedFiles: [],
      openQuestions: [],
      behaviorChanged: false,
      affectedTaskIds: [],
      error: 'Agent 未回传结构化结果（未调用 story_pilot_report，也没有写出 .story-pilot/result.json）',
      sessionReused: base.sessionReused ?? false,
      sessionForked: base.sessionForked ?? false,
      forkedFrom: base.forkedFrom ?? null,
      sessionCreated: base.sessionCreated ?? false,
      fallbackReason: base.fallbackReason ?? null,
      report: null,
    };
  }
  const outcome = normalizeOutcome(report);
  return {
    sessionId,
    outcome,
    summary: typeof report.summary === 'string' ? report.summary : '',
    data: report.data && typeof report.data === 'object' ? report.data : null,
    evidence: Array.isArray(report.evidence) ? report.evidence.map(String) : [],
    changedFiles: Array.isArray(report.changedFiles ?? report.changed_files)
      ? (report.changedFiles ?? report.changed_files).map(String)
      : [],
    openQuestions: Array.isArray(report.openQuestions ?? report.open_questions)
      ? (report.openQuestions ?? report.open_questions)
      : [],
    behaviorChanged: Boolean(report.behaviorChanged ?? report.behavior_changed),
    affectedTaskIds: Array.isArray(report.affectedTaskIds ?? report.affected_task_ids)
      ? (report.affectedTaskIds ?? report.affected_task_ids).map(String)
      : [],
    error: outcome === 'failed' ? String(report.reason ?? report.summary ?? 'Agent 报告失败') : null,
    sessionReused: base.sessionReused ?? false,
    sessionForked: base.sessionForked ?? false,
    forkedFrom: base.forkedFrom ?? null,
    sessionCreated: base.sessionCreated ?? false,
    fallbackReason: base.fallbackReason ?? null,
    report,
  };
}

export class AgentDriver {
  constructor({
    getSessionController,
    getWorkspaceRegistry,
    getWorkingDirectory,
    reportStore = null,
    execFileImpl = defaultExecFile,
    commands = {},
    timeZone = 'Asia/Shanghai',
    waitTimeoutMs = 60_000,
    progressIntervalMs = 4_000,
    maxInputRounds = 5,
    inputRetryDelayMs = 2_000,
    forkAfterReworks = SESSION_FORK_AFTER_REWORKS,
    timeoutMs = 30 * 60_000,
    resultFileReader = readResultFile,
    logger = null,
    platform = process.platform,
  } = {}) {
    this.getSessionController = getSessionController ?? (() => undefined);
    this.getWorkspaceRegistry = getWorkspaceRegistry ?? (() => undefined);
    this.getWorkingDirectory = getWorkingDirectory ?? (() => undefined);
    this.reportStore = reportStore;
    this.exec = execFileImpl;
    this.commands = commands ?? {};
    this.timeZone = timeZone;
    this.waitTimeoutMs = waitTimeoutMs;
    this.progressIntervalMs = progressIntervalMs;
    this.maxInputRounds = maxInputRounds;
    this.inputRetryDelayMs = inputRetryDelayMs;
    this.forkAfterReworks = forkAfterReworks;
    this.timeoutMs = timeoutMs;
    this.resultFileReader = resultFileReader;
    this.logger = logger;
    this.platform = platform;
  }

  _controller() {
    let controller;
    try {
      controller = this.getSessionController();
    } catch {
      controller = undefined;
    }
    if (!controller || typeof controller.create !== 'function' || typeof controller.prompt !== 'function') {
      throw new AgentUnavailableError('DSH sessionController 服务不可用，无法启动 DSH 会话');
    }
    return controller;
  }

  async _service(getter) {
    try {
      return getter?.();
    } catch {
      return undefined;
    }
  }

  async _resolveAgent(controller, sessionId) {
    if (!sessionId || typeof controller.resolveAgent !== 'function') return null;
    try {
      const resolved = await controller.resolveAgent(sessionId);
      return resolved?.agent ?? null;
    } catch {
      return null;
    }
  }

  async _bindWorkingDirectory(agent, cwd, signal) {
    const workingDirectory = await this._service(this.getWorkingDirectory);
    if (!workingDirectory || typeof workingDirectory.set !== 'function') return true;
    try {
      await workingDirectory.set(agent, cwd, signal);
      return true;
    } catch {
      if (signal?.aborted) throw abortError();
      return false;
    }
  }

  /**
   * Resolve (or create) the DSH Workspace that owns the project directory.
   *
   * DSH groups conversations by workspace ownership, and `workspace.attachSession` only accepts
   * a session whose immutable header `cwd` matches the workspace path. Worktree sessions therefore
   * cannot be created with `cwd=worktree` and attached afterwards: create them in the project
   * workspace (header `cwd` = project root), then move only the working-directory projection to
   * the worktree. That keeps the conversation under the project while the agent works in the
   * assigned worktree.
   */
  async _projectWorkspace(project, registry = null) {
    const projectPath = typeof project === 'string' ? project : project?.path;
    if (!projectPath) return null;
    const workspaceRegistry = registry ?? (await this._service(this.getWorkspaceRegistry));
    if (
      !workspaceRegistry ||
      typeof workspaceRegistry.resolveByPath !== 'function' ||
      typeof workspaceRegistry.create !== 'function'
    ) {
      return null;
    }
    try {
      const existing = await workspaceRegistry.resolveByPath(projectPath);
      if (existing?.id) return existing;
      const created = await workspaceRegistry.create(
        projectPath,
        typeof project === 'object' && project?.title ? project.title : undefined,
      );
      return created?.id ? created : null;
    } catch {
      return null;
    }
  }

  /**
   * Keep reused sessions in the project workspace. A session already owned by another workspace
   * is never reused; an older ungrouped session is attached only when its immutable header path
   * still matches the project (which is true for old clarify sessions but not worktree sessions).
   */
  async _sessionInWorkspace({ registry, workspace, sessionId }) {
    if (!workspace?.id || !registry || typeof registry.resolveBySession !== 'function') return true;
    let owner;
    try {
      owner = await registry.resolveBySession(sessionId);
    } catch {
      return true;
    }
    if (owner?.id === workspace.id) return true;
    if (owner?.id) return false;
    if (typeof workspace.attachSession !== 'function') return true;
    try {
      await workspace.attachSession(sessionId);
      return true;
    } catch {
      return false;
    }
  }

  /** Create a session inside the project workspace, falling back to the legacy cwd session. */
  async _createSession({ controller, cwd, workspace, signal }) {
    const workingDirectory = await this._service(this.getWorkingDirectory);
    const canBindWorkspace =
      Boolean(workspace?.id) &&
      typeof controller.resolveAgent === 'function' &&
      Boolean(workingDirectory) &&
      typeof workingDirectory.set === 'function';
    let created;
    if (canBindWorkspace) {
      try {
        created = await controller.create({ workspaceId: workspace.id });
        const boundId = extractSessionId(created);
        if (!boundId) throw new Error('DSH sessionController.create 未返回 sessionId');
        const resolved = await controller.resolveAgent(boundId);
        const agent = resolved?.agent;
        if (!agent) throw new Error('DSH 无法解析刚创建的会话 Agent');
        await workingDirectory.set(agent, cwd, signal);
      } catch {
        if (signal?.aborted) throw abortError();
        // Never run the prompt in the project root: cancel the half-bound session and fall back
        // to a plain cwd session (legacy DSH deployments without workspace services).
        try {
          const failedId = extractSessionId(created);
          if (failedId && typeof controller.cancel === 'function') await controller.cancel({ sessionId: failedId });
        } catch {
          /* best effort */
        }
        created = undefined;
      }
    }
    if (!created) {
      try {
        created = await controller.create({ cwd });
      } catch (error) {
        throw new Error(
          `创建 DSH 会话失败：${sanitizeMessage(error instanceof Error ? error.message : String(error))}`,
          { cause: error },
        );
      }
      // Some deployments ignore `cwd` on create and only accept a working directory projection.
      // Skip this retry after a workspace bind attempt failed: it already proved projection fails.
      if (
        !canBindWorkspace &&
        workingDirectory &&
        typeof workingDirectory.set === 'function' &&
        typeof controller.resolveAgent === 'function'
      ) {
        try {
          const resolved = await controller.resolveAgent(extractSessionId(created));
          if (resolved?.agent) await workingDirectory.set(resolved.agent, cwd, signal);
        } catch {
          /* create({cwd}) already positioned the session; projection is best effort */
        }
      }
    }
    const sessionId = extractSessionId(created);
    if (!sessionId) throw new Error('DSH sessionController.create 未返回 sessionId');
    return { sessionId, sessionCreated: true };
  }

  async _rename(controller, sessionId, title) {
    if (!title || typeof controller.rename !== 'function') return false;
    try {
      await controller.rename({ sessionId, title });
      return true;
    } catch (error) {
      this.logger?.warn?.(
        `feishu-story-pilot: 会话标题设置失败（不影响执行）：${sanitizeMessage(error?.message ?? error)}`,
      );
      return false;
    }
  }

  /**
   * Reuse the prior session when it still resolves, belongs to the project workspace and can be
   * bound to the current directory; otherwise create a fresh session. Returns
   * `{sessionId, sessionReused, sessionForked, forkedFrom, sessionCreated, fallbackReason}`.
   */
  async _resolveOrCreateSession({ controller, priorSessionId, cwd, signal, project = null, reworkCount = 0 }) {
    const workspaceRegistry = await this._service(this.getWorkspaceRegistry);
    const workspace = project ? await this._projectWorkspace(project, workspaceRegistry) : null;
    let fallbackReason = null;

    if (priorSessionId) {
      if (reworkCount > this.forkAfterReworks && typeof controller.fork === 'function') {
        try {
          const forked = await controller.fork({ sessionId: priorSessionId });
          const forkedId = extractSessionId(forked);
          if (forkedId) {
            const agent = await this._resolveAgent(controller, forkedId);
            const inWorkspace =
              Boolean(agent) &&
              (await this._sessionInWorkspace({ registry: workspaceRegistry, workspace, sessionId: forkedId }));
            if (agent && inWorkspace && (await this._bindWorkingDirectory(agent, cwd, signal))) {
              return {
                sessionId: forkedId,
                sessionReused: false,
                sessionForked: true,
                forkedFrom: priorSessionId,
                sessionCreated: false,
                fallbackReason: null,
              };
            }
            // A fork without a bound agent must not receive the prompt in the wrong directory.
            try {
              if (typeof controller.cancel === 'function') await controller.cancel({ sessionId: forkedId });
            } catch {
              /* best effort */
            }
          }
        } catch (error) {
          if (signal?.aborted) throw abortError();
          try {
            this.logger?.warn?.(
              `feishu-story-pilot: 返工会话分叉失败，回退复用原会话：${sanitizeMessage(error?.message ?? error)}`,
            );
          } catch {
            /* logging is best effort */
          }
        }
      }
      const agent = await this._resolveAgent(controller, priorSessionId);
      if (agent) {
        const inWorkspace = await this._sessionInWorkspace({
          registry: workspaceRegistry,
          workspace,
          sessionId: priorSessionId,
        });
        if (!inWorkspace) {
          fallbackReason = '原会话不在项目工作区，已新建会话并完整重灌上下文';
        } else if (await this._bindWorkingDirectory(agent, cwd, signal)) {
          return {
            sessionId: priorSessionId,
            sessionReused: true,
            sessionForked: false,
            forkedFrom: null,
            sessionCreated: false,
            fallbackReason: null,
          };
        }
      }
      if (!fallbackReason) fallbackReason = '原会话不可恢复，已新建会话并完整重灌上下文';
    }
    const created = await this._createSession({ controller, cwd, workspace, signal });
    return {
      ...created,
      sessionReused: false,
      sessionForked: false,
      forkedFrom: null,
      fallbackReason,
    };
  }

  async _launchDsh({ cwd, project, title, prompt, sessionId: prior, reworkCount, signal, onSession, onProgress }) {
    const controller = this._controller();
    const controllerSignal = signal ?? new AbortController().signal;
    const resolved = await this._resolveOrCreateSession({
      controller,
      priorSessionId: prior,
      cwd,
      project,
      reworkCount,
      signal: controllerSignal,
    });
    const resolvedSessionId = resolved.sessionId;
    await this._rename(controller, resolvedSessionId, title);
    try {
      this.reportStore?.take?.(resolvedSessionId);
    } catch {
      /* ignore stale report cleanup failures */
    }
    if (typeof onSession === 'function') {
      try {
        await onSession(resolvedSessionId);
      } catch {
        /* progress callback errors must not break the session */
      }
    }
    try {
      await controller.prompt(
        {
          requestId: randomRequestId(),
          sessionId: resolvedSessionId,
          mode: 'queue',
          content: [{ type: 'text', text: String(prompt ?? '') }],
          clientTimeZone: this.timeZone,
        },
        controllerSignal,
      );
    } catch (error) {
      if (controllerSignal.aborted) throw abortError();
      throw new Error(
        `提交阶段提示词失败：${sanitizeMessage(error instanceof Error ? error.message : String(error))}`,
        {
          cause: error,
        },
      );
    }
    let inputRounds = 0;
    const startedAt = Date.now();
    let assistantSteps = 0;
    let lastAssistantSeq = -1;
    // A short wait window while someone is watching lets the UI show live step/elapsed progress.
    const waitTimeoutMs =
      typeof onProgress === 'function' ? Math.min(this.waitTimeoutMs, this.progressIntervalMs) : this.waitTimeoutMs;
    for (;;) {
      if (controllerSignal.aborted) throw abortError();
      let result;
      try {
        result = await controller.wait(
          { sessionId: resolvedSessionId, timeoutMs: waitTimeoutMs, maxMessages: 30 },
          controllerSignal,
        );
      } catch (error) {
        if (controllerSignal.aborted) throw abortError();
        throw new Error(
          `等待阶段会话结束失败：${sanitizeMessage(error instanceof Error ? error.message : String(error))}`,
          {
            cause: error,
          },
        );
      }
      const reason = result?.reason ?? 'idle';
      if (typeof onProgress === 'function') {
        const state = result?.state ?? null;
        const records = Array.isArray(result?.output?.records) ? result.output.records : [];
        let newestSeq = lastAssistantSeq;
        for (const record of records) {
          const seq = Number(record?.event?.seq ?? record?.seq);
          if (Number.isFinite(seq) && seq > lastAssistantSeq) {
            assistantSteps += 1;
            if (seq > newestSeq) newestSeq = seq;
          }
        }
        if (newestSeq > lastAssistantSeq) lastAssistantSeq = newestSeq;
        try {
          await onProgress({
            reason,
            state,
            cursor: Number.isFinite(state?.cursor) ? state.cursor : null,
            steps: assistantSteps,
            elapsedMs: Math.max(0, Date.now() - startedAt),
          });
        } catch {
          /* ignore */
        }
      }
      if (reason === 'timeout') continue;
      if (reason === 'idle') break;
      if (reason === 'input-required') {
        inputRounds += 1;
        if (inputRounds > this.maxInputRounds) {
          const stored = this.reportStore?.take?.(resolvedSessionId) ?? (await this.resultFileReader(cwd));
          const mapped = reportToResult(resolvedSessionId, stored, resolved);
          return {
            ...mapped,
            outcome: 'blocked',
            error: '阶段会话在等待人工输入，已安全结束本次等待（未自动拒绝）；请补充信息后重试',
          };
        }
        await sleep(this.inputRetryDelayMs, controllerSignal);
        continue;
      }
      break;
    }
    const report = this.reportStore?.take?.(resolvedSessionId) ?? (await this.resultFileReader(cwd));
    return reportToResult(resolvedSessionId, report, resolved);
  }

  async _launchCli({ agent, cwd, prompt, sessionId: prior, signal, onSession }) {
    const template =
      this.commands?.[agent] ?? (agent === 'claude' ? { command: 'claude', args: ['-p', '{prompt}'] } : null);
    if (agent !== 'claude' && agent !== 'codex') throw new AgentUnavailableError(`不支持的 Agent：${agent}`);
    if (!template || !template.command) throw new AgentUnavailableError(`未配置 ${agent} CLI 命令，无法启动会话`);
    const sessionId = prior || `cli-${agent}-${randomRequestId()}`;
    try {
      await fs.rm(resultFilePath(cwd), { force: true });
    } catch {
      /* result cleanup is best effort */
    }
    if (typeof onSession === 'function') {
      try {
        await onSession(sessionId);
      } catch {
        /* ignore */
      }
    }
    const rawArgs = template.args ?? [];
    const promptArgIndex = rawArgs.findIndex((arg) => String(arg) === '{prompt}');
    let args;
    let promptInput;
    if (agent === 'codex' && promptArgIndex >= 0) {
      // Codex CLI reads the prompt from stdin when the positional prompt is `-`. Keeping the
      // prompt out of argv avoids Windows cmd.exe quoting/metacharacter problems for .cmd shims.
      promptInput = String(prompt ?? '');
      args = rawArgs.map((arg, index) => (index === promptArgIndex ? '-' : String(arg)));
    } else {
      args = rawArgs.map((arg) => String(arg).replace('{prompt}', String(prompt ?? '')));
    }
    let execError = null;
    try {
      const execOptions = {
        cwd,
        windowsHide: true,
        timeout: this.timeoutMs,
        maxBuffer: 16 * 1024 * 1024,
        encoding: 'utf8',
        ...(promptInput !== undefined ? { input: promptInput } : {}),
        ...(signal ? {} : {}),
      };
      try {
        await this.exec(template.command, args, execOptions);
      } catch (error) {
        if (this.platform !== 'win32' || !isSpawnResolutionError(error)) throw error;
        // npm-installed CLIs are `.cmd` shims on Windows; execFile cannot start them directly.
        await this.exec(
          process.env.ComSpec || 'cmd.exe',
          ['/d', '/s', '/c', cmdCommandLine(template.command, args)],
          execOptions,
        );
      }
    } catch (error) {
      execError = error;
      if (signal?.aborted) throw abortError();
    }
    const stored = (await this.resultFileReader(cwd)) ?? (execError ? null : null);
    if (stored) {
      return reportToResult(sessionId, stored, { sessionReused: Boolean(prior), sessionCreated: !prior });
    }
    const message = execError
      ? sanitizeMessage(execError?.stderr || execError?.message || 'CLI 执行失败')
      : 'Agent 未回传结构化结果（未写出 .story-pilot/result.json）';
    return {
      sessionId,
      outcome: 'failed',
      summary: '',
      data: null,
      evidence: [],
      changedFiles: [],
      openQuestions: [],
      behaviorChanged: false,
      affectedTaskIds: [],
      error: message,
      sessionReused: Boolean(prior),
      sessionCreated: !prior,
      report: null,
    };
  }

  /**
   * Run one stage/task prompt through the selected agent.
   * `project` is required for DSH workspace placement (the worktree cwd alone cannot identify it).
   * @returns {Promise<{sessionId:string, outcome:'completed'|'blocked'|'failed', summary:string, data:object|null, evidence:string[], changedFiles:string[], openQuestions:any[], behaviorChanged:boolean, affectedTaskIds:string[], error:string|null, report:object|null}>}
   */
  async launch({
    agent = 'dsh',
    cwd,
    project = null,
    title = '',
    prompt = '',
    sessionId = null,
    reworkCount = 0,
    signal,
    onSession,
    onProgress,
  } = {}) {
    if (!cwd) throw new AgentUnavailableError('缺少工作目录，无法创建会话');
    if (signal?.aborted) throw abortError();
    if (agent === 'dsh') {
      return this._launchDsh({
        cwd,
        project,
        title,
        prompt,
        sessionId,
        reworkCount,
        signal,
        onSession,
        onProgress,
      });
    }
    return this._launchCli({ agent, cwd, prompt, sessionId, signal, onSession });
  }

  /**
   * Re-attach to an existing DSH session after a Host restart and wait for its current turn to
   * settle WITHOUT sending a new prompt. Returns null when the session cannot be resolved, is not
   * in the project workspace, or its working directory cannot be bound.
   */
  async attach({ agent = 'dsh', sessionId, cwd, project = null, signal, onProgress, onSession } = {}) {
    if (agent !== 'dsh' || !sessionId) return null;
    let controller;
    try {
      controller = this._controller();
    } catch {
      return null;
    }
    const controllerSignal = signal ?? new AbortController().signal;
    const agentHandle = await this._resolveAgent(controller, sessionId);
    if (!agentHandle) return null;
    if (project) {
      const workspaceRegistry = await this._service(this.getWorkspaceRegistry);
      const workspace = await this._projectWorkspace(project, workspaceRegistry);
      const inWorkspace = await this._sessionInWorkspace({
        registry: workspaceRegistry,
        workspace,
        sessionId,
      });
      if (!inWorkspace) return null;
    }
    if (cwd && !(await this._bindWorkingDirectory(agentHandle, cwd, controllerSignal))) return null;
    if (typeof onSession === 'function') {
      try {
        await onSession(sessionId);
      } catch {
        /* callback errors must not break monitoring */
      }
    }
    const startedAt = Date.now();
    let assistantSteps = 0;
    let lastAssistantSeq = -1;
    let inputRounds = 0;
    // A short wait window lets progress flow while we monitor a long external turn.
    const waitTimeoutMs =
      typeof onProgress === 'function' ? Math.min(this.waitTimeoutMs, this.progressIntervalMs) : this.waitTimeoutMs;
    for (;;) {
      if (controllerSignal.aborted) throw abortError();
      let result;
      try {
        result = await controller.wait({ sessionId, timeoutMs: waitTimeoutMs, maxMessages: 30 }, controllerSignal);
      } catch (error) {
        if (controllerSignal.aborted) throw abortError();
        throw new Error(
          `恢复会话监控失败：${sanitizeMessage(error instanceof Error ? error.message : String(error))}`,
          { cause: error },
        );
      }
      const reason = result?.reason ?? 'idle';
      const state = result?.state ?? null;
      if (typeof onProgress === 'function') {
        const records = Array.isArray(result?.output?.records) ? result.output.records : [];
        let newestSeq = lastAssistantSeq;
        for (const record of records) {
          const seq = Number(record?.event?.seq ?? record?.seq);
          if (Number.isFinite(seq) && seq > lastAssistantSeq) {
            assistantSteps += 1;
            if (seq > newestSeq) newestSeq = seq;
          }
        }
        if (newestSeq > lastAssistantSeq) lastAssistantSeq = newestSeq;
        try {
          await onProgress({
            reason,
            state,
            cursor: Number.isFinite(state?.cursor) ? state.cursor : null,
            steps: assistantSteps,
            elapsedMs: Math.max(0, Date.now() - startedAt),
          });
        } catch {
          /* ignore */
        }
      }
      if (reason === 'timeout') continue;
      if (reason === 'idle') break;
      if (reason === 'input-required') {
        inputRounds += 1;
        if (inputRounds > this.maxInputRounds) {
          const stored = this.reportStore?.take?.(sessionId) ?? (await this._readFileReport(cwd));
          const mapped = reportToResult(sessionId, stored, { sessionReused: true });
          return {
            ...mapped,
            outcome: 'blocked',
            error: '会话重启后在等待人工输入，已安全结束本次等待；请补充信息后重试',
          };
        }
        await sleep(this.inputRetryDelayMs, controllerSignal);
        continue;
      }
      break;
    }
    const report = this.reportStore?.take?.(sessionId) ?? (await this._readFileReport(cwd));
    return reportToResult(sessionId, report, { sessionReused: true });
  }

  async _readFileReport(cwd) {
    if (!cwd) return null;
    try {
      return await this.resultFileReader(cwd);
    } catch {
      return null;
    }
  }

  /** Cancel a running DSH session (best effort). */
  async cancel({ sessionId } = {}) {
    if (!sessionId) return false;
    try {
      const controller = this._controller();
      if (typeof controller.cancel === 'function') {
        await controller.cancel({ sessionId });
        return true;
      }
    } catch {
      /* best effort */
    }
    return false;
  }
}

export function createAgentDriver(options = {}) {
  return new AgentDriver(options);
}

/** Read-only probe of the three agents' local availability. */
export async function probeAgents({
  hasSessionController = false,
  execFileImpl = defaultExecFile,
  logger = null,
} = {}) {
  const defs = [
    { kind: 'codex', label: 'Codex', command: 'codex' },
    { kind: 'claude', label: 'Claude Code', command: 'claude' },
    { kind: 'dsh', label: 'DSH', command: 'dsh' },
  ];
  const results = [];
  for (const def of defs) {
    let version;
    let available = false;
    let detail;
    try {
      const probeOptions = {
        windowsHide: true,
        timeout: 8_000,
        maxBuffer: 1024 * 1024,
        encoding: 'utf8',
      };
      let out;
      try {
        out = await execFileImpl(def.command, ['--version'], probeOptions);
      } catch (error) {
        if (process.platform !== 'win32' || !isSpawnResolutionError(error)) throw error;
        // Windows: npm-installed CLIs are `.cmd` shims; execFile() cannot start them without cmd.
        out = await execFileImpl(
          process.env.ComSpec || 'cmd.exe',
          ['/d', '/s', '/c', cmdCommandLine(def.command, ['--version'])],
          probeOptions,
        );
      }
      const text = `${out?.stdout ?? ''}\n${out?.stderr ?? ''}`;
      const match = /(\d+\.\d+\.\d+(?:[-.][\w.]+)?)/.exec(text);
      version = match ? match[1] : null;
      available = true;
      detail = def.kind === 'codex' ? '默认 Agent · 本机可用' : '本机已探测到该 Agent';
    } catch (error) {
      version = null;
      if (def.kind === 'dsh' && hasSessionController) {
        available = true;
        detail = 'DSH 会话服务可用（本机 CLI 未探测到）';
      } else {
        detail = sanitizeMessage(error?.message ?? '未安装或未登录');
      }
    }
    if (def.kind === 'dsh' && hasSessionController) available = true;
    results.push({ kind: def.kind, label: def.label, available, version, detail });
    void logger;
  }
  return results;
}
