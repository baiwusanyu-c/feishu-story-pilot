import { describe, expect, it } from 'vitest';
import {
  NODE_LABELS,
  NODE_STEPS,
  NODE_TAGLINES,
  allSelfChecksDone,
  allTasksAccepted,
  countDesignTasks,
  deriveFlow,
  openQuestionCount,
  pendingApprovalCount,
  pendingTodoOf,
  resolveActiveNode,
  visualOfStage,
  type FlowNodeView,
} from '@/lib/flow';
import { createFixedDemoSnapshot } from '@/lib/fixtures';
import type { DemoScenario } from '@/lib/fixtures';
import type { FlowNodeKey, Iteration, StageState, StageKey, Task } from '@/types';

function scenarioIteration(scenario: DemoScenario): Iteration {
  const snapshot = createFixedDemoSnapshot(scenario);
  const iteration = snapshot.iterations[0];
  if (!iteration) throw new Error(`scenario ${scenario} has no iteration`);
  return iteration;
}

function makeStage(key: StageKey, patch: Partial<StageState> = {}): StageState {
  return { key, status: 'not_started', gate: 'pending', round: 0, files: [], ...patch };
}

const baseIteration = scenarioIteration('clarify');

function synth(patch: Partial<Iteration> & { stages?: Partial<Record<StageKey, StageState>> }): Iteration {
  return { ...baseIteration, stages: {}, tasks: baseIteration.tasks, ...patch };
}

function viewsByKey(iteration: Iteration): Record<FlowNodeKey, FlowNodeView> {
  const views = deriveFlow(iteration);
  return Object.fromEntries(views.map((view) => [view.key, view])) as Record<FlowNodeKey, FlowNodeView>;
}

function metaOf(iteration: Iteration, key: FlowNodeKey): string {
  return viewsByKey(iteration)[key].meta;
}

describe('flow constants', () => {
  it('defines step, label and tagline for every node', () => {
    const nodes: FlowNodeKey[] = [
      'clarify',
      'design',
      'api',
      'implement',
      'accept',
      'self-check',
      'recovery',
      'submit',
    ];
    expect(Object.keys(NODE_STEPS)).toEqual(nodes);
    expect(Object.keys(NODE_LABELS)).toEqual(nodes);
    expect(Object.keys(NODE_TAGLINES)).toEqual(nodes);
    expect(NODE_STEPS).toEqual({
      clarify: '1',
      design: '2A',
      api: '2B',
      implement: '3',
      accept: '4',
      'self-check': '5',
      recovery: '6',
      submit: '7',
    });
    expect(NODE_TAGLINES['self-check']).toBe('07 · 自检与合入');
    expect(NODE_TAGLINES.recovery).toBe('08 · Mock 回收（可选）');
  });
});

describe('visualOfStage', () => {
  it('maps every stage status to a node visual', () => {
    expect(visualOfStage(undefined)).toBe('future');
    expect(visualOfStage(makeStage('clarify', { status: 'passed' }))).toBe('done');
    expect(visualOfStage(makeStage('clarify', { status: 'skipped' }))).toBe('skipped');
    expect(visualOfStage(makeStage('clarify', { status: 'waiting' }))).toBe('waiting');
    expect(visualOfStage(makeStage('clarify', { status: 'running' }))).toBe('running');
    expect(visualOfStage(makeStage('clarify', { status: 'blocked' }))).toBe('blocked');
    expect(visualOfStage(makeStage('clarify', { status: 'failed' }))).toBe('blocked');
    expect(visualOfStage(makeStage('clarify', { status: 'interrupted' }))).toBe('blocked');
    expect(visualOfStage(makeStage('clarify', { status: 'not_started' }))).toBe('future');
    expect(visualOfStage(makeStage('clarify', { status: 'mystery' as never }))).toBe('future');
  });
});

