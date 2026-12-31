/**
 * Stateful in-memory StoryPilotApi used by the standalone preview, Storybook and Playwright.
 *
 * It mirrors the Host's observable semantics closely enough for UI flows: stage gates, task
 * approval, parallel design/API convergence, acceptance rework, manual self-check, recovery and
 * submit. Every mutation emits a snapshot frame synchronously; notifications emit a second
 * `notification` frame so the desktop-style reminder can be exercised deterministically.
 */
import {
  StoryPilotApiError,
  type AnswerInput,
  type ApiDocsInput,
  type ConnectorKind,
  type CreateIterationInput,
  type FlowNodeKey,
  type Iteration,
  type NotificationRecord,
  type Project,
  type ProjectBindingInput,
  type ProjectConfigPatch,
  type ProjectProbe,
  type RemoteStory,
  type SaveCredentialInput,
  type SettingsPatch,
  type SettingsView,
  type SkillContent,
  type SkillId,
  type SkillPackageInput,
  type SkillUploadPreview,
  type Snapshot,
  type SnapshotFrame,
  type StageState,
  type StoryPilotApi,
  type Task,
  type TaskPatch,
  type TaskSelfCheck,
  type VerifyResult,
} from '../types';
import { ARTIDECK_LINK, API_FILES, SKILL_CATALOG, createDemoSnapshot, normalizeScenario, fixtureSha } from './fixtures';
import { resolveActiveNode } from './flow';

const NOW = (): string => new Date().toISOString();

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function fail(code: string, message: string): never {
  throw new StoryPilotApiError(code, message);
}

function taskKey(taskId: string): string {
  return taskId;
}

const API_QUESTIONS = [
  {
    id: 'q-1',
    question: '库存不足时后端返回的 error code 是 STOCK_SHORTAGE 还是沿用旧字段 code=4001？',
    context: '接口文档与旧代码冲突',
    status: 'open' as const,
    answer: null,
  },
  {
    id: 'q-2',
    question: '旧字段 skuList 是否继续沿用，还是统一改为 skus？',
    context: null,
    status: 'open' as const,
    answer: null,
  },
];

function defaultDesignArtifacts(tasks: Task[], approved = false, version = 1) {
  return tasks
    .filter((task) => task.needsDesign)
    .map((task) => ({
      taskId: task.taskId,
      version,
      link: ARTIDECK_LINK,
      summary: `设计稿 · ${task.title}`,
      files: [
        {
          path: `design/${task.taskId.toLowerCase()}.html`,
          change: 'added' as const,
          summary: 'Artideck 页面设计',
          content: `<section data-design="${task.taskId}"></section>`,
        },
      ],
      approved,
      approvedAt: null as string | null,
    }));
}

const SKILL_BUILTIN_CONTENT: Record<SkillId, string> = Object.fromEntries(
  SKILL_CATALOG.map((entry) => [
    entry.skillId,
    `# ${entry.name}\n\n- skillId: ${entry.skillId}\n- stage: ${entry.stageLabel}\n- dependencies: ${entry.dependencies.join(' / ')}\n\n按阶段要求读取已冻结产物，输出结构化结果，不读取原始凭证。\n`,
  ]),
) as Record<SkillId, string>;

interface SkillUploadRecord {
  version: string;
  sha256: string;
  files: Record<string, string>;
  at: string;
}

export interface MockStoryPilotApiOptions {
  scenario?: string | null;
  now?: number;
  /** Simulate a Host that reports an interrupted running job (restart behaviour). */
  interrupted?: boolean;
}

export class MockStoryPilotApi implements StoryPilotApi {
  private snapshot: Snapshot;
  private listeners = new Set<(frame: SnapshotFrame) => void>();
  private previews = new Map<
    string,
    SkillUploadPreview & { filesMap: Record<string, string>; skillId: SkillId; version: string }
  >();
  private uploads: Record<string, SkillUploadRecord[]> = {};
  private previewSeq = 0;

  constructor(snapshotOrOptions?: Snapshot | MockStoryPilotApiOptions | null) {
    if (snapshotOrOptions && 'rev' in snapshotOrOptions) {
      this.snapshot = clone(snapshotOrOptions);
    } else {
      const options = (snapshotOrOptions ?? {}) as MockStoryPilotApiOptions;
      this.snapshot = createDemoSnapshot({ scenario: normalizeScenario(options.scenario), now: options.now });
    }
    // Seed upload history from skills that are already overridden in the snapshot so restore /
    // rollback / read behave consistently for demo data (not just for uploads made in-session).
    for (const skill of this.snapshot.settings?.skills ?? []) {
      if (skill.source !== 'upload') continue;
      const history: SkillUploadRecord[] = [];
      if (skill.previousVersion) {
        history.push({
          version: skill.previousVersion,
          sha256: fixtureSha(`skill:${skill.skillId}:${skill.previousVersion}`),
          files: { 'SKILL.md': `# ${skill.name} v${skill.previousVersion}\n` },
          at: skill.updatedAt ?? NOW(),
        });
      }
      history.push({
        version: skill.version,
        sha256: skill.sha256,
        files: { 'SKILL.md': `# ${skill.name} v${skill.version}（上传覆盖）\n` },
        at: skill.updatedAt ?? NOW(),
      });
      this.uploads[skill.skillId] = history;
    }
  }

  /* -------------------------------------------------------------- stream */

  getSnapshot(): Snapshot {
    return this.snapshot;
  }

  watchSnapshot(signal: AbortSignal, onFrame: (frame: SnapshotFrame) => void): Promise<void> | void {
    const listener = (frame: SnapshotFrame) => {
      try {
        onFrame(frame);
      } catch {
        /* a broken listener must not break other subscribers */
      }
    };
    this.listeners.add(listener);
    listener({ type: 'snapshot', rev: this.snapshot.rev, at: NOW(), snapshot: clone(this.snapshot) });
    const detach = () => {
      this.listeners.delete(listener);
    };
    if (signal) {
      if (signal.aborted) {
        detach();
        return;
      }
      signal.addEventListener('abort', detach, { once: true });
    }
    return;
  }

  private emit(notification?: NotificationRecord): void {
    this.snapshot.rev += 1;
    this.snapshot.generatedAt = NOW();
    this.snapshot.now = NOW();
    const frame: SnapshotFrame = {
      type: 'snapshot',
      rev: this.snapshot.rev,
      at: NOW(),
      snapshot: clone(this.snapshot),
    };
    for (const listener of [...this.listeners]) listener(frame);
    if (notification) {
      const frame2: SnapshotFrame = {
        type: 'notification',
        rev: this.snapshot.rev,
        at: NOW(),
        notification: clone(notification),
      };
      for (const listener of [...this.listeners]) listener(frame2);
    }
  }

  private mutate(fn: (draft: Snapshot) => void, options: { notify?: Record<string, unknown> } = {}): void {
    const draft = clone(this.snapshot);
    fn(draft);
    this.snapshot = draft;
    let notification: NotificationRecord | undefined;
    if (options.notify) notification = this.pushNotification(draft, options.notify);
    this.emit(notification);
  }

  private pushNotification(draft: Snapshot, partial: Record<string, unknown>): NotificationRecord | undefined {
    const settings = draft.settings;
    if (!settings?.notificationsEnabled) return undefined;
    const iteration = draft.iterations.find((i) => i.id === partial.iterationId);
    const project = draft.projects.find((p) => p.id === iteration?.projectId);
    const stage = (partial.stage as FlowNodeKey) ?? iteration?.stage ?? 'clarify';
    const dedupeKey = `${partial.iterationId}:${stage}:${iteration?.stages[stage as keyof typeof iteration.stages]?.round ?? 1}:${partial.kind ?? 'done'}`;
    if (draft.notifications.some((n) => n.dedupeKey === dedupeKey)) return undefined;
    const record: NotificationRecord = {
      id: `ntf-${draft.notifications.length + 1}-${Date.now()}`,
      iterationId: String(partial.iterationId ?? ''),
      projectId: project?.id ?? '',
      projectTitle: project?.title ?? '',
      storyTitle: iteration?.title ?? '',
      workItemId: iteration?.workItemId ?? '',
      stage,
      kind: (partial.kind as NotificationRecord['kind']) ?? 'done',
      title: String(partial.title ?? '需求领航员提醒'),
      body: String(partial.body ?? ''),
      actionLabel: (partial.actionLabel as string | null) ?? null,
      createdAt: NOW(),
      read: false,
      clickedAt: null,
      dedupeKey,
    };
    draft.notifications = [record, ...draft.notifications];
    return record;
  }

  private requireIteration(snapshot: Snapshot, id: string): Iteration {
    const iteration = snapshot.iterations.find((i) => i.id === id);
    if (!iteration) fail('iteration_not_found', `迭代不存在：${id}`);
    return iteration;
  }

  private getProject(snapshot: Snapshot, id: string): Project {
    const project = snapshot.projects.find((p) => p.id === id);
    if (!project) fail('project_not_found', `项目不存在：${id}`);
    return project;
  }

  private getTask(iteration: Iteration, taskId: string): Task {
    const task = iteration.tasks.find((t) => taskKey(t.taskId) === taskId);
    if (!task) fail('task_not_found', `任务不存在：${taskId}`);
    return task;
  }

  private touch(project: Project, draft: Snapshot): void {
    project.updatedAt = NOW();
    project.activeIterations = draft.iterations.filter(
      (i) => i.projectId === project.id && i.status === 'active',
    ).length;
    project.totalIterations = draft.iterations.filter((i) => i.projectId === project.id).length;
    project.pendingCount = draft.iterations.filter(
      (i) =>
        i.projectId === project.id &&
        i.status === 'active' &&
        Object.values(i.stages).some((s) => s && s.status === 'waiting'),
    ).length;
  }

  private recomputeCounts(draft: Snapshot): void {
    for (const project of draft.projects) this.touch(project, draft);
  }

  /* -------------------------------------------------------------- projects */

  async probeProject(path: string): Promise<ProjectProbe> {
    const raw = String(path ?? '').trim();
    if (!raw) fail('invalid_path', '请填写本地项目文件夹的绝对路径');
    if (/not-a-repo|missing/i.test(raw)) fail('not_git_repo', `不是 Git 仓库：${raw}`);
    if (/unsupported/i.test(raw)) {
      return {
        path: raw,
        toplevel: raw,
        title: raw.split(/[\\/]/).filter(Boolean).pop() ?? 'project',
        defaultBranch: 'main',
        currentBranch: 'main',
        remoteUrl: 'https://git.example.com/team/project.git',
        remoteHost: 'git.example.com',
        platform: 'unsupported',
        trellisOk: true,
        trellisVersion: '0.6.17',
        trellisWarnings: ['远端平台不受支持，无法自动提交 MR / PR'],
        branches: ['main'],
        dirty: false,
        warnings: ['远端平台不受支持；可以查看，但不能启动需要自动提交 MR / PR 的迭代。'],
        existingProjectId: null,
        agents: this.snapshot.settings.agents,
      };
    }
    const existing = this.snapshot.projects.find((p) => p.path.toLowerCase() === raw.toLowerCase());
    return {
      path: raw,
      toplevel: raw,
      title: raw.split(/[\\/]/).filter(Boolean).pop() ?? 'project',
      defaultBranch: 'main',
      currentBranch: 'main',
      remoteUrl: 'https://codeup.aliyun.com/chapanda/project.git',
      remoteHost: 'codeup.aliyun.com',
      platform: 'yunxiao',
      org: 'chapanda',
      repo: raw.split(/[\\/]/).filter(Boolean).pop() ?? 'project',
      trellisOk: true,
      trellisVersion: '0.6.17',
      trellisWarnings: [],
      branches: ['main'],
      dirty: false,
      warnings: [],
      existingProjectId: existing?.id ?? null,
      agents: this.snapshot.settings.agents,
    };
  }

