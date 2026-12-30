/**
 * Credential storage for feishu-story-pilot.
 *
 * Five connectors share one store (`feishuProject`, `feishuDoc`, `apifox`, `yunxiao`, `github`).
 * Per kind there are two storage modes:
 *   - dsh  : DSH credential store via `ctx.credentials` records (default, system-encrypted),
 *            record key `feishu-story-pilot:<kind>`, value `{ kind: 'api-key', key: <secret> }`.
 *            When the Host has no credentials service the same value is kept in the protected
 *            local file `<dataDir>/secrets/credentials.json` (0600 where the OS allows).
 *   - file : a user-chosen JSON file written with restrictive permissions, holding
 *            `{ "<kind>": "<secret>" }` (a shared file can hold several kinds). Only the
 *            reference path is remembered, never the secret value.
 *
 * The registry stores only non-secret metadata: tail (last 4), storageMode, filePath, verify
 * fields. Secret values never appear in the registry, logs, error messages or config.
 *
 * `read(kind)` without an explicit meta override resolves the mode from (in order) the optional
 * registry meta object, the in-memory mode map, and the tiny `<dataDir>/secrets/credential-modes.json`
 * reference file, so file mode keeps working across a Host restart.
 */
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { StoryPilotError, credentialTail, errorMessage } from './errors.js';
import { writeJsonAtomic } from './util/jsonfile.js';
import { DEFAULT_DATA_DIR, DEFAULT_GLOBAL_MCP_SERVERS, DEFAULT_GLOBAL_SECRETS } from './config.js';

export const CREDENTIAL_KINDS = Object.freeze(['feishuProject', 'feishuDoc', 'apifox', 'yunxiao', 'github']);

export const CREDENTIAL_LABELS = Object.freeze({
  feishuProject: '飞书项目',
  feishuDoc: '飞书云文档',
  apifox: 'Apifox MCP',
  yunxiao: '云效 Codeup',
  github: 'GitHub',
});

/** DSH credential record key per connector kind. */
export const DSH_KEY_BY_KIND = Object.freeze(
  Object.fromEntries(CREDENTIAL_KINDS.map((kind) => [kind, `feishu-story-pilot:${kind}`])),
);

export { credentialTail };

export function isCredentialKind(kind) {
  return CREDENTIAL_KINDS.includes(kind);
}

export function assertCredentialKind(kind) {
  if (!isCredentialKind(kind)) {
    throw new StoryPilotError('invalid_credential', `未知的凭证类型：${String(kind)}`);
  }
  return kind;
}

export function dshKeyFor(kind) {
  return DSH_KEY_BY_KIND[assertCredentialKind(kind)];
}

/** Non-secret state for one connector (mirrors ConnectorState in the client contract). */
export function defaultCredentialState() {
  return {
    tail: null,
    storageMode: null,
    filePath: null,
    accountLabel: null,
    verifiedAt: null,
    status: 'unconfigured',
    message: null,
    apiOk: null,
    gitPushOk: null,
    detail: null,
  };
}

export function defaultCredentialMeta() {
  const out = {};
  for (const kind of CREDENTIAL_KINDS) out[kind] = defaultCredentialState();
  return out;
}

/* ------------------------------------------------------------------ global MCP import helpers */

function firstString(...values) {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

function envTokenFrom(env) {
  return firstString(env?.FEISHU_MCP_TOKEN, env?.FEISHU_STORY_PILOT_FEISHU_TOKEN, env?.FEISHU_STORY_PILOT_TOKEN);
}

function resolvePlaceholder(raw, secrets, env) {
  const text = String(raw ?? '').trim();
  const match = /^\$\{(?:secret|env):([^}]+)\}$/.exec(text);
  if (!match) return text;
  const name = match[1].trim();
  if (text.startsWith('${env:')) return String(env?.[name] ?? '').trim();
  const secretObj = secrets && typeof secrets === 'object' ? secrets : {};
  if (typeof secretObj[name] === 'string') return secretObj[name].trim();
  if (secretObj.secrets && typeof secretObj.secrets[name] === 'string') return secretObj.secrets[name].trim();
  return '';
}

