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
      sessionCreated: base.sessionCreated ?? false,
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
    sessionCreated: base.sessionCreated ?? false,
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
    maxInputRounds = 5,
    inputRetryDelayMs = 2_000,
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
    this.maxInputRounds = maxInputRounds;
    this.inputRetryDelayMs = inputRetryDelayMs;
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
   * Reuse the prior session when it still resolves and can be bound to the worktree; otherwise
   * create a fresh session. Returns `{sessionId, sessionReused, sessionCreated, fallbackReason}`.
   */
  async _resolveOrCreateSession({ controller, priorSessionId, cwd, signal }) {
    if (priorSessionId) {
      const agent = await this._resolveAgent(controller, priorSessionId);
      if (agent && (await this._bindWorkingDirectory(agent, cwd, signal))) {
        return { sessionId: priorSessionId, sessionReused: true, sessionCreated: false, fallbackReason: null };
      }
    }
    const created = await controller.create({ cwd });
    const sessionId = extractSessionId(created);
    if (!sessionId) throw new Error('DSH sessionController.create 未返回 sessionId');
    // Some deployments ignore `cwd` on create and only accept a working directory projection.
    const workingDirectory = await this._service(this.getWorkingDirectory);
    if (
      workingDirectory &&
      typeof workingDirectory.set === 'function' &&
      typeof controller.resolveAgent === 'function'
    ) {
      try {
        const resolved = await controller.resolveAgent(sessionId);
        if (resolved?.agent) await workingDirectory.set(resolved.agent, cwd, signal);
      } catch {
        /* create({cwd}) already positioned the session; projection is best effort */
      }
    }
    return {
      sessionId,
      sessionReused: false,
      sessionCreated: true,
      fallbackReason: priorSessionId ? '原会话不可恢复，已新建会话并完整重灌上下文' : null,
    };
  }

  async _launchDsh({ cwd, title, prompt, sessionId: prior, signal, onSession, onProgress }) {
    const controller = this._controller();
    const controllerSignal = signal ?? new AbortController().signal;
    const resolved = await this._resolveOrCreateSession({
      controller,
      priorSessionId: prior,
      cwd,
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
    for (;;) {
      if (controllerSignal.aborted) throw abortError();
      let result;
      try {
        result = await controller.wait(
          { sessionId: resolvedSessionId, timeoutMs: this.waitTimeoutMs, maxMessages: 30 },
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
        try {
          await onProgress({ reason, state: result?.state ?? null });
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
   * @returns {Promise<{sessionId:string, outcome:'completed'|'blocked'|'failed', summary:string, data:object|null, evidence:string[], changedFiles:string[], openQuestions:any[], behaviorChanged:boolean, affectedTaskIds:string[], error:string|null, report:object|null}>}
   */
  async launch({ agent = 'dsh', cwd, title = '', prompt = '', sessionId = null, signal, onSession, onProgress } = {}) {
    if (!cwd) throw new AgentUnavailableError('缺少工作目录，无法创建会话');
    if (signal?.aborted) throw abortError();
    if (agent === 'dsh') return this._launchDsh({ cwd, title, prompt, sessionId, signal, onSession, onProgress });
    return this._launchCli({ agent, cwd, prompt, sessionId, signal, onSession });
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