  async addProject(path: string, title?: string): Promise<Project> {
    const probe = await this.probeProject(path);
    if (probe.existingProjectId) fail('duplicate', `同一路径已加载：${probe.existingProjectId}`);
    let created!: Project;
    this.mutate((draft) => {
      created = {
        id: `p-${draft.projects.length + 1}-${Date.now().toString(36)}`,
        title: title?.trim() || probe.title,
        path: probe.toplevel,
        platform: probe.platform,
        remoteUrl: probe.remoteUrl,
        remoteHost: probe.remoteHost,
        org: probe.org ?? null,
        repo: probe.repo ?? null,
        trellisOk: probe.trellisOk,
        trellisVersion: probe.trellisVersion ?? null,
        trellisWarnings: probe.trellisWarnings,
        defaultBranch: probe.defaultBranch,
        currentBranch: probe.currentBranch ?? null,
        branches: probe.branches,
        dirty: probe.dirty,
        dirtySummary: probe.dirtySummary ?? null,
        binding: null,
        defaults: {
          agent: 'codex',
          apiMockPrefix: '/mock/',
          apiRealPrefix: '/api/',
          targetBranch: 'qa',
          referenceFiles: [],
        },
        apifox: {
          projectId: null,
          projectName: null,
          branch: null,
          tail: null,
          configured: false,
          status: 'unconfigured',
          message: null,
          detail: null,
          verifiedAt: null,
        },
        selfCheckPrompt: null,
        selfCheckPath: '.story-pilot/self-check.md',
        activeIterations: 0,
        totalIterations: 0,
        pendingCount: 0,
        createdAt: NOW(),
        updatedAt: NOW(),
      };
      draft.projects.push(created);
    });
    return clone(created);
  }

  async refreshProject(projectId: string): Promise<Project> {
    let updated!: Project;
    this.mutate((draft) => {
      const project = this.getProject(draft, projectId);
      if (!project.branches.includes('dev-v2.8-next')) {
        project.branches = [...project.branches, 'dev-v2.8-next'];
      }
      project.updatedAt = NOW();
      updated = project;
    });
    return clone(updated);
  }

  async removeProject(id: string): Promise<void> {
    this.mutate((draft) => {
      if (!draft.projects.some((p) => p.id === id)) fail('project_not_found', `项目不存在：${id}`);
      draft.projects = draft.projects.filter((p) => p.id !== id);
      draft.iterations = draft.iterations.filter((i) => i.projectId !== id);
    });
  }

  async updateProjectConfig(id: string, patch: ProjectConfigPatch): Promise<Project> {
    let updated!: Project;
    this.mutate((draft) => {
      const project = this.getProject(draft, id);
      if (patch.defaults) {
        if (patch.defaults.agent !== undefined && !['dsh', 'claude', 'codex'].includes(patch.defaults.agent)) {
          fail('invalid_agent', '默认 Code Agent 只能是 DSH / Claude Code / Codex');
        }
        project.defaults = { ...project.defaults, ...patch.defaults };
        if (patch.defaults.apiMockPrefix !== undefined && !patch.defaults.apiMockPrefix.startsWith('/')) {
          fail('invalid_prefix', 'Mock 前缀必须以 / 开头');
        }
        if (patch.defaults.apiRealPrefix !== undefined && !patch.defaults.apiRealPrefix.startsWith('/')) {
          fail('invalid_prefix', '真实前缀必须以 / 开头');
        }
      }
      if (patch.selfCheckPrompt !== undefined) {
        const normalized = typeof patch.selfCheckPrompt === 'string' ? patch.selfCheckPrompt.trim() : '';
        project.selfCheckPrompt = normalized || null;
      }
      project.updatedAt = NOW();
      updated = project;
    });
    return clone(updated);
  }

  async listProjectApifoxProjects(
    projectId: string,
  ): Promise<{ ok: boolean; message: string; projects: Array<{ id: string | number; name: string }> }> {
    this.getProject(this.snapshot, projectId);
    if (!this.snapshot.settings.connectors.find((c) => c.kind === 'apifox')?.configured) {
      return { ok: false, message: '请先在设置 → 连接器与凭证中配置 Apifox 访问令牌', projects: [] };
    }
    const projects = [
      { id: '6299214', name: 'chapanda-website-service' },
      { id: '2621533', name: 'CDP平台' },
      { id: '2623809', name: '门店智能补货' },
    ];
    return { ok: true, message: `读取到 ${projects.length} 个 Apifox 项目`, projects };
  }

  async pickReferenceFiles(projectId: string): Promise<{ ok: boolean; files: string[]; cancelled?: boolean }> {
    this.getProject(this.snapshot, projectId);
    return { ok: true, files: ['packages/panel/src/pages/sku/SkuDialog.tsx'], cancelled: false };
  }

  async pickMarkdownFile(projectId: string): Promise<{ ok: boolean; file: string | null; cancelled?: boolean }> {
    this.getProject(this.snapshot, projectId);
    return { ok: true, file: 'docs/api/commodity.md', cancelled: false };
  }

  async saveProjectApifox(
    projectId: string,
    input: import('../types').ProjectApifoxSaveInput,
  ): Promise<import('../types').ProjectApifoxVerifyResult> {
    let updated!: Project;
    this.mutate((draft) => {
      const project = this.getProject(draft, projectId);
      const current = project.apifox ?? {
        projectId: null,
        projectName: null,
        branch: null,
        configured: false,
        status: 'unconfigured',
        message: null,
        detail: null,
        verifiedAt: null,
      };
      project.apifox = {
        ...current,
        ...(input.projectId !== undefined ? { projectId: input.projectId || null } : {}),
        ...(input.projectName !== undefined ? { projectName: input.projectName || null } : {}),
        ...(input.branch !== undefined ? { branch: input.branch || null } : {}),
        status: 'unknown',
        message: '已保存，等待测试连接',
        detail: null,
        verifiedAt: null,
      };
      project.updatedAt = NOW();
      updated = project;
    });
    const verify = await this.verifyProjectApifox(projectId);
    return { ...verify, project: clone(updated) };
  }

  async verifyProjectApifox(projectId: string): Promise<import('../types').ProjectApifoxVerifyResult> {
    let result: import('../types').ProjectApifoxVerifyResult = {
      ok: false,
      message: '请先在设置 → 连接器与凭证中配置 Apifox 访问令牌',
      status: 'unconfigured',
      projects: [],
    };
    this.mutate((draft) => {
      const project = this.getProject(draft, projectId);
      const current = project.apifox ?? {
        projectId: null,
        projectName: null,
        branch: null,
        configured: false,
        status: 'unconfigured' as const,
        message: null,
        detail: null,
        verifiedAt: null,
      };
      const globalApifox = draft.settings.connectors.find((c) => c.kind === 'apifox');
      if (!globalApifox?.configured) {
        project.apifox = {
          projectId: current?.projectId ?? null,
          projectName: current?.projectName ?? null,
          branch: current?.branch ?? null,
          configured: false,
          status: 'unconfigured',
          message: result.message,
          detail: null,
          verifiedAt: NOW(),
        };
        return;
      }
      const projects = [
        { id: '6299214', name: 'chapanda-website-service' },
        { id: '2621533', name: 'CDP平台' },
        { id: '2623809', name: '门店智能补货' },
      ];
      if (!current.projectId) {
        result = {
          ok: false,
          message: '请选择 Apifox 项目',
          status: 'unknown',
          projects,
        };
        project.apifox = {
          ...current,
          status: 'unknown',
          message: '请选择 Apifox 项目',
          detail: null,
          verifiedAt: NOW(),
        };
        return;
      }
      const matched = projects.find((item) => String(item.id) === String(current.projectId));
      if (!matched) {
        result = {
          ok: false,
          message: `Apifox 项目中未找到或无权访问：${current.projectId}`,
          status: 'permission_denied',
          projects,
        };
        project.apifox = {
          ...current,
          status: 'permission_denied',
          message: result.message,
          detail: null,
          verifiedAt: NOW(),
        };
        return;
      }
      result = {
        ok: true,
        message: 'Apifox 连接正常',
        detail: `MCP 可用 · 4 个工具 · 项目：${matched.name}`,
        status: 'connected',
        projects,
      };
      project.apifox = {
        ...current,
        configured: true,
        projectName: matched.name,
        status: 'connected',
        message: 'Apifox 连接正常',
        detail: `MCP 可用 · 4 个工具 · 项目：${matched.name}`,
        verifiedAt: NOW(),
      };
    });
    return result;
  }

  async saveBinding(projectId: string, input: ProjectBindingInput): Promise<Project> {
    let updated!: Project;
    this.mutate((draft) => {
      const project = this.getProject(draft, projectId);
      if (!input.connectorId || !input.projectKey || !input.devNodeId) {
        fail('invalid_binding', '飞书项目连接器、空间与开发联调节点都必须填写');
      }
      if (!draft.settings.connectors.find((c) => c.kind === 'feishuProject')?.configured) {
        fail('connector_unconfigured', '请先在设置中配置飞书项目连接器');
      }
      project.binding = {
        connectorId: input.connectorId,
        accountLabel: input.accountLabel ?? 'chenzhihui',
        projectKey: input.projectKey,
        projectName: input.projectName ?? null,
        projectSimpleName: input.projectSimpleName ?? null,
        devNodeId: input.devNodeId,
        devNodeName: input.devNodeName ?? null,
        sampleWorkItemId: input.sampleWorkItemId ?? null,
        verifiedAt: NOW(),
      };
      project.updatedAt = NOW();
      updated = project;
    });
    return clone(updated);
  }

  async verifyBinding(projectId: string): Promise<VerifyResult> {
    const project = this.getProject(this.snapshot, projectId);
    if (!project.binding) {
      return { ok: false, message: '尚未绑定飞书空间与开发联调节点', status: 'unconfigured' };
    }
    return {
      ok: true,
      message: '飞书绑定可用',
      detail: `${project.binding.projectName ?? project.binding.projectKey} · ${project.binding.devNodeName ?? project.binding.devNodeId}`,
      status: 'connected',
      at: NOW(),
    };
  }

  async loadMyStories(projectId: string): Promise<RemoteStory[]> {
    this.getProject(this.snapshot, projectId);
    const linked = new Map(
      this.snapshot.iterations.filter((i) => i.projectId === projectId).map((i) => [i.workItemId, i]),
    );
    const stories: RemoteStory[] = [
      {
        workItemId: '712374811',
        projectKey: 'chapanda_project',
        title: '商品筛选与 SKU 弹窗',
        url: 'https://project.feishu.cn/chapanda_project/story/detail/712374811',
        status: '进行中',
      },
      {
        workItemId: '712374812',
        projectKey: 'chapanda_project',
        title: '商品详情页推荐位',
        url: 'https://project.feishu.cn/chapanda_project/story/detail/712374812',
        status: '待开发',
      },
      {
        workItemId: '712374788',
        projectKey: 'chapanda_project',
        title: '订单列表状态重构',
        url: 'https://project.feishu.cn/chapanda_project/story/detail/712374788',
        status: '进行中',
      },
    ];
    return stories.map((story) => {
      const iteration = linked.get(story.workItemId);
      return {
        ...story,
        alreadyLinked: Boolean(iteration),
        activeIterationId: iteration?.status === 'active' ? iteration.id : null,
      };
    });
  }

  async listFeishuSpaces(projectId: string): Promise<import('../types').FeishuSpaceListResult> {
    this.getProject(this.snapshot, projectId);
    if (!this.snapshot.settings.connectors.find((c) => c.kind === 'feishuProject')?.configured) {
      return { ok: false, message: '请先在设置 → 连接器与凭证中配置飞书项目连接器', spaces: [] };
    }
    return {
      ok: true,
      message: '读取到 2 个有权限的空间',
      spaces: [
        { id: 'chapanda_project', name: 'Chapanda 前端', simpleName: 'chapanda_project' },
        { id: 'saas-customized', name: '国内共享云空间', simpleName: 'saas-customized' },
      ],
    };
  }

