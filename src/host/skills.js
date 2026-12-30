/**
 * Built-in skills + same-skillId upload override.
 *
 * Six built-in skills ship as plain text files. A user can upload a JSON skill package with the
 * same `skillId` to override the built-in; uploads are versioned, previewed before install,
 * persisted to `<dataDir>/skills/<skillId>/<version>/` and recorded in `state.skillState` so an
 * iteration can freeze the effective version at start.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { StoryPilotError } from './errors.js';
import { readJsonSafe, writeJsonAtomic, writeTextAtomic } from './util/jsonfile.js';

const SKILL_VERSION_RE = /^\d+\.\d+\.\d+([-.][\w.]+)?$/;
const SKILL_PREVIEW_LIMIT = 200;
const BUILTIN_ENTRY = 'entry.md';

/* ------------------------------------------------------------------ built-in catalog */

const SKILL_SPECS = {
  'story-clarify': {
    name: '需求澄清任务拆分',
    stageLabel: '需求澄清',
    dependencies: ['飞书文档', '项目代码'],
    builtinVersion: '1.3.0',
    purpose: '以架构师视角澄清一条飞书需求（PRD + 项目代码），并拆分为可独立实现、可独立验收、可独立自检的开发任务。',
    inputs: ['PRD 快照（标题、链接、sha256、正文）', '项目信息、默认分支与参考文件', '项目代码结构（只读）'],
    contract: [
      '只做需求澄清与任务拆分，不修改任何代码或文档，不提交 Git；',
      '任务编号按 T-01、T-02… 连续编号，每个任务包含 taskId/title/goal/types/scope/nonGoals/description/verificationPoints/estimateHours/needsDesign/basePrompt/dependencies；',
      'verificationPoints 至少 1 条且必须可执行、可验证；estimateHours 必须 > 0；dependencies 只能引用本次拆分中的任务编号；',
      '关键歧义或缺失信息写入结构化报告的 openQuestions，不要臆造需求。',
    ],
    steps: [
      '阅读 PRD 快照与项目信息，厘清需求边界、风险与依赖；',
      '按架构师视角拆分任务，逐项补齐任务字段与验证点；',
      '把 { "tasks": [...] } 作为结构化报告结果返回。',
    ],
  },
  'api-apifox': {
    name: 'Apifox API 接口实现',
    stageLabel: 'API 实现',
    dependencies: ['Apifox MCP'],
    builtinVersion: '1.2.0',
    purpose:
      '从 Apifox MCP 读取真实接口定义，在项目中实现 Mock 或 Real 模式的 API 层（类型、请求函数、路径与接口封装）。',
    inputs: ['Apifox MCP 接口定义（路径、方法、参数、响应 schema、示例）', 'PRD 快照', '项目参考文件（只读）'],
    contract: [
      '以 Apifox MCP 返回为准，不凭记忆编造接口路径、参数或字段；',
      '只产出 API 层文件，不实现页面与业务组件；',
      'Mock 模式使用 /mock/ 前缀并遵循 @chapanda/mock-service 约定；Real 模式使用 /api/ 前缀；',
      '输出 { files:[{path,change,summary,content}], endpoints:[...], questions:[{id,question}] }；',
      'questions 只用于真实冲突或缺失事实，不询问可从文档/代码直接得到的信息；',
      '不修改参考文件，不提交 Git，不 push、不创建 MR/PR。',
    ],
    steps: [
      '通过 Apifox MCP 读取接口定义，确认当前 Mock/Real 模式与前缀；',
      '按项目约定实现或更新 API 层文件，给出完整文件内容；',
      '整理 endpoints 与仅针对真实阻塞的 questions，按结构化报告返回。',
    ],
  },
  'api-yunxiao': {
    name: '云效文件 API 接口实现',
    stageLabel: 'API 实现',
    dependencies: ['云效'],
    builtinVersion: '1.0.0',
    purpose: '从云效文件读取 API 接口定义，在项目中实现 Mock 或 Real 模式的 API 层。',
    inputs: ['云效文件（API 文档/接口定义）', 'PRD 快照', '项目参考文件（只读）'],
    contract: [
      '以云效文件内容为准，不凭记忆编造接口路径、参数或字段；',
      '只产出 API 层文件，不实现页面与业务组件；',
      'Mock 模式使用 /mock/ 前缀并遵循 @chapanda/mock-service 约定；Real 模式使用 /api/ 前缀；',
      '输出 { files, endpoints, questions }，每个文件给出完整内容与变更类型；',
      'questions 只用于真实冲突或缺失事实；',
      '不修改参考文件，不提交 Git，不 push、不创建 MR/PR。',
    ],
    steps: [
      '从云效文件读取接口定义，确认当前 Mock/Real 模式与前缀；',
      '按项目约定实现或更新 API 层文件，给出完整文件内容；',
      '整理 endpoints 与 questions，按结构化报告返回。',
    ],
  },
  'api-local-md': {
    name: '本地 Markdown API 接口实现',
    stageLabel: 'API 实现',
    dependencies: ['本地文件快照'],
    builtinVersion: '1.1.0',
    purpose: '从本地 Markdown 快照读取 API 接口定义，在项目中实现 Mock 或 Real 模式的 API 层。',
    inputs: ['本地 Markdown API 文档快照（只读）', 'PRD 快照', '项目参考文件（只读）'],
    contract: [
      '以本地 Markdown 快照内容为准，不凭记忆补全字段；',
      '快照是只读输入，不修改快照文件；',
      '只产出 API 层文件，不实现页面与业务组件；',
      'Mock 模式使用 /mock/ 前缀并遵循 @chapanda/mock-service 约定；Real 模式使用 /api/ 前缀；',
      '输出 { files, endpoints, questions }；快照未覆盖的内容写入 questions；',
      '不提交 Git，不 push、不创建 MR/PR。',
    ],
    steps: [
      '读取本地 Markdown 快照，确认当前 Mock/Real 模式与前缀；',
      '按项目约定实现或更新 API 层文件，给出完整文件内容；',
      '整理 endpoints 与 questions，按结构化报告返回。',
    ],
  },
  'api-feishu-doc': {
    name: '飞书云文档 API 接口实现',
    stageLabel: 'API 实现',
    dependencies: ['飞书云文档'],
    builtinVersion: '1.1.0',
    purpose: '从飞书云文档读取 API 接口定义，在项目中实现 Mock 或 Real 模式的 API 层。',
    inputs: ['飞书云文档（接口列表、参数、响应结构）', 'PRD 快照', '项目参考文件（只读）'],
    contract: [
      '以飞书云文档内容为准，不凭记忆编造接口路径、参数或字段；',
      '只产出 API 层文件，不实现页面与业务组件；',
      'Mock 模式使用 /mock/ 前缀并遵循 @chapanda/mock-service 约定；Real 模式使用 /api/ 前缀；',
      '输出 { files, endpoints, questions }；文档无法读取或内容冲突时写入 questions；',
      '不修改参考文件，不提交 Git，不 push、不创建 MR/PR。',
    ],
    steps: [
      '读取飞书云文档，确认当前 Mock/Real 模式与前缀；',
      '按项目约定实现或更新 API 层文件，给出完整文件内容；',
      '整理 endpoints 与 questions，按结构化报告返回。',
    ],
  },
  'api-infer': {
    name: 'PRD + 项目代码推导 API',
    stageLabel: 'API 实现',
    dependencies: ['PRD', '项目代码'],
    builtinVersion: '1.0.0',
    purpose:
      '没有现成接口文档时，从 PRD 与项目代码推导接口（路由、方法、参数、响应、类型），并实现 Mock 或 Real 模式的 API 层。',
    inputs: ['PRD 快照', '项目代码与已有 API 层约定', '项目参考文件（只读）'],
    contract: [
      '优先复用项目已有 API 层约定与类型，不凭空造一套新风格；',
      '每一条推导出的接口、字段或类型都必须在 endpoints/files 说明中显式标记「推导」；',
      '只产出 API 层文件，不实现页面与业务组件；',
      'Mock 模式使用 /mock/ 前缀并遵循 @chapanda/mock-service 约定；Real 模式使用 /api/ 前缀；',
      '输出 { files, endpoints, questions }；无法确认或有冲突的内容写入 questions，不猜测；',
      '不修改参考文件，不提交 Git，不 push、不创建 MR/PR。',
    ],
    steps: [
      '阅读 PRD 与项目代码，推导接口路径、方法、入参与响应结构并标记「推导」；',
      '按项目约定实现或更新 API 层文件，给出完整文件内容；',
      '整理 endpoints 与 questions，按结构化报告返回。',
    ],
  },
};