/** Collect `[name, config]` server entries from the global servers.json shapes. */
function collectServerEntries(servers) {
  const entries = [];
  if (!servers || typeof servers !== 'object') return entries;
  const push = (list) => {
    if (Array.isArray(list)) {
      for (const item of list) {
        if (item && typeof item === 'object') {
          entries.push([String(item.name ?? item.id ?? item.key ?? ''), item]);
        }
      }
    } else if (list && typeof list === 'object') {
      entries.push(...Object.entries(list));
    }
  };
  push(servers.servers);
  push(servers.mcpServers);
  if (Array.isArray(servers)) push(servers);
  if (!entries.length && !Array.isArray(servers)) {
    // Tolerate a flat `{ "<name>": <serverConfig> }` map as well.
    for (const [key, value] of Object.entries(servers)) {
      if (value && typeof value === 'object' && !Array.isArray(value)) entries.push([key, value]);
    }
  }
  return entries;
}

function xMcpTokenFromConfig(cfg, secrets, env) {
  let raw = '';
  const headers = cfg.headers;
  if (headers && typeof headers === 'object' && !Array.isArray(headers)) {
    for (const [key, value] of Object.entries(headers)) {
      if (key.toLowerCase() === 'x-mcp-token') raw = String(value ?? '');
    }
  } else if (Array.isArray(headers)) {
    for (const item of headers) {
      if (item && /^x-mcp-token$/i.test(String(item.name ?? item.key ?? ''))) raw = String(item.value ?? '');
    }
  } else if (typeof headers === 'string') {
    const match = /x-mcp-token\s*[:=]\s*([^\s,}]+)/i.exec(headers);
    if (match) raw = match[1];
  }
  if (!raw && typeof cfg.token === 'string') raw = cfg.token;
  if (!raw && cfg.env && typeof cfg.env === 'object') {
    for (const [key, value] of Object.entries(cfg.env)) {
      if (/^x[-_]?mcp[-_]?token$/i.test(key)) raw = String(value ?? '');
    }
  }
  return raw ? resolvePlaceholder(raw, secrets, env) : '';
}

/**
 * Extract the Feishu Project MCP token from the global config objects.
 * `servers.json` entries carry `headers["X-Mcp-Token"]: "${secret:feishuMcpToken}"`, which is
 * resolved from `local/secrets.json`; `${env:NAME}` placeholders and an `FEISHU_MCP_TOKEN` env
 * override are supported too.
 *
 * @returns {{token:string, source:'env'|'global-mcp'|'secrets', serverName:string|null}|null}
 */
export function extractGlobalFeishuToken({ servers, secrets, env = {} } = {}) {
  const envToken = envTokenFrom(env);
  if (envToken) return { token: envToken, source: 'env', serverName: null };

  const secretObj = secrets && typeof secrets === 'object' ? secrets : {};
  const findSecret = (name) => {
    const direct = name.startsWith('secret:') ? name.slice('secret:'.length) : name;
    if (typeof secretObj[direct] === 'string' && secretObj[direct].trim()) return secretObj[direct].trim();
    if (secretObj.secrets && typeof secretObj.secrets[direct] === 'string' && secretObj.secrets[direct].trim()) {
      return secretObj.secrets[direct].trim();
    }
    return '';
  };

  for (const [name, cfg] of collectServerEntries(servers)) {
    if (!cfg || typeof cfg !== 'object') continue;
    const isFeishu = /feishu|meego/i.test(name) || /project\.feishu\.cn/i.test(String(cfg.url ?? ''));
    if (!isFeishu) continue;
    const resolved = xMcpTokenFromConfig(cfg, secretObj, env);
    if (resolved && resolved.length >= 8) return { token: resolved, source: 'global-mcp', serverName: name || null };
  }

  for (const name of ['feishuMcpToken', 'feishu_mcp_token', 'FEISHU_MCP_TOKEN']) {
    const value = findSecret(name);
    if (value && value.length >= 8) return { token: value, source: 'secrets', serverName: null };
  }
  return null;
}