describe('deriveFlow per demo scenario', () => {
  const expectations: Record<Exclude<DemoScenario, 'empty'>, Array<[FlowNodeKey, FlowNodeView['visual'], string]>> = {
    clarify: [
      ['clarify', 'waiting', '2 项待审批'],
      ['design', 'future', '等待清单'],
      ['api', 'future', '等待清单'],
      ['implement', 'future', '等待汇合'],
      ['accept', 'future', '未开始'],
      ['self-check', 'future', '未开始'],
      ['recovery', 'future', '待自检'],
      ['submit', 'future', '未开始'],
    ],
    design: [
      ['clarify', 'done', '已通过'],
      ['design', 'waiting', '3 项待审批'],
      ['api', 'running', '运行中'],
      ['implement', 'future', '等待汇合'],
      ['accept', 'future', '未开始'],
      ['self-check', 'future', '未开始'],
      ['recovery', 'future', '待自检'],
      ['submit', 'future', '未开始'],
    ],
    api: [
      ['clarify', 'done', '已通过'],
      ['design', 'running', '运行中'],
      ['api', 'waiting', '2 个问题待补充'],
      ['implement', 'future', '等待汇合'],
      ['accept', 'future', '未开始'],
      ['self-check', 'future', '未开始'],
      ['recovery', 'future', '待自检'],
      ['submit', 'future', '未开始'],
    ],
    parallel: [
      ['clarify', 'done', '已通过'],
      ['design', 'waiting', '3 项待审批'],
      ['api', 'running', '运行中'],
      ['implement', 'future', '等待汇合'],
      ['accept', 'future', '未开始'],
      ['self-check', 'future', '未开始'],
      ['recovery', 'future', '待自检'],
      ['submit', 'future', '未开始'],
    ],
    implement: [
      ['clarify', 'done', '已通过'],
      ['design', 'done', '已通过'],
      ['api', 'done', '已通过'],
      ['implement', 'running', '运行中 · 1/4'],
      ['accept', 'future', '未开始'],
      ['self-check', 'future', '未开始'],
      ['recovery', 'future', '待自检'],
      ['submit', 'future', '未开始'],
    ],
    accept: [
      ['clarify', 'done', '已通过'],
      ['design', 'done', '已通过'],
      ['api', 'done', '已通过'],
      ['implement', 'done', '3/4'],
      ['accept', 'waiting', '3 待验收'],
      ['self-check', 'future', '未开始'],
      ['recovery', 'future', '待自检'],
      ['submit', 'future', '未开始'],
    ],
    'self-check': [
      ['clarify', 'done', '已通过'],
      ['design', 'done', '已通过'],
      ['api', 'done', '已通过'],
      ['implement', 'done', '4/4'],
      ['accept', 'done', '4/4'],
      ['self-check', 'waiting', '待触发'],
      ['recovery', 'future', '待自检'],
      ['submit', 'future', '未开始'],
    ],
    recovery: [
      ['clarify', 'done', '已通过'],
      ['design', 'done', '已通过'],
      ['api', 'done', '已通过'],
      ['implement', 'done', '4/4'],
      ['accept', 'done', '4/4'],
      ['self-check', 'done', '4/4'],
      ['recovery', 'waiting', '待处理 / 可跳过'],
      ['submit', 'future', '未开始'],
    ],
    submit: [
      ['clarify', 'done', '已通过'],
      ['design', 'done', '已通过'],
      ['api', 'done', '已通过'],
      ['implement', 'done', '4/4'],
      ['accept', 'done', '4/4'],
      ['self-check', 'done', '4/4'],
      ['recovery', 'done', '已通过'],
      ['submit', 'waiting', '待创建 MR'],
    ],
  };

  for (const [scenario, rows] of Object.entries(expectations) as Array<
    [Exclude<DemoScenario, 'empty'>, Array<[FlowNodeKey, FlowNodeView['visual'], string]>]
  >) {
    it(`derives visuals and meta for scenario "${scenario}"`, () => {
      const iteration = scenarioIteration(scenario);
      const views = deriveFlow(iteration);
      expect(views.map((view) => view.key)).toEqual([
        'clarify',
        'design',
        'api',
        'implement',
        'accept',
        'self-check',
        'recovery',
        'submit',
      ]);
      for (const view of views) {
        expect(view.step).toBe(NODE_STEPS[view.key]);
        expect(view.label).toBe(NODE_LABELS[view.key]);
      }
      for (const [key, visual, meta] of rows) {
        const view = views.find((candidate) => candidate.key === key)!;
        expect({ key, visual: view.visual, meta: view.meta }).toEqual({ key, visual, meta });
      }
    });
  }

  it('has no iterations to derive for the empty scenario', () => {
    const snapshot = createFixedDemoSnapshot('empty');
    expect(snapshot.iterations).toEqual([]);
    expect(snapshot.projects).toEqual([]);
  });

  it('derives all-future meta when no stages exist yet', () => {
    const iteration = synth({ stage: 'clarify', stages: {}, tasks: [] });
    expect(deriveFlow(iteration).map((view) => [view.key, view.visual, view.meta])).toEqual([
      ['clarify', 'future', '未开始'],
      ['design', 'future', '等待清单'],
      ['api', 'future', '等待清单'],
      ['implement', 'future', '等待汇合'],
      ['accept', 'future', '未开始'],
      ['self-check', 'future', '未开始'],
      ['recovery', 'future', '待自检'],
      ['submit', 'future', '未开始'],
    ]);
  });
});

