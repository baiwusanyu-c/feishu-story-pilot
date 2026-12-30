/**
 * `.pilot-log` persistence — machine-readable records of every iteration stage/task round.
 *
 * Layout (per iteration):
 *   <project>/.pilot-log/<YYYY-MM-DD>_id_<workItemId>[_r<revision>]/
 *       iteration.json
 *       stages/<stageKey>/round-<nn>.json
 *       tasks/task-<nn>/round-<nn>.json
 *       artifacts/index.json
 *       external.json
 *       notifications.json
 *
 * Every JSON document carries `schemaVersion` and is redacted before it reaches disk or the UI.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { StoryPilotError } from './errors.js';
import { isValidPilotLogDir } from './config.js';
import { writeJsonAtomic, writeTextAtomic } from './util/jsonfile.js';

export const LOG_SCHEMA_VERSION = 1;
export const STAGE_KEYS = Object.freeze([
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
]);

const SECRET_KEY_PATTERN = /authorization|cookie|token|secret|password|api[_-]?key/i;
const BEARER_PATTERN = /Bearer\s+[A-Za-z0-9._~+/=-]+/gi;

export class LogValidationError extends Error {
  constructor(message, errors = []) {
    super(message);
    this.name = 'LogValidationError';
    this.code = 'invalid_log';
    /** @type {string[]} */
    this.errors = Array.isArray(errors) ? errors : [];
  }
}

/* ------------------------------------------------------------------ naming / sanitising */

