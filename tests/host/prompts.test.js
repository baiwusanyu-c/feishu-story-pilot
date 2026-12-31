import { describe, it, expect } from 'vitest';
import {
  API_SOURCE_LABELS,
  API_SOURCE_SKILL_IDS,
  BUILTIN_SELF_CHECK_PROMPT,
  REPORT_SCHEMA_DESCRIPTION,
  buildClarifyPrompt,
  buildDesignPrompt,
  buildApiPrompt,
  buildTaskPrompt,
  buildSelfCheckReviewPrompt,
  buildSelfCheckFixPrompt,
  buildFinishWorkPrompt,
  buildConflictResolvePrompt,
  buildRecoveryPrefixPrompt,
  buildRecoveryDocsPrompt,
  buildMrDescription,
  buildMrTitle,
} from '../../src/host/prompts.js';

const REPORT_KEYS = [
  'status',
  'summary',
  'artifacts',
  'changedFiles',
  'evidence',
  'openQuestions',
  'behaviorChanged',
  'affectedTaskIds',
];

const baseProject = {
  id: 'proj-1',
  title: '演示项目',
  path: 'D:/repos/demo-app',
  platform: 'yunxiao',
  remoteUrl: 'https://codeup.example/demo-app.git',
  defaultBranch: 'main',
  trellisVersion: '0.6.17',
  trellisOk: true,
  defaults: {
    agent: 'dsh',
    apiMockPrefix: '/mock/',
    apiRealPrefix: '/api/',
    targetBranch: 'qa',
    referenceFiles: ['packages/panel/src/api/commodity.ts', 'packages/panel/src/api/types/commodity.d.ts'],
  },
};

function baseIteration(overrides = {}) {
  return {
    id: 'iter-1',
    projectId: 'proj-1',
    projectTitle: '演示项目',
    storyKey: '712374811',
    workItemId: '712374811',
    title: '商品列表筛选与分页',
    url: 'https://project.feishu.cn/demo/story/detail/712374811',
    agent: 'dsh',
    developmentBranch: 'feat/712374811',
    targetBranch: 'qa',
    prd: {
      url: 'https://feishu.cn/docx/prd-token',
      token: 'prd-token',
      title: '商品列表 PRD',
      sha256: 'prdsha256abc',
      content: 'PRD 正文：支持按名称筛选商品并分页展示。',
      fetchedAt: '2026-12-29T00:00:00.000Z',
    },
    config: {
      apiSource: 'apifox',
      apiSourceLabel: 'Apifox MCP',
      apiLocation: 'Apifox 项目 123',
      apiLink: 'https://apifox.example/project/1',
      apiMode: 'mock',
      mockPrefix: '/mock/',
      realPrefix: '/api/',
      referenceFiles: ['packages/panel/src/api/commodity.ts'],
      skills: [
        {
          skillId: 'story-clarify',
          name: '需求澄清任务拆分',
          stageLabel: '需求澄清',
          version: '1.4.0',
          source: 'upload',
          sha256: 'skillsha1',
        },
        {
          skillId: 'api-apifox',
          name: 'Apifox API 接口实现',
          stageLabel: 'API 实现',
          version: '1.2.0',
          source: 'builtin',
          sha256: 'skillsha2',
        },
      ],
    },
    tasks: [
      {
        taskId: 'T-01',
        title: '列表筛选与分页',
        goal: '实现筛选与分页',
        types: ['page', 'logic'],
        scope: '列表页筛选与分页',
        nonGoals: '不做导出',
        description: '接入筛选表单与分页器',
        verificationPoints: ['筛选后仅展示匹配商品', '分页切换不重复请求'],
        estimateHours: 4,
        needsDesign: true,
        basePrompt: '复用现有 Table 组件',
        dependencies: [],
        execution: {
          status: 'implemented',
          worktree: 'D:/wt/t-01',
          branch: 'feat/712374811-t01',
          changedFiles: ['src/pages/list.tsx', 'src/pages/list.test.tsx'],
          evidence: ['pnpm test --filter list 通过'],
        },
        acceptance: { status: 'passed' },
        selfCheck: {
          prompt: '任务自检',
          source: 'task',
          promptSha256: 'tasksha',
          maxRounds: 3,
          status: 'passed',
          passed: true,
          rounds: [
            { round: 1, status: 'failed', summary: '缺少分页测试', findings: ['缺少分页测试'] },
            { round: 2, status: 'passed', summary: '已补测试' },
          ],
          residual: ['未验证极端并发'],
          behaviorChanged: true,
        },
      },
      {
        taskId: 'T-02',
        title: '统一 API 类型与函数',
        goal: '补齐 API 类型与请求函数',
        types: ['api', 'logic'],
        scope: 'API 层',
        nonGoals: '不改页面',
        description: '新增类型与请求函数',
        verificationPoints: ['类型检查通过'],
        estimateHours: 2,
        needsDesign: false,
        basePrompt: '遵循集中 API 配置',
        dependencies: ['T-01'],
        execution: { status: 'not_started' },
        acceptance: { status: 'pending' },
      },
    ],
    stages: {
      clarify: { evidence: ['任务拆分经用户批准'] },
      design: { evidence: [] },
      implement: { evidence: ['T-01 自检通过'] },
    },
    recovery: {
      status: 'skipped',
      action: null,
      summary: '未提供真实接口文档，本次跳过恢复',
      updatedAt: '2026-12-29T02:00:00.000Z',
    },
    validationBranch: 'verify/2026-12-29_id_712374811',
    validationCommit: 'c3189f4ab2',
    ...overrides,
  };
}

function expectNoUndefined(text) {
  expect(text).not.toContain('undefined');
  expect(text).not.toContain('[object Object]');
  expect(text).not.toContain('null 小时');
}