describe('clarify meta branches', () => {
  it('reports running, blocked and skipped states', () => {
    expect(metaOf(synth({ stages: { clarify: makeStage('clarify', { status: 'running' }) } }), 'clarify')).toBe(
      '运行中',
    );
    expect(metaOf(synth({ stages: { clarify: makeStage('clarify', { status: 'blocked' }) } }), 'clarify')).toBe(
      '已阻塞',
    );
    expect(metaOf(synth({ stages: { clarify: makeStage('clarify', { status: 'skipped' }) } }), 'clarify')).toBe(
      '已跳过',
    );
    expect(metaOf(synth({ stages: { clarify: makeStage('clarify', { status: 'passed' }) } }), 'clarify')).toBe(
      '已通过',
    );
  });
});

describe('design meta branches', () => {
  it('covers done, skipped, running, blocked and future states', () => {
    expect(metaOf(synth({ stages: { design: makeStage('design', { status: 'passed' }) } }), 'design')).toBe('已通过');
    expect(metaOf(synth({ stages: { design: makeStage('design', { status: 'skipped' }) } }), 'design')).toBe(
      '无需设计',
    );
    expect(metaOf(synth({ stages: { design: makeStage('design', { status: 'running' }) } }), 'design')).toBe('运行中');
    expect(metaOf(synth({ stages: { design: makeStage('design', { status: 'blocked' }) } }), 'design')).toBe('已阻塞');
    expect(metaOf(synth({ stages: { design: makeStage('design', { status: 'not_started' }) } }), 'design')).toBe(
      '等待清单',
    );
    expect(
      metaOf(
        synth({
          stages: {
            clarify: makeStage('clarify', { status: 'passed' }),
            design: makeStage('design', { status: 'not_started' }),
          },
        }),
        'design',
      ),
    ).toBe('未开始');
  });

  it('reports pending designs only while some are unapproved', () => {
    const tasks = baseIteration.tasks;
    const design = makeStage('design', {
      status: 'waiting',
      designs: tasks
        .filter((task) => task.needsDesign)
        .map((task) => ({ taskId: task.taskId, version: 1, link: '', files: [], approved: true })),
    });
    expect(metaOf(synth({ stages: { design } }), 'design')).toBe('等待你的标注');
    expect(metaOf(synth({ stages: { design: makeStage('design', { status: 'waiting' }) } }), 'design')).toBe(
      '等待你的标注',
    );
  });
});

describe('api meta branches', () => {
  it('covers done, skipped, running and question counts', () => {
    expect(metaOf(synth({ stages: { api: makeStage('api', { status: 'passed' }) } }), 'api')).toBe('已通过');
    expect(metaOf(synth({ stages: { api: makeStage('api', { status: 'skipped' }) } }), 'api')).toBe('已跳过');
    expect(metaOf(synth({ stages: { api: makeStage('api', { status: 'running' }) } }), 'api')).toBe('运行中');
    expect(metaOf(synth({ stages: { api: makeStage('api', { status: 'waiting' }) } }), 'api')).toBe('等待确认');
    expect(
      metaOf(
        synth({
          stages: {
            api: makeStage('api', {
              status: 'blocked',
              questions: [{ id: 'q', question: 'q?', status: 'open' }],
            }),
          },
        }),
        'api',
      ),
    ).toBe('1 个问题待补充');
    expect(metaOf(synth({ stages: { api: makeStage('api', { status: 'waiting' }) } }), 'api')).toBe('等待确认');
  });

  it('matches the clarify state before the stage starts', () => {
    expect(metaOf(synth({ stages: {} }), 'api')).toBe('等待清单');
    expect(
      metaOf(
        synth({
          stages: {
            clarify: makeStage('clarify', { status: 'passed' }),
            api: makeStage('api', { status: 'not_started' }),
          },
        }),
        'api',
      ),
    ).toBe('未开始');
  });
});

