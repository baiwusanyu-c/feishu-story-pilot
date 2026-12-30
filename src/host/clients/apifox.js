/**
 * Apifox OpenAPI client (project discovery / connectivity check / scope resolution).
 *
 *   GET {endpoint}/api/v1/projects?page=1&pageSize=20   (Authorization: Bearer <token>)
 *
 * The response envelope varies between Apifox deployments (`{data:[...]}`, `{data:{list:[...],
 * total}}`, `{data:{items:[...]}}`); `listProjects` unwraps the common shapes and follows `total`
 * up to `maxPages`. This client only reads project metadata — it never mutates Apifox data.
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

export class ApifoxClient {
  /**
   * @param {object} options
   * @param {string} options.token
   * @param {string} [options.endpoint]
   * @param {typeof fetch} [options.fetchImpl]
   * @param {number} [options.timeoutMs]
   */
  constructor({
    token,
    endpoint = DEFAULT_APIFOX_ENDPOINT,
    fetchImpl = globalThis.fetch,
    timeoutMs = 20_000,
    retryDelayMs = 400,
    maxPages = 3,
  } = {}) {
    this.token = String(token ?? '');
    this.endpoint = String(endpoint || DEFAULT_APIFOX_ENDPOINT).replace(/\/+$/, '');
    this.fetchImpl = fetchImpl;
    this.timeoutMs = timeoutMs;
    this.retryDelayMs = retryDelayMs;
    this.maxPages = Number.isFinite(Number(maxPages)) && Number(maxPages) >= 1 ? Math.trunc(Number(maxPages)) : 3;
  }

  _headers() {
    return {
      accept: 'application/json',
      authorization: `Bearer ${this.token}`,
    };
  }

  _safe(message) {
    return sanitizeMessage(message, [this.token]);
  }

  async _get(endpoint, query = {}) {
    let url = `${this.endpoint}${endpoint}`;
    const entries = Object.entries(query).filter(([, value]) => value !== undefined && value !== null && value !== '');
    if (entries.length) {
      const qs = new URLSearchParams();
      for (const [key, value] of entries) qs.set(key, String(value));
      url += `?${qs.toString()}`;
    }
    try {
      const response = await fetchWithRetry(url, {
        method: 'GET',
        headers: this._headers(),
        timeoutMs: this.timeoutMs,
        retryDelayMs: this.retryDelayMs,
        responseType: 'json',
        attempts: 2,
        fetchImpl: this.fetchImpl,
      });
      return response.data;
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
  }

  _totalFrom(obj) {
    if (!obj || typeof obj !== 'object') return null;
    for (const key of ['total', 'totalCount', 'total_count', 'totalNum', 'total_num']) {
      const value = obj[key];
      if (value !== undefined && value !== null && value !== '' && Number.isFinite(Number(value))) return Number(value);
    }
    for (const key of ['pagination', 'meta']) {
      const nested = obj[key];
      if (nested && typeof nested === 'object') {
        const total = this._totalFrom(nested);
        if (total !== null) return total;
      }
    }
    return null;
  }

  _unwrapProjects(data) {
    if (Array.isArray(data)) return { items: data, total: null };
    const root = data && typeof data === 'object' ? (data.data ?? data) : null;
    if (Array.isArray(root)) return { items: root, total: this._totalFrom(data) };
    const candidates = [root, data].filter((item) => item && typeof item === 'object');
    for (const candidate of candidates) {
      for (const key of ['list', 'items', 'projects', 'rows', 'records']) {
        if (Array.isArray(candidate[key])) {
          return { items: candidate[key], total: this._totalFrom(candidate) ?? this._totalFrom(data) };
        }
      }
      if (Array.isArray(candidate.data)) {
        return { items: candidate.data, total: this._totalFrom(candidate) ?? this._totalFrom(data) };
      }
    }
    return { items: [], total: this._totalFrom(root) ?? this._totalFrom(data) };
  }

  /**
   * List Apifox projects, following `total` up to `maxPages` pages of 20.
   * @returns {Promise<Array<{id: string|number, name: string}>>}
   */
  async listProjects() {
    const pageSize = 20;
    const projects = [];
    const seen = new Set();
    let total = null;
    for (let page = 1; page <= this.maxPages; page += 1) {
      const data = await this._get('/api/v1/projects', { page, pageSize });
      const { items, total: pageTotal } = this._unwrapProjects(data);
      if (pageTotal !== null) total = pageTotal;
      for (const item of items) {
        if (!item || typeof item !== 'object') continue;
        const id = item.id ?? item.projectId ?? item.project_id ?? item.key ?? null;
        if (id === null || id === undefined || String(id).trim() === '') continue;
        const key = String(id);
        if (seen.has(key)) continue;
        seen.add(key);
        const name = item.name ?? item.projectName ?? item.project_name ?? item.title ?? '';
        projects.push({ id, name: String(name) });
      }
      if (!items.length) break;
      if (total === null || projects.length >= total) break;
    }
    return projects;
  }

  /**
   * Verify the token and list visible projects. Never throws for auth/network failures.
   * @returns {Promise<{ok:boolean, message:string, detail?:string, status?:string, projects?:Array, apiOk?:boolean}>}
   */
  async verify() {
    try {
      const projects = await this.listProjects();
      return {
        ok: true,
        message: 'Apifox 连接正常',
        detail: `${projects.length} 个项目`,
        projects,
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

  /**
   * Best-effort mapping of a scope like `商品中心 / 商品 / SKU / 库存` to a visible Apifox project.
   * Never throws; `projectId` is only present when a matching project was found.
   *
   * @returns {Promise<{projectId?: string|number, projectName: string}>}
   */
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