describe('built-in prompt templates', () => {
  it('BUILTIN_SELF_CHECK_PROMPT covers the six checklist areas and is normalized', () => {
    expect(typeof BUILTIN_SELF_CHECK_PROMPT).toBe('string');
    expect(BUILTIN_SELF_CHECK_PROMPT.length).toBeGreaterThan(60);
    for (const keyword of [
      '需求边界',
      '任务范围',
      '验证点',
      '证据',
      '组件',
      '类型',
      'API',
      '分层',
      '过度设计',
      '测试',
      '文档',
      '残留风险',
    ]) {
      expect(BUILTIN_SELF_CHECK_PROMPT).toContain(keyword);
    }
    expect(BUILTIN_SELF_CHECK_PROMPT).not.toContain('\r');
    expect(BUILTIN_SELF_CHECK_PROMPT).toBe(BUILTIN_SELF_CHECK_PROMPT.trim());
    // deterministic
    expect([...BUILTIN_SELF_CHECK_PROMPT]).toEqual([...BUILTIN_SELF_CHECK_PROMPT]);
  });

  it('REPORT_SCHEMA_DESCRIPTION mentions every report key, the tool and the file fallback', () => {
    for (const key of REPORT_KEYS) expect(REPORT_SCHEMA_DESCRIPTION).toContain(key);
    expect(REPORT_SCHEMA_DESCRIPTION).toContain('story_pilot_report');
    expect(REPORT_SCHEMA_DESCRIPTION).toContain('.story-pilot/result.json');
    expect(REPORT_SCHEMA_DESCRIPTION).toContain('completed');
    expect(REPORT_SCHEMA_DESCRIPTION).toContain('blocked');
    expect(REPORT_SCHEMA_DESCRIPTION).toContain('failed');
    expect(REPORT_SCHEMA_DESCRIPTION).toContain('changedFiles');
    expect(REPORT_SCHEMA_DESCRIPTION).toContain('affectedTaskIds');
    expect(REPORT_SCHEMA_DESCRIPTION).toContain('不要编造');
  });

  it('exposes API source labels and skill mappings', () => {
    expect(API_SOURCE_LABELS).toEqual({
      apifox: 'Apifox MCP',
      yunxiao: '云效文件',
      'local-md': '本地 Markdown 快照',
      'feishu-doc': '飞书云文档',
      infer: 'PRD + 项目代码推导',
    });
    expect(API_SOURCE_SKILL_IDS).toEqual({
      apifox: 'api-apifox',
      yunxiao: 'api-yunxiao',
      'local-md': 'api-local-md',
      'feishu-doc': 'api-feishu-doc',
      infer: 'api-infer',
    });
  });
});

describe('buildClarifyPrompt', () => {
  it('includes a compact context and every required task field without inlining the PRD', () => {
    const prompt = buildClarifyPrompt({ iteration: baseIteration(), project: baseProject });
    expect(prompt).toContain('# 需求澄清 · 任务拆分');
    expect(prompt).toContain('商品列表筛选与分页');
    expect(prompt).toContain('712374811');
    // The PRD body is fetched by the agent itself; only the link travels in the prompt.
    expect(prompt).not.toContain('PRD 正文：支持按名称筛选商品并分页展示。');
    expect(prompt).not.toContain('prdsha256abc');
    expect(prompt).not.toContain('商品列表 PRD');
    expect(prompt).toContain('## 自行读取 PRD');
    expect(prompt).toContain('https://feishu.cn/docx/prd-token');
    expect(prompt).toContain('演示项目');
    expect(prompt).toContain('D:/repos/demo-app');
    expect(prompt).toContain('feat/712374811');
    expect(prompt).toContain('packages/panel/src/api/commodity.ts');
    expect(prompt).not.toContain('冻结的技能版本');
    for (const field of [
      'taskId',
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
    ]) {
      expect(prompt).toContain(field);
    }
    expect(prompt).toContain('"tasks"');
    expect(prompt).toContain('T-01');
    expect(prompt).toContain('至少 1 条');
    expect(prompt).toContain('不写代码');
    expect(prompt).toContain('openQuestions');
    expect(prompt).toContain('结构化');
    expectNoUndefined(prompt);
    // The whole prompt stays short even when a huge PRD snapshot is stored.
    expect(prompt.length).toBeLessThan(3_000);
  });

  it('is deterministic and tolerates missing iteration/project fields', () => {
    const a = buildClarifyPrompt({ iteration: baseIteration(), project: baseProject });
    const b = buildClarifyPrompt({ iteration: baseIteration(), project: baseProject });
    expect(a).toBe(b);

    const minimal = buildClarifyPrompt({});
    expect(typeof minimal).toBe('string');
    expect(minimal).toContain('未命名需求');
    expect(minimal).toContain('（未提供）');
    expect(minimal).toContain('自行读取 PRD');
    expect(minimal).toContain('项目：未提供');
    expect(minimal).not.toContain('冻结的技能版本');
    expectNoUndefined(minimal);
    expect(minimal).toBe(buildClarifyPrompt({}));
  });

  it('never inlines long PRD content and asks the agent to fetch it', () => {
    const longContent = `开头${'长'.repeat(13_000)}结尾`;
    const prompt = buildClarifyPrompt({
      iteration: baseIteration({ prd: { ...baseIteration().prd, content: longContent } }),
      project: { ...baseProject, trellisOk: false },
    });
    expect(prompt).not.toContain('开头');
    expect(prompt).not.toContain('（已截断）');
    expect(prompt).toContain('自行读取 PRD');
    expect(prompt).toContain('https://feishu.cn/docx/prd-token');
    expect(prompt.length).toBeLessThan(3_000);
  });

  it('includes rejected feedback and locked tasks for rework', () => {
    const iteration = baseIteration({
      tasks: [
        {
          taskId: 'T-02',
          title: '统一 API 类型与函数',
          approval: 'rejected',
          rejectionFeedback: '范围过大，拆成两个任务',
        },
        { taskId: 'T-01', title: '列表筛选与分页', approval: 'approved' },
      ],
    });
    const prompt = buildClarifyPrompt({
      iteration,
      project: baseProject,
      rework: {
        rejected: iteration.tasks.filter((task) => task.approval === 'rejected'),
        locked: iteration.tasks.filter((task) => task.approval === 'approved'),
      },
    });
    expect(prompt).toContain('## 返工说明');
    expect(prompt).toContain('T-02「统一 API 类型与函数」：驳回反馈——范围过大，拆成两个任务');
    expect(prompt).toContain('以下任务已获批准并锁定（locked）');
    expect(prompt).toContain('T-01「列表筛选与分页」');
    expect(prompt).toContain('完整的 `{ "tasks": [...] }`');
    expect(prompt).toContain('不要只输出变更部分');
  });

  it('tolerates partial rework payloads', () => {
    const rejectedOnly = buildClarifyPrompt({
      iteration: baseIteration(),
      rework: { rejected: [{ taskId: 'T-03', title: '被驳回任务' }] },
    });
    expect(rejectedOnly).toContain('T-03「被驳回任务」：驳回反馈——（未填写反馈）');
    expect(rejectedOnly).not.toContain('以下任务已获批准并锁定');

    const lockedOnly = buildClarifyPrompt({
      iteration: baseIteration(),
      rework: { locked: [{ title: '无编号已锁任务' }] },
    });
    expect(lockedOnly).toContain('以下任务已获批准并锁定');
    expect(lockedOnly).toContain('taskId ?');
    expect(lockedOnly).not.toContain('以下任务被用户驳回');

    expect(buildClarifyPrompt({ iteration: baseIteration(), rework: {} })).not.toContain('返工说明');
    expect(buildClarifyPrompt({ iteration: baseIteration(), rework: 'broken' })).not.toContain('返工说明');
  });
});