/** Resolve one Lark/Feishu self-built app credential from a global MCP server entry. */
function larkAppFromConfig(cfg, secrets, env) {
  let appId = '';
  let appSecret = '';
  const envMap = cfg && cfg.env && typeof cfg.env === 'object' && !Array.isArray(cfg.env) ? cfg.env : {};
  for (const [key, raw] of Object.entries(envMap)) {
    const value = resolvePlaceholder(raw, secrets, env);
    if (!value) continue;
    if (/^(?:lark_?app_?id|feishu_?app_?id|app_?id)$/i.test(key)) appId = firstString(appId, value);
    if (/^(?:lark_?app_?secret|feishu_?app_?secret|app_?secret)$/i.test(key)) appSecret = firstString(appSecret, value);
  }
  const args = Array.isArray(cfg?.args) ? cfg.args.map((item) => String(item ?? '')) : [];
  for (let index = 0; index < args.length; index += 1) {
    const flag = args[index];
    if (!appId && /^(?:-a|--app-id|--appId)$/i.test(flag)) appId = resolvePlaceholder(args[index + 1], secrets, env);
    if (!appSecret && /^(?:-s|--app-secret|--appSecret)$/i.test(flag)) {
      appSecret = resolvePlaceholder(args[index + 1], secrets, env);
    }
  }
  if (!appId && cfg?.appId !== undefined) appId = resolvePlaceholder(cfg.appId, secrets, env);
  if (!appId && cfg?.app_id !== undefined) appId = resolvePlaceholder(cfg.app_id, secrets, env);
  if (!appSecret && cfg?.appSecret !== undefined) appSecret = resolvePlaceholder(cfg.appSecret, secrets, env);
  if (!appSecret && cfg?.app_secret !== undefined) appSecret = resolvePlaceholder(cfg.app_secret, secrets, env);
  return appId && appSecret ? { appId, appSecret } : null;
}

/**
 * Extract Feishu Open Platform app credentials from the global OpenAPI MCP config.
 * Supports both the official `lark-mcp` stdio server (`env.APP_ID` / `env.APP_SECRET`,
 * `-a` / `-s` args) and `${secret:...}` placeholders resolved from local/secrets.json.
 *
 * @returns {{appId:string, appSecret:string, source:'env'|'global-mcp'|'secrets', serverName:string|null}|null}
 */
export function extractGlobalLarkApp({ servers, secrets, env = {} } = {}) {
  const envAppId = firstString(env?.LARK_APP_ID, env?.FEISHU_APP_ID, env?.APP_ID);
  const envAppSecret = firstString(env?.LARK_APP_SECRET, env?.FEISHU_APP_SECRET, env?.APP_SECRET);
  if (envAppId && envAppSecret) {
    return { appId: envAppId, appSecret: envAppSecret, source: 'env', serverName: null };
  }

  const secretObj = secrets && typeof secrets === 'object' ? secrets : {};
  const findSecret = (name) => {
    if (typeof secretObj[name] === 'string' && secretObj[name].trim()) return secretObj[name].trim();
    if (secretObj.secrets && typeof secretObj.secrets[name] === 'string' && secretObj.secrets[name].trim()) {
      return secretObj.secrets[name].trim();
    }
    return '';
  };

  for (const [name, cfg] of collectServerEntries(servers)) {
    if (!cfg || typeof cfg !== 'object') continue;
    const haystack = [name, cfg.command, cfg.url, Array.isArray(cfg.args) ? cfg.args.join(' ') : '', cfg.purpose]
      .filter(Boolean)
      .join(' ');
    if (!/lark|larksuite|feishu|openapi/i.test(haystack)) continue;
    const parsed = larkAppFromConfig(cfg, secretObj, env);
    if (parsed) return { ...parsed, source: 'global-mcp', serverName: name || null };
  }

  const pairs = [
    ['larkAppId', 'larkAppSecret'],
    ['lark_app_id', 'lark_app_secret'],
    ['LARK_APP_ID', 'LARK_APP_SECRET'],
    ['feishuAppId', 'feishuAppSecret'],
    ['FEISHU_APP_ID', 'FEISHU_APP_SECRET'],
  ];
  for (const [idKey, secretKey] of pairs) {
    const appId = findSecret(idKey);
    const appSecret = findSecret(secretKey);
    if (appId && appSecret) return { appId, appSecret, source: 'secrets', serverName: null };
  }
  return null;
}

/* ------------------------------------------------------------------------------- store */

