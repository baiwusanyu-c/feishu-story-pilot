/**
 * Built-in prompt templates and prompt assembly for feishu-story-pilot.
 *
 * Every builder is a pure function of its inputs: no timestamps, no random ids, no I/O.
 * Missing fields are tolerated and rendered as readable placeholders so a partially filled
 * iteration still produces a coherent prompt.
 */

const DEFAULT_MOCK_PREFIX = '/mock/';
const DEFAULT_REAL_PREFIX = '/api/';

/** One-line labels for the API document sources. */
export const API_SOURCE_LABELS = Object.freeze({
  apifox: 'Apifox MCP',
  yunxiao: '云效文件',
  'local-md': '本地 Markdown 快照',
  'feishu-doc': '飞书云文档',
  infer: 'PRD + 项目代码推导',
});

/** Skill id used for each API source (mirrors the built-in skill catalog). */
export const API_SOURCE_SKILL_IDS = Object.freeze({
  apifox: 'api-apifox',
  yunxiao: 'api-yunxiao',
  'local-md': 'api-local-md',
  'feishu-doc': 'api-feishu-doc',
  infer: 'api-infer',
});

/**
 * Built-in five-dimension self-check checklist. Project / global / task overrides replace this
 * text; the built-in is the final fallback of the resolution chain.
 */
export const BUILTIN_SELF_CHECK_PROMPT = [
  '检查需求边界与已批准任务范围，不实现任务之外的功能；',
  '逐条核对验证点是否都有可复现的证据（命令、输出、测试或截图）；',
  '检查组件、类型与 API 分层是否符合项目约定；',
  '不新增过度设计，不做与本任务无关的重构；',
  '必要时补充测试与文档；',
  '说明残留风险与未验证项。',
].join('\n');

/**
 * Structured report contract shared by every implementation / review session.
 * The tool is the primary channel; `.story-pilot/result.json` is the CLI fallback.
 */
export const REPORT_SCHEMA_DESCRIPTION = [
  '## 结构化报告（必须）',
  '',
  '每个会话结束前都必须提交结构化报告，不要只在对话里口头总结：',
  '',
  '1. 优先调用 `story_pilot_report` 工具提交；',
  '2. 如果当前会话没有该工具（例如纯 CLI Agent），把同样结构的 JSON 写入项目根目录的 `.story-pilot/result.json`（UTF-8，覆盖写入）。',
  '',
  'JSON 字段：',
  '',
  '- `status`：`completed` | `blocked` | `failed`。完成用 `completed`；缺少必要信息、无法继续或需要用户决策用 `blocked`；执行失败用 `failed`。',
  '- `summary`：中文摘要，说明做了什么、验证结果与影响面。',
  '- `artifacts`：本任务产出的产物（文档链接、设计稿、接口文档、生成的报告路径等）字符串数组。',
  '- `changedFiles`：本次修改的文件路径数组（相对项目根或 worktree 根）。',
  '- `evidence`：验证证据数组，逐条写明执行的命令与关键输出、测试结果或截图路径。',
  '- `openQuestions`：未决问题数组；没有则写 `[]`。',
  '- `behaviorChanged`：布尔值，是否改变了用户可见行为。',
  '- `affectedTaskIds`：受影响的任务 ID 数组（如 `["T-01"]`）；没有则写 `[]`。',
  '',
  '不要编造文件、命令或证据；失败/阻塞时如实填写 `status` 与 `summary`。',
].join('\n');

/* ------------------------------------------------------------------ helpers */

function asText(value, fallback = '') {
  if (value === null || value === undefined) return fallback;
  const s = String(value);
  return s.trim() ? s : fallback;
}

function clip(value, max = 8000) {
  const s = String(value ?? '');
  return s.length > max ? `${s.slice(0, max)}…（已截断）` : s;
}

function asStringArray(value) {
  if (Array.isArray(value)) {
    return value
      .map((item) => (item === null || item === undefined ? '' : String(item).trim()))
      .filter((item) => item.length > 0);
  }
  if (typeof value === 'string' && value.trim()) return [value.trim()];
  return [];
}

function iterationTitle(iteration) {
  return asText(iteration?.title ?? iteration?.storyKey, '未命名需求');
}

function configOf(iteration) {
  return iteration?.config && typeof iteration.config === 'object' ? iteration.config : {};
}

function apiSourceOf(iteration) {
  const source = asText(configOf(iteration).apiSource, 'infer');
  return API_SOURCE_LABELS[source] ? source : 'infer';
}

function apiModeOf(iteration) {
  return configOf(iteration).apiMode === 'real' ? 'real' : 'mock';
}

function mockPrefixOf(iteration) {
  return asText(configOf(iteration).mockPrefix, DEFAULT_MOCK_PREFIX);
}

function realPrefixOf(iteration) {
  return asText(configOf(iteration).realPrefix, DEFAULT_REAL_PREFIX);
}

function referenceFilesOf(iteration) {
  return asStringArray(configOf(iteration).referenceFiles);
}

function taskLabel(task) {
  return `${asText(task?.taskId, 'T-??')}「${asText(task?.title, '（未命名任务）')}」`;
}

function formatIterationHeader(iteration) {
  const lines = [];
  lines.push(`- 迭代 ID：${asText(iteration?.id, '（未提供）')}`);
  lines.push(`- 需求：${iterationTitle(iteration)}（工作项 ID：${asText(iteration?.workItemId, '（未提供）')}）`);
  lines.push(`- 需求链接：${asText(iteration?.url, '（未提供）')}`);
  lines.push(`- 开发分支：${asText(iteration?.developmentBranch, '（未提供）')}`);
  lines.push(`- 目标分支：${asText(iteration?.targetBranch, '（未提供）')}`);
  lines.push(`- 执行 Agent：${asText(iteration?.agent, '（未提供）')}`);
  return lines;
}

function formatPrd(iteration) {
  const prd = iteration?.prd && typeof iteration.prd === 'object' ? iteration.prd : {};
  const lines = [];
  lines.push(`- PRD 标题：${asText(prd.title, '（未提供）')}`);
  lines.push(`- PRD 链接：${asText(prd.url, '（未提供）')}`);
  lines.push(`- PRD 快照 sha256：${asText(prd.sha256, '（未提供）')}`);
  if (asText(prd.token)) lines.push(`- 文档 token：${asText(prd.token)}`);
  if (asText(prd.fetchedAt)) lines.push(`- 快照获取时间：${asText(prd.fetchedAt)}`);
  return lines;
}

function formatPrdContent(iteration, max = 12_000) {
  const content = iteration?.prd?.content;
  if (typeof content === 'string' && content.trim()) {
    return ['', '### PRD 正文快照', '', clip(content.trim(), max)].join('\n');
  }
  return [
    '',
    '### PRD 正文快照',
    '',
    '（快照未包含 PRD 正文；请基于已冻结的 PRD 信息与项目代码工作。信息不足时写入结构化报告的 `openQuestions`，不要臆造需求。）',
  ].join('\n');
}

function formatProject(project) {
  if (!project || typeof project !== 'object') return ['- 项目：未提供'];
  const lines = [];
  lines.push(`- 项目名称：${asText(project.title, '（未命名项目）')}`);
  lines.push(`- 项目路径：${asText(project.path, '（未提供）')}`);
  lines.push(`- 默认分支：${asText(project.defaultBranch, 'main')}`);
  if (asText(project.platform)) lines.push(`- 平台：${asText(project.platform)}`);
  if (asText(project.remoteUrl)) lines.push(`- 远端仓库：${asText(project.remoteUrl)}`);
  if (asText(project.trellisVersion)) lines.push(`- Trellis 版本：${asText(project.trellisVersion)}`);
  if (project.trellisOk === false) lines.push('- Trellis 检查：未通过（请先按项目约定初始化 Trellis）');
  const refs = asStringArray(project.defaults?.referenceFiles);
  if (refs.length) lines.push(`- 默认参考文件（只读）：${refs.join('、')}`);
  if (project.apifox?.projectId) {
    const projectLabel = project.apifox.projectName
      ? `${project.apifox.projectName}（#${project.apifox.projectId}）`
      : `#${project.apifox.projectId}`;
    lines.push(`- Apifox 项目：${projectLabel}`);
    if (asText(project.apifox.branch)) lines.push(`- Apifox 分支：${asText(project.apifox.branch)}`);
  }
  return lines;
}

