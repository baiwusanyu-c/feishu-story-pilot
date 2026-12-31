import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { AgentRunProgress } from '@/components/AgentRunProgress';
import { createFixedDemoSnapshot, FIXED_DEMO_NOW } from '@/lib/fixtures';
import {
  deriveRunProgress,
  elapsedOf,
  formatElapsed,
  selfCheckTaskHint,
  snapshotNowMs,
  taskRunHint,
} from '@/lib/progress';
import type { Iteration } from '@/types';

function primary(scenario: Parameters<typeof createFixedDemoSnapshot>[0]): Iteration {
  return createFixedDemoSnapshot(scenario).iterations[0]!;
}

describe('progress helpers', () => {
  it('formats elapsed durations and tolerates missing values', () => {
    expect(formatElapsed(null)).toBe('—');
    expect(formatElapsed(undefined)).toBe('—');
    expect(formatElapsed(-5)).toBe('—');
    expect(formatElapsed(0)).toBe('00:00');
    expect(formatElapsed(65_000)).toBe('01:05');
    expect(formatElapsed(3_661_000)).toBe('1:01:01');
  });

  it('continues elapsed time from the last progress update and falls back to startedAt', () => {
    const updatedAt = new Date(FIXED_DEMO_NOW - 1_000).toISOString();
    expect(
      elapsedOf(
        { elapsedMs: 1_200, updatedAt, startedAt: new Date(FIXED_DEMO_NOW - 60_000).toISOString() },
        null,
        FIXED_DEMO_NOW,
      ),
    ).toBe(2_200);
    expect(elapsedOf(null, new Date(FIXED_DEMO_NOW - 30_000).toISOString(), FIXED_DEMO_NOW)).toBe(30_000);
    expect(elapsedOf(null, null, FIXED_DEMO_NOW)).toBeNull();
  });

  it('reads the snapshot clock', () => {
    expect(snapshotNowMs({ now: new Date(FIXED_DEMO_NOW).toISOString() })).toBe(FIXED_DEMO_NOW);
    expect(snapshotNowMs({ generatedAt: new Date(FIXED_DEMO_NOW).toISOString() })).toBe(FIXED_DEMO_NOW);
    expect(Number.isFinite(snapshotNowMs(null))).toBe(true);
  });
});

describe('deriveRunProgress', () => {
  it('returns nothing when no Agent is working', () => {
    expect(deriveRunProgress(primary('clarify'), FIXED_DEMO_NOW)).toEqual([]);
    expect(deriveRunProgress(primary('submit'), FIXED_DEMO_NOW)).toEqual([]);
  });

  it('reports a running single-agent stage as indeterminate with elapsed time', () => {
    const runs = deriveRunProgress(primary('design'), FIXED_DEMO_NOW);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      key: 'api',
      label: 'API 实现',
      percent: null,
      steps: null,
      done: null,
      total: null,
      message: '生成接口类型与统一函数',
    });
    expect(runs[0]!.elapsedMs).toBe(16 * 60_000);
  });

  it('uses the persisted progress message, steps and elapsed when present', () => {
    const iteration = primary('clarify');
    const updatedAt = new Date(FIXED_DEMO_NOW - 500).toISOString();
    iteration.stages.clarify = {
      ...iteration.stages.clarify!,
      status: 'running',
      summary: '正在以架构师视角拆解任务清单…',
      progress: {
        message: '读取 PRD 与项目代码，拆解任务清单',
        steps: 5,
        cursor: 12,
        elapsedMs: 1_500,
        startedAt: new Date(FIXED_DEMO_NOW - 2_000).toISOString(),
        updatedAt,
      },
    };
    const runs = deriveRunProgress(iteration, FIXED_DEMO_NOW);
    expect(runs[0]).toMatchObject({
      key: 'clarify',
      steps: 5,
      elapsedMs: 2_000,
      message: '读取 PRD 与项目代码，拆解任务清单',
    });
  });

  it('shows both parallel lanes when design and api are running', () => {
    const iteration = primary('design');
    iteration.stages.design = { ...iteration.stages.design!, status: 'running' };
    const runs = deriveRunProgress(iteration, FIXED_DEMO_NOW);
    expect(runs.map((run) => run.key)).toEqual(['design', 'api']);
  });

  it('derives determinate progress from the task queue during implementation', () => {
    const iteration = primary('implement');
    const runs = deriveRunProgress(iteration, FIXED_DEMO_NOW);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      key: 'implement',
      label: '需求实现',
      percent: 25,
      done: 1,
      total: 4,
      message: 'T-02 · 商品列表筛选与分页',
      steps: null,
    });
    expect(runs[0]!.elapsedMs).toBe(40 * 60_000);
  });

  it('describes the running self-check round and task', () => {
    const iteration = primary('self-check');
    const runs = deriveRunProgress(iteration, FIXED_DEMO_NOW);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      key: 'self-check',
      label: '自检与合入',
      percent: 0,
      done: 0,
      total: 4,
      round: 2,
      maxRounds: 3,
      message: 'T-03 第 2/3 轮',
    });
    expect(runs[0]!.elapsedMs).toBe(12 * 60_000);
  });

  it('includes a phase label and steps from self-check progress', () => {
    const iteration = primary('self-check');
    const task = iteration.tasks.find((item) => item.taskId === 'T-03')!;
    task.selfCheck = {
      ...task.selfCheck!,
      progress: {
        phase: 'fix',
        round: 2,
        steps: 8,
        elapsedMs: 5_000,
        updatedAt: new Date(FIXED_DEMO_NOW - 1_000).toISOString(),
      },
    };
    const runs = deriveRunProgress(iteration, FIXED_DEMO_NOW);
    expect(runs[0]).toMatchObject({
      message: 'T-03 第 2/3 轮 · 按评审意见修复',
      steps: 8,
      elapsedMs: 6_000,
    });
  });

  it('reports a reworking task even after the implement stage passed', () => {
    const iteration = primary('accept');
    const reworking = iteration.tasks.find((task) => task.execution?.status === 'reworking')!;
    reworking.execution = {
      ...reworking.execution!,
      progress: {
        steps: 6,
        elapsedMs: 3_000,
        updatedAt: new Date(FIXED_DEMO_NOW - 1_000).toISOString(),
      },
    };
    const runs = deriveRunProgress(iteration, FIXED_DEMO_NOW);
    expect(runs.map((run) => run.key)).toEqual(['implement']);
    expect(runs[0]).toMatchObject({
      percent: 75,
      done: 3,
      total: 4,
      steps: 6,
      elapsedMs: 4_000,
      message: `T-04 · ${reworking.title}`,
    });
  });
});