/** Read a `{ "<kind>": value }` / `{ kind, value }` / `{ credentials: { <kind>: value } }` shape. */
function extractSecret(obj, kind) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  if (typeof obj[kind] === 'string' && obj[kind].trim()) return obj[kind];
  if (obj.kind === kind && typeof obj.value === 'string' && obj.value.trim()) return obj.value;
  if (
    obj.credentials &&
    typeof obj.credentials === 'object' &&
    typeof obj.credentials[kind] === 'string' &&
    obj.credentials[kind].trim()
  ) {
    return obj.credentials[kind];
  }
  if (obj.kind === undefined && typeof obj.value === 'string' && obj.value.trim()) return obj.value;
  return null;
}

/** Detect obvious template values in a global config instead of treating them as real credentials. */
export function looksLikePlaceholderCredential(value) {
  const text = String(value ?? '').trim();
  if (!text) return true;
  return /^(?:replace|placeholder|change[_-]?me|your[_-]|example|todo|dummy|fake)/i.test(text) || /^<.*>$/.test(text);
}

export class CredentialStore {
  /**
   * @param {object} [options]
   * @param {string} [options.dataDir]                  plugin data dir (local fallback lives under `<dataDir>/secrets/`)
   * @param {object|null} [options.credentials]         DSH `ctx.credentials` adapter (readRecord/modifyRecord/deleteRecord)
   * @param {object|null} [options.dshCredentials]      legacy alias for `credentials`
   * @param {object} [options.config]                   resolved plugin config (global MCP file paths)
   * @param {Record<string,string|undefined>} [options.env] env used for token placeholders; defaults to process.env
   * @param {object|null} [options.logger]              reserved for parity with the other stores
   * @param {object|null} [options.meta]                optional registry credentialMeta object (mutated best-effort)
   */
  constructor({
    dataDir = null,
    credentials = null,
    dshCredentials = null,
    config = null,
    env = process.env,
    logger = null,
    meta = null,
    fsImpl = fs,
    fsSyncImpl = fsSync,
    secretFilePath = null,
  } = {}) {
    const cfg = config && typeof config === 'object' ? config : {};
    this.dsh = credentials ?? dshCredentials ?? null;
    this.dataDir = dataDir || cfg.dataDir || DEFAULT_DATA_DIR;
    this.config = cfg;
    this.env = env && typeof env === 'object' ? env : {};
    this.logger = logger;
    this.meta = meta && typeof meta === 'object' ? meta : null;
    this.fs = fsImpl;
    this.fsSync = fsSyncImpl;
    this.globalMcpServersFile = cfg.globalMcpServersFile || DEFAULT_GLOBAL_MCP_SERVERS;
    this.globalSecretsFile = cfg.globalSecretsFile || DEFAULT_GLOBAL_SECRETS;
    this.secretFilePath =
      secretFilePath || cfg.secretFilePathDefault || path.join(this.dataDir, 'secrets', 'credentials.json');
    this.modesFile = path.join(this.dataDir, 'secrets', 'credential-modes.json');
    /** @type {Map<string, {storageMode:'dsh'|'file', filePath:string|null}>} */
    this._modes = new Map();
    this._modesLoaded = false;
  }

  /** Metadata object for a kind when the store was given the registry's credentialMeta. */
  metaFor(kind) {
    assertCredentialKind(kind);
    if (!this.meta) return { ...defaultCredentialState(), ...(this._modes.get(kind) ?? {}) };
    if (!this.meta[kind]) this.meta[kind] = defaultCredentialState();
    return this.meta[kind];
  }

  _hasDshRead() {
    return Boolean(this.dsh && typeof this.dsh.readRecord === 'function');
  }

  _hasDshWrite() {
    return Boolean(this.dsh && typeof this.dsh.modifyRecord === 'function');
  }

  async _readDsh(kind) {
    if (!this._hasDshRead()) return null;
    try {
      return await this._readDshKey(DSH_KEY_BY_KIND[kind]);
    } catch {
      return null;
    }
  }

  async _readDshKey(key) {
    if (!this._hasDshRead()) return null;
    try {
      const record = await this.dsh.readRecord(key);
      if (typeof record === 'string' && record.trim()) return record;
      if (record && record.kind === 'api-key' && typeof record.key === 'string' && record.key.trim()) return record.key;
      return null;
    } catch {
      return null;
    }
  }

  async _writeDsh(kind, value) {
    await this._writeDshKey(DSH_KEY_BY_KIND[kind], value);
  }

  async _writeDshKey(key, value) {
    await this.dsh.modifyRecord(key, async () => ({ kind: 'api-key', key: value }));
  }