describe('implement meta branches', () => {
  it('covers done, running, blocked and skipped', () => {
    const done = synth({ stages: { implement: makeStage('implement', { status: 'passed' }) } });
    expect(metaOf(done, 'implement')).toBe('0/4');
    const running = synth({ stages: { implement: makeStage('implement', { status: 'running' }) } });
    expect(metaOf(running, 'implement')).toBe('运行中 · 0/4');
    expect(metaOf(synth({ stages: { implement: makeStage('implement', { status: 'blocked' }) } }), 'implement')).toBe(
      '已阻塞',
    );
    expect(metaOf(synth({ stages: { implement: makeStage('implement', { status: 'skipped' }) } }), 'implement')).toBe(
      '已跳过',
    );
  });

  it('waits for parallel stages to converge or start', () => {
    expect(
      metaOf(
        synth({
          stages: {
            design: makeStage('design', { status: 'passed' }),
            api: makeStage('api', { status: 'passed' }),
          },
        }),
        'implement',
      ),
    ).toBe('等待启动');
    expect(
      metaOf(
        synth({
          stages: {
            design: makeStage('design', { status: 'passed' }),
            api: makeStage('api', { status: 'running' }),
          },
        }),
        'implement',
      ),
    ).toBe('等待汇合');
  });
});

describe('accept meta branches', () => {
  const tasks = baseIteration.tasks;
  const allPassed: Task[] = tasks.map((task) => ({
    ...task,
    acceptance: { status: 'passed', feedback: null, decidedAt: null },
  }));

  it('covers done, waiting, rework, blocked, skipped and future', () => {
    expect(
      metaOf(
        synth({
          tasks: allPassed,
          stages: { accept: makeStage('accept', { status: 'passed' }) },
        }),
        'accept',
      ),
    ).toBe('4/4');
    expect(
      metaOf(
        synth({
          stages: { accept: makeStage('accept', { status: 'waiting' }) },
        }),
        'accept',
      ),
    ).toBe('4 待验收');
    expect(
      metaOf(
        synth({
          tasks: allPassed,
          stages: { accept: makeStage('accept', { status: 'waiting' }) },
        }),
        'accept',
      ),
    ).toBe('待验收');
    expect(
      metaOf(
        synth({
          stages: { accept: makeStage('accept', { status: 'running' }) },
        }),
        'accept',
      ),
    ).toBe('返工中');
    expect(
      metaOf(
        synth({
          stages: { accept: makeStage('accept', { status: 'blocked' }) },
        }),
        'accept',
      ),
    ).toBe('已阻塞');
    expect(
      metaOf(
        synth({
          stages: { accept: makeStage('accept', { status: 'skipped' }) },
        }),
        'accept',
      ),
    ).toBe('已跳过');
    expect(metaOf(synth({ stages: {} }), 'accept')).toBe('未开始');
  });
});