function formatTaskBrief(task) {
  const lines = [];
  lines.push(`- ${taskLabel(task)}`);
  lines.push(`  - 目标：${asText(task?.goal, '（未提供）')}`);
  lines.push(`  - 类型：${asStringArray(task?.types).join('、') || '（未提供）'}`);
  lines.push(`  - 范围：${asText(task?.scope, '（未提供）')}`);
  lines.push(`  - 非目标：${asText(task?.nonGoals, '（未提供）')}`);
  lines.push(`  - 说明：${asText(task?.description, '（未提供）')}`);
  lines.push(`  - 预估工时：${task?.estimateHours ?? '（未提供）'} 小时`);
  lines.push(`  - 需要设计：${task?.needsDesign ? '是' : '否'}`);
  const vps = asStringArray(task?.verificationPoints);
  lines.push(`  - 验证点：${vps.length ? vps.map((point) => `「${point}」`).join('；') : '（未提供）'}`);
  lines.push(`  - 依赖：${asStringArray(task?.dependencies).join('、') || '无'}`);
  return lines;
}

function formatTasks(iteration, { filter = null } = {}) {
  const all = Array.isArray(iteration?.tasks) ? iteration.tasks : [];
  const tasks = typeof filter === 'function' ? all.filter(filter) : all;
  if (!tasks.length) return [];
  const lines = [];
  for (const task of tasks) lines.push(...formatTaskBrief(task));
  return lines;
}

function formatSkillRefs(iteration) {
  const refs = Array.isArray(configOf(iteration).skills) ? configOf(iteration).skills : [];
  if (!refs.length) return [];
  return refs.map((ref) => {
    const source = ref?.source === 'upload' ? '上传覆盖' : '内置';
    return `- ${asText(ref?.skillId, '未知技能')} v${asText(ref?.version, '?')}（${source}，sha256 ${asText(ref?.sha256, '—')}）`;
  });
}

function formatTaskVerificationPoints(task) {
  const points = asStringArray(task?.verificationPoints);
  if (!points.length) return ['（任务未提供验证点；至少运行相关类型检查/测试并给出证据。）'];
  return points.map((point, index) => `${index + 1}. ${point}`);
}

function taskWorktree(task) {
  return asText(task?.execution?.worktree);
}

function taskBranch(task) {
  return asText(task?.execution?.branch);
}

function formatDesign(design) {
  if (!design || typeof design !== 'object') {
    return [
      '（本任务没有设计产物；按 PRD、任务说明与项目约定实现。若任务标记 needsDesign=true，请不要臆造设计，以 blocked 报告并说明缺少设计。）',
    ];
  }
  const lines = [];
  lines.push(`- 设计任务：${taskLabel({ taskId: design.taskId, title: design.title })}`);
  lines.push(`- 设计版本：v${design.version ?? '?'}`);
  lines.push(`- 设计文档链接：${asText(design.link, '（未提供）')}`);
  lines.push(`- 设计摘要：${asText(design.summary, '（未提供）')}`);
  const files = Array.isArray(design.files) ? design.files : [];
  if (files.length) {
    lines.push('- 设计产物文件：');
    for (const file of files) {
      const filePath = asText(file?.path, '（未知路径）');
      const summary = asText(file?.summary);
      lines.push(`  - \`${filePath}\`${file?.change ? `（${file.change}）` : ''}${summary ? `：${summary}` : ''}`);
    }
  } else {
    lines.push('- 设计产物文件：（未提供）');
  }
  return lines;
}

function formatApiFiles(apiFiles) {
  const list = Array.isArray(apiFiles) ? apiFiles : [];
  if (!list.length) {
    return [
      '（本次未提供 API 层文件；按 PRD、任务描述与现有代码实现，页面/业务代码必须通过统一 API 层调用，不要硬编码请求路径。）',
    ];
  }
  const lines = [];
  for (const entry of list) {
    if (typeof entry === 'string') {
      lines.push(`- \`${entry}\``);
      continue;
    }
    if (!entry || typeof entry !== 'object') continue;
    const filePath = asText(entry.path, '（未知路径）');
    const change = asText(entry.change);
    const summary = asText(entry.summary);
    lines.push(`- \`${filePath}\`${change ? `（${change}）` : ''}${summary ? `：${summary}` : ''}`);
    if (typeof entry.content === 'string' && entry.content.trim()) {
      lines.push('', `  文件内容（\`${filePath}\`）：`, '', '```', clip(entry.content, 4_000), '```');
    }
  }
  return lines;
}

function formatAnswers(answers) {
  const list = Array.isArray(answers) ? answers : [];
  if (!list.length) return [];
  return list.map((item) => {
    if (item && typeof item === 'object') {
      const id = asText(item.id ?? item.questionId, 'Q-??');
      const question = asText(item.question);
      const answer = asText(item.answer, '（未回答）');
      return `- ${id}${question ? ` ${question}` : ''} → ${answer}`;
    }
    return `- ${asText(item)}`;
  });
}

function formatFeedback(feedback, empty = '（无）') {
  const text = asText(feedback);
  return text || empty;
}

/* ------------------------------------------------------------------ clarify */

/**
 * Architect-perspective task breakdown prompt. The clarify session only reads and returns
 * `{tasks:[...]}`; it must never modify code.
 */
export function buildClarifyPrompt({ iteration, project, rework = null } = {}) {
  const rejectedTasks = Array.isArray(rework?.rejected) ? rework.rejected : [];
  const lockedTasks = Array.isArray(rework?.locked) ? rework.locked : [];
  const lines = [];
  lines.push('# 需求澄清 · 任务拆分（架构师视角）');
  lines.push('');
  lines.push(
    '你是资深架构师。请先澄清需求边界、风险与依赖，再把这条需求拆成可独立实现、可独立验收、可独立自检的开发任务。',
  );
  lines.push('**本阶段只做需求澄清与任务拆分，不写代码、不修改仓库中的任何文件。**');
  lines.push('');
  lines.push('## 迭代信息');
  lines.push(...formatIterationHeader(iteration));
  const skillLines = formatSkillRefs(iteration);
  if (skillLines.length) {
    lines.push('', '## 冻结的技能版本', ...skillLines);
  }
  lines.push('', '## PRD 快照', ...formatPrd(iteration));
  lines.push(formatPrdContent(iteration));
  lines.push('', '## 项目信息', ...formatProject(project));
  lines.push('');
  lines.push('## 拆分要求');
  lines.push('');
  lines.push('1. 先厘清范围、边界、依赖与风险，再拆分任务；不要按文件或技术层机械切分。');
  lines.push('2. 每个任务必须能独立实现、独立验收、独立自检，粒度适中（通常 3–8 个任务，单个任务约 2–8 小时）。');
  lines.push('3. `taskId` 按顺序使用 `T-01`、`T-02`…（两位数编号），不要跳号或重复。');
  lines.push('4. 每个任务必须包含以下字段：');
  lines.push('   - `taskId`：`T-01` 形式的任务编号；');
  lines.push('   - `title`：简洁的任务标题；');
  lines.push('   - `goal`：任务目标（要交付什么）；');
  lines.push('   - `types`：任务类型数组，如 `["page","logic","api","integration","engineering"]`；');
  lines.push('   - `scope`：本次包含的范围；');
  lines.push('   - `nonGoals`：明确不做的内容，防止范围蔓延；');
  lines.push('   - `description`：给实现者的任务说明（约束、依赖、注意点）；');
  lines.push(
    '   - `verificationPoints`：验证点数组，**至少 1 条**，必须可执行、可验证（写明验证的行为与预期结果，不要写“功能正常”这类空话）；',
  );
  lines.push('   - `estimateHours`：预估工时（小时），必须 **> 0**；');
  lines.push(
    '   - `needsDesign`：是否需要 Artideck 设计；涉及 UI/交互/视觉/信息架构的任务为 `true`，纯逻辑/接口/配置任务可为 `false`；',
  );
  lines.push('   - `basePrompt`：给实现者的任务级补充要求（角色、边界、验收口径）；');
  lines.push('   - `dependencies`：依赖的 `taskId` 数组；只能引用本次拆分中出现的 `taskId`，无依赖写 `[]`。');
  lines.push('5. 任务之间不要重复；依赖关系必须无环，并且按 `taskId` 顺序可执行。');
  lines.push(
    '6. 若需求存在关键歧义或缺失信息，不要臆造：在任务中写明假设，并在结构化报告的 `openQuestions` 中列出待用户确认的问题。',
  );
  lines.push('7. 所有任务都需要用户批准后才会进入设计与实现；不要修改任何代码或文档，不要提交 Git。');
  lines.push('');
  if (rejectedTasks.length || lockedTasks.length) {
    lines.push('## 返工说明（上一轮任务未通过）');
    lines.push('');
    if (rejectedTasks.length) {
      lines.push('以下任务被用户驳回，必须按驳回反馈修改后重新提交：');
      for (const task of rejectedTasks) {
        lines.push(
          `- ${taskLabel(task)}：驳回反馈——${asText(task?.rejectionFeedback ?? task?.feedback, '（未填写反馈）')}`,
        );
      }
      lines.push('');
      lines.push('- 可以调整被驳回任务的拆分、范围、验证点或 basePrompt；不要无故重写其它已通过的任务。');
    }
    if (lockedTasks.length) {
      lines.push('以下任务已获批准并锁定（locked）：除非用户明确解锁，不要修改它们的 taskId、范围、验证点或依赖关系：');
      for (const task of lockedTasks) lines.push(`- ${taskLabel(task)}（taskId ${asText(task?.taskId, '?')}）`);
      lines.push('');
    }
    lines.push(
      '- 本次是返工拆分：仍然输出完整的 `{ "tasks": [...] }`（包含所有任务，保持已批准任务的 taskId 稳定），不要只输出变更部分。',
    );
    lines.push('- 仍然不要修改任何代码或文档。');
    lines.push('');
  }
  lines.push('## 输出');
  lines.push('');
  lines.push('只输出结构化 JSON，形状如下：');
  lines.push('');
  lines.push('```json');
  lines.push('{');
  lines.push('  "tasks": [');
  lines.push('    {');
  lines.push('      "taskId": "T-01",');
  lines.push('      "title": "……",');
  lines.push('      "goal": "……",');
  lines.push('      "types": ["page", "logic"],');
  lines.push('      "scope": "……",');
  lines.push('      "nonGoals": "……",');
  lines.push('      "description": "……",');
  lines.push('      "verificationPoints": ["……"],');
  lines.push('      "estimateHours": 4,');
  lines.push('      "needsDesign": true,');
  lines.push('      "basePrompt": "……",');
  lines.push('      "dependencies": []');
  lines.push('    }');
  lines.push('  ]');
  lines.push('}');
  lines.push('```');
  lines.push('');
  lines.push(
    '请把 `{ "tasks": [...] }` 作为本次结构化报告的返回内容（`tasks` 数组即任务拆分结果）。不要输出代码或额外说明。',
  );
  return lines.join('\n');
}

