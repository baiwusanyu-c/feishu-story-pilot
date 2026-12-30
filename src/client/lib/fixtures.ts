/**
 * Demo fixtures for the standalone preview, Storybook and Playwright.
 *
 * `createDemoSnapshot({ scenario })` renders the same story #712374811 at each stage of the
 * pipeline while keeping the surrounding project/iteration data stable, so every artboard state
 * has a reproducible snapshot. The Host never imports this module.
 */
import type {
  AgentStatus,
  ArtifactFile,
  ConnectorState,
  DesignArtifact,
  FlowNodeKey,
  Iteration,
  IterationConfig,
  NotificationRecord,
  Project,
  SelfCheckBaseline,
  SettingsView,
  SkillRef,
  SkillView,
  Snapshot,
  StageKey,
  StageState,
  Task,
  TaskSelfCheck,
} from '../types';
import { pendingTodoOf } from './flow';

export type DemoScenario =
  'clarify' | 'design' | 'api' | 'parallel' | 'implement' | 'accept' | 'self-check' | 'recovery' | 'submit' | 'empty';

export const DEMO_SCENARIOS: readonly DemoScenario[] = [
  'clarify',
  'design',
  'api',
  'parallel',
  'implement',
  'accept',
  'self-check',
  'recovery',
  'submit',
  'empty',
];

export const ARTIDECK_LINK = 'https://artideck.dev/a/H4RXccHd0dg5i3bev4XPq';

const BUILTIN_SELF_CHECK = `检查需求边界与已批准任务范围，逐条核对验证点是否都有证据；
检查组件、类型与 API 分层是否符合项目约定，不新增过度设计；
必要时补充测试与文档，并说明残留风险。`;

const GLOBAL_SELF_CHECK = `检查需求边界、验证点、组件与类型规范；不新增过度设计，必要时补充文档与测试。`;

const REFERENCE_FILES = ['packages/panel/src/api/commodity.ts', 'packages/panel/src/api/types/commodity.d.ts'];

function iso(base: number, deltaMinutes: number): string {
  return new Date(base + deltaMinutes * 60_000).toISOString();
}

const BUILTIN_SKILL_VERSIONS: Record<string, string> = {
  'story-clarify': '1.3.0',
  'api-apifox': '1.2.0',
  'api-yunxiao': '1.0.0',
  'api-local-md': '1.1.0',
  'api-feishu-doc': '1.1.0',
  'api-infer': '1.0.0',
};

export const SKILL_CATALOG: Array<{
  skillId: SkillRef['skillId'];
  name: string;
  stageLabel: string;
  dependencies: string[];
}> = [
  {
    skillId: 'story-clarify',
    name: '需求澄清任务拆分',
    stageLabel: '需求澄清',
    dependencies: ['飞书文档', '项目代码'],
  },
  { skillId: 'api-apifox', name: 'Apifox API 接口实现', stageLabel: 'API 实现', dependencies: ['Apifox MCP'] },
  { skillId: 'api-yunxiao', name: '云效文件 API 接口实现', stageLabel: 'API 实现', dependencies: ['云效'] },
  {
    skillId: 'api-local-md',
    name: '本地 Markdown API 接口实现',
    stageLabel: 'API 实现',
    dependencies: ['本地文件快照'],
  },
  { skillId: 'api-feishu-doc', name: '飞书云文档 API 接口实现', stageLabel: 'API 实现', dependencies: ['飞书云文档'] },
  { skillId: 'api-infer', name: 'PRD + 项目代码推导 API', stageLabel: 'API 实现', dependencies: ['PRD', '项目代码'] },
];

function makeSkillRefs(): SkillRef[] {
  return SKILL_CATALOG.map((entry) => ({
    skillId: entry.skillId,
    name: entry.name,
    stageLabel: entry.stageLabel,
    version: entry.skillId === 'story-clarify' ? '1.4.0' : (BUILTIN_SKILL_VERSIONS[entry.skillId] ?? '1.0.0'),
    source: entry.skillId === 'story-clarify' ? 'upload' : 'builtin',
    sha256: sha(`skill:${entry.skillId}`),
  }));
}

