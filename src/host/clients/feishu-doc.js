/**
 * Feishu OpenAPI client for reading cloud documents (PRD / API docs) as plain text snapshots.
 *
 *   GET {baseUrl}/authen/v1/user_info                       -> verify a user access token
 *   GET {baseUrl}/docx/v1/documents/{token}/raw_content     -> plain text content
 *
 * Only the docx raw-content endpoint is used; the document token comes from a
 * `https://<tenant>.feishu.cn/docx/<token>` / `/docs/<token>` link or a raw token string.
 * Errors never echo the access token or the full document token.
 */
import { createHash } from 'node:crypto';
import { fetchWithRetry, HttpError, isAuthStatus } from './http.js';
import { StoryPilotError, errorMessage, sanitizeMessage } from '../errors.js';

export const DEFAULT_FEISHU_OPENAPI_BASE = 'https://open.feishu.cn/open-apis';

// A raw token is long (docx tokens start with `doxcn` / docs tokens with `doccn`); requiring at
// least 12 chars keeps malformed free-text like "not-a-url" from being treated as a token.
const RAW_TOKEN_RE = /^[A-Za-z0-9_-]{12,}$/;
const URL_TOKEN_RE = /^[A-Za-z0-9_-]{6,}$/;

const AUTH_CODES = new Set([99991661, 99991663, 99991664, 99991665, 99991668, 99991672]);

/**
 * Extract the document token from a Feishu document URL or a raw token.
 * Supports `https://<tenant>.feishu.cn/docx/<token>`, `.../docs/<token>`, and `larksuite.com` /
 * `larkoffice.com` tenants. Returns null when the input is not a recognizable document reference.
 */