/* ------------------------------------------------------------------ design */

/**
 * Artideck design session prompt. Rework annotation content lives in the Artideck project and is
 * deliberately never parsed here: the agent is told to read the latest project itself.
 */
export function buildDesignPrompt({ iteration, project, feedback = '', mode = 'initial', tasks = null } = {}) {
  const feedbackText = asText(feedback);
  const isRework = mode !== 'initial' || feedbackText.length > 0;
  const taskList = Array.isArray(tasks) ? tasks : Array.isArray(iteration?.tasks) ? iteration.tasks : [];
  const designTasks = taskList.filter((task) => task?.needsDesign === true);
  const lines = [];
  lines.push('# 设计阶段 · Artideck 设计产物');
  lines.push('');
  lines.push(
    '你是负责界面与交互设计的工程师。本阶段只产出设计文档与说明，**不实现业务代码、不修改项目源码、不提交 Git**。',
  );
  lines.push('');
  lines.push('## 迭代信息');
  lines.push(...formatIterationHeader(iteration));
  lines.push('', '## PRD 快照', ...formatPrd(iteration));
  if (iteration?.prd?.content) lines.push(formatPrdContent(iteration, 8_000));
  lines.push('', '## 项目信息', ...formatProject(project));
  lines.push('');
  lines.push('## 需要设计的任务');
  if (designTasks.length) {
    lines.push(...formatTasks({ tasks: designTasks }));
  } else {
    lines.push('（当前没有 `needsDesign=true` 的任务；无需产出新的设计，返回空的 `designs` 数组即可。）');
  }
  lines.push('');
  lines.push('## 工作方式');
  lines.push('');
  lines.push(
    '1. 使用 Artideck 技能（`adeck:brainstorming` / `adeck:artifacts`）为每个需要设计的任务产出或更新设计文档；设计文档必须保存在 Artideck 工程中并给出可访问链接。',
  );
  lines.push(
    '2. 设计文档至少覆盖：页面结构与信息架构、关键状态（加载 / 空态 / 错误 / 禁用 / 权限）、交互流程、组件拆分与复用、类型与数据契约、验收与自检要点、与现有设计系统/组件的差异说明。',
  );
  lines.push('3. 遵循项目现有设计语言、组件与 design token，不要另起一套视觉风格。');
  lines.push('4. 每个任务的设计版本从 1 开始递增；同一任务再次修改时 `version` 递增，`link` 指向最新设计文档。');
  lines.push('5. 不要修改项目代码、不要写实现或测试代码；只产出设计文档与说明。');
  lines.push('6. 设计完成后由用户 approve；未批准前不要假设设计已通过。');
  lines.push('');
  if (isRework) {
    lines.push('## 返工说明（重要）');
    lines.push('');
    lines.push(`- 当前模式：返工（\`${asText(mode, 'rework')}\`）。`);
    lines.push('- 用户已在 Artideck 完成标注，请读取最新工程并修改。');
    lines.push(
      '- 标注与评论内容以 Artideck 最新工程为准；插件不解析标注，请不要等待额外的标注文本，直接打开最新 Artideck 工程读取。',
    );
    lines.push(`- 用户/运营补充说明：${formatFeedback(feedbackText)}`);
    lines.push('- 只处理标注涉及的修改，保持已确认的设计不倒退；完成后递增版本并更新链接。');
    lines.push('');
  }
  lines.push('## 输出');
  lines.push('');
  lines.push('返回结构化 JSON：');
  lines.push('');
  lines.push('```json');
  lines.push('{');
  lines.push('  "designs": [');
  lines.push('    {');
  lines.push('      "taskId": "T-01",');
  lines.push('      "version": 1,');
  lines.push('      "link": "https://artideck.example/…",');
  lines.push('      "summary": "……",');
  lines.push('      "files": [{ "path": "design/page.md", "change": "added", "summary": "……" }]');
  lines.push('    }');
  lines.push('  ]');
  lines.push('}');
  lines.push('```');
  lines.push('');
  lines.push('- 每个需要设计的任务都必须有一条设计产物；`files` 列出本次 Artideck 工程中变更的文档/资源文件。');
  lines.push('- 把 `{ "designs": [...] }` 作为结构化报告的结果返回；`artifacts` 中同时列出设计文档链接。');
  return lines.join('\n');
}

/* ------------------------------------------------------------------ api */

function buildApiSourceLines(iteration) {
  const cfg = configOf(iteration);
  const source = apiSourceOf(iteration);
  const label = API_SOURCE_LABELS[source];
  const lines = [];
  lines.push(`- API 来源：${asText(label)}（\`${source}\`）`);
  if (asText(cfg.apiLocation)) lines.push(`- API 位置：${asText(cfg.apiLocation)}`);
  if (asText(cfg.apiLink)) lines.push(`- API 链接：${asText(cfg.apiLink)}`);
  if (source === 'apifox') {
    if (asText(cfg.apifoxProjectName) || asText(cfg.apifoxProjectId)) {
      const projectLabel = asText(cfg.apifoxProjectName)
        ? `${asText(cfg.apifoxProjectName)}（#${asText(cfg.apifoxProjectId, '—')}）`
        : `#${asText(cfg.apifoxProjectId)}`;
      lines.push(`- Apifox 项目（项目级配置）：${projectLabel}`);
    }
    if (asText(cfg.apifoxBranch)) lines.push(`- Apifox 分支：${asText(cfg.apifoxBranch)}`);
  }
  return { source, label, lines };
}

function apiSourceGuidance(source) {
  switch (source) {
    case 'apifox':
      return [
        '通过 Apifox MCP 读取接口定义（接口列表、请求/响应 schema、示例与字段说明）；以 MCP 返回为准，不要凭记忆编造路径、参数或字段。',
        '如 Apifox MCP 不可用或返回不完整，写入 `questions`，不要猜测。',
      ];
    case 'yunxiao':
      return [
        '从云效文件（API 文档/接口定义）读取真实接口信息；以文档内容为准，不要凭记忆编造路径、参数或字段。',
        '如云效文件缺失或内容冲突，写入 `questions`。',
      ];
    case 'local-md':
      return [
        '从本地 Markdown 快照（API 文档）读取真实接口信息；快照是只读输入，不要修改它们。',
        '以快照内容为准，不要凭记忆补全字段；快照未覆盖的内容写入 `questions`。',
      ];
    case 'feishu-doc':
      return [
        '从飞书云文档读取真实接口信息（接口列表、参数、响应结构）；以文档内容为准，不要凭记忆编造。',
        '如文档无法读取或内容冲突，写入 `questions`。',
      ];
    default:
      return [
        '没有现成的接口文档：从 PRD 与项目代码推导接口（路由、方法、参数、响应、类型），并优先复用项目已有的 API 层约定与类型。',
        '**每一条推导出的接口、字段或类型都必须在 `endpoints` / `files` 的说明中显式标记「推导」**；无法确认或有冲突的内容写入 `questions`。',
      ];
  }
}