describe('buildDesignPrompt', () => {
  it('initial mode lists design tasks, Artideck constraints and output shape', () => {
    const prompt = buildDesignPrompt({ iteration: baseIteration(), project: baseProject });
    expect(prompt).toContain('# 设计阶段 · Artideck 设计产物');
    expect(prompt).toContain('Artideck');
    expect(prompt).toContain('adeck:brainstorming');
    expect(prompt).toContain('adeck:artifacts');
    expect(prompt).toContain('T-01');
    expect(prompt).toContain('列表筛选与分页');
    // only needsDesign tasks are listed in the design task section
    const designSection = prompt.split('## 需要设计的任务')[1].split('## 工作方式')[0];
    expect(designSection).toContain('T-01');
    expect(designSection).not.toContain('T-02');
    expect(prompt).toContain('不实现业务代码');
    expect(prompt).toContain('不修改项目源码');
    expect(prompt).toContain('"designs"');
    expect(prompt).toContain('"link"');
    expect(prompt).toContain('"version"');
    expect(prompt).toContain('"files"');
    expect(prompt).toContain('PRD 正文：支持按名称筛选商品并分页展示。');
    expect(prompt).toContain('D:/repos/demo-app');
    expect(prompt).not.toContain('用户已在 Artideck 完成标注');
    expectNoUndefined(prompt);
  });

  it('rework mode includes the fixed annotation sentence and operator text', () => {
    const prompt = buildDesignPrompt({
      iteration: baseIteration(),
      project: baseProject,
      mode: 'rework',
      feedback: '把筛选区改成两行布局',
    });
    expect(prompt).toContain('用户已在 Artideck 完成标注，请读取最新工程并修改');
    expect(prompt).toContain('把筛选区改成两行布局');
    expect(prompt).toContain('返工说明');
    expect(prompt).toContain('插件不解析标注');
    expect(prompt).toContain('`rework`');
  });

  it('feedback alone triggers rework mode', () => {
    const prompt = buildDesignPrompt({
      iteration: baseIteration(),
      project: baseProject,
      feedback: '补充空态设计',
    });
    expect(prompt).toContain('用户已在 Artideck 完成标注，请读取最新工程并修改');
    expect(prompt).toContain('补充空态设计');
    expect(prompt).toContain('`initial`');
  });

  it('non-initial mode without feedback renders an empty operator note', () => {
    const prompt = buildDesignPrompt({ iteration: baseIteration(), project: baseProject, mode: 'rework' });
    expect(prompt).toContain('用户已在 Artideck 完成标注，请读取最新工程并修改');
    expect(prompt).toContain('（无）');
  });

  it('handles iterations without design tasks, task overrides and missing project', () => {
    const iteration = baseIteration({
      tasks: [{ taskId: 'T-02', title: '统一 API 类型与函数', types: ['api'], needsDesign: false }],
    });
    const prompt = buildDesignPrompt({ iteration });
    expect(prompt).toContain('当前没有 `needsDesign=true` 的任务');
    expect(prompt).toContain('项目：未提供');
    expectNoUndefined(prompt);

    const customTasks = [{ taskId: 'T-09', title: '自定义设计任务', needsDesign: true, goal: '设计' }];
    const overridePrompt = buildDesignPrompt({ iteration, tasks: customTasks });
    expect(overridePrompt).toContain('T-09');
    expect(overridePrompt).toContain('自定义设计任务');
  });

  it('is deterministic', () => {
    const args = { iteration: baseIteration(), project: baseProject };
    expect(buildDesignPrompt(args)).toBe(buildDesignPrompt(args));
  });
});

describe('buildApiPrompt', () => {
  it('apifox + mock includes source guidance, prefixes, reference files and API tasks', () => {
    const prompt = buildApiPrompt({ iteration: baseIteration(), project: baseProject });
    expect(prompt).toContain('Apifox MCP');
    expect(prompt).toContain('通过 Apifox MCP 读取接口定义');
    expect(prompt).toContain('Mock（mock）');
    expect(prompt).toContain('`/mock/`');
    expect(prompt).toContain('@chapanda/mock-service');
    expect(prompt).toContain('packages/panel/src/api/commodity.ts');
    expect(prompt).toContain('只读参考，不要修改');
    expect(prompt).toContain('T-02');
    expect(prompt).toContain('统一 API 类型与函数');
    expect(prompt).toContain('"files"');
    expect(prompt).toContain('"endpoints"');
    expect(prompt).toContain('"questions"');
    expect(prompt).toContain('只产出 API 层文件');
    expect(prompt).toContain('/mock/foo');
    expect(prompt).toContain('PRD 正文：支持按名称筛选商品并分页展示。');
    expect(prompt).toContain('演示项目');
    expect(prompt).not.toContain('本次是基于最新答复/反馈的重新执行');
    expectNoUndefined(prompt);
  });

  it('real mode uses the real prefix and does not ask for mock conventions', () => {
    const iteration = baseIteration();
    iteration.config = { ...iteration.config, apiMode: 'real' };
    const prompt = buildApiPrompt({ iteration, project: baseProject });
    expect(prompt).toContain('Real（real）');
    expect(prompt).toContain('`/api/`');
    expect(prompt).toContain('/api/foo');
    expect(prompt).not.toContain('@chapanda/mock-service');
    expect(prompt).toContain('不要在该模式下产出 `/mock/`');
  });

  it('renders each API source with its own guidance and skill id in recovery', () => {
    const cases = [
      ['apifox', 'Apifox MCP', ['Apifox MCP', '通过 Apifox MCP 读取接口定义']],
      ['yunxiao', '云效文件', ['云效文件', '从云效文件']],
      ['local-md', '本地 Markdown 快照', ['本地 Markdown 快照', '从本地 Markdown 快照']],
      ['feishu-doc', '飞书云文档', ['飞书云文档', '从飞书云文档']],
      ['infer', 'PRD + 项目代码推导', ['PRD + 项目代码推导', '推导', '显式标记「推导」']],
    ];
    for (const [apiSource, label, expected] of cases) {
      const iteration = baseIteration();
      iteration.config = { ...iteration.config, apiSource };
      const prompt = buildApiPrompt({ iteration, project: baseProject });
      expect(prompt).toContain(label);
      for (const needle of expected) expect(prompt).toContain(needle);
    }
  });

  it('uppercases an unknown source to infer and shows a custom source label', () => {
    const iteration = baseIteration();
    iteration.config = { ...iteration.config, apiSource: 'weird', apiSourceLabel: '自定义来源' };
    const prompt = buildApiPrompt({ iteration, project: baseProject });
    expect(prompt).toContain('PRD + 项目代码推导');
    expect(prompt).toContain('来源显示名：自定义来源');
    expect(prompt).toContain('显式标记「推导」');
  });

  it('includes previous answers, feedback and rerun notice', () => {
    const prompt = buildApiPrompt({
      iteration: baseIteration(),
      project: baseProject,
      rerun: true,
      feedback: '字段 pageSize 与文档不一致',
      answers: [
        { id: 'Q-01', question: '是否支持排序？', answer: '支持按价格排序' },
        { questionId: 'Q-02', answer: '分页大小默认 20' },
        { id: 'Q-03', question: '未回答的问题', answer: '' },
        'Q-04 已确认',
      ],
    });
    expect(prompt).toContain('本次是基于最新答复/反馈的重新执行（rerun）');
    expect(prompt).toContain('已确认的答复');
    expect(prompt).toContain('Q-01 是否支持排序？ → 支持按价格排序');
    expect(prompt).toContain('Q-02 → 分页大小默认 20');
    expect(prompt).toContain('Q-03 未回答的问题 → （未回答）');
    expect(prompt).toContain('Q-04 已确认');
    expect(prompt).toContain('上一轮反馈');
    expect(prompt).toContain('字段 pageSize 与文档不一致');
  });

  it('handles empty answers, task fallback and missing fields', () => {
    const iteration = baseIteration({
      tasks: [{ taskId: 'T-01', title: '纯页面任务', types: ['page'] }],
    });
    const prompt = buildApiPrompt({
      iteration,
      project: null,
      answers: [],
      feedback: '   ',
    });
    expect(prompt).toContain('T-01');
    expect(prompt).toContain('纯页面任务');
    expect(prompt).not.toContain('已确认的答复');
    expect(prompt).not.toContain('上一轮反馈');
    expect(prompt).toContain('项目：未提供');
    expectNoUndefined(prompt);

    const empty = buildApiPrompt({});
    expect(empty).toContain('PRD + 项目代码推导');
    expect(empty).toContain('迭代尚无任务拆分结果');
    expect(empty).toContain('未配置参考文件');
    expect(empty).toContain('Mock（mock）');
    expectNoUndefined(empty);
  });

  it('uses custom prefixes and empty task list fallback', () => {
    const iteration = baseIteration({ tasks: [] });
    iteration.config = { ...iteration.config, mockPrefix: '/mock-api/', realPrefix: '/real-api/' };
    const prompt = buildApiPrompt({ iteration, project: baseProject });
    expect(prompt).toContain('`/mock-api/`');
    expect(prompt).toContain('/mock-api/foo');
    expect(prompt).toContain('`/real-api/`');
    expect(prompt).toContain('迭代尚无任务拆分结果');
    // API task filtering falls back to all tasks when none are typed api
    const nonApi = baseIteration({ tasks: [{ taskId: 'T-01', title: '页面任务', types: ['page'] }] });
    expect(buildApiPrompt({ iteration: nonApi, project: baseProject })).toContain('页面任务');
  });

  it('is deterministic', () => {
    const args = { iteration: baseIteration(), project: baseProject, answers: [{ id: 'Q-01', answer: 'A' }] };
    expect(buildApiPrompt(args)).toBe(buildApiPrompt(args));
  });
});

