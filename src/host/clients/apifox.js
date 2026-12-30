/**
 * Apifox MCP client.
 *
 * Apifox's REST project-list endpoint used by earlier versions (`/api/v1/projects`) is retired and
 * now answers with an HTML help redirect, which surfaced as “响应不是合法 JSON”. The supported
 * integration is the project-scoped Streamable HTTP MCP server:
 *
 *   POST {endpoint}/mcp   Authorization: Bearer <access token>
 *                         X-Apifox-Api-Version: 2025-09-01
 *
 * `initialize` → `tools/list` validates the token; `tools/call readMethod` with
 * `{ method: 'listProjects', params: {} }` reads the projects the token can access. This client
 * only reads metadata — it never mutates Apifox data.
 */
import { fetchWithRetry, HttpError, isAuthStatus } from './http.js';
import { errorMessage, sanitizeMessage } from '../errors.js';

export class ApifoxError extends Error {
  constructor(message, { code = 'apifox_api_error', status = 0, cause } = {}) {
    super(message);
    this.name = 'ApifoxError';
    this.code = code;
    this.status = status;
    if (cause !== undefined) this.cause = cause;
  }
}

export const DEFAULT_APIFOX_ENDPOINT = 'https://api.apifox.com';
export const DEFAULT_APIFOX_API_VERSION = '2025-09-01';
export const APIFOX_MCP_PROTOCOL_VERSION = '2025-03-26';

/** Parse a JSON-RPC response that may be plain JSON or an SSE stream (`data: {...}` lines). */
export function parseApifoxMcpBody(text) {
  const raw = String(text ?? '').trim();
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return (
        parsed.find((item) => item && (item.result !== undefined || item.error !== undefined)) ?? parsed[0] ?? null
      );
    }
    return parsed;
  } catch {
    /* fall through to SSE */
  }
  const messages = [];
  for (const line of raw.split(/\r?\n/)) {
    const match = /^data:\s*(.*)$/.exec(line.trim());
    if (!match || !match[1]) continue;
    try {
      messages.push(JSON.parse(match[1]));
    } catch {
      /* ignore malformed keep-alive */
    }
  }
  return (
    messages.find((item) => item && (item.result !== undefined || item.error !== undefined)) ?? messages[0] ?? null
  );
}

/** Pull the first text content item out of an MCP tools/call result. */
function toolText(result) {
  const content = Array.isArray(result?.content) ? result.content : [];
  const text = content.find((item) => item && item.type === 'text' && typeof item.text === 'string');
  return text ? text.text : '';
}

function normalizeProjects(payload) {
  const extractItems = (value, depth = 0) => {
    if (Array.isArray(value)) return value;
    if (!value || typeof value !== 'object' || depth > 4) return [];
    for (const key of ['data', 'list', 'projects', 'items', 'rows', 'records']) {
      const found = extractItems(value[key], depth + 1);
      if (found.length) return found;
    }
    return [];
  };
  const items = extractItems(payload);
  const projects = [];
  const seen = new Set();
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const id = item.id ?? item.projectId ?? item.project_id ?? item.key ?? null;
    if (id === null || id === undefined || String(id).trim() === '') continue;
    const key = String(id);
    if (seen.has(key)) continue;
    seen.add(key);
    const name = item.name ?? item.projectName ?? item.project_name ?? item.title ?? '';
    projects.push({ id, name: String(name ?? '') });
  }
  return projects;
}

export class ApifoxClient {
  /**
   * @param {object} options
   * @param {string} options.token
   * @param {string} [options.endpoint]
   * @param {string} [options.apiVersion]
   * @param {typeof fetch} [options.fetchImpl]
   * @param {number} [options.timeoutMs]
   */
  constructor({
    token,
    endpoint = DEFAULT_APIFOX_ENDPOINT,
    apiVersion = DEFAULT_APIFOX_API_VERSION,
    fetchImpl = globalThis.fetch,
    timeoutMs = 20_000,
    retryDelayMs = 400,
  } = {}) {
    this.token = String(token ?? '');
    const base = String(endpoint || DEFAULT_APIFOX_ENDPOINT).replace(/\/+$/, '');
    this.mcpUrl = base.endsWith('/mcp') ? base : `${base}/mcp`;
    this.apiVersion = String(apiVersion || DEFAULT_APIFOX_API_VERSION);
    this.fetchImpl = fetchImpl;
    this.timeoutMs = timeoutMs;
    this.retryDelayMs = retryDelayMs;
    this._reqId = 0;
    this._sessionId = null;
    this._initialized = false;
    this._tools = [];
  }