function buildPrefixLines(iteration) {
  const mode = apiModeOf(iteration);
  const mockPrefix = mockPrefixOf(iteration);
  const realPrefix = realPrefixOf(iteration);
  const lines = [];
  lines.push(`- 当前 API 模式：${mode === 'mock' ? 'Mock（mock）' : 'Real（real）'}`);
  if (mode === 'mock') {
    lines.push(
      `- Mock 前缀：\`${mockPrefix}\`。新增 mock 接口必须落在该前缀下，并使用 \`@chapanda/mock-service\` 约定组织 mock 文件与路由（按项目现有 mock 服务约定放置与注册，返回结构与真实接口保持一致）；不要另起前缀。`,
    );
  } else {
    lines.push(
      `- Real 前缀：\`${realPrefix}\`。所有真实接口请求路径必须落在该前缀下；不要在该模式下产出 \`/mock/\` 接口或把 mock 路径写入业务代码。`,
    );
  }
  lines.push(`- 另一模式前缀：Mock \`${mockPrefix}\` / Real \`${realPrefix}\`（供对照，不要混用）。`);
  return lines;
}

/**
 * API implementation prompt. Produces API-layer files + endpoint list + only genuinely blocking
 * questions. Answers/feedback drive reruns.
 */
export function buildApiPrompt({ iteration, project, feedback = '', answers = [], rerun = false } = {}) {
  const { source, label, lines: sourceLines } = buildApiSourceLines(iteration);
  const feedbackText = asText(feedback);
  const answerLines = formatAnswers(answers);
  const mode = apiModeOf(iteration);
  const lines = [];
  lines.push(`# API 阶段 · 接口实现（${label}）`);
  lines.push('');
  lines.push(
    '你是 API 层实现工程师。本阶段只产出 API 契约与 API 层文件（接口类型、请求函数、路径常量、mock 或真实接口封装），**不实现页面和业务组件**。',
  );
  lines.push('');
  if (rerun) {
    lines.push(
      '> 本次是基于最新答复/反馈的重新执行（rerun）：请重新读取 API 来源，修正上一轮结果；不要推翻已确认且未受影响的部分。',
    );
    lines.push('');
  }
  lines.push('## 迭代信息');
  lines.push(...formatIterationHeader(iteration));
  lines.push('', '## PRD 快照', ...formatPrd(iteration));
  if (iteration?.prd?.content) lines.push(formatPrdContent(iteration, 8_000));
  lines.push('', '## 项目信息', ...formatProject(project));
  lines.push('', '## API 来源与模式');
  lines.push(...sourceLines);
  lines.push(...buildPrefixLines(iteration));
  if (asText(configOf(iteration).apiSourceLabel) && configOf(iteration).apiSourceLabel !== label) {
    lines.push(`- 来源显示名：${asText(configOf(iteration).apiSourceLabel)}`);
  }
  const refs = referenceFilesOf(iteration);
  lines.push('', '## 参考文件（只读）');
  if (refs.length) {
    for (const ref of refs) lines.push(`- \`${ref}\`（只读参考，不要修改）`);
  } else {
    lines.push('- （未配置参考文件）');
  }
  const apiTasks = (Array.isArray(iteration?.tasks) ? iteration.tasks : []).filter(
    (task) => task && (task.types ?? []).map((t) => String(t).toLowerCase()).includes('api'),
  );
  lines.push('', '## 相关任务');
  if (apiTasks.length) {
    lines.push(...formatTasks({ tasks: apiTasks }));
  } else {
    const allTasks = formatTasks(iteration);
    lines.push(...(allTasks.length ? allTasks : ['（迭代尚无任务拆分结果；按 PRD 与项目代码确定 API 范围。）']));
  }
  lines.push('', '## 来源读取要求');
  for (const guidance of apiSourceGuidance(source)) lines.push(`- ${guidance}`);
  lines.push('');
  lines.push('## 实现要求');
  lines.push('');
  lines.push(
    '1. 只产出 API 层文件（类型、请求函数、路径常量、mock/真实接口封装）；不要实现页面、业务组件或与本阶段无关的重构。',
  );
  lines.push('2. 遵循项目现有目录结构、请求封装、类型规范与命名约定；优先扩展已有 API 文件而不是另起一套。');
  lines.push(
    '3. `files` 中每个文件必须给出变更后的**完整内容**（`content`）与变更类型（`added` / `modified` / `deleted`），以及一句话 `summary`。',
  );
  lines.push(
    '4. `endpoints` 列出本次涉及的接口（至少 method、path、summary；路径必须带当前模式前缀）；`infer` 来源的每条结果必须标记「推导」。',
  );
  lines.push(
    '5. `questions` 只用于真实的冲突或缺失事实（例如文档与代码矛盾、缺少关键字段定义）；不要询问可以从文档或代码中直接得到的信息，不要重复询问已回答的问题；没有问题时写 `[]`。',
  );
  lines.push('6. 不要修改参考文件；不要提交 Git；不要 push、不要创建 MR/PR。');
  lines.push('7. 完成后按结构化报告要求返回结果（`files` 与 `changedFiles` 保持一致）。');
  lines.push('');
  if (answerLines.length) {
    lines.push('## 已确认的答复（必须遵守，不要再次提问）');
    lines.push(...answerLines);
    lines.push('');
  }
  if (feedbackText) {
    lines.push('## 上一轮反馈（必须处理）');
    lines.push('');
    lines.push(formatFeedback(feedbackText));
    lines.push('');
  }
  lines.push('## 输出');
  lines.push('');
  lines.push('返回结构化 JSON：');
  lines.push('');
  lines.push('```json');
  lines.push('{');
  lines.push('  "files": [');
  lines.push('    { "path": "src/api/foo.ts", "change": "added", "summary": "……", "content": "……" }');
  lines.push('  ],');
  lines.push('  "endpoints": [');
  lines.push(
    `    { "method": "GET", "path": "${mode === 'mock' ? mockPrefixOf(iteration) : realPrefixOf(iteration)}foo", "summary": "……", "source": "${source}" }`,
  );
  lines.push('  ],');
  lines.push('  "questions": [');
  lines.push('    { "id": "Q-01", "question": "……" }');
  lines.push('  ]');
  lines.push('}');
  lines.push('```');
  lines.push('');
  lines.push(
    '- 把 `{ "files": [...], "endpoints": [...], "questions": [...] }` 作为结构化报告的结果返回；`status` 正常为 `completed`。',
  );
  return lines.join('\n');
}

/* ------------------------------------------------------------------ task implementation */

/**
 * Final implementation prompt for a single task: role + boundary + task.basePrompt + frozen
 * PRD/design/API context + worktree identity + trellis-start + report schema.
 */