function sanitizeWorkItemId(value) {
  const cleaned = String(value ?? '')
    .trim()
    .replace(/[^A-Za-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return cleaned || 'unknown';
}

function normalizeLogDate(date) {
  if (date === undefined || date === null || (typeof date === 'string' && date.trim() === '')) {
    return new Date().toISOString().slice(0, 10);
  }
  if (date instanceof Date && !Number.isNaN(date.getTime())) return date.toISOString().slice(0, 10);
  if (typeof date === 'string') {
    const trimmed = date.trim();
    const match = /^(\d{4}-\d{2}-\d{2})/.exec(trimmed);
    if (match) {
      const parsed = new Date(`${match[1]}T00:00:00Z`);
      if (!Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === match[1]) return match[1];
    }
    const parsed = new Date(trimmed);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString().slice(0, 10);
  }
  throw new StoryPilotError('invalid_log_date', '日志日期必须是 YYYY-MM-DD 或可解析的日期');
}

/**
 * Iteration log directory name: `<YYYY-MM-DD>_id_<workItemId>` (+ `_r<n>` for revision > 1).
 * The work-item id is sanitized so it can never escape the log root.
 */
export function logDirName({ date, workItemId, revision = 1 } = {}) {
  const day = normalizeLogDate(date);
  const id = sanitizeWorkItemId(workItemId);
  const rev = typeof revision === 'string' && revision.trim() !== '' ? Number(revision) : revision;
  const suffix = typeof rev === 'number' && Number.isFinite(rev) && Math.trunc(rev) > 1 ? `_r${Math.trunc(rev)}` : '';
  return `${day}_id_${id}${suffix}`;
}

function pad2(value) {
  return String(value).padStart(2, '0');
}

function normalizeRound(round) {
  const n = typeof round === 'string' && round.trim() !== '' ? Number(round) : round;
  if (typeof n !== 'number' || !Number.isFinite(n) || !Number.isInteger(n) || n < 1) {
    throw new StoryPilotError('invalid_round', 'round 必须是从 1 开始的正整数');
  }
  return n;
}

/** Normalize a task number/id (`'T-02'`, `2`, `'task-02'`) to its `task-<nn>` token. */
export function normalizeTaskNumber(taskNumberOrId) {
  const raw = String(taskNumberOrId ?? '').trim();
  if (!raw) throw new StoryPilotError('invalid_task_id', '任务编号不能为空');
  const stripped = raw.replace(/^task[-_ ]?/i, '').replace(/^T[-_ ]?/i, '');
  if (/^\d+$/.test(stripped)) return stripped.padStart(2, '0');
  const safe = stripped
    .replace(/[^A-Za-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  if (!safe) throw new StoryPilotError('invalid_task_id', `任务编号不合法：${raw}`);
  return safe;
}

function assertStageKey(stageKey) {
  const key = String(stageKey ?? '').trim();
  if (!STAGE_KEYS.includes(key)) {
    throw new StoryPilotError('invalid_stage_key', `未知阶段：${key || '（空）'}`);
  }
  return key;
}

/* ------------------------------------------------------------------ redaction */

function redactString(value, secrets) {
  let text = value.replace(BEARER_PATTERN, 'Bearer ***');
  for (const secret of secrets) {
    if (secret && typeof secret === 'string' && secret.length >= 6) text = text.split(secret).join('***');
  }
  return text;
}

/**
 * Deep-redact secret-like keys and Bearer tokens from a JSON-ish value. Never throws; circular
 * references become `'[Circular]'`.
 */
export function redactSecrets(value, extraSecrets = []) {
  const secrets = Array.isArray(extraSecrets)
    ? extraSecrets.filter((item) => typeof item === 'string' && item.length >= 6)
    : [];
  try {
    const seen = new WeakSet();
    const walk = (input) => {
      if (input === null || input === undefined) return input;
      if (typeof input === 'string') return redactString(input, secrets);
      if (typeof input !== 'object') return input;
      if (input instanceof Date) return input.toISOString();
      if (seen.has(input)) return '[Circular]';
      seen.add(input);
      if (Array.isArray(input)) return input.map((item) => walk(item));
      const output = {};
      for (const [key, item] of Object.entries(input)) {
        output[key] = SECRET_KEY_PATTERN.test(key) ? '***' : walk(item);
      }
      return output;
    };
    return walk(value);
  } catch {
    return '[REDACTED]';
  }
}

/* ------------------------------------------------------------------ validation */

function hasId(value) {
  if (typeof value === 'number') return Number.isFinite(value);
  return typeof value === 'string' && value.trim() !== '';
}

/**
 * Validate a pilot-log document. Throws LogValidationError (with `.errors`) on failure and
 * returns `{ok:true, errors:[]}` on success. Extra fields are allowed.
 */
export function validateLogDoc(doc) {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    throw new LogValidationError('日志文档必须是 JSON 对象', ['日志文档必须是 JSON 对象']);
  }
  const errors = [];
  if (typeof doc.schemaVersion !== 'number' || !Number.isFinite(doc.schemaVersion) || doc.schemaVersion < 1) {
    errors.push('schemaVersion 缺失或非法');
  }
  if (!hasId(doc.storyId)) errors.push('storyId 缺失');
  if (!hasId(doc.iterationId)) errors.push('iterationId 缺失');
  const hasStage = doc.stageKey !== undefined && doc.stageKey !== null && String(doc.stageKey).trim() !== '';
  const hasTask = doc.taskId !== undefined && doc.taskId !== null && String(doc.taskId).trim() !== '';
  if (!hasStage && !hasTask) errors.push('必须提供 stageKey 或 taskId');
  if (hasStage && !STAGE_KEYS.includes(String(doc.stageKey))) errors.push(`stageKey 非法：${String(doc.stageKey)}`);
  if (!Number.isInteger(doc.round) || doc.round < 0) errors.push('round 必须是非负整数');
  if (typeof doc.status !== 'string' || doc.status.trim() === '') errors.push('status 缺失');
  if (typeof doc.startedAt !== 'string' || doc.startedAt.trim() === '') errors.push('startedAt 缺失');
  if (!Object.prototype.hasOwnProperty.call(doc, 'finishedAt')) {
    errors.push('finishedAt 缺失（运行中请显式写 null）');
  } else if (doc.finishedAt !== null && (typeof doc.finishedAt !== 'string' || doc.finishedAt.trim() === '')) {
    errors.push('finishedAt 必须是 ISO 字符串或 null');
  }
  if (!Array.isArray(doc.skillRefs)) {
    errors.push('skillRefs 必须是数组');
  } else {
    doc.skillRefs.forEach((ref, index) => {
      if (!ref || typeof ref !== 'object' || Array.isArray(ref)) {
        errors.push(`skillRefs[${index}] 必须是对象`);
        return;
      }
      for (const key of ['skillId', 'version', 'source', 'sha256']) {
        if (typeof ref[key] !== 'string' || ref[key].trim() === '') {
          errors.push(`skillRefs[${index}].${key} 缺失`);
        }
      }
    });
  }
  if (!Array.isArray(doc.evidence)) errors.push('evidence 必须是数组');
  if (doc.error === undefined || (doc.error !== null && typeof doc.error !== 'string')) {
    errors.push('error 必须是字符串或 null');
  }
  if (errors.length) throw new LogValidationError(`日志文档校验失败：${errors.join('；')}`, errors);
  return { ok: true, errors: [] };
}

/* ------------------------------------------------------------------ path helpers */

function normalizeRelativeLogPath(value, label = '日志路径') {
  const raw = String(value ?? '')
    .trim()
    .replace(/\\/g, '/');
  if (!raw || raw.includes('\0') || raw.startsWith('/') || /^[A-Za-z]:/.test(raw)) {
    throw new StoryPilotError('invalid_path', `${label}不能是绝对路径，也不能包含 ..。`);
  }
  const parts = [];
  for (const segment of raw.split('/')) {
    if (!segment || segment === '.') continue;
    if (segment === '..') throw new StoryPilotError('invalid_path', `${label}不能是绝对路径，也不能包含 ..。`);
    parts.push(segment);
  }
  if (!parts.length) throw new StoryPilotError('invalid_path', `${label}不能为空。`);
  return parts.join('/');
}

/* ------------------------------------------------------------------ store */

/**
 * File-backed `.pilot-log` store. All JSON writes are redacted, stamped with `schemaVersion`
 * (default 1) and written atomically.
 */
export class PilotLogStore {
  constructor({ pilotLogDir = '.pilot-log', logger = null, now = () => new Date() } = {}) {
    const cleaned =
      typeof pilotLogDir === 'string'
        ? pilotLogDir.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '')
        : '';
    this.pilotLogDir = cleaned && isValidPilotLogDir(cleaned) ? cleaned : '.pilot-log';
    this.logger = logger;
    this.now = now;
  }

  /** Absolute `.pilot-log` root for a project. */
  logRoot(projectPath) {
    return path.resolve(String(projectPath ?? ''), this.pilotLogDir);
  }

  _resolve(projectPath, dirName, relPath) {
    if (typeof projectPath !== 'string' || projectPath.trim() === '') {
      throw new StoryPilotError('invalid_path', '项目路径不能为空。');
    }
    const dir = normalizeRelativeLogPath(dirName, '日志目录名');
    const rel = normalizeRelativeLogPath(relPath, '日志路径');
    const root = this.logRoot(projectPath);
    const abs = path.resolve(root, ...dir.split('/'), ...rel.split('/'));
    const rootWithSep = root.endsWith(path.sep) ? root : `${root}${path.sep}`;
    if (abs !== root && !abs.startsWith(rootWithSep)) {
      throw new StoryPilotError('invalid_path', `日志路径越出了 ${this.pilotLogDir} 目录。`);
    }
    return { root, abs, dir, rel, displayPath: `${this.pilotLogDir}/${dir}/${rel}` };
  }

  async _writeJson(projectPath, dirName, relPath, doc) {
    let payload;
    if (doc && typeof doc === 'object' && !Array.isArray(doc)) payload = { ...doc };
    else payload = { value: doc ?? null };
    if (payload.schemaVersion === undefined) payload.schemaVersion = LOG_SCHEMA_VERSION;
    const redacted = redactSecrets(payload);
    const { abs, displayPath } = this._resolve(projectPath, dirName, relPath);
    await writeJsonAtomic(abs, redacted);
    return { path: displayPath, absPath: abs };
  }

  /** Ensure `<pilotLogDir>/` is present in the project's `.gitignore`. Idempotent. */
  async ensureGitignore(projectPath) {
    if (typeof projectPath !== 'string' || projectPath.trim() === '') {
      throw new StoryPilotError('invalid_path', '项目路径不能为空。');
    }
    const ignorePath = path.join(projectPath, '.gitignore');
    let text = '';
    try {
      text = await fs.readFile(ignorePath, 'utf8');
    } catch (error) {
      if (!error || (error.code !== 'ENOENT' && error.code !== 'ENOTDIR')) throw error;
    }
    const normalized = new Set(
      text
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => line.replace(/^\/+|\/+$/g, '').replace(/^\.\//, ''))
        .filter(Boolean),
    );
    const dirToken = this.pilotLogDir.replace(/^\/+|\/+$/g, '').replace(/^\.\//, '');
    if (normalized.has(dirToken)) return { changed: false, reason: 'already-ignored' };
    const addition = `${this.pilotLogDir}/`;
    const next = text.length === 0 ? `${addition}\n` : `${text}${text.endsWith('\n') ? '' : '\n'}${addition}\n`;
    await writeTextAtomic(ignorePath, next);
    return { changed: true, reason: 'appended' };
  }

  /** Write `<dir>/iteration.json`. */
  async writeIteration(projectPath, dirName, doc) {
    return this._writeJson(projectPath, dirName, 'iteration.json', doc);
  }

  /** Write `<dir>/stages/<stageKey>/round-<nn>.json`. */
  async writeStageRound(projectPath, dirName, stageKey, round, doc) {
    const key = assertStageKey(stageKey);
    const roundNo = normalizeRound(round);
    return this._writeJson(projectPath, dirName, `stages/${key}/round-${pad2(roundNo)}.json`, doc);
  }

  /** Write `<dir>/tasks/task-<nn>/round-<nn>.json` (accepts `'T-02'` or `2`). */
  async writeTaskRound(projectPath, dirName, taskNumberOrId, round, doc) {
    const taskToken = normalizeTaskNumber(taskNumberOrId);
    const roundNo = normalizeRound(round);
    return this._writeJson(projectPath, dirName, `tasks/task-${taskToken}/round-${pad2(roundNo)}.json`, doc);
  }

  /** Write `<dir>/artifacts/index.json`. */
  async writeArtifactsIndex(projectPath, dirName, doc) {
    return this._writeJson(projectPath, dirName, 'artifacts/index.json', doc);
  }

  /** Write `<dir>/external.json`. */
  async writeExternal(projectPath, dirName, doc) {
    return this._writeJson(projectPath, dirName, 'external.json', doc);
  }

  /** Write `<dir>/notifications.json` (array wrapped as `{notifications:[...]}`). */
  async writeNotifications(projectPath, dirName, records) {
    const payload = Array.isArray(records)
      ? { notifications: records }
      : records && typeof records === 'object'
        ? { ...records }
        : { records: records ?? null };
    return this._writeJson(projectPath, dirName, 'notifications.json', payload);
  }

  /**
   * Read a log file relative to the iteration directory. Rejects absolute paths and `..`.
   * JSON content is parsed, redacted and pretty-printed; missing files return `exists:false`.
   */
  async read(projectPath, dirName, relPath = 'iteration.json') {
    const { abs, displayPath, rel } = this._resolve(projectPath, dirName, relPath);
    const format = rel.toLowerCase().endsWith('.json') ? 'json' : 'text';
    let text;
    try {
      text = await fs.readFile(abs, 'utf8');
    } catch (error) {
      if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR' || error.code === 'EISDIR')) {
        return { path: displayPath, content: '', format, exists: false };
      }
      throw error;
    }
    if (format === 'json') {
      try {
        const parsed = JSON.parse(text);
        return { path: displayPath, content: JSON.stringify(redactSecrets(parsed), null, 2), format, exists: true };
      } catch {
        return { path: displayPath, content: redactSecrets(text), format, exists: true };
      }
    }
    return { path: displayPath, content: redactSecrets(text), format, exists: true };
  }

  /** Convenience: read `<dir>/iteration.json`. */
  async readIteration(projectPath, dirName) {
    return this.read(projectPath, dirName, 'iteration.json');
  }

  /** List stage round files (optionally for one stage), sorted by stage order then round. */
  async listStageRounds(projectPath, dirName, stageKey = null) {
    const dir = normalizeRelativeLogPath(dirName, '日志目录名');
    const keys = stageKey ? [assertStageKey(stageKey)] : [...STAGE_KEYS];
    const stagesRoot = path.join(this.logRoot(projectPath), ...dir.split('/'), 'stages');
    const results = [];
    for (const key of keys) {
      let names;
      try {
        names = await fs.readdir(path.join(stagesRoot, key));
      } catch (error) {
        if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) continue;
        throw error;
      }
      for (const name of names.sort()) {
        const match = /^round-(\d+)\.json$/.exec(name);
        if (!match) continue;
        results.push({
          stageKey: key,
          round: Number(match[1]),
          path: `${this.pilotLogDir}/${dir}/stages/${key}/${name}`,
        });
      }
    }
    return results;
  }
}