  _headers(extra = {}) {
    return {
      accept: 'application/json, text/event-stream',
      'content-type': 'application/json',
      authorization: `Bearer ${this.token}`,
      'x-apifox-api-version': this.apiVersion,
      ...extra,
    };
  }

  _safe(message) {
    return sanitizeMessage(message, [this.token]);
  }

  async _rpc(method, params, { sessionId = null, id = null } = {}) {
    let response;
    try {
      response = await fetchWithRetry(this.mcpUrl, {
        method: 'POST',
        headers: this._headers(sessionId ? { 'mcp-session-id': sessionId } : {}),
        body: JSON.stringify({ jsonrpc: '2.0', id: id ?? ++this._reqId, method, params }),
        timeoutMs: this.timeoutMs,
        retryDelayMs: this.retryDelayMs,
        responseType: 'text',
        attempts: 1,
        fetchImpl: this.fetchImpl,
      });
    } catch (error) {
      if (error instanceof HttpError) {
        if (isAuthStatus(error.status)) {
          throw new ApifoxError('Apifox 凭证无效或已过期', {
            code: 'apifox_auth_failed',
            status: error.status,
            cause: error,
          });
        }
        if (!error.status || error.code === 'network' || error.code === 'timeout' || error.code === 'aborted') {
          throw new ApifoxError(`Apifox 请求失败：${error.message}`, {
            code: 'apifox_network_error',
            status: error.status,
            cause: error,
          });
        }
        throw new ApifoxError(`Apifox API 调用失败：${error.message}`, {
          code: 'apifox_api_error',
          status: error.status,
          cause: error,
        });
      }
      throw new ApifoxError(`Apifox 请求失败：${errorMessage(error)}`, {
        code: 'apifox_network_error',
        cause: error,
      });
    }
    const parsed = parseApifoxMcpBody(response.data);
    if (!parsed || typeof parsed !== 'object') {
      throw new ApifoxError('Apifox MCP 返回了无法解析的响应（不是合法 JSON-RPC）', {
        code: 'apifox_parse_error',
        status: response.status,
      });
    }
    if (parsed.error) {
      const message = String(parsed.error.message ?? '未知错误');
      throw new ApifoxError(`Apifox MCP ${method} 失败：${message}`, {
        code: 'apifox_mcp_error',
        status: response.status,
      });
    }
    const responseSessionId =
      response.headers?.get?.('mcp-session-id') ?? response.headers?.get?.('Mcp-Session-Id') ?? null;
    return { result: parsed.result ?? null, sessionId: responseSessionId };
  }

