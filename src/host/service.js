/**
 * StoryPilotService — the RPC-visible domain service.
 *
 * Owns:
 *   - project probing / registration / binding / defaults / project self-check file
 *   - settings, connector credentials & health, six-skill upload overrides
 *   - iteration creation (immutable config snapshot), synchronous gates (task approval, design /
 *     API / acceptance / recovery verdicts), snapshot builder, notifications and log reads
 *
 * Asynchronous executions (Agent sessions, git worktrees, merges, validation branch, self-check
 * rounds, push, MR/PR) are delegated to the Runner. Every method here is exposed 1:1 as an RPC
 * method through `invoke()`.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { CONNECTOR_KINDS, resolveConfig } from './config.js';
import { NOT_CONFIGURED_MESSAGES, StoryPilotError, credentialTail, sanitizeMessage } from './errors.js';
import { Registry } from './registry.js';
import { GitOps } from './git.js';
import { TrellisProbe } from './trellis.js';
import {
  CREDENTIAL_KINDS,
  CREDENTIAL_LABELS,
  CredentialStore,
  defaultCredentialMeta,
  looksLikePlaceholderCredential,
} from './credentials.js';
import { SkillStore, effectiveSkillRefs, listSkillViews } from './skills.js';
import {
  getBuiltinSelfCheckPrompt,
  isGlobalSelfCheckPromptCustom,
  normalizeSelfCheckPrompt,
  readProjectSelfCheckPrompt,
  removeProjectSelfCheckPrompt,
  resolveSelfCheckBaseline,
  writeProjectSelfCheckPrompt,
} from './self-check.js';
import { PilotLogStore, logDirName } from './logstore.js';
import { NotificationCenter, createDesktopNotifier } from './notify.js';
import { AgentDriver, probeAgents } from './agent.js';
import { Runner } from './runner.js';
import { ReportStore } from './report.js';
import * as prompts from './prompts.js';
import { FeishuProjectClient } from './clients/feishu-project.js';
import { FeishuDocClient } from './clients/feishu-doc.js';
import { ApifoxClient } from './clients/apifox.js';
import { CodeupClient } from './clients/codeup.js';
import { GithubClient } from './clients/github.js';
import { parseRemoteUrl } from './remote-url.js';
import { randomId } from './util/ids.js';

const API_SOURCE_LABELS = Object.freeze({
  apifox: 'Apifox MCP',
  yunxiao: '云效文件',
  'local-md': '本地 Markdown',
  'feishu-doc': '飞书云文档',
  infer: 'PRD + 项目代码推导',
});

const AGENT_LABELS = Object.freeze({ codex: 'Codex', claude: 'Claude Code', dsh: 'DSH' });
const execFileAsync = promisify(execFile);

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function isoOf(now) {
  return now instanceof Date ? now.toISOString() : new Date(now).toISOString();
}

function getCtxService(ctx, name) {
  if (!ctx) return undefined;
  try {
    if (typeof ctx.get === 'function') {
      const value = ctx.get(name);
      if (value !== undefined) return value;
    }
    return ctx[name];
  } catch {
    return undefined;
  }
}

function defaultAgents() {
  return ['codex', 'claude', 'dsh'].map((kind) => ({
    kind,
    label: AGENT_LABELS[kind] ?? kind,
    available: false,
    version: null,
    detail: '尚未探测本机 Agent 状态',
  }));
}

function defaultProjectDefaults() {
  return {
    agent: 'codex',
    apiMockPrefix: '/mock/',
    apiRealPrefix: '/api/',
    targetBranch: 'qa',
    referenceFiles: [],
  };
}

function normalizeProjectApifox(value) {
  const raw = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const text = (key) => (raw[key] === undefined || raw[key] === null ? null : String(raw[key]).trim() || null);
  return {
    projectId: text('projectId'),
    projectName: text('projectName'),
    branch: text('branch'),
    tail: text('tail'),
    status: ['connected', 'auth_failed', 'permission_denied', 'unreachable', 'unknown', 'unconfigured'].includes(
      raw.status,
    )
      ? raw.status
      : 'unconfigured',
    message: text('message'),
    detail: text('detail'),
    verifiedAt: text('verifiedAt'),
  };
}

function normalizeReferenceFiles(value) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map((item) => String(item ?? '').trim()).filter(Boolean))];
}

/** Open the OS file chooser for project files (Windows native dialog). */
async function defaultPickFiles(execFileImpl = execFileAsync, options = {}) {
  const { title = '选择参考文件', multi = true, markdownOnly = false } = options;
  if (process.platform !== 'win32') {
    throw new StoryPilotError('picker_unavailable', '当前系统暂不支持原生文件选择器，请手动填写文件路径');
  }
  const safeTitle = String(title).replace(/'/g, "''");
  const script = [
    '[Console]::OutputEncoding=[System.Text.Encoding]::UTF8',
    'Add-Type -AssemblyName System.Windows.Forms',
    '$dialog = New-Object System.Windows.Forms.OpenFileDialog',
    `$dialog.Multiselect = ${multi ? '$true' : '$false'}`,
    `$dialog.Title = '${safeTitle}'`,
    ...(markdownOnly ? ["$dialog.Filter = 'Markdown 文档 (*.md;*.markdown)|*.md;*.markdown|所有文件 (*.*)|*.*'"] : []),
    'if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { $dialog.FileNames -join [Environment]::NewLine }',
  ].join('; ');
  const { stdout } = await execFileImpl('powershell.exe', ['-NoProfile', '-STA', '-Command', script], {
    windowsHide: true,
    timeout: 120_000,
    maxBuffer: 2 * 1024 * 1024,
    encoding: 'utf8',
  });
  return String(stdout ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

function bumpSkillPatch(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(String(version ?? '').trim());
  if (!match) return '1.0.1';
  return `${match[1]}.${match[2]}.${Number(match[3]) + 1}`;
}

export class StoryPilotService {
  constructor({
    config = {},
    ctx = null,
    credentials = null,
    logger = null,
    overrides = {},
    execFileImpl = null,
    now = () => new Date(),
  } = {}) {
    this.config = resolveConfig(config);
    this.ctx = ctx;
    this.credentials = credentials;
    this.logger = logger;
    this.overrides = overrides ?? {};
    this.execFileImpl = execFileImpl;
    this.now = now;
    this.reportStore =
      this.overrides.reportStore ??
      new ReportStore({ filePath: path.join(this.config.dataDir, 'data', 'reports.json') });
    this.registry = new Registry({ dataDir: this.config.dataDir, config: this.config, now, logger });
    this.git =
      this.overrides.git ??
      new GitOps({
        gitExecutable: this.config.gitExecutable,
        worktreesRoot: this.config.worktreesRoot ?? null,
        logger,
      });
    this.trellis =
      this.overrides.trellis ??
      new TrellisProbe({
        expectedVersion: this.config.expectedTrellisVersion,
        trellisExecutable: this.config.trellisExecutable,
        pythonExecutable: this.config.pythonExecutable,
        logger,
      });
    this.credentialStore =
      this.overrides.credentialStore ??
      new CredentialStore({
        dataDir: this.config.dataDir,
        credentials,
        config: this.config,
        env: this.overrides.env ?? process.env,
        logger,
      });
    this.skillStore =
      this.overrides.skillStore ??
      new SkillStore({
        dataDir: this.config.dataDir,
        getState: () => this.registry.state,
        mutate: (mutator) => this.registry.mutate(mutator),
        logger,
      });
    this.logStore = this.overrides.logStore ?? new PilotLogStore({ pilotLogDir: this.config.pilotLogDir, logger, now });
    this.notifications =
      this.overrides.notificationCenter ??
      new NotificationCenter({
        getState: () => this.registry.state,
        mutate: (mutator) => this.registry.mutate(mutator),
        desktopNotifier: this.overrides.desktopNotifier ?? createDesktopNotifier(ctx, { logger }),
        now,
        logger,
      });
    this.agentDriver =
      this.overrides.agentDriver ??
      new AgentDriver({
        getSessionController: () => getCtxService(ctx, 'sessionController'),
        getWorkspaceRegistry: () => getCtxService(ctx, 'workspaceRegistry'),
        getWorkingDirectory: () => getCtxService(ctx, 'workingDirectory'),
        reportStore: this.reportStore,
        execFileImpl: execFileImpl ?? undefined,
        commands: this.config.agentCommands,
        timeZone: this.config.timezone,
        logger,
      });
    this.runner =
      this.overrides.runner ??
      new Runner({
        registry: this.registry,
        config: this.config,
        logger,
        git: this.git,
        trellis: this.trellis,
        agentDriver: this.agentDriver,
        logStore: this.logStore,
        notifications: this.notifications,
        prompts,
        getFeishuProject: (projectId) => this.getFeishuProjectClient(projectId),
        getReviewClient: (projectId) => this.getReviewClient(projectId),
        now,
      });
    this.registry.snapshotBuilder = (state) => this.buildSnapshot(state);
    this._agentsCache = defaultAgents();
    this._clients = new Map();
    this._ready = null;
    this._disposed = false;
  }

  /* -------------------------------------------------------------- lifecycle */

  async init() {
    await this.registry.load();
    if (typeof this.reportStore?.load === 'function') {
      try {
        await this.reportStore.load();
      } catch (error) {
        this.logger?.warn?.(
          `[feishu-story-pilot] report store load failed: ${sanitizeMessage(error?.message ?? error)}`,
        );
      }
    }
    try {
      this._agentsCache = await this._probeAgents();
    } catch {
      this._agentsCache = defaultAgents();
    }
    if (typeof this.skillStore.init === 'function') {
      try {
        await this.skillStore.init();
      } catch (error) {
        this.logger?.warn?.(
          `[feishu-story-pilot] skill store init failed: ${sanitizeMessage(error?.message ?? error)}`,
        );
      }
    }
    await this.runner.reconcile();
    return this;
  }

  whenReady() {
    if (!this._ready) {
      this._ready = this.init().catch((error) => {
        this.logger?.error?.('[feishu-story-pilot] init failed', error);
        throw error;
      });
    }
    return this._ready;
  }

  dispose() {
    this._disposed = true;
    try {
      void this.runner.shutdown?.();
    } catch {
      /* best effort */
    }
  }

  async tick() {
    await this.whenReady();
    return { ok: true };
  }

  /* -------------------------------------------------------------- helpers */

  async _probeAgents() {
    if (typeof this.overrides.probeAgents === 'function') return this.overrides.probeAgents();
    const hasSessionController = Boolean(getCtxService(this.ctx, 'sessionController'));
    return probeAgents({ hasSessionController, execFileImpl: this.execFileImpl ?? undefined, logger: this.logger });
  }

  _nowIso() {
    return isoOf(this.now());
  }

  _requireProject(state, id) {
    const project = state.projects.find((item) => item.id === id);
    if (!project) throw new StoryPilotError('project_not_found', `项目不存在：${id}`);
    return project;
  }

  _requireIteration(state, id) {
    const iteration = state.iterations.find((item) => item.id === id);
    if (!iteration) throw new StoryPilotError('iteration_not_found', `迭代不存在：${id}`);
    return iteration;
  }

  _requireTask(iteration, taskId) {
    const task = iteration.tasks.find((item) => item.taskId === taskId);
    if (!task) throw new StoryPilotError('task_not_found', `任务不存在：${taskId}`);
    return task;
  }

  _projectForIteration(iteration) {
    const project = this.registry.state.projects.find((item) => item.id === iteration.projectId);
    if (!project) throw new StoryPilotError('project_not_found', `项目不存在：${iteration.projectId}`);
    return project;
  }

  _logDirFor(iteration) {
    return logDirName({
      date: String(iteration.createdAt ?? this._nowIso()).slice(0, 10),
      workItemId: iteration.workItemId,
      revision: iteration.revision ?? 1,
    });
  }

  async _notifyFor(iteration, stage, kind, title, body, actionLabel = null) {
    try {
      const current = this.registry.state.iterations.find((item) => item.id === iteration.id);
      const round = current?.stages?.[stage]?.round ?? 1;
      return await this.notifications.emit({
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
    } catch (error) {
      this.logger?.warn?.(`[feishu-story-pilot] notification failed: ${sanitizeMessage(error?.message ?? error)}`);
      return null;
    }
  }

  _iterationView(iteration) {
    const project = this.registry.state.projects.find((item) => item.id === iteration.projectId);
    const view = clone(iteration);
    view.projectTitle = project?.title ?? iteration.projectTitle ?? '';
    view.tasks = (view.tasks ?? []).map((task) => ({
      ...task,
      types: task.types ?? [],
      verificationPoints: task.verificationPoints ?? [],
      dependencies: task.dependencies ?? [],
      execution: task.execution ?? null,
      acceptance: task.acceptance ?? null,
      selfCheck: task.selfCheck ?? null,
    }));
    view.stages = view.stages ?? {};
    for (const [key, stage] of Object.entries(view.stages)) {
      if (!stage) continue;
      view.stages[key] = { ...stage, files: stage.files ?? [] };
    }
    view.jobs = view.jobs ?? {};
    return view;
  }

  /* -------------------------------------------------------------- snapshot */

  buildSnapshot(state = this.registry.state) {
    const now = this._nowIso();
    const projects = state.projects.map((project) => this._projectView(project, state));
    const iterations = state.iterations.map((iteration) => this._iterationView(iteration));
    return {
      rev: state.rev,
      generatedAt: now,
      now,
      projects,
      iterations,
      settings: this.buildSettingsView(state),
      notifications: clone(state.notifications ?? []),
      health: clone(state.health ?? {}),
    };
  }

  _projectView(project, state) {
    const own = state.iterations.filter((iteration) => iteration.projectId === project.id);
    const active = own.filter((iteration) => iteration.status === 'active');
    const pending = active.filter((iteration) =>
      Object.values(iteration.stages ?? {}).some((stage) => stage?.status === 'waiting'),
    ).length;
    let selfCheckPrompt;
    try {
      selfCheckPrompt = readProjectSelfCheckPrompt(project.path);
    } catch {
      selfCheckPrompt = null;
    }
    return {
      ...clone(project),
      defaults: { ...defaultProjectDefaults(), ...(project.defaults ?? {}) },
      apifox: this._projectApifoxView(project, state),
      trellisWarnings: project.trellisWarnings ?? [],
      branches: project.branches ?? [],
      binding: project.binding ?? null,
      selfCheckPrompt,
      selfCheckPath: '.story-pilot/self-check.md',
      activeIterations: active.length,
      totalIterations: own.length,
      pendingCount: pending,
    };
  }

  _projectApifoxView(project, state = this.registry.state) {
    const config = normalizeProjectApifox(project?.apifox);
    const globalMeta = state.credentialMeta?.apifox ?? {};
    const tail = globalMeta.tail ?? config.tail ?? null;
    const configured = Boolean(tail);
    return {
      ...config,
      tail,
      configured,
      status: !configured
        ? 'unconfigured'
        : !config.projectId || config.status === 'unconfigured'
          ? 'unknown'
          : config.status,
    };
  }

  buildSettingsView(state = this.registry.state) {
    const meta = state.credentialMeta ?? {};
    const connectors = CONNECTOR_KINDS.map((kind) => {
      const m = meta[kind] ?? {};
      const configured = Boolean(m.tail);
      return {
        kind,
        label: CREDENTIAL_LABELS[kind] ?? kind,
        description: {
          feishuProject: '读取“我参与的需求”，并同步开发联调任务。',
          feishuDoc: '读取 PRD 与飞书云文档。',
          apifox: '校验 API 访问令牌，供 Code Agent 通过 MCP 读取接口文档。',
          yunxiao: '校验代码库与合并请求权限，用于创建 MR。',
          github: '校验账号与仓库权限，用于创建 PR。',
        }[kind],
        configured,
        status: m.status ?? (configured ? 'unknown' : 'unconfigured'),
        tail: m.tail ?? null,
        accountLabel: m.accountLabel ?? null,
        detail: m.detail ?? null,
        storageMode: m.storageMode ?? null,
        verifiedAt: m.verifiedAt ?? null,
        message: m.message ?? null,
        apiOk: m.apiOk ?? null,
        gitPushOk: m.gitPushOk ?? null,
      };
    });
    return {
      dataDir: this.config.dataDir,
      globalSelfCheckPrompt: state.settings.globalSelfCheckPrompt ?? null,
      globalSelfCheckPromptIsCustom: isGlobalSelfCheckPromptCustom(state),
      builtinSelfCheckPrompt: getBuiltinSelfCheckPrompt(),
      selfCheckMaxRounds: state.settings.selfCheckMaxRounds ?? this.config.selfCheckMaxRounds,
      notificationsEnabled: state.settings.notificationsEnabled !== false,
      connectors,
      agents: clone(this._agentsCache ?? defaultAgents()),
      skills: typeof listSkillViews === 'function' ? listSkillViews(state.skillState ?? {}) : [],
      savedAt: state.settings.savedAt ?? null,
    };
  }

  getSnapshot() {
    return this.buildSnapshot(this.registry.state);
  }

  getRev() {
    return this.registry.rev;
  }

  subscribe(listener) {
    return this.registry.onChange(listener);
  }

  /* -------------------------------------------------------------- projects */

  async probeProject(rawPath) {
    const raw = String(rawPath ?? '').trim();
    if (!raw) throw new StoryPilotError('invalid_path', '请填写本地项目文件夹的绝对路径');
    const resolved = path.resolve(raw);
    let stat;
    try {
      stat = await fsp.stat(resolved);
    } catch {
      throw new StoryPilotError('invalid_path', `项目文件夹不存在或不可访问：${resolved}`);
    }
    if (!stat.isDirectory()) throw new StoryPilotError('invalid_path', `不是文件夹：${resolved}`);
    let probe;
    try {
      probe = await this.git.probe(resolved);
    } catch (error) {
      throw new StoryPilotError('not_git_repo', sanitizeMessage(error?.message ?? `不是 Git 仓库：${resolved}`));
    }
    const trellis = await this._probeTrellis(probe.toplevel ?? resolved);
    const agents = await this._probeAgents().catch(() => this._agentsCache);
    this._agentsCache = agents;
    const existing = this.registry.state.projects.find((item) => this._samePath(item.path, probe.toplevel ?? resolved));
    const warnings = [...(probe.warnings ?? [])];
    if (probe.platform === 'unsupported')
      warnings.push('远端平台不受支持；可以查看，但不能启动需要自动提交 MR / PR 的迭代。');
    if (!trellis.ok) warnings.push(...(trellis.missing ?? []));
    return {
      path: resolved,
      toplevel: probe.toplevel ?? resolved,
      title: probe.title ?? path.basename(probe.toplevel ?? resolved),
      defaultBranch: probe.defaultBranch ?? 'main',
      currentBranch: probe.currentBranch ?? null,
      remoteUrl: probe.remoteUrl ?? '',
      remoteHost: probe.remoteHost ?? probe.host ?? '',
      platform: probe.platform ?? 'unsupported',
      org: probe.org ?? probe.orgId ?? null,
      repo: probe.repo ?? null,
      trellisOk: Boolean(trellis.ok),
      trellisVersion: trellis.version ?? null,
      trellisWarnings: [...(trellis.warnings ?? []), ...(trellis.missing ?? [])],
      branches: probe.branches ?? [],
      dirty: Boolean(probe.dirty),
      dirtySummary: probe.dirtySummary ?? null,
      warnings,
      existingProjectId: existing?.id ?? null,
      agents,
    };
  }

  _samePath(a, b) {
    const left = path.resolve(String(a ?? ''));
    const right = path.resolve(String(b ?? ''));
    return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right;
  }

  async _probeTrellis(projectPath) {
    try {
      if (this.trellis && typeof this.trellis.probe === 'function') return await this.trellis.probe(projectPath);
      if (this.trellis && typeof this.trellis.gate === 'function') return await this.trellis.gate(projectPath);
    } catch (error) {
      return {
        ok: false,
        version: null,
        warnings: [],
        missing: [`Trellis 体检失败：${sanitizeMessage(error?.message ?? error)}`],
      };
    }
    return { ok: true, version: null, warnings: [], missing: [] };
  }

  async addProject(rawPath, title) {
    const probe = await this.probeProject(rawPath);
    if (probe.existingProjectId) throw new StoryPilotError('duplicate', `同一路径已加载：${probe.existingProjectId}`);
    const availability = probe.agents ?? this._agentsCache;
    const preferredAgent =
      availability.find((agent) => agent.kind === 'codex' && agent.available)?.kind ??
      availability.find((agent) => agent.available)?.kind ??
      'codex';
    let created;
    await this.registry.mutate((draft) => {
      created = {
        id: `p-${randomId('project')
          .replace(/[^a-z0-9]/gi, '')
          .slice(0, 10)}`,
        title: String(title ?? '').trim() || probe.title,
        path: probe.toplevel,
        platform: probe.platform,
        remoteUrl: probe.remoteUrl,
        remoteHost: probe.remoteHost,
        org: probe.org ?? null,
        repo: probe.repo ?? null,
        trellisOk: probe.trellisOk,
        trellisVersion: probe.trellisVersion ?? null,
        trellisWarnings: probe.trellisWarnings ?? [],
        defaultBranch: probe.defaultBranch ?? 'main',
        currentBranch: probe.currentBranch ?? null,
        branches: probe.branches ?? [],
        dirty: Boolean(probe.dirty),
        dirtySummary: probe.dirtySummary ?? null,
        binding: null,
        defaults: { ...defaultProjectDefaults(), agent: preferredAgent },
        createdAt: this._nowIso(),
        updatedAt: this._nowIso(),
      };
      draft.projects.push(created);
    });
    return this._projectView(created, this.registry.state);
  }

  /** Re-probe the local repository and refresh its branch list / dirty state in the registry. */
  async refreshProject(projectId) {
    const project = this._requireProject(this.registry.state, projectId);
    const probe = await this.probeProject(project.path);
    let updated;
    await this.registry.mutate((draft) => {
      const target = this._requireProject(draft, projectId);
      target.platform = probe.platform;
      target.remoteUrl = probe.remoteUrl;
      target.remoteHost = probe.remoteHost;
      target.org = probe.org ?? target.org ?? null;
      target.repo = probe.repo ?? target.repo ?? null;
      target.trellisOk = probe.trellisOk;
      target.trellisVersion = probe.trellisVersion ?? null;
      target.trellisWarnings = probe.trellisWarnings ?? [];
      target.defaultBranch = probe.defaultBranch ?? target.defaultBranch ?? 'main';
      target.currentBranch = probe.currentBranch ?? null;
      target.branches = probe.branches ?? [];
      target.dirty = Boolean(probe.dirty);
      target.dirtySummary = probe.dirtySummary ?? null;
      target.updatedAt = this._nowIso();
      updated = target;
    });
    return this._projectView(updated, this.registry.state);
  }

  async removeProject(id) {
    await this.registry.mutate((draft) => {
      const project = this._requireProject(draft, id);
      void project;
      draft.projects = draft.projects.filter((item) => item.id !== id);
      draft.iterations = draft.iterations.filter((item) => item.projectId !== id);
      draft.notifications = (draft.notifications ?? []).filter((item) => item.projectId !== id);
    });
  }

  async updateProjectConfig(id, patch = {}) {
    const state = this.registry.state;
    const project = this._requireProject(state, id);
    let updated;
    await this.registry.mutate((draft) => {
      const target = this._requireProject(draft, id);
      const defaults = patch?.defaults && typeof patch.defaults === 'object' ? patch.defaults : null;
      if (defaults) {
        if (defaults.agent !== undefined && !['dsh', 'claude', 'codex'].includes(defaults.agent)) {
          throw new StoryPilotError('invalid_agent', '默认 Code Agent 只能是 DSH / Claude Code / Codex');
        }
        if (defaults.apiMockPrefix !== undefined && !String(defaults.apiMockPrefix).startsWith('/')) {
          throw new StoryPilotError('invalid_prefix', 'Mock 前缀必须以 / 开头');
        }
        if (defaults.apiRealPrefix !== undefined && !String(defaults.apiRealPrefix).startsWith('/')) {
          throw new StoryPilotError('invalid_prefix', '真实前缀必须以 / 开头');
        }
        if (defaults.targetBranch !== undefined && !String(defaults.targetBranch).trim()) {
          throw new StoryPilotError('invalid_branch', '提测目标分支不能为空');
        }
        const nextDefaults = { ...defaultProjectDefaults(), ...(target.defaults ?? {}), ...defaults };
        if (Array.isArray(defaults.referenceFiles))
          nextDefaults.referenceFiles = normalizeReferenceFiles(defaults.referenceFiles);
        target.defaults = nextDefaults;
      }
      target.updatedAt = this._nowIso();
      updated = target;
    });
    if (patch && patch.selfCheckPrompt !== undefined) {
      if (
        patch.selfCheckPrompt === null ||
        (typeof patch.selfCheckPrompt === 'string' && !patch.selfCheckPrompt.trim())
      ) {
        await removeProjectSelfCheckPrompt(project.path).catch(() => undefined);
      } else {
        await writeProjectSelfCheckPrompt(project.path, String(patch.selfCheckPrompt));
      }
    }
    return this._projectView(updated ?? this._requireProject(this.registry.state, id), this.registry.state);
  }

  /* ------------------------------------------------------- project-level Apifox MCP */

  async _projectApifoxToken(project) {
    const meta = this.registry.state.credentialMeta?.apifox ?? null;
    const global = await this.credentialStore.read('apifox', meta).catch(() => null);
    if (global) return { token: global, migrated: false };
    const scoped = await this.credentialStore.readScoped('apifox', project.id).catch(() => null);
    if (scoped) {
      // Older builds stored the Apifox token per project; lift it back into the global connector.
      await this.credentialStore.write('apifox', scoped, 'dsh').catch(() => undefined);
      return { token: scoped, migrated: true };
    }
    return null;
  }

  async _updateProjectApifox(projectId, patch) {
    let updated;
    await this.registry.mutate((draft) => {
      const target = this._requireProject(draft, projectId);
      target.apifox = { ...normalizeProjectApifox(target.apifox), ...patch };
      target.updatedAt = this._nowIso();
      updated = target;
    });
    return updated ?? this._requireProject(this.registry.state, projectId);
  }

  /** Save the Apifox project scope (the token is a global connector credential), then verify. */
  async saveProjectApifox(projectId, input = {}) {
    const project = this._requireProject(this.registry.state, projectId);
    const patch = {};
    if (input?.projectId !== undefined) patch.projectId = input.projectId ? String(input.projectId).trim() : null;
    if (input?.projectName !== undefined) {
      patch.projectName = input.projectName ? String(input.projectName).trim() : null;
    }
    if (input?.branch !== undefined) patch.branch = input.branch ? String(input.branch).trim() : null;
    if (Object.keys(patch).length) {
      patch.status = 'unknown';
      patch.message = '已保存，等待测试连接';
      patch.detail = null;
      patch.verifiedAt = null;
    }
    await this._updateProjectApifox(project.id, patch);
    const verify = await this.verifyProjectApifox(project.id);
    return {
      ...verify,
      project: this._projectView(this._requireProject(this.registry.state, project.id), this.registry.state),
    };
  }

  /** Verify the project's Apifox MCP token and configured Apifox project; never throws. */
  async verifyProjectApifox(projectId) {
    const project = this._requireProject(this.registry.state, projectId);
    const auth = await this._projectApifoxToken(project);
    if (!auth) {
      const message = '请先在设置 → 连接器与凭证中配置 Apifox 访问令牌';
      await this._updateProjectApifox(projectId, {
        status: 'unconfigured',
        message,
        detail: null,
        verifiedAt: this._nowIso(),
      });
      return {
        ok: false,
        message,
        detail: null,
        status: 'unconfigured',
        at: this._nowIso(),
        projects: [],
      };
    }
    if (auth.migrated) {
      await this.registry.mutate((draft) => {
        draft.credentialMeta = draft.credentialMeta ?? defaultCredentialMeta();
        draft.credentialMeta.apifox = {
          ...(draft.credentialMeta.apifox ?? {}),
          tail: credentialTail(auth.token),
          storageMode: 'dsh',
          status: 'unknown',
          message: '已从项目凭据迁移到全局',
        };
      });
    }
    const latest = this._requireProject(this.registry.state, projectId);
    const config = normalizeProjectApifox(latest.apifox);
    if (!config.projectId) {
      const message = '请选择 Apifox 项目';
      await this._updateProjectApifox(projectId, {
        status: 'unknown',
        message,
        detail: null,
        verifiedAt: this._nowIso(),
      });
      return {
        ok: false,
        message,
        detail: null,
        status: 'unknown',
        at: this._nowIso(),
        projects: [],
      };
    }
    const client = this._clientFactory('apifox', auth.token, latest);
    if (!client) {
      return {
        ok: false,
        message: 'Apifox 连接器不可用',
        detail: null,
        status: 'unreachable',
        at: this._nowIso(),
        projects: [],
      };
    }
    let result;
    try {
      result = await client.verify({ projectId: config.projectId || null, branch: config.branch || null });
    } catch (error) {
      result = { ok: false, message: sanitizeMessage(error?.message ?? error), status: 'unreachable' };
    }
    const ok = Boolean(result?.ok);
    const status = ok ? 'connected' : (result?.status ?? 'unknown');
    const verifiedAt = this._nowIso();
    const matchedName = result?.project?.name ?? result?.project?.projectName ?? null;
    const patch = {
      status,
      message: result?.message ?? (ok ? '连接正常' : '连接失败'),
      detail: result?.detail ?? null,
      verifiedAt,
      ...(matchedName ? { projectName: matchedName } : {}),
    };
    await this._updateProjectApifox(projectId, patch);
    // Project verification goes through the same global Apifox credential; keep the connector
    // card in Settings in sync so a healthy token does not linger as "待验证".
    if (ok) {
      await this.registry.mutate((draft) => {
        draft.credentialMeta = draft.credentialMeta ?? defaultCredentialMeta();
        draft.credentialMeta.apifox = {
          ...(draft.credentialMeta.apifox ?? {}),
          tail: credentialTail(auth.token),
          storageMode: draft.credentialMeta.apifox?.storageMode ?? 'dsh',
          status: 'connected',
          message: result?.message ?? 'Apifox 连接正常',
          detail: result?.detail ?? null,
          apiOk: true,
          verifiedAt,
        };
      });
    }
    return {
      ok,
      message: result?.message ?? (ok ? 'Apifox 连接正常' : 'Apifox 连接失败'),
      detail: result?.detail ?? null,
      status,
      at: verifiedAt,
      projects: Array.isArray(result?.projects) ? result.projects : [],
    };
  }

  /** List Apifox projects visible to the global Apifox token. */
  async listProjectApifoxProjects(projectId) {
    const project = this._requireProject(this.registry.state, projectId);
    const auth = await this._projectApifoxToken(project);
    const token = auth?.token ?? '';
    if (!token) {
      return { ok: false, projects: [], message: '请先在设置 → 连接器与凭证中配置 Apifox 访问令牌' };
    }
    const client = this._clientFactory('apifox', token, project);
    if (!client) return { ok: false, projects: [], message: 'Apifox 连接器不可用' };
    try {
      const projects = await client.listProjects();
      return { ok: true, projects, message: `读取到 ${projects.length} 个 Apifox 项目` };
    } catch (error) {
      return { ok: false, projects: [], message: sanitizeMessage(error?.message ?? error) };
    }
  }

  _normalizePickedPath(project, raw) {
    const abs = path.resolve(String(raw));
    const rel = path.relative(project.path, abs);
    return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel.split(path.sep).join('/') : abs;
  }

  async _pickLocalFiles(projectId, options = {}) {
    const project = this._requireProject(this.registry.state, projectId);
    let picked;
    try {
      picked =
        typeof this.overrides.pickFiles === 'function'
          ? await this.overrides.pickFiles({ project, config: this.config, ...options })
          : await defaultPickFiles(this.execFileImpl ?? execFileAsync, options);
    } catch (error) {
      if (error instanceof StoryPilotError) throw error;
      const stderr = String(error?.stderr ?? '').trim();
      const fallback = error?.cmd || error?.spawnfile ? '未能启动系统文件选择器' : String(error?.message ?? error);
      const reason = stderr.split(/\r?\n/).find(Boolean) || (error?.killed ? '等待选择超时' : fallback);
      throw new StoryPilotError('picker_unavailable', `无法打开系统文件选择器：${sanitizeMessage(reason)}`);
    }
    const list = Array.isArray(picked) ? picked : picked ? [picked] : [];
    return { project, picked: list };
  }

  /** Open the native file chooser and return project-relative (or absolute) reference paths. */
  async pickReferenceFiles(projectId) {
    const { project, picked } = await this._pickLocalFiles(projectId);
    const files = [];
    for (const raw of picked) {
      const normalized = this._normalizePickedPath(project, raw);
      if (normalized && !files.includes(normalized)) files.push(normalized);
    }
    return { ok: true, files, cancelled: files.length === 0 };
  }

  /** Open a single-file Markdown picker and return the selected path for a local-md API source. */
  async pickMarkdownFile(projectId) {
    const { project, picked } = await this._pickLocalFiles(projectId, {
      purpose: 'api-doc',
      title: '选择本地 Markdown 文档',
      multi: false,
      markdownOnly: true,
    });
    const file = picked.length ? this._normalizePickedPath(project, picked[0]) : null;
    return { ok: true, file, cancelled: !file };
  }

  async saveBinding(projectId, input = {}) {
    const state = this.registry.state;
    this._requireProject(state, projectId);
    const connectorId = String(input?.connectorId ?? '').trim();
    const projectKey = String(input?.projectKey ?? '').trim();
    const devNodeId = String(input?.devNodeId ?? '').trim();
    const sampleWorkItemId = input?.sampleWorkItemId ? String(input.sampleWorkItemId).trim() : null;
    if (!connectorId || !projectKey || !devNodeId) {
      throw new StoryPilotError('invalid_binding', '飞书项目连接器、空间与开发联调节点都必须选择');
    }
    if (!(await this._connectorConfigured('feishuProject'))) {
      throw new StoryPilotError('connector_unconfigured', NOT_CONFIGURED_MESSAGES.feishuProject);
    }
    const client = await this.getFeishuProjectClient(projectId);
    if (!client) throw new StoryPilotError('connector_unconfigured', NOT_CONFIGURED_MESSAGES.feishuProject);
    let verify;
    try {
      verify = await client.verify();
    } catch (error) {
      throw new StoryPilotError(
        'binding_verify_failed',
        `飞书项目连接验证失败：${sanitizeMessage(error?.message ?? error)}`,
      );
    }
    if (!verify?.ok) throw new StoryPilotError('binding_verify_failed', '飞书项目连接验证失败，请检查凭证与空间权限');
    const spaces = Array.isArray(verify.spaces) ? verify.spaces : [];
    const space = spaces.length
      ? spaces.find((item) => item.id === projectKey || item.simpleName === projectKey || item.name === projectKey)
      : null;
    if (spaces.length && !space) {
      throw new StoryPilotError('binding_space_forbidden', '所选飞书空间不在当前凭证的有权限列表中，请重新选择');
    }
    let projectName = input.projectName ? String(input.projectName) : null;
    let projectSimpleName = input.projectSimpleName ? String(input.projectSimpleName) : null;
    if (space) {
      projectName = space.name ?? projectName;
      projectSimpleName = space.simpleName ?? projectSimpleName;
    }
    let devNodeName = input.devNodeName ? String(input.devNodeName) : null;
    if (typeof client.getDevNode === 'function') {
      let node = null;
      try {
        node = await client.getDevNode({
          projectKey,
          devNodeId,
          ...(sampleWorkItemId ? { workItemId: sampleWorkItemId } : {}),
        });
      } catch (error) {
        if (sampleWorkItemId) {
          throw new StoryPilotError(
            'binding_node_not_found',
            `无法读取所选迭代的开发联调节点：${sanitizeMessage(error?.message ?? error)}`,
          );
        }
        /* Legacy best effort: without a selected iteration a readable space is enough to save. */
      }
      if (node?.name) devNodeName = node.name;
      if (sampleWorkItemId && node && node.ok === false) {
        throw new StoryPilotError('binding_node_not_found', node.message ?? '所选迭代中找不到开发联调节点，请重新选择');
      }
      if (sampleWorkItemId && !node) {
        throw new StoryPilotError('binding_node_not_found', '所选迭代中找不到开发联调节点，请重新选择');
      }
    }
    let updated;
    await this.registry.mutate((draft) => {
      const target = this._requireProject(draft, projectId);
      target.binding = {
        connectorId,
        accountLabel: input.accountLabel ? String(input.accountLabel) : 'chenzhihui',
        projectKey,
        projectName,
        projectSimpleName,
        devNodeId,
        devNodeName,
        sampleWorkItemId,
        verifiedAt: this._nowIso(),
      };
      target.updatedAt = this._nowIso();
      updated = target;
    });
    return clone(updated);
  }

  async verifyBinding(projectId) {
    const project = this._requireProject(this.registry.state, projectId);
    if (!project.binding) {
      return { ok: false, message: '尚未绑定飞书空间与开发联调节点', status: 'unconfigured', at: this._nowIso() };
    }
    const client = (await this._connectorConfigured('feishuProject'))
      ? await this.getFeishuProjectClient(projectId)
      : null;
    if (!client)
      return { ok: false, message: NOT_CONFIGURED_MESSAGES.feishuProject, status: 'unconfigured', at: this._nowIso() };
    try {
      const verify = await client.verify();
      if (!verify?.ok)
        return {
          ok: false,
          message: verify?.message ?? '飞书项目连接验证失败',
          status: 'auth_failed',
          at: this._nowIso(),
        };
      let node = null;
      if (typeof client.getDevNode === 'function') {
        try {
          node = await client.getDevNode({
            projectKey: project.binding.projectKey,
            devNodeId: project.binding.devNodeId,
            ...(project.binding.sampleWorkItemId ? { workItemId: project.binding.sampleWorkItemId } : {}),
          });
        } catch {
          node = null;
        }
      }
      return {
        ok: true,
        message: '飞书绑定可用',
        detail: `${project.binding.projectName ?? project.binding.projectKey} · ${node?.name ?? project.binding.devNodeName ?? project.binding.devNodeId}`,
        status: 'connected',
        at: this._nowIso(),
        spaces: verify.spaces,
      };
    } catch (error) {
      return {
        ok: false,
        message: sanitizeMessage(error?.message ?? error),
        status: 'unreachable',
        at: this._nowIso(),
      };
    }
  }

  async loadMyStories(projectId) {
    const project = this._requireProject(this.registry.state, projectId);
    if (!project.binding)
      throw new StoryPilotError('binding_missing', '尚未绑定飞书项目空间；请先在项目设置中配置飞书绑定');
    if (!(await this._connectorConfigured('feishuProject'))) {
      throw new StoryPilotError('connector_unconfigured', NOT_CONFIGURED_MESSAGES.feishuProject);
    }
    const client = await this.getFeishuProjectClient(projectId);
    if (!client) throw new StoryPilotError('connector_unconfigured', NOT_CONFIGURED_MESSAGES.feishuProject);
    let stories;
    try {
      stories = await client.loadMyStories(project.binding.projectKey);
    } catch (error) {
      throw new StoryPilotError(
        'stories_load_failed',
        `获取“我参与的需求”失败：${sanitizeMessage(error?.message ?? error)}`,
      );
    }
    const linked = new Map(
      this.registry.state.iterations
        .filter((iteration) => iteration.projectId === projectId)
        .map((iteration) => [iteration.workItemId, iteration]),
    );
    return (Array.isArray(stories) ? stories : []).map((story) => {
      const iteration = linked.get(String(story.workItemId));
      return {
        ...story,
        workItemId: String(story.workItemId),
        alreadyLinked: Boolean(iteration),
        activeIterationId: iteration?.status === 'active' ? iteration.id : null,
      };
    });
  }

  /** List Feishu spaces visible to the configured connector credential. */
  async listFeishuSpaces(projectId) {
    this._requireProject(this.registry.state, projectId);
    if (!(await this._connectorConfigured('feishuProject'))) {
      return { ok: false, message: NOT_CONFIGURED_MESSAGES.feishuProject, spaces: [] };
    }
    const client = await this.getFeishuProjectClient(projectId);
    if (!client || typeof client.listSpaces !== 'function') {
      return { ok: false, message: NOT_CONFIGURED_MESSAGES.feishuProject, spaces: [] };
    }
    try {
      const spaces = await client.listSpaces();
      const normalized = (Array.isArray(spaces) ? spaces : [])
        .map((space) => ({
          id: String(space?.id ?? ''),
          name: space?.name ?? null,
          simpleName: space?.simpleName ?? space?.simple_name ?? null,
        }))
        .filter((space) => space.id);
      return { ok: true, message: `读取到 ${normalized.length} 个有权限的空间`, spaces: normalized };
    } catch (error) {
      return {
        ok: false,
        message: `读取飞书空间失败：${sanitizeMessage(error?.message ?? error)}`,
        spaces: [],
      };
    }
  }

  /** List the stories/iterations the current account participates in within one space. */
  async listFeishuStories(projectId, projectKey) {
    this._requireProject(this.registry.state, projectId);
    const key = String(projectKey ?? '').trim();
    if (!key) return { ok: false, message: '请先选择飞书空间', stories: [] };
    if (!(await this._connectorConfigured('feishuProject'))) {
      return { ok: false, message: NOT_CONFIGURED_MESSAGES.feishuProject, stories: [] };
    }
    const client = await this.getFeishuProjectClient(projectId);
    if (!client || typeof client.loadMyStories !== 'function') {
      return { ok: false, message: NOT_CONFIGURED_MESSAGES.feishuProject, stories: [] };
    }
    try {
      const stories = await client.loadMyStories(key);
      const list = Array.isArray(stories) ? stories : [];
      return { ok: true, message: `读取到 ${list.length} 条我参与的迭代 / 需求`, stories: list };
    } catch (error) {
      return {
        ok: false,
        message: `读取参与迭代失败：${sanitizeMessage(error?.message ?? error)}`,
        stories: [],
      };
    }
  }

  /** List the workflow nodes of one work item so the binding can pick the dev-integration node. */
  async listFeishuWorkItemNodes(projectId, projectKey, workItemId) {
    this._requireProject(this.registry.state, projectId);
    const key = String(projectKey ?? '').trim();
    const workItem = String(workItemId ?? '').trim();
    if (!key || !workItem) return { ok: false, message: '请先选择飞书空间与迭代 / 需求', nodes: [] };
    if (!(await this._connectorConfigured('feishuProject'))) {
      return { ok: false, message: NOT_CONFIGURED_MESSAGES.feishuProject, nodes: [] };
    }
    const client = await this.getFeishuProjectClient(projectId);
    if (!client || typeof client.listWorkItemNodes !== 'function') {
      return { ok: false, message: '当前飞书项目 MCP 未提供节点查询能力', nodes: [] };
    }
    try {
      const nodes = await client.listWorkItemNodes({ projectKey: key, workItemId: workItem });
      const list = Array.isArray(nodes) ? nodes : [];
      return { ok: true, message: `读取到 ${list.length} 个工作流节点`, nodes: list };
    } catch (error) {
      return {
        ok: false,
        message: `读取开发联调节点失败：${sanitizeMessage(error?.message ?? error)}`,
        nodes: [],
      };
    }
  }

  /* -------------------------------------------------------------- connector clients */

  _secretFor(kind) {
    return this.credentialStore.read(kind, this.registry.state.credentialMeta?.[kind] ?? null);
  }

  async _connectorConfigured(kind) {
    const meta = this.registry.state.credentialMeta?.[kind];
    if (meta?.tail) return true;
    try {
      return Boolean(await this.credentialStore.read(kind, meta ?? null));
    } catch {
      return false;
    }
  }

  _clientFactory(kind, token, project) {
    const override = this.overrides.clients?.[kind];
    if (override !== undefined) {
      return typeof override === 'function' ? override({ token, project, config: this.config }) : override;
    }
    switch (kind) {
      case 'feishuProject':
        return new FeishuProjectClient({ token, endpoint: this.config.feishuMcpEndpoint });
      case 'feishuDoc':
        return new FeishuDocClient({ token, baseUrl: this.config.feishuOpenApiBase });
      case 'apifox':
        return new ApifoxClient({ token, endpoint: this.config.apifoxEndpoint });
      case 'yunxiao':
        return new CodeupClient({ token });
      case 'github':
        return new GithubClient({ token });
      default:
        return null;
    }
  }

  async _getClient(kind, project = null) {
    if (this.overrides.clients?.[kind] !== undefined) {
      const token = await this._secretFor(kind).catch(() => null);
      return this._clientFactory(kind, token, project);
    }
    let token;
    try {
      token = await this.credentialStore.read(kind, this.registry.state.credentialMeta?.[kind] ?? null);
    } catch {
      token = null;
    }
    if (!token) return null;
    const cacheKey = `${kind}:${String(token).slice(-6)}`;
    if (!this._clients.has(cacheKey)) this._clients.set(cacheKey, this._clientFactory(kind, token, project));
    return this._clients.get(cacheKey);
  }

  async getFeishuProjectClient(projectId = null) {
    void projectId;
    try {
      return await this._getClient('feishuProject');
    } catch {
      return null;
    }
  }

  async getDocClient() {
    try {
      return await this._getClient('feishuDoc');
    } catch {
      return null;
    }
  }

  async getReviewClient(projectId) {
    const project = this.registry.state.projects.find((item) => item.id === projectId);
    if (!project) return null;
    if (project.platform === 'yunxiao') {
      const client = await this._getClient('yunxiao', project);
      if (!client) return null;
      const repoFull = project.repo ?? '';
      const repoName = repoFull.includes('/') ? repoFull.split('/').pop() : repoFull;
      return {
        platform: 'yunxiao',
        client,
        orgId: project.org ?? repoFull.split('/')[0] ?? null,
        repo: repoFull,
        repoName,
      };
    }
    if (project.platform === 'github') {
      const client = await this._getClient('github', project);
      if (!client) return null;
      const [owner, repoName] = String(project.repo ?? '').split('/');
      return { platform: 'github', client, owner: owner ?? project.org ?? null, repoName: repoName ?? null };
    }
    return null;
  }

  /* -------------------------------------------------------------- iterations */

  async createIteration(input = {}) {
    const state = this.registry.state;
    const project = this._requireProject(state, input.projectId);
    const workItemId = String(input.workItemId ?? '').trim();
    const title = String(input.title ?? '').trim();
    const prdUrl = String(input.prdUrl ?? '').trim();
    if (!workItemId) throw new StoryPilotError('invalid_story', '请选择一条飞书需求');
    if (!title) throw new StoryPilotError('invalid_story', '需求标题不能为空');
    if (!/^https?:\/\//.test(prdUrl)) throw new StoryPilotError('invalid_prd', 'PRD 必须是可访问的飞书云文档链接');
    if (!project.binding) throw new StoryPilotError('binding_missing', '请先在项目设置中配置飞书绑定，再创建迭代');
    if (project.platform === 'unsupported')
      throw new StoryPilotError('platform_unsupported', '远端平台不受支持，不能启动需要自动提交 MR / PR 的迭代');
    if (!project.trellisOk) throw new StoryPilotError('trellis_missing', '项目缺少 Trellis 能力，无法启动迭代');
    const defaults = { ...defaultProjectDefaults(), ...(project.defaults ?? {}) };
    const projectApifox = normalizeProjectApifox(project.apifox);
    // Agent, branches, prefixes, reference files and Mock sample are project-level settings:
    // iterations inherit them at creation instead of asking for them again in the wizard.
    const agent = defaults.agent;
    const agents = await this._probeAgents().catch(() => this._agentsCache);
    this._agentsCache = agents;
    const chosen = agents.find((item) => item.kind === agent);
    if (!chosen || !chosen.available) throw new StoryPilotError('agent_unavailable', `所选 Agent 当前不可用：${agent}`);
    const probe = await this.git.probe(project.path).catch(() => null);
    const branches = probe?.branches ?? project.branches ?? [];
    const developmentBranch = String(input.developmentBranch ?? '').trim();
    if (!developmentBranch) throw new StoryPilotError('invalid_branch', '请选择开发主分支');
    if (!branches.includes(developmentBranch))
      throw new StoryPilotError('branch_missing', `开发主分支不存在：${developmentBranch}`);
    const targetBranch = String(defaults.targetBranch ?? 'qa').trim();
    if (!targetBranch) throw new StoryPilotError('invalid_branch', '请确认提测目标分支');
    const mockPrefix = String(defaults.apiMockPrefix ?? '/mock/');
    const realPrefix = String(defaults.apiRealPrefix ?? '/api/');
    if (!mockPrefix.startsWith('/')) throw new StoryPilotError('invalid_prefix', 'Mock 前缀必须以 / 开头');
    if (!realPrefix.startsWith('/')) throw new StoryPilotError('invalid_prefix', '真实前缀必须以 / 开头');
    if (
      state.iterations.some(
        (iteration) =>
          iteration.projectId === project.id &&
          iteration.status === 'active' &&
          iteration.developmentBranch === developmentBranch,
      )
    ) {
      throw new StoryPilotError('branch_conflict', '同一项目与开发主分支同一时间只允许一个活跃迭代');
    }
    if (
      state.iterations.some(
        (iteration) =>
          iteration.projectId === project.id && iteration.workItemId === workItemId && iteration.status === 'active',
      )
    ) {
      throw new StoryPilotError('story_conflict', '该需求在此项目中已有未结束的迭代');
    }
    const apiSource = ['apifox', 'yunxiao', 'local-md', 'feishu-doc', 'infer'].includes(input.apiSource)
      ? input.apiSource
      : null;
    if (!apiSource) throw new StoryPilotError('invalid_source', '请选择一个 API 主数据来源');
    let apiLocation = input.apiLocation ? String(input.apiLocation).trim() : '';
    const apiLink = input.apiLink ? String(input.apiLink).trim() : '';
    if (apiSource === 'apifox') {
      if (!projectApifox.projectId) {
        throw new StoryPilotError('apifox_unconfigured', '请先在项目设置的 Apifox MCP 中配置访问令牌与 Apifox 项目');
      }
      if (!apiLocation) {
        apiLocation = projectApifox.projectName
          ? `${projectApifox.projectName}（#${projectApifox.projectId}）`
          : `Apifox #${projectApifox.projectId}`;
      }
    }
    if (apiSource !== 'infer' && !apiLocation && !apiLink) {
      throw new StoryPilotError(
        'invalid_location',
        apiSource === 'apifox' ? '请填写连接器与范围' : '请填写文档链接或文件定位',
      );
    }
    const apiMode = input.apiMode === 'real' ? 'real' : 'mock';
    const referenceFiles = normalizeReferenceFiles(defaults.referenceFiles ?? []);
    for (const ref of referenceFiles) {
      const resolved = path.isAbsolute(ref) ? ref : path.resolve(project.path, ref);
      try {
        await fsp.access(resolved, fs.constants.R_OK);
      } catch {
        throw new StoryPilotError('reference_missing', `参考文件不存在或不可读：${ref}`);
      }
    }
    // PRD snapshot through the Feishu doc adapter.
    const docClient = await this.getDocClient();
    if (!docClient || typeof docClient.fetchDocument !== 'function') {
      throw new StoryPilotError('connector_unconfigured', NOT_CONFIGURED_MESSAGES.feishuDoc);
    }
    let prd;
    try {
      const doc = await docClient.fetchDocument({ url: prdUrl });
      prd = {
        url: prdUrl,
        token: doc.token ?? null,
        title: doc.title ?? null,
        sha256: doc.sha256 ?? '',
        content: doc.content ?? '',
        fetchedAt: doc.fetchedAt ?? this._nowIso(),
      };
    } catch (error) {
      if (error instanceof StoryPilotError) throw error;
      throw new StoryPilotError('prd_unreachable', `PRD 读取失败：${sanitizeMessage(error?.message ?? error)}`);
    }

    const existingForStory = state.iterations.filter(
      (iteration) => iteration.projectId === project.id && iteration.workItemId === workItemId,
    );
    const revision = existingForStory.reduce((max, iteration) => Math.max(max, iteration.revision ?? 1), 0) + 1;
    const storyKey = revision > 1 ? `${workItemId}-r${revision}` : workItemId;
    const baseId = `it-${storyKey}`;
    const id = state.iterations.some((iteration) => iteration.id === baseId)
      ? `it-${storyKey}-${randomId('x').slice(-4)}`
      : baseId;

    const baseline = resolveSelfCheckBaseline({
      state,
      projectPath: project.path,
      maxRounds: state.settings.selfCheckMaxRounds ?? this.config.selfCheckMaxRounds,
    });
    const skills = effectiveSkillRefs(state.skillState ?? {});
    const config = {
      agent,
      developmentBranch,
      targetBranch,
      apiSource,
      apiSourceLabel: API_SOURCE_LABELS[apiSource],
      apiLocation: apiLocation || null,
      apiLink: apiLink || null,
      apiMode,
      mockPrefix,
      realPrefix,
      referenceFiles,
      apifoxProjectId: projectApifox.projectId,
      apifoxProjectName: projectApifox.projectName,
      apifoxBranch: projectApifox.branch,
      skills,
      selfCheck: baseline,
      connectorId: project.binding.connectorId,
      projectKey: project.binding.projectKey,
      devNodeId: project.binding.devNodeId,
    };
    const createdAt = this._nowIso();
    let created;
    await this.registry.mutate((draft) => {
      const target = this._requireProject(draft, project.id);
      created = {
        id,
        projectId: target.id,
        projectTitle: target.title,
        storyKey,
        revision,
        workItemId,
        workItemType: 'story',
        title,
        url: input.url
          ? String(input.url)
          : `https://project.feishu.cn/${target.binding?.projectSimpleName ?? target.binding?.projectKey ?? 'project'}/story/detail/${workItemId}`,
        prd,
        agent,
        status: 'active',
        stage: 'clarify',
        blockedReason: null,
        createdAt,
        updatedAt: createdAt,
        startedAt: createdAt,
        finishedAt: null,
        developmentBranch,
        targetBranch,
        config,
        tasks: [],
        stages: {},
        validationBranch: null,
        validationCommit: null,
        recovery: null,
        submit: null,
        jobs: {},
      };
      draft.iterations.push(created);
    });
    try {
      await this.logStore.ensureGitignore(project.path);
    } catch (error) {
      this.logger?.warn?.(`[feishu-story-pilot] ensureGitignore failed: ${sanitizeMessage(error?.message ?? error)}`);
    }
    try {
      await this.logStore.writeIteration(project.path, this._logDirFor(created), {
        schemaVersion: 1,
        storyId: created.workItemId,
        iterationId: created.id,
        status: created.status,
        stage: created.stage,
        config: created.config,
        createdAt,
        updatedAt: createdAt,
        branch: created.developmentBranch,
      });
    } catch {
      /* iteration log is best effort at creation */
    }
    await this.runner.startClarify(id);
    return this._iterationView(this._requireIteration(this.registry.state, id));
  }

  async cancelIteration(id) {
    let updated;
    await this.registry.mutate((draft) => {
      const iteration = this._requireIteration(draft, id);
      if (iteration.status !== 'active') throw new StoryPilotError('iteration_closed', '迭代已结束，无法取消');
      iteration.status = 'cancelled';
      iteration.finishedAt = this._nowIso();
      iteration.updatedAt = this._nowIso();
      for (const stage of Object.values(iteration.stages ?? {})) {
        if (stage && ['running', 'waiting'].includes(stage.status)) {
          stage.status = 'interrupted';
          stage.gate = stage.gate === 'passed' ? 'passed' : 'blocked';
        }
      }
      for (const task of iteration.tasks ?? []) {
        if (task.execution && ['running', 'queued', 'reworking'].includes(task.execution.status))
          task.execution.status = 'interrupted';
        if (task.selfCheck && task.selfCheck.status === 'running') task.selfCheck.status = 'interrupted';
      }
      for (const job of Object.values(iteration.jobs ?? {}))
        if (job && ['queued', 'running'].includes(job.status)) job.status = 'interrupted';
      updated = iteration;
    });
    return this._iterationView(updated);
  }

  async getIteration(id) {
    return this._iterationView(this._requireIteration(this.registry.state, id));
  }

  /* -------------------------------------------------------------- clarify gates */

  async startClarify(iterationId) {
    await this.runner.startClarify(iterationId);
    return this._iterationView(this._requireIteration(this.registry.state, iterationId));
  }

  async reworkClarify(iterationId) {
    await this.runner.startClarify(iterationId, { rework: true });
    return this._iterationView(this._requireIteration(this.registry.state, iterationId));
  }

  async updateTask(iterationId, taskId, patch = {}) {
    let updated;
    await this.registry.mutate((draft) => {
      const iteration = this._requireIteration(draft, iterationId);
      if (iteration.stages.clarify?.status === 'passed') {
        throw new StoryPilotError('clarify_locked', '任务清单已冻结；工作区改动请通过验收反馈提交');
      }
      const task = this._requireTask(iteration, taskId);
      if (task.approval === 'approved' && !task.unlocked) {
        throw new StoryPilotError('task_locked', `${taskId} 已通过并锁定，请先解锁再修改`);
      }
      const next = { ...patch };
      if (next.title !== undefined && !String(next.title).trim())
        throw new StoryPilotError('invalid_task', '任务标题不能为空');
      if (
        next.estimateHours !== undefined &&
        (!Number.isFinite(Number(next.estimateHours)) || Number(next.estimateHours) <= 0)
      ) {
        throw new StoryPilotError('invalid_task', '预估工时必须大于 0');
      }
      if (next.verificationPoints !== undefined) {
        if (
          !Array.isArray(next.verificationPoints) ||
          next.verificationPoints.map((p) => String(p).trim()).filter(Boolean).length === 0
        ) {
          throw new StoryPilotError('invalid_task', '至少保留一条验证点');
        }
        next.verificationPoints = next.verificationPoints.map((p) => String(p).trim()).filter(Boolean);
      }
      if (next.basePrompt !== undefined && !String(next.basePrompt).trim())
        throw new StoryPilotError('invalid_task', '基础提示词不能为空');
      if (next.title !== undefined) next.title = String(next.title).trim();
      if (next.basePrompt !== undefined) next.basePrompt = String(next.basePrompt).trim();
      if (next.estimateHours !== undefined) next.estimateHours = Number(next.estimateHours);
      const allowed = [
        'title',
        'goal',
        'types',
        'scope',
        'nonGoals',
        'description',
        'verificationPoints',
        'estimateHours',
        'needsDesign',
        'basePrompt',
        'dependencies',
      ];
      for (const key of allowed) {
        if (next[key] !== undefined) task[key] = next[key];
      }
      task.version = (task.version ?? 1) + 1;
      task.approval = 'pending';
      task.unlocked = false;
      task.needsUnlock = null;
      task.rejectionFeedback = null;
      iteration.updatedAt = this._nowIso();
      updated = iteration;
    });
    return this._iterationView(updated);
  }

  async approveTask(iterationId, taskId) {
    let beginParallel = false;
    let updated;
    await this.registry.mutate((draft) => {
      const iteration = this._requireIteration(draft, iterationId);
      if (iteration.stages.clarify?.status === 'passed') throw new StoryPilotError('clarify_locked', '任务清单已冻结');
      const task = this._requireTask(iteration, taskId);
      if (task.approval === 'rejected')
        throw new StoryPilotError('task_rejected', `${taskId} 已退回修改，请先重新拆解或编辑后再审批`);
      if (task.approval !== 'approved') {
        task.approval = 'approved';
        task.rejectionFeedback = null;
        task.needsUnlock = null;
        task.unlocked = false;
      }
      if (iteration.tasks.every((item) => item.approval === 'approved')) {
        this._freezeClarify(iteration);
        beginParallel = true;
      }
      iteration.updatedAt = this._nowIso();
      updated = iteration;
    });
    if (beginParallel) await this._beginParallel(iterationId);
    return this._iterationView(this._requireIteration(this.registry.state, iterationId) ?? updated);
  }

  async rejectTask(iterationId, taskId, feedback) {
    const text = String(feedback ?? '').trim();
    if (!text) throw new StoryPilotError('feedback_required', '退回修改时必须填写修改意见');
    let updated;
    await this.registry.mutate((draft) => {
      const iteration = this._requireIteration(draft, iterationId);
      if (iteration.stages.clarify?.status === 'passed') throw new StoryPilotError('clarify_locked', '任务清单已冻结');
      const task = this._requireTask(iteration, taskId);
      if (task.approval === 'approved' && !task.unlocked)
        throw new StoryPilotError('task_locked', `${taskId} 已通过并锁定，请先解锁再退回`);
      task.approval = 'rejected';
      task.rejectionFeedback = text;
      task.unlocked = false;
      iteration.updatedAt = this._nowIso();
      updated = iteration;
    });
    return this._iterationView(updated);
  }

  async unlockTask(iterationId, taskId) {
    let updated;
    await this.registry.mutate((draft) => {
      const iteration = this._requireIteration(draft, iterationId);
      if (iteration.stages.clarify?.status === 'passed')
        throw new StoryPilotError('clarify_locked', '任务清单已冻结，无法解锁');
      const task = this._requireTask(iteration, taskId);
      if (task.approval !== 'approved')
        throw new StoryPilotError('not_approved', `${taskId} 当前不是已通过状态，无需解锁`);
      task.approval = 'pending';
      task.unlocked = true;
      task.needsUnlock = null;
      iteration.updatedAt = this._nowIso();
      updated = iteration;
    });
    return this._iterationView(updated);
  }

  async approveAllTasks(iterationId) {
    let beginParallel = false;
    let updated;
    await this.registry.mutate((draft) => {
      const iteration = this._requireIteration(draft, iterationId);
      if (iteration.stages.clarify?.status === 'passed') throw new StoryPilotError('clarify_locked', '任务清单已冻结');
      if (iteration.tasks.some((task) => task.approval === 'rejected')) {
        throw new StoryPilotError('task_rejected', '存在已退回任务，请先重新拆解或编辑后再审批');
      }
      for (const task of iteration.tasks) if (task.approval !== 'approved') task.approval = 'approved';
      this._freezeClarify(iteration);
      beginParallel = true;
      iteration.updatedAt = this._nowIso();
      updated = iteration;
    });
    if (beginParallel) await this._beginParallel(iterationId);
    return clone(
      updated
        ? this._iterationView(updated)
        : this._iterationView(this._requireIteration(this.registry.state, iterationId)),
    );
  }

  _freezeClarify(iteration) {
    const previous = iteration.stages.clarify ?? { key: 'clarify', files: [], round: 1 };
    iteration.stages.clarify = {
      ...previous,
      key: 'clarify',
      status: 'passed',
      gate: 'passed',
      finishedAt: this._nowIso(),
      error: null,
      summary: '全部任务通过并冻结，任务清单版本与基础提示词已锁定。',
    };
    const hasDesign = iteration.tasks.some((task) => task.needsDesign);
    iteration.stage = hasDesign ? 'design' : 'api';
    iteration.blockedReason = null;
  }

  async _beginParallel(iterationId) {
    const iteration = this._requireIteration(this.registry.state, iterationId);
    await Promise.all([this.runner.startDesign(iterationId), this.runner.startApi(iterationId)]);
    // Stage indicator: design lane if any design task, else api.
    void iteration;
    return this._iterationView(this._requireIteration(this.registry.state, iterationId));
  }

  /* -------------------------------------------------------------- design gates */

  async submitDesignFeedback(iterationId, text) {
    const feedback = String(text ?? '').trim();
    if (!feedback) throw new StoryPilotError('feedback_required', '请填写修改说明，或直接在 Artideck 中标注');
    const iteration = this._requireIteration(this.registry.state, iterationId);
    const stage = iteration.stages.design;
    if (!stage || stage.status === 'skipped')
      throw new StoryPilotError('stage_unavailable', '当前迭代没有页面设计阶段');
    if (stage.status === 'passed')
      throw new StoryPilotError('stage_passed', '页面设计已全部通过并冻结，不能再提交修改说明');
    await this.runner.startDesign(iterationId, { feedback });
    return this._iterationView(this._requireIteration(this.registry.state, iterationId));
  }

  async approveDesign(iterationId, taskId) {
    let allApproved = false;
    await this.registry.mutate((draft) => {
      const iteration = this._requireIteration(draft, iterationId);
      const stage = iteration.stages.design;
      if (!stage || stage.status === 'skipped')
        throw new StoryPilotError('stage_unavailable', '当前迭代没有页面设计阶段');
      if (stage.status === 'passed') return;
      const design = (stage.designs ?? []).find((item) => item.taskId === taskId);
      if (!design) throw new StoryPilotError('design_not_found', `没有找到 ${taskId} 的设计稿`);
      design.approved = true;
      design.approvedAt = this._nowIso();
      iteration.updatedAt = this._nowIso();
      if ((stage.designs ?? []).length > 0 && (stage.designs ?? []).every((item) => item.approved)) {
        stage.status = 'passed';
        stage.gate = 'passed';
        stage.finishedAt = this._nowIso();
        stage.summary = '全部页面设计已通过，设计产物已冻结。';
        allApproved = true;
      }
    });
    if (allApproved) await this.runner.onParallelGatePassed(iterationId);
    return this._iterationView(this._requireIteration(this.registry.state, iterationId));
  }

  /* -------------------------------------------------------------- api gates */

  async submitApiFeedback(iterationId, text) {
    const feedback = String(text ?? '').trim();
    if (!feedback) throw new StoryPilotError('feedback_required', '请填写修改说明');
    const iteration = this._requireIteration(this.registry.state, iterationId);
    const stage = iteration.stages.api;
    if (!stage || stage.status === 'skipped')
      throw new StoryPilotError('stage_unavailable', '当前迭代没有 API 实现阶段');
    if (
      stage.status === 'passed' &&
      ['implement', 'accept', 'self-check', 'recovery', 'submit'].includes(iteration.stage)
    ) {
      throw new StoryPilotError('stage_passed', 'API 实现已通过并进入后续阶段，不能再重新生成');
    }
    await this.runner.startApi(iterationId, { feedback, rerun: true });
    return this._iterationView(this._requireIteration(this.registry.state, iterationId));
  }

  async answerApiQuestions(iterationId, answers) {
    if (!Array.isArray(answers) || answers.length === 0)
      throw new StoryPilotError('answers_required', '请至少回答一个未决问题');
    let prepared;
    await this.registry.mutate((draft) => {
      const iteration = this._requireIteration(draft, iterationId);
      const stage = iteration.stages.api;
      if (!stage) throw new StoryPilotError('stage_unavailable', '当前迭代没有 API 实现阶段');
      const normalized = [];
      for (const answer of answers) {
        const question = (stage.questions ?? []).find((item) => item.id === answer?.questionId);
        if (!question) throw new StoryPilotError('question_not_found', `未决问题不存在：${answer?.questionId}`);
        const text = String(answer?.answer ?? '').trim();
        if (!text) throw new StoryPilotError('answers_required', '回答不能为空');
        question.status = 'answered';
        question.answer = text;
        normalized.push({ questionId: question.id, question: question.question, answer: text });
      }
      iteration.updatedAt = this._nowIso();
      prepared = normalized;
    });
    await this.runner.startApi(iterationId, { answers: prepared, rerun: true });
    return this._iterationView(this._requireIteration(this.registry.state, iterationId));
  }

  /* -------------------------------------------------------------- implementation */

  async syncFeishuTasks(iterationId) {
    await this.runner.syncFeishuTasks(iterationId);
    return this._iterationView(this._requireIteration(this.registry.state, iterationId));
  }

  async startImplementation(iterationId) {
    const iteration = this._requireIteration(this.registry.state, iterationId);
    if (!['implement', 'accept'].includes(iteration.stage))
      throw new StoryPilotError('stage_unavailable', '尚未进入需求实现阶段');
    if (iteration.stages.sync && iteration.stages.sync.status !== 'passed') {
      // A previous sync failed (e.g. unresolved merge conflict); retry it before implementation.
      await this.runner.retrySync(iterationId);
      return this._iterationView(this._requireIteration(this.registry.state, iterationId));
    }
    let queued = false;
    await this.registry.mutate((draft) => {
      const current = this._requireIteration(draft, iterationId);
      for (const task of current.tasks) {
        const execution = task.execution ?? {};
        if (execution.status === 'implemented') continue;
        if (!execution.branch) {
          const n = String((task.index ?? 0) + 1).padStart(2, '0');
          task.execution = {
            ...execution,
            branch: `story/${current.storyKey}/task-${n}`,
            worktree: `${this.git.worktreesRootFor(this._projectForIteration(current))}/wt-story-${current.storyKey}-task-${n}`,
            status: 'queued',
          };
        } else if (!['running', 'reworking'].includes(execution.status)) {
          task.execution = { ...execution, status: 'queued', error: null };
        }
        queued = true;
      }
      const stage = current.stages.implement ?? { key: 'implement', files: [], round: 1 };
      current.stages.implement = {
        ...stage,
        key: 'implement',
        status: queued ? 'running' : (stage.status ?? 'running'),
        gate: 'pending',
        error: null,
      };
      current.stage = 'implement';
      current.blockedReason = null;
    });
    if (queued) {
      const runner = this.runner;
      if (typeof runner.startImplementation === 'function') await runner.startImplementation(iterationId);
      else runner._launchTaskQueue(iterationId);
    } else {
      await this.runner._maybeFinishImplementation(iterationId);
    }
    return this._iterationView(this._requireIteration(this.registry.state, iterationId));
  }

  async retryTask(iterationId, taskId) {
    const iteration = this._requireIteration(this.registry.state, iterationId);
    const task = this._requireTask(iteration, taskId);
    if (!task.execution)
      throw new StoryPilotError('task_not_ready', `${taskId} 尚未获得执行上下文（先完成任务清单审批与阶段同步）`);
    await this.runner.retryTask(iterationId, taskId);
    return this._iterationView(this._requireIteration(this.registry.state, iterationId));
  }

  /* -------------------------------------------------------------- acceptance */

  async startAcceptance(iterationId) {
    const iteration = this._requireIteration(this.registry.state, iterationId);
    if (!iteration.tasks.every((task) => task.execution?.status === 'implemented')) {
      throw new StoryPilotError('not_implemented', '还有任务未达到「已实现」，暂时不能创建验证分支');
    }
    if (!iteration.validationBranch) {
      await this.runner._finalizeValidation(iterationId);
    }
    return this._iterationView(this._requireIteration(this.registry.state, iterationId));
  }

  async submitAcceptance(iterationId, taskId, passed, feedback) {
    let rejectedFeedback = null;
    let allAccepted = false;
    let updated;
    await this.registry.mutate((draft) => {
      const iteration = this._requireIteration(draft, iterationId);
      if (iteration.stage !== 'accept' && iteration.stages.accept?.status !== 'waiting') {
        throw new StoryPilotError('stage_unavailable', '当前不在实现验收阶段');
      }
      if (iteration.stages.accept?.status === 'passed')
        throw new StoryPilotError('stage_passed', '验收已全部通过并进入自检与合入');
      const task = this._requireTask(iteration, taskId);
      if (!task.execution || task.execution.status !== 'implemented') {
        throw new StoryPilotError('task_not_ready', `${taskId} 尚未实现完成，不能验收`);
      }
      if (passed) {
        task.acceptance = { status: 'passed', feedback: null, decidedAt: this._nowIso() };
      } else {
        const text = String(feedback ?? '').trim();
        if (!text) throw new StoryPilotError('feedback_required', '验证不通过时必须填写反馈');
        task.acceptance = { status: 'rejected', feedback: text, decidedAt: this._nowIso() };
        task.execution = { ...task.execution, status: 'reworking', error: null };
        rejectedFeedback = text;
      }
      iteration.updatedAt = this._nowIso();
      if (iteration.tasks.every((item) => item.acceptance?.status === 'passed')) {
        const accept = iteration.stages.accept ?? { key: 'accept', files: [], round: 1 };
        iteration.stages.accept = {
          ...accept,
          key: 'accept',
          status: 'passed',
          gate: 'passed',
          finishedAt: this._nowIso(),
          error: null,
          summary: '全部任务验收通过。',
        };
        const baseline = iteration.config.selfCheck ?? { source: 'builtin', maxRounds: this.config.selfCheckMaxRounds };
        iteration.stages['self-check'] = {
          key: 'self-check',
          status: 'waiting',
          gate: 'waiting',
          round: Math.max(1, iteration.stages['self-check']?.round ?? 1),
          startedAt: this._nowIso(),
          finishedAt: null,
          files: [],
          summary: '验收全部通过，等待你配置任务级自检并手动触发。',
        };
        iteration.stage = 'self-check';
        iteration.blockedReason = null;
        for (const item of iteration.tasks) {
          if (!item.selfCheck) {
            item.selfCheck = {
              prompt: null,
              source: baseline.source ?? 'project',
              maxRounds: baseline.maxRounds ?? this.config.selfCheckMaxRounds,
              status: 'not_started',
              rounds: [],
              residual: [],
              behaviorChanged: false,
            };
          }
        }
        allAccepted = true;
      }
      updated = iteration;
    });
    if (allAccepted) {
      const iteration = updated ?? this._requireIteration(this.registry.state, iterationId);
      await this._notifyFor(
        iteration,
        'self-check',
        'waiting',
        '自检与合入待触发',
        `${iteration.projectTitle} / ${iteration.title}：验收已全部通过，配置任务级自检后手动开始`,
        '去自检',
      );
    } else if (rejectedFeedback !== null) {
      await this.runner.reworkTask(iterationId, taskId, rejectedFeedback);
    }
    return this._iterationView(this._requireIteration(this.registry.state, iterationId));
  }

  /* -------------------------------------------------------------- self-check */

  async saveTaskSelfCheck(iterationId, taskId, prompt) {
    let updated;
    await this.registry.mutate((draft) => {
      const iteration = this._requireIteration(draft, iterationId);
      const task = this._requireTask(iteration, taskId);
      const baseline = iteration.config.selfCheck ?? { source: 'builtin', maxRounds: this.config.selfCheckMaxRounds };
      const normalized = normalizeSelfCheckPrompt(prompt);
      task.selfCheck = {
        ...(task.selfCheck ?? {
          source: baseline.source ?? 'project',
          maxRounds: baseline.maxRounds ?? this.config.selfCheckMaxRounds,
          status: 'not_started',
          rounds: [],
          residual: [],
          behaviorChanged: false,
        }),
        prompt: normalized || null,
        source: normalized ? 'task' : (baseline.source ?? 'project'),
        maxRounds: baseline.maxRounds ?? this.config.selfCheckMaxRounds,
        status: task.selfCheck?.status ?? 'not_started',
      };
      iteration.updatedAt = this._nowIso();
      updated = iteration;
    });
    return this._iterationView(updated);
  }

  async startSelfCheck(iterationId, taskId) {
    await this.runner.startSelfCheck(iterationId, taskId);
    return this._iterationView(this._requireIteration(this.registry.state, iterationId));
  }

  /**
   * Retry a node's stage-level error (blocked / failed / interrupted) after its cause was fixed.
   * Review/acceptance feedback keeps its own flows; this is the explicit recovery entry point.
   */
  async retryStage(iterationId, node) {
    const iteration = this._requireIteration(this.registry.state, iterationId);
    if (iteration.status !== 'active') throw new StoryPilotError('iteration_closed', '迭代已结束，无法重试');
    const stage = iteration.stages?.[node];
    const status = stage?.status ?? 'not_started';
    const retryable = ['blocked', 'failed', 'interrupted'].includes(status);
    const requireError = (label) => {
      if (!retryable) throw new StoryPilotError('stage_not_retryable', `${label}当前没有需要重试的阻塞错误`);
    };
    switch (node) {
      case 'clarify':
        requireError('需求澄清');
        await this.runner.startClarify(iterationId);
        break;
      case 'design':
        requireError('页面设计');
        await this.runner.startDesign(iterationId, { feedback: '' });
        break;
      case 'api':
        requireError('API 实现');
        await this.runner.startApi(iterationId, { feedback: '', answers: [], rerun: false });
        break;
      case 'implement': {
        const syncErr = ['failed', 'interrupted'].includes(iteration.stages.sync?.status ?? '');
        if (!retryable && !syncErr) {
          throw new StoryPilotError('stage_not_retryable', '需求实现当前没有需要重试的阻塞错误');
        }
        const busy = iteration.tasks.some((task) =>
          ['running', 'queued', 'reworking'].includes(task.execution?.status ?? ''),
        );
        if (status === 'running' || busy) {
          throw new StoryPilotError('stage_running', '需求实现正在运行，无需重试');
        }
        return await this.startImplementation(iterationId);
      }
      case 'accept':
        requireError('实现验收');
        if (!iteration.tasks.every((task) => task.execution?.status === 'implemented')) {
          throw new StoryPilotError('not_implemented', '还有任务未达到「已实现」，不能重试验收');
        }
        if (!iteration.validationBranch) await this.runner._finalizeValidation(iterationId);
        else await this.runner._refreshValidation(iterationId);
        break;
      case 'self-check':
        requireError('自检与合入');
        await this.runner.startSelfCheck(iterationId);
        break;
      case 'recovery': {
        requireError('Mock 回收');
        if (iteration.recovery?.action === 'docs') {
          const input = iteration.recovery?.lastInput;
          if (!input) throw new StoryPilotError('recovery_input_missing', '上次回收配置未保存，请重新选择文档后重试');
          await this.recoveryConfigureDocs(iterationId, input);
        } else {
          await this.recoverySwitchPrefix(iterationId);
        }
        break;
      }
      default:
        throw new StoryPilotError('stage_not_retryable', `节点 ${node} 不支持节点级重试`);
    }
    return this._iterationView(this._requireIteration(this.registry.state, iterationId));
  }

  /* -------------------------------------------------------------- recovery / submit */

  async recoverySwitchPrefix(iterationId) {
    const iteration = this._requireIteration(this.registry.state, iterationId);
    if (iteration.stage !== 'recovery') throw new StoryPilotError('stage_unavailable', '当前不在 Mock 回收阶段');
    if (iteration.recovery?.status === 'skipped')
      throw new StoryPilotError('recovery_skipped', '已跳过 Mock 回收，不能再修改');
    if (iteration.recovery?.status === 'approved' || iteration.stages.recovery?.status === 'passed') {
      throw new StoryPilotError('stage_passed', 'Mock 回收已通过，进入完成提测');
    }
    await this.runner.recoverySwitchPrefix(iterationId);
    return this._iterationView(this._requireIteration(this.registry.state, iterationId));
  }

  async recoveryConfigureDocs(iterationId, input = {}) {
    const iteration = this._requireIteration(this.registry.state, iterationId);
    if (iteration.stage !== 'recovery') throw new StoryPilotError('stage_unavailable', '当前不在 Mock 回收阶段');
    if (iteration.recovery?.status === 'skipped')
      throw new StoryPilotError('recovery_skipped', '已跳过 Mock 回收，不能重新配置');
    if (iteration.recovery?.status === 'approved' || iteration.stages.recovery?.status === 'passed') {
      throw new StoryPilotError('stage_passed', 'Mock 回收已通过，进入完成提测');
    }
    const apiSource = input.apiSource;
    if (!['apifox', 'yunxiao', 'local-md', 'feishu-doc', 'infer'].includes(apiSource))
      throw new StoryPilotError('invalid_source', '请选择 API 文档来源');
    const apiLocation = input.apiLocation ? String(input.apiLocation).trim() : '';
    const apiLink = input.apiLink ? String(input.apiLink).trim() : '';
    if (apiSource !== 'infer' && apiSource !== 'apifox' && !apiLocation && !apiLink) {
      throw new StoryPilotError('invalid_location', '请填写文档链接或文件定位');
    }
    if (apiSource === 'apifox' && !apiLocation && !apiLink)
      throw new StoryPilotError('invalid_location', '请填写连接器与范围');
    await this.runner.recoveryConfigureDocs(iterationId, {
      apiSource,
      apiLocation: apiLocation || null,
      apiLink: apiLink || null,
    });
    return this._iterationView(this._requireIteration(this.registry.state, iterationId));
  }

  async approveRecovery(iterationId) {
    let updated;
    await this.registry.mutate((draft) => {
      const iteration = this._requireIteration(draft, iterationId);
      if (iteration.stage !== 'recovery') throw new StoryPilotError('stage_unavailable', '当前不在 Mock 回收阶段');
      if (!iteration.recovery || iteration.recovery.status === 'skipped') {
        throw new StoryPilotError('recovery_skipped', '已跳过 Mock 回收，不能审批通过');
      }
      if (iteration.recovery.status !== 'done') {
        throw new StoryPilotError('recovery_not_ready', 'Mock 回收尚未执行，请先选择场景或直接跳过');
      }
      iteration.recovery = { ...iteration.recovery, status: 'approved', updatedAt: this._nowIso() };
      const stage = iteration.stages.recovery ?? { key: 'recovery', files: [], round: 0 };
      iteration.stages.recovery = {
        ...stage,
        key: 'recovery',
        status: 'passed',
        gate: 'passed',
        finishedAt: this._nowIso(),
        error: null,
        summary: iteration.recovery.summary ?? 'Mock 回收已通过。',
      };
      this._enterSubmit(iteration);
      iteration.updatedAt = this._nowIso();
      updated = iteration;
    });
    return this._iterationView(updated);
  }

  async skipRecovery(iterationId) {
    let updated;
    await this.registry.mutate((draft) => {
      const iteration = this._requireIteration(draft, iterationId);
      if (
        iteration.recovery?.status === 'skipped' &&
        (iteration.stage === 'recovery' || iteration.stage === 'submit')
      ) {
        // Idempotent: skipping again keeps the recorded skip and ensures submit is reachable.
        this._enterSubmit(iteration);
        iteration.updatedAt = this._nowIso();
        updated = iteration;
        return;
      }
      if (iteration.stage !== 'recovery') throw new StoryPilotError('stage_unavailable', '当前不在 Mock 回收阶段');
      if (iteration.stages.recovery?.status === 'passed' || iteration.recovery?.status === 'approved') {
        throw new StoryPilotError('stage_passed', 'Mock 回收已通过，不能跳过');
      }
      iteration.recovery = {
        ...(iteration.recovery ?? {}),
        status: 'skipped',
        action: null,
        updatedAt: this._nowIso(),
      };
      const stage = iteration.stages.recovery ?? { key: 'recovery', files: [], round: 0 };
      iteration.stages.recovery = {
        ...stage,
        key: 'recovery',
        status: 'skipped',
        gate: 'skipped',
        skipReason: '用户跳过 Mock 回收阶段',
        finishedAt: this._nowIso(),
        summary: '已跳过本阶段；跳过状态会写入日志与 MR 描述。',
      };
      this._enterSubmit(iteration);
      iteration.updatedAt = this._nowIso();
      updated = iteration;
    });
    return this._iterationView(updated);
  }

  _enterSubmit(iteration) {
    const stage = iteration.stages.submit ?? { key: 'submit', files: [], round: 0 };
    iteration.stages.submit = {
      ...stage,
      key: 'submit',
      status: 'waiting',
      gate: 'waiting',
      round: Math.max(1, stage.round ?? 1),
      startedAt: this._nowIso(),
      finishedAt: this._nowIso(),
      error: null,
      summary: '开发主分支已包含全部任务与 Trellis 文件，等待创建 MR / PR。',
    };
    iteration.submit = {
      status: 'pending',
      mr: iteration.submit?.mr ?? null,
      checks: { clean: true, push: true, api: true, target: true },
      updatedAt: this._nowIso(),
    };
    iteration.stage = 'submit';
    iteration.blockedReason = null;
  }

  async createMr(iterationId) {
    const iteration = this._requireIteration(this.registry.state, iterationId);
    if (iteration.submit?.mr) {
      // Same source/target pair already has an open MR/PR: reuse it instead of creating another.
      return this._iterationView(iteration);
    }
    if (iteration.stage !== 'submit') {
      throw new StoryPilotError('stage_unavailable', '当前还不能创建 MR / PR');
    }
    if (iteration.stages.submit?.status !== 'waiting' && iteration.submit?.status !== 'failed') {
      throw new StoryPilotError('stage_unavailable', '当前还不能创建 MR / PR');
    }
    await this.runner.createMr(iterationId);
    return this._iterationView(this._requireIteration(this.registry.state, iterationId));
  }

  /* -------------------------------------------------------------- settings */

  async getSettings() {
    return this.buildSettingsView(this.registry.state);
  }

  async setSettings(patch = {}) {
    let updated;
    await this.registry.mutate((draft) => {
      const settings = draft.settings;
      if (patch.globalSelfCheckPrompt !== undefined) {
        settings.globalSelfCheckPrompt = normalizeSelfCheckPrompt(patch.globalSelfCheckPrompt) || null;
      }
      if (patch.selfCheckMaxRounds !== undefined) {
        const rounds = Number(patch.selfCheckMaxRounds);
        if (!Number.isInteger(rounds) || rounds < 1 || rounds > 10) {
          throw new StoryPilotError('invalid_rounds', '最大轮次必须是 1–10 的整数');
        }
        settings.selfCheckMaxRounds = rounds;
      }
      if (patch.notificationsEnabled !== undefined) settings.notificationsEnabled = Boolean(patch.notificationsEnabled);
      settings.savedAt = this._nowIso();
      updated = settings;
    });
    void updated;
    return this.buildSettingsView(this.registry.state);
  }

  async saveCredential(kind, input = {}) {
    if (!CREDENTIAL_KINDS.includes(kind)) throw new StoryPilotError('connector_not_found', `未知连接器：${kind}`);
    let value = String(input?.value ?? '').trim();
    const storageMode = input?.storageMode === 'file' ? 'file' : 'dsh';
    const filePath = input?.filePath ? String(input.filePath).trim() : null;
    const appId = String(input?.appId ?? '').trim();
    const appSecret = String(input?.appSecret ?? '').trim();
    const useFeishuApp = kind === 'feishuDoc' && (appId || appSecret);
    let tail = null;
    let accountLabel = null;
    let detail = null;
    if (useFeishuApp) {
      if (!appId || !appSecret) {
        throw new StoryPilotError('invalid_credential', '请同时填写飞书自建应用的 App ID 和 App Secret');
      }
      if (looksLikePlaceholderCredential(appId) || looksLikePlaceholderCredential(appSecret)) {
        throw new StoryPilotError(
          'invalid_credential',
          'App ID / App Secret 不能使用示例或占位符，请填写飞书开放平台的真实应用凭证',
        );
      }
      value = JSON.stringify({ type: 'app', appId, appSecret });
      tail = credentialTail(appId);
      accountLabel = appId;
      detail = `飞书开放平台应用 · App ID 尾号 ${tail}`;
    }
    if (!value && !(storageMode === 'file' && filePath))
      throw new StoryPilotError('invalid_credential', '请填写凭证内容');
    if (storageMode === 'file' && !value) {
      // Reference an existing protected credential file; the file is never copied into the project.
      try {
        await fsp.access(filePath, fs.constants.R_OK);
      } catch {
        throw new StoryPilotError('invalid_credential', `凭据文件不存在或不可读：${filePath}`);
      }
    } else {
      try {
        await this.credentialStore.write(kind, value, storageMode, filePath);
      } catch (error) {
        throw new StoryPilotError(
          'credential_write_failed',
          `凭证保存失败：${sanitizeMessage(error?.message ?? error)}`,
        );
      }
    }
    const resolvedTail = tail ?? (value ? credentialTail(value) : null);
    await this.registry.mutate((draft) => {
      const meta = draft.credentialMeta?.[kind] ?? {};
      draft.credentialMeta = draft.credentialMeta ?? defaultCredentialMeta();
      draft.credentialMeta[kind] = {
        ...meta,
        tail: resolvedTail ?? meta.tail ?? null,
        accountLabel: accountLabel ?? meta.accountLabel ?? null,
        detail: detail ?? meta.detail ?? null,
        storageMode,
        filePath,
        status: 'unknown',
        verifiedAt: null,
        message: '已保存，等待测试连接',
        apiOk: null,
        gitPushOk: null,
      };
      draft.settings.savedAt = this._nowIso();
    });
    // PRD: 保存前验证 — verify right after saving; failure is reflected in health, not thrown.
    await this.verifyConnector(kind).catch(() => null);
    return this.buildSettingsView(this.registry.state);
  }

  async clearCredential(kind) {
    if (!CREDENTIAL_KINDS.includes(kind)) throw new StoryPilotError('connector_not_found', `未知连接器：${kind}`);
    try {
      await this.credentialStore.clear(kind, this.registry.state.credentialMeta?.[kind] ?? null);
    } catch (error) {
      throw new StoryPilotError('credential_clear_failed', `清除凭证失败：${sanitizeMessage(error?.message ?? error)}`);
    }
    await this.registry.mutate((draft) => {
      draft.credentialMeta = draft.credentialMeta ?? defaultCredentialMeta();
      draft.credentialMeta[kind] = {
        ...(draft.credentialMeta[kind] ?? {}),
        tail: null,
        storageMode: null,
        filePath: null,
        status: 'unconfigured',
        verifiedAt: null,
        message: null,
        apiOk: null,
        gitPushOk: null,
        detail: null,
      };
      draft.settings.savedAt = this._nowIso();
    });
    return this.buildSettingsView(this.registry.state);
  }

  async _updateCredentialMeta(kind, patch) {
    await this.registry.mutate((draft) => {
      draft.credentialMeta = draft.credentialMeta ?? defaultCredentialMeta();
      draft.credentialMeta[kind] = { ...(draft.credentialMeta[kind] ?? {}), ...patch };
    });
  }

  async verifyConnector(kind, projectId) {
    if (!CREDENTIAL_KINDS.includes(kind)) throw new StoryPilotError('connector_not_found', `未知连接器：${kind}`);
    const state = this.registry.state;
    const meta = state.credentialMeta?.[kind] ?? {};
    let token;
    try {
      token = await this.credentialStore.read(kind, meta);
    } catch {
      token = null;
    }
    const label = CREDENTIAL_LABELS[kind] ?? kind;
    if (!token && !this.overrides.clients?.[kind]) {
      return { ok: false, message: `${label} 尚未配置凭证`, status: 'unconfigured', at: this._nowIso() };
    }
    const explicitProject = projectId ? (state.projects.find((item) => item.id === projectId) ?? null) : null;
    const project =
      explicitProject ??
      (kind === 'yunxiao' || kind === 'github'
        ? (state.projects.find((item) => item.platform === kind) ?? null)
        : null);
    const client = this._clientFactory(kind, token, project);
    if (!client) return { ok: false, message: `${label} 连接器不可用`, status: 'unreachable', at: this._nowIso() };
    let result;
    try {
      if (kind === 'yunxiao') {
        const repoFull = project?.repo ?? '';
        const orgId = project?.org ?? repoFull.split('/')[0] ?? null;
        const repoName = repoFull.includes('/') ? repoFull.split('/').pop() : repoFull;
        if (!orgId) {
          result = {
            ok: false,
            message: '请先添加云效项目；插件会从 Git remote 自动识别组织和仓库',
            status: 'unknown',
            apiOk: null,
          };
        } else {
          result = await client.verify({ orgId, repo: repoFull, repoName });
        }
      } else if (kind === 'github') {
        const [owner, repoName] = String(project?.repo ?? '').split('/');
        result = await client.verify({ owner: owner ?? null, repo: repoName ?? null });
      } else {
        result = await client.verify();
      }
    } catch (error) {
      result = { ok: false, message: sanitizeMessage(error?.message ?? error), status: 'unreachable' };
    }
    const ok = Boolean(result?.ok);
    const status = ok
      ? 'connected'
      : (result?.status ?? (/无效|过期|401|403/.test(String(result?.message ?? '')) ? 'auth_failed' : 'unreachable'));
    const verifiedAt = this._nowIso();
    const detail = result?.detail ?? result?.message ?? meta.detail ?? null;
    const patch = {
      status,
      verifiedAt,
      message: result?.message ?? (ok ? '连接正常' : '连接失败'),
      detail,
      apiOk: kind === 'yunxiao' || kind === 'github' ? Boolean(result?.apiOk ?? ok) : ok || null,
      gitPushOk: kind === 'yunxiao' || kind === 'github' ? (result?.gitPushOk ?? null) : null,
    };
    if (ok && kind === 'github') {
      const login = result?.login ? `已认证 ${result.login}` : null;
      const repoFull = result?.repository?.fullName ?? null;
      if (login || repoFull) patch.detail = [login, repoFull].filter(Boolean).join(' · ');
    }
    if (ok && kind === 'yunxiao') {
      const repoName = result?.repository?.name ?? result?.repository?.pathWithNamespace ?? null;
      patch.detail = repoName ? `${repoName} · 仓库与 MR 权限正常` : '仓库与 MR 权限正常';
    }
    if (ok && kind === 'feishuProject' && Array.isArray(result?.spaces) && project?.binding) {
      const space = result.spaces.find(
        (item) => item.id === project.binding.projectKey || item.simpleName === project.binding.projectKey,
      );
      if (space)
        patch.detail = `${space.name ?? space.id} · ${project.binding.devNodeName ?? project.binding.devNodeId}`;
    }
    await this._updateCredentialMeta(kind, patch);
    return {
      ok,
      message: result?.message ?? (ok ? `${label} 连接正常` : `${label} 连接失败`),
      detail,
      status,
      at: verifiedAt,
      spaces: result?.spaces,
      apiOk: patch.apiOk,
      gitPushOk: patch.gitPushOk,
    };
  }

  async importGlobalFeishu(kind = 'feishuProject') {
    if (kind === 'feishuDoc') {
      let imported;
      try {
        imported = await this.credentialStore.importGlobalFeishuDoc();
      } catch (error) {
        throw new StoryPilotError(
          'global_import_failed',
          `导入全局飞书应用凭证失败：${sanitizeMessage(error?.message ?? error)}`,
        );
      }
      if (!imported?.ok && !imported?.tail) {
        return {
          ok: false,
          message: imported?.message ?? '没有找到可导入的全局 OpenAPI MCP 应用凭证',
          status: 'unconfigured',
          at: this._nowIso(),
        };
      }
      await this._updateCredentialMeta('feishuDoc', {
        tail: imported.tail ?? null,
        accountLabel: imported.appId ?? null,
        detail: `全局 OpenAPI MCP · App ID 尾号 ${imported.tail ?? '—'}`,
        storageMode: 'dsh',
        status: 'unknown',
        verifiedAt: null,
        message: '已从全局 OpenAPI MCP 导入应用凭证',
        apiOk: null,
      });
      const verify = await this.verifyConnector('feishuDoc').catch(() => null);
      return {
        ok: verify?.ok ?? true,
        message: verify?.ok
          ? '已导入全局飞书开放平台应用凭证'
          : (verify?.message ?? imported?.message ?? '已导入全局应用凭证，但连接测试未通过'),
        detail: verify?.detail ?? `App ID 尾号 ${imported.tail ?? '—'} · 已写入宿主凭据库`,
        status: verify?.status ?? 'connected',
        at: this._nowIso(),
      };
    }
    if (kind !== 'feishuProject') {
      throw new StoryPilotError('invalid_credential', `不支持导入该连接器的全局凭证：${kind}`);
    }
    let imported;
    try {
      imported = await this.credentialStore.importGlobalFeishu();
    } catch (error) {
      throw new StoryPilotError(
        'global_import_failed',
        `导入全局飞书 Token 失败：${sanitizeMessage(error?.message ?? error)}`,
      );
    }
    if (!imported?.ok && !imported?.tail) {
      return {
        ok: false,
        message: imported?.message ?? '没有找到可导入的全局飞书项目 Token',
        status: 'unconfigured',
        at: this._nowIso(),
      };
    }
    await this._updateCredentialMeta('feishuProject', {
      tail: imported.tail ?? null,
      detail: '全局 MCP 导入',
      storageMode: 'dsh',
      status: 'unknown',
      verifiedAt: null,
      message: '已从全局 MCP 导入',
      apiOk: null,
    });
    const verify = await this.verifyConnector('feishuProject').catch(() => null);
    return {
      ok: verify?.ok ?? true,
      message: verify?.ok
        ? '已导入全局飞书项目 Token'
        : (verify?.message ?? imported?.message ?? '已导入全局 Token，但连接测试未通过'),
      detail: verify?.detail ?? `尾号 ${imported.tail ?? '—'} · 已写入宿主凭据库`,
      status: verify?.status ?? 'connected',
      at: this._nowIso(),
    };
  }

  async sendTestNotification() {
    if (typeof this.notifications.sendTest === 'function') {
      const result = await this.notifications.sendTest({ iteration: this.registry.state.iterations[0] ?? null });
      return {
        ok: Boolean(result?.ok),
        message: result?.message ?? (result?.ok ? '测试通知已发送' : '测试通知发送失败'),
        at: this._nowIso(),
      };
    }
    return { ok: false, message: '提醒中心不可用', at: this._nowIso() };
  }

  /* -------------------------------------------------------------- skills */

  async previewSkillUpload(input = {}) {
    return this.skillStore.previewUpload({
      fileName: String(input?.fileName ?? 'skill.json'),
      content: String(input?.content ?? ''),
    });
  }

  /**
   * Edit a built-in skill in place: merges the submitted file contents into the currently
   * effective version, bumps the patch version and installs the result as an upload override.
   */
  async editSkill(skillId, input = {}) {
    const filesInput = input?.files;
    if (!filesInput || typeof filesInput !== 'object' || Array.isArray(filesInput) || !Object.keys(filesInput).length) {
      throw new StoryPilotError('invalid_skill_package', '请提供要保存的技能文件内容');
    }
    const current = await this.skillStore.read(skillId);
    const files = {};
    for (const file of current.files ?? []) {
      if (file && typeof file.path === 'string') files[file.path] = String(file.content ?? '');
    }
    for (const [filePath, content] of Object.entries(filesInput)) {
      if (typeof content !== 'string' || !content.trim()) {
        throw new StoryPilotError('invalid_skill_package', `文件内容不能为空：${filePath}`);
      }
      files[filePath] = content;
    }
    const filePaths = Object.keys(files);
    const entry = Object.prototype.hasOwnProperty.call(files, 'entry.md') ? 'entry.md' : filePaths[0];
    const views = listSkillViews(this.registry.state.skillState ?? {});
    const view = views.find((item) => item.skillId === skillId);
    const usedVersions = new Set(
      [
        view?.version,
        view?.builtinVersion,
        ...(this.registry.state.skillState?.[skillId]?.history ?? []).map((item) => item?.version),
      ]
        .filter(Boolean)
        .map(String),
    );
    let version = bumpSkillPatch(view?.version ?? view?.builtinVersion ?? '1.0.0');
    while (usedVersions.has(version)) version = bumpSkillPatch(version);
    const content = JSON.stringify({ skillId, version, entry, files });
    const preview = await this.skillStore.previewUpload({ fileName: `${skillId}.json`, content });
    if (!preview.valid) {
      throw new StoryPilotError('invalid_skill_package', preview.errors.join('；') || '技能内容不合法');
    }
    await this.skillStore.confirmUpload(preview.previewId);
    return this.buildSettingsView(this.registry.state);
  }

  async confirmSkillUpload(previewId) {
    await this.skillStore.confirmUpload(previewId);
    return this.buildSettingsView(this.registry.state);
  }

  async restoreSkillDefault(skillId) {
    await this.skillStore.restoreDefault(skillId);
    return this.buildSettingsView(this.registry.state);
  }

  async rollbackSkill(skillId) {
    await this.skillStore.rollback(skillId);
    return this.buildSettingsView(this.registry.state);
  }

  async readSkill(skillId, version) {
    return this.skillStore.read(skillId, version);
  }

  /* -------------------------------------------------------------- notifications / logs */

  async listNotifications() {
    return clone(this.registry.state.notifications ?? []);
  }

  async markNotificationRead(id) {
    const exists = (this.registry.state.notifications ?? []).some((item) => item.id === id && !item.read);
    if (!exists) return;
    await this.registry.mutate((draft) => {
      const record = (draft.notifications ?? []).find((item) => item.id === id);
      if (record && !record.read) {
        record.read = true;
        record.clickedAt = this._nowIso();
      }
    });
  }

  async markAllNotificationsRead() {
    if ((this.registry.state.notifications ?? []).every((item) => item.read)) return;
    await this.registry.mutate((draft) => {
      for (const record of draft.notifications ?? []) record.read = true;
    });
  }

  async readLog(iterationId, relPath) {
    const iteration = this._requireIteration(this.registry.state, iterationId);
    const project = this._projectForIteration(iteration);
    const dir = this._logDirFor(iteration);
    const result = await this.logStore.read(project.path, dir, relPath ?? 'iteration.json');
    return result;
  }

  /* -------------------------------------------------------------- status (tool) */

  async storyPilotStatus(args = {}) {
    const state = this.registry.state;
    let iterations = state.iterations;
    if (args.iteration_id) iterations = iterations.filter((item) => item.id === args.iteration_id);
    if (args.work_item_id) iterations = iterations.filter((item) => item.workItemId === String(args.work_item_id));
    return {
      ok: true,
      rev: state.rev,
      capabilities: {
        bindingOptions: typeof this.listFeishuSpaces === 'function',
        branchRefresh: typeof this.refreshProject === 'function',
        localMarkdownPicker: typeof this.pickMarkdownFile === 'function',
      },
      iterations: iterations.map((iteration) => {
        const waiting = Object.values(iteration.stages ?? {}).some((stage) => stage?.status === 'waiting');
        return {
          iterationId: iteration.id,
          workItemId: iteration.workItemId,
          title: iteration.title,
          project: iteration.projectTitle,
          stage: iteration.stage,
          status: iteration.status,
          waiting,
          blockedReason: iteration.blockedReason ?? null,
          tasks: {
            total: iteration.tasks.length,
            implemented: iteration.tasks.filter((task) => task.execution?.status === 'implemented').length,
            accepted: iteration.tasks.filter((task) => task.acceptance?.status === 'passed').length,
            selfChecked: iteration.tasks.filter((task) => task.selfCheck?.status === 'passed').length,
          },
          validationBranch: iteration.validationBranch ?? null,
          mr: iteration.submit?.mr ?? null,
        };
      }),
    };
  }

  /* -------------------------------------------------------------- RPC dispatch */

  async invoke(method, args = []) {
    const handler = this[method];
    if (typeof handler !== 'function' || !INVOKABLE.has(method)) {
      throw new StoryPilotError('unknown_method', `未知的 RPC 方法：${method}`);
    }
    try {
      return await handler.apply(this, args);
    } catch (error) {
      if (error instanceof StoryPilotError) throw error;
      const message = sanitizeMessage(error instanceof Error ? error.message : String(error));
      this.logger?.error?.(`[feishu-story-pilot] ${method} failed`, error);
      throw new StoryPilotError('internal', message);
    }
  }
}

/** Methods callable through the RPC carrier (the UI contract minus watchSnapshot). */
const INVOKABLE = new Set([
  'probeProject',
  'addProject',
  'refreshProject',
  'removeProject',
  'updateProjectConfig',
  'saveBinding',
  'verifyBinding',
  'loadMyStories',
  'listFeishuSpaces',
  'listFeishuStories',
  'listFeishuWorkItemNodes',
  'createIteration',
  'cancelIteration',
  'getIteration',
  'startClarify',
  'reworkClarify',
  'retryStage',
  'updateTask',
  'approveTask',
  'rejectTask',
  'unlockTask',
  'approveAllTasks',
  'submitDesignFeedback',
  'approveDesign',
  'submitApiFeedback',
  'answerApiQuestions',
  'syncFeishuTasks',
  'startImplementation',
  'retryTask',
  'startAcceptance',
  'submitAcceptance',
  'saveTaskSelfCheck',
  'startSelfCheck',
  'recoverySwitchPrefix',
  'recoveryConfigureDocs',
  'approveRecovery',
  'skipRecovery',
  'createMr',
  'getSettings',
  'setSettings',
  'saveCredential',
  'clearCredential',
  'verifyConnector',
  'saveProjectApifox',
  'verifyProjectApifox',
  'listProjectApifoxProjects',
  'pickReferenceFiles',
  'pickMarkdownFile',
  'importGlobalFeishu',
  'sendTestNotification',
  'previewSkillUpload',
  'editSkill',
  'confirmSkillUpload',
  'restoreSkillDefault',
  'rollbackSkill',
  'readSkill',
  'listNotifications',
  'markNotificationRead',
  'markAllNotificationsRead',
  'readLog',
]);

export { INVOKABLE, CONNECTOR_KINDS, parseRemoteUrl };