describe('buildTaskPrompt', () => {
  function taskArgs(overrides = {}) {
    return {
      iteration: baseIteration(),
      project: baseProject,
      task: baseIteration().tasks[0],
      design: {
        taskId: 'T-01',
        version: 2,
        link: 'https://artideck.example/design/t-01',
        summary: '两行筛选区设计',
        files: [{ path: 'design/list.md', change: 'modified', summary: '更新布局' }],
      },
      apiFiles: [
        {
          path: 'src/api/commodity.ts',
          change: 'modified',
          summary: '新增分页参数',
          content: 'export interface PageQuery { pageSize: number }\n',
        },
      ],
      feedback: '分页器在筛选变更后没有重置到第一页',
      ...overrides,
    };
  }

  it('includes role, boundary, basePrompt, PRD, design, API files, worktree, trellis-start, verification and report schema', () => {
    const prompt = buildTaskPrompt(taskArgs());
    expect(prompt).toContain('# 任务实现 · T-01「列表筛选与分页」');
    expect(prompt).toContain('只实现本任务');
    expect(prompt).toContain('任务基础要求（basePrompt）：复用现有 Table 组件');
    expect(prompt).toContain('任务目标：实现筛选与分页');
    expect(prompt).toContain('任务类型：page、logic');
    expect(prompt).toContain('范围（scope）：列表页筛选与分页');
    expect(prompt).toContain('非目标（nonGoals）：不做导出');
    expect(prompt).toContain('任务说明：接入筛选表单与分页器');
    expect(prompt).toContain('依赖：无');
    expect(prompt).toContain('商品列表 PRD');
    expect(prompt).toContain('https://feishu.cn/docx/prd-token');
    expect(prompt).toContain('prdsha256abc');
    expect(prompt).toContain('PRD 正文：支持按名称筛选商品并分页展示。');
    expect(prompt).toContain('设计版本：v2');
    expect(prompt).toContain('https://artideck.example/design/t-01');
    expect(prompt).toContain('两行筛选区设计');
    expect(prompt).toContain('design/list.md');
    expect(prompt).toContain('src/api/commodity.ts');
    expect(prompt).toContain('新增分页参数');
    expect(prompt).toContain('export interface PageQuery { pageSize: number }');
    expect(prompt).toContain('Mock');
    expect(prompt).toContain('/mock/');
    expect(prompt).toContain('/api/');
    expect(prompt).toContain('packages/panel/src/api/commodity.ts');
    expect(prompt).toContain('D:/wt/t-01');
    expect(prompt).toContain('feat/712374811-t01');
    expect(prompt).toContain('feat/712374811');
    expect(prompt).toContain('qa');
    expect(prompt).toContain('trellis-start');
    expect(prompt).toContain('1. 筛选后仅展示匹配商品');
    expect(prompt).toContain('2. 分页切换不重复请求');
    expect(prompt).toContain('返工反馈（上一轮未通过，必须处理）');
    expect(prompt).toContain('分页器在筛选变更后没有重置到第一页');
    expect(prompt).toContain(REPORT_SCHEMA_DESCRIPTION);
    expect(prompt).toContain('story_pilot_report');
    expect(prompt).toContain('.story-pilot/result.json');
    expect(prompt).toContain('不要 push');
    expect(prompt).toContain('不要创建 MR/PR');
    expectNoUndefined(prompt);
  });

  it('omits the feedback section when there is no feedback', () => {
    const prompt = buildTaskPrompt(taskArgs({ feedback: '' }));
    expect(prompt).not.toContain('返工反馈（上一轮未通过');
    expect(prompt).not.toContain('分页器在筛选变更后没有重置到第一页');
  });

  it('explains missing design and missing API files', () => {
    const prompt = buildTaskPrompt(taskArgs({ design: null, apiFiles: [] }));
    expect(prompt).toContain('本任务没有设计产物');
    expect(prompt).toContain('needsDesign=true');
    expect(prompt).toContain('本次未提供 API 层文件');
    expect(prompt).toContain(REPORT_SCHEMA_DESCRIPTION);
  });

  it('accepts design without files and various apiFiles shapes', () => {
    const prompt = buildTaskPrompt(
      taskArgs({
        design: { taskId: 'T-01', version: 1, link: 'https://artideck.example/x', summary: '摘要' },
        apiFiles: [
          'src/api/plain.ts',
          { path: 'src/api/types.ts', change: 'added' },
          { path: 'src/api/big.ts', change: 'added', summary: '大文件', content: 'x'.repeat(5_000) },
          null,
          42,
        ],
      }),
    );
    expect(prompt).toContain('设计产物文件：（未提供）');
    expect(prompt).toContain('`src/api/plain.ts`');
    expect(prompt).toContain('`src/api/types.ts`（added）');
    expect(prompt).toContain('大文件');
    expect(prompt).toContain('（已截断）');
    expect(prompt).not.toContain('x'.repeat(4_500));

    const nonArray = buildTaskPrompt(taskArgs({ apiFiles: 'not-an-array' }));
    expect(nonArray).toContain('本次未提供 API 层文件');
  });

  it('tolerates missing task/iteration fields and project', () => {
    const prompt = buildTaskPrompt({});
    expect(typeof prompt).toBe('string');
    expect(prompt).toContain('T-??「（未命名任务）」');
    expect(prompt).toContain('（未提供）');
    expect(prompt).toContain('未提供；请在 Runner 创建的任务 worktree 中工作');
    expect(prompt).toContain(REPORT_SCHEMA_DESCRIPTION);
    expectNoUndefined(prompt);

    const minimalTask = {
      taskId: 'T-07',
      title: '最小任务',
      verificationPoints: '单条验证点字符串',
      types: 'page',
      dependencies: 'T-01',
      basePrompt: '',
    };
    const minimalPrompt = buildTaskPrompt({ iteration: { tasks: [minimalTask] }, task: minimalTask });
    expect(minimalPrompt).toContain('任务类型：page');
    expect(minimalPrompt).toContain('依赖：T-01');
    expect(minimalPrompt).toContain('1. 单条验证点字符串');
    expect(minimalPrompt).toContain('任务基础要求（basePrompt）：（未提供）');
    expect(minimalPrompt).toContain('没有设计产物');
    expectNoUndefined(minimalPrompt);
  });

  it('renders verification point placeholders when a task has none', () => {
    const task = { taskId: 'T-05', title: '无验证点', verificationPoints: [] };
    const prompt = buildTaskPrompt({ iteration: baseIteration(), task });
    expect(prompt).toContain('任务未提供验证点');
  });

  it('is deterministic', () => {
    expect(buildTaskPrompt(taskArgs())).toBe(buildTaskPrompt(taskArgs()));
  });
});

