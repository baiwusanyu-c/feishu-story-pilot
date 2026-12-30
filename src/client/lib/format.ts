import type {
  AcceptanceStatus,
  AgentKind,
  ApiMode,
  ApiSourceKind,
  ConnectorKind,
  FlowNodeKey,
  PlatformKind,
  SelfCheckStatus,
  SkillId,
  TaskApproval,
  TaskExecutionStatus,
} from '../types';

export type ChipTone = 'green' | 'amber' | 'red' | 'blue' | 'neutral' | 'brand' | 'outline';

export const AGENT_LABELS: Record<AgentKind, string> = {
  dsh: 'DSH',
  claude: 'Claude Code',
  codex: 'Codex',
};

export const PLATFORM_LABELS: Record<PlatformKind, string> = {
  yunxiao: '云效',
  github: 'GitHub',
  unsupported: '未支持的远端',
};

export const API_SOURCE_LABELS: Record<ApiSourceKind, string> = {
  apifox: 'Apifox MCP',
  yunxiao: '云效文件',
  'local-md': '本地 Markdown',
  'feishu-doc': '飞书云文档',
  infer: 'PRD + 项目代码推导',
};

export const API_SOURCE_HINTS: Record<ApiSourceKind, string> = {
  apifox: '选择连接器与项目 / 目录范围',
  yunxiao: '粘贴云效文件链接',
  'local-md': '选择一个或多个本地文件',
  'feishu-doc': '粘贴飞书云文档链接',
  infer: '无需额外资料，从 PRD 与代码推导',
};

export const API_MODE_LABELS: Record<ApiMode, string> = {
  mock: 'Mock',
  real: '真实接口',
};

export const CONNECTOR_LABELS: Record<ConnectorKind, string> = {
  feishuProject: '飞书项目',
  feishuDoc: '飞书云文档',
  apifox: 'Apifox MCP',
  yunxiao: '云效 Codeup',
  github: 'GitHub',
};

export const CONNECTOR_DESCRIPTIONS: Record<ConnectorKind, string> = {
  feishuProject: '读取“我参与的需求”，并同步开发联调任务。',
  feishuDoc: '读取 PRD 与飞书云文档。',
  apifox: '校验 API 访问令牌，供 Code Agent 通过 MCP 读取接口文档。',
  yunxiao: '校验代码库与合并请求权限，用于创建 MR。',
  github: '校验账号与仓库权限，用于创建 PR。',
};

export const CONNECTOR_ICONS: Record<ConnectorKind, string> = {
  feishuProject: 'message-square',
  feishuDoc: 'file-text',
  apifox: 'blocks',
  yunxiao: 'git-branch',
  github: 'github',
};

export const SKILL_NAMES: Record<SkillId, string> = {
  'story-clarify': '需求澄清任务拆分',
  'api-apifox': 'Apifox API 接口实现',
  'api-yunxiao': '云效文件 API 接口实现',
  'api-local-md': '本地 Markdown API 接口实现',
  'api-feishu-doc': '飞书云文档 API 接口实现',
  'api-infer': 'PRD + 项目代码推导 API',
};

export const SKILL_STAGE_LABELS: Record<SkillId, string> = {
  'story-clarify': '需求澄清',
  'api-apifox': 'API 实现',
  'api-yunxiao': 'API 实现',
  'api-local-md': 'API 实现',
  'api-feishu-doc': 'API 实现',
  'api-infer': 'API 实现',
};

export const SKILL_DEPENDENCIES: Record<SkillId, string[]> = {
  'story-clarify': ['飞书文档', '项目代码'],
  'api-apifox': ['Apifox MCP'],
  'api-yunxiao': ['云效'],
  'api-local-md': ['本地文件快照'],
  'api-feishu-doc': ['飞书云文档'],
  'api-infer': ['PRD', '项目代码'],
};

export const TASK_TYPE_LABELS: Record<string, string> = {
  page: '页面',
  api: 'API',
  logic: '业务逻辑',
  integration: '集成',
  engineering: '工程配置',
  test: '测试',
  docs: '文档',
};

export const NODE_LABEL: Record<FlowNodeKey, string> = {
  clarify: '需求澄清',
  design: '页面设计',
  api: 'API 实现',
  implement: '需求实现',
  accept: '实现验收',
  'self-check': '自检与合入',
  recovery: 'Mock 回收',
  submit: '完成提测',
};

export const APPROVAL_CHIP: Record<TaskApproval, { label: string; tone: ChipTone }> = {
  pending: { label: '待审批', tone: 'amber' },
  approved: { label: '已通过', tone: 'green' },
  rejected: { label: '已退回', tone: 'red' },
};