  async _deleteDsh(kind) {
    await this._deleteDshKey(DSH_KEY_BY_KIND[kind]);
  }

  async _deleteDshKey(key) {
    if (!this.dsh || typeof this.dsh.deleteRecord !== 'function') return;
    try {
      await this.dsh.deleteRecord(key);
    } catch {
      /* already absent */
    }
  }

  async _readFileValue(kind, filePath) {
    let text;
    try {
      text = await this.fs.readFile(filePath, 'utf8');
    } catch (error) {
      if (error && error.code === 'ENOENT') return null;
      throw new StoryPilotError(
        'credential_read_failed',
        `读取凭证文件失败：${filePath}（${error?.code ?? '未知错误'}）`,
      );
    }
    let obj;
    try {
      obj = JSON.parse(text);
    } catch {
      throw new StoryPilotError('credential_read_failed', `凭证文件不是合法 JSON：${filePath}`);
    }
    return extractSecret(obj, kind);
  }

  async _readFileValueSafe(kind, filePath) {
    try {
      return await this._readFileValue(kind, filePath);
    } catch {
      return null;
    }
  }

  /** Read a value from a JSON file, tolerating a missing file / corrupt content. */
  async _readJsonFileMap(filePath) {
    try {
      const text = await this.fs.readFile(filePath, 'utf8');
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    } catch {
      /* missing or malformed: treat as empty */
    }
    return {};
  }

  async _writeJsonFile(filePath, obj) {
    await writeJsonAtomic(filePath, obj, { mode: 0o600 });
    try {
      await this.fs.chmod(filePath, 0o600);
    } catch {
      /* Windows / restricted FS: best effort only */
    }
  }

  async _writeFileValue(kind, value, filePath) {
    const existing = await this._readJsonFileMap(filePath);
    const next = { ...existing, [kind]: value };
    if (existing.credentials && typeof existing.credentials === 'object' && !Array.isArray(existing.credentials)) {
      next.credentials = { ...existing.credentials, [kind]: value };
    }
    const onlySingleton =
      existing.kind === undefined &&
      existing[kind] === undefined &&
      typeof existing.value === 'string' &&
      Object.keys(existing).every((key) => key === 'kind' || key === 'value');
    if (existing.kind === kind || onlySingleton) {
      next.kind = kind;
      next.value = value;
    }
    await this._writeJsonFile(filePath, next);
  }

  async _removeFileValue(kind, filePath) {
    let obj;
    try {
      const text = await this.fs.readFile(filePath, 'utf8');
      obj = JSON.parse(text);
    } catch {
      return;
    }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return;
    let changed = false;
    if (Object.prototype.hasOwnProperty.call(obj, kind)) {
      delete obj[kind];
      changed = true;
    }
    if (
      obj.credentials &&
      typeof obj.credentials === 'object' &&
      Object.prototype.hasOwnProperty.call(obj.credentials, kind)
    ) {
      delete obj.credentials[kind];
      changed = true;
    }
    if (obj.kind === kind) {
      delete obj.kind;
      delete obj.value;
      changed = true;
    }
    if (!changed) return;
    try {
      await this._writeJsonFile(filePath, obj);
    } catch {
      /* clearing is best effort */
    }
  }