function buildSkillFiles(skillId) {
  const spec = SKILL_SPECS[skillId];
  const skillMd = [
    `# ${spec.name}`,
    '',
    `- skillId: \`${skillId}\``,
    `- 阶段: ${spec.stageLabel}`,
    `- 内置版本: ${spec.builtinVersion}`,
    `- 依赖: ${spec.dependencies.join(' / ')}`,
    '',
    '## 用途',
    '',
    spec.purpose,
    '',
    '## 输入',
    '',
    ...spec.inputs.map((item) => `- ${item}`),
    '',
    '## 阶段契约',
    '',
    ...spec.contract.map((item) => `- ${item}`),
    '',
    '## 结构化报告',
    '',
    '每个阶段会话结束时必须提交结构化报告，不要只在对话里口头总结：',
    '',
    '- 优先调用 `story_pilot_report` 工具提交；',
    '- 没有该工具时，把同样结构的 JSON 写入项目根目录的 `.story-pilot/result.json`；',
    '- 字段：`status`、`summary`、`artifacts`、`changedFiles`、`evidence`、`openQuestions`、`behaviorChanged`、`affectedTaskIds`。',
    '',
    '## 边界',
    '',
    '- 只读取已冻结的迭代快照、产物与项目文件，不读取原始凭证；',
    '- 不越权执行其他阶段/其他任务的职责；',
    '- 不编造证据、文件或接口定义。',
    '',
  ].join('\n');
  const entryMd = [
    `# ${spec.name} · 入口`,
    '',
    `按 SKILL.md 的阶段契约执行「${spec.stageLabel}」阶段的工作。先阅读 SKILL.md 与 Runner 注入的任务提示词，再读取必要输入。`,
    '',
    '## 执行顺序',
    '',
    ...spec.steps.map((step, index) => `${index + 1}. ${step}`),
    '',
    '## 必须遵守',
    '',
    ...spec.contract.map((item) => `- ${item}`),
    '',
    '完成后必须按结构化报告要求返回结果（`story_pilot_report`，或 `.story-pilot/result.json` 兜底）。',
    '',
  ].join('\n');
  return { 'SKILL.md': skillMd, [BUILTIN_ENTRY]: entryMd };
}