describe('buildSelfCheckReviewPrompt', () => {
  it('is explicitly read-only and includes task context, checklist, rounds and output schema', () => {
    const prompt = buildSelfCheckReviewPrompt({
      iteration: baseIteration(),
      task: baseIteration().tasks[0],
      prompt: '自定义自检清单：检查边界与证据',
      round: 2,
      maxRounds: 3,
    });
    expect(prompt).toContain('# 任务自检 · 独立评审（只评不改）');
    expect(prompt).toContain('只评不改');
    expect(prompt).toContain('不得修改、新建或删除任何文件');
    expect(prompt).toContain('不得提交 Git');
    expect(prompt).toContain('T-01');
    expect(prompt).toContain('列表筛选与分页');
    expect(prompt).toContain('实现筛选与分页');
    expect(prompt).toContain('列表页筛选与分页');
    expect(prompt).toContain('不做导出');
    expect(prompt).toContain('复用现有 Table 组件');
    expect(prompt).toContain('1. 筛选后仅展示匹配商品');
    expect(prompt).toContain('2. 分页切换不重复请求');
    expect(prompt).toContain('D:/wt/t-01');
    expect(prompt).toContain('feat/712374811-t01');
    expect(prompt).toContain('src/pages/list.tsx');
    expect(prompt).toContain('pnpm test --filter list 通过');
    expect(prompt).toContain('第 2 轮 / 最多 3 轮');
    expect(prompt).toContain('自定义自检清单：检查边界与证据');
    expect(prompt).toContain('"passed"');
    expect(prompt).toContain('"findings"');
    expect(prompt).toContain('"summary"');
    expect(prompt).toContain('残留风险');
    expectNoUndefined(prompt);
  });

  it('falls back to the built-in checklist and flags missing evidence', () => {
    const task = {
      taskId: 'T-09',
      title: '无证据任务',
      verificationPoints: ['检查 A'],
      execution: { status: 'implemented' },
    };
    const prompt = buildSelfCheckReviewPrompt({ iteration: baseIteration(), task, prompt: '   ', round: 1 });
    expect(prompt).toContain('检查需求边界与已批准任务范围');
    expect(prompt).toContain('未提供证据');
    expect(prompt).toContain('第 1 轮 / 最多 3 轮');
    expectNoUndefined(prompt);
  });

  it('tolerates missing task, iteration and prompt', () => {
    const prompt = buildSelfCheckReviewPrompt({});
    expect(typeof prompt).toBe('string');
    expect(prompt).toContain('T-??');
    expect(prompt).toContain('任务自检');
    expect(prompt).toContain('（未提供）');
    expect(prompt).toContain('第 1 轮 / 最多 3 轮');
    expectNoUndefined(prompt);
  });

  it('is deterministic', () => {
    const args = { iteration: baseIteration(), task: baseIteration().tasks[0], prompt: '清单', round: 1, maxRounds: 2 };
    expect(buildSelfCheckReviewPrompt(args)).toBe(buildSelfCheckReviewPrompt(args));
  });
});

describe('buildSelfCheckFixPrompt', () => {
  it('lists findings, stays in the current worktree, requires verification and the report schema', () => {
    const prompt = buildSelfCheckFixPrompt({
      iteration: baseIteration(),
      task: baseIteration().tasks[0],
      prompt: '自检清单 A',
      findings: ['缺少分页测试', '筛选条件变化后未重置页码'],
      round: 2,
    });
    expect(prompt).toContain('# 任务自检 · 修复轮次（第 2 轮）');
    expect(prompt).toContain('只修复下面 `findings` 指出的问题');
    expect(prompt).toContain('1. 缺少分页测试');
    expect(prompt).toContain('2. 筛选条件变化后未重置页码');
    expect(prompt).toContain('自检清单 A');
    expect(prompt).toContain('在当前任务 worktree 内修复');
    expect(prompt).toContain('D:/wt/t-01');
    expect(prompt).toContain('feat/712374811-t01');
    expect(prompt).toContain('不要扩大范围');
    expect(prompt).toContain('1. 筛选后仅展示匹配商品');
    expect(prompt).toContain('类型检查 / 单测 / 构建');
    expect(prompt).toContain(REPORT_SCHEMA_DESCRIPTION);
    expect(prompt).toContain('story_pilot_report');
    expectNoUndefined(prompt);
  });

  it('handles empty findings and missing prompt/task fields', () => {
    const prompt = buildSelfCheckFixPrompt({
      iteration: baseIteration(),
      task: baseIteration().tasks[0],
      findings: [],
    });
    expect(prompt).toContain('本轮未提供具体 findings');
    expect(prompt).toContain('检查需求边界与已批准任务范围');
    expect(prompt).toContain('第 1 轮');

    const minimal = buildSelfCheckFixPrompt({});
    expect(minimal).toContain('T-??');
    expect(minimal).toContain('（未提供）');
    expect(minimal).toContain('任务未提供验证点');
    expectNoUndefined(minimal);
  });

  it('accepts a string finding and filters empty entries', () => {
    const prompt = buildSelfCheckFixPrompt({ task: { taskId: 'T-01', title: 'x' }, findings: '单条 finding' });
    expect(prompt).toContain('1. 单条 finding');
  });

  it('is deterministic', () => {
    const args = {
      iteration: baseIteration(),
      task: baseIteration().tasks[0],
      prompt: '清单',
      findings: ['f'],
      round: 1,
    };
    expect(buildSelfCheckFixPrompt(args)).toBe(buildSelfCheckFixPrompt(args));
  });
});