  async _loadModes() {
    if (this._modesLoaded) return;
    this._modesLoaded = true;
    let raw;
    try {
      raw = JSON.parse(await this.fs.readFile(this.modesFile, 'utf8'));
    } catch {
      return;
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
    for (const [kind, mode] of Object.entries(raw)) {
      if (!isCredentialKind(kind) || !mode || typeof mode !== 'object') continue;
      if (mode.storageMode !== 'dsh' && mode.storageMode !== 'file') continue;
      this._modes.set(kind, {
        storageMode: mode.storageMode,
        filePath: typeof mode.filePath === 'string' ? mode.filePath : null,
      });
    }
  }

  async _persistModes() {
    try {
      await this._writeJsonFile(this.modesFile, Object.fromEntries(this._modes));
    } catch {
      /* the registry meta is still authoritative; mode cache is best effort */
    }
  }

  _rememberMode(kind, storageMode, filePath) {
    this._modes.set(kind, { storageMode, filePath });
    this._modesLoaded = true;
    if (this.meta) {
      this.meta[kind] = { ...(this.meta[kind] ?? defaultCredentialState()), storageMode, filePath };
    }
  }

  async _resolveMode(kind, metaOverride) {
    if (
      metaOverride &&
      typeof metaOverride === 'object' &&
      (metaOverride.storageMode === 'dsh' || metaOverride.storageMode === 'file')
    ) {
      return {
        storageMode: metaOverride.storageMode,
        filePath: typeof metaOverride.filePath === 'string' ? metaOverride.filePath : null,
      };
    }
    if (
      this.meta &&
      this.meta[kind] &&
      (this.meta[kind].storageMode === 'dsh' || this.meta[kind].storageMode === 'file')
    ) {
      const entry = this.meta[kind];
      return { storageMode: entry.storageMode, filePath: typeof entry.filePath === 'string' ? entry.filePath : null };
    }
    if (!this._modes.has(kind)) await this._loadModes();
    return this._modes.get(kind) ?? null;
  }

  async _readDshOrLocal(kind) {
    const fromDsh = await this._readDsh(kind);
    if (fromDsh) return fromDsh;
    return this._readFileValueSafe(kind, this.secretFilePath);
  }

  _scopedRecordKey(kind, scopeId) {
    return `${DSH_KEY_BY_KIND[kind]}:${scopeId}`;
  }

  _scopedLocalKey(kind, scopeId) {
    return `${kind}:${scopeId}`;
  }

  /**
   * Read a project-scoped secret (for project-level connectors such as Apifox). Stored under the
   * DSH credential record `<kind record key>:<scopeId>`; falls back to the local secrets file.
   */
  async readScoped(kind, scopeId) {
    assertCredentialKind(kind);
    const scope = String(scopeId ?? '').trim();
    if (!scope) return null;
    const fromDsh = await this._readDshKey(this._scopedRecordKey(kind, scope));
    if (fromDsh) return fromDsh;
    return this._readFileValueSafe(this._scopedLocalKey(kind, scope), this.secretFilePath);
  }

  /** Persist a project-scoped secret. Returns `{storageMode:'dsh'}`. */
  async writeScoped(kind, scopeId, value) {
    assertCredentialKind(kind);
    const scope = String(scopeId ?? '').trim();
    const secret = String(value ?? '').trim();
    if (!scope) throw new StoryPilotError('invalid_credential', '缺少项目标识，无法保存项目级凭证。');
    if (!secret) throw new StoryPilotError('invalid_credential', '凭证不能为空。');
    if (this._hasDshWrite()) {
      try {
        await this._writeDshKey(this._scopedRecordKey(kind, scope), secret);
      } catch (error) {
        throw new StoryPilotError('credential_write_failed', `写入 DSH 凭据库失败：${errorMessage(error)}`, {
          cause: error,
        });
      }
    } else {
      try {
        const existing = await this._readJsonFileMap(this.secretFilePath);
        await this._writeJsonFile(this.secretFilePath, { ...existing, [this._scopedLocalKey(kind, scope)]: secret });
      } catch (error) {
        throw new StoryPilotError('credential_write_failed', `写入本地凭证文件失败：${errorMessage(error)}`, {
          cause: error,
        });
      }
    }
    return { storageMode: 'dsh', filePath: null };
  }

  /** Remove a project-scoped secret from every backing location we know about. */
  async clearScoped(kind, scopeId) {
    assertCredentialKind(kind);
    const scope = String(scopeId ?? '').trim();
    if (!scope) return;
    await this._deleteDshKey(this._scopedRecordKey(kind, scope));
    await this._removeFileValue(this._scopedLocalKey(kind, scope), this.secretFilePath);
  }

  /**
   * Read the secret for a kind.
   * @param {string} kind
   * @param {{storageMode?:'dsh'|'file', filePath?:string|null}|null} [metaOverride]
   * @returns {Promise<string|null>}
   */
  async read(kind, metaOverride = null) {
    assertCredentialKind(kind);
    const mode = await this._resolveMode(kind, metaOverride);
    if (mode && mode.storageMode === 'file') {
      if (!mode.filePath) return null;
      return this._readFileValueSafe(kind, mode.filePath);
    }
    return this._readDshOrLocal(kind);
  }

  /**
   * Store a secret.
   *
   * In file mode, a value equal to the file path (or an empty value) means "the file already
   * holds the secret": the existing value is kept when present. This makes the UI's
   * path-only save work and prevents a path from ever being persisted as a secret.
   *
   * @returns {Promise<{storageMode:'dsh'|'file', filePath:string|null}>}
   */
  async write(kind, value, storageMode = 'dsh', filePath = null) {
    assertCredentialKind(kind);
    const mode = storageMode ?? 'dsh';
    if (mode !== 'dsh' && mode !== 'file') {
      throw new StoryPilotError('invalid_settings', '凭证保存方式只能是 dsh 或 file。');
    }
    const secret = String(value ?? '').trim();

    if (mode === 'file') {
      const target = String(filePath ?? '').trim();
      if (!target || !path.isAbsolute(target)) {
        throw new StoryPilotError('invalid_settings', '自定义保存位置需要填写绝对路径的 JSON 文件。');
      }
      let effective = secret;
      if (!effective || effective === target) {
        const existing = await this._readFileValueSafe(kind, target);
        if (existing) effective = existing;
        else if (!effective) throw new StoryPilotError('invalid_credential', '凭证不能为空。');
        else throw new StoryPilotError('invalid_credential', '凭证文件里没有可用凭证，请填写凭证值。');
      }
      try {
        await this._writeFileValue(kind, effective, target);
      } catch (error) {
        throw new StoryPilotError('credential_write_failed', `写入凭证文件失败：${errorMessage(error)}`, {
          cause: error,
        });
      }
      this._rememberMode(kind, 'file', target);
      await this._persistModes();
      return { storageMode: 'file', filePath: target };
    }

    if (!secret) throw new StoryPilotError('invalid_credential', '凭证不能为空。');
    if (this._hasDshWrite()) {
      try {
        await this._writeDsh(kind, secret);
      } catch (error) {
        throw new StoryPilotError('credential_write_failed', `写入 DSH 凭据库失败：${errorMessage(error)}`, {
          cause: error,
        });
      }
    } else {
      try {
        await this._writeLocal(kind, secret);
      } catch (error) {
        throw new StoryPilotError('credential_write_failed', `写入本地凭证文件失败：${errorMessage(error)}`, {
          cause: error,
        });
      }
    }
    this._rememberMode(kind, 'dsh', null);
    await this._persistModes();
    return { storageMode: 'dsh', filePath: null };
  }

  async _writeLocal(kind, value) {
    const existing = await this._readJsonFileMap(this.secretFilePath);
    await this._writeJsonFile(this.secretFilePath, { ...existing, [kind]: value });
  }

  /** Remove the secret from every backing location we know about (best effort). */
  async clear(kind, metaOverride = null) {
    assertCredentialKind(kind);
    const paths = new Set();
    for (const source of [metaOverride, this.meta?.[kind], this._modes.get(kind)]) {
      if (source && typeof source === 'object' && typeof source.filePath === 'string' && source.filePath) {
        paths.add(source.filePath);
      }
    }
    paths.add(this.secretFilePath);
    await this._deleteDsh(kind);
    for (const filePath of paths) await this._removeFileValue(kind, filePath);
    this._modes.delete(kind);
    this._modesLoaded = true;
    if (this.meta && this.meta[kind]) {
      this.meta[kind] = { ...this.meta[kind], storageMode: null, filePath: null };
    }
    await this._persistModes();
  }

  /** Whether the global Feishu MCP config appears importable (cheap existence check). */
  globalImportAvailable() {
    if (envTokenFrom(this.env)) return true;
    try {
      return Boolean(
        (this.globalMcpServersFile && this.fsSync.existsSync(this.globalMcpServersFile)) ||
        (this.globalSecretsFile && this.fsSync.existsSync(this.globalSecretsFile)),
      );
    } catch {
      return false;
    }
  }

  async _readGlobalFound() {
    const envToken = envTokenFrom(this.env);
    if (envToken) return { token: envToken, source: 'env', serverName: null };
    let servers;
    let secrets;
    try {
      servers = JSON.parse(await this.fs.readFile(this.globalMcpServersFile, 'utf8'));
    } catch {
      /* missing / malformed global MCP config: treat as absent */
    }
    try {
      secrets = JSON.parse(await this.fs.readFile(this.globalSecretsFile, 'utf8'));
    } catch {
      /* missing / malformed secrets file: treat as absent */
    }
    return extractGlobalFeishuToken({ servers, secrets, env: this.env });
  }

  /** Read the global Feishu Project token; never persists it. Returns `{token, source}` or null. */
  async readGlobalFeishuToken() {
    const found = await this._readGlobalFound();
    if (!found) return null;
    return { token: found.token, source: found.source, ...(found.serverName ? { serverName: found.serverName } : {}) };
  }

  /**
   * Import the global Feishu Project token into the feishuProject credential (DSH store when
   * available, local protected file otherwise). Returns `{ok, tail, message}`; never throws.
   */
  async importGlobalFeishu() {
    try {
      const found = await this._readGlobalFound();
      if (!found) {
        return { ok: false, tail: null, message: '未能从全局 MCP 配置找到飞书项目 Token，请在设置页手动粘贴。' };
      }
      await this.write('feishuProject', found.token, 'dsh');
      const tail = credentialTail(found.token);
      const where =
        found.source === 'env'
          ? '环境变量'
          : found.source === 'secrets'
            ? '全局 secrets 配置'
            : `全局 MCP（${found.serverName ?? 'feishu-project'}）`;
      return { ok: true, tail, message: `已从${where}导入飞书项目 Token（尾号 ${tail}），不会写进插件配置。` };
    } catch (error) {
      return { ok: false, tail: null, message: `导入全局飞书项目 Token 失败：${errorMessage(error)}` };
    }
  }

  async _readGlobalLarkFound() {
    let servers;
    let secrets;
    try {
      servers = JSON.parse(await this.fs.readFile(this.globalMcpServersFile, 'utf8'));
    } catch {
      /* missing / malformed global MCP config: treat as absent */
    }
    try {
      secrets = JSON.parse(await this.fs.readFile(this.globalSecretsFile, 'utf8'));
    } catch {
      /* missing / malformed secrets file: treat as absent */
    }
    return extractGlobalLarkApp({ servers, secrets, env: this.env });
  }

  /** Read global Feishu Open Platform app credentials; never persists them. */
  async readGlobalLarkApp() {
    const found = await this._readGlobalLarkFound();
    if (!found) return null;
    return {
      appId: found.appId,
      appSecret: found.appSecret,
      source: found.source,
      ...(found.serverName ? { serverName: found.serverName } : {}),
    };
  }

  /**
   * Import the global OpenAPI MCP (lark-mcp) app credentials into the feishuDoc credential.
   * Stores them as one encrypted JSON value; returns non-secret metadata only.
   */
  async importGlobalFeishuDoc() {
    try {
      const found = await this._readGlobalLarkFound();
      if (!found) {
        return {
          ok: false,
          tail: null,
          appId: null,
          message: '未能从全局 MCP 配置找到 OpenAPI MCP（lark-mcp）的 App ID / App Secret，请在设置页手动填写。',
        };
      }
      if (looksLikePlaceholderCredential(found.appId) || looksLikePlaceholderCredential(found.appSecret)) {
        return {
          ok: false,
          tail: null,
          appId: null,
          message:
            '全局 lark-mcp 里的 App ID / App Secret 仍是占位符，请先到飞书开放平台填写真实应用凭证，或在设置页手动填写。',
        };
      }
      await this.write(
        'feishuDoc',
        JSON.stringify({ type: 'app', appId: found.appId, appSecret: found.appSecret }),
        'dsh',
      );
      const tail = credentialTail(found.appId);
      const where =
        found.source === 'env'
          ? '环境变量'
          : found.source === 'secrets'
            ? '全局 secrets 配置'
            : `全局 MCP（${found.serverName ?? 'lark-mcp'}）`;
      return {
        ok: true,
        tail,
        appId: found.appId,
        message: `已从${where}导入飞书开放平台应用凭证（App ID 尾号 ${tail}），不会写进插件配置。`,
      };
    } catch (error) {
      return { ok: false, tail: null, appId: null, message: `导入全局飞书应用凭证失败：${errorMessage(error)}` };
    }
  }

  /** Mask a secret for display: only the last 4 characters are shown. */
  redact(value) {
    const raw = String(value ?? '').trim();
    if (!raw) return '';
    const tail = credentialTail(raw);
    return tail === '****' ? '****' : `****${tail}`;
  }
}
