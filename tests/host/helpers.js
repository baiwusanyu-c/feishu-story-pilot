import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { StoryPilotService } from '../../src/host/service.js';
import { StoryPilotError } from '../../src/host/errors.js';

export const silentLogger = { info() {}, warn() {}, error() {} };

export async function makeTempDir(prefix = 'fsp-test-') {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

export async function writeTempFile(dir, relPath, content = '') {
  const target = path.join(dir, relPath);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, content, 'utf8');
  return target;
}

/** Scriptable fake GitOps covering every method the Runner/Service call. */
export class FakeGitOps {
  constructor({ root, projectPath }) {
    this.root = root;
    this.projectPath = projectPath;
    this.calls = [];
    this.branches = [
      'main',
      'feature/712374811-product-filter',
      'feature/712374788-order-state',
      'feature/712374801-report-export',
    ];
    this.changedFilesResult = [{ path: 'packages/panel/src/api/commodity.ts', status: 'A' }];
    this.changedFilesByWorktree = new Map();
    this.commitsByWorktree = new Map();
    this.statusResult = { dirty: false, porcelain: '', diffStat: '' };
    this.mergeConflicts = new Map();
    this.validationConflicts = null;
    this.validationCommit = 'merge0001';
    this.heads = new Map();
    this.subject = 'feat: stage work';
    this.ensureStageImpl = null;
    this.failPush = 0;
    this.failProbe = null;
    this.remoteBranches = [];
  }

  worktreesRootFor() {
    return this.root;
  }

  async probe(projectPath) {
    this.calls.push(['probe', projectPath]);
    if (this.failProbe) throw this.failProbe;
    return {
      path: projectPath,
      toplevel: projectPath,
      title: path.basename(projectPath),
      defaultBranch: 'main',
      currentBranch: 'main',
      remoteUrl: 'https://codeup.aliyun.com/chapanda/demo-app.git',
      remoteHost: 'codeup.aliyun.com',
      platform: 'yunxiao',
      org: 'chapanda',
      orgId: 'chapanda',
      repo: 'chapanda/demo-app',
      repoName: 'demo-app',
      branches: [...this.branches],
      dirty: false,
      dirtySummary: null,
      warnings: [],
    };
  }

  async ensureStageWorktree({ project, iteration, stageKey, baseBranch }) {
    this.calls.push(['ensureStageWorktree', { stageKey, baseBranch, storyKey: iteration.storyKey }]);
    if (this.ensureStageImpl) return this.ensureStageImpl({ project, iteration, stageKey, baseBranch });
    const worktree = path.join(this.root, `wt-story-${iteration.storyKey}-${stageKey}`);
    const branch = `story/${iteration.storyKey}/${stageKey}`;
    if (!this.branches.includes(branch)) this.branches.push(branch);
    return { worktree, branch, reused: false, baseBranch };
  }

  async ensureTaskWorktree({ iteration, task, taskNumber: taskNumberArg = null }) {
    const n = String(taskNumberArg ?? (task.index ?? 0) + 1).padStart(2, '0');
    this.calls.push(['ensureTaskWorktree', { taskId: task.taskId, taskNumber: n }]);
    const worktree = path.join(this.root, `wt-story-${iteration.storyKey}-task-${n}`);
    const branch = `story/${iteration.storyKey}/task-${n}`;
    if (!this.branches.includes(branch)) this.branches.push(branch);
    return { worktree, branch, reused: false, baseBranch: iteration.developmentBranch };
  }