describe('buildFinishWorkPrompt', () => {
  it('asks for trellis-finish-work + archive and returns a receipt', () => {
    const prompt = buildFinishWorkPrompt({
      iteration: baseIteration(),
      task: baseIteration().tasks[0],
      project: baseProject,
    });
    expect(prompt).toContain('# 任务收尾 · trellis-finish-work');
    expect(prompt).toContain('T-01');
    expect(prompt).toContain('D:/wt/t-01');
    expect(prompt).toContain('feat/712374811-t01');
    expect(prompt).toContain('feat/712374811');
    expect(prompt).toContain('D:/repos/demo-app');
    expect(prompt).toContain('归档任务文件');
    expect(prompt).toContain('trellis-finish-work');
    expect(prompt).toContain('不要 push');
    expect(prompt).toContain('不要创建 MR/PR');
    expect(prompt).toContain('收尾回执');
    expect(prompt).toContain('"artifacts"');
    expect(prompt).toContain('"changedFiles"');
    expect(prompt).toContain('"evidence"');
    expect(prompt).toContain('归档路径');
    expectNoUndefined(prompt);
  });

  it('tolerates missing project and worktree information', () => {
    const prompt = buildFinishWorkPrompt({});
    expect(prompt).toContain('T-??');
    expect(prompt).toContain('未提供；请在 Runner 分配的任务 worktree 中收尾');
    expect(prompt).toContain('（未提供）');
    expectNoUndefined(prompt);
  });

  it('is deterministic', () => {
    const args = { iteration: baseIteration(), task: baseIteration().tasks[0], project: baseProject };
    expect(buildFinishWorkPrompt(args)).toBe(buildFinishWorkPrompt(args));
  });
});

describe('buildConflictResolvePrompt', () => {
  it('lists conflict paths, branches and integration worktree', () => {
    const iteration = baseIteration({
      stages: {
        ...baseIteration().stages,
        integration: { worktree: 'D:/wt/integration' },
      },
    });
    const prompt = buildConflictResolvePrompt({
      iteration,
      project: baseProject,
      conflicts: [
        'src/pages/list.tsx',
        { path: 'src/api/commodity.ts', reason: '类型冲突' },
        { path: 'src/router/index.ts' },
      ],
      sourceBranch: 'feat/712374811',
      targetBranch: 'qa',
    });
    expect(prompt).toContain('# 集成分支冲突解决');
    expect(prompt).toContain('D:/wt/integration');
    expect(prompt).toContain('feat/712374811');
    expect(prompt).toContain('`qa`');
    expect(prompt).toContain('1. `src/pages/list.tsx`');
    expect(prompt).toContain('2. `src/api/commodity.ts`：类型冲突');
    expect(prompt).toContain('3. `src/router/index.ts`');
    expect(prompt).toContain('只修改列出的冲突路径');
    expect(prompt).toContain('不要修改其他分支');
    expect(prompt).toContain('不要修改项目主检出');
    expect(prompt).toContain('不要制造假合并');
    expect(prompt).toContain('"summary"');
    expect(prompt).toContain('D:/repos/demo-app');
    expectNoUndefined(prompt);
  });

  it('falls back to targetBranch/iteration and placeholders when data is missing', () => {
    const prompt = buildConflictResolvePrompt({
      iteration: baseIteration(),
      conflicts: [],
    });
    expect(prompt).toContain('未提供冲突文件列表');
    expect(prompt).toContain('请以当前会话所在的工作目录为准');
    expect(prompt).toContain('`qa`');
    expect(prompt).toContain('项目：未提供');

    const empty = buildConflictResolvePrompt({});
    expect(empty).toContain('（未提供）');
    expectNoUndefined(empty);
  });

  it('supports an iteration-level integrationWorktree and is deterministic', () => {
    const iteration = { ...baseIteration(), integrationWorktree: 'D:/wt/integration-2', stages: {} };
    const args = { iteration, project: baseProject, conflicts: 'src/a.ts', sourceBranch: 'feat/x', targetBranch: 'qa' };
    const prompt = buildConflictResolvePrompt(args);
    expect(prompt).toContain('D:/wt/integration-2');
    expect(prompt).toContain('1. `src/a.ts`');
    expect(prompt).toBe(buildConflictResolvePrompt(args));
  });
});

describe('buildRecoveryPrefixPrompt', () => {
  it('requires centralized config, forbids blind replace and includes verification/report fields', () => {
    const prompt = buildRecoveryPrefixPrompt({ iteration: baseIteration(), project: baseProject });
    expect(prompt).toContain('# 恢复（一）· Mock 前缀切换为 Real 前缀');
    expect(prompt).toContain('Mock 前缀：`/mock/`');
    expect(prompt).toContain('Real 前缀：`/api/`');
    expect(prompt).toContain('集中式 API 配置');
    expect(prompt).toContain('禁止盲目全局查找替换');
    expect(prompt).toContain('类型、API 函数与调用点');
    expect(prompt).toContain('类型检查与构建');
    expect(prompt).toContain('changedFiles');
    expect(prompt).toContain('D:/repos/demo-app');
    expect(prompt).toContain('feat/712374811');
    expect(prompt).toContain('不要 push');
    expect(prompt).toContain(REPORT_SCHEMA_DESCRIPTION);
    expectNoUndefined(prompt);
  });

  it('uses custom prefixes and tolerates missing project', () => {
    const iteration = baseIteration();
    iteration.config = { ...iteration.config, mockPrefix: '/mock-api/', realPrefix: '/real-api/' };
    const prompt = buildRecoveryPrefixPrompt({ iteration });
    expect(prompt).toContain('Mock 前缀：`/mock-api/`');
    expect(prompt).toContain('Real 前缀：`/real-api/`');
    expect(prompt).toContain('项目：未提供');
    const empty = buildRecoveryPrefixPrompt({});
    expect(empty).toContain('Mock 前缀：`/mock/`');
    expect(empty).toContain('Real 前缀：`/api/`');
    expectNoUndefined(empty);
  });

  it('describes the recovery worktree and branch when available', () => {
    const iteration = baseIteration({
      stages: {
        ...baseIteration().stages,
        recovery: { worktree: 'D:/wt/recovery', branch: 'recovery/712374811' },
      },
    });
    const prompt = buildRecoveryPrefixPrompt({ iteration, project: baseProject });
    expect(prompt).toContain('`D:/wt/recovery`（恢复 worktree）');
    expect(prompt).toContain('恢复分支：`recovery/712374811`');
    expect(prompt).toContain('D:/repos/demo-app`（只读，禁止修改）');

    const noWorktree = buildRecoveryPrefixPrompt({ iteration: baseIteration(), project: baseProject });
    expect(noWorktree).toContain('当前会话所在的工作目录（恢复 worktree）');
  });

  it('is deterministic', () => {
    const args = { iteration: baseIteration(), project: baseProject };
    expect(buildRecoveryPrefixPrompt(args)).toBe(buildRecoveryPrefixPrompt(args));
  });
});