  async listFeishuStories(projectId: string, projectKey: string): Promise<import('../types').FeishuStoryListResult> {
    this.getProject(this.snapshot, projectId);
    if (!this.snapshot.settings.connectors.find((c) => c.kind === 'feishuProject')?.configured) {
      return { ok: false, message: '请先在设置 → 连接器与凭证中配置飞书项目连接器', stories: [] };
    }
    const stories: RemoteStory[] = [
      {
        workItemId: '712374811',
        projectKey: 'chapanda_project',
        title: '商品筛选与 SKU 弹窗',
        url: 'https://project.feishu.cn/chapanda_project/story/detail/712374811',
        status: '进行中',
      },
      {
        workItemId: '712374812',
        projectKey: 'chapanda_project',
        title: '商品详情页推荐位',
        url: 'https://project.feishu.cn/chapanda_project/story/detail/712374812',
        status: '待开发',
      },
      {
        workItemId: '712374788',
        projectKey: 'chapanda_project',
        title: '订单列表状态重构',
        url: 'https://project.feishu.cn/chapanda_project/story/detail/712374788',
        status: '进行中',
      },
      {
        workItemId: '712374901',
        projectKey: 'saas-customized',
        title: '共享云空间示例需求',
        url: 'https://project.feishu.cn/saas-customized/story/detail/712374901',
        status: '待开发',
      },
    ];
    const matched = stories.filter((story) => story.projectKey === projectKey);
    return {
      ok: true,
      message: `读取到 ${matched.length} 条我参与的迭代 / 需求`,
      stories: matched,
    };
  }

  async listFeishuWorkItemNodes(
    projectId: string,
    _projectKey: string,
    workItemId: string,
  ): Promise<import('../types').FeishuNodeListResult> {
    this.getProject(this.snapshot, projectId);
    if (!this.snapshot.settings.connectors.find((c) => c.kind === 'feishuProject')?.configured) {
      return { ok: false, message: '请先在设置 → 连接器与凭证中配置飞书项目连接器', nodes: [] };
    }
    const suffix = workItemId || 'template';
    return {
      ok: true,
      message: '读取到 3 个工作流节点',
      nodes: [
        { id: `node_state_16_${suffix}`, key: 'state_16', name: '技术设计评审', status: 'doing' },
        { id: `node_state_6_${suffix}`, key: 'state_6', name: '开发联调', status: 'not_started' },
        { id: `node_state_8_${suffix}`, key: 'state_8', name: '提测', status: 'not_started' },
      ],
    };
  }

  /* -------------------------------------------------------------- iterations */