export function parseFeishuDocToken(input) {
  const raw = String(input ?? '').trim();
  if (!raw) return null;
  if (!/^https?:\/\//i.test(raw)) return RAW_TOKEN_RE.test(raw) ? raw : null;
  let url;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (!/(^|\.)(feishu\.cn|larksuite\.com|larkoffice\.com)$/i.test(url.hostname)) return null;
  const match = /^\/(?:docx|docs)\/([^/?#]+)/.exec(url.pathname);
  if (!match) return null;
  let token;
  try {
    token = decodeURIComponent(match[1]);
  } catch {
    return null;
  }
  return URL_TOKEN_RE.test(token) ? token : null;
}

/**
 * Parse a stored Feishu cloud-doc credential.
 * - JSON {type:'app', appId, appSecret}: enterprise self-built app (auto-exchange tenant_access_token)
 * - JSON {type:'user', token}: legacy user_access_token
 * - raw string: legacy user_access_token
 */
export function parseFeishuDocCredential(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return null;
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const appId = typeof parsed.appId === 'string' ? parsed.appId.trim() : '';
      const appSecret = typeof parsed.appSecret === 'string' ? parsed.appSecret.trim() : '';
      if (appId && appSecret) return { kind: 'app', appId, appSecret };
      const token = typeof parsed.token === 'string' ? parsed.token.trim() : '';
      if (token) return { kind: 'user', token };
      const value = typeof parsed.value === 'string' ? parsed.value.trim() : '';
      if (value) return { kind: 'user', token: value };
    }
  } catch {
    /* not JSON: keep raw user token compatibility */
  }
  return { kind: 'user', token: text };
}

function isAppAuthError(error) {
  if (error instanceof HttpError && [400, 401, 403].includes(Number(error.status))) return true;
  const text = `${error?.body ?? ''} ${error?.message ?? ''}`;
  return /10003|10014|10015|invalid param|app[_-]?id|app[_-]?secret|应用凭证|invalid credential/i.test(text);
}

function maskToken(token) {
  return `…${String(token).slice(-4)}`;
}

function firstNonEmpty(...values) {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

function isAuthCode(code) {
  return AUTH_CODES.has(Number(code));
}

function isAuthHttpError(error) {
  if (!(error instanceof HttpError)) return false;
  if (isAuthStatus(error.status)) return true;
  const text = `${error.body} ${error.message}`;
  return /9999166\d|9999167\d|invalid access token|access token.{0,20}(?:invalid|expired)|token.{0,20}(?:invalid|expired)/i.test(
    text,
  );
}

export class FeishuDocClient {
  /**
   * @param {object} options
   * @param {string} options.token
   * @param {string} [options.baseUrl]
   * @param {typeof fetch} [options.fetchImpl]
   * @param {number} [options.timeoutMs]
   */
  constructor({
    token,
    baseUrl = DEFAULT_FEISHU_OPENAPI_BASE,
    fetchImpl = globalThis.fetch,
    timeoutMs = 20_000,
    retryDelayMs = 300,
    now = () => new Date(),
  } = {}) {
    const credential = parseFeishuDocCredential(token);
    this.credential = credential;
    this.authMode = credential?.kind === 'app' ? 'app' : 'user';
    this.token = credential?.kind === 'user' ? credential.token : '';
    this.appId = credential?.kind === 'app' ? credential.appId : '';
    this.appSecret = credential?.kind === 'app' ? credential.appSecret : '';
    this._cachedTenantToken = '';
    this._tenantTokenExpiresAt = 0;
    this.baseUrl = String(baseUrl || DEFAULT_FEISHU_OPENAPI_BASE).replace(/\/+$/, '');
    this.fetchImpl = fetchImpl;
    this.timeoutMs = timeoutMs;
    this.retryDelayMs = retryDelayMs;
    this.now = now;
  }

  _nowMs() {
    const value = typeof this.now === 'function' ? this.now() : new Date();
    const date = value instanceof Date ? value : new Date(value);
    return date.getTime();
  }

  _safe(message) {
    return sanitizeMessage(message, [this.token, this.appSecret, this._cachedTenantToken].filter(Boolean));
  }

  _request(endpoint, { attempts = 2, accessToken = null } = {}) {
    const token = accessToken ?? this.token;
    return fetchWithRetry(`${this.baseUrl}${endpoint}`, {
      method: 'GET',
      headers: { accept: 'application/json', authorization: `Bearer ${token}` },
      timeoutMs: this.timeoutMs,
      retryDelayMs: this.retryDelayMs,
      responseType: 'json',
      attempts,
      fetchImpl: this.fetchImpl,
    });
  }

  async _getTenantToken(force = false) {
    if (!force && this._cachedTenantToken && this._nowMs() < this._tenantTokenExpiresAt) {
      return this._cachedTenantToken;
    }
    const response = await fetchWithRetry(`${this.baseUrl}/auth/v3/tenant_access_token/internal`, {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ app_id: this.appId, app_secret: this.appSecret }),
      timeoutMs: this.timeoutMs,
      retryDelayMs: this.retryDelayMs,
      responseType: 'json',
      attempts: 1,
      fetchImpl: this.fetchImpl,
    });
    const body = response?.data ?? {};
    if (Number(body.code ?? 0) !== 0) {
      throw new HttpError(String(body.msg ?? body.message ?? '获取 tenant_access_token 失败'), {
        status: 400,
        code: 'feishu_app_auth_failed',
        body: JSON.stringify(body),
        url: `${this.baseUrl}/auth/v3/tenant_access_token/internal`,
      });
    }
    const token = String(body.tenant_access_token ?? '').trim();
    if (!token) {
      throw new HttpError('获取 tenant_access_token 失败：响应缺少 tenant_access_token', {
        status: 400,
        code: 'feishu_app_auth_failed',
        url: `${this.baseUrl}/auth/v3/tenant_access_token/internal`,
      });
    }
    const expire = Number(body.expire);
    const ttl = Number.isFinite(expire) && expire > 0 ? expire : 7200;
    this._cachedTenantToken = token;
    this._tenantTokenExpiresAt = this._nowMs() + Math.max(60, ttl - 300) * 1000;
    return token;
  }

  async _getAccessToken(force = false) {
    if (this.authMode === 'app') return this._getTenantToken(force);
    return this.token;
  }

  /**
   * Verify the user access token. Never throws for auth or network failures.
   * @returns {Promise<{ok:boolean, message:string, detail?:string|null, status?:string, apiOk?:boolean}>}
   */
  async verify() {
    if (this.authMode === 'app') {
      try {
        await this._getTenantToken();
        return {
          ok: true,
          message: '飞书云文档应用凭证有效',
          detail: `应用 ${maskToken(this.appId)} · 需为目标文档添加应用权限`,
          apiOk: true,
        };
      } catch (error) {
        if (isAppAuthError(error)) {
          return {
            ok: false,
            message: '飞书应用凭证无效：请检查 App ID / App Secret，并确认应用已发布。',
            status: 'auth_failed',
            apiOk: false,
          };
        }
        return {
          ok: false,
          message: `飞书云文档连接失败：${this._safe(errorMessage(error))}`,
          status: 'unreachable',
          apiOk: false,
        };
      }
    }
    let response;
    try {
      response = await this._request('/authen/v1/user_info');
    } catch (error) {
      if (isAuthHttpError(error)) {
        return { ok: false, message: '飞书云文档凭证无效或已过期', status: 'auth_failed', apiOk: false };
      }
      return {
        ok: false,
        message: `飞书云文档连接失败：${this._safe(errorMessage(error))}`,
        status: 'unreachable',
        apiOk: false,
      };
    }
    const body = response?.data ?? {};
    const code = body.code;
    if (code !== undefined && code !== null && Number(code) !== 0) {
      if (isAuthCode(code)) {
        return { ok: false, message: '飞书云文档凭证无效或已过期', status: 'auth_failed', apiOk: false };
      }
      const msg = body.msg ?? body.message ?? '未知错误';
      return {
        ok: false,
        message: `飞书云文档连接失败：${this._safe(String(msg))}（code ${code}）`,
        status: 'unknown',
        apiOk: false,
      };
    }
    const payload = body.data && typeof body.data === 'object' ? body.data : body;
    const user = payload.user && typeof payload.user === 'object' ? payload.user : payload;
    const name = firstNonEmpty(user.name, user.en_name, user.user_id, user.open_id);
    const email = firstNonEmpty(user.email, user.enterprise_email);
    const detail = [name, email].filter(Boolean).join(' · ') || null;
    return { ok: true, message: '飞书云文档连接正常', detail, apiOk: true };
  }

  /**
   * Fetch one document as a plain-text snapshot.
   *
   * @param {{url:string}} params
   * @returns {Promise<{token:string, title?:string, content:string, sha256:string, fetchedAt:string}>}
   * @throws {StoryPilotError} `prd_invalid` for an unparseable link / empty content,
   *                            `prd_unreachable` when the read fails.
   */
  async fetchDocument({ url } = {}) {
    const token = parseFeishuDocToken(url);
    if (!token) {
      throw new StoryPilotError(
        'prd_invalid',
        '无法解析飞书云文档链接或 Token；请提供 https://<tenant>.feishu.cn/docx/<token> 形式的链接。',
      );
    }
    const endpoint = `/docx/v1/documents/${encodeURIComponent(token)}/raw_content?lang=0`;
    let response;
    try {
      let accessToken;
      try {
        accessToken = await this._getAccessToken();
      } catch (error) {
        if (isAppAuthError(error)) {
          throw new StoryPilotError(
            'prd_unreachable',
            `飞书应用凭证无效或已过期，无法读取文档（尾号 ${maskToken(token)}）。`,
            { cause: error },
          );
        }
        throw error;
      }
      try {
        response = await this._request(endpoint, { accessToken });
      } catch (error) {
        // tenant_access_token 可能刚好过期：应用模式下刷新一次再重试。
        if (this.authMode === 'app' && isAuthHttpError(error)) {
          accessToken = await this._getAccessToken(true);
          response = await this._request(endpoint, { accessToken });
        } else {
          throw error;
        }
      }
    } catch (error) {
      if (error instanceof HttpError && (error.status === 403 || /1770032|forbidden/i.test(`${error.body}`))) {
        throw new StoryPilotError(
          'prd_unreachable',
          `当前${this.authMode === 'app' ? '应用' : '用户'}没有该文档的阅读权限：请在云文档右上角「...」→「更多」→「添加文档应用」为应用授权（尾号 ${maskToken(token)}）。`,
          { cause: error },
        );
      }
      if (isAuthHttpError(error)) {
        throw new StoryPilotError(
          'prd_unreachable',
          `飞书云文档凭证无效或已过期，无法读取文档（尾号 ${maskToken(token)}）。`,
          { cause: error },
        );
      }
      throw new StoryPilotError(
        'prd_unreachable',
        `读取飞书云文档失败：${this._safe(errorMessage(error))}（尾号 ${maskToken(token)}）`,
        { cause: error },
      );
    }
    const body = response?.data ?? {};
    const code = body.code;
    if (code !== undefined && code !== null && Number(code) !== 0) {
      const msg = String(body.msg ?? body.message ?? '未知错误');
      if (Number(code) === 1770032) {
        throw new StoryPilotError(
          'prd_unreachable',
          `当前${this.authMode === 'app' ? '应用' : '用户'}没有该文档的阅读权限：请在云文档右上角「...」→「更多」→「添加文档应用」为应用授权（尾号 ${maskToken(token)}）。`,
        );
      }
      if (isAuthCode(code) || /token|auth|permission/i.test(msg)) {
        throw new StoryPilotError(
          'prd_unreachable',
          `飞书云文档凭证无效或已过期，无法读取文档（code ${code}，尾号 ${maskToken(token)}）。`,
        );
      }
      throw new StoryPilotError(
        'prd_unreachable',
        `读取飞书云文档失败：${this._safe(msg)}（code ${code}，尾号 ${maskToken(token)}）`,
      );
    }
    const payload = body.data && typeof body.data === 'object' ? body.data : body;
    const rawContent = payload.content ?? payload.raw_content ?? payload.rawContent;
    if (typeof rawContent !== 'string' || !rawContent.trim()) {
      throw new StoryPilotError('prd_invalid', `飞书云文档内容为空或无法解析（尾号 ${maskToken(token)}）。`);
    }
    const titleRaw = payload.title ?? payload.document?.title ?? body.title;
    const title = typeof titleRaw === 'string' && titleRaw.trim() ? titleRaw.trim() : null;
    const sha256 = createHash('sha256').update(rawContent, 'utf8').digest('hex');
    const now = typeof this.now === 'function' ? this.now() : new Date();
    const fetchedAt = now instanceof Date ? now.toISOString() : new Date(now).toISOString();
    return {
      token,
      ...(title ? { title } : {}),
      content: rawContent,
      sha256,
      fetchedAt,
    };
  }

  /** Fetch several documents (API docs, etc.); fail-fast on the first unreadable one. */
  async fetchDocuments(urls = []) {
    const list = Array.isArray(urls) ? urls : urls === undefined || urls === null ? [] : [urls];
    const out = [];
    for (const entry of list) {
      const url = typeof entry === 'string' ? entry : entry?.url;
      out.push(await this.fetchDocument({ url }));
    }
    return out;
  }
}