describe('task row hints', () => {
  it('summarises a running task execution and a running self-check', () => {
    const implement = primary('implement');
    const running = implement.tasks.find((task) => task.taskId === 'T-02')!;
    running.execution = {
      ...running.execution!,
      progress: {
        steps: 7,
        elapsedMs: 59_000,
        updatedAt: new Date(FIXED_DEMO_NOW - 1_000).toISOString(),
      },
    };
    expect(taskRunHint(running, FIXED_DEMO_NOW)).toBe('Agent 第 7 步 · 01:00');
    expect(
      taskRunHint(
        implement.tasks.find((task) => task.taskId === 'T-01')!,
        FIXED_DEMO_NOW,
      ),
    ).toBe('');

    const selfCheck = primary('self-check');
    const checking = selfCheck.tasks.find((task) => task.taskId === 'T-03')!;
    checking.selfCheck = {
      ...checking.selfCheck!,
      progress: {
        phase: 'review',
        round: 2,
        steps: 3,
        elapsedMs: 4_000,
        updatedAt: new Date(FIXED_DEMO_NOW - 1_000).toISOString(),
      },
    };
    expect(selfCheckTaskHint(checking, FIXED_DEMO_NOW)).toBe('第 2/3 轮 · 独立评审 · 第 3 步 · 00:05');
    expect(
      selfCheckTaskHint(
        selfCheck.tasks.find((task) => task.taskId === 'T-01')!,
        FIXED_DEMO_NOW,
      ),
    ).toBe('');
  });
});

describe('AgentRunProgress', () => {
  it('renders nothing while idle', () => {
    const { container } = render(<AgentRunProgress iteration={primary('clarify')} nowMs={FIXED_DEMO_NOW} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('renders a determinate bar with count, current task and elapsed time', () => {
    render(<AgentRunProgress iteration={primary('implement')} nowMs={FIXED_DEMO_NOW} />);
    expect(screen.getByTestId('run-progress')).toHaveAttribute('data-running-count', '1');
    const item = screen.getByTestId('run-progress-implement');
    expect(item).toHaveTextContent('需求实现');
    expect(item).toHaveTextContent('1/4');
    expect(item).toHaveTextContent('T-02 · 商品列表筛选与分页');
    expect(item).toHaveTextContent('40:00');
    const bar = screen.getByRole('progressbar', { name: '需求实现进度' });
    expect(bar).toHaveAttribute('aria-valuenow', '25');
    expect(bar).toHaveAttribute('aria-valuetext', '25%');
  });

  it('renders an indeterminate bar for a single Agent session', () => {
    render(<AgentRunProgress iteration={primary('design')} nowMs={FIXED_DEMO_NOW} />);
    const bar = screen.getByRole('progressbar', { name: 'API 实现进度' });
    expect(bar).not.toHaveAttribute('aria-valuenow');
    expect(bar).toHaveAttribute('aria-valuetext', '进行中');
    expect(screen.getByTestId('run-progress-api')).toHaveTextContent('16:00');
  });

  it('shows parallel lanes and step counts', () => {
    const iteration = primary('design');
    iteration.stages.design = {
      ...iteration.stages.design!,
      status: 'running',
      progress: { steps: 4, elapsedMs: 2_000, updatedAt: new Date(FIXED_DEMO_NOW).toISOString() },
    };
    render(<AgentRunProgress iteration={iteration} nowMs={FIXED_DEMO_NOW} />);
    expect(screen.getByTestId('run-progress')).toHaveAttribute('data-running-count', '2');
    expect(screen.getByTestId('run-progress-design')).toHaveTextContent('第 4 步');
    expect(screen.getByTestId('run-progress-api')).toBeInTheDocument();
    expect(screen.getByTestId('run-progress')).toHaveTextContent('2 个阶段并行');
  });
});