  async createIteration(input: CreateIterationInput): Promise<Iteration> {
    let created!: Iteration;
    this.mutate((draft) => {
      const project = this.getProject(draft, input.projectId);
      if (!input.workItemId.trim()) fail('invalid_story', '请选择一条飞书需求');
      if (!input.title.trim()) fail('invalid_story', '需求标题不能为空');
      if (!/^https?:\/\//.test(input.prdUrl)) fail('invalid_prd', 'PRD 必须是可访问的飞书云文档链接');
      if (!input.developmentBranch.trim()) fail('invalid_branch', '请选择开发主分支');
      if (!project.branches.includes(input.developmentBranch))
        fail('branch_missing', `开发主分支不存在：${input.developmentBranch}`);
      const defaults = project.defaults;
      const targetBranch = String(defaults.targetBranch ?? 'qa').trim();
      if (!targetBranch) fail('invalid_branch', '请确认提测目标分支');
      const mockPrefix = String(defaults.apiMockPrefix ?? '/mock/');
      const realPrefix = String(defaults.apiRealPrefix ?? '/api/');
      if (!mockPrefix.startsWith('/')) fail('invalid_prefix', 'Mock 前缀必须以 / 开头');
      if (!realPrefix.startsWith('/')) fail('invalid_prefix', '真实前缀必须以 / 开头');
      if (input.apiSource === 'apifox' && !(project.apifox?.configured && project.apifox.projectId)) {
        fail('apifox_unconfigured', '请先在项目设置的 Apifox MCP 中配置访问令牌与 Apifox 项目');
      }
      if (project.platform === 'unsupported')
        fail('platform_unsupported', '远端平台不受支持，不能启动需要自动提交 MR / PR 的迭代');
      if (!project.trellisOk) fail('trellis_missing', '项目缺少 Trellis 能力，无法启动迭代');
      if (
        project.activeIterations > 0 &&
        draft.iterations.some(
          (i) => i.projectId === project.id && i.status === 'active' && i.developmentBranch === input.developmentBranch,
        )
      ) {
        fail('branch_conflict', '同一项目与开发主分支同一时间只允许一个活跃迭代');
      }
      if (
        draft.iterations.some(
          (i) => i.projectId === project.id && i.workItemId === input.workItemId && i.status === 'active',
        )
      ) {
        fail('story_conflict', '该需求在此项目中已有未结束的迭代');
      }
      const agentKind = defaults.agent;
      const agent = draft.settings.agents.find((a) => a.kind === agentKind);
      if (!agent?.available) fail('agent_unavailable', `所选 Agent 不可用：${agentKind}`);
      const storyKey = input.workItemId;
      const tasks = createInitialTasks(storyKey);
      const stage: StageState = {
        key: 'clarify',
        status: 'waiting',
        gate: 'waiting',
        round: 1,
        startedAt: NOW(),
        finishedAt: NOW(),
        sessionId: `s-clarify-${storyKey}`,
        summary: '以架构师视角完成拆解，4 个任务等待逐条审批。',
        files: [],
        evidence: ['PRD 已快照'],
      };
      created = {
        id: `it-${storyKey}`,
        projectId: project.id,
        projectTitle: project.title,
        storyKey,
        workItemId: input.workItemId,
        title: input.title,
        url:
          input.url ||
          `https://project.feishu.cn/${project.binding?.projectKey ?? 'chapanda_project'}/story/detail/${input.workItemId}`,
        prd: {
          url: input.prdUrl,
          token: input.prdUrl.split('/').filter(Boolean).pop() ?? null,
          title: `${input.title} PRD`,
          sha256: fixtureSha(input.prdUrl),
          content: 'PRD 内容快照。',
          fetchedAt: NOW(),
        },
        agent: agentKind,
        status: 'active',
        stage: 'clarify',
        blockedReason: null,
        createdAt: NOW(),
        updatedAt: NOW(),
        startedAt: NOW(),
        finishedAt: null,
        developmentBranch: input.developmentBranch,
        targetBranch,
        config: {
          agent: agentKind,
          developmentBranch: input.developmentBranch,
          targetBranch,
          apiSource: input.apiSource,
          apiSourceLabel: input.apiSource,
          apiLocation:
            input.apiLocation ??
            (input.apiSource === 'apifox' && project.apifox?.projectId
              ? `${project.apifox.projectName ?? `#${project.apifox.projectId}`}（#${project.apifox.projectId}）`
              : null),
          apiLink: input.apiLink ?? null,
          apiMode: input.apiMode,
          mockPrefix,
          realPrefix,
          referenceFiles: defaults.referenceFiles ?? [],
          apifoxProjectId: project.apifox?.projectId ?? null,
          apifoxProjectName: project.apifox?.projectName ?? null,
          apifoxBranch: project.apifox?.branch ?? null,
          skills: draft.settings.skills.map((s) => ({
            skillId: s.skillId,
            name: s.name,
            stageLabel: s.stageLabel,
            version: s.version,
            source: s.source,
            sha256: s.sha256,
          })),
          selfCheck: {
            source: project.selfCheckPrompt ? 'project' : draft.settings.globalSelfCheckPrompt ? 'global' : 'builtin',
            projectPrompt: project.selfCheckPrompt ?? null,
            globalPrompt: draft.settings.globalSelfCheckPrompt ?? null,
            builtinPrompt: draft.settings.builtinSelfCheckPrompt,
            promptSha256: fixtureSha(
              project.selfCheckPrompt ?? draft.settings.globalSelfCheckPrompt ?? draft.settings.builtinSelfCheckPrompt,
            ),
            maxRounds: draft.settings.selfCheckMaxRounds,
          },
        },
        tasks,
        stages: { clarify: stage },
        validationBranch: null,
        validationCommit: null,
        recovery: null,
        submit: null,
        jobs: {},
      };
      draft.iterations.push(created);
      this.recomputeCounts(draft);
    });
    this.emit(this.snapshot.notifications.find((n) => n.iterationId === created.id));
    return clone(created);
  }

  async cancelIteration(id: string): Promise<Iteration> {
    let updated!: Iteration;
    this.mutate((draft) => {
      const iteration = this.requireIteration(draft, id);
      if (iteration.status !== 'active') fail('iteration_closed', '迭代已结束，无法取消');
      iteration.status = 'cancelled';
      iteration.finishedAt = NOW();
      iteration.updatedAt = NOW();
      for (const stage of Object.values(iteration.stages)) {
        if (stage && (stage.status === 'running' || stage.status === 'waiting')) stage.status = 'interrupted';
      }
      this.recomputeCounts(draft);
      updated = iteration;
    });
    return clone(updated);
  }

  async getIteration(id: string): Promise<Iteration> {
    return clone(this.requireIteration(this.snapshot, id));
  }

  /* -------------------------------------------------------------- clarify */

  async startClarify(iterationId: string): Promise<Iteration> {
    let updated!: Iteration;
    this.mutate(
      (draft) => {
        const iteration = this.requireIteration(draft, iterationId);
        if (iteration.stages.clarify?.status === 'passed')
          fail('clarify_locked', '任务清单已全部通过并冻结，不能重新拆解');
        iteration.stages.clarify = {
          ...(iteration.stages.clarify ?? { key: 'clarify', files: [], round: 0 }),
          key: 'clarify',
          status: 'waiting',
          gate: 'waiting',
          round: (iteration.stages.clarify?.round ?? 0) + 1,
          startedAt: NOW(),
          finishedAt: NOW(),
          summary: '以架构师视角完成拆解，任务清单等待逐条审批。',
        };
        iteration.stage = 'clarify';
        iteration.updatedAt = NOW();
        updated = iteration;
      },
      {
        notify: {
          iterationId,
          stage: 'clarify',
          kind: 'waiting',
          title: '需求澄清已完成',
          body: '任务清单已生成，等待你逐条审批',
          actionLabel: '去审批',
        },
      },
    );
    return clone(updated);
  }

  async reworkClarify(iterationId: string): Promise<Iteration> {
    let updated!: Iteration;
    this.mutate((draft) => {
      const iteration = this.requireIteration(draft, iterationId);
      if (iteration.stages.clarify?.status === 'passed') fail('clarify_locked', '任务清单已冻结，不能重新拆解');
      const rejected = iteration.tasks.filter((task) => task.approval === 'rejected');
      if (rejected.length === 0) fail('nothing_to_rework', '没有已退回的任务需要重新拆解');
      for (const task of rejected) {
        task.version += 1;
        task.approval = 'pending';
        task.rejectionFeedback = null;
        task.needsUnlock = null;
      }
      iteration.stages.clarify = {
        ...(iteration.stages.clarify ?? { key: 'clarify', files: [], round: 0 }),
        key: 'clarify',
        status: 'waiting',
        gate: 'waiting',
        round: (iteration.stages.clarify?.round ?? 0) + 1,
        finishedAt: NOW(),
        summary: `已按退回意见重拆 ${rejected.length} 个任务；已通过任务保持锁定。`,
      };
      iteration.updatedAt = NOW();
      updated = iteration;
    });
    return clone(updated);
  }

  async retryStage(iterationId: string, node: FlowNodeKey): Promise<Iteration> {
    const current = this.requireIteration(this.snapshot, iterationId);
    const status = current.stages[node]?.status ?? 'not_started';
    if (!['blocked', 'failed', 'interrupted'].includes(status)) {
      fail('stage_not_retryable', '当前节点没有需要重试的阻塞错误');
    }
    if (node === 'clarify') return this.startClarify(iterationId);
    if (node === 'implement') return this.startImplementation(iterationId);
    if (node === 'accept') return this.startAcceptance(iterationId);
    if (node === 'self-check') return this.startSelfCheck(iterationId);
    if (node === 'recovery') {
      if (current.recovery?.action === 'docs' && current.recovery?.lastInput) {
        return this.recoveryConfigureDocs(iterationId, current.recovery.lastInput);
      }
      return this.recoverySwitchPrefix(iterationId);
    }
    let updated!: Iteration;
    this.mutate((draft) => {
      const iteration = this.requireIteration(draft, iterationId);
      const target = iteration.stages[node] ?? { key: node, files: [], round: 1, gate: 'pending' };
      iteration.stages[node] = {
        ...target,
        key: node,
        status: 'waiting',
        gate: 'waiting',
        error: null,
        summary: node === 'design' ? '页面设计已重试完成，等待确认。' : 'API 实现已重试完成。',
        startedAt: NOW(),
        finishedAt: NOW(),
        progress: null,
      };
      iteration.stage = node;
      iteration.blockedReason = null;
      iteration.updatedAt = NOW();
      updated = iteration;
    });
    return clone(updated);
  }

  async updateTask(iterationId: string, taskId: string, patch: TaskPatch): Promise<Iteration> {
    let updated!: Iteration;
    this.mutate((draft) => {
      const iteration = this.requireIteration(draft, iterationId);
      if (iteration.stages.clarify?.status === 'passed')
        fail('clarify_locked', '任务清单已冻结；工作区改动请通过验收反馈提交');
      const task = this.getTask(iteration, taskId);
      if (task.approval === 'approved' && !task.unlocked) fail('task_locked', `${taskId} 已通过并锁定，请先解锁再修改`);
      if (patch.title !== undefined && !patch.title.trim()) fail('invalid_task', '任务标题不能为空');
      if (patch.estimateHours !== undefined && (!Number.isFinite(patch.estimateHours) || patch.estimateHours <= 0))
        fail('invalid_task', '预估工时必须大于 0');
      if (patch.verificationPoints !== undefined && patch.verificationPoints.filter((p) => p.trim()).length === 0)
        fail('invalid_task', '至少保留一条验证点');
      if (patch.basePrompt !== undefined && !patch.basePrompt.trim()) fail('invalid_task', '基础提示词不能为空');
      Object.assign(task, patch);
      task.version += 1;
      task.approval = 'pending';
      task.unlocked = false;
      task.needsUnlock = null;
      task.rejectionFeedback = null;
      iteration.updatedAt = NOW();
      updated = iteration;
    });
    return clone(updated);
  }

  async approveTask(iterationId: string, taskId: string): Promise<Iteration> {
    let updated!: Iteration;
    this.mutate((draft) => {
      const iteration = this.requireIteration(draft, iterationId);
      const task = this.getTask(iteration, taskId);
      if (iteration.stages.clarify?.status === 'passed') fail('clarify_locked', '任务清单已冻结');
      if (task.approval === 'approved') {
        updated = iteration;
        return;
      }
      if (task.approval === 'rejected') fail('task_rejected', `${taskId} 已退回修改，请先重新拆解或编辑后再审批`);
      task.approval = 'approved';
      task.rejectionFeedback = null;
      task.needsUnlock = null;
      iteration.updatedAt = NOW();
      if (iteration.tasks.every((t) => t.approval === 'approved')) {
        freezeAndBeginParallel(draft, iteration);
      }
      updated = iteration;
    });
    const notification = this.snapshot.notifications.find(
      (n) => n.iterationId === iterationId && n.stage === 'design' && !n.read,
    );
    if (notification && updated.stage === 'design') {
      this.emit(notification);
    }
    return clone(updated);
  }

  async rejectTask(iterationId: string, taskId: string, feedback: string): Promise<Iteration> {
    const text = String(feedback ?? '').trim();
    if (!text) fail('feedback_required', '退回修改时必须填写修改意见');
    let updated!: Iteration;
    this.mutate((draft) => {
      const iteration = this.requireIteration(draft, iterationId);
      if (iteration.stages.clarify?.status === 'passed') fail('clarify_locked', '任务清单已冻结');
      const task = this.getTask(iteration, taskId);
      task.approval = 'rejected';
      task.rejectionFeedback = text;
      task.unlocked = false;
      iteration.updatedAt = NOW();
      updated = iteration;
    });
    return clone(updated);
  }

  async unlockTask(iterationId: string, taskId: string): Promise<Iteration> {
    let updated!: Iteration;
    this.mutate((draft) => {
      const iteration = this.requireIteration(draft, iterationId);
      if (iteration.stages.clarify?.status === 'passed') fail('clarify_locked', '任务清单已冻结，无法解锁');
      const task = this.getTask(iteration, taskId);
      if (task.approval !== 'approved') fail('not_approved', `${taskId} 当前不是已通过状态，无需解锁`);
      task.approval = 'pending';
      task.unlocked = true;
      iteration.updatedAt = NOW();
      updated = iteration;
    });
    return clone(updated);
  }

  async approveAllTasks(iterationId: string): Promise<Iteration> {
    let updated!: Iteration;
    this.mutate((draft) => {
      const iteration = this.requireIteration(draft, iterationId);
      if (iteration.stages.clarify?.status === 'passed') fail('clarify_locked', '任务清单已冻结');
      if (iteration.tasks.some((t) => t.approval === 'rejected'))
        fail('task_rejected', '存在已退回任务，请先重新拆解或编辑后再审批');
      for (const task of iteration.tasks) {
        if (task.approval !== 'approved') task.approval = 'approved';
      }
      freezeAndBeginParallel(draft, iteration);
      updated = iteration;
    });
    return clone(updated);
  }

  /* -------------------------------------------------------------- design / api */

  async submitDesignFeedback(iterationId: string, text: string): Promise<Iteration> {
    const trimmed = String(text ?? '').trim();
    if (!trimmed) fail('feedback_required', '请填写修改说明，或直接在 Artideck 中标注');
    let updated!: Iteration;
    this.mutate((draft) => {
      const iteration = this.requireIteration(draft, iterationId);
      const stage = iteration.stages.design;
      if (!stage || stage.status === 'skipped') fail('stage_unavailable', '当前迭代没有页面设计阶段');
      if (stage.status === 'passed') fail('stage_passed', '页面设计已全部通过并冻结，不能再提交修改说明');
      const round = stage.round + 1;
      stage.round = round;
      stage.status = 'waiting';
      stage.gate = 'waiting';
      stage.finishedAt = NOW();
      stage.summary = `已收到修改说明（第 ${round} 轮），Agent 将读取最新 Artideck 工程并重做设计。`;
      stage.designs = (stage.designs ?? defaultDesignArtifacts(iteration.tasks)).map((design) => ({
        ...design,
        version: design.version + 1,
        approved: false,
        approvedAt: null,
        summary: `${design.summary ?? ''}（按修改说明迭代）`.trim(),
      }));
      iteration.updatedAt = NOW();
      updated = iteration;
    });
    return clone(updated);
  }

  async approveDesign(iterationId: string, taskId: string): Promise<Iteration> {
    let updated!: Iteration;
    this.mutate((draft) => {
      const iteration = this.requireIteration(draft, iterationId);
      const stage = iteration.stages.design;
      if (!stage || stage.status === 'skipped') fail('stage_unavailable', '当前迭代没有页面设计阶段');
      if (stage.status === 'passed') {
        updated = iteration;
        return;
      }
      const design = (stage.designs ?? []).find((d) => d.taskId === taskId);
      if (!design) fail('design_not_found', `没有找到 ${taskId} 的设计稿`);
      design.approved = true;
      design.approvedAt = NOW();
      iteration.updatedAt = NOW();
      if ((stage.designs ?? []).every((d) => d.approved)) {
        stage.status = 'passed';
        stage.gate = 'passed';
        stage.finishedAt = NOW();
        stage.summary = '全部页面设计已通过，设计产物已冻结。';
        maybeConverge(draft, iteration);
      }
      updated = iteration;
    });
    const notification = this.snapshot.notifications.find(
      (n) => n.iterationId === iterationId && n.stage === 'accept' && !n.read,
    );
    if (notification && updated.stage === 'accept') {
      this.emit(notification);
    }
    return clone(updated);
  }

  async submitApiFeedback(iterationId: string, text: string): Promise<Iteration> {
    const trimmed = String(text ?? '').trim();
    if (!trimmed) fail('feedback_required', '请填写修改说明');
    let updated!: Iteration;
    this.mutate((draft) => {
      const iteration = this.requireIteration(draft, iterationId);
      const stage = iteration.stages.api;
      if (!stage || stage.status === 'skipped') fail('stage_unavailable', '当前迭代没有 API 实现阶段');
      if (stage.status === 'passed' && iteration.stage !== 'api')
        fail('stage_passed', 'API 实现已通过并进入后续阶段，不能再重新生成');
      stage.round += 1;
      stage.status = 'passed';
      stage.gate = 'passed';
      stage.finishedAt = NOW();
      stage.questions = (stage.questions ?? []).map((q) => ({
        ...q,
        status: 'answered' as const,
        answer: q.answer ?? '按修改说明处理',
      }));
      stage.files = API_FILES.map((f) => ({
        ...f,
        content: f.content ? `${f.content}\n// 按第 ${stage.round} 轮修改说明更新` : f.content,
      }));
      stage.summary = '已按修改说明重新生成接口与统一函数，证据门禁通过。';
      iteration.updatedAt = NOW();
      maybeConverge(draft, iteration);
      updated = iteration;
    });
    return clone(updated);
  }

  async answerApiQuestions(iterationId: string, answers: AnswerInput[]): Promise<Iteration> {
    if (!answers || answers.length === 0) fail('answers_required', '请至少回答一个未决问题');
    let updated!: Iteration;
    this.mutate((draft) => {
      const iteration = this.requireIteration(draft, iterationId);
      const stage = iteration.stages.api;
      if (!stage) fail('stage_unavailable', '当前迭代没有 API 实现阶段');
      for (const answer of answers) {
        const question = (stage.questions ?? []).find((q) => q.id === answer.questionId);
        if (!question) fail('question_not_found', `未决问题不存在：${answer.questionId}`);
        if (!answer.answer.trim()) fail('answers_required', '回答不能为空');
        question.status = 'answered';
        question.answer = answer.answer.trim();
      }
      stage.round += 1;
      stage.status = 'passed';
      stage.gate = 'passed';
      stage.finishedAt = NOW();
      stage.summary = '已按你的回答补充 API 事实并重跑，证据门禁通过。';
      iteration.updatedAt = NOW();
      maybeConverge(draft, iteration);
      updated = iteration;
    });
    return clone(updated);
  }

  /* -------------------------------------------------------------- implement */

  async syncFeishuTasks(iterationId: string): Promise<Iteration> {
    let updated!: Iteration;
    this.mutate((draft) => {
      const iteration = this.requireIteration(draft, iterationId);
      iteration.tasks.forEach((task, index) => {
        task.execution = task.execution ?? { status: 'not_started' };
        if (!task.execution.feishuTaskId || task.execution.feishuTaskStatus !== 'synced') {
          task.execution.feishuTaskId = task.execution.feishuTaskId || String(98711 + index);
          task.execution.feishuTaskStatus = 'synced';
          task.execution.feishuTaskError = null;
        }
      });
      iteration.updatedAt = NOW();
      updated = iteration;
    });
    return clone(updated);
  }

  async startImplementation(iterationId: string): Promise<Iteration> {
    let updated!: Iteration;
    this.mutate((draft) => {
      const iteration = this.requireIteration(draft, iterationId);
      if (!['implement', 'accept'].includes(iteration.stage)) fail('stage_unavailable', '尚未进入需求实现阶段');
      for (const task of iteration.tasks) {
        if (task.execution?.status === 'implemented') continue;
        task.execution = {
          ...(task.execution ?? {}),
          branch: `story/${iteration.storyKey}/task-${String(task.index + 1).padStart(2, '0')}`,
          worktree: `D:/chapanda-project/.fsp-worktrees/panda-claw-web/wt-story-${iteration.storyKey}-task-${String(task.index + 1).padStart(2, '0')}`,
          status: 'implemented',
          commits: 2,
          changedFiles: ['packages/panel/src/pages/commodity/ListPage.tsx'],
          startedAt: task.execution?.startedAt ?? NOW(),
          finishedAt: NOW(),
          feishuTaskId: task.execution?.feishuTaskId ?? String(98711 + task.index),
          feishuTaskStatus: task.execution?.feishuTaskStatus ?? 'synced',
        };
      }
      finishImplementation(draft, iteration);
      updated = iteration;
    });
    const notification = this.snapshot.notifications.find(
      (n) => n.iterationId === iterationId && n.stage === 'accept' && !n.read,
    );
    if (notification && updated.stage === 'accept') {
      this.emit(notification);
    }
    return clone(updated);
  }

  async retryTask(iterationId: string, taskId: string): Promise<Iteration> {
    let updated!: Iteration;
    this.mutate((draft) => {
      const iteration = this.requireIteration(draft, iterationId);
      const task = this.getTask(iteration, taskId);
      task.execution = {
        ...(task.execution ?? {}),
        branch: task.execution?.branch ?? `story/${iteration.storyKey}/task-${String(task.index + 1).padStart(2, '0')}`,
        worktree:
          task.execution?.worktree ??
          `D:/chapanda-project/.fsp-worktrees/panda-claw-web/wt-story-${iteration.storyKey}-task-${String(task.index + 1).padStart(2, '0')}`,
        status: 'implemented',
        commits: (task.execution?.commits ?? 0) + 1,
        changedFiles: task.execution?.changedFiles?.length
          ? task.execution.changedFiles
          : ['packages/panel/src/pages/commodity/ListPage.tsx'],
        error: null,
        finishedAt: NOW(),
        startedAt: task.execution?.startedAt ?? NOW(),
        feishuTaskId: task.execution?.feishuTaskId ?? String(98711 + task.index),
        feishuTaskStatus: task.execution?.feishuTaskStatus ?? 'synced',
      };
      iteration.updatedAt = NOW();
      if (iteration.stage === 'implement' && iteration.tasks.every((t) => t.execution?.status === 'implemented')) {
        finishImplementation(draft, iteration);
      }
      updated = iteration;
    });
    return clone(updated);
  }

  /* -------------------------------------------------------------- accept */

  async startAcceptance(iterationId: string): Promise<Iteration> {
    let updated!: Iteration;
    this.mutate((draft) => {
      const iteration = this.requireIteration(draft, iterationId);
      if (!iteration.tasks.every((t) => t.execution?.status === 'implemented')) {
        fail('not_implemented', '还有任务未达到「已实现」，暂时不能创建验证分支');
      }
      const stable = ensureValidationBranch(iteration);
      ensureAcceptStage(iteration, stable);
      updated = iteration;
    });
    return clone(updated);
  }

  async submitAcceptance(iterationId: string, taskId: string, passed: boolean, feedback?: string): Promise<Iteration> {
    let updated!: Iteration;
    const before = this.snapshot.iterations.find((item) => item.id === iterationId);
    const completesAcceptance = Boolean(
      passed && before && before.tasks.every((task) => task.taskId === taskId || task.acceptance?.status === 'passed'),
    );
    this.mutate(
      (draft) => {
        const iteration = this.requireIteration(draft, iterationId);
        if (iteration.stage !== 'accept' && iteration.stages.accept?.status !== 'waiting') {
          fail('stage_unavailable', '当前不在实现验收阶段');
        }
        const task = this.getTask(iteration, taskId);
        if (!task.execution || task.execution.status !== 'implemented')
          fail('task_not_ready', `${taskId} 尚未实现完成，不能验收`);
        if (passed) {
          task.acceptance = { status: 'passed', feedback: null, decidedAt: NOW() };
        } else {
          const text = String(feedback ?? '').trim();
          if (!text) fail('feedback_required', '验证不通过时必须填写反馈');
          task.acceptance = { status: 'pending', feedback: text, decidedAt: NOW() };
          task.execution = {
            ...task.execution,
            status: 'implemented',
            reworkCount: (task.execution.reworkCount ?? 0) + 1,
            commits: (task.execution.commits ?? 0) + 1,
            finishedAt: NOW(),
          };
        }
        iteration.updatedAt = NOW();
        if (iteration.tasks.every((t) => t.acceptance?.status === 'passed')) {
          const accept = iteration.stages.accept ?? {
            key: 'accept',
            files: [],
            round: 1,
            gate: 'waiting',
            status: 'waiting',
          };
          accept.status = 'passed';
          accept.gate = 'passed';
          accept.finishedAt = NOW();
          accept.summary = '全部任务验收通过。';
          iteration.stages.accept = accept;
          iteration.stages['self-check'] = {
            key: 'self-check',
            status: 'waiting',
            gate: 'waiting',
            round: 1,
            files: [],
            summary: '验收全部通过，等待你配置任务级自检并手动触发。',
          };
          iteration.stage = 'self-check';
          for (const t of iteration.tasks) {
            if (!t.selfCheck) {
              t.selfCheck = {
                prompt: null,
                source: 'project',
                maxRounds: iteration.config.selfCheck.maxRounds,
                status: 'not_started',
                rounds: [],
                residual: [],
                behaviorChanged: false,
              };
            }
          }
        }
        updated = iteration;
      },
      {
        notify: completesAcceptance
          ? {
              iterationId,
              stage: 'self-check',
              kind: 'waiting',
              title: '自检与合入待触发',
              body: '验收已全部通过，配置任务级自检后手动开始',
              actionLabel: '去自检',
            }
          : undefined,
      },
    );
    return clone(updated);
  }

  /* -------------------------------------------------------------- self-check */

  async saveTaskSelfCheck(iterationId: string, taskId: string, prompt: string | null): Promise<Iteration> {
    let updated!: Iteration;
    this.mutate((draft) => {
      const iteration = this.requireIteration(draft, iterationId);
      const task = this.getTask(iteration, taskId);
      const normalized = typeof prompt === 'string' ? prompt.trim() : '';
      const baseline = iteration.config.selfCheck;
      task.selfCheck = {
        ...(task.selfCheck ?? {
          source: 'project',
          maxRounds: baseline.maxRounds,
          status: 'not_started',
          rounds: [],
          residual: [],
          behaviorChanged: false,
        }),
        prompt: normalized || null,
        source: normalized ? 'task' : baseline.source,
        maxRounds: baseline.maxRounds,
      };
      iteration.updatedAt = NOW();
      updated = iteration;
    });
    return clone(updated);
  }

  async startSelfCheck(iterationId: string, taskId?: string): Promise<Iteration> {
    let updated!: Iteration;
    this.mutate(
      (draft) => {
        const iteration = this.requireIteration(draft, iterationId);
        if (iteration.stage !== 'self-check' && iteration.stages['self-check']?.status !== 'waiting') {
          fail('stage_unavailable', '当前不在自检与合入阶段');
        }
        const targets = taskId
          ? [this.getTask(iteration, taskId)]
          : iteration.tasks.filter((t) => t.selfCheck?.status !== 'passed');
        if (targets.length === 0) fail('nothing_to_check', '所有任务都已完成自检');
        for (const task of targets) {
          const baseline = iteration.config.selfCheck;
          const promptOverride = task.selfCheck?.prompt?.trim() || null;
          const source: TaskSelfCheck['source'] = promptOverride
            ? 'task'
            : baseline.source === 'project' && baseline.projectPrompt
              ? 'project'
              : baseline.source === 'global' && baseline.globalPrompt
                ? 'global'
                : 'builtin';
          const effective = promptOverride ?? baseline.projectPrompt ?? baseline.globalPrompt ?? baseline.builtinPrompt;
          task.selfCheck = {
            prompt: promptOverride,
            source,
            promptSha256: fixtureSha(`${source}:${effective}`),
            maxRounds: baseline.maxRounds,
            status: 'passed',
            rounds: [
              {
                round: 1,
                status: 'passed',
                summary: '独立评审核对验证点与改动文件，未发现残留问题。',
                findings: [],
                changedFiles: [],
                at: NOW(),
              },
            ],
            passed: true,
            residual: [],
            behaviorChanged: false,
            startedAt: NOW(),
            finishedAt: NOW(),
            finishWork: { status: 'done', message: 'trellis-finish-work 已完成，任务文件已归档。' },
          };
        }
        if (iteration.tasks.every((t) => t.selfCheck?.status === 'passed')) {
          const stage = iteration.stages['self-check'] ?? {
            key: 'self-check',
            files: [],
            round: 1,
            gate: 'waiting',
            status: 'waiting',
          };
          stage.status = 'passed';
          stage.gate = 'passed';
          stage.finishedAt = NOW();
          stage.summary = '全部任务自检通过并归档，已合回开发主分支。';
          iteration.stages['self-check'] = stage;
          iteration.stages.integration = {
            key: 'integration',
            status: 'passed',
            gate: 'passed',
            round: 1,
            files: [],
            summary: '全部任务改动（含 Trellis 任务文件）已合并回开发主分支。',
          };
          iteration.stages.recovery = {
            key: 'recovery',
            status: 'waiting',
            gate: 'pending',
            round: 0,
            files: [],
            summary: '可选阶段：两个场景二选一，也可直接跳过。',
          };
          iteration.recovery = {
            status: 'pending',
            action: null,
            mode: iteration.config.apiMode,
            apiSource: iteration.config.apiSource,
            apiLocation: iteration.config.apiLocation ?? null,
            updatedAt: NOW(),
          };
          iteration.stage = 'recovery';
        }
        iteration.updatedAt = NOW();
        updated = iteration;
      },
      {
        notify: {
          iterationId,
          stage: 'recovery',
          kind: 'waiting',
          title: '自检与合入已完成',
          body: '所有任务已归档并合入开发主分支，下一步 Mock 回收',
          actionLabel: '查看 Mock 回收',
        },
      },
    );
    return clone(updated);
  }

  /* -------------------------------------------------------------- recovery / submit */

  async recoverySwitchPrefix(iterationId: string): Promise<Iteration> {
    let updated!: Iteration;
    this.mutate(
      (draft) => {
        const iteration = this.requireIteration(draft, iterationId);
        if (iteration.stage !== 'recovery') fail('stage_unavailable', '当前不在 Mock 回收阶段');
        if (iteration.recovery?.status === 'skipped') fail('recovery_skipped', '已跳过 Mock 回收，不能再修改');
        iteration.recovery = {
          ...(iteration.recovery ?? {}),
          status: 'done',
          action: 'prefix',
          mode: 'real',
          error: null,
          summary: `接口前缀已从 ${iteration.config.mockPrefix} 切换为 ${iteration.config.realPrefix}。`,
          changedFiles: API_FILES.map((f) => ({ ...f, summary: f.summary ? `${f.summary}（真实前缀）` : f.summary })),
          updatedAt: NOW(),
        };
        const stage = iteration.stages.recovery ?? {
          key: 'recovery',
          status: 'waiting',
          gate: 'pending',
          round: 0,
          files: [],
        };
        stage.status = 'waiting';
        stage.gate = 'waiting';
        stage.round += 1;
        stage.finishedAt = NOW();
        stage.files = iteration.recovery.changedFiles ?? [];
        stage.summary = iteration.recovery.summary ?? '';
        iteration.stages.recovery = stage;
        iteration.updatedAt = NOW();
        updated = iteration;
      },
      {
        notify: {
          iterationId,
          stage: 'recovery',
          kind: 'waiting',
          title: 'Mock 回收已完成',
          body: '接口切换已完成，等待你确认差异',
          actionLabel: '查看差异',
        },
      },
    );
    return clone(updated);
  }

  async recoveryConfigureDocs(iterationId: string, input: ApiDocsInput): Promise<Iteration> {
    if (!input.apiSource) fail('invalid_source', '请选择 API 文档来源');
    if (
      input.apiSource !== 'infer' &&
      input.apiSource !== 'apifox' &&
      !String(input.apiLocation ?? input.apiLink ?? '').trim()
    ) {
      fail('invalid_location', '请填写文档链接或文件定位');
    }
    let updated!: Iteration;
    this.mutate(
      (draft) => {
        const iteration = this.requireIteration(draft, iterationId);
        if (iteration.stage !== 'recovery') fail('stage_unavailable', '当前不在 Mock 回收阶段');
        if (iteration.recovery?.status === 'skipped') fail('recovery_skipped', '已跳过 Mock 回收，不能重新配置');
        iteration.recovery = {
          ...(iteration.recovery ?? {}),
          status: 'done',
          action: 'docs',
          apiSource: input.apiSource,
          apiLocation: input.apiLocation ?? null,
          apiLink: input.apiLink ?? null,
          error: null,
          summary: '已按真实 API 文档重跑 API 实现，并同步更新类型、统一函数与调用点。',
          changedFiles: [
            ...API_FILES,
            {
              path: 'packages/panel/src/pages/commodity/ListPage.tsx',
              change: 'modified',
              summary: '按新接口结果调整调用点与适配',
              content: 'export function ListPage() { /* updated call sites */ }',
            },
          ],
          updatedAt: NOW(),
        };
        const stage = iteration.stages.recovery ?? {
          key: 'recovery',
          status: 'waiting',
          gate: 'pending',
          round: 0,
          files: [],
        };
        stage.status = 'waiting';
        stage.gate = 'waiting';
        stage.round += 1;
        stage.finishedAt = NOW();
        stage.files = iteration.recovery.changedFiles ?? [];
        stage.summary = iteration.recovery.summary ?? '';
        iteration.stages.recovery = stage;
        iteration.updatedAt = NOW();
        updated = iteration;
      },
      {
        notify: {
          iterationId,
          stage: 'recovery',
          kind: 'waiting',
          title: 'Mock 回收已完成',
          body: '文档重跑与代码修改已完成，等待你确认差异',
          actionLabel: '查看差异',
        },
      },
    );
    return clone(updated);
  }

  async approveRecovery(iterationId: string): Promise<Iteration> {
    let updated!: Iteration;
    this.mutate((draft) => {
      const iteration = this.requireIteration(draft, iterationId);
      if (iteration.stage !== 'recovery') fail('stage_unavailable', '当前不在 Mock 回收阶段');
      if (!iteration.recovery || !['done', 'pending'].includes(iteration.recovery.status)) {
        fail('recovery_not_ready', 'Mock 回收尚未执行，请先选择场景或直接跳过');
      }
      iteration.recovery = { ...iteration.recovery, status: 'approved', updatedAt: NOW() };
      const stage = iteration.stages.recovery ?? {
        key: 'recovery',
        status: 'waiting',
        gate: 'pending',
        round: 0,
        files: [],
      };
      stage.status = 'passed';
      stage.gate = 'passed';
      stage.finishedAt = NOW();
      stage.summary = iteration.recovery.summary ?? 'Mock 回收已通过。';
      iteration.stages.recovery = stage;
      enterSubmit(iteration);
      updated = iteration;
    });
    return clone(updated);
  }

  async skipRecovery(iterationId: string): Promise<Iteration> {
    let updated!: Iteration;
    this.mutate((draft) => {
      const iteration = this.requireIteration(draft, iterationId);
      if (iteration.stage !== 'recovery') fail('stage_unavailable', '当前不在 Mock 回收阶段');
      iteration.recovery = { ...(iteration.recovery ?? {}), status: 'skipped', action: null, updatedAt: NOW() };
      const stage = iteration.stages.recovery ?? {
        key: 'recovery',
        status: 'waiting',
        gate: 'pending',
        round: 0,
        files: [],
      };
      stage.status = 'skipped';
      stage.gate = 'skipped';
      stage.skipReason = '用户跳过 Mock 回收阶段';
      stage.finishedAt = NOW();
      stage.summary = '已跳过本阶段；跳过状态会写入日志与 MR 描述。';
      iteration.stages.recovery = stage;
      enterSubmit(iteration);
      updated = iteration;
    });
    return clone(updated);
  }

  async createMr(iterationId: string): Promise<Iteration> {
    let updated!: Iteration;
    this.mutate(
      (draft) => {
        const iteration = this.requireIteration(draft, iterationId);
        if (iteration.submit?.mr) {
          // Idempotent: an existing MR/PR is reused even after the stage has passed.
          iteration.submit = { ...iteration.submit, status: 'created', updatedAt: NOW() };
          updated = iteration;
          return;
        }
        if (iteration.stage !== 'submit' || iteration.stages.submit?.status !== 'waiting') {
          fail('stage_unavailable', '当前还不能创建 MR / PR');
        }
        const project = this.getProject(draft, iteration.projectId);
        if (project.platform === 'unsupported') fail('platform_unsupported', '远端平台不受支持，不能自动创建 MR / PR');
        const isYunxiao = project.platform === 'yunxiao';
        iteration.submit = {
          status: 'created',
          mr: {
            platform: isYunxiao ? 'yunxiao' : 'github',
            id: isYunxiao ? '2481' : 'PR-2481',
            number: 2481,
            url: isYunxiao
              ? `https://codeup.aliyun.com/${project.org ?? 'chapanda'}/${project.repo ?? 'project'}/change/2481`
              : `https://github.com/${project.repo ?? 'acme/demo-app'}/pull/2481`,
            title: `feat: ${iteration.title} [${iteration.workItemId}]`,
            sourceBranch: iteration.developmentBranch,
            targetBranch: iteration.targetBranch,
            createdAt: NOW(),
          },
          checks: { clean: true, push: true, api: true, target: true },
          updatedAt: NOW(),
        };
        const stage = iteration.stages.submit ?? {
          key: 'submit',
          status: 'waiting',
          gate: 'waiting',
          round: 1,
          files: [],
        };
        stage.status = 'passed';
        stage.gate = 'passed';
        stage.finishedAt = NOW();
        stage.summary = `${isYunxiao ? 'MR' : 'PR'} #2481 已创建。`;
        iteration.stages.submit = stage;
        iteration.status = 'completed';
        iteration.finishedAt = NOW();
        iteration.updatedAt = NOW();
        this.recomputeCounts(draft);
        updated = iteration;
      },
      {
        notify: {
          iterationId,
          stage: 'submit',
          kind: 'submitted',
          title: '已提测',
          body: 'MR / PR 创建成功，不自动合并、不自动部署',
          actionLabel: '打开 MR',
        },
      },
    );
    return clone(updated);
  }

  /* -------------------------------------------------------------- settings */

  async getSettings(): Promise<SettingsView> {
    return clone(this.snapshot.settings);
  }

  async setSettings(patch: SettingsPatch): Promise<SettingsView> {
    let updated!: SettingsView;
    this.mutate((draft) => {
      const settings = draft.settings;
      if (patch.globalSelfCheckPrompt !== undefined) {
        const normalized = typeof patch.globalSelfCheckPrompt === 'string' ? patch.globalSelfCheckPrompt.trim() : '';
        settings.globalSelfCheckPrompt = normalized || null;
        settings.globalSelfCheckPromptIsCustom = Boolean(normalized);
      }
      if (patch.selfCheckMaxRounds !== undefined) {
        const rounds = Number(patch.selfCheckMaxRounds);
        if (!Number.isInteger(rounds) || rounds < 1 || rounds > 10)
          fail('invalid_rounds', '最大轮次必须是 1–10 的整数');
        settings.selfCheckMaxRounds = rounds;
      }
      if (patch.notificationsEnabled !== undefined) settings.notificationsEnabled = Boolean(patch.notificationsEnabled);
      settings.savedAt = NOW();
      updated = settings;
    });
    return clone(updated);
  }

  async saveCredential(kind: ConnectorKind, input: SaveCredentialInput): Promise<SettingsView> {
    let updated!: SettingsView;
    this.mutate((draft) => {
      const connector = draft.settings.connectors.find((c) => c.kind === kind);
      if (!connector) fail('connector_not_found', `未知连接器：${kind}`);
      const appId = String(input?.appId ?? '').trim();
      const appSecret = String(input?.appSecret ?? '').trim();
      const useFeishuApp = kind === 'feishuDoc' && (appId || appSecret);
      let value = String(input?.value ?? '').trim();
      if (useFeishuApp && (!appId || !appSecret)) {
        fail('invalid_credential', '请同时填写 App ID 和 App Secret');
      }
      if (useFeishuApp) value = JSON.stringify({ type: 'app', appId, appSecret });
      if (!value) fail('invalid_credential', '请填写凭证内容');
      connector.configured = true;
      connector.status = 'connected';
      connector.tail = useFeishuApp ? appId.slice(-4) : value.slice(-4);
      connector.accountLabel = useFeishuApp ? appId : (connector.accountLabel ?? null);
      if (useFeishuApp) connector.detail = `飞书开放平台应用 · App ID 尾号 ${appId.slice(-4)}`;
      connector.storageMode = input.storageMode ?? 'dsh';
      connector.verifiedAt = NOW();
      connector.message = '已保存，等待测试连接';
      connector.apiOk = null;
      connector.gitPushOk = null;
      draft.settings.savedAt = NOW();
      updated = draft.settings;
    });
    return clone(updated);
  }

  async clearCredential(kind: ConnectorKind): Promise<SettingsView> {
    let updated!: SettingsView;
    this.mutate((draft) => {
      const connector = draft.settings.connectors.find((c) => c.kind === kind);
      if (!connector) fail('connector_not_found', `未知连接器：${kind}`);
      connector.configured = false;
      connector.status = 'unconfigured';
      connector.tail = null;
      connector.detail = null;
      connector.message = null;
      connector.verifiedAt = null;
      connector.apiOk = null;
      connector.gitPushOk = null;
      draft.settings.savedAt = NOW();
      updated = draft.settings;
    });
    return clone(updated);
  }

  async verifyConnector(kind: ConnectorKind, projectId?: string): Promise<VerifyResult> {
    const connector = this.snapshot.settings.connectors.find((c) => c.kind === kind);
    if (!connector) fail('connector_not_found', `未知连接器：${kind}`);
    if (!connector.configured) {
      return { ok: false, message: `${connector.label} 尚未配置凭证`, status: 'unconfigured' };
    }
    if (kind === 'feishuProject') {
      const project = projectId ? this.getProject(this.snapshot, projectId) : null;
      const binding = project?.binding ?? null;
      this.mutate((draft) => {
        const c = draft.settings.connectors.find((x) => x.kind === kind);
        if (c) {
          c.status = 'connected';
          c.verifiedAt = NOW();
          c.message = '可读取参与需求与开发联调节点';
          c.apiOk = true;
        }
        draft.settings.savedAt = NOW();
      });
      return {
        ok: true,
        message: '飞书项目连接正常',
        detail: binding
          ? `${binding.projectName ?? binding.projectKey} · ${binding.devNodeName ?? binding.devNodeId}`
          : '可读取参与需求',
        status: 'connected',
        at: NOW(),
        apiOk: true,
      };
    }
    this.mutate((draft) => {
      const c = draft.settings.connectors.find((x) => x.kind === kind);
      if (c) {
        c.status = 'connected';
        c.verifiedAt = NOW();
        c.message = kind === 'feishuDoc' ? '可读取目标文档' : '仓库与 MR / PR 权限正常';
        c.apiOk = true;
        if (kind === 'yunxiao' || kind === 'github') c.gitPushOk = true;
      }
      draft.settings.savedAt = NOW();
    });
    return {
      ok: true,
      message: `${connector.label} 连接正常`,
      detail: undefined,
      status: 'connected',
      at: NOW(),
      apiOk: true,
      gitPushOk: kind === 'yunxiao' || kind === 'github' ? true : null,
    };
  }

  async importGlobalFeishu(kind: 'feishuProject' | 'feishuDoc' = 'feishuProject'): Promise<VerifyResult> {
    if (kind === 'feishuDoc') {
      let result!: VerifyResult;
      this.mutate((draft) => {
        const connector = draft.settings.connectors.find((c) => c.kind === 'feishuDoc');
        if (connector) {
          connector.configured = true;
          connector.status = 'connected';
          connector.tail = 'lark';
          connector.accountLabel = 'cli_demo_lark_app';
          connector.detail = '飞书开放平台应用 · App ID 尾号 lark';
          connector.storageMode = 'dsh';
          connector.verifiedAt = NOW();
          connector.message = '已从全局 OpenAPI MCP 导入应用凭证';
          connector.apiOk = true;
        }
        draft.settings.savedAt = NOW();
        result = {
          ok: true,
          message: '已导入全局飞书开放平台应用凭证',
          detail: 'App ID 尾号 lark · 已写入宿主凭据库',
          status: 'connected',
          at: NOW(),
        };
      });
      return result;
    }
    let result!: VerifyResult;
    this.mutate((draft) => {
      const connector = draft.settings.connectors.find((c) => c.kind === 'feishuProject');
      if (connector) {
        connector.configured = true;
        connector.status = 'connected';
        connector.tail = 'ab12';
        connector.detail = '尾号 ab12 · 全局 MCP 导入';
        connector.storageMode = 'dsh';
        connector.verifiedAt = NOW();
        connector.message = '已从全局 MCP 导入';
        connector.apiOk = true;
      }
      draft.settings.savedAt = NOW();
      result = {
        ok: true,
        message: '已导入全局飞书项目 Token',
        detail: '尾号 ab12 · 已写入宿主凭据库',
        status: 'connected',
        at: NOW(),
      };
    });
    return result;
  }

  async sendTestNotification(): Promise<VerifyResult> {
    let ok = false;
    let message = '阶段强提醒已关闭，未发送通知';
    if (this.snapshot.settings.notificationsEnabled) {
      const iteration = this.snapshot.iterations[0];
      this.mutate((draft) => {
        const record: NotificationRecord = {
          id: `ntf-test-${Date.now()}`,
          iterationId: iteration?.id ?? '',
          projectId: iteration?.projectId ?? '',
          projectTitle: iteration?.projectTitle ?? '',
          storyTitle: iteration?.title ?? '',
          workItemId: iteration?.workItemId ?? '',
          stage: iteration?.stage ?? 'clarify',
          kind: 'done',
          title: '需求领航员 · 测试通知',
          body: '这是一条测试强提醒，点击可回到对应流程节点。',
          actionLabel: '查看',
          createdAt: NOW(),
          read: false,
          clickedAt: null,
          dedupeKey: `test:${Date.now()}`,
        };
        draft.notifications = [record, ...draft.notifications];
      });
      const record = this.snapshot.notifications[0];
      for (const listener of [...this.listeners]) {
        listener({
          type: 'notification',
          rev: this.snapshot.rev,
          at: NOW(),
          notification: clone(record as NotificationRecord),
        });
      }
      ok = true;
      message = '测试通知已发送';
    }
    return { ok, message };
  }

  /* -------------------------------------------------------------- skills */

  private skillFilesOf(skillId: SkillId): {
    version: string;
    source: 'builtin' | 'upload';
    files: Record<string, string>;
  } {
    const skill = this.snapshot.settings.skills.find((s) => s.skillId === skillId);
    if (!skill) fail('skill_not_found', `未知内置技能：${skillId}`);
    if (skill.source === 'upload') {
      const history = this.uploads[skillId] ?? [];
      const latest = history[history.length - 1];
      if (latest) return { version: latest.version, source: 'upload', files: latest.files };
    }
    return {
      version: skill.version,
      source: 'builtin',
      files: { 'SKILL.md': SKILL_BUILTIN_CONTENT[skillId] ?? '# Skill\n' },
    };
  }

  async previewSkillUpload(input: SkillPackageInput): Promise<SkillUploadPreview> {
    const errors: string[] = [];
    let parsed: Record<string, unknown> | null = null;
    try {
      parsed = JSON.parse(String(input.content ?? '')) as Record<string, unknown>;
    } catch {
      errors.push('技能包不是合法的 JSON 文件');
    }
    const skillId = parsed?.skillId as SkillId | undefined;
    const catalogEntry = SKILL_CATALOG.find((s) => s.skillId === skillId);
    if (!parsed?.skillId || !catalogEntry) errors.push('skillId 不匹配：只能覆盖六个内置技能之一');
    const version = typeof parsed?.version === 'string' ? parsed.version.trim() : '';
    if (!/^\d+\.\d+\.\d+([-.][\w.]+)?$/.test(version)) errors.push('version 非法：需要语义化版本号，例如 1.4.0');
    const entry = typeof parsed?.entry === 'string' ? parsed.entry : '';
    const filesRaw =
      parsed?.files && typeof parsed.files === 'object' && !Array.isArray(parsed.files)
        ? (parsed.files as Record<string, unknown>)
        : {};
    const filesMap: Record<string, string> = {};
    for (const [path, content] of Object.entries(filesRaw)) {
      if (typeof content !== 'string') {
        errors.push(`文件不可读：${path}`);
        continue;
      }
      filesMap[path] = content;
    }
    if (!entry) errors.push('缺少入口文件 entry');
    else if (!filesMap[entry] || !filesMap[entry].trim()) errors.push(`入口文件不存在或为空：${entry}`);
    if (Object.keys(filesMap).length === 0) errors.push('技能包至少需要一个文件');
    const scripts = Array.isArray(parsed?.scripts)
      ? (parsed.scripts as unknown[]).filter((s): s is string => typeof s === 'string')
      : [];
    for (const script of scripts) {
      if (!filesMap[script]) errors.push(`脚本不存在：${script}`);
    }

    const skill = skillId ? this.snapshot.settings.skills.find((s) => s.skillId === skillId) : null;
    const currentFiles = skillId && catalogEntry ? this.skillFilesOf(skillId).files : {};
    const files: SkillUploadPreview['files'] = Object.entries(filesMap).map(([path, content]) => {
      const before = currentFiles[path];
      const sha256 = fixtureSha(content);
      const status: SkillUploadPreview['files'][number]['status'] =
        before === undefined ? 'added' : before === content ? 'unchanged' : 'modified';
      return {
        path,
        size: content.length,
        sha256,
        status,
        preview: content.slice(0, 200),
        executable: scripts.includes(path),
      };
    });
    const added = files.filter((f) => f.status === 'added').length;
    const modified = files.filter((f) => f.status === 'modified').length;
    const diffSummary = [
      `新增 ${added} 个文件，修改 ${modified} 个文件，未变 ${files.filter((f) => f.status === 'unchanged').length} 个文件`,
      ...(scripts.length ? [`包含可执行脚本：${scripts.join('、')}（会被选定 Code Agent 执行）`] : []),
    ];
    const contentSha = fixtureSha(JSON.stringify({ skillId, version, filesMap }));
    const previewId = `preview-${++this.previewSeq}`;
    const preview: SkillUploadPreview = {
      previewId,
      skillId: (skillId ?? 'story-clarify') as SkillId,
      skillName: catalogEntry?.name ?? '未知技能',
      version,
      currentVersion: skill?.version ?? '—',
      files,
      scripts,
      diffSummary,
      valid: errors.length === 0,
      errors,
      warnings: scripts.length ? ['上传的技能内容会被选定 Code Agent 执行，请确认来源可信。'] : [],
      requiresConfirmation: errors.length === 0,
      contentSha256: contentSha,
    };
    this.previews.set(previewId, { ...preview, filesMap, skillId: preview.skillId, version });
    return clone(preview);
  }

  async editSkill(skillId: SkillId, input: { files: Record<string, string> }): Promise<SettingsView> {
    const skill = this.snapshot.settings.skills.find((s) => s.skillId === skillId);
    if (!skill) fail('skill_not_found', `未知内置技能：${skillId}`);
    const current = this.skillFilesOf(skillId);
    const files: Record<string, string> = { ...current.files };
    for (const [filePath, content] of Object.entries(input.files ?? {})) {
      if (typeof content !== 'string' || !content.trim())
        fail('invalid_skill_package', `文件内容不能为空：${filePath}`);
      files[filePath] = content;
    }
    const used = new Set<string>([
      skill.version,
      skill.builtinVersion,
      ...(this.uploads[skillId] ?? []).map((item) => item.version),
    ]);
    const bump = (value: string) => {
      const match = /^(\d+)\.(\d+)\.(\d+)/.exec(value);
      return match ? `${match[1]}.${match[2]}.${Number(match[3]) + 1}` : '1.0.1';
    };
    let version = bump(skill.version);
    while (used.has(version)) version = bump(version);
    const entry = files['entry.md'] ? 'entry.md' : Object.keys(files)[0];
    const preview = await this.previewSkillUpload({
      fileName: `${skillId}.json`,
      content: JSON.stringify({ skillId, version, entry, files }),
    });
    if (!preview.valid) fail('invalid_skill_package', preview.errors.join('；') || '技能内容不合法');
    return this.confirmSkillUpload(preview.previewId);
  }

  async confirmSkillUpload(previewId: string): Promise<SettingsView> {
    const preview = this.previews.get(previewId);
    if (!preview) fail('preview_not_found', '预览已失效，请重新选择技能包');
    if (!preview.valid) fail('invalid_skill_package', preview.errors.join('；') || '技能包校验未通过');
    let updated!: SettingsView;
    this.mutate((draft) => {
      const skill = draft.settings.skills.find((s) => s.skillId === preview.skillId);
      if (!skill) fail('skill_not_found', `未知内置技能：${preview.skillId}`);
      const history = this.uploads[preview.skillId] ?? [];
      history.push({ version: preview.version, sha256: preview.contentSha256, files: preview.filesMap, at: NOW() });
      this.uploads[preview.skillId] = history;
      skill.version = preview.version;
      skill.source = 'upload';
      skill.sha256 = preview.contentSha256;
      skill.hasOverride = true;
      skill.previousVersion = history.length >= 2 ? (history[history.length - 2] as SkillUploadRecord).version : null;
      skill.updatedAt = NOW();
      skill.files = Object.keys(preview.filesMap);
      draft.settings.savedAt = NOW();
      updated = draft.settings;
    });
    this.previews.delete(previewId);
    return clone(updated);
  }

  async restoreSkillDefault(skillId: SkillId): Promise<SettingsView> {
    let updated!: SettingsView;
    this.mutate((draft) => {
      const skill = draft.settings.skills.find((s) => s.skillId === skillId);
      if (!skill) fail('skill_not_found', `未知内置技能：${skillId}`);
      skill.version = skill.builtinVersion;
      skill.source = 'builtin';
      skill.sha256 = fixtureSha(`skill:${skillId}:${skill.builtinVersion}`);
      skill.hasOverride = false;
      skill.previousVersion = null;
      skill.updatedAt = NOW();
      skill.files = ['SKILL.md'];
      draft.settings.savedAt = NOW();
      updated = draft.settings;
    });
    return clone(updated);
  }

  async rollbackSkill(skillId: SkillId): Promise<SettingsView> {
    let updated!: SettingsView;
    this.mutate((draft) => {
      const skill = draft.settings.skills.find((s) => s.skillId === skillId);
      if (!skill) fail('skill_not_found', `未知内置技能：${skillId}`);
      const history = this.uploads[skillId] ?? [];
      if (history.length < 2) fail('no_previous_version', '没有可回退的上一覆盖版本');
      history.pop();
      const previous = history[history.length - 1] as SkillUploadRecord;
      skill.version = previous.version;
      skill.source = 'upload';
      skill.sha256 = previous.sha256;
      skill.hasOverride = true;
      skill.previousVersion = history.length >= 2 ? (history[history.length - 2] as SkillUploadRecord).version : null;
      skill.updatedAt = NOW();
      skill.files = Object.keys(previous.files);
      draft.settings.savedAt = NOW();
      updated = draft.settings;
    });
    return clone(updated);
  }

  async readSkill(skillId: SkillId, version?: string): Promise<SkillContent> {
    const skill = this.snapshot.settings.skills.find((s) => s.skillId === skillId);
    if (!skill) fail('skill_not_found', `未知内置技能：${skillId}`);
    const current = this.skillFilesOf(skillId);
    let files = current.files;
    let resolvedVersion = current.version;
    let source = current.source;
    if (version && version !== current.version) {
      const history = this.uploads[skillId] ?? [];
      const hit = history.find((h) => h.version === version);
      if (hit) {
        files = hit.files;
        resolvedVersion = hit.version;
        source = 'upload';
      } else if (version === skill.builtinVersion) {
        files = { 'SKILL.md': SKILL_BUILTIN_CONTENT[skillId] ?? '# Skill\n' };
        resolvedVersion = version;
        source = 'builtin';
      }
    }
    return {
      skillId,
      version: resolvedVersion,
      source,
      files: Object.entries(files).map(([path, content]) => ({ path, content })),
    };
  }

  /* -------------------------------------------------------------- notifications / logs */

  async listNotifications(): Promise<NotificationRecord[]> {
    return clone(this.snapshot.notifications);
  }

  async markNotificationRead(id: string): Promise<void> {
    if (!this.snapshot.notifications.some((n) => n.id === id && !n.read)) return;
    this.mutate((draft) => {
      const record = draft.notifications.find((n) => n.id === id);
      if (record) {
        record.read = true;
        record.clickedAt = NOW();
      }
    });
  }

  async markAllNotificationsRead(): Promise<void> {
    if (this.snapshot.notifications.every((n) => n.read)) return;
    this.mutate((draft) => {
      for (const record of draft.notifications) record.read = true;
    });
  }

  async readLog(
    iterationId: string,
    relPath?: string,
  ): Promise<{ path: string; content: string; format: 'json' | 'text'; exists: boolean }> {
    const iteration = this.requireIteration(this.snapshot, iterationId);
    const date = iteration.createdAt.slice(0, 10);
    const dir = `.pilot-log/${date}_id_${iteration.workItemId}`;
    const path = relPath ?? `${dir}/iteration.json`;
    if (path.endsWith('.json')) {
      return {
        path,
        content: JSON.stringify(
          {
            schemaVersion: 1,
            storyId: iteration.workItemId,
            iterationId: iteration.id,
            stageKey: iteration.stage,
            status: iteration.status,
            updatedAt: iteration.updatedAt,
            config: iteration.config,
            stages: Object.keys(iteration.stages),
            branch: iteration.developmentBranch,
            validationBranch: iteration.validationBranch ?? null,
          },
          null,
          2,
        ),
        format: 'json',
        exists: true,
      };
    }
    return {
      path,
      content: `迭代 ${iteration.workItemId} · ${iteration.title}\n当前阶段：${resolveActiveNode(iteration)}\n分支：${iteration.developmentBranch}\n`,
      format: 'text',
      exists: true,
    };
  }
}

/* ------------------------------------------------------------------ pure transitions (shared with fixtures/tests) */

function createInitialTasks(storyKey: string): Task[] {
  void storyKey;
  const titles = [
    ['T-01', '页面骨架与路由接入', ['page', 'engineering']],
    ['T-02', '商品列表筛选与分页', ['page', 'logic', 'integration']],
    ['T-03', 'SKU 规格弹窗状态联动', ['page', 'logic']],
    ['T-04', '统一商品 API 类型与函数', ['api', 'logic']],
  ] as const;
  return titles.map(([taskId, title, types], index) => ({
    taskId,
    index,
    version: 1,
    title,
    goal: `交付${title}。`,
    types: [...types],
    scope: `${title}的范围。`,
    nonGoals: '不做本任务之外的重构。',
    description: title,
    verificationPoints: [`${title} 的核心行为可验证`, '既有功能无回归'],
    estimateHours: 2 + index * 0.5,
    needsDesign: taskId !== 'T-04',
    basePrompt: `只实现 ${taskId}「${title}」，在任务 worktree 中运行 trellis-start，按验证点回传证据。`,
    dependencies: index === 0 ? [] : [],
    approval: 'pending',
    rejectionFeedback: null,
    execution: null,
    acceptance: null,
    selfCheck: null,
  }));
}

function freezeAndBeginParallel(draft: Snapshot, iteration: Iteration): void {
  const clarify = iteration.stages.clarify ?? {
    key: 'clarify',
    files: [],
    round: 1,
    gate: 'waiting',
    status: 'waiting',
  };
  clarify.status = 'passed';
  clarify.gate = 'passed';
  clarify.finishedAt = NOW();
  clarify.summary = '全部任务通过并冻结，任务清单版本与基础提示词已锁定。';
  iteration.stages.clarify = clarify;

  const designTasks = iteration.tasks.filter((task) => task.needsDesign);
  if (designTasks.length > 0) {
    iteration.stages.design = {
      key: 'design',
      status: 'waiting',
      gate: 'waiting',
      round: 1,
      startedAt: NOW(),
      finishedAt: NOW(),
      sessionId: `s-design-${iteration.storyKey}`,
      branch: `story/${iteration.storyKey}/design`,
      worktree: `D:/chapanda-project/.fsp-worktrees/panda-claw-web/wt-story-${iteration.storyKey}-design`,
      summary: `${designTasks.length} 个页面设计已就绪，等待你在 Artideck 查看 / 标注。`,
      designs: defaultDesignArtifacts(iteration.tasks, false, 1),
      link: ARTIDECK_LINK,
      files: [],
      evidence: ['Artideck 工程已发布', '设计文件已写入 story 分支'],
    };
  } else {
    iteration.stages.design = {
      key: 'design',
      status: 'skipped',
      gate: 'skipped',
      round: 1,
      skipReason: '清单中没有需要页面设计的任务',
      summary: '无需页面设计',
      files: [],
    };
  }

  const apiNeeded = iteration.tasks.some(
    (task) => task.types.includes('api') || task.types.includes('integration') || task.types.includes('logic'),
  );
  if (apiNeeded) {
    iteration.stages.api = {
      key: 'api',
      status: 'waiting',
      gate: 'waiting',
      round: 1,
      startedAt: NOW(),
      finishedAt: NOW(),
      sessionId: `s-api-${iteration.storyKey}`,
      branch: `story/${iteration.storyKey}/api`,
      worktree: `D:/chapanda-project/.fsp-worktrees/panda-claw-web/wt-story-${iteration.storyKey}-api`,
      files: API_FILES,
      questions: API_QUESTIONS.map((q) => ({ ...q })),
      summary: '已生成 12 个接口与统一函数，2 个事实性问题需要你确认。',
      evidence: ['API 文件已生成', '类型检查通过'],
    };
  } else {
    iteration.stages.api = {
      key: 'api',
      status: 'skipped',
      gate: 'skipped',
      round: 1,
      skipReason: '任务清单不需要接口实现',
      summary: '无需接口实现',
      files: [],
    };
  }

  iteration.stage = designTasks.length > 0 ? 'design' : apiNeeded ? 'api' : 'implement';
  iteration.updatedAt = NOW();
  if (iteration.stage === 'design') {
    draft.notifications = [
      {
        id: `ntf-design-${iteration.storyKey}`,
        iterationId: iteration.id,
        projectId: iteration.projectId,
        projectTitle: iteration.projectTitle,
        storyTitle: iteration.title,
        workItemId: iteration.workItemId,
        stage: 'design',
        kind: 'waiting',
        title: '页面设计已完成',
        body: `${iteration.projectTitle} / ${iteration.title}：设计稿已就绪，等待你在 Artideck 查看 / 标注`,
        actionLabel: '查看设计',
        createdAt: NOW(),
        read: false,
        clickedAt: null,
        dedupeKey: `${iteration.id}:design:1:waiting`,
      },
      ...draft.notifications,
    ];
  }
  maybeConverge(draft, iteration);
}

function maybeConverge(draft: Snapshot, iteration: Iteration): void {
  if (!['design', 'api'].includes(iteration.stage)) return;
  const designDone = ['passed', 'skipped'].includes(iteration.stages.design?.status ?? 'skipped');
  const apiDone = ['passed', 'skipped'].includes(iteration.stages.api?.status ?? 'skipped');
  if (!designDone || !apiDone) return;

  iteration.stages.sync = {
    key: 'sync',
    status: 'passed',
    gate: 'passed',
    round: 1,
    startedAt: NOW(),
    finishedAt: NOW(),
    summary: '阶段结果已合入开发主分支，任务提示词已装配，飞书开发联调任务已创建。',
    files: [],
    evidence: ['设计产物已冻结', 'API 契约已冻结', '任务提示词已生成'],
  };
  iteration.stage = 'implement';
  for (const task of iteration.tasks) {
    const n = String(task.index + 1).padStart(2, '0');
    task.execution = {
      ...(task.execution ?? {}),
      branch: `story/${iteration.storyKey}/task-${n}`,
      worktree: `D:/chapanda-project/.fsp-worktrees/panda-claw-web/wt-story-${iteration.storyKey}-task-${n}`,
      status: 'implemented',
      commits: 2,
      changedFiles: ['packages/panel/src/pages/commodity/ListPage.tsx'],
      sessionId: task.execution?.sessionId ?? `s-0${task.index + 3}`,
      feishuTaskId: task.execution?.feishuTaskId ?? String(98711 + task.index),
      feishuTaskStatus: task.execution?.feishuTaskStatus ?? 'synced',
      startedAt: NOW(),
      finishedAt: NOW(),
    };
    task.acceptance = { status: 'pending', feedback: null, decidedAt: null };
  }
  iteration.stages.implement = {
    key: 'implement',
    status: 'passed',
    gate: 'passed',
    round: 1,
    startedAt: NOW(),
    finishedAt: NOW(),
    summary: `${iteration.tasks.length}/${iteration.tasks.length} 任务已实现。`,
    files: [],
  };
  finishImplementation(draft, iteration);
  void draft;
}

function ensureValidationBranch(iteration: Iteration): string {
  if (iteration.validationBranch) return iteration.validationBranch;
  const date = iteration.createdAt.slice(0, 10);
  const suffix = iteration.id.endsWith('-r2') ? '_r2' : '';
  iteration.validationBranch = `verify/${date}_id_${iteration.workItemId}${suffix}`;
  iteration.validationCommit = fixtureSha(`${iteration.id}:${iteration.validationBranch}`).slice(0, 10);
  return iteration.validationBranch;
}

function ensureAcceptStage(iteration: Iteration, branch: string): void {
  const existing = iteration.stages.accept;
  if (existing && existing.status === 'waiting') return;
  iteration.stages.accept = {
    key: 'accept',
    status: 'waiting',
    gate: 'waiting',
    round: (existing?.round ?? 0) + 1,
    startedAt: NOW(),
    finishedAt: NOW(),
    summary: `${iteration.tasks.length} 个任务待验收，验证分支 ${branch} 已更新。`,
    branch,
    files: [],
    evidence: [`refs/heads/${branch} 存在`, '任务分支已依次合并'],
  };
  iteration.stage = 'accept';
  iteration.updatedAt = NOW();
}

function finishImplementation(draft: Snapshot, iteration: Iteration): void {
  const branch = ensureValidationBranch(iteration);
  iteration.stages.implement = {
    ...(iteration.stages.implement ?? { key: 'implement', round: 1, files: [] }),
    key: 'implement',
    status: 'passed',
    gate: 'passed',
    round: Math.max(1, iteration.stages.implement?.round ?? 1),
    finishedAt: NOW(),
    summary: `${iteration.tasks.length}/${iteration.tasks.length} 任务已实现，验证分支 ${branch} 已更新。`,
    files: [],
  };
  ensureAcceptStage(iteration, branch);
  draft.notifications = [
    {
      id: `ntf-accept-${iteration.storyKey}`,
      iterationId: iteration.id,
      projectId: iteration.projectId,
      projectTitle: iteration.projectTitle,
      storyTitle: iteration.title,
      workItemId: iteration.workItemId,
      stage: 'accept',
      kind: 'done',
      title: '实现验收已就绪',
      body: `${iteration.projectTitle} / ${iteration.title}：${iteration.tasks.length} 个任务等待验收，验证分支 ${branch}`,
      actionLabel: '去验收',
      createdAt: NOW(),
      read: false,
      clickedAt: null,
      dedupeKey: `${iteration.id}:accept:1:done`,
    },
    ...draft.notifications,
  ];
  void draft;
}

function enterSubmit(iteration: Iteration): void {
  iteration.stages.submit = {
    key: 'submit',
    status: 'waiting',
    gate: 'waiting',
    round: 1,
    startedAt: NOW(),
    finishedAt: NOW(),
    summary: '开发主分支已包含全部任务与 Trellis 文件，等待创建 MR / PR。',
    files: [],
  };
  iteration.submit = {
    status: 'pending',
    checks: { clean: true, push: true, api: true, target: true },
    updatedAt: NOW(),
  };
  iteration.stage = 'submit';
  iteration.updatedAt = NOW();
}