export function buildTaskPrompt({ iteration, task, design = null, apiFiles = [], feedback = '', project = null } = {}) {
  const feedbackText = asText(feedback);
  const mode = apiModeOf(iteration);
  const lines = [];
  lines.push(`# 任务实现 · ${taskLabel(task)}`);
  lines.push('');
  lines.push(
    '你是负责单个任务的实现工程师。请严格按本任务的范围与验证点交付，**只实现本任务**，不要顺手实现其他任务或做无关重构。',
  );
  lines.push('');
  lines.push('## 单任务边界');
  lines.push(`- 本次只实现：${taskLabel(task)}`);
  lines.push(`- 任务目标：${asText(task?.goal, '（未提供）')}`);
  lines.push(`- 任务类型：${asStringArray(task?.types).join('、') || '（未提供）'}`);
  lines.push(`- 范围（scope）：${asText(task?.scope, '（未提供）')}`);
  lines.push(`- 非目标（nonGoals）：${asText(task?.nonGoals, '（未提供）')}`);
  lines.push(`- 任务说明：${asText(task?.description, '（未提供）')}`);
  lines.push(`- 依赖：${asStringArray(task?.dependencies).join('、') || '无'}`);
  lines.push(`- 任务基础要求（basePrompt）：${asText(task?.basePrompt, '（未提供）')}`);
  lines.push('- 不要修改其他任务的 worktree/分支，不要修改项目主检出。');
  lines.push('');
  lines.push('## 需求与 PRD');
  lines.push(...formatIterationHeader(iteration));
  lines.push(...formatPrd(iteration));
  if (iteration?.prd?.content) lines.push(formatPrdContent(iteration, 8_000));
  lines.push('', ...formatProject(project));
  lines.push('');
  lines.push('## 设计产物');
  lines.push(...formatDesign(design));
  lines.push('');
  lines.push('## API 契约与文件');
  lines.push(
    `- 当前 API 模式：${mode === 'mock' ? 'Mock' : 'Real'}（Mock 前缀 \`${mockPrefixOf(iteration)}\` / Real 前缀 \`${realPrefixOf(iteration)}\`）`,
  );
  lines.push('- 页面与业务代码必须通过统一 API 层调用，不要在页面里硬编码请求路径。');
  if (Array.isArray(apiFiles) && apiFiles.length) {
    lines.push(...formatApiFiles(apiFiles));
  } else {
    lines.push(...formatApiFiles([]));
  }
  lines.push('');
  const refs = referenceFilesOf(iteration);
  lines.push('## 参考文件（只读）');
  if (refs.length) {
    for (const ref of refs) lines.push(`- \`${ref}\`（只读参考，不要修改）`);
  } else {
    lines.push('- （未配置参考文件）');
  }
  lines.push('');
  lines.push('## 工作区与分支');
  lines.push(
    `- 任务 worktree：\`${taskWorktree(task) || '（未提供；请在 Runner 创建的任务 worktree 中工作，不要直接改项目主检出）'}\``,
  );
  lines.push(`- 任务分支：\`${taskBranch(task) || '（未提供；请使用 Runner 分配的任务分支）'}\``);
  lines.push(`- 基础开发分支：\`${asText(iteration?.developmentBranch, '（未提供）')}\``);
  lines.push(`- 目标分支：\`${asText(iteration?.targetBranch, '（未提供）')}\``);
  lines.push('- 所有读写仅限任务 worktree；不要切到其他分支/其他 worktree，不要修改项目主检出。');
  lines.push('');
  lines.push('## Trellis 流程要求（trellis-start）');
  lines.push('');
  lines.push(
    '- 开始实现前，先在任务 worktree 中运行 `trellis-start`（或当前 Trellis 版本等价的启动流程），读取 `.trellis/spec/**`、任务文档与项目约定。',
  );
  lines.push(
    '- 不要跳过 Trellis 流程；若项目未初始化 Trellis 或 `trellis-start` 无法执行，请在结构化报告中使用 `blocked` 并说明原因。',
  );
  lines.push('');
  lines.push('## 验证点（必须逐条给出证据）');
  lines.push(...formatTaskVerificationPoints(task));
  lines.push('');
  lines.push('## 实现约束');
  lines.push('');
  lines.push('1. 只改动本任务需要的文件；不要越界实现其他任务，不要删除无关代码。');
  lines.push('2. 遵循项目约定与 Trellis 规范；保持类型正确，必要时补充测试与文档。');
  lines.push('3. 完成后运行与验证点相关的类型检查/测试/构建，并把命令与关键输出写入 `evidence`。');
  lines.push('4. 不要 push、不要创建 MR/PR；不要修改其他分支或 worktree。');
  lines.push('5. 如缺少必要信息或无法完成，使用 `blocked` / `failed` 并说明原因，不要编造证据。');
  lines.push('');
  if (feedbackText) {
    lines.push('## 返工反馈（上一轮未通过，必须处理）');
    lines.push('');
    lines.push(feedbackText);
    lines.push('');
    lines.push('- 仅针对反馈指出的问题修复，不要扩大范围；修复后重新验证并更新结构化报告。');
    lines.push('');
  }
  lines.push(REPORT_SCHEMA_DESCRIPTION);
  return lines.join('\n');
}

/* ------------------------------------------------------------------ self-check */

/**
 * Independent review prompt: read-only, evaluates the self-check checklist and returns
 * `{passed, findings, summary}`. Never asks the reviewer to edit files.
 */
export function buildSelfCheckReviewPrompt({ iteration, task, prompt, round, maxRounds } = {}) {
  const checklist = asText(prompt, BUILTIN_SELF_CHECK_PROMPT);
  const lines = [];
  lines.push('# 任务自检 · 独立评审（只评不改）');
  lines.push('');
  lines.push(
    '你是独立的自检评审员。**只评不改**：不得修改、新建或删除任何文件，不得提交 Git，不得 push，不得切换分支。',
  );
  lines.push('你只读取任务 worktree 中的改动、相关文件与验证证据，逐项核对自检清单，并给出可复核的评审结论。');
  lines.push('');
  lines.push('## 迭代与任务');
  lines.push(...formatIterationHeader(iteration));
  lines.push(`- 任务：${taskLabel(task)}`);
  lines.push(`- 任务目标：${asText(task?.goal, '（未提供）')}`);
  lines.push(`- 任务范围（scope）：${asText(task?.scope, '（未提供）')}`);
  lines.push(`- 非目标（nonGoals）：${asText(task?.nonGoals, '（未提供）')}`);
  lines.push(`- 任务说明：${asText(task?.description, '（未提供）')}`);
  lines.push(`- 任务基础要求（basePrompt）：${asText(task?.basePrompt, '（未提供）')}`);
  lines.push('');
  lines.push('## 任务验证点（逐条核对证据）');
  lines.push(...formatTaskVerificationPoints(task));
  lines.push('');
  lines.push('## 工作区与评审范围');
  lines.push(`- 任务 worktree：\`${taskWorktree(task) || '（未提供）'}\``);
  lines.push(`- 任务分支：\`${taskBranch(task) || '（未提供）'}\``);
  lines.push(`- 基础开发分支：\`${asText(iteration?.developmentBranch, '（未提供）')}\``);
  lines.push(`- 实现状态：${asText(task?.execution?.status, '（未提供）')}`);
  const changedFiles = asStringArray(task?.execution?.changedFiles);
  lines.push(
    `- 实现阶段变更文件：${changedFiles.length ? changedFiles.map((file) => `\`${file}\``).join('、') : '（未提供）'}`,
  );
  const evidence = asStringArray(task?.execution?.evidence);
  lines.push('- 实现阶段提供的证据：');
  if (evidence.length) {
    for (const item of evidence) lines.push(`  - ${item}`);
  } else {
    lines.push('  - （未提供证据；这本身就是需要在 findings 中指出的问题。）');
  }
  lines.push(`- 自检轮次：第 ${round ?? 1} 轮 / 最多 ${maxRounds ?? 3} 轮`);
  lines.push('');
  lines.push('## 自检清单（必须逐项核对）');
  lines.push('');
  lines.push(checklist);
  lines.push('');
  lines.push('## 评审要求');
  lines.push('');
  lines.push(
    '1. **只评不改**：不要修复问题、不要写文件、不要执行会修改仓库的命令；可以运行只读检查（如 `git diff`、`git status`、读取文件），需要复跑验证时只运行不会产生代码改动的检查命令。',
  );
  lines.push('2. 逐条核对任务验证点是否都有证据（命令、输出、测试结果、截图路径等），不要只相信实现者的口头总结。');
  lines.push(
    '3. 检查改动是否越出任务范围（scope / nonGoals）、是否引入无关重构或过度设计、是否符合项目组件/类型/API 分层规范。',
  );
  lines.push(
    '4. 每个不通过项写成一条 `findings`：指明位置（文件:行或行为）、问题与最小修复建议；如有残留风险也写入 `findings` 并标注「残留风险」。',
  );
  lines.push('5. `passed` 只有在所有验证点都有证据且没有阻塞性问题时才为 `true`；存在阻塞问题时为 `false`。');
  lines.push('6. 不要编造证据或文件；无法确认的内容明确写为未验证。');
  lines.push('');
  lines.push('## 输出');
  lines.push('');
  lines.push('只返回结构化 JSON：');
  lines.push('');
  lines.push('```json');
  lines.push('{');
  lines.push('  "passed": true,');
  lines.push('  "findings": ["……"],');
  lines.push('  "summary": "……"');
  lines.push('}');
  lines.push('```');
  lines.push('');
  lines.push('- `passed`：布尔值；`findings`：字符串数组，无问题时为 `[]`；`summary`：1–3 句中文总体结论。');
  lines.push('- 把 `{ "passed": ..., "findings": [...], "summary": "..." }` 作为结构化报告结果返回。');
  return lines.join('\n');
}

/**
 * Self-check fix prompt: repair only the given findings in the current task worktree, re-run
 * verification and return a fresh structured report.
 */