  async _initialize() {
    if (this._initialized) return;
    const { sessionId } = await this._rpc(
      'initialize',
      {
        protocolVersion: APIFOX_MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'feishu-story-pilot', version: '0.0.1' },
      },
      { id: 1 },
    );
    this._sessionId = sessionId || this._sessionId;
    this._initialized = true;
  }

  async _callTool(name, args) {
    await this._initialize();
    const { result } = await this._rpc('tools/call', { name, arguments: args }, { sessionId: this._sessionId });
    if (result?.isError) {
      const message = toolText(result) || `工具 ${name} 调用失败`;
      throw new ApifoxError(`Apifox MCP ${name} 失败：${message}`, { code: 'apifox_mcp_error' });
    }
    return result;
  }

  /** `tools/list` validates the token and MCP protocol; returns the tool descriptors. */
  async listTools() {
    await this._initialize();
    const { result } = await this._rpc('tools/list', {}, { sessionId: this._sessionId });
    const tools = Array.isArray(result?.tools) ? result.tools : [];
    this._tools = tools;
    return tools;
  }

  /**
   * List Apifox projects through the MCP `readMethod` tool.
   * @returns {Promise<Array<{id: string|number, name: string}>>}
   */
  async listProjects() {
    const result = await this._callTool('readMethod', { method: 'listProjects', params: {} });
    const text = toolText(result);
    let payload;
    try {
      payload = JSON.parse(text);
    } catch {
      throw new ApifoxError('Apifox 项目列表响应无法解析', { code: 'apifox_parse_error' });
    }
    if (payload && payload.success === false) {
      throw new ApifoxError(`Apifox 项目列表读取失败：${payload.message ?? payload.error ?? '未知错误'}`, {
        code: 'apifox_mcp_error',
      });
    }
    return normalizeProjects(payload);
  }

  /**
   * Verify the token and MCP connectivity; optionally verify the configured project is visible.
   * Never throws for auth/network/protocol failures.
   *
   * @param {object} [options]
   * @param {string|number|null} [options.projectId]
   * @param {string|null} [options.branch]
   * @returns {Promise<{ok:boolean, message:string, detail?:string, status?:string, projects?:Array, project?:object|null, apiOk?:boolean}>}
   */
  async verify({ projectId = null, branch = null } = {}) {
    try {
      const tools = await this.listTools();
      let projects = [];
      let matched = null;
      try {
        projects = await this.listProjects();
      } catch (error) {
        // Some tokens may be scoped without project-list permission; the MCP handshake still
        // proves the token, but an explicitly configured project cannot be validated.
        if (projectId) throw error;
        projects = [];
      }
      if (projectId !== null && projectId !== undefined && String(projectId).trim() !== '') {
        matched = projects.find((item) => String(item.id) === String(projectId)) ?? null;
        if (!matched) {
          return {
            ok: false,
            message: `Apifox 项目中未找到或无权访问：${projectId}`,
            status: 'permission_denied',
            projects,
            apiOk: false,
          };
        }
      }
      const parts = [`MCP 可用 · ${tools.length} 个工具`];
      if (matched) parts.push(`项目：${matched.name || matched.id}`);
      if (branch) parts.push(`分支：${branch}`);
      return {
        ok: true,
        message: 'Apifox 连接正常',
        detail: parts.join(' · '),
        projects,
        project: matched,
        apiOk: true,
      };
    } catch (error) {
      if (error instanceof ApifoxError) {
        const message = this._safe(error.message);
        if (error.code === 'apifox_auth_failed') {
          return { ok: false, message: 'Apifox 凭证无效或已过期', status: 'auth_failed', apiOk: false };
        }
        if (error.code === 'apifox_network_error') {
          return { ok: false, message, status: 'unreachable', apiOk: false };
        }
        if (error.code === 'apifox_parse_error') {
          return {
            ok: false,
            message: 'Apifox MCP 返回了非 JSON-RPC 响应，请检查令牌与 API 版本头',
            status: 'unknown',
            apiOk: false,
          };
        }
        return { ok: false, message, status: 'unknown', apiOk: false };
      }
      return {
        ok: false,
        message: `Apifox 连接失败：${this._safe(errorMessage(error))}`,
        status: 'unreachable',
        apiOk: false,
      };
    }
  }

  /** Best-effort match of a scope name to a visible Apifox project. Never throws. */
  async resolveScope({ projectName = '', path = '' } = {}) {
    const rawPath = String(path ?? '').trim();
    const firstSegment =
      rawPath
        .split(/[/>]/)
        .map((part) => part.trim())
        .filter(Boolean)[0] ?? '';
    const wanted = String(projectName ?? '').trim() || firstSegment;
    if (!wanted) return { projectName: '' };
    try {
      const projects = await this.listProjects();
      const target = wanted.toLowerCase();
      const exact = projects.find((project) => String(project.name ?? '').toLowerCase() === target);
      const partial = projects.find((project) => {
        const name = String(project.name ?? '').toLowerCase();
        return Boolean(name) && (name.includes(target) || target.includes(name));
      });
      const hit = exact ?? partial ?? null;
      if (hit) return { projectId: hit.id, projectName: hit.name };
    } catch {
      /* scope resolution is best effort */
    }
    return { projectName: wanted };
  }
}