/** Deterministic pseudo digest for fixture snapshots. */
function sha(seed: string): string {
  let h1 = 0xdeadbeef ^ seed.length;
  let h2 = 0x41c6ce57 ^ seed.length;
  for (let i = 0; i < seed.length; i += 1) {
    const ch = seed.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  const hex = (n: number): string => (n >>> 0).toString(16).padStart(8, '0');
  return `${hex(h2)}${hex(h1)}${hex(h1 ^ h2)}${hex(h1 + h2)}${hex(h1)}${hex(h2)}${hex(h1 ^ 0x5bd1e995)}${hex(h2 ^ 0x9e3779b9)}`;
}

function baseline(projectPrompt: string | null, maxRounds: number): SelfCheckBaseline {
  const source: SelfCheckBaseline['source'] = projectPrompt ? 'project' : 'global';
  const prompt = projectPrompt || GLOBAL_SELF_CHECK;
  return {
    source,
    projectPrompt,
    globalPrompt: GLOBAL_SELF_CHECK,
    builtinPrompt: BUILTIN_SELF_CHECK,
    promptSha256: sha(prompt),
    maxRounds,
  };
}

function iterationConfig(
  partial: Partial<IterationConfig> & Pick<IterationConfig, 'agent' | 'developmentBranch'>,
  base: number,
): IterationConfig {
  const selfCheck = partial.selfCheck ?? baseline(null, 3);
  return {
    agent: partial.agent,
    developmentBranch: partial.developmentBranch,
    targetBranch: partial.targetBranch ?? 'qa',
    apiSource: partial.apiSource ?? 'apifox',
    apiSourceLabel: partial.apiSourceLabel ?? 'Apifox · 商品中心',
    apiLocation: partial.apiLocation ?? '商品中心 / 商品 / SKU / 库存',
    apiLink: partial.apiLink ?? null,
    apiMode: partial.apiMode ?? 'mock',
    mockPrefix: partial.mockPrefix ?? '/mock/',
    realPrefix: partial.realPrefix ?? '/api/',
    referenceFiles: partial.referenceFiles ?? REFERENCE_FILES,
    apifoxProjectId: partial.apifoxProjectId ?? (partial.apiSource === 'apifox' ? '6299214' : null),
    apifoxProjectName:
      partial.apifoxProjectName ?? (partial.apiSource === 'apifox' ? 'chapanda-website-service' : null),
    apifoxBranch: partial.apifoxBranch ?? null,
    skills: partial.skills ?? makeSkillRefs(),
    selfCheck,
  };
  void base;
}

/* ------------------------------------------------------------------ tasks */

interface TaskSeed {
  taskId: string;
  title: string;
  goal: string;
  types: string[];
  scope: string;
  nonGoals: string;
  description: string;
  verificationPoints: string[];
  estimateHours: number;
  needsDesign: boolean;
  basePrompt: string;
  dependencies: string[];
  approval: Task['approval'];
  execution?: Task['execution'];
  acceptance?: Task['acceptance'];
  selfCheck?: TaskSelfCheck | null;
  version?: number;
}

function makeTask(seed: TaskSeed, index: number): Task {
  return {
    taskId: seed.taskId,
    index,
    version: seed.version ?? 2,
    title: seed.title,
    goal: seed.goal,
    types: seed.types,
    scope: seed.scope,
    nonGoals: seed.nonGoals,
    description: seed.description,
    verificationPoints: seed.verificationPoints,
    estimateHours: seed.estimateHours,
    needsDesign: seed.needsDesign,
    basePrompt: seed.basePrompt,
    dependencies: seed.dependencies,
    approval: seed.approval,
    rejectionFeedback: null,
    execution: seed.execution ?? null,
    acceptance: seed.acceptance ?? null,
    selfCheck: seed.selfCheck ?? null,
  };
}

function baseTaskSeeds(): TaskSeed[] {
  return [
    {
      taskId: 'T-01',
      title: '页面骨架与路由接入',
      goal: '接入路由、页面壳与权限边界，让后续页面和弹窗有稳定挂载点。',
      types: ['page', 'engineering'],
      scope: '路由、页面壳、权限守卫与入口挂载。',
      nonGoals: '不实现列表筛选、SKU 弹窗与接口逻辑。',
      description: '接入路由、页面壳与权限边界',
      verificationPoints: ['路由可进入且刷新后保持当前页', '未授权角色看不到入口', '页面壳无控制台报错'],
      estimateHours: 2,
      needsDesign: true,
      basePrompt:
        '只实现 T-01「页面骨架与路由接入」。不改列表筛选逻辑，不新增状态库。页面设计通过后引用 Artideck 产物；在任务 worktree 中运行 trellis-start。',
      dependencies: [],
      approval: 'approved',
      version: 2,
    },
    {
      taskId: 'T-02',
      title: '商品列表筛选与分页',
      goal: '交付可用的商品列表筛选、分页、URL 同步与空态。',
      types: ['page', 'logic', 'integration'],
      scope: '筛选条件、分页、URL 同步、空态与错误态。',
      nonGoals: '不改 SKU 弹窗，不改接口契约定义。',
      description: '筛选、分页、URL 同步与空态',
      verificationPoints: [
        '筛选条件同步到 URL，刷新后可恢复',
        '切换分页不清空筛选，参数与 Mock 一致',
        '无数据与请求失败显示不同空态',
      ],
      estimateHours: 2.5,
      needsDesign: true,
      basePrompt:
        '只实现 T-02「商品列表筛选与分页」。复用 T-04 的统一接口函数与类型，不新增状态库；在任务 worktree 中运行 trellis-start，按验证点回传证据。',
      dependencies: ['T-04'],
      approval: 'pending',
      version: 2,
    },
    {
      taskId: 'T-03',
      title: 'SKU 规格弹窗状态联动',
      goal: '在规格弹窗中完成规格切换、价格库存联动与关闭回填。',
      types: ['page', 'logic'],
      scope: '规格切换、价格库存联动、关闭回填。',
      nonGoals: '不改列表筛选，不新增状态库。',
      description: '规格切换、库存反馈与已选状态回填',
      verificationPoints: [
        '规格切换时价格、库存和按钮可用态同步更新',
        '关闭弹窗后不丢失列表筛选与分页位置',
        '库存不足时禁用提交并说明原因',
        '375px 下内容可滚动，操作区始终可见',
      ],
      estimateHours: 3,
      needsDesign: true,
      basePrompt:
        '只实现 T-03「SKU 规格弹窗状态联动」。不改列表筛选逻辑，不新增状态库。页面设计通过后引用 Artideck 产物；在任务 worktree 中运行 trellis-start。',
      dependencies: ['T-04'],
      approval: 'pending',
      version: 2,
    },
    {
      taskId: 'T-04',
      title: '统一商品 API 类型与函数',
      goal: '按统一接口约定交付商品列表、SKU 与库存的类型与请求函数。',
      types: ['api', 'logic'],
      scope: '请求参数、响应类型、统一函数与错误映射。',
      nonGoals: '不实现页面交互，不改构建配置。',
      description: '类型、统一函数与错误映射',
      verificationPoints: ['类型覆盖列表与 SKU 接口', '统一函数按 Mock / 真实前缀切换', '错误映射可追踪到接口来源'],
      estimateHours: 1.5,
      needsDesign: false,
      basePrompt: '只实现 T-04「统一商品 API 类型与函数」。遵循 Mock / 真实前缀约定与参考文件风格，不修改参考文件。',
      dependencies: [],
      approval: 'approved',
      version: 2,
    },
  ];
}

/* ------------------------------------------------------------------ stages */

function stage(key: StageKey, partial: Partial<StageState> = {}): StageState {
  return {
    key,
    status: 'not_started',
    gate: 'pending',
    round: 0,
    files: [],
    ...partial,
  };
}

const API_FILES: ArtifactFile[] = [
  {
    path: 'packages/panel/src/api/commodity.ts',
    change: 'added',
    summary: '新增统一接口函数',
    content: `import { mockUrl, realUrl } from './config';
import type { CommodityListParams, CommodityListResult, SkuDetail } from './types/commodity';

export function fetchCommodityList(params: CommodityListParams): Promise<CommodityListResult> {
  return request(mockUrl('/commodity/list'), { method: 'GET', params });
}

export function fetchSkuDetail(skuId: string): Promise<SkuDetail> {
  return request(mockUrl('/commodity/sku/detail'), { method: 'GET', params: { skuId } });
}`,
  },
  {
    path: 'packages/panel/src/api/types/commodity.d.ts',
    change: 'added',
    summary: '新增请求 / 响应类型',
    content: `export interface CommodityListParams {
  keyword?: string;
  status?: 'on' | 'off';
  page: number;
  pageSize: number;
}

export interface CommodityListResult {
  list: SkuDetail[];
  total: number;
}`,
  },
  {
    path: 'packages/panel/src/api/index.ts',
    change: 'modified',
    summary: '导出新增接口函数',
    content: `export * from './commodity';
export * from './types/commodity';`,
  },
];

function designArtifacts(approved: boolean, version = 3): DesignArtifact[] {
  return [
    {
      taskId: 'T-01',
      version,
      link: ARTIDECK_LINK,
      summary: '页面骨架与路由入口',
      files: [
        {
          path: 'design/t-01-shell.html',
          change: 'added',
          summary: '页面壳与入口挂载',
          content: '<main data-design="shell"></main>',
        },
      ],
      approved,
    },
    {
      taskId: 'T-02',
      version,
      link: ARTIDECK_LINK,
      summary: '列表、筛选条、分页与空态',
      files: [
        {
          path: 'design/t-02-list.html',
          change: 'added',
          summary: '列表与筛选条',
          content: '<section data-design="list"></section>',
        },
      ],
      approved,
    },
    {
      taskId: 'T-03',
      version,
      link: ARTIDECK_LINK,
      summary: '规格切换、库存不足与移动端滚动',
      files: [
        {
          path: 'design/t-03-sku.html',
          change: 'added',
          summary: 'SKU 规格弹窗',
          content: '<dialog data-design="sku"></dialog>',
        },
      ],
      approved,
    },
  ];
}

function selfCheckRunning(taskId: string, base: number): TaskSelfCheck {
  const common = {
    prompt: null,
    maxRounds: 3,
    rounds: [] as TaskSelfCheck['rounds'],
    residual: [] as string[],
    behaviorChanged: false,
  };
  if (taskId !== 'T-03') {
    return { ...common, source: 'project', status: 'not_started', startedAt: null, finishedAt: null };
  }
  return {
    ...common,
    prompt:
      '在继承项目级自检的基础上，额外检查：\n1. 规格快速切换时取消旧请求；\n2. 关闭弹窗不丢失列表筛选与分页；\n3. 375px 下内容可滚动、操作区始终可见。',
    source: 'task',
    status: 'running',
    rounds: [
      {
        round: 1,
        status: 'failed',
        summary: '发现旧请求回填问题，已在当前 worktree 修复。',
        findings: ['规格 A 切到规格 B 时，旧的库存请求晚返回覆盖了当前库存。'],
        changedFiles: ['packages/panel/src/pages/sku/SkuDialog.tsx'],
        at: iso(base, -9),
      },
      {
        round: 2,
        status: 'running',
        summary: '正在重新自检：检查竞态修复、验证点与移动端滚动。',
        at: iso(base, -2),
      },
    ],
    startedAt: iso(base, -12),
  };
}

function selfCheckPassed(prompt: string | null, source: TaskSelfCheck['source'], base: number): TaskSelfCheck {
  return {
    prompt,
    source,
    promptSha256: sha(`${source}:${prompt ?? 'inherit'}`),
    maxRounds: 3,
    status: 'passed',
    rounds: [
      {
        round: 1,
        status: 'passed',
        summary: '独立评审核对验证点与改动文件，未发现残留问题。',
        findings: [],
        at: iso(base, -30),
      },
    ],
    passed: true,
    residual: [],
    behaviorChanged: false,
    startedAt: iso(base, -34),
    finishedAt: iso(base, -28),
    finishWork: { status: 'done', message: 'trellis-finish-work 已完成，任务文件已归档。' },
  };
}

function makeExecution(
  taskId: string,
  storyKey: string,
  status: NonNullable<Task['execution']>['status'],
  base: number,
  extra: Partial<NonNullable<Task['execution']>> = {},
): NonNullable<Task['execution']> {
  return {
    branch: `story/${storyKey}/task-0${taskId.slice(-1)}`,
    worktree: `D:/chapanda-project/.fsp-worktrees/panda-claw-web/wt-story-${storyKey}-task-0${taskId.slice(-1)}`,
    sessionId: `s-0${Number(taskId.slice(-1)) + 2}`,
    sessionReused: 0,
    feishuTaskId: String(98710 + Number(taskId.slice(-1))),
    feishuTaskStatus: 'synced',
    status,
    commits: status === 'implemented' ? 2 : 0,
    changedFiles: status === 'implemented' ? ['packages/panel/src/pages/commodity/ListPage.tsx'] : [],
    evidence:
      status === 'implemented' ? ['验证点逐条自测通过', `提交记录见 story/${storyKey}/task-0${taskId.slice(-1)}`] : [],
    error: null,
    startedAt: iso(base, -40),
    finishedAt: status === 'implemented' ? iso(base, -16) : null,
    reworkCount: 0,
    ...extra,
  };
}

function buildStages(
  scenario: DemoScenario,
  storyKey: string,
  base: number,
): { stages: Partial<Record<StageKey, StageState>>; tasks: Task[] } {
  const seeds = baseTaskSeeds();
  const stages: Partial<Record<StageKey, StageState>> = {};
  const taskOf = (id: string): TaskSeed => seeds.find((s) => s.taskId === id) as TaskSeed;

  // Stage only the primary iteration; the other scenario iterations are built separately.
  switch (scenario) {
    case 'clarify': {
      stages.clarify = stage('clarify', {
        status: 'waiting',
        gate: 'waiting',
        round: 2,
        sessionId: 's-clarify-1',
        startedAt: iso(base, -20),
        finishedAt: iso(base, -6),
        summary: '以架构师视角完成拆解，4 个任务等待逐条审批。',
        evidence: ['PRD 已快照', '项目代码结构已读取'],
      });
      return { stages, tasks: seeds.map(makeTask) };
    }
    case 'design': {
      stages.clarify = stage('clarify', {
        status: 'passed',
        gate: 'passed',
        round: 2,
        summary: '4 个任务全部通过并冻结。',
      });
      stages.design = stage('design', {
        status: 'waiting',
        gate: 'waiting',
        round: 1,
        sessionId: 's-design-1',
        branch: `story/${storyKey}/design`,
        worktree: `D:/chapanda-project/.fsp-worktrees/panda-claw-web/wt-story-${storyKey}-design`,
        summary: '3 个页面设计已就绪，等待你在 Artideck 查看 / 标注。',
        designs: designArtifacts(false, 3),
        link: ARTIDECK_LINK,
        startedAt: iso(base, -16),
        finishedAt: iso(base, -4),
        evidence: ['Artideck 工程已发布', '设计文件已写入 story 分支'],
      });
      stages.api = stage('api', {
        status: 'running',
        gate: 'pending',
        round: 1,
        sessionId: 's-api-1',
        branch: `story/${storyKey}/api`,
        worktree: `D:/chapanda-project/.fsp-worktrees/panda-claw-web/wt-story-${storyKey}-api`,
        startedAt: iso(base, -16),
      });
      return {
        stages,
        tasks: seeds
          .map((s) => ({ ...s, execution: null }))
          .map((s) => makeTask({ ...s, approval: 'approved' }, seeds.indexOf(s))),
      };
    }
    case 'api': {
      stages.clarify = stage('clarify', { status: 'passed', gate: 'passed', round: 2 });
      stages.design = stage('design', {
        status: 'running',
        gate: 'pending',
        round: 1,
        sessionId: 's-design-1',
        branch: `story/${storyKey}/design`,
        worktree: `D:/chapanda-project/.fsp-worktrees/panda-claw-web/wt-story-${storyKey}-design`,
        startedAt: iso(base, -14),
      });
      stages.api = stage('api', {
        status: 'waiting',
        gate: 'waiting',
        round: 1,
        sessionId: 's-api-1',
        branch: `story/${storyKey}/api`,
        worktree: `D:/chapanda-project/.fsp-worktrees/panda-claw-web/wt-story-${storyKey}-api`,
        files: API_FILES,
        questions: [
          {
            id: 'q-1',
            question: '库存不足时后端返回的 error code 是 STOCK_SHORTAGE 还是沿用旧字段 code=4001？',
            context: '接口文档与旧代码冲突',
            status: 'open',
          },
          { id: 'q-2', question: '旧字段 skuList 是否继续沿用，还是统一改为 skus？', status: 'open' },
        ],
        summary: '已生成 12 个接口与统一函数，2 个事实性问题需要你确认。',
        startedAt: iso(base, -14),
        finishedAt: iso(base, -3),
        evidence: ['API 文件 3 个已生成', '类型检查通过'],
      });
      return { stages, tasks: seeds.map((s, i) => makeTask({ ...s, approval: 'approved' }, i)) };
    }
    case 'parallel': {
      stages.clarify = stage('clarify', { status: 'passed', gate: 'passed', round: 2 });
      stages.design = stage('design', {
        status: 'waiting',
        gate: 'waiting',
        round: 1,
        sessionId: 's-design-1',
        branch: `story/${storyKey}/design`,
        worktree: `D:/chapanda-project/.fsp-worktrees/panda-claw-web/wt-story-${storyKey}-design`,
        designs: designArtifacts(false, 3),
        link: ARTIDECK_LINK,
        summary: '3 个页面设计已就绪，等待你在 Artideck 查看 / 标注。',
        startedAt: iso(base, -16),
        finishedAt: iso(base, -4),
      });
      stages.api = stage('api', {
        status: 'running',
        gate: 'pending',
        round: 1,
        sessionId: 's-api-1',
        branch: `story/${storyKey}/api`,
        worktree: `D:/chapanda-project/.fsp-worktrees/panda-claw-web/wt-story-${storyKey}-api`,
        files: API_FILES,
        summary: '接口与类型生成中，8/12 完成。',
        startedAt: iso(base, -16),
      });
      return { stages, tasks: seeds.map((s, i) => makeTask({ ...s, approval: 'approved' }, i)) };
    }
    case 'implement': {
      stages.clarify = stage('clarify', { status: 'passed', gate: 'passed', round: 2 });
      stages.design = stage('design', {
        status: 'passed',
        gate: 'passed',
        round: 2,
        designs: designArtifacts(true, 3),
        link: ARTIDECK_LINK,
        summary: '3 个设计全部通过，设计产物已冻结。',
      });
      stages.api = stage('api', {
        status: 'passed',
        gate: 'passed',
        round: 1,
        files: API_FILES,
        summary: '12/12 接口与统一函数已通过证据门禁。',
      });
      stages.sync = stage('sync', {
        status: 'passed',
        gate: 'passed',
        round: 1,
        summary: '阶段结果已合入开发主分支，任务提示词已装配。',
      });
      stages.implement = stage('implement', {
        status: 'running',
        gate: 'pending',
        round: 1,
        summary: '2 个任务运行中，1 个已完成。',
        branch: `feature/${storyKey}-product-filter`,
      });
      const tasks = seeds.map((seed, i) => {
        let status: NonNullable<Task['execution']>['status'] = 'queued';
        if (seed.taskId === 'T-01') status = 'implemented';
        if (seed.taskId === 'T-02' || seed.taskId === 'T-04') status = 'running';
        if (seed.taskId === 'T-03') status = 'not_started';
        return makeTask(
          {
            ...seed,
            approval: 'approved',
            execution:
              status === 'not_started'
                ? null
                : makeExecution(seed.taskId, storyKey, status, base, {
                    error: seed.taskId === 'T-03' ? null : undefined,
                  }),
          },
          i,
        );
      });
      return { stages, tasks };
    }
    case 'accept': {
      stages.clarify = stage('clarify', { status: 'passed', gate: 'passed', round: 2 });
      stages.design = stage('design', {
        status: 'passed',
        gate: 'passed',
        round: 2,
        designs: designArtifacts(true, 3),
        link: ARTIDECK_LINK,
      });
      stages.api = stage('api', { status: 'passed', gate: 'passed', round: 1, files: API_FILES });
      stages.sync = stage('sync', { status: 'passed', gate: 'passed', round: 1 });
      stages.implement = stage('implement', {
        status: 'passed',
        gate: 'passed',
        round: 1,
        summary: '4/4 任务已实现。',
      });
      stages.accept = stage('accept', {
        status: 'waiting',
        gate: 'waiting',
        round: 1,
        summary: '验证分支已更新，2 个任务待验收，1 个任务返工中。',
        branch: `verify/2026-12-28_id_${storyKey}`,
        startedAt: iso(base, -30),
        finishedAt: iso(base, -5),
      });
      const tasks = seeds.map((seed, i) => {
        const baseTask: TaskSeed = {
          ...seed,
          approval: 'approved',
          execution: makeExecution(seed.taskId, storyKey, 'implemented', base, {
            commits: seed.taskId === 'T-04' ? 1 : 2,
            changedFiles:
              seed.taskId === 'T-04'
                ? ['packages/panel/src/api/commodity.ts', 'packages/panel/src/api/types/commodity.d.ts']
                : ['packages/panel/src/pages/commodity/ListPage.tsx', 'packages/panel/src/pages/sku/SkuDialog.tsx'],
          }),
        };
        if (seed.taskId === 'T-01')
          baseTask.acceptance = { status: 'passed', feedback: null, decidedAt: iso(base, -18) };
        if (seed.taskId === 'T-02' || seed.taskId === 'T-03')
          baseTask.acceptance = { status: 'pending', feedback: null, decidedAt: null };
        if (seed.taskId === 'T-04') {
          baseTask.acceptance = {
            status: 'rejected',
            feedback: '分页类型应复用 PageResult，不要另造分页结构。',
            decidedAt: iso(base, -6),
          };
          baseTask.execution = { ...baseTask.execution, status: 'reworking', reworkCount: 1, error: null };
        }
        return makeTask(baseTask, i);
      });
      return { stages, tasks };
    }
    case 'self-check': {
      stages.clarify = stage('clarify', { status: 'passed', gate: 'passed', round: 2 });
      stages.design = stage('design', {
        status: 'passed',
        gate: 'passed',
        round: 2,
        designs: designArtifacts(true, 3),
        link: ARTIDECK_LINK,
      });
      stages.api = stage('api', { status: 'passed', gate: 'passed', round: 1, files: API_FILES });
      stages.sync = stage('sync', { status: 'passed', gate: 'passed', round: 1 });
      stages.implement = stage('implement', {
        status: 'passed',
        gate: 'passed',
        round: 1,
        summary: '4/4 任务已实现。',
      });
      stages.accept = stage('accept', {
        status: 'passed',
        gate: 'passed',
        round: 2,
        summary: '4/4 任务验收通过。',
        branch: `verify/2026-12-28_id_${storyKey}`,
      });
      stages['self-check'] = stage('self-check', {
        status: 'waiting',
        gate: 'waiting',
        round: 1,
        summary: '验收全部通过，等待你配置任务级自检并手动触发。',
      });
      const tasks = seeds.map((seed, i) => {
        const promptForTask = seed.taskId === 'T-03' ? null : null;
        const selfCheck =
          seed.taskId === 'T-03'
            ? selfCheckRunning(seed.taskId, base)
            : ({ ...selfCheckRunning(seed.taskId, base), status: 'not_started' } as TaskSelfCheck);
        void promptForTask;
        return makeTask(
          {
            ...seed,
            approval: 'approved',
            execution: makeExecution(seed.taskId, storyKey, 'implemented', base),
            acceptance: { status: 'passed', feedback: null, decidedAt: iso(base, -40) },
            selfCheck,
          },
          i,
        );
      });
      return { stages, tasks };
    }
    case 'recovery': {
      stages.clarify = stage('clarify', { status: 'passed', gate: 'passed', round: 2 });
      stages.design = stage('design', {
        status: 'passed',
        gate: 'passed',
        round: 2,
        designs: designArtifacts(true, 4),
        link: ARTIDECK_LINK,
      });
      stages.api = stage('api', { status: 'passed', gate: 'passed', round: 2, files: API_FILES });
      stages.sync = stage('sync', { status: 'passed', gate: 'passed', round: 1 });
      stages.implement = stage('implement', {
        status: 'passed',
        gate: 'passed',
        round: 1,
        summary: '4/4 任务已实现。',
      });
      stages.accept = stage('accept', {
        status: 'passed',
        gate: 'passed',
        round: 2,
        branch: `verify/2026-12-28_id_${storyKey}`,
      });
      stages['self-check'] = stage('self-check', {
        status: 'passed',
        gate: 'passed',
        round: 1,
        summary: '4/4 任务自检通过并归档，已合回开发主分支。',
      });
      stages.recovery = stage('recovery', {
        status: 'waiting',
        gate: 'pending',
        round: 0,
        summary: '可选阶段：两个场景二选一，也可直接跳过。',
      });
      const tasks = seeds.map((seed, i) =>
        makeTask(
          {
            ...seed,
            approval: 'approved',
            execution: makeExecution(seed.taskId, storyKey, 'implemented', base),
            acceptance: { status: 'passed', feedback: null, decidedAt: iso(base, -40) },
            selfCheck: selfCheckPassed(null, 'project', base),
          },
          i,
        ),
      );
      return { stages, tasks };
    }
    case 'submit':
    default: {
      stages.clarify = stage('clarify', { status: 'passed', gate: 'passed', round: 2 });
      stages.design = stage('design', {
        status: 'passed',
        gate: 'passed',
        round: 2,
        designs: designArtifacts(true, 4),
        link: ARTIDECK_LINK,
      });
      stages.api = stage('api', { status: 'passed', gate: 'passed', round: 2, files: API_FILES });
      stages.sync = stage('sync', { status: 'passed', gate: 'passed', round: 1 });
      stages.implement = stage('implement', {
        status: 'passed',
        gate: 'passed',
        round: 1,
        summary: '4/4 任务已实现。',
      });
      stages.accept = stage('accept', {
        status: 'passed',
        gate: 'passed',
        round: 2,
        branch: `verify/2026-12-28_id_${storyKey}`,
      });
      stages['self-check'] = stage('self-check', {
        status: 'passed',
        gate: 'passed',
        round: 1,
        summary: '4/4 任务自检通过并归档。',
      });
      stages.recovery = stage('recovery', {
        status: 'passed',
        gate: 'passed',
        round: 1,
        summary: '接口前缀已切换为真实前缀 /api/。',
        files: API_FILES,
      });
      stages.submit = stage('submit', {
        status: 'waiting',
        gate: 'waiting',
        round: 1,
        summary: '开发主分支已包含全部任务与 Trellis 文件，等待创建 MR。',
      });
      const tasks = seeds.map((seed, i) =>
        makeTask(
          {
            ...seed,
            approval: 'approved',
            execution: makeExecution(seed.taskId, storyKey, 'implemented', base),
            acceptance: { status: 'passed', feedback: null, decidedAt: iso(base, -40) },
            selfCheck: selfCheckPassed(null, 'project', base),
          },
          i,
        ),
      );
      void taskOf;
      return { stages, tasks };
    }
  }
}

/* ------------------------------------------------------------------ iterations */

function activeIteration(scenario: DemoScenario, storyKey: string, base: number): Iteration {
  const { stages, tasks } = buildStages(scenario, storyKey, base);
  const stage: FlowNodeKey =
    scenario === 'clarify'
      ? 'clarify'
      : scenario === 'design'
        ? 'design'
        : scenario === 'api'
          ? 'api'
          : scenario === 'parallel'
            ? 'design'
            : scenario === 'implement'
              ? 'implement'
              : scenario === 'accept'
                ? 'accept'
                : scenario === 'self-check'
                  ? 'self-check'
                  : scenario === 'recovery'
                    ? 'recovery'
                    : 'submit';
  return {
    id: `it-${storyKey}`,
    projectId: 'p-panda',
    projectTitle: 'panda-claw-web',
    storyKey,
    workItemId: storyKey,
    title: '商品筛选与 SKU 弹窗',
    url: `https://project.feishu.cn/chapanda_project/story/detail/${storyKey}`,
    prd: {
      url: 'https://chapanda.feishu.cn/docx/CommodityListPhase2',
      token: 'CommodityListPhase2',
      title: '商品列表二期 PRD',
      sha256: sha('prd:commodity-list-phase2'),
      content: '商品列表二期 PRD：筛选、分页、SKU 规格弹窗与库存联动。',
      fetchedAt: iso(base, -60),
    },
    agent: 'codex',
    status: 'active',
    stage,
    blockedReason: null,
    createdAt: iso(base, -90),
    updatedAt: iso(base, -2),
    startedAt: iso(base, -88),
    finishedAt: null,
    developmentBranch: `feature/${storyKey}-product-filter`,
    targetBranch: 'qa',
    config: iterationConfig(
      {
        agent: 'codex',
        developmentBranch: `feature/${storyKey}-product-filter`,
        apiSource: 'apifox',
        apiSourceLabel: 'Apifox · 商品中心',
        apiMode: 'mock',
        selfCheck: baseline(null, 3),
      },
      base,
    ),
    tasks,
    stages,
    validationBranch: ['accept', 'self-check', 'recovery', 'submit'].includes(scenario)
      ? `verify/2026-12-28_id_${storyKey}`
      : null,
    validationCommit: ['accept', 'self-check', 'recovery', 'submit'].includes(scenario) ? 'c3189f4ab2' : null,
    recovery:
      scenario === 'recovery'
        ? {
            status: 'pending',
            action: null,
            mode: 'mock',
            apiSource: 'apifox',
            apiLocation: '商品中心 / 商品 / SKU / 库存',
            updatedAt: iso(base, -1),
          }
        : scenario === 'submit'
          ? {
              status: 'approved',
              action: 'prefix',
              mode: 'real',
              apiSource: 'apifox',
              apiLocation: '商品中心 / 商品 / SKU / 库存',
              summary: '接口前缀已切换为真实前缀 /api/。',
              changedFiles: API_FILES,
              updatedAt: iso(base, -8),
            }
          : null,
    submit:
      scenario === 'submit'
        ? { status: 'pending', checks: { clean: true, push: true, api: true, target: true }, updatedAt: iso(base, -1) }
        : null,
    jobs: {},
  };
}

function secondaryAcceptIteration(base: number): Iteration {
  const storyKey = '712374788';
  const seeds: TaskSeed[] = [
    {
      taskId: 'T-01',
      title: '订单状态模型与映射',
      goal: '统一订单状态枚举与展示映射。',
      types: ['logic'],
      scope: '状态模型与映射函数。',
      nonGoals: '不改筛选与分页。',
      description: '状态模型与映射函数',
      verificationPoints: ['订单状态映射与旧数据兼容', '未知状态有兜底展示'],
      estimateHours: 2,
      needsDesign: false,
      basePrompt: '只实现 T-01「订单状态模型与映射」。',
      dependencies: [],
      approval: 'approved',
    },
    {
      taskId: 'T-02',
      title: '订单列表状态展示重构',
      goal: '订单列表按新状态模型展示并支持状态筛选。',
      types: ['page', 'logic'],
      scope: '列表状态列、筛选与空态。',
      nonGoals: '不改订单详情。',
      description: '列表状态展示与筛选',
      verificationPoints: ['状态筛选与 URL 同步', '退款中状态有明确文案', '旧订单数据仍可展示'],
      estimateHours: 3,
      needsDesign: true,
      basePrompt: '只实现 T-02「订单列表状态展示重构」。',
      dependencies: ['T-01'],
      approval: 'approved',
    },
    {
      taskId: 'T-03',
      title: '订单列表回归测试',
      goal: '补齐状态重构需要的回归用例。',
      types: ['test'],
      scope: '列表与状态映射的单元测试。',
      nonGoals: '不新增 E2E。',
      description: '状态映射与列表回归测试',
      verificationPoints: ['覆盖未知状态兜底', '覆盖旧数据兼容'],
      estimateHours: 1.5,
      needsDesign: false,
      basePrompt: '只实现 T-03「订单列表回归测试」。',
      dependencies: ['T-01', 'T-02'],
      approval: 'approved',
    },
  ];
  const tasks = seeds.map((seed, i) =>
    makeTask(
      {
        ...seed,
        execution: makeExecution(seed.taskId, storyKey, 'implemented', base),
        acceptance:
          i === 0
            ? { status: 'passed', feedback: null, decidedAt: iso(base, -30) }
            : { status: 'pending', feedback: null, decidedAt: null },
      },
      i,
    ),
  );
  const stages: Partial<Record<StageKey, StageState>> = {
    clarify: stage('clarify', { status: 'passed', gate: 'passed', round: 1 }),
    design: stage('design', {
      status: 'passed',
      gate: 'passed',
      round: 1,
      designs: designArtifacts(true, 1),
      link: ARTIDECK_LINK,
    }),
    api: stage('api', { status: 'passed', gate: 'passed', round: 1, files: API_FILES }),
    sync: stage('sync', { status: 'passed', gate: 'passed', round: 1 }),
    implement: stage('implement', { status: 'passed', gate: 'passed', round: 1, summary: '3/3 任务已实现。' }),
    accept: stage('accept', {
      status: 'waiting',
      gate: 'waiting',
      round: 1,
      summary: '3 个任务待验收。',
      branch: `verify/2026-12-28_id_${storyKey}`,
    }),
  };
  return {
    id: `it-${storyKey}`,
    projectId: 'p-panda',
    projectTitle: 'panda-claw-web',
    storyKey,
    workItemId: storyKey,
    title: '订单列表状态重构',
    url: `https://project.feishu.cn/chapanda_project/story/detail/${storyKey}`,
    prd: {
      url: 'https://chapanda.feishu.cn/docx/OrderStatusRefactor',
      token: 'OrderStatusRefactor',
      title: '订单状态重构 PRD',
      sha256: sha('prd:order-status'),
      content: '订单状态重构 PRD。',
      fetchedAt: iso(base, -300),
    },
    agent: 'codex',
    status: 'active',
    stage: 'accept',
    blockedReason: null,
    createdAt: iso(base, -320),
    updatedAt: iso(base, -12),
    startedAt: iso(base, -318),
    finishedAt: null,
    developmentBranch: `feature/${storyKey}-order-state`,
    targetBranch: 'qa',
    config: iterationConfig(
      { agent: 'codex', developmentBranch: `feature/${storyKey}-order-state`, selfCheck: baseline(null, 3) },
      base,
    ),
    tasks,
    stages,
    validationBranch: `verify/2026-12-28_id_${storyKey}`,
    validationCommit: 'b71c22d0aa',
    recovery: null,
    submit: null,
    jobs: {},
  };
}

function secondaryRecoveryIteration(base: number): Iteration {
  const storyKey = '712374801';
  const seeds: TaskSeed[] = [
    {
      taskId: 'T-01',
      title: '报表导出接口与任务轮询',
      goal: '交付导出任务创建与轮询接口。',
      types: ['api', 'logic'],
      scope: '导出任务接口与轮询。',
      nonGoals: '不改报表页面。',
      description: '导出任务接口与轮询',
      verificationPoints: ['导出任务可创建', '轮询能拿到完成态'],
      estimateHours: 2.5,
      needsDesign: false,
      basePrompt: '只实现 T-01「报表导出接口与任务轮询」。',
      dependencies: [],
      approval: 'approved',
    },
    {
      taskId: 'T-02',
      title: '报表导出按钮与进度提示',
      goal: '报表页支持导出并展示进度。',
      types: ['page'],
      scope: '导出按钮与进度提示。',
      nonGoals: '不改筛选。',
      description: '导出按钮与进度提示',
      verificationPoints: ['点击导出后展示进度', '失败时有重试入口'],
      estimateHours: 2,
      needsDesign: true,
      basePrompt: '只实现 T-02「报表导出按钮与进度提示」。',
      dependencies: ['T-01'],
      approval: 'approved',
    },
  ];
  const tasks = seeds.map((seed, i) =>
    makeTask(
      {
        ...seed,
        execution: makeExecution(seed.taskId, storyKey, 'implemented', base),
        acceptance: { status: 'passed', feedback: null, decidedAt: iso(base, -50) },
        selfCheck: selfCheckPassed(null, 'project', base),
      },
      i,
    ),
  );
  const stages: Partial<Record<StageKey, StageState>> = {
    clarify: stage('clarify', { status: 'passed', gate: 'passed', round: 1 }),
    design: stage('design', {
      status: 'passed',
      gate: 'passed',
      round: 1,
      designs: designArtifacts(true, 2),
      link: ARTIDECK_LINK,
    }),
    api: stage('api', { status: 'passed', gate: 'passed', round: 1, files: API_FILES }),
    sync: stage('sync', { status: 'passed', gate: 'passed', round: 1 }),
    implement: stage('implement', { status: 'passed', gate: 'passed', round: 1 }),
    accept: stage('accept', { status: 'passed', gate: 'passed', round: 1, branch: `verify/2026-12-28_id_${storyKey}` }),
    'self-check': stage('self-check', { status: 'passed', gate: 'passed', round: 1 }),
    recovery: stage('recovery', {
      status: 'waiting',
      gate: 'waiting',
      summary: '3 处契约差异待确认。',
      files: API_FILES,
    }),
  };
  return {
    id: `it-${storyKey}`,
    projectId: 'p-panda',
    projectTitle: 'panda-claw-web',
    storyKey,
    workItemId: storyKey,
    title: '报表导出',
    url: `https://project.feishu.cn/chapanda_project/story/detail/${storyKey}`,
    prd: {
      url: 'https://chapanda.feishu.cn/docx/ReportExportSpec',
      token: 'ReportExportSpec',
      title: '报表导出 PRD',
      sha256: sha('prd:report-export'),
      content: '报表导出 PRD。',
      fetchedAt: iso(base, -600),
    },
    agent: 'claude',
    status: 'active',
    stage: 'recovery',
    blockedReason: null,
    createdAt: iso(base, -620),
    updatedAt: iso(base, -25),
    startedAt: iso(base, -618),
    finishedAt: null,
    developmentBranch: `feature/${storyKey}-report-export`,
    targetBranch: 'qa',
    config: iterationConfig(
      {
        agent: 'claude',
        developmentBranch: `feature/${storyKey}-report-export`,
        apiSource: 'infer',
        apiSourceLabel: 'PRD + 项目代码推导',
        selfCheck: baseline(null, 3),
      },
      base,
    ),
    tasks,
    stages,
    validationBranch: `verify/2026-12-27_id_${storyKey}`,
    validationCommit: 'a4d90bb1e2',
    recovery: {
      status: 'done',
      action: 'prefix',
      mode: 'real',
      apiSource: 'infer',
      summary: '接口前缀已切换为真实前缀 /api/，3 处差异待确认。',
      changedFiles: API_FILES,
      updatedAt: iso(base, -8),
    },
    submit: null,
    jobs: {},
  };
}

function completedSubmitIteration(base: number): Iteration {
  const storyKey = '712374766';
  const stages: Partial<Record<StageKey, StageState>> = {
    clarify: stage('clarify', { status: 'passed', gate: 'passed', round: 1 }),
    design: stage('design', {
      status: 'passed',
      gate: 'passed',
      round: 1,
      designs: designArtifacts(true, 1),
      link: ARTIDECK_LINK,
    }),
    api: stage('api', { status: 'passed', gate: 'passed', round: 1 }),
    sync: stage('sync', { status: 'passed', gate: 'passed', round: 1 }),
    implement: stage('implement', { status: 'passed', gate: 'passed', round: 1 }),
    accept: stage('accept', { status: 'passed', gate: 'passed', round: 1, branch: `verify/2026-12-27_id_${storyKey}` }),
    'self-check': stage('self-check', { status: 'passed', gate: 'passed', round: 1 }),
    recovery: stage('recovery', { status: 'skipped', gate: 'skipped', skipReason: '本阶段已跳过' }),
    submit: stage('submit', { status: 'passed', gate: 'passed', round: 1, summary: 'MR !2481 已创建。' }),
  };
  return {
    id: `it-${storyKey}`,
    projectId: 'p-panda',
    projectTitle: 'panda-claw-web',
    storyKey,
    workItemId: storyKey,
    title: '批量操作工具栏',
    url: `https://project.feishu.cn/chapanda_project/story/detail/${storyKey}`,
    prd: {
      url: 'https://chapanda.feishu.cn/docx/BatchToolbar',
      token: 'BatchToolbar',
      title: '批量操作工具栏 PRD',
      sha256: sha('prd:batch-toolbar'),
      content: '批量操作工具栏 PRD。',
      fetchedAt: iso(base, -2000),
    },
    agent: 'codex',
    status: 'completed',
    stage: 'submit',
    blockedReason: null,
    createdAt: iso(base, -2100),
    updatedAt: iso(base, -1400),
    startedAt: iso(base, -2090),
    finishedAt: iso(base, -1400),
    developmentBranch: `feature/${storyKey}-batch-toolbar`,
    targetBranch: 'qa',
    config: iterationConfig(
      {
        agent: 'codex',
        developmentBranch: `feature/${storyKey}-batch-toolbar`,
        apiSource: 'yunxiao',
        apiSourceLabel: '云效文件',
        selfCheck: baseline(null, 3),
      },
      base,
    ),
    tasks: [],
    stages,
    validationBranch: `verify/2026-12-27_id_${storyKey}`,
    validationCommit: 'f09a1c2b3d',
    recovery: { status: 'skipped', action: null, updatedAt: iso(base, -1450) },
    submit: {
      status: 'created',
      mr: {
        platform: 'yunxiao',
        id: '2481',
        number: 2481,
        url: 'https://codeup.aliyun.com/chapanda/panda-claw-web/change/2481',
        title: 'feat: 批量操作工具栏 [712374766]',
        sourceBranch: `feature/${storyKey}-batch-toolbar`,
        targetBranch: 'qa',
        createdAt: iso(base, -1400),
      },
      checks: { clean: true, push: true, api: true, target: true },
      updatedAt: iso(base, -1400),
    },
    jobs: {},
  };
}

function dataPanelIteration(base: number): Iteration {
  const storyKey = '712374700';
  return {
    id: `it-${storyKey}`,
    projectId: 'p-data',
    projectTitle: 'data-panel-front',
    storyKey,
    workItemId: storyKey,
    title: '数据面板筛选器',
    url: `https://project.feishu.cn/chapanda_project/story/detail/${storyKey}`,
    prd: {
      url: 'https://chapanda.feishu.cn/docx/DataPanelFilter',
      token: 'DataPanelFilter',
      title: '数据面板筛选器 PRD',
      sha256: sha('prd:data-panel'),
      content: '数据面板筛选器 PRD。',
      fetchedAt: iso(base, -4000),
    },
    agent: 'claude',
    status: 'completed',
    stage: 'submit',
    blockedReason: null,
    createdAt: iso(base, -4100),
    updatedAt: iso(base, -3000),
    startedAt: iso(base, -4090),
    finishedAt: iso(base, -3000),
    developmentBranch: 'feature/712374700-data-filter',
    targetBranch: 'qa',
    config: iterationConfig(
      {
        agent: 'claude',
        developmentBranch: 'feature/712374700-data-filter',
        apiSource: 'local-md',
        apiSourceLabel: '本地 Markdown',
        selfCheck: baseline(null, 3),
      },
      base,
    ),
    tasks: [],
    stages: {
      submit: stage('submit', { status: 'passed', gate: 'passed', round: 1 }),
      recovery: stage('recovery', { status: 'skipped', gate: 'skipped' }),
    },
    validationBranch: 'verify/2026-12-20_id_712374700',
    submit: {
      status: 'created',
      mr: {
        platform: 'yunxiao',
        id: '2402',
        number: 2402,
        url: 'https://codeup.aliyun.com/chapanda/data-panel-front/change/2402',
        title: 'feat: 数据面板筛选器 [712374700]',
        sourceBranch: 'feature/712374700-data-filter',
        targetBranch: 'qa',
        createdAt: iso(base, -3000),
      },
      checks: { clean: true, push: true, api: true, target: true },
      updatedAt: iso(base, -3000),
    },
    jobs: {},
  };
}

/* ------------------------------------------------------------------ projects / settings */

function makeConnectors(): ConnectorState[] {
  return [
    {
      kind: 'feishuProject',
      label: '飞书项目',
      description: '读取参与需求、创建【前端】开发联调任务。',
      configured: true,
      status: 'connected',
      tail: 'ab12',
      accountLabel: 'chenzhihui',
      detail: '尾号 ab12 · 全局 MCP 导入',
      storageMode: 'dsh',
      verifiedAt: '2026-12-29T09:10:00+08:00',
      message: '已连接 Chapanda 前端空间',
      apiOk: true,
      gitPushOk: null,
    },
    {
      kind: 'feishuDoc',
      label: '飞书云文档',
      description: '读取 PRD 与接口文档并形成内容快照。',
      configured: true,
      status: 'connected',
      tail: null,
      accountLabel: 'chenzhihui',
      detail: 'OpenAPI · chenzhihui',
      storageMode: 'dsh',
      verifiedAt: '2026-12-29T09:12:00+08:00',
      message: '可读取目标文档',
      apiOk: true,
      gitPushOk: null,
    },
    {
      kind: 'apifox',
      label: 'Apifox MCP',
      description: '校验 API 访问令牌，供 Code Agent 通过 MCP 读取接口文档。',
      configured: true,
      status: 'connected',
      tail: '9f3c',
      accountLabel: 'chapanda',
      detail: 'MCP 可用 · 4 个工具',
      storageMode: 'dsh',
      verifiedAt: '2026-12-29T09:14:00+08:00',
      message: 'Apifox 连接正常',
      apiOk: true,
      gitPushOk: null,
    },
    {
      kind: 'yunxiao',
      label: '云效 Codeup',
      description: '读取云效文件并创建 MR。',
      configured: true,
      status: 'connected',
      tail: '7d21',
      accountLabel: 'chenzhihui',
      detail: 'API ✓',
      storageMode: 'dsh',
      verifiedAt: '2026-12-29T09:16:00+08:00',
      message: '仓库读取与 MR 写权限正常',
      apiOk: true,
      gitPushOk: true,
    },
    {
      kind: 'github',
      label: 'GitHub',
      description: '创建 PR 并更新描述。',
      configured: true,
      status: 'connected',
      tail: '4c8e',
      accountLabel: 'baiwusanyu',
      detail: 'API ✓',
      storageMode: 'dsh',
      verifiedAt: '2026-12-29T09:18:00+08:00',
      message: '仓库与 PR 权限正常',
      apiOk: true,
      gitPushOk: true,
    },
  ];
}

function makeAgents(): AgentStatus[] {
  return [
    { kind: 'codex', label: 'Codex', available: true, version: '0.9.2', detail: '默认 Agent · 插件适配完整' },
    { kind: 'claude', label: 'Claude Code', available: true, version: '2.1.30', detail: '本机已登录' },
    { kind: 'dsh', label: 'DSH', available: true, version: '0.4.0-rc.1', detail: '本机工作流可用' },
  ];
}

function makeSkills(): SkillView[] {
  return SKILL_CATALOG.map((entry) => {
    const override = entry.skillId === 'story-clarify';
    return {
      skillId: entry.skillId,
      name: entry.name,
      stageLabel: entry.stageLabel,
      dependencies: entry.dependencies,
      version: override ? '1.4.0' : (BUILTIN_SKILL_VERSIONS[entry.skillId] ?? '1.0.0'),
      source: override ? 'upload' : 'builtin',
      sha256: sha(`skill:${entry.skillId}:${override ? '1.4.0' : BUILTIN_SKILL_VERSIONS[entry.skillId]}`),
      builtinVersion: BUILTIN_SKILL_VERSIONS[entry.skillId] ?? '1.0.0',
      hasOverride: override,
      previousVersion: override ? '1.2.0' : null,
      updatedAt: override ? '2026-12-28T16:20:00+08:00' : null,
      files: ['SKILL.md'],
    };
  });
}

export function createDemoSettings(): SettingsView {
  return {
    dataDir: 'D:/dsh-default-workspace/feishu-story-pilot',
    globalSelfCheckPrompt: GLOBAL_SELF_CHECK,
    globalSelfCheckPromptIsCustom: true,
    builtinSelfCheckPrompt: BUILTIN_SELF_CHECK,
    selfCheckMaxRounds: 3,
    notificationsEnabled: true,
    connectors: makeConnectors(),
    agents: makeAgents(),
    skills: makeSkills(),
    savedAt: '2026-12-29T09:20:00+08:00',
  };
}

function makeNotifications(base: number): NotificationRecord[] {
  return [
    {
      id: 'ntf-1',
      iterationId: 'it-712374811',
      projectId: 'p-panda',
      projectTitle: 'panda-claw-web',
      storyTitle: '商品筛选与 SKU 弹窗',
      workItemId: '712374811',
      stage: 'design',
      kind: 'waiting',
      title: '页面设计已完成，等待你审批',
      body: 'panda-claw-web · #712374811 商品筛选与 SKU 弹窗 · 3 个 Artideck 设计',
      actionLabel: '查看设计',
      createdAt: iso(base, -1),
      read: false,
      dedupeKey: 'it-712374811:design:1',
    },
    {
      id: 'ntf-2',
      iterationId: 'it-712374788',
      projectId: 'p-panda',
      projectTitle: 'panda-claw-web',
      storyTitle: '订单列表状态重构',
      workItemId: '712374788',
      stage: 'accept',
      kind: 'done',
      title: '实现验收已就绪',
      body: '3 个任务 · verify/2026-12-28_id_712374788',
      actionLabel: '去验收',
      createdAt: iso(base, -18),
      read: false,
      dedupeKey: 'it-712374788:accept:1',
    },
    {
      id: 'ntf-3',
      iterationId: 'it-712374811',
      projectId: 'p-panda',
      projectTitle: 'panda-claw-web',
      storyTitle: '商品筛选与 SKU 弹窗',
      workItemId: '712374811',
      stage: 'api',
      kind: 'blocked',
      title: 'API 实现需要补充',
      body: '2 个未决问题 · 点击回到 API 节点',
      actionLabel: '查看问题',
      createdAt: iso(base, -41),
      read: true,
      dedupeKey: 'it-712374811:api:1',
    },
    {
      id: 'ntf-4',
      iterationId: 'it-712374801',
      projectId: 'p-panda',
      projectTitle: 'panda-claw-web',
      storyTitle: '报表导出',
      workItemId: '712374801',
      stage: 'recovery',
      kind: 'waiting',
      title: 'Mock 回收已完成',
      body: '接口切换已完成，等待你确认差异',
      actionLabel: '查看差异',
      createdAt: iso(base, -62),
      read: true,
      dedupeKey: 'it-712374801:recovery:1',
    },
  ];
}

function decorateProjects(projects: Project[], iterations: Iteration[]): Project[] {
  return projects.map((project) => {
    const own = iterations.filter((iteration) => iteration.projectId === project.id);
    const active = own.filter((iteration) => iteration.status === 'active');
    const pending = active.filter((iteration) => pendingTodoOf(iteration, project.title)).length;
    return {
      ...project,
      activeIterations: active.length,
      totalIterations: own.length,
      pendingCount: pending,
    };
  });
}

function baseProjects(base: number): Project[] {
  return [
    {
      id: 'p-panda',
      title: 'panda-claw-web',
      path: 'D:\\chapanda-project\\panda-claw-web',
      platform: 'yunxiao',
      remoteUrl: 'https://codeup.aliyun.com/chapanda/panda-claw-web.git',
      remoteHost: 'codeup.aliyun.com',
      org: 'chapanda',
      repo: 'panda-claw-web',
      trellisOk: true,
      trellisVersion: '0.6.17',
      trellisWarnings: [],
      defaultBranch: 'main',
      currentBranch: 'main',
      branches: [
        'main',
        'feature/712374811-product-filter',
        'feature/712374788-order-state',
        'feature/712374801-report-export',
        'verify/2026-12-28_id_712374788',
      ],
      dirty: false,
      dirtySummary: null,
      binding: {
        connectorId: 'feishuProject',
        accountLabel: 'chenzhihui',
        projectKey: 'chapanda_project',
        projectName: 'Chapanda 前端',
        devNodeId: 'dev-node-chapanda',
        devNodeName: '开发联调',
        verifiedAt: iso(base, -120),
      },
      defaults: {
        agent: 'codex',
        apiMockPrefix: '/mock/',
        apiRealPrefix: '/api/',
        targetBranch: 'qa',
        referenceFiles: REFERENCE_FILES,
      },
      apifox: {
        projectId: '6299214',
        projectName: 'chapanda-website-service',
        branch: null,
        configured: true,
        status: 'connected',
        message: 'Apifox 连接正常',
        detail: 'MCP 可用 · 4 个工具 · 项目：chapanda-website-service',
        verifiedAt: iso(base, -90),
      },
      selfCheckPrompt: null,
      selfCheckPath: '.story-pilot/self-check.md',
      activeIterations: 0,
      totalIterations: 0,
      pendingCount: 0,
      createdAt: iso(base, -5000),
      updatedAt: iso(base, -20),
    },
    {
      id: 'p-data',
      title: 'data-panel-front',
      path: 'D:\\chapanda-project\\data-panel-front',
      platform: 'yunxiao',
      remoteUrl: 'https://codeup.aliyun.com/chapanda/data-panel-front.git',
      remoteHost: 'codeup.aliyun.com',
      org: 'chapanda',
      repo: 'data-panel-front',
      trellisOk: true,
      trellisVersion: '0.6.17',
      trellisWarnings: [],
      defaultBranch: 'main',
      currentBranch: 'main',
      branches: ['main'],
      dirty: false,
      dirtySummary: null,
      binding: {
        connectorId: 'feishuProject',
        accountLabel: 'chenzhihui',
        projectKey: 'chapanda_project',
        projectName: 'Chapanda 前端',
        devNodeId: 'dev-node-chapanda',
        devNodeName: '开发联调',
        verifiedAt: iso(base, -200),
      },
      defaults: {
        agent: 'claude',
        apiMockPrefix: '/mock/',
        apiRealPrefix: '/api/',
        targetBranch: 'qa',
        referenceFiles: [],
      },
      apifox: {
        projectId: null,
        projectName: null,
        branch: null,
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
      createdAt: iso(base, -6000),
      updatedAt: iso(base, -40),
    },
  ];
}

/* ------------------------------------------------------------------ public builders */

export interface DemoSnapshotOptions {
  scenario?: DemoScenario | string | null;
  now?: number;
  rev?: number;
}

export function normalizeScenario(value: string | null | undefined): DemoScenario {
  return DEMO_SCENARIOS.includes(value as DemoScenario) ? (value as DemoScenario) : 'clarify';
}

export function createDemoSnapshot(options: DemoSnapshotOptions = {}): Snapshot {
  const base = options.now ?? Date.now();
  const scenario = normalizeScenario(options.scenario);
  const rev = options.rev ?? 7;
  const settings = createDemoSettings();

  if (scenario === 'empty') {
    return {
      rev,
      generatedAt: iso(base, 0),
      now: iso(base, 0),
      projects: [],
      iterations: [],
      settings: {
        ...settings,
        connectors: makeConnectors().map((c) => ({
          ...c,
          configured: false,
          status: 'unconfigured',
          tail: null,
          detail: null,
          message: null,
          verifiedAt: null,
          apiOk: null,
          gitPushOk: null,
        })),
      },
      notifications: [],
      health: {},
    };
  }

  const primary = activeIteration(scenario, '712374811', base);
  const iterations = [
    primary,
    secondaryAcceptIteration(base),
    secondaryRecoveryIteration(base),
    completedSubmitIteration(base),
    dataPanelIteration(base),
  ];
  const projects = decorateProjects(baseProjects(base), iterations);
  return {
    rev,
    generatedAt: iso(base, 0),
    now: iso(base, 0),
    projects,
    iterations,
    settings,
    notifications: makeNotifications(base),
    health: {},
  };
}

/** A frozen scenario snapshot — used by Storybook so stories do not drift with the clock. */
export const FIXED_DEMO_NOW = Date.parse('2026-12-29T13:10:00+08:00');

export function createFixedDemoSnapshot(scenario: DemoScenario): Snapshot {
  return createDemoSnapshot({ scenario, now: FIXED_DEMO_NOW });
}

export { sha as fixtureSha, BUILTIN_SELF_CHECK, GLOBAL_SELF_CHECK, API_FILES, designArtifacts, makeExecution };