describe('self-check meta branches', () => {
  const tasks = baseIteration.tasks;
  const passedTasks: Task[] = tasks.map((task, index) => ({
    ...task,
    selfCheck:
      index === 0
        ? { source: 'project', maxRounds: 3, status: 'passed', rounds: [], residual: [] }
        : { source: 'project', maxRounds: 3, status: 'not_started', rounds: [], residual: [] },
  }));
  const runningTasks: Task[] = tasks.map((task, index) => ({
    ...task,
    selfCheck: {
      source: 'project',
      maxRounds: 3,
      status: index === 0 ? 'running' : 'not_started',
      rounds: [],
      residual: [],
    },
  }));

  it('covers done, running, waiting, blocked, skipped and future', () => {
    expect(
      metaOf(
        synth({
          tasks: passedTasks,
          stages: { 'self-check': makeStage('self-check', { status: 'passed' }) },
        }),
        'self-check',
      ),
    ).toBe('1/4');
    expect(
      metaOf(
        synth({
          tasks: runningTasks,
          stages: { 'self-check': makeStage('self-check', { status: 'running' }) },
        }),
        'self-check',
      ),
    ).toBe('1 项自检中');
    expect(
      metaOf(
        synth({
          tasks: passedTasks,
          stages: { 'self-check': makeStage('self-check', { status: 'running' }) },
        }),
        'self-check',
      ),
    ).toBe('运行中');
    expect(
      metaOf(
        synth({
          tasks: passedTasks,
          stages: { 'self-check': makeStage('self-check', { status: 'waiting' }) },
        }),
        'self-check',
      ),
    ).toBe('1/4');
    expect(
      metaOf(
        synth({
          stages: { 'self-check': makeStage('self-check', { status: 'waiting' }) },
        }),
        'self-check',
      ),
    ).toBe('待触发');
    expect(
      metaOf(
        synth({
          stages: { 'self-check': makeStage('self-check', { status: 'blocked' }) },
        }),
        'self-check',
      ),
    ).toBe('已阻塞');
    expect(
      metaOf(
        synth({
          stages: { 'self-check': makeStage('self-check', { status: 'skipped' }) },
        }),
        'self-check',
      ),
    ).toBe('已跳过');
    expect(metaOf(synth({ stages: {} }), 'self-check')).toBe('未开始');
  });
});

describe('recovery meta branches', () => {
  it('covers every recovery visual', () => {
    expect(metaOf(synth({ stages: { recovery: makeStage('recovery', { status: 'passed' }) } }), 'recovery')).toBe(
      '已通过',
    );
    expect(metaOf(synth({ stages: { recovery: makeStage('recovery', { status: 'skipped' }) } }), 'recovery')).toBe(
      '已跳过',
    );
    expect(metaOf(synth({ stages: { recovery: makeStage('recovery', { status: 'running' }) } }), 'recovery')).toBe(
      '重跑中',
    );
    expect(metaOf(synth({ stages: { recovery: makeStage('recovery', { status: 'blocked' }) } }), 'recovery')).toBe(
      '已阻塞',
    );
    expect(metaOf(synth({ stages: { recovery: makeStage('recovery', { status: 'waiting' }) } }), 'recovery')).toBe(
      '待处理 / 可跳过',
    );
    expect(metaOf(synth({ stages: {} }), 'recovery')).toBe('待自检');
  });
});

describe('submit meta branches', () => {
  it('covers every submit visual', () => {
    expect(metaOf(synth({ stages: { submit: makeStage('submit', { status: 'passed' }) } }), 'submit')).toBe('已提测');
    expect(metaOf(synth({ stages: { submit: makeStage('submit', { status: 'running' }) } }), 'submit')).toBe('创建中');
    expect(metaOf(synth({ stages: { submit: makeStage('submit', { status: 'blocked' }) } }), 'submit')).toBe(
      '提测失败',
    );
    expect(metaOf(synth({ stages: { submit: makeStage('submit', { status: 'waiting' }) } }), 'submit')).toBe(
      '待创建 MR',
    );
    expect(metaOf(synth({ stages: {} }), 'submit')).toBe('未开始');
  });
});

describe('resolveActiveNode', () => {
  it('prefers an explicit requested node over the persisted stage', () => {
    const iteration = scenarioIteration('design');
    expect(resolveActiveNode(iteration, 'submit')).toBe('submit');
    expect(resolveActiveNode(iteration, 'api')).toBe('api');
  });

  it('falls back to the iteration stage when nothing is requested', () => {
    const iteration = scenarioIteration('design');
    expect(resolveActiveNode(iteration)).toBe('design');
    expect(resolveActiveNode(iteration, null)).toBe('design');
    expect(resolveActiveNode(iteration, undefined)).toBe('design');
    const api = scenarioIteration('api');
    expect(resolveActiveNode(api)).toBe('api');
  });
});

