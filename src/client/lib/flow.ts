import type { FlowNodeKey, Iteration, NodeVisual, StageState, Task } from '../types';
import { FLOW_NODES } from './route';

export interface FlowNodeView {
  key: FlowNodeKey;
  step: string;
  label: string;
  visual: NodeVisual;
  meta: string;
}

export const NODE_STEPS: Record<FlowNodeKey, string> = {
  clarify: '1',
  design: '2A',
  api: '2B',
  implement: '3',
  accept: '4',
  'self-check': '5',
  recovery: '6',
  submit: '7',
};

export const NODE_LABELS: Record<FlowNodeKey, string> = {
  clarify: '需求澄清',
  design: '页面设计',
  api: 'API 实现',
  implement: '需求实现',
  accept: '实现验收',
  'self-check': '自检与合入',
  recovery: 'Mock 回收',
  submit: '完成提测',
};

/** Tagline prefix shown in the workbench header (matches the artboards). */
export const NODE_TAGLINES: Record<FlowNodeKey, string> = {
  clarify: '03 · 需求澄清',
  design: '04A · 页面设计',
  api: '04B · API 接口实现',
  implement: '05 · 需求实现',
  accept: '06 · 实现验收',
  'self-check': '07 · 自检与合入',
  recovery: '08 · Mock 回收（可选）',
  submit: '09 · 完成提测',
};

/** Status → visual translation shared by every node. */
export function visualOfStage(stage: StageState | undefined): NodeVisual {
  if (!stage) return 'future';
  switch (stage.status) {
    case 'passed':
      return 'done';
    case 'skipped':
      return 'skipped';
    case 'waiting':
      return 'waiting';
    case 'running':
      return 'running';
    case 'blocked':
    case 'failed':
    case 'interrupted':
      return 'blocked';
    default:
      return 'future';
  }
}

export function countDesignTasks(tasks: Task[]): number {
  return tasks.filter((task) => task.needsDesign).length;
}

export function pendingApprovalCount(tasks: Task[]): number {
  return tasks.filter((task) => task.approval === 'pending').length;
}

export function openQuestionCount(stage: StageState | undefined): number {
  return (stage?.questions ?? []).filter((question) => question.status === 'open').length;
}

function clarifyMeta(iteration: Iteration): string {
  const stage = iteration.stages.clarify;
  const visual = visualOfStage(stage);
  if (visual === 'done') return '已通过';
  if (visual === 'waiting') {
    const pending = pendingApprovalCount(iteration.tasks);
    return `${pending} 项待审批`;
  }
  if (visual === 'running') return '运行中';
  if (visual === 'blocked') return '已阻塞';
  if (visual === 'skipped') return '已跳过';
  return '未开始';
}

function designMeta(iteration: Iteration): string {
  const stage = iteration.stages.design;
  const visual = visualOfStage(stage);
  if (visual === 'done') return '已通过';
  if (visual === 'skipped') return '无需设计';
  if (visual === 'waiting') {
    const designs = stage?.designs ?? [];
    const pending = designs.filter((design) => !design.approved).length;
    return pending > 0 ? `${pending} 项待审批` : '等待你的标注';
  }
  if (visual === 'running') return '运行中';
  if (visual === 'blocked') return '已阻塞';
  return visualOfStage(iteration.stages.clarify) === 'done' ? '未开始' : '等待清单';
}

function apiMeta(iteration: Iteration): string {
  const stage = iteration.stages.api;
  const visual = visualOfStage(stage);
  if (visual === 'done') return '已通过';
  if (visual === 'skipped') return '已跳过';
  if (visual === 'waiting' || visual === 'blocked') {
    const open = openQuestionCount(stage);
    return open > 0 ? `${open} 个问题待补充` : '等待确认';
  }
  if (visual === 'running') return '运行中';
  return visualOfStage(iteration.stages.clarify) === 'done' ? '未开始' : '等待清单';
}