export function buildSelfCheckFixPrompt({ iteration, task, prompt, findings, round } = {}) {
  const checklist = asText(prompt, BUILTIN_SELF_CHECK_PROMPT);
  const findingList = asStringArray(findings);
  const lines = [];
  lines.push(`# 任务自检 · 修复轮次（第 ${round ?? 1} 轮）`);
  lines.push('');
  lines.push(
    '你是负责修复自检问题的实现工程师。只修复下面 `findings` 指出的问题，不要扩大范围、不要重做整个任务、不要修改其他任务。',
  );
  lines.push('');
  lines.push('## 迭代与任务');
  lines.push(...formatIterationHeader(iteration));
  lines.push(`- 任务：${taskLabel(task)}`);
  lines.push(`- 任务目标：${asText(task?.goal, '（未提供）')}`);
  lines.push(`- 任务范围（scope）：${asText(task?.scope, '（未提供）')}`);
  lines.push(`- 任务说明：${asText(task?.description, '（未提供）')}`);
  lines.push('');
  lines.push('## 工作区（在当前任务 worktree 内修复）');
  lines.push(`- 任务 worktree：\`${taskWorktree(task) || '（未提供；在当前任务 worktree 中工作）'}\``);
  lines.push(`- 任务分支：\`${taskBranch(task) || '（未提供）'}\``);
  lines.push(`- 基础开发分支：\`${asText(iteration?.developmentBranch, '（未提供）')}\``);
  lines.push('- 不要切换分支、不要新建 worktree、不要修改项目主检出或其他任务的 worktree；不要 push、不要创建 MR/PR。');
  lines.push('');
  lines.push('## 自检清单（修复后需重新满足）');
  lines.push('');
  lines.push(checklist);
  lines.push('');
  lines.push('## 本轮 findings（必须逐条处理）');
  lines.push('');
  if (findingList.length) {
    findingList.forEach((finding, index) => lines.push(`${index + 1}. ${finding}`));
  } else {
    lines.push('（本轮未提供具体 findings；请按自检清单自查并修复阻塞问题。）');
  }
  lines.push('');
  lines.push('## 任务验证点（修复后逐条复验）');
  lines.push(...formatTaskVerificationPoints(task));
  lines.push('');
  lines.push('## 修复要求');
  lines.push('');
  lines.push('1. 在**当前任务 worktree** 中修复 findings 指向的问题；能小改不大改，不要修改与 findings 无关的文件。');
  lines.push('2. 保持已通过的功能与验证点不回退。');
  lines.push('3. 修复后运行与改动相关的验证命令（类型检查 / 单测 / 构建），把命令与关键输出写入 `evidence`。');
  lines.push(
    '4. 若某条 finding 无法修复或判断为误报，在 `summary` / `openQuestions` 中说明原因，必要时把 `status` 设为 `blocked`。',
  );
  lines.push('5. 报告 `changedFiles`、`evidence`、`behaviorChanged`、`affectedTaskIds`。');
  lines.push('');
  lines.push(REPORT_SCHEMA_DESCRIPTION);
  return lines.join('\n');
}

/* ------------------------------------------------------------------ finish-work */

/**
 * Finish-work prompt: run trellis-finish-work in the task worktree, archive task files and
 * return a receipt. No push, no MR.
 */
export function buildFinishWorkPrompt({ iteration, task, project = null } = {}) {
  const lines = [];
  lines.push('# 任务收尾 · trellis-finish-work');
  lines.push('');
  lines.push('你是负责任务收尾的工程师。请在任务 worktree 中执行 Trellis 收尾流程并归档任务文件，返回收尾回执。');
  lines.push('');
  lines.push('## 迭代与任务');
  lines.push(...formatIterationHeader(iteration));
  lines.push(`- 任务：${taskLabel(task)}`);
  lines.push(`- 任务目标：${asText(task?.goal, '（未提供）')}`);
  lines.push(
    `- 验证点：${
      asStringArray(task?.verificationPoints)
        .map((point) => `「${point}」`)
        .join('；') || '（未提供）'
    }`,
  );
  lines.push('', ...formatProject(project));
  lines.push('');
  lines.push('## 工作区');
  lines.push(`- 任务 worktree：\`${taskWorktree(task) || '（未提供；请在 Runner 分配的任务 worktree 中收尾）'}\``);
  lines.push(`- 任务分支：\`${taskBranch(task) || '（未提供）'}\``);
  lines.push(`- 基础开发分支：\`${asText(iteration?.developmentBranch, '（未提供）')}\``);
  lines.push(`- 项目路径：\`${asText(project?.path, '（未提供）')}\``);
  lines.push('- 不要修改其他任务 worktree、不要修改项目主检出、不要切换分支。');
  lines.push('');
  lines.push('## 要做的事');
  lines.push('');
  lines.push('1. 确认当前目录是任务 worktree（见上），当前分支是任务分支，工作区没有未处理的冲突。');
  lines.push(
    '2. 在任务 worktree 中运行 `trellis-finish-work`（如果当前 Trellis 版本命令名或参数不同，先执行 `--help` 确认后再运行；不要绕过流程）。',
  );
  lines.push(
    '3. 按 `trellis-finish-work` 流程归档任务文件（任务文档、实现记录、验证证据等）；不要删除任务记录或跳过归档。',
  );
  lines.push('4. 确认归档后的仓库状态与收尾结果；不要 push、不要创建 MR/PR。');
  lines.push(
    '5. 如果 `trellis-finish-work` 失败或归档不完整：保留现场，`status` 用 `failed` / `blocked` 并说明错误，不要伪造回执。',
  );
  lines.push('');
  lines.push('## 输出（收尾回执）');
  lines.push('');
  lines.push('返回结构化 JSON 回执：');
  lines.push('');
  lines.push('```json');
  lines.push('{');
  lines.push('  "status": "completed",');
  lines.push('  "summary": "……",');
  lines.push('  "artifacts": ["归档路径/产物"],');
  lines.push('  "changedFiles": ["……"],');
  lines.push('  "evidence": ["执行的命令与关键输出"],');
  lines.push('  "openQuestions": [],');
  lines.push('  "behaviorChanged": false,');
  lines.push('  "affectedTaskIds": ["T-01"]');
  lines.push('}');
  lines.push('```');
  lines.push('');
  lines.push('- 回执必须包含：执行的 `trellis-finish-work` 命令与输出摘要、归档路径、分支与工作区状态。');
  lines.push('- 把回执作为结构化报告结果返回。');
  return lines.join('\n');
}

/* ------------------------------------------------------------------ integration conflict */

function formatConflicts(conflicts) {
  const list = Array.isArray(conflicts) ? conflicts : conflicts ? [conflicts] : [];
  if (!list.length) return ['（未提供冲突文件列表；请以 worktree 中 `git status` 的实际冲突为准。）'];
  return list.map((conflict, index) => {
    if (conflict && typeof conflict === 'object') {
      const conflictPath = asText(conflict.path, '（未知路径）');
      const reason = asText(conflict.reason ?? conflict.summary);
      return `${index + 1}. \`${conflictPath}\`${reason ? `：${reason}` : ''}`;
    }
    return `${index + 1}. \`${asText(conflict, '（未知路径）')}\``;
  });
}

/**
 * Merge-conflict resolution prompt: only the listed paths in the integration worktree.
 */
export function buildConflictResolvePrompt({ iteration, project, conflicts = [], sourceBranch, targetBranch } = {}) {
  const integrationWorktree =
    asText(iteration?.stages?.integration?.worktree) || asText(iteration?.integrationWorktree);
  const lines = [];
  lines.push('# 集成分支冲突解决');
  lines.push('');
  lines.push('你是负责解决集成分支合并冲突的工程师。只在集成 worktree 中处理下面列出的冲突路径，不要修改其他分支。');
  lines.push('');
  lines.push('## 迭代与项目');
  lines.push(...formatIterationHeader(iteration));
  lines.push(...formatProject(project));
  lines.push('');
  lines.push('## 冲突信息');
  lines.push(`- 来源分支：\`${asText(sourceBranch, '（未提供）')}\``);
  lines.push(`- 目标分支：\`${asText(targetBranch, iteration?.targetBranch)}\``);
  lines.push(`- 集成 worktree：\`${integrationWorktree || '（未提供；请以当前会话所在的工作目录为准）'}\``);
  lines.push(`- 项目主检出：\`${asText(project?.path, '（未提供）')}\`（只读，禁止修改）`);
  lines.push('- 冲突文件：');
  lines.push(...formatConflicts(conflicts));
  lines.push('');
  lines.push('## 要做的事');
  lines.push('');
  lines.push(
    '1. 在集成 worktree 中逐一解决上面列出的冲突文件：**同时保留两个分支的有效改动与意图**；不要整文件选择一边，也不要用 `reset` / `checkout` 丢弃任何一侧的提交。',
  );
  lines.push(
    '2. 只修改列出的冲突路径（以及为消除类型/测试错误所必需的最小改动）；不要修改其他分支、不要切换 worktree、不要修改项目主检出。',
  );
  lines.push('3. 解决后按项目约定完成这次合并（例如 `git add` 后完成 merge commit）；确认 `git status` 没有残留冲突。');
  lines.push('4. 运行与冲突文件相关的类型检查/测试，把命令与结果写入证据。');
  lines.push('5. 不要 push、不要创建 MR/PR；不要改动其他任务的提交。');
  lines.push('6. 如果实在无法解决，保持工作区可清理并在报告中说明原因，不要制造假合并。');
  lines.push('');
  lines.push('## 输出');
  lines.push('');
  lines.push('返回 JSON：');
  lines.push('');
  lines.push('```json');
  lines.push('{');
  lines.push('  "status": "completed",');
  lines.push('  "summary": "……",');
  lines.push('  "changedFiles": ["……"],');
  lines.push('  "evidence": ["……"],');
  lines.push('  "openQuestions": [],');
  lines.push('  "behaviorChanged": false,');
  lines.push('  "affectedTaskIds": []');
  lines.push('}');
  lines.push('```');
  lines.push('');
  lines.push('- `summary` 说明冲突如何解决、保留了哪些双方改动；`changedFiles` 列出被解决的冲突路径。');
  return lines.join('\n');
}