/** Ordered list of the six built-in skill ids. */
export const SKILL_IDS = Object.freeze(
  Object.keys(SKILL_SPECS)
    .map((id) => id)
    .filter((id) => id.length > 0),
);

/** Ordered catalog of the six built-in skills. */
export const SKILL_CATALOG = Object.freeze(
  SKILL_IDS.map((skillId) =>
    Object.freeze({
      skillId,
      name: SKILL_SPECS[skillId].name,
      stageLabel: SKILL_SPECS[skillId].stageLabel,
      dependencies: Object.freeze([...SKILL_SPECS[skillId].dependencies]),
      builtinVersion: SKILL_SPECS[skillId].builtinVersion,
    }),
  ),
);

/** Built-in skill file contents: `{ [skillId]: { [path]: content } }`. */
export const BUILTIN_SKILL_FILES = Object.freeze(
  Object.fromEntries(SKILL_IDS.map((skillId) => [skillId, Object.freeze(buildSkillFiles(skillId))])),
);

/* ------------------------------------------------------------------ helpers */

/** SHA-256 hex digest of arbitrary text. */
export function sha256Hex(text) {
  return createHash('sha256')
    .update(String(text ?? ''), 'utf8')
    .digest('hex');
}

/** Resolve a catalog entry by id (null when unknown). */
export function getSkillCatalogEntry(skillId) {
  return SKILL_CATALOG.find((entry) => entry.skillId === skillId) ?? null;
}