function implementMeta(iteration: Iteration): string {
  const stage = iteration.stages.implement;
  const visual = visualOfStage(stage);
  const total = iteration.tasks.length;
  const done = iteration.tasks.filter((task) => task.execution?.status === 'implemented').length;
  if (visual === 'done') return `${done}/${total}`;
  if (visual === 'running') return `运行中 · ${done}/${total}`;
  if (visual === 'blocked') return '已阻塞';
  if (visual === 'skipped') return '已跳过';
  const bothParallelDone =
    ['passed', 'skipped'].includes(iteration.stages.design?.status ?? 'not_started') &&
    ['passed', 'skipped'].includes(iteration.stages.api?.status ?? 'not_started');
  return bothParallelDone ? '等待启动' : '等待汇合';
}

function acceptMeta(iteration: Iteration): string {
  const stage = iteration.stages.accept;
  const visual = visualOfStage(stage);
  const total = iteration.tasks.length;
  const passed = iteration.tasks.filter((task) => task.acceptance?.status === 'passed').length;
  if (visual === 'done') return `${passed}/${total}`;
  if (visual === 'waiting' || visual === 'active') {
    const pending = total - passed;
    return pending > 0 ? `${pending} 待验收` : '待验收';
  }
  if (visual === 'running') return '返工中';
  if (visual === 'blocked') return '已阻塞';
  if (visual === 'skipped') return '已跳过';
  return '未开始';
}

function selfCheckMeta(iteration: Iteration): string {
  const stage = iteration.stages['self-check'];
  const visual = visualOfStage(stage);
  const total = iteration.tasks.length;
  const passed = iteration.tasks.filter((task) => task.selfCheck?.status === 'passed').length;
  const running = iteration.tasks.filter((task) => task.selfCheck?.status === 'running').length;
  if (visual === 'done') return `${passed}/${total}`;
  if (visual === 'running') return running > 0 ? `${running} 项自检中` : '运行中';
  if (visual === 'waiting') return passed === 0 ? '待触发' : `${passed}/${total}`;
  if (visual === 'blocked') return '已阻塞';
  if (visual === 'skipped') return '已跳过';
  return '未开始';
}

function recoveryMeta(iteration: Iteration): string {
  const stage = iteration.stages.recovery;
  const visual = visualOfStage(stage);
  if (visual === 'done') return '已通过';
  if (visual === 'skipped') return '已跳过';
  if (visual === 'running') return '重跑中';
  if (visual === 'blocked') return '已阻塞';
  if (visual === 'waiting') return '待处理 / 可跳过';
  return '待自检';
}

function submitMeta(iteration: Iteration): string {
  const stage = iteration.stages.submit;
  const visual = visualOfStage(stage);
  if (visual === 'done') return '已提测';
  if (visual === 'running') return '创建中';
  if (visual === 'blocked') return '提测失败';
  if (visual === 'waiting') return '待创建 MR';
  return '未开始';
}

const META_BUILDERS: Record<FlowNodeKey, (iteration: Iteration) => string> = {
  clarify: clarifyMeta,
  design: designMeta,
  api: apiMeta,
  implement: implementMeta,
  accept: acceptMeta,
  'self-check': selfCheckMeta,
  recovery: recoveryMeta,
  submit: submitMeta,
};

/** Derive every flow node's visual state from the iteration's persisted stage states. */
export function deriveFlow(iteration: Iteration): FlowNodeView[] {
  return FLOW_NODES.map((key) => ({
    key,
    step: NODE_STEPS[key],
    label: NODE_LABELS[key],
    visual: visualOfStage(iteration.stages[key]),
    meta: META_BUILDERS[key](iteration),
  }));
}

/**
 * The node that should be shown when the URL does not name one. Parallel stages both map to
 * their own node, so the persisted `stage` field is authoritative.
 */
export function resolveActiveNode(iteration: Iteration, requested?: FlowNodeKey | null): FlowNodeKey {
  if (requested) return requested;
  return iteration.stage;
}

/** A human-readable one-liner for "待我处理" lists. */
export interface PendingTodo {
  iterationId: string;
  projectId: string;
  node: FlowNodeKey;
  title: string;
  description: string;
  chip: string;
  chipTone: 'amber' | 'blue' | 'brand' | 'green' | 'red' | 'neutral';
  actionLabel: string;
}