/* ------------------------------------------------------------------ recovery */

/**
 * Recovery step 1: switch from the mock prefix to the real prefix through the centralized API
 * config (never a blind global find/replace).
 */
export function buildRecoveryPrefixPrompt({ iteration, project } = {}) {
  const mockPrefix = mockPrefixOf(iteration);
  const realPrefix = realPrefixOf(iteration);
  const recoveryWorktree = asText(iteration?.stages?.recovery?.worktree);
  const recoveryBranch = asText(iteration?.stages?.recovery?.branch);
  const lines = [];
  lines.push('# 恢复（一）· Mock 前缀切换为 Real 前缀');
  lines.push('');
  lines.push('你是负责把已实现接口从 Mock 前缀切换到 Real 前缀的工程师。');
  lines.push('');
  lines.push('## 迭代与项目');
  lines.push(...formatIterationHeader(iteration));
  lines.push(...formatProject(project));
  lines.push('');
  lines.push('## 前缀切换目标');
  lines.push(`- Mock 前缀：\`${mockPrefix}\` → 不再被页面/业务代码直接引用；`);
  lines.push(`- Real 前缀：\`${realPrefix}\` → 所有真实接口请求路径必须落在该前缀下；`);
  lines.push(
    `- 执行工作区：${recoveryWorktree ? `\`${recoveryWorktree}\`（恢复 worktree）` : '当前会话所在的工作目录（恢复 worktree）'}；不要修改其他 worktree。`,
  );
  if (recoveryBranch) lines.push(`- 恢复分支：\`${recoveryBranch}\``);
  lines.push(`- 项目主检出：\`${asText(project?.path, '（未提供）')}\`（只读，禁止修改）`);
  lines.push('');
  lines.push('## 硬性要求');
  lines.push('');
  lines.push(
    '1. **必须通过集中式 API 配置切换**：先定位项目的统一 API 前缀常量 / 请求封装 / 环境配置，修改集中配置，再让类型、函数与调用点引用它。',
  );
  lines.push(
    '2. **禁止盲目全局查找替换**：不要对所有文件做 `/mock/` → `/api/` 的粗暴替换；逐个确认引用是否为接口前缀，避免误改文档、注释、测试数据、mock 服务自身或无关字符串。',
  );
  lines.push(
    '3. 更新类型、API 函数与调用点：确保类型、端点路径、请求参数与返回结构与 Real 模式一致；不要遗留指向 Mock 前缀的业务调用。',
  );
  lines.push('4. 如果项目约定保留 mock 服务用于本地开发，只切换业务侧/集中配置，不要删除 mock 服务实现。');
  lines.push('5. 运行类型检查与构建（必要时相关单测），把命令与关键输出写入证据。');
  lines.push('6. 不要 push、不要创建 MR/PR、不要修改其他分支/worktree；不要修改项目主检出。');
  lines.push('7. 报告 `changedFiles`（路径 + 变更摘要）、`evidence`、残留的 mock 引用（如有）与原因。');
  lines.push('');
  lines.push('## 输出');
  lines.push('');
  lines.push(
    '按结构化报告返回，至少包含 `status`、`summary`、`changedFiles`、`evidence`、`openQuestions`、`behaviorChanged`、`affectedTaskIds`。',
  );
  lines.push('');
  lines.push(REPORT_SCHEMA_DESCRIPTION);
  return lines.join('\n');
}

/**
 * Recovery step 2: rerun the API implementation against real docs, then update project call
 * sites / page adapters and verify with typecheck/build.
 */
export function buildRecoveryDocsPrompt({ iteration, project, input = {} } = {}) {
  const data = input && typeof input === 'object' ? input : {};
  const cfg = configOf(iteration);
  const sourceRaw = asText(data.apiSource, apiSourceOf(iteration));
  const source = API_SOURCE_LABELS[sourceRaw] ? sourceRaw : 'infer';
  const label = API_SOURCE_LABELS[source];
  const skillId = API_SOURCE_SKILL_IDS[source];
  const location = data.apiLocation !== undefined && data.apiLocation !== null ? data.apiLocation : cfg.apiLocation;
  const link = data.apiLink !== undefined && data.apiLink !== null ? data.apiLink : cfg.apiLink;
  const realPrefix = realPrefixOf(iteration);
  const mockPrefix = mockPrefixOf(iteration);
  const recoveryWorktree = asText(iteration?.stages?.recovery?.worktree);
  const recoveryBranch = asText(iteration?.stages?.recovery?.branch);
  const lines = [];
  lines.push('# 恢复（二）· 按真实文档重跑 API 实现并更新项目代码');
  lines.push('');
  lines.push('你是负责按真实接口文档重新运行 API 实现、并把项目代码切换到真实接口的工程师。');
  lines.push('');
  lines.push('## 迭代与项目');
  lines.push(...formatIterationHeader(iteration));
  lines.push(...formatProject(project));
  lines.push('');
  lines.push('## 真实文档来源');
  lines.push(`- API 来源：${label}（\`${source}\`）`);
  if (asText(location)) lines.push(`- API 位置：${asText(location)}`);
  if (asText(link)) lines.push(`- API 链接：${asText(link)}`);
  lines.push(`- 对应内置技能：\`${skillId}\``);
  lines.push(`- 当前模式：Real（real）；Real 前缀 \`${realPrefix}\`（Mock 前缀 \`${mockPrefix}\` 仅用于本地 mock）。`);
  lines.push('');
  lines.push('## 工作区');
  lines.push(
    `- 执行工作区：${recoveryWorktree ? `\`${recoveryWorktree}\`（恢复 worktree）` : '当前会话所在的工作目录（恢复 worktree）'}`,
  );
  if (recoveryBranch) lines.push(`- 恢复分支：\`${recoveryBranch}\``);
  lines.push(`- 项目主检出：\`${asText(project?.path, '（未提供）')}\`（只读，禁止修改）`);
  lines.push('');
  lines.push('## 要做的事');
  lines.push('');
  lines.push(`1. 先从上面的真实文档来源重新读取接口定义（${label}），以文档为准；不要凭记忆或旧 mock 编造接口。`);
  lines.push(
    `2. 重新运行 API 实现（技能 \`${skillId}\`）：产出或更新 API 层文件（类型、请求函数、路径、参数与响应结构），遵循 Real 前缀与集中式 API 配置。`,
  );
  lines.push(
    '3. 更新项目代码中所有受影响的调用点：页面/业务适配器（adapters）、hooks、store、组件与类型引用；不要只改 API 层而留下旧调用。',
  );
  lines.push('4. 清理或修正已废弃的 mock 路径引用；保持集中式 API 配置与 Real 前缀一致。');
  lines.push('5. 运行类型检查与构建（必要时相关单测），把命令与关键输出写入证据。');
  lines.push(
    '6. 若真实文档与现有实现存在冲突或缺失，写入 `openQuestions`，不要臆造；每一条推导结果都显式标记「推导」。',
  );
  lines.push('7. 不要 push、不要创建 MR/PR、不要修改其他 worktree、不要修改项目主检出；不要修改参考文件。');
  lines.push('');
  lines.push('## 输出');
  lines.push('');
  lines.push(
    '按结构化报告返回，至少包含 `status`、`summary`、`changedFiles`（路径 + 变更摘要）、`evidence`、`openQuestions`、`behaviorChanged`、`affectedTaskIds`。',
  );
  lines.push('');
  lines.push(REPORT_SCHEMA_DESCRIPTION);
  return lines.join('\n');
}

/* ------------------------------------------------------------------ MR description */

function statusLabelAccepts(value) {
  return (
    {
      pending: '待验收',
      passed: '通过',
      rejected: '未通过',
      reworking: '返工中',
    }[value] ?? asText(value, '待验收')
  );
}

function statusLabelExecution(value) {
  return (
    {
      not_started: '未开始',
      queued: '排队中',
      running: '进行中',
      implemented: '已实现',
      blocked: '阻塞',
      failed: '失败',
      interrupted: '中断',
      reworking: '返工中',
    }[value] ?? asText(value, '未开始')
  );
}

function statusLabelSelfCheck(value) {
  return (
    {
      not_started: '未开始',
      running: '进行中',
      passed: '通过',
      failed: '未通过',
      interrupted: '中断',
    }[value] ?? asText(value, '未开始')
  );
}

function statusLabelRecovery(value) {
  return (
    {
      pending: '未开始',
      running: '进行中',
      done: '已完成',
      approved: '已确认',
      skipped: '已跳过',
    }[value] ?? asText(value, '未触发')
  );
}

function markdownCell(value) {
  return asText(value, '—').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim();
}