export const EXECUTION_CHIP: Record<TaskExecutionStatus, { label: string; tone: ChipTone }> = {
  not_started: { label: '未开始', tone: 'neutral' },
  queued: { label: '排队中', tone: 'neutral' },
  running: { label: '实现中', tone: 'blue' },
  implemented: { label: '已完成', tone: 'green' },
  blocked: { label: '阻塞', tone: 'amber' },
  failed: { label: '失败', tone: 'red' },
  interrupted: { label: '已中断', tone: 'amber' },
  reworking: { label: '返工中', tone: 'blue' },
};

export const ACCEPTANCE_CHIP: Record<AcceptanceStatus, { label: string; tone: ChipTone }> = {
  pending: { label: '待验收', tone: 'amber' },
  passed: { label: '已通过', tone: 'green' },
  rejected: { label: '返工中', tone: 'red' },
  reworking: { label: '返工中', tone: 'blue' },
};

export const SELF_CHECK_CHIP: Record<SelfCheckStatus, { label: string; tone: ChipTone }> = {
  not_started: { label: '未开始', tone: 'neutral' },
  running: { label: '自检中', tone: 'blue' },
  passed: { label: '已通过', tone: 'green' },
  failed: { label: '未通过', tone: 'red' },
  interrupted: { label: '已中断', tone: 'amber' },
};

export const CONNECTOR_STATUS_CHIP: Record<string, { label: string; tone: ChipTone }> = {
  unconfigured: { label: '未配置', tone: 'neutral' },
  connected: { label: '已连接', tone: 'green' },
  auth_failed: { label: '认证失效', tone: 'red' },
  permission_denied: { label: '权限不足', tone: 'red' },
  unreachable: { label: '网络不可达', tone: 'amber' },
  unknown: { label: '待验证', tone: 'amber' },
};

export function agentLabel(kind: AgentKind): string {
  return AGENT_LABELS[kind] ?? kind;
}

export function platformLabel(platform: PlatformKind): string {
  return PLATFORM_LABELS[platform] ?? platform;
}

export function apiSourceLabel(kind: ApiSourceKind): string {
  return API_SOURCE_LABELS[kind] ?? kind;
}

export function formatHours(hours: number | null | undefined): string {
  const value = Number(hours);
  if (!Number.isFinite(value) || value <= 0) return '0h';
  return `${Number.isInteger(value) ? value.toFixed(1) : value.toFixed(1)}h`;
}

export function formatDateTime(iso: string | null | undefined, tz?: string): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  try {
    const parts = new Intl.DateTimeFormat('zh-CN', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      ...(tz ? { timeZone: tz } : {}),
    }).formatToParts(date);
    const pick = (type: string): string => parts.find((p) => p.type === type)?.value ?? '';
    return `${pick('year')}-${pick('month')}-${pick('day')} ${pick('hour')}:${pick('minute')}`;
  } catch {
    return date.toISOString().slice(0, 16).replace('T', ' ');
  }
}

export function formatShortDate(iso: string | null | undefined, tz?: string): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  try {
    const parts = new Intl.DateTimeFormat('zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      ...(tz ? { timeZone: tz } : {}),
    }).formatToParts(date);
    const pick = (type: string): string => parts.find((p) => p.type === type)?.value ?? '';
    return `${pick('month')}-${pick('day')} ${pick('hour')}:${pick('minute')}`;
  } catch {
    return date.toISOString().slice(5, 16).replace('T', ' ');
  }
}

/** "刚刚 / 18 分钟前 / 2 小时前 / 3 天前". `now` is injectable for deterministic tests. */
export function relativeTime(iso: string | null | undefined, now: Date | number = Date.now()): string {
  if (!iso) return '—';
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return '—';
  const current = typeof now === 'number' ? now : now.getTime();
  const diff = Math.max(0, current - then);
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  return `${days} 天前`;
}

export function shortSha(value: string | null | undefined): string {
  const raw = String(value ?? '');
  return raw.length > 8 ? raw.slice(0, 8) : raw || '—';
}

export function shortPath(value: string | null | undefined, max = 42): string {
  const raw = String(value ?? '');
  if (raw.length <= max) return raw;
  return `…${raw.slice(raw.length - max + 1)}`;
}

/** Escape a string for safe insertion into an HTML attribute we build manually. */
export function truncate(value: string | null | undefined, max = 120): string {
  const raw = String(value ?? '');
  return raw.length > max ? `${raw.slice(0, max - 1)}…` : raw;
}

export function plural(count: number, unit: string): string {
  return `${count} ${unit}`;
}

/** The single pending count across every active iteration (for sidebar badge / to-do panel). */
export function countWaitingIterations(
  iterations: Array<{ status: string; stages?: Record<string, { status?: string } | undefined> }>,
): number {
  return iterations.filter(
    (iteration) =>
      iteration.status === 'active' &&
      Object.values(iteration.stages ?? {}).some((stage) => stage?.status === 'waiting'),
  ).length;
}

export function prettyJson(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

export function parseVerificationPoints(raw: string): string[] {
  return raw
    .split('\n')
    .map((line) => line.replace(/^\s*[-*\d.、)）]+\s*/, '').trim())
    .filter(Boolean);
}