  async ensureIntegrationWorktree({ branch, label = 'sync' }) {
    this.calls.push(['ensureIntegrationWorktree', { branch, label }]);
    const safe = String(branch).replace(/[\\/:*?"<>|\s]+/g, '-');
    const worktree = path.join(this.root, `wt-integrate-${label}-${safe}`);
    this.heads.set(worktree, 'base000');
    return { worktree, branch, created: true };
  }

  async mergeBranchInto({ worktree, sourceBranch }) {
    this.calls.push(['mergeBranchInto', { worktree, sourceBranch }]);
    const key = `${worktree}::${sourceBranch}`;
    const conflict = this.mergeConflicts.has(key) || this.mergeConflicts.has(sourceBranch);
    if (conflict) {
      const conflictEntry = this.mergeConflicts.get(key) ?? this.mergeConflicts.get(sourceBranch);
      return {
        merged: false,
        conflict: true,
        conflicts: Array.isArray(conflictEntry) ? conflictEntry : ['src/conflict.ts'],
        message: 'CONFLICT',
      };
    }
    return { merged: true, conflict: false, conflicts: [], message: 'ok' };
  }

  async completeValidationMerge({ worktree }) {
    this.calls.push(['completeValidationMerge', { worktree }]);
    const step = `merge${this.calls.length}`;
    this.heads.set(worktree, step);
    return { commit: step };
  }

  async ensureValidationBranch({ iteration, taskBranches, date = '2026-12-29' }) {
    const branch = `verify/${date}_id_${iteration.workItemId}`;
    this.calls.push(['ensureValidationBranch', { branch, taskBranches: [...taskBranches] }]);
    if (!this.branches.includes(branch)) this.branches.push(branch);
    if (this.validationConflicts) {
      const worktree = path.join(this.root, `wt-integrate-validation-${iteration.workItemId}`);
      this.heads.set(worktree, 'vbase01');
      return {
        branch,
        commit: null,
        merged: taskBranches.slice(0, 1),
        conflicts: this.validationConflicts.conflicts,
        integrationWorktree: worktree,
        conflictSource: this.validationConflicts.sourceBranch ?? taskBranches[0],
      };
    }
    return {
      branch,
      commit: this.validationCommit,
      merged: [...taskBranches],
      conflicts: [],
      integrationWorktree: null,
    };
  }

  async removeWorktree({ worktree }) {
    this.calls.push(['removeWorktree', { worktree }]);
    return { ok: true };
  }

  async head(worktree) {
    if (!this.heads.has(worktree)) this.heads.set(worktree, `head-${Math.random().toString(16).slice(2, 8)}`);
    return this.heads.get(worktree);
  }

  async currentBranch() {
    return 'main';
  }

  async status() {
    return this.statusResult;
  }

  async commitInfo(worktree) {
    return { hash: await this.head(worktree), subject: this.subject, body: '' };
  }

  async commitsBetween(worktree, baseRef) {
    this.calls.push(['commitsBetween', { worktree, baseRef }]);
    if (this.commitsByWorktree.has(worktree)) return this.commitsByWorktree.get(worktree);
    return [{ hash: 'abc123', subject: this.subject }];
  }

  async changedFiles(worktree, baseRef) {
    this.calls.push(['changedFiles', { worktree, baseRef }]);
    if (this.changedFilesByWorktree.has(worktree)) return this.changedFilesByWorktree.get(worktree);
    return this.changedFilesResult;
  }

  async push({ project, worktree, branch }) {
    this.calls.push(['push', { project: project.id, worktree, branch }]);
    if (this.failPush > 0) {
      this.failPush -= 1;
      throw new Error('push rejected (fake)');
    }
    return true;
  }

  async branchExists(_projectPath, branch) {
    return this.branches.includes(branch);
  }

  async remoteBranchExists(_projectPath, branch) {
    return this.remoteBranches.includes(branch);
  }
}

export class FakeTrellis {
  constructor(result = null) {
    this.result = result ?? {
      ok: true,
      version: '0.6.17',
      versionMatches: true,
      warnings: [],
      missing: [],
      checks: { trellisDir: true, startSkill: true, finishSkill: true, taskHelp: true, cli: true },
    };
    this.calls = 0;
  }

  async probe() {
    this.calls += 1;
    return this.result;
  }

  async gate() {
    this.calls += 1;
    return this.result;
  }
}

/** Scriptable agent driver: handler(input) -> result; defaults to a completed minimal report. */
export class FakeAgentDriver {
  constructor() {
    this.calls = [];
    this.handler = null;
    this.cancels = [];
    this.attachCalls = [];
  }

  setHandler(handler) {
    this.handler = handler;
  }

  /** Opt in to session re-attachment after a restart; no attach method exists until called. */
  setAttachHandler(handler) {
    this.attachCalls = [];
    this.attach = async (input) => {
      this.attachCalls.push(input);
      const result = typeof handler === 'function' ? await handler(input) : null;
      if (!result) return null;
      return {
        sessionId: result.sessionId ?? input.sessionId,
        outcome: result.outcome ?? 'completed',
        summary: result.summary ?? '',
        data: result.data ?? {},
        evidence: result.evidence ?? [],
        changedFiles: result.changedFiles ?? [],
        openQuestions: result.openQuestions ?? [],
        behaviorChanged: result.behaviorChanged ?? false,
        affectedTaskIds: result.affectedTaskIds ?? [],
        error: result.error ?? null,
        report: result.report ?? { status: result.outcome ?? 'completed' },
        sessionReused: true,
        sessionCreated: false,
      };
    };
    return this;
  }

  async launch(input) {
    this.calls.push(input);
    if (typeof input.onSession === 'function') await input.onSession('fake-session-1');
    const result =
      typeof this.handler === 'function'
        ? await this.handler(input, this.calls.length)
        : { outcome: 'completed', summary: 'fake completed', data: {}, evidence: [] };
    return {
      sessionId: result.sessionId ?? 'fake-session-1',
      outcome: result.outcome ?? 'completed',
      summary: result.summary ?? '',
      data: result.data ?? {},
      evidence: result.evidence ?? [],
      changedFiles: result.changedFiles ?? [],
      openQuestions: result.openQuestions ?? [],
      behaviorChanged: result.behaviorChanged ?? false,
      affectedTaskIds: result.affectedTaskIds ?? [],
      error: result.error ?? null,
      report: result.report ?? null,
    };
  }

  async cancel({ sessionId }) {
    this.cancels.push(sessionId);
    return true;
  }
}

export class FakeFeishuProject {
  constructor() {
    this.calls = [];
    this.stories = [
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
    ];
    this.failVerify = false;
    this.failCreate = false;
    this.devNode = { ok: true, id: 'dev-node-1', name: '开发联调' };
    this.spaces = [{ id: 'chapanda_project', name: 'Chapanda 前端', simpleName: 'chapanda_project' }];
    this.nodes = [
      { id: 'node_state_16_712374811', key: 'state_16', name: '技术设计评审', status: 'doing' },
      { id: 'node_state_6_712374811', key: 'state_6', name: '开发联调', status: 'not_started' },
      { id: 'node_state_8_712374811', key: 'state_8', name: '提测', status: 'not_started' },
    ];
    this.createdTasks = [];
    this.existingTasks = new Map();
  }

  async verify() {
    this.calls.push(['verify']);
    if (this.failVerify) throw new StoryPilotError('feishu_token_invalid', '飞书项目 MCP Token 无效或已过期');
    return {
      ok: true,
      spaces: this.spaces.map((space) => ({ ...space })),
      statuses: [],
    };
  }

  async listSpaces() {
    this.calls.push(['listSpaces']);
    return this.spaces.map((space) => ({ ...space }));
  }

  async loadMyStories() {
    this.calls.push(['loadMyStories']);
    return this.stories.map((story) => ({ ...story }));
  }

  async listWorkItemNodes({ projectKey, workItemId }) {
    this.calls.push(['listWorkItemNodes', projectKey, workItemId]);
    return this.nodes.map((node) => ({ ...node }));
  }

  async getDevNode({ projectKey, devNodeId, workItemId = null }) {
    this.calls.push(['getDevNode', projectKey, devNodeId, workItemId]);
    return { ...this.devNode };
  }

  async createDevTask(input) {
    this.calls.push(['createDevTask', input]);
    if (this.failCreate) throw new StoryPilotError('feishu_task_sync_failed', '飞书任务创建失败（fake）');
    const title = `【前端】${input.title}`;
    if (this.existingTasks.has(title)) return { ok: true, id: this.existingTasks.get(title), reused: true };
    const id = String(99001 + this.createdTasks.length);
    this.createdTasks.push({ ...input, id });
    this.existingTasks.set(title, id);
    return { ok: true, id, reused: false };
  }
}

export class FakeDocClient {
  constructor() {
    this.calls = [];
    this.fail = null;
    this.docs = new Map();
  }

  async verify() {
    return { ok: true, message: '飞书云文档连接正常', detail: 'chenzhihui', apiOk: true };
  }

  async fetchDocument({ url }) {
    this.calls.push(['fetchDocument', url]);
    if (this.fail) throw this.fail;
    const token = String(url).split('/').pop() ?? 'doc';
    return {
      token,
      title: '商品列表二期 PRD',
      content: 'PRD 正文内容',
      sha256: 'abc123',
      fetchedAt: '2026-12-29T00:00:00.000Z',
    };
  }
}

export class FakeReviewClient {
  constructor({ platform = 'yunxiao' } = {}) {
    this.platform = platform;
    this.calls = [];
    this.existing = null;
    this.fail = null;
    this.seq = 0;
  }

  async verify() {
    return { ok: true, message: 'ok' };
  }

  async createChangeRequest(input) {
    this.calls.push(['createChangeRequest', input]);
    if (this.fail) throw this.fail;
    this.seq += 1;
    return {
      platform: 'yunxiao',
      id: String(2480 + this.seq),
      number: String(2480 + this.seq),
      url: `https://codeup.aliyun.com/chapanda/demo-app/change/${2480 + this.seq}`,
      merged: false,
    };
  }

  async findOpenPull(input) {
    this.calls.push(['findOpenPull', input]);
    return this.existing;
  }

  async createPullRequest(input) {
    this.calls.push(['createPullRequest', input]);
    if (this.fail) throw this.fail;
    this.seq += 1;
    return {
      id: String(100 + this.seq),
      number: 100 + this.seq,
      url: `https://github.com/chapanda/demo-app/pull/${100 + this.seq}`,
    };
  }
}

export class FakeDshCredentials {
  constructor() {
    this.map = new Map();
    this.calls = [];
  }

  async readRecord(key) {
    this.calls.push(['readRecord', key]);
    return this.map.get(key);
  }

  async modifyRecord(key, mutate) {
    this.calls.push(['modifyRecord', key]);
    const current = this.map.get(key);
    const next = await mutate(current);
    if (next !== undefined) this.map.set(key, next);
    return next ?? current;
  }

  async deleteRecord(key) {
    this.calls.push(['deleteRecord', key]);
    this.map.delete(key);
  }

  async describeRecord(key) {
    const rec = this.map.get(key);
    return { configured: Boolean(rec), kind: rec?.kind, writable: true };
  }

  async listRecords() {
    return [...this.map.entries()].map(([key, rec]) => ({ key, kind: rec.kind }));
  }
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function waitUntil(predicate, { timeoutMs = 8000, intervalMs = 10 } = {}) {
  const start = Date.now();
  for (;;) {
    const value = await predicate();
    if (value) return value;
    if (Date.now() - start > timeoutMs) throw new Error('waitUntil timed out');
    await sleep(intervalMs);
  }
}

const PRD_URL = 'https://chapanda.feishu.cn/docx/CommodityListPhase2';

const CLARIFY_TASKS = [
  {
    taskId: 'T-01',
    title: '页面骨架与路由接入',
    goal: '接入路由与页面壳',
    types: ['page', 'engineering'],
    scope: '路由、页面壳、权限边界',
    nonGoals: '不实现列表筛选',
    description: '接入路由、页面壳与权限边界',
    verificationPoints: ['路由可进入', '未授权角色看不到入口'],
    estimateHours: 2,
    needsDesign: true,
    basePrompt: '只实现 T-01「页面骨架与路由接入」。',
    dependencies: [],
  },
  {
    taskId: 'T-02',
    title: '商品列表筛选与分页',
    goal: '交付列表筛选与分页',
    types: ['page', 'logic', 'integration'],
    scope: '筛选、分页、URL 同步与空态',
    nonGoals: '不改 SKU 弹窗',
    description: '筛选、分页、URL 同步与空态',
    verificationPoints: ['筛选条件同步到 URL', '切换分页不清空筛选', '空态与错误态区分'],
    estimateHours: 2.5,
    needsDesign: true,
    basePrompt: '只实现 T-02「商品列表筛选与分页」。',
    dependencies: ['T-03'],
  },
  {
    taskId: 'T-03',
    title: '统一商品 API 类型与函数',
    goal: '交付商品接口类型与统一函数',
    types: ['api', 'logic'],
    scope: '类型、统一函数与错误映射',
    nonGoals: '不实现页面交互',
    description: '类型、统一函数与错误映射',
    verificationPoints: ['类型覆盖列表与 SKU 接口', '统一函数按前缀切换'],
    estimateHours: 1.5,
    needsDesign: false,
    basePrompt: '只实现 T-03「统一商品 API 类型与函数」。',
    dependencies: [],
  },
];

export { CLARIFY_TASKS, PRD_URL };

/**
 * Default ScriptedAgent: produces stage-appropriate structured data for the real pipeline.
 * Tests can override driver.handler for specific scenarios.
 */
export function defaultAgentHandler() {
  return async (input) => {
    const title = String(input.title ?? '');
    if (title.includes('· clarify')) {
      return {
        outcome: 'completed',
        summary: '已拆解 3 个任务',
        data: { tasks: CLARIFY_TASKS },
        evidence: ['PRD 已读取'],
      };
    }
    if (title.includes('· design')) {
      return {
        outcome: 'completed',
        summary: '已产出 2 个页面设计',
        data: {
          designs: [
            {
              taskId: 'T-01',
              link: 'https://artideck.dev/a/demo',
              summary: '页面骨架',
              files: [{ path: 'design/t-01.html', change: 'added', content: '<main></main>' }],
            },
            {
              taskId: 'T-02',
              link: 'https://artideck.dev/a/demo',
              summary: '列表筛选',
              files: [{ path: 'design/t-02.html', change: 'added', content: '<section></section>' }],
            },
          ],
        },
        evidence: ['Artideck 工程已发布'],
      };
    }
    if (title.includes('· api')) {
      return {
        outcome: 'completed',
        summary: '已生成 2 个接口与统一函数',
        data: {
          files: [
            {
              path: 'packages/panel/src/api/commodity.ts',
              change: 'added',
              summary: '新增统一接口函数',
              content: 'export const list = () => [];',
            },
            {
              path: 'packages/panel/src/api/types.ts',
              change: 'added',
              summary: '新增类型',
              content: 'export interface Item { id: string }',
            },
          ],
          endpoints: [
            { name: 'list', status: 'done' },
            { name: 'detail', status: 'done' },
          ],
          questions: [],
        },
        evidence: ['类型检查通过'],
      };
    }
    if (title.includes('self-check review')) {
      return {
        outcome: 'completed',
        summary: '独立评审通过',
        data: { passed: true, findings: [], summary: '未发现残留问题' },
      };
    }
    if (title.includes('finish-work')) {
      return { outcome: 'completed', summary: 'trellis-finish-work 已完成归档', data: {} };
    }
    if (title.includes('· recovery')) {
      return { outcome: 'completed', summary: '回收完成', data: {}, evidence: ['回收改动已写入 recovery 分支'] };
    }
    if (title.includes('· conflict')) {
      return { outcome: 'completed', summary: '冲突已解决', data: {} };
    }
    return {
      outcome: 'completed',
      summary: '任务实现完成',
      data: { commits: 1, changedFiles: ['packages/panel/src/pages/commodity/ListPage.tsx'] },
      evidence: ['验证点逐条自测通过'],
    };
  };
}

/**
 * Build a StoryPilotService wired with fakes + temp dirs. With `seedProject: true` it adds the
 * project through the real RPC methods, binds it and writes the project-level fixtures.
 */
export async function createTestHost({
  seedProject = true,
  seedBinding = true,
  trellisResult = null,
  config = {},
  withFeishu = true,
  withReview = true,
  withDoc = true,
  agentHandler = null,
  projectDefaults = {},
} = {}) {
  const base = await makeTempDir('fsp-host-');
  const dataDir = path.join(base, 'data-root');
  const repoDir = path.join(base, 'demo-app');
  await fs.mkdir(repoDir, { recursive: true });
  await fs.mkdir(dataDir, { recursive: true });
  // Reference files used by the default project defaults (relative to the repo).
  await writeTempFile(repoDir, 'packages/panel/src/api/commodity.ts', '// ref\n');
  const worktreesRoot = path.join(base, 'worktrees');
  await fs.mkdir(worktreesRoot, { recursive: true });
  const git = new FakeGitOps({ root: worktreesRoot, projectPath: repoDir });
  const trellis = new FakeTrellis(trellisResult ?? undefined);
  const agentDriver = new FakeAgentDriver();
  agentDriver.setHandler(agentHandler ?? defaultAgentHandler());
  const feishu = new FakeFeishuProject();
  const docClient = new FakeDocClient();
  const review = new FakeReviewClient();
  const dshCredentials = new FakeDshCredentials();
  const notifications = [];
  const desktopNotifier = async (record) => {
    notifications.push(record);
  };
  const agents = [
    { kind: 'codex', label: 'Codex', available: true, version: '0.9.2', detail: '默认 Agent' },
    { kind: 'claude', label: 'Claude Code', available: true, version: '2.1.30', detail: '本机已登录' },
    { kind: 'dsh', label: 'DSH', available: true, version: '0.4.0-rc.1', detail: '本机工作流可用' },
  ];
  const apifoxFake = {
    async verify({ projectId = null } = {}) {
      return {
        ok: true,
        message: 'Apifox 连接正常',
        detail: 'MCP 可用 · 2 个工具',
        apiOk: true,
        projects: [{ id: '1', name: '商品中心' }],
        ...(projectId ? { project: { id: '1', name: '商品中心' } } : {}),
      };
    },
    async listProjects() {
      return [{ id: '1', name: '商品中心' }];
    },
  };
  const clients = {
    feishuProject: withFeishu ? feishu : null,
    feishuDoc: withDoc ? docClient : null,
    apifox: apifoxFake,
    yunxiao: withReview ? review : null,
    github: withReview ? review : null,
  };
  const service = new StoryPilotService({
    config: {
      dataDir,
      retryDelayMs: 0,
      timezone: 'Asia/Shanghai',
      tickIntervalMs: 60000,
      watchHeartbeatMs: 30,
      globalMcpServersFile: path.join(base, 'no-such-global-servers.json'),
      globalSecretsFile: path.join(base, 'no-such-global-secrets.json'),
      ...config,
    },
    credentials: dshCredentials,
    logger: silentLogger,
    overrides: {
      git,
      trellis,
      agentDriver,
      clients,
      probeAgents: async () => agents,
      desktopNotifier,
      env: {},
    },
  });
  await service.whenReady();
  let project = null;
  if (seedProject) {
    project = await service.addProject(repoDir, 'demo-app');
    // Apifox access token is global; each project only selects its Apifox project scope.
    await service.saveCredential('apifox', { value: 'apifox-token-123456', storageMode: 'dsh' });
    await service.verifyConnector('apifox');
    const apifoxSaved = await service.saveProjectApifox(project.id, {
      projectId: '1',
      projectName: '商品中心',
    });
    project = apifoxSaved.project ?? project;
    if (seedBinding) {
      if (withFeishu) {
        await service.saveCredential('feishuProject', { value: 'feishu-token-123456', storageMode: 'dsh' });
        await service.verifyConnector('feishuProject');
      }
      project = await service.saveBinding(project.id, {
        connectorId: 'feishuProject',
        projectKey: 'chapanda_project',
        devNodeId: 'dev-node-1',
        projectName: 'Chapanda 前端',
        devNodeName: '开发联调',
        accountLabel: 'chenzhihui',
      });
    }
    if (projectDefaults && Object.keys(projectDefaults).length > 0) {
      project = await service.updateProjectConfig(project.id, { defaults: projectDefaults });
    }
  }
  return {
    service,
    base,
    dataDir,
    repoDir,
    worktreesRoot,
    git,
    trellis,
    agentDriver,
    feishu,
    docClient,
    review,
    dshCredentials,
    notifications,
    desktopNotifier,
    apifoxFake,
    project,
  };
}

/** Create a complete iteration through RPC and resolve the clarify stage into waiting tasks. */
export async function createIterationViaRpc(service, project, overrides = {}) {
  const input = {
    projectId: project.id,
    workItemId: '712374811',
    title: '商品筛选与 SKU 弹窗',
    url: 'https://project.feishu.cn/chapanda_project/story/detail/712374811',
    prdUrl: PRD_URL,
    agent: 'codex',
    developmentBranch: 'feature/712374811-product-filter',
    targetBranch: 'qa',
    apiSource: 'apifox',
    apiLocation: '商品中心 / 商品 / SKU / 库存',
    apiMode: 'mock',
    referenceFiles: [],
    ...overrides,
  };
  const iteration = await service.createIteration(input);
  await service.runner.waitForIdle();
  return service.getIteration(iteration.id);
}

export { StoryPilotError };