describe('buildRecoveryDocsPrompt', () => {
  it('reruns the API skill from real docs and updates call sites/adapters', () => {
    const prompt = buildRecoveryDocsPrompt({
      iteration: baseIteration(),
      project: baseProject,
      input: {
        apiSource: 'feishu-doc',
        apiLocation: '文档空间 42',
        apiLink: 'https://feishu.cn/docx/real-api',
      },
    });
    expect(prompt).toContain('# 恢复（二）· 按真实文档重跑 API 实现并更新项目代码');
    expect(prompt).toContain('飞书云文档');
    expect(prompt).toContain('文档空间 42');
    expect(prompt).toContain('https://feishu.cn/docx/real-api');
    expect(prompt).toContain('`api-feishu-doc`');
    expect(prompt).toContain('Real（real）');
    expect(prompt).toContain('`/api/`');
    expect(prompt).toContain('调用点');
    expect(prompt).toContain('adapters');
    expect(prompt).toContain('类型检查与构建');
    expect(prompt).toContain('标记「推导」');
    expect(prompt).toContain(REPORT_SCHEMA_DESCRIPTION);
    expect(prompt).toContain('D:/repos/demo-app');
    expectNoUndefined(prompt);
  });

  it('falls back to iteration config and picks the matching skill for each source', () => {
    const cases = [
      ['apifox', 'api-apifox'],
      ['yunxiao', 'api-yunxiao'],
      ['local-md', 'api-local-md'],
      ['feishu-doc', 'api-feishu-doc'],
      ['infer', 'api-infer'],
    ];
    for (const [apiSource, skillId] of cases) {
      const iteration = baseIteration();
      iteration.config = { ...iteration.config, apiSource };
      const prompt = buildRecoveryDocsPrompt({ iteration, project: baseProject, input: {} });
      expect(prompt).toContain(`\`${skillId}\``);
      expect(prompt).toContain('Apifox 项目 123');
      expect(prompt).toContain('https://apifox.example/project/1');
    }
  });

  it('treats unknown sources as infer and tolerates missing input/project/iteration', () => {
    const prompt = buildRecoveryDocsPrompt({
      iteration: baseIteration(),
      input: { apiSource: 'unknown', apiLocation: null, apiLink: null },
    });
    expect(prompt).toContain('PRD + 项目代码推导');
    expect(prompt).toContain('`api-infer`');
    expect(prompt).toContain('项目：未提供');

    const empty = buildRecoveryDocsPrompt({ input: null });
    expect(empty).toContain('PRD + 项目代码推导');
    expect(empty).toContain('`api-infer`');
    expectNoUndefined(empty);
  });

  it('is deterministic', () => {
    const args = { iteration: baseIteration(), project: baseProject, input: { apiSource: 'apifox' } };
    expect(buildRecoveryDocsPrompt(args)).toBe(buildRecoveryDocsPrompt(args));
  });

  it('describes the recovery worktree and branch when available', () => {
    const iteration = baseIteration({
      stages: {
        ...baseIteration().stages,
        recovery: { worktree: 'D:/wt/recovery-docs', branch: 'recovery/docs-712374811' },
      },
    });
    const prompt = buildRecoveryDocsPrompt({ iteration, project: baseProject, input: {} });
    expect(prompt).toContain('## 工作区');
    expect(prompt).toContain('`D:/wt/recovery-docs`（恢复 worktree）');
    expect(prompt).toContain('恢复分支：`recovery/docs-712374811`');
    expect(prompt).toContain('D:/repos/demo-app`（只读，禁止修改）');
    expect(prompt).toContain('不要修改项目主检出');

    const noWorktree = buildRecoveryDocsPrompt({ iteration: baseIteration(), project: baseProject, input: {} });
    expect(noWorktree).toContain('当前会话所在的工作目录（恢复 worktree）');
  });
});

