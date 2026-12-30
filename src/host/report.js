/**
 * `story_pilot_report` intake + DSH tool definitions.
 *
 * Every phase session is prompted to call `story_pilot_report` before finishing (or to write
 * `.story-pilot/result.json` when the profile has no tools service). The tool handler stores the
 * structured report in a ReportStore keyed by session; the Runner reads it after the session goes
 * idle and ALWAYS cross-checks git/file reality before trusting a "completed" claim.
 */

function asString(value, max = 4000) {
  if (value === undefined || value === null) return '';
  return String(value).slice(0, max);
}

function asStringArray(value) {
  if (!Array.isArray(value)) return [];
  return value.filter((item) => typeof item === 'string' && item.trim()).map((item) => item.trim());
}

export class ReportStore {
  constructor() {
    this.bySession = new Map();
    this.history = [];
  }

  /** Validate and record one report. Throws with a user-readable message on bad input. */
  submit(args, context = {}) {
    if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('story_pilot_report 参数必须是对象');
    const statusRaw = asString(args.status).trim();
    if (!['completed', 'blocked', 'failed'].includes(statusRaw)) {
      throw new Error('story_pilot_report.status 只能是 completed / blocked / failed');
    }
    const sessionId = asString(args.session_id ?? args.sessionId ?? context.sessionId).trim() || null;
    const report = {
      sessionId,
      status: statusRaw,
      summary: asString(args.summary),
      artifacts: args.artifacts ?? null,
      data: args.data && typeof args.data === 'object' ? args.data : null,
      changedFiles: asStringArray(args.changedFiles ?? args.changed_files),
      evidence: asStringArray(args.evidence),
      openQuestions: Array.isArray(args.openQuestions ?? args.open_questions)
        ? (args.openQuestions ?? args.open_questions)
        : [],
      behaviorChanged: Boolean(args.behaviorChanged ?? args.behavior_changed),
      affectedTaskIds: asStringArray(args.affectedTaskIds ?? args.affected_task_ids),
      reason: args.reason === undefined || args.reason === null ? null : asString(args.reason),
      receivedAt: new Date().toISOString(),
    };
    if (sessionId) this.bySession.set(sessionId, report);
    this.history.push(report);
    if (this.history.length > 200) this.history.splice(0, this.history.length - 200);
    return report;
  }

  get(sessionId) {
    return this.bySession.get(String(sessionId ?? '')) ?? null;
  }

  take(sessionId) {
    const key = String(sessionId ?? '');
    const report = this.bySession.get(key) ?? null;
    this.bySession.delete(key);
    return report;
  }

  latest() {
    return this.history[this.history.length - 1] ?? null;
  }

  clearAll() {
    this.bySession.clear();
  }
}

/** Build the `story_pilot_report` ToolDefinition compatible with DSH's ctx.tools.register. */
export function buildStoryPilotReportTool({ reportStore } = {}) {
  const store = reportStore ?? new ReportStore();
  return {
    name: 'story_pilot_report',
    description:
      '需求领航员阶段会话专用：回传本阶段的结构化结论。完成后必须调用。status=completed 表示阶段产物已完成；blocked 表示需要用户补充；failed 表示无法完成。data 放阶段专属数据：澄清为 {tasks:[...]}，页面设计为 {designs:[...]}，API 实现为 {files:[...], endpoints:[...], questions:[...]}，任务实现为 {commits, changedFiles, verification}，自检评审为 {passed, findings}。',
    parameters: {
      type: 'object',
      properties: {
        status: {
          type: 'string',
          enum: ['completed', 'blocked', 'failed'],
          description: '本阶段结果：completed 完成；blocked 需要用户补充；failed 无法完成。',
        },
        summary: { type: 'string', description: '一句话总结本次执行结果（供运行记录与通知使用）。' },
        data: {
          type: 'object',
          description: '阶段专属结构化数据（tasks / designs / files+endpoints+questions / passed+findings 等）。',
        },
        artifacts: { type: 'object', description: '可选：产物摘要（链接、路径、版本）。' },
        changedFiles: { type: 'array', items: { type: 'string' }, description: '本次变更的文件（仓库相对路径）。' },
        evidence: { type: 'array', items: { type: 'string' }, description: '命令 / 检查 / 自测证据。' },
        openQuestions: {
          type: 'array',
          items: {
            type: 'object',
            properties: { id: { type: 'string' }, question: { type: 'string' }, context: { type: 'string' } },
          },
          description: '需要用户回答的事实性问题（仅在权威资料冲突或关键字段缺失时填写）。',
        },
        behaviorChanged: { type: 'boolean', description: '自检是否改变了用户可感知行为（需要回到验收复验）。' },
        affectedTaskIds: { type: 'array', items: { type: 'string' }, description: '受影响的本地任务 ID（T-01…）。' },
        session_id: { type: 'string', description: '可选：当前会话 ID；不填时由运行时补全。' },
      },
      required: ['status'],
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' },
          status: { type: 'string' },
          recorded_at: { type: 'string' },
        },
      },
      render(_args, value) {
        return [{ type: 'text', text: JSON.stringify(value) }];
      },
    },
    isConcurrencySafe() {
      return true;
    },
    async execute(args, exec) {
      const context = exec && typeof exec === 'object' ? exec : {};
      const report = store.submit(args ?? {}, { sessionId: context.sessionId ?? context.session_id });
      return { ok: true, status: report.status, recorded_at: report.receivedAt };
    },
  };
}

/** `story_pilot_status` — read-only lookup of iteration state for any agent session. */
export function buildStoryPilotStatusTool({ service } = {}) {
  return {
    name: 'story_pilot_status',
    description:
      '查询需求领航员的迭代状态（最近阶段、等待人工、阻塞原因、任务进度）。可传 iteration_id 或 work_item_id 查看单个迭代。',
    parameters: {
      type: 'object',
      properties: {
        iteration_id: { type: 'string', description: '可选：迭代 ID。' },
        work_item_id: { type: 'string', description: '可选：飞书需求 ID。' },
      },
    },
    output: {
      schema: { type: 'object', properties: { ok: { type: 'boolean' } } },
      render(_args, value) {
        return [{ type: 'text', text: JSON.stringify(value) }];
      },
    },
    isConcurrencySafe() {
      return true;
    },
    async execute(args = {}) {
      if (!service || typeof service.storyPilotStatus !== 'function')
        return { ok: false, error: 'StoryPilotService 不可用' };
      return service.storyPilotStatus(args ?? {});
    },
  };
}