describe('count helpers', () => {
  it('counts design tasks and pending approvals', () => {
    expect(countDesignTasks(baseIteration.tasks)).toBe(3);
    expect(countDesignTasks([])).toBe(0);
    expect(pendingApprovalCount(baseIteration.tasks)).toBe(2);
    expect(pendingApprovalCount([])).toBe(0);
    expect(pendingApprovalCount(scenarioIteration('design').tasks)).toBe(0);
  });

  it('counts open questions and tolerates missing question arrays', () => {
    expect(openQuestionCount(undefined)).toBe(0);
    expect(openQuestionCount(makeStage('api'))).toBe(0);
    expect(openQuestionCount(scenarioIteration('api').stages.api)).toBe(2);
    expect(
      openQuestionCount(
        makeStage('api', {
          questions: [
            { id: 'a', question: 'a', status: 'open' },
            { id: 'b', question: 'b', status: 'answered', answer: 'x' },
            { id: 'c', question: 'c', status: 'open' },
          ],
        }),
      ),
    ).toBe(2);
  });
});

describe('pendingTodoOf', () => {
  it('returns null for non-active iterations', () => {
    const snapshot = createFixedDemoSnapshot('clarify');
    const completed = snapshot.iterations.find((iteration) => iteration.status === 'completed')!;
    expect(pendingTodoOf(completed, 'panda-claw-web')).toBeNull();
    expect(pendingTodoOf({ ...scenarioIteration('clarify'), status: 'cancelled' }, 'panda-claw-web')).toBeNull();
  });

  it('builds the clarify todo only while clarify is waiting', () => {
    const iteration = scenarioIteration('clarify');
    expect(pendingTodoOf(iteration, 'panda-claw-web')).toEqual({
      iterationId: 'it-712374811',
      projectId: 'p-panda',
      node: 'clarify',
      title: '需求澄清待审批 · #712374811',
      description: 'panda-claw-web · 商品筛选与 SKU 弹窗',
      chip: '2 项待审批',
      chipTone: 'amber',
      actionLabel: '去审批 →',
    });
    expect(
      pendingTodoOf(
        { ...iteration, stages: { clarify: makeStage('clarify', { status: 'running' }) } },
        'panda-claw-web',
      ),
    ).toBeNull();
    expect(pendingTodoOf({ ...iteration, stages: {} }, 'panda-claw-web')).toBeNull();
  });

  it('builds the design todo only while design is waiting', () => {
    const iteration = scenarioIteration('design');
    expect(pendingTodoOf(iteration, 'panda-claw-web')).toEqual({
      iterationId: 'it-712374811',
      projectId: 'p-panda',
      node: 'design',
      title: '页面设计待审批 · #712374811',
      description: 'panda-claw-web · 3 个 Artideck 设计已就绪',
      chip: '等待人工',
      chipTone: 'amber',
      actionLabel: '查看设计 →',
    });
    expect(
      pendingTodoOf(
        { ...iteration, stages: { ...iteration.stages, design: makeStage('design', { status: 'running' }) } },
        'panda-claw-web',
      ),
    ).toBeNull();
    expect(
      pendingTodoOf(
        { ...iteration, stages: { clarify: makeStage('clarify', { status: 'passed' }) } },
        'panda-claw-web',
      ),
    ).toBeNull();
  });

  it('builds the api todo for waiting or blocked stages', () => {
    const iteration = scenarioIteration('api');
    const expected = {
      iterationId: 'it-712374811',
      projectId: 'p-panda',
      node: 'api',
      title: 'API 实现需要补充 · #712374811',
      description: 'panda-claw-web · 2 个未决问题',
      chip: '2 个问题',
      chipTone: 'amber',
      actionLabel: '查看问题 →',
    };
    expect(pendingTodoOf(iteration, 'panda-claw-web')).toEqual(expected);
    const blocked = {
      ...iteration,
      stages: {
        ...iteration.stages,
        api: { ...iteration.stages.api!, status: 'blocked' as const },
      },
    };
    expect(pendingTodoOf(blocked, 'panda-claw-web')).toEqual(expected);
    const passed = {
      ...iteration,
      stages: { ...iteration.stages, api: { ...iteration.stages.api!, status: 'passed' as const } },
    };
    expect(pendingTodoOf(passed, 'panda-claw-web')).toBeNull();
    expect(pendingTodoOf({ ...iteration, stages: {} }, 'panda-claw-web')).toBeNull();
  });

  it('builds the accept todo with the validation branch and pending count', () => {
    const iteration = scenarioIteration('accept');
    expect(pendingTodoOf(iteration, 'panda-claw-web')).toEqual({
      iterationId: 'it-712374811',
      projectId: 'p-panda',
      node: 'accept',
      title: '实现验收已就绪 · #712374811',
      description: `panda-claw-web · 3 个任务等待验收 · ${iteration.validationBranch}`,
      chip: '3 个任务',
      chipTone: 'blue',
      actionLabel: '去验收 →',
    });
    const withoutBranch = { ...iteration, validationBranch: null };
    expect(pendingTodoOf(withoutBranch, 'panda-claw-web')?.description).toBe('panda-claw-web · 3 个任务等待验收');
    expect(
      pendingTodoOf({ ...iteration, stages: { accept: makeStage('accept', { status: 'passed' }) } }, 'panda-claw-web'),
    ).toBeNull();
    expect(pendingTodoOf({ ...iteration, stages: {} }, 'panda-claw-web')).toBeNull();
  });

  it('builds the self-check todo only while waiting', () => {
    const iteration = scenarioIteration('self-check');
    expect(pendingTodoOf(iteration, 'panda-claw-web')).toEqual({
      iterationId: 'it-712374811',
      projectId: 'p-panda',
      node: 'self-check',
      title: '自检待触发 · #712374811',
      description: 'panda-claw-web · 验收已全部通过，配置任务级自检后手动开始',
      chip: '4 个任务',
      chipTone: 'brand',
      actionLabel: '去自检 →',
    });
    expect(
      pendingTodoOf(
        { ...iteration, stages: { 'self-check': makeStage('self-check', { status: 'passed' }) } },
        'panda-claw-web',
      ),
    ).toBeNull();
    expect(pendingTodoOf({ ...iteration, stages: {} }, 'panda-claw-web')).toBeNull();
  });

  it('builds the recovery todo when the gate is waiting or the stage already passed', () => {
    const snapshot = createFixedDemoSnapshot('clarify');
    const secondary = snapshot.iterations.find((iteration) => iteration.id === 'it-712374801')!;
    expect(pendingTodoOf(secondary, 'panda-claw-web')).toEqual({
      iterationId: 'it-712374801',
      projectId: 'p-panda',
      node: 'recovery',
      title: 'Mock 回收待确认 · #712374801',
      description: 'panda-claw-web · 3 处契约差异待确认。',
      chip: '待处理',
      chipTone: 'brand',
      actionLabel: '查看差异 →',
    });
    const passed = synth({
      stage: 'recovery',
      stages: { recovery: makeStage('recovery', { status: 'passed', gate: 'pending' }) },
      recovery: null,
    });
    expect(pendingTodoOf(passed, 'panda-claw-web')?.description).toBe('panda-claw-web · 可审批或跳过');
    const passingWithGate = synth({
      stage: 'recovery',
      stages: { recovery: makeStage('recovery', { status: 'waiting', gate: 'passed' }) },
      recovery: null,
    });
    expect(pendingTodoOf(passingWithGate, 'panda-claw-web')).toBeNull();
    const pendingGate = synth({
      stage: 'recovery',
      stages: { recovery: makeStage('recovery', { status: 'waiting', gate: 'pending' }) },
      recovery: null,
    });
    expect(pendingTodoOf(pendingGate, 'panda-claw-web')).toBeNull();
    const running = synth({
      stage: 'recovery',
      stages: { recovery: makeStage('recovery', { status: 'running', gate: 'pending' }) },
      recovery: null,
    });
    expect(pendingTodoOf(running, 'panda-claw-web')).toBeNull();
  });

  it('builds the submit todo only when waiting without an MR', () => {
    const iteration = scenarioIteration('submit');
    expect(pendingTodoOf(iteration, 'panda-claw-web')).toEqual({
      iterationId: 'it-712374811',
      projectId: 'p-panda',
      node: 'submit',
      title: '待创建 MR / PR · #712374811',
      description: 'panda-claw-web · 所有门禁已通过',
      chip: '待提测',
      chipTone: 'blue',
      actionLabel: '去提测 →',
    });
    const withMr = {
      ...iteration,
      submit: {
        status: 'pending' as const,
        mr: {
          platform: 'yunxiao' as const,
          id: '1',
          url: 'https://example.com/1',
          title: 'mr',
          targetBranch: 'qa',
          sourceBranch: 'feature/x',
          createdAt: '2026-12-29T00:00:00.000Z',
        },
      },
    };
    expect(pendingTodoOf(withMr, 'panda-claw-web')).toBeNull();
    expect(
      pendingTodoOf({ ...iteration, stages: { submit: makeStage('submit', { status: 'running' }) } }, 'panda-claw-web'),
    ).toBeNull();
    expect(
      pendingTodoOf({ ...iteration, stages: { submit: makeStage('submit', { status: 'passed' }) } }, 'panda-claw-web'),
    ).toBeNull();
    expect(pendingTodoOf({ ...iteration, submit: null }, 'panda-claw-web')?.node).toBe('submit');
    expect(pendingTodoOf({ ...iteration, stages: {} }, 'panda-claw-web')).toBeNull();
  });

  it('returns null for stages without a human todo (implement)', () => {
    const iteration = scenarioIteration('implement');
    expect(iteration.stage).toBe('implement');
    expect(pendingTodoOf(iteration, 'panda-claw-web')).toBeNull();
    expect(pendingTodoOf({ ...iteration, stage: 'unknown' as FlowNodeKey }, 'panda-claw-web')).toBeNull();
  });
});