function formatRecovery(recovery) {
  if (!recovery || typeof recovery !== 'object') return ['- 恢复状态：未触发（无恢复记录）'];
  const status = statusLabelRecovery(recovery.status);
  const lines = [];
  lines.push(`- 恢复状态：${status}${recovery.status === 'skipped' ? '（已跳过，未执行 Mock → Real 恢复）' : ''}`);
  if (asText(recovery.action)) {
    lines.push(
      `- 恢复动作：${recovery.action === 'prefix' ? '切换 API 前缀' : recovery.action === 'docs' ? '按真实文档重跑 API 并更新项目代码' : asText(recovery.action)}`,
    );
  }
  if (asText(recovery.mode)) lines.push(`- 恢复后的 API 模式：${asText(recovery.mode)}`);
  if (asText(recovery.apiSource)) lines.push(`- 恢复使用的 API 来源：${asText(recovery.apiSource)}`);
  if (asText(recovery.apiLocation)) lines.push(`- API 位置：${asText(recovery.apiLocation)}`);
  if (asText(recovery.apiLink)) lines.push(`- API 链接：${asText(recovery.apiLink)}`);
  if (asText(recovery.summary)) lines.push(`- 恢复摘要：${asText(recovery.summary)}`);
  if (asText(recovery.error)) lines.push(`- 恢复错误：${asText(recovery.error)}`);
  const changed = Array.isArray(recovery.changedFiles) ? recovery.changedFiles : [];
  if (changed.length) {
    lines.push('- 恢复变更文件：');
    for (const file of changed) {
      if (file && typeof file === 'object') {
        lines.push(
          `  - \`${asText(file.path, '（未知路径）')}\`${asText(file.summary) ? `：${asText(file.summary)}` : ''}`,
        );
      } else {
        lines.push(`  - \`${asText(file)}\``);
      }
    }
  }
  return lines;
}

function gatherEvidence(iteration) {
  const lines = [];
  const stages = iteration?.stages && typeof iteration.stages === 'object' ? iteration.stages : {};
  const stageOrder = [
    'clarify',
    'design',
    'api',
    'sync',
    'implement',
    'accept',
    'self-check',
    'integration',
    'recovery',
    'submit',
  ];
  for (const key of stageOrder) {
    const stage = stages[key];
    if (!stage || typeof stage !== 'object') continue;
    const evidence = Array.isArray(stage.evidence) ? stage.evidence.filter((item) => asText(item).length > 0) : [];
    if (evidence.length) {
      lines.push(`- **阶段 ${key}**：`);
      for (const item of evidence) lines.push(`  - ${asText(item)}`);
    }
  }
  const tasks = Array.isArray(iteration?.tasks) ? iteration.tasks : [];
  for (const task of tasks) {
    const evidence = Array.isArray(task?.execution?.evidence)
      ? task.execution.evidence.filter((item) => asText(item).length > 0)
      : [];
    if (evidence.length) {
      lines.push(`- **任务 ${asText(task?.taskId, 'T-??')}**：`);
      for (const item of evidence) lines.push(`  - ${asText(item)}`);
    }
  }
  return lines;
}

/**
 * Deterministic MR/PR description assembled from the frozen iteration snapshot: title, story,
 * PRD, tasks & acceptance, self-check records, recovery status (incl. skipped), verification
 * branch and evidence.
 */
export function buildMrDescription({ iteration, project } = {}) {
  const title = iterationTitle(iteration);
  const tasks = Array.isArray(iteration?.tasks) ? iteration.tasks : [];
  const prd = iteration?.prd && typeof iteration.prd === 'object' ? iteration.prd : {};
  const recovery = iteration?.recovery && typeof iteration.recovery === 'object' ? iteration.recovery : null;
  const lines = [];
  lines.push(`# ${title}`);
  lines.push('');
  lines.push('## 需求');
  lines.push('');
  lines.push(`- 需求标题：${title}`);
  lines.push(`- 工作项 ID：${asText(iteration?.workItemId, '（未提供）')}`);
  lines.push(`- 需求链接：${asText(iteration?.url, '（未提供）')}`);
  lines.push(`- 项目：${asText(project?.title, asText(iteration?.projectTitle, '（未提供）'))}`);
  lines.push(`- 项目路径：${asText(project?.path, '（未提供）')}`);
  lines.push(
    `- 分支：\`${asText(iteration?.developmentBranch, '（未提供）')}\` → \`${asText(iteration?.targetBranch, '（未提供）')}\``,
  );
  lines.push('');
  lines.push('## PRD');
  lines.push('');
  lines.push(`- PRD 标题：${asText(prd.title, '（未提供）')}`);
  lines.push(`- PRD 链接：${asText(prd.url, '（未提供）')}`);
  lines.push(`- PRD 快照 sha256：${asText(prd.sha256, '（未提供）')}`);
  lines.push('');
  lines.push('## 任务与验收');
  lines.push('');
  if (tasks.length) {
    lines.push('| 任务 | 标题 | 实现状态 | 验收结果 | 自检结果 |');
    lines.push('| --- | --- | --- | --- | --- |');
    for (const task of tasks) {
      const selfCheck = task?.selfCheck;
      const rounds = Array.isArray(selfCheck?.rounds) ? selfCheck.rounds.length : 0;
      const selfCheckCell = selfCheck
        ? `${statusLabelSelfCheck(selfCheck.status)}（${rounds} 轮${selfCheck.passed ? '，通过' : ''}）`
        : '未开始';
      lines.push(
        `| ${markdownCell(task?.taskId)} | ${markdownCell(task?.title)} | ${markdownCell(statusLabelExecution(task?.execution?.status))} | ${markdownCell(statusLabelAccepts(task?.acceptance?.status))} | ${markdownCell(selfCheckCell)} |`,
      );
    }
    const feedbacks = tasks.filter((task) => asText(task?.acceptance?.feedback));
    if (feedbacks.length) {
      lines.push('');
      lines.push('### 验收反馈');
      for (const task of feedbacks) {
        lines.push(`- ${asText(task?.taskId, 'T-??')}：${asText(task?.acceptance?.feedback)}`);
      }
    }
  } else {
    lines.push('（暂无任务）');
  }
  lines.push('');
  lines.push('## 自检记录');
  lines.push('');
  if (tasks.some((task) => task?.selfCheck)) {
    for (const task of tasks) {
      const selfCheck = task?.selfCheck;
      if (!selfCheck) continue;
      lines.push(`- **${asText(task?.taskId, 'T-??')}「${asText(task?.title, '未命名任务')}」**`);
      lines.push(
        `  - 状态：${statusLabelSelfCheck(selfCheck.status)}${selfCheck.passed === true ? '（通过）' : selfCheck.passed === false ? '（未通过）' : ''}`,
      );
      if (asText(selfCheck.source)) lines.push(`  - 提示词来源：${asText(selfCheck.source)}`);
      if (asText(selfCheck.promptSha256)) lines.push(`  - 提示词 sha256：${asText(selfCheck.promptSha256)}`);
      const rounds = Array.isArray(selfCheck.rounds) ? selfCheck.rounds : [];
      for (const round of rounds) {
        const findings = asStringArray(round?.findings);
        lines.push(
          `  - 第 ${round?.round ?? '?'} 轮：${asText(round?.status, '（未知状态）')}${asText(round?.summary) ? ` — ${asText(round.summary)}` : ''}`,
        );
        if (findings.length) lines.push(`    - findings：${findings.join('；')}`);
      }
      if (selfCheck.behaviorChanged !== undefined && selfCheck.behaviorChanged !== null) {
        lines.push(`  - 是否改变行为：${selfCheck.behaviorChanged ? '是' : '否'}`);
      }
      const residual = asStringArray(selfCheck.residual);
      lines.push(`  - 残留风险：${residual.length ? residual.join('；') : '无'}`);
    }
  } else {
    lines.push('（暂无自检记录）');
  }
  lines.push('');
  lines.push('## 数据/接口恢复（Mock → Real）');
  lines.push('');
  lines.push(...formatRecovery(recovery));
  lines.push('');
  lines.push('## 验证分支');
  lines.push('');
  lines.push(`- 验证分支：\`${asText(iteration?.validationBranch, '（未创建）')}\``);
  lines.push(`- 验证提交：\`${asText(iteration?.validationCommit, '（无）')}\``);
  lines.push('');
  lines.push('## 验证证据');
  lines.push('');
  const evidence = gatherEvidence(iteration);
  if (evidence.length) lines.push(...evidence);
  else lines.push('（暂无验证证据）');
  return lines.join('\n');
}

/** MR/PR title: `feat: <title> [<workItemId>]`. */
export function buildMrTitle({ iteration } = {}) {
  const title = asText(iteration?.title ?? iteration?.storyKey, '需求实现')
    .replace(/\r?\n/g, ' ')
    .trim();
  const workItemId = asText(iteration?.workItemId).trim();
  return workItemId ? `feat: ${title} [${workItemId}]` : `feat: ${title}`;
}