export function pendingTodoOf(iteration: Iteration, projectTitle: string): PendingTodo | null {
  if (iteration.status !== 'active') return null;
  const stage = iteration.stage;
  const story = `#${iteration.workItemId}`;
  switch (stage) {
    case 'clarify': {
      const waiting = iteration.stages.clarify?.status === 'waiting';
      if (!waiting) return null;
      const pending = pendingApprovalCount(iteration.tasks);
      return {
        iterationId: iteration.id,
        projectId: iteration.projectId,
        node: 'clarify',
        title: `需求澄清待审批 · ${story}`,
        description: `${projectTitle} · ${iteration.title}`,
        chip: `${pending} 项待审批`,
        chipTone: 'amber',
        actionLabel: '去审批 →',
      };
    }
    case 'design': {
      if (iteration.stages.design?.status !== 'waiting') return null;
      const pending = (iteration.stages.design?.designs ?? []).filter((d) => !d.approved).length;
      return {
        iterationId: iteration.id,
        projectId: iteration.projectId,
        node: 'design',
        title: `页面设计待审批 · ${story}`,
        description: `${projectTitle} · ${pending} 个 Artideck 设计已就绪`,
        chip: '等待人工',
        chipTone: 'amber',
        actionLabel: '查看设计 →',
      };
    }
    case 'api': {
      if (iteration.stages.api?.status === 'waiting' || iteration.stages.api?.status === 'blocked') {
        const open = openQuestionCount(iteration.stages.api);
        return {
          iterationId: iteration.id,
          projectId: iteration.projectId,
          node: 'api',
          title: `API 实现需要补充 · ${story}`,
          description: `${projectTitle} · ${open} 个未决问题`,
          chip: `${open} 个问题`,
          chipTone: 'amber',
          actionLabel: '查看问题 →',
        };
      }
      return null;
    }
    case 'accept': {
      if (iteration.stages.accept?.status !== 'waiting') return null;
      const passed = iteration.tasks.filter((task) => task.acceptance?.status === 'passed').length;
      const pending = iteration.tasks.length - passed;
      return {
        iterationId: iteration.id,
        projectId: iteration.projectId,
        node: 'accept',
        title: `实现验收已就绪 · ${story}`,
        description: `${projectTitle} · ${pending} 个任务等待验收${iteration.validationBranch ? ` · ${iteration.validationBranch}` : ''}`,
        chip: `${pending} 个任务`,
        chipTone: 'blue',
        actionLabel: '去验收 →',
      };
    }
    case 'self-check': {
      if (iteration.stages['self-check']?.status !== 'waiting') return null;
      return {
        iterationId: iteration.id,
        projectId: iteration.projectId,
        node: 'self-check',
        title: `自检待触发 · ${story}`,
        description: `${projectTitle} · 验收已全部通过，配置任务级自检后手动开始`,
        chip: `${iteration.tasks.length} 个任务`,
        chipTone: 'brand',
        actionLabel: '去自检 →',
      };
    }
    case 'recovery': {
      if (iteration.stages.recovery?.gate !== 'waiting' && iteration.stages.recovery?.status !== 'passed') return null;
      return {
        iterationId: iteration.id,
        projectId: iteration.projectId,
        node: 'recovery',
        title: `Mock 回收待确认 · ${story}`,
        description: `${projectTitle} · ${iteration.stages.recovery?.summary ?? '可审批或跳过'}`,
        chip: '待处理',
        chipTone: 'brand',
        actionLabel: '查看差异 →',
      };
    }
    case 'submit': {
      if (iteration.stages.submit?.status === 'waiting' && !iteration.submit?.mr) {
        return {
          iterationId: iteration.id,
          projectId: iteration.projectId,
          node: 'submit',
          title: `待创建 MR / PR · ${story}`,
          description: `${projectTitle} · 所有门禁已通过`,
          chip: '待提测',
          chipTone: 'blue',
          actionLabel: '去提测 →',
        };
      }
      return null;
    }
    default:
      return null;
  }
}

/** True when every task passed acceptance (used for gating self-check entry). */
export function allTasksAccepted(iteration: Iteration): boolean {
  return iteration.tasks.length > 0 && iteration.tasks.every((task) => task.acceptance?.status === 'passed');
}

/** True when every task finished self-check and finished trellis-finish-work. */
export function allSelfChecksDone(iteration: Iteration): boolean {
  return (
    iteration.tasks.length > 0 &&
    iteration.tasks.every(
      (task) => task.selfCheck?.status === 'passed' && task.selfCheck?.finishWork?.status !== 'failed',
    )
  );
}