describe('allTasksAccepted / allSelfChecksDone', () => {
  it('requires a non-empty task list for allTasksAccepted', () => {
    const tasks = baseIteration.tasks;
    expect(allTasksAccepted({ ...baseIteration, tasks: [] })).toBe(false);
    expect(allTasksAccepted(baseIteration)).toBe(false);
    const accepted = tasks.map((task) => ({
      ...task,
      acceptance: { status: 'passed' as const, feedback: null, decidedAt: null },
    }));
    expect(allTasksAccepted({ ...baseIteration, tasks: accepted })).toBe(true);
    const mixed = accepted.map((task, index) =>
      index === 0 ? { ...task, acceptance: { status: 'pending' as const, feedback: null, decidedAt: null } } : task,
    );
    expect(allTasksAccepted({ ...baseIteration, tasks: mixed })).toBe(false);
  });

  it('requires passed self-checks and a non-failed finish-work', () => {
    const tasks = baseIteration.tasks;
    expect(allSelfChecksDone({ ...baseIteration, tasks: [] })).toBe(false);
    expect(allSelfChecksDone(baseIteration)).toBe(false);
    const done = tasks.map((task) => ({
      ...task,
      selfCheck: {
        source: 'project' as const,
        maxRounds: 3,
        status: 'passed' as const,
        rounds: [],
        residual: [],
        finishWork: { status: 'done' as const, message: 'ok' },
      },
    }));
    expect(allSelfChecksDone({ ...baseIteration, tasks: done })).toBe(true);
    const noFinishWork = tasks.map((task) => ({
      ...task,
      selfCheck: { source: 'project' as const, maxRounds: 3, status: 'passed' as const, rounds: [], residual: [] },
    }));
    expect(allSelfChecksDone({ ...baseIteration, tasks: noFinishWork })).toBe(true);
    const failedFinishWork = done.map((task, index) =>
      index === 0
        ? { ...task, selfCheck: { ...task.selfCheck, finishWork: { status: 'failed' as const, message: 'no' } } }
        : task,
    );
    expect(allSelfChecksDone({ ...baseIteration, tasks: failedFinishWork })).toBe(false);
    const oneRunning = done.map((task, index) =>
      index === 0 ? { ...task, selfCheck: { ...task.selfCheck, status: 'running' as const } } : task,
    );
    expect(allSelfChecksDone({ ...baseIteration, tasks: oneRunning })).toBe(false);
  });
});