describe('buildMrDescription', () => {
  it('includes title, story, PRD, tasks/acceptance, self-check records, skipped recovery, validation branch and evidence', () => {
    const prompt = buildMrDescription({ iteration: baseIteration(), project: baseProject });
    expect(prompt).toContain('# 商品列表筛选与分页');
    expect(prompt).toContain('需求标题：商品列表筛选与分页');
    expect(prompt).toContain('工作项 ID：712374811');
    expect(prompt).toContain('https://project.feishu.cn/demo/story/detail/712374811');
    expect(prompt).toContain('演示项目');
    expect(prompt).toContain('D:/repos/demo-app');
    expect(prompt).toContain('`feat/712374811` → `qa`');
    expect(prompt).toContain('商品列表 PRD');
    expect(prompt).toContain('https://feishu.cn/docx/prd-token');
    expect(prompt).toContain('prdsha256abc');
    expect(prompt).toContain('| T-01 | 列表筛选与分页 | 已实现 | 通过 | 通过（2 轮，通过） |');
    expect(prompt).toContain('| T-02 | 统一 API 类型与函数 | 未开始 | 待验收 | 未开始 |');
    expect(prompt).toContain('## 自检记录');
    expect(prompt).toContain('T-01「列表筛选与分页」');
    expect(prompt).toContain('提示词来源：task');
    expect(prompt).toContain('提示词 sha256：tasksha');
    expect(prompt).toContain('第 1 轮：failed — 缺少分页测试');
    expect(prompt).toContain('findings：缺少分页测试');
    expect(prompt).toContain('第 2 轮：passed — 已补测试');
    expect(prompt).toContain('是否改变行为：是');
    expect(prompt).toContain('残留风险：未验证极端并发');
    expect(prompt).toContain('## 数据/接口恢复（Mock → Real）');
    expect(prompt).toContain('恢复状态：已跳过');
    expect(prompt).toContain('已跳过，未执行 Mock → Real 恢复');
    expect(prompt).toContain('未提供真实接口文档，本次跳过恢复');
    expect(prompt).toContain('## 验证分支');
    expect(prompt).toContain('`verify/2026-12-29_id_712374811`');
    expect(prompt).toContain('`c3189f4ab2`');
    expect(prompt).toContain('## 验证证据');
    expect(prompt).toContain('任务拆分经用户批准');
    expect(prompt).toContain('T-01 自检通过');
    expect(prompt).toContain('pnpm test --filter list 通过');
    expectNoUndefined(prompt);
  });

  it('renders rich recovery details including actions, changed files, errors and status fallbacks', () => {
    const iteration = baseIteration({
      recovery: {
        status: 'done',
        action: 'docs',
        mode: 'real',
        apiSource: 'apifox',
        apiLocation: 'Apifox 项目 123',
        apiLink: 'https://apifox.example/project/1',
        summary: '已按真实文档更新 3 个文件',
        error: null,
        changedFiles: [{ path: 'src/api/commodity.ts', summary: '更新类型' }, 'src/pages/list.tsx'],
      },
      tasks: [
        {
          ...baseIteration().tasks[0],
          execution: { status: 'weird', evidence: [] },
          acceptance: { status: 'rejected', feedback: '筛选区缺少空态' },
          selfCheck: {
            status: 'odd',
            passed: false,
            source: 'project',
            promptSha256: 'sha',
            rounds: [{ round: 1, status: 'failed' }],
            residual: [],
            behaviorChanged: false,
          },
        },
        {
          taskId: 'T-02',
          title: '带 | 竖线\n和换行',
          types: ['api'],
          execution: { status: 'blocked' },
          acceptance: { status: 'reworking', feedback: '   ' },
        },
      ],
      stages: {
        clarify: 'broken',
        api: { evidence: [] },
        submit: { evidence: ['MR 已创建'] },
      },
    });
    const prompt = buildMrDescription({ iteration, project: baseProject });
    expect(prompt).toContain('恢复状态：已完成');
    expect(prompt).toContain('恢复动作：按真实文档重跑 API 并更新项目代码');
    expect(prompt).toContain('恢复后的 API 模式：real');
    expect(prompt).toContain('恢复使用的 API 来源：apifox');
    expect(prompt).toContain('API 位置：Apifox 项目 123');
    expect(prompt).toContain('API 链接：https://apifox.example/project/1');
    expect(prompt).toContain('恢复摘要：已按真实文档更新 3 个文件');
    expect(prompt).toContain('`src/api/commodity.ts`：更新类型');
    expect(prompt).toContain('`src/pages/list.tsx`');
    expect(prompt).toContain('weird');
    expect(prompt).toContain('未通过');
    expect(prompt).toContain('### 验收反馈');
    expect(prompt).toContain('- T-01：筛选区缺少空态');
    expect(prompt).toContain('是否改变行为：否');
    expect(prompt).toContain('残留风险：无');
    expect(prompt).toContain('T-02');
    expect(prompt).toContain('带 \\| 竖线 和换行');
    expect(prompt).toContain('MR 已创建');
    expectNoUndefined(prompt);
  });

  it('renders prefix recovery action and error', () => {
    const iteration = baseIteration({
      recovery: {
        status: 'failed',
        action: 'prefix',
        mode: 'real',
        error: '类型检查失败',
        changedFiles: [],
      },
    });
    const prompt = buildMrDescription({ iteration, project: baseProject });
    expect(prompt).toContain('恢复动作：切换 API 前缀');
    expect(prompt).toContain('恢复错误：类型检查失败');
    expect(prompt).toContain('恢复状态：failed');

    const unknown = baseIteration({
      recovery: { status: 'waiting', action: 'custom-action' },
    });
    expect(buildMrDescription({ iteration: unknown, project: baseProject })).toContain('恢复动作：custom-action');

    const notSkipped = baseIteration({ recovery: { status: 'pending', action: 'docs' } });
    const notSkippedPrompt = buildMrDescription({ iteration: notSkipped, project: baseProject });
    expect(notSkippedPrompt).toContain('恢复状态：未开始');
    expect(notSkippedPrompt).not.toContain('（已跳过，未执行 Mock → Real 恢复）');
  });

  it('renders placeholders for missing tasks, self-check, recovery and evidence', () => {
    const iteration = baseIteration({
      tasks: [],
      stages: {},
      recovery: null,
      validationBranch: null,
      validationCommit: null,
    });
    const prompt = buildMrDescription({ iteration, project: null });
    expect(prompt).toContain('（暂无任务）');
    expect(prompt).toContain('（暂无自检记录）');
    expect(prompt).toContain('恢复状态：未触发（无恢复记录）');
    expect(prompt).toContain('`（未创建）`');
    expect(prompt).toContain('`（无）`');
    expect(prompt).toContain('（暂无验证证据）');
    expect(prompt).toContain('项目：演示项目');
    expect(prompt).toContain('项目路径：（未提供）');

    const empty = buildMrDescription({});
    expect(empty).toContain('# 未命名需求');
    expect(empty).toContain('（暂无任务）');
    expectNoUndefined(empty);
  });

  it('handles a task selfCheck without rounds/summary and unknown label fallbacks', () => {
    const iteration = baseIteration({
      tasks: [
        {
          taskId: 'T-03',
          title: '未知状态任务',
          execution: {},
          acceptance: {},
          selfCheck: { status: 'mystery', passed: null, rounds: [] },
        },
        {
          taskId: 'T-04',
          title: '无自检任务',
          execution: { status: 'interrupted', evidence: ['手动验证通过'] },
          acceptance: { status: 'pending' },
        },
      ],
      recovery: { status: 'mystery' },
    });
    const prompt = buildMrDescription({ iteration, project: baseProject });
    expect(prompt).toContain('mystery');
    expect(prompt).toContain('自检结果');
    expect(prompt).toContain('中断');
    expect(prompt).toContain('手动验证通过');
    expect(prompt).toContain('恢复状态：mystery');
  });

  it('is deterministic and ignores volatile fields', () => {
    const a = buildMrDescription({ iteration: baseIteration(), project: baseProject });
    const b = buildMrDescription({ iteration: baseIteration(), project: baseProject });
    expect(a).toBe(b);
    expect(a).not.toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
  });
});

describe('buildMrTitle', () => {
  it('formats feat: <title> [<workItemId>]', () => {
    expect(buildMrTitle({ iteration: baseIteration() })).toBe('feat: 商品列表筛选与分页 [712374811]');
  });

  it('handles missing workItemId, missing title and newlines', () => {
    expect(buildMrTitle({ iteration: { title: '只有标题' } })).toBe('feat: 只有标题');
    expect(buildMrTitle({ iteration: { title: '标题\n折行', workItemId: '123' } })).toBe('feat: 标题 折行 [123]');
    expect(buildMrTitle({ iteration: { storyKey: '712374811' } })).toBe('feat: 712374811');
    expect(buildMrTitle({})).toBe('feat: 需求实现');
    expect(buildMrTitle()).toBe('feat: 需求实现');
  });

  it('is deterministic', () => {
    expect(buildMrTitle({ iteration: baseIteration() })).toBe(buildMrTitle({ iteration: baseIteration() }));
  });
});