function sortedFiles(files) {
  const out = {};
  for (const key of Object.keys(files).sort()) out[key] = files[key];
  return out;
}

function packageContentSha({ skillId, version, entry, files, scripts = [] }) {
  return sha256Hex(
    JSON.stringify({
      skillId,
      version,
      entry,
      files: sortedFiles(files),
      scripts: [...scripts].sort(),
    }),
  );
}

function builtinSha(skillId) {
  return packageContentSha({
    skillId,
    version: SKILL_SPECS[skillId].builtinVersion,
    entry: BUILTIN_ENTRY,
    files: BUILTIN_SKILL_FILES[skillId],
    scripts: [],
  });
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function skillStateOf(skillState) {
  return isPlainObject(skillState) ? skillState : {};
}

function currentUploadOf(skillState, skillId) {
  const entry = skillStateOf(skillState)[skillId];
  return isPlainObject(entry) && isPlainObject(entry.current) ? entry.current : null;
}

/**
 * Normalize a package-relative file path: forward slashes, no absolute paths, no `..`
 * segments, no NUL/Windows-invalid characters. Returns null for an unsafe/empty path.
 */
export function normalizeSkillFilePath(raw) {
  const input = String(raw ?? '').trim();
  if (!input || input.includes('\0')) return null;
  const slashed = input.replace(/\\/g, '/');
  if (slashed.startsWith('/') || /^[A-Za-z]:/.test(slashed)) return null;
  const parts = [];
  for (const segment of slashed.split('/')) {
    if (!segment || segment === '.') continue;
    if (segment === '..') return null;
    if (/[<>:"|?*]/.test(segment)) return null;
    for (let index = 0; index < segment.length; index += 1) {
      if (segment.charCodeAt(index) < 32) return null;
    }
    parts.push(segment);
  }
  return parts.length ? parts.join('/') : null;
}

/* ------------------------------------------------------------------ views */

/**
 * Client-facing skill views. Effective version = upload current when present, else built-in.
 */
export function listSkillViews(skillState) {
  const state = skillStateOf(skillState);
  return SKILL_CATALOG.map((catalog) => {
    const entry = isPlainObject(state[catalog.skillId]) ? state[catalog.skillId] : null;
    const current = entry && isPlainObject(entry.current) ? entry.current : null;
    const history = entry && Array.isArray(entry.history) ? entry.history : [];
    const base = {
      skillId: catalog.skillId,
      name: catalog.name,
      stageLabel: catalog.stageLabel,
      dependencies: [...catalog.dependencies],
      builtinVersion: catalog.builtinVersion,
    };
    if (current) {
      const previous = history.length >= 2 ? history[history.length - 2] : null;
      return {
        ...base,
        version: String(current.version ?? ''),
        source: 'upload',
        sha256: String(current.sha256 ?? ''),
        hasOverride: true,
        previousVersion:
          previous && previous.version !== undefined && previous.version !== null ? String(previous.version) : null,
        updatedAt: typeof current.at === 'string' ? current.at : null,
        files: Object.keys(isPlainObject(current.files) ? current.files : {}),
      };
    }
    return {
      ...base,
      version: catalog.builtinVersion,
      source: 'builtin',
      sha256: builtinSha(catalog.skillId),
      hasOverride: false,
      previousVersion: null,
      updatedAt: null,
      files: Object.keys(BUILTIN_SKILL_FILES[catalog.skillId]),
    };
  });
}

/** Skill refs frozen into an iteration snapshot at start. */
export function effectiveSkillRefs(skillState) {
  return listSkillViews(skillState).map((view) => ({
    skillId: view.skillId,
    name: view.name,
    stageLabel: view.stageLabel,
    version: view.version,
    source: view.source,
    sha256: view.sha256,
  }));
}

/* ------------------------------------------------------------------ store */

function assertKnownSkill(skillId) {
  if (!SKILL_IDS.includes(skillId)) {
    throw new StoryPilotError('skill_not_found', `未知内置技能：${skillId}`);
  }
}

function toFileArray(files) {
  if (!isPlainObject(files)) return [];
  return Object.entries(files).map(([filePath, content]) => ({ path: filePath, content: String(content ?? '') }));
}

/**
 * Skill upload overrides with preview / confirm / restore / rollback / read.
 *
 * @param {object} options
 * @param {string} options.dataDir  plugin data dir; installed packages live under `skills/`
 * @param {() => any} options.getState  returns registry.state
 * @param {(mutator: (draft: any) => any) => any} options.mutate  registry.mutate
 */
export class SkillStore {
  constructor({ dataDir, getState, mutate, logger = null, now = () => new Date() } = {}) {
    this.dataDir =
      typeof dataDir === 'string' && dataDir.trim() ? path.resolve(dataDir) : path.resolve('.story-pilot-data');
    this.getState = getState;
    this.mutate = mutate;
    this.logger = logger;
    this.now = now;
    this._previewSeq = 0;
    /** @type {Map<string, {preview: object, skillId: string|null, version: string, entry: string, files: Record<string,string>, scripts: string[]}>} */
    this.previews = new Map();
  }

  _nowIso() {
    try {
      const value = typeof this.now === 'function' ? this.now() : new Date();
      const date = value instanceof Date ? value : new Date(value);
      if (!Number.isNaN(date.getTime())) return date.toISOString();
    } catch {
      /* fall through */
    }
    return new Date().toISOString();
  }

  _stateSkillState() {
    const state = typeof this.getState === 'function' ? this.getState() : null;
    return isPlainObject(state?.skillState) ? state.skillState : {};
  }

  _versionDir(skillId, version) {
    const safeVersion = String(version ?? '');
    if (!SKILL_VERSION_RE.test(safeVersion)) {
      throw new StoryPilotError('skill_version_not_found', `技能版本不合法：${safeVersion || '（空）'}`);
    }
    return path.join(this.dataDir, 'skills', skillId, safeVersion);
  }

  /**
   * Parse + validate an uploaded JSON package and return a preview; never throws for invalid
   * packages (invalid previews include errors and cannot be confirmed).
   */
  async previewUpload({ fileName, content } = {}) {
    void fileName;
    const errors = [];
    const warnings = [];
    let parsed = null;
    const rawContent = typeof content === 'string' ? content : '';
    try {
      parsed = JSON.parse(rawContent);
    } catch {
      errors.push('技能包不是合法的 JSON 文件');
    }
    let pkg = null;
    if (parsed !== null) {
      if (isPlainObject(parsed)) pkg = parsed;
      else errors.push('技能包必须是 JSON 对象');
    }

    const rawSkillId = typeof pkg?.skillId === 'string' ? pkg.skillId.trim() : '';
    const catalogEntry = getSkillCatalogEntry(rawSkillId);
    if (!rawSkillId || !catalogEntry) errors.push('skillId 不匹配：只能覆盖六个内置技能之一');

    const version = typeof pkg?.version === 'string' ? pkg.version.trim() : '';
    if (!SKILL_VERSION_RE.test(version)) errors.push('version 非法：需要语义化版本号，例如 1.4.0');

    const filesMap = {};
    const filesRaw = pkg?.files;
    if (!isPlainObject(filesRaw)) {
      errors.push('files 必须是以文件路径为键的对象');
    } else {
      for (const [rawPath, rawFileContent] of Object.entries(filesRaw)) {
        const normalizedPath = normalizeSkillFilePath(rawPath);
        if (!normalizedPath) {
          errors.push(`文件路径不合法：${rawPath}`);
          continue;
        }
        if (typeof rawFileContent !== 'string') {
          errors.push(`文件内容必须是字符串：${normalizedPath}`);
          continue;
        }
        if (rawFileContent.length === 0) {
          errors.push(`文件内容不能为空：${normalizedPath}`);
          continue;
        }
        if (Object.prototype.hasOwnProperty.call(filesMap, normalizedPath)) {
          errors.push(`文件路径重复：${normalizedPath}`);
          continue;
        }
        filesMap[normalizedPath] = rawFileContent;
      }
    }
    if (Object.keys(filesMap).length === 0) errors.push('技能包至少需要一个文件');

    const rawEntry = typeof pkg?.entry === 'string' ? pkg.entry.trim() : '';
    const entry = rawEntry ? normalizeSkillFilePath(rawEntry) : '';
    if (!rawEntry) errors.push('缺少入口文件 entry');
    else if (!entry) errors.push(`入口文件路径不合法：${rawEntry}`);
    else if (!filesMap[entry] || !filesMap[entry].trim()) errors.push(`入口文件不存在或为空：${entry}`);

    const scripts = [];
    if (pkg?.scripts !== undefined) {
      if (!Array.isArray(pkg.scripts)) {
        errors.push('scripts 必须是字符串数组');
      } else {
        let badScript = false;
        for (const rawScript of pkg.scripts) {
          if (typeof rawScript !== 'string') {
            if (!badScript) errors.push('scripts 必须是字符串数组');
            badScript = true;
            continue;
          }
          const normalizedScript = normalizeSkillFilePath(rawScript);
          if (!normalizedScript) {
            errors.push(`脚本路径不合法：${rawScript}`);
            continue;
          }
          if (!scripts.includes(normalizedScript)) scripts.push(normalizedScript);
        }
        for (const script of scripts) {
          if (!filesMap[script]) errors.push(`脚本不存在：${script}`);
        }
      }
    }

    const currentUpload = catalogEntry ? currentUploadOf(this._stateSkillState(), catalogEntry.skillId) : null;
    const currentVersion = currentUpload
      ? String(currentUpload.version ?? catalogEntry.builtinVersion)
      : catalogEntry
        ? catalogEntry.builtinVersion
        : '—';
    const currentFiles = currentUpload
      ? isPlainObject(currentUpload.files)
        ? currentUpload.files
        : {}
      : catalogEntry
        ? BUILTIN_SKILL_FILES[catalogEntry.skillId]
        : {};

    const files = Object.entries(filesMap).map(([filePath, fileContent]) => {
      const before = currentFiles[filePath];
      const status = before === undefined ? 'added' : before === fileContent ? 'unchanged' : 'modified';
      return {
        path: filePath,
        size: fileContent.length,
        sha256: sha256Hex(fileContent),
        status,
        preview: fileContent.slice(0, SKILL_PREVIEW_LIMIT),
        executable: scripts.includes(filePath),
      };
    });
    const added = files.filter((file) => file.status === 'added').length;
    const modified = files.filter((file) => file.status === 'modified').length;
    const unchanged = files.filter((file) => file.status === 'unchanged').length;
    const diffSummary = [`新增 ${added} 个文件，修改 ${modified} 个文件，未变 ${unchanged} 个文件`];
    if (catalogEntry) diffSummary.push(`版本：v${currentVersion} → v${version || '未知'}`);
    if (scripts.length) diffSummary.push(`包含可执行脚本：${scripts.join('、')}（会被选定 Code Agent 执行）`);
    if (scripts.length) warnings.push('上传的技能内容会被选定 Code Agent 执行，请确认来源可信。');

    const contentSha256 = pkg
      ? packageContentSha({ skillId: catalogEntry?.skillId ?? rawSkillId, version, entry, files: filesMap, scripts })
      : sha256Hex(rawContent);
    const previewId = `preview-${++this._previewSeq}`;
    const preview = {
      previewId,
      skillId: catalogEntry?.skillId ?? 'story-clarify',
      skillName: catalogEntry?.name ?? '未知技能',
      version,
      currentVersion,
      files,
      scripts: [...scripts],
      diffSummary,
      valid: errors.length === 0,
      errors,
      warnings,
      requiresConfirmation: errors.length === 0,
      contentSha256,
    };
    this.previews.set(previewId, {
      preview,
      skillId: catalogEntry?.skillId ?? null,
      version,
      entry,
      files: { ...filesMap },
      scripts: [...scripts],
    });
    if (this.logger && typeof this.logger.info === 'function') {
      this.logger.info(
        `[feishu-story-pilot] skill preview ${previewId} ${catalogEntry?.skillId ?? rawSkillId} v${version || '?'} valid=${preview.valid}`,
      );
    }
    return preview;
  }

  /**
   * Install a previously previewed package: write files + package.json manifest, then update
   * `state.skillState[skillId]` (push history, set current).
   */
  async confirmUpload(previewId) {
    const stored = this.previews.get(previewId);
    if (!stored) throw new StoryPilotError('preview_not_found', '预览已失效，请重新选择技能包');
    const { preview } = stored;
    if (!preview.valid || !stored.skillId) {
      throw new StoryPilotError('invalid_skill_package', preview.errors.join('；'));
    }
    const skillId = stored.skillId;
    const version = stored.version;
    const at = this._nowIso();
    const skillDir = this._versionDir(skillId, version);
    try {
      for (const [filePath, fileContent] of Object.entries(stored.files)) {
        const absPath = path.resolve(skillDir, ...filePath.split('/'));
        const rootWithSep = `${skillDir}${path.sep}`;
        if (!absPath.startsWith(rootWithSep)) {
          throw new StoryPilotError('invalid_skill_package', `文件路径越出了技能目录：${filePath}`);
        }
        await writeTextAtomic(absPath, fileContent, stored.scripts.includes(filePath) ? { mode: 0o755 } : undefined);
      }
      const manifest = {
        schemaVersion: 1,
        skillId,
        version,
        entry: stored.entry,
        scripts: [...stored.scripts],
        files: Object.keys(stored.files)
          .sort()
          .map((filePath) => ({
            path: filePath,
            sha256: sha256Hex(stored.files[filePath]),
            size: stored.files[filePath].length,
          })),
        contentSha256: preview.contentSha256,
        installedAt: at,
      };
      await writeJsonAtomic(path.join(skillDir, 'package.json'), manifest);
    } catch (error) {
      if (error instanceof StoryPilotError) throw error;
      throw new StoryPilotError(
        'skill_install_failed',
        `技能包写入失败：${error instanceof Error ? error.message : String(error)}`,
        {
          cause: error,
        },
      );
    }

    const historyEntry = { version, sha256: preview.contentSha256, files: { ...stored.files }, at };
    const views = await this.mutate((draft) => {
      if (!isPlainObject(draft)) return null;
      if (!isPlainObject(draft.skillState)) draft.skillState = {};
      const existing = isPlainObject(draft.skillState[skillId])
        ? draft.skillState[skillId]
        : { current: null, history: [] };
      const history = Array.isArray(existing.history) ? [...existing.history] : [];
      history.push({ ...historyEntry, files: { ...historyEntry.files } });
      draft.skillState[skillId] = {
        current: { ...historyEntry, files: { ...historyEntry.files } },
        history,
      };
      return listSkillViews(draft.skillState);
    });
    this.previews.delete(previewId);
    return Array.isArray(views) ? views : listSkillViews(this._stateSkillState());
  }

  /** Restore the built-in version as current; upload history is kept. */
  async restoreDefault(skillId) {
    assertKnownSkill(skillId);
    const views = await this.mutate((draft) => {
      if (!isPlainObject(draft)) return null;
      if (!isPlainObject(draft.skillState)) draft.skillState = {};
      const existing = isPlainObject(draft.skillState[skillId])
        ? draft.skillState[skillId]
        : { current: null, history: [] };
      draft.skillState[skillId] = {
        current: null,
        history: Array.isArray(existing.history) ? existing.history : [],
      };
      return listSkillViews(draft.skillState);
    });
    return Array.isArray(views) ? views : listSkillViews(this._stateSkillState());
  }

  /** Roll back the latest upload so the previous upload becomes current. */
  async rollback(skillId) {
    assertKnownSkill(skillId);
    const views = await this.mutate((draft) => {
      if (!isPlainObject(draft)) return null;
      if (!isPlainObject(draft.skillState)) draft.skillState = {};
      const existing = isPlainObject(draft.skillState[skillId]) ? draft.skillState[skillId] : null;
      const history = existing && Array.isArray(existing.history) ? [...existing.history] : [];
      if (!existing || !isPlainObject(existing.current) || history.length < 2) {
        throw new StoryPilotError('no_previous_version', '没有可回退的上一覆盖版本');
      }
      history.pop();
      const previous = history[history.length - 1];
      if (!isPlainObject(previous)) throw new StoryPilotError('no_previous_version', '没有可回退的上一覆盖版本');
      draft.skillState[skillId] = { current: { ...previous }, history };
      return listSkillViews(draft.skillState);
    });
    return Array.isArray(views) ? views : listSkillViews(this._stateSkillState());
  }

  /**
   * Read the effective (or a specific) skill version.
   * Version precedence: current upload → upload history → built-in → installed package on disk.
   */
  async read(skillId, version) {
    assertKnownSkill(skillId);
    const state = this._stateSkillState();
    const entry = isPlainObject(state[skillId]) ? state[skillId] : {};
    const current = isPlainObject(entry.current) ? entry.current : null;
    const history = Array.isArray(entry.history) ? entry.history : [];
    const catalog = getSkillCatalogEntry(skillId);
    const builtin = () => ({
      skillId,
      version: catalog.builtinVersion,
      source: 'builtin',
      files: toFileArray(BUILTIN_SKILL_FILES[skillId]),
    });
    const fromUpload = (upload) => ({
      skillId,
      version: String(upload.version ?? ''),
      source: 'upload',
      files: toFileArray(upload.files),
    });

    if (version === undefined || version === null || String(version).trim() === '') {
      return current ? fromUpload(current) : builtin();
    }
    const requested = String(version).trim();
    if (current && String(current.version ?? '') === requested) return fromUpload(current);
    const hit = [...history].reverse().find((item) => isPlainObject(item) && String(item.version ?? '') === requested);
    if (hit) return fromUpload(hit);
    if (requested === catalog.builtinVersion) return builtin();
    const fromDisk = await this._readFromDisk(skillId, requested);
    if (fromDisk) return fromDisk;
    throw new StoryPilotError('skill_version_not_found', `未找到技能 ${skillId} 的版本 ${requested}`);
  }

  /** Disk fallback: read an installed package after registry state was lost/reset. */
  async _readFromDisk(skillId, version) {
    if (!SKILL_VERSION_RE.test(String(version ?? ''))) return null;
    const dir = path.join(this.dataDir, 'skills', skillId, String(version));
    const manifest = await readJsonSafe(path.join(dir, 'package.json'), { backupCorrupt: false });
    const data = manifest.data;
    if (!isPlainObject(data) || data.skillId !== skillId || String(data.version ?? '') !== String(version)) return null;
    const files = [];
    if (Array.isArray(data.files)) {
      for (const item of data.files) {
        const filePath = normalizeSkillFilePath(item?.path);
        if (!filePath) continue;
        try {
          const fileContent = await fs.readFile(path.join(dir, ...filePath.split('/')), 'utf8');
          files.push({ path: filePath, content: fileContent });
        } catch {
          /* missing file: skip it */
        }
      }
    }
    if (!files.length) return null;
    return { skillId, version: String(version), source: 'upload', files };
  }
}
