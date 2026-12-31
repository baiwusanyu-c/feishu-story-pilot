/**
 * Feishu Project (Meego) MCP client — streamable HTTP JSON-RPC for feishu-story-pilot.
 *
 * Verified against the live endpoint on 2026-12-23 (DSH 0.3.0-rc.4 machine):
 *   POST https://project.feishu.cn/mcp_server/v1
 *   headers: content-type: application/json, accept: application/json, text/event-stream,
 *            X-Mcp-Token: <token>, Mcp-Session-Id: <returned by initialize>
 *   initialize -> notifications/initialized -> tools/call
 *   tools/call result: { content: [{type:'text', text:'<json>'}, ...], structuredContent? }
 *
 * Tool names / field keys used below were probed from the real server:
 *   search_project_info {} -> {projects:[{project_key, name, simple_name}]}
 *   list_todo {action:'todo', todo_scope:'all'} -> {total, list:[{work_item_info:{work_item_id,
 *       work_item_type_key, work_item_name}, project_key, project_name, ...}]}
 *   search_by_mql -> {list:[{group_infos:[{group_id}], count}], session_id,
 *       data:{ "<group>": [{moql_field_list:[{key, value:{long_value|string_value|...}}]}]}}
 *   get_node_detail {project_key, work_item_id, node_id_list?, need_sub_task?} -> nodes / subtasks
 *   update_node_subtask {project_key, work_item_id, node_id, action:'create', fields:[...]}
 *
 * StoryPilot only reads/creates STORY-scoped things: my stories + 【前端】<title> dev tasks under
 * the project's configured 「开发联调节点」. It never returns defect/issue/task work items from
 * `loadMyStories`.
 */
import { fetchWithRetry, HttpError } from './http.js';
import { parseFeishuWorkItemUrl, parseWorkItemId } from '../util/ids.js';

export class FeishuMcpError extends Error {
  constructor(message, { code = 'feishu_mcp_error', status = 0, tool = null, cause } = {}) {
    super(message);
    this.name = 'FeishuMcpError';
    this.code = code;
    this.status = status;
    this.tool = tool;
    if (cause !== undefined) this.cause = cause;
  }
}

const MCP_PROTOCOL_VERSION = '2025-03-26';
export const DEFAULT_FEISHU_MCP_ENDPOINT = 'https://project.feishu.cn/mcp_server/v1';
const CLIENT_NAME = 'feishu-story-pilot';
const CLIENT_VERSION = '1.0.0';
const DEV_TASK_PREFIX = '【前端】';

/* ------------------------------------------------------------------ parsing helpers */

export function parseRpcMessages(text, contentType) {
  const messages = [];
  const raw = String(text ?? '');
  if (!raw.trim()) return messages;
  if (String(contentType ?? '').includes('text/event-stream')) {
    for (const block of raw.replace(/\r\n/g, '\n').split('\n\n')) {
      const data = block
        .split('\n')
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trimStart())
        .join('\n');
      if (!data) continue;
      try {
        messages.push(JSON.parse(data));
      } catch {
        /* ignore keep-alive / malformed frame */
      }
    }
    return messages;
  }
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) messages.push(...parsed);
    else messages.push(parsed);
  } catch {
    /* not JSON */
  }
  return messages;
}

/**
 * Parse a `tools/call` result into a JS value.
 * structuredContent wins when present; otherwise the first JSON text block; otherwise text.
 */
export function parseToolResult(result) {
  if (result === undefined || result === null) return null;
  if (typeof result === 'object' && result.structuredContent !== undefined && result.structuredContent !== null) {
    return result.structuredContent;
  }
  const content = Array.isArray(result?.content) ? result.content : [];
  const texts = content.filter((b) => b && typeof b.text === 'string').map((b) => b.text);
  for (const text of texts) {
    try {
      const parsed = JSON.parse(text);
      if (parsed !== null && parsed !== undefined) return parsed;
    } catch {
      /* plain text block (log id etc.) */
    }
  }
  if (texts.length) return texts.join('\n');
  if (result && typeof result === 'object' && !Array.isArray(result.content)) {
    if ('content' in result || 'isError' in result) return null;
    return result;
  }
  return null;
}

function toolErrorText(result) {
  const content = Array.isArray(result?.content) ? result.content : [];
  const texts = content.filter((b) => b && typeof b.text === 'string').map((b) => b.text);
  const joined = texts.join(' ').replace(/\s+/g, ' ').trim();
  if (!joined) return '飞书项目工具调用失败';
  try {
    const parsed = JSON.parse(texts[0]);
    if (parsed?.error) return typeof parsed.error === 'string' ? parsed.error : (parsed.error.message ?? joined);
    if (parsed?.message) return String(parsed.message);
  } catch {
    /* plain text */
  }
  return joined.slice(0, 500);
}

export function decodeMqlValue(field) {
  const value = field?.value;
  if (value === null || value === undefined) return null;
  if (typeof value !== 'object') return value;
  if ('long_value' in value) return value.long_value === null ? null : Number(value.long_value);
  if ('string_value' in value) return value.string_value;
  if ('bool_value' in value) return value.bool_value;
  if ('double_value' in value) return value.double_value;
  if ('user_value_list' in value) {
    return (value.user_value_list ?? []).map((u) => ({
      key: u.user_key ?? u.key ?? '',
      name: u.name_cn ?? u.name_en ?? u.name ?? '',
      email: u.email ?? '',
    }));
  }
  if ('key_label_value' in value) {
    const item = value.key_label_value;
    return item ? { key: item.key, label: item.label } : null;
  }
  if ('key_label_value_list' in value) {
    return (value.key_label_value_list ?? []).map((item) => ({ key: item.key, label: item.label }));
  }
  if ('text_value' in value) return value.text_value;
  const first = Object.values(value)[0];
  return first === undefined ? null : first;
}

/**
 * Decode a search_by_mql response into flat row objects.
 * @returns {{rows: object[], count: number, sessionId: string|null, groupId: string|null}}
 */
export function decodeMqlResponse(data) {
  const out = { rows: [], count: 0, sessionId: null, groupId: null };
  if (!data || typeof data !== 'object') return out;
  out.sessionId = data.session_id ?? null;
  const list = Array.isArray(data.list) ? data.list : [];
  if (list.length) {
    const first = list[0] ?? {};
    const groupInfos = Array.isArray(first.group_infos) ? first.group_infos : [];
    if (groupInfos.length) out.groupId = String(groupInfos[0].group_id ?? groupInfos[0].id ?? '');
    const count = first.count ?? groupInfos[0]?.count ?? 0;
    out.count = Number(count) || 0;
  }
  const dataObj = data.data && typeof data.data === 'object' ? data.data : {};
  for (const groupRows of Object.values(dataObj)) {
    if (!Array.isArray(groupRows)) continue;
    for (const row of groupRows) {
      const fields = row?.moql_field_list ?? row?.field_list ?? [];
      const obj = {};
      for (const field of fields) {
        if (!field || !field.key) continue;
        obj[field.key] = decodeMqlValue(field);
      }
      out.rows.push(obj);
    }
  }
  return out;
}

export function labelOf(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string' || typeof value === 'number') return String(value);
  if (Array.isArray(value)) return value.length ? labelOf(value[0]) : '';
  if (typeof value === 'object') return String(value.label ?? value.name ?? value.value ?? value.key ?? '');
  return '';
}

function toList(data, keys = []) {
  if (Array.isArray(data)) return data;
  if (!data || typeof data !== 'object') return [];
  for (const key of keys) if (Array.isArray(data[key])) return data[key];
  return [];
}

export function normalizeSpaces(data) {
  const list = toList(data, ['projects', 'spaces', 'list', 'items']);
  return list
    .map((item) => ({
      id: String(item.project_key ?? item.id ?? item.key ?? item.simple_name ?? ''),
      name: item.name ?? item.project_name ?? undefined,
      simpleName: item.simple_name ?? item.simpleName ?? null,
    }))
    .filter((s) => s.id);
}

export function escapeMql(value) {
  return String(value ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'");
}

export function feishuUrl(projectKey, journey, workItemId) {
  const key = projectKey || 'project';
  return `https://project.feishu.cn/${encodeURIComponent(String(key))}/${journey}/detail/${workItemId}`;
}

function isUnknownToolError(error) {
  if (!error) return false;
  const text = `${error.code ?? ''} ${error.message ?? ''} ${error.tool ?? ''}`;
  return /unknown tool|tool not found|no such tool|method not found|not found.*tool|未找到.*工具|不支持.*工具|-32601/i.test(
    text,
  );
}

/* ----------------------------------------------------------- subtask / node extraction helpers */

/** Find a node (`node_id` / `state_key` / `id` matching) anywhere in a get_node_detail payload. */
function findNodeInPayload(payload, devNodeId) {
  const target = String(devNodeId);
  const seen = new Set();
  const stack = [payload];
  while (stack.length) {
    const cur = stack.pop();
    if (!cur || typeof cur !== 'object' || seen.has(cur)) continue;
    seen.add(cur);
    if (!Array.isArray(cur)) {
      const ids = [cur.node_id, cur.state_key, cur.id, cur.node_key, cur.key, cur.nodeId]
        .filter((v) => v !== undefined && v !== null)
        .map(String);
      if (ids.includes(target)) {
        const name = cur.node_name ?? cur.name ?? cur.state_name ?? cur.stateName ?? cur.title;
        if (typeof name === 'string' && name.trim()) return { id: target, name: name.trim() };
      }
    }
    const values = Array.isArray(cur) ? cur : Object.values(cur);
    for (const value of values) if (value && typeof value === 'object') stack.push(value);
  }
  return null;
}

/**
 * Normalize workflow nodes from a `get_node_detail` response.
 *
 * The real MCP returns `{ list: [{ basic: { node_uuid, node_key, name, status } }] }`;
 * older/simplified payloads use `{ nodes: [{ node_id, node_name }] }` or a nested
 * `{ node_info: { nodes: [...] } }`. Only entries carrying both an id and a name are kept.
 */
function collectWorkflowNodes(payload) {
  const out = [];
  const seen = new Set();
  const seenIds = new Set();
  const push = (id, key, name, status) => {
    const nodeId = String(id ?? '').trim();
    const nodeName = String(name ?? '').trim();
    if (!nodeId || !nodeName || seenIds.has(nodeId)) return;
    seenIds.add(nodeId);
    const nodeKey = String(key ?? '').trim() || nodeId;
    const normalizedStatus = status === undefined || status === null || status === '' ? null : String(status);
    out.push({ id: nodeId, key: nodeKey, name: nodeName, status: normalizedStatus });
  };
  const visit = (node) => {
    if (!node || typeof node !== 'object' || seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    const basic = node.basic && typeof node.basic === 'object' && !Array.isArray(node.basic) ? node.basic : null;
    if (basic) {
      const id = basic.node_uuid ?? basic.node_id ?? basic.state_key ?? basic.id;
      const key = basic.node_key ?? basic.nodeKey ?? basic.state_key ?? basic.id ?? basic.node_uuid;
      const name = basic.name ?? basic.node_name ?? basic.state_name ?? basic.stateName ?? basic.title;
      if (id !== undefined && name !== undefined) {
        push(id, key, name, basic.status ?? basic.state ?? null);
        return;
      }
    }
    const id = node.node_uuid ?? node.node_id ?? node.state_key ?? node.nodeId;
    const name = node.node_name ?? node.name ?? node.state_name ?? node.stateName ?? node.title;
    if (id !== undefined && name !== undefined) {
      const key = node.node_key ?? node.nodeKey ?? node.state_key ?? node.nodeId ?? id;
      push(id, key, name, node.status ?? node.state ?? null);
      return;
    }
    for (const value of Object.values(node)) {
      if (value && typeof value === 'object') visit(value);
    }
  };
  visit(payload);
  return out;
}

/** Collect likely subtask objects from a `get_node_detail` response that asked for sub tasks. */
function collectSubtaskCandidates(payload) {
  const out = [];
  const seen = new Set();
  const visit = (node, inheritedNodeId = null) => {
    if (!node || typeof node !== 'object' || seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) {
      for (const item of node) visit(item, inheritedNodeId);
      return;
    }
    const nodeId = node.node_id ?? node.state_key ?? inheritedNodeId;
    for (const key of [
      'sub_tasks',
      'subTasks',
      'sub_task_list',
      'subTaskList',
      'tasks',
      'task_list',
      'taskList',
      'children',
    ]) {
      const value = node[key];
      if (Array.isArray(value)) {
        for (const item of value) {
          if (!item || typeof item !== 'object') continue;
          out.push({ item, nodeId: item.node_id ?? nodeId });
        }
      } else if (value && typeof value === 'object') {
        for (const item of Object.values(value)) {
          if (item && typeof item === 'object') out.push({ item, nodeId: item.node_id ?? nodeId });
        }
      }
    }
    for (const value of Object.values(node)) {
      if (value && typeof value === 'object') visit(value, nodeId);
    }
  };
  visit(payload);
  return out;
}

function subtaskTitle(item) {
  return String(
    item?.name ?? item?.task_name ?? item?.sub_task_name ?? item?.work_item_name ?? item?.title ?? '',
  ).trim();
}

function subtaskId(item) {
  const id =
    item?.task_id ??
    item?.taskId ??
    item?.sub_task_id ??
    item?.subTaskId ??
    item?.work_item_id ??
    item?.workItemId ??
    item?.id;
  return id === undefined || id === null ? '' : String(id);
}

function findSubtaskByTitle(payload, title) {
  const wanted = String(title ?? '').trim();
  for (const { item, nodeId } of collectSubtaskCandidates(payload)) {
    if (subtaskTitle(item) !== wanted) continue;
    const id = subtaskId(item);
    if (!id) continue;
    const url = item.url ?? item.web_url ?? item.webUrl ?? item.detail_url ?? item.detailUrl ?? null;
    return { id, url: typeof url === 'string' && url.trim() ? url.trim() : null, nodeId: nodeId ?? null };
  }
  return null;
}

function extractTaskId(data) {
  if (data === undefined || data === null) return '';
  if (typeof data === 'string' || typeof data === 'number') return String(data).trim();
  if (Array.isArray(data)) {
    for (const item of data) {
      const id = extractTaskId(item);
      if (id) return id;
    }
    return '';
  }
  const candidates = [
    data.task_id,
    data.taskId,
    data.id,
    data.work_item_id,
    data.workItemId,
    data.sub_task_id,
    data.subTaskId,
    data.localId,
    data.local_id,
    data.data?.task_id,
    data.data?.id,
    data.data?.work_item_id,
    data.result?.task_id,
    data.result?.id,
  ];
  for (const candidate of candidates) {
    if (candidate !== undefined && candidate !== null && String(candidate).trim()) return String(candidate).trim();
  }
  return '';
}

function extractTaskUrl(data) {
  if (!data || typeof data !== 'object') return '';
  const candidates = [
    data.url,
    data.web_url,
    data.webUrl,
    data.detail_url,
    data.detailUrl,
    data.html_url,
    data.data?.url,
    data.result?.url,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim();
  }
  return '';
}

function normalizeEstimate(value) {
  if (value === undefined || value === null || value === '') return undefined;
  const num = Number(value);
  return Number.isFinite(num) ? num : value;
}

function buildTaskDescription({ storyUrl, verificationPoints, idempotencyKey }) {
  const lines = [];
  if (storyUrl) lines.push(`需求链接：${storyUrl}`);
  const points = Array.isArray(verificationPoints)
    ? verificationPoints.map((point) => String(point ?? '').trim()).filter(Boolean)
    : verificationPoints
      ? [String(verificationPoints).trim()].filter(Boolean)
      : [];
  if (points.length) {
    if (lines.length) lines.push('');
    lines.push('验证点：');
    for (let index = 0; index < points.length; index += 1) lines.push(`${index + 1}. ${points[index]}`);
  }
  if (idempotencyKey) {
    if (lines.length) lines.push('');
    lines.push(`幂等键：${String(idempotencyKey)}`);
  }
  return lines.join('\n');
}

/* ----------------------------------------------------------------------- client */

export class FeishuProjectClient {
  /**
   * @param {object} options
   * @param {string} options.token
   * @param {string} [options.endpoint]
   * @param {typeof fetch} [options.fetchImpl]
   */
  constructor({
    token,
    endpoint = DEFAULT_FEISHU_MCP_ENDPOINT,
    fetchImpl = globalThis.fetch,
    timeoutMs = 30_000,
    retryDelayMs = 500,
    maxPages = 6,
  } = {}) {
    this.token = String(token ?? '');
    this.endpoint = endpoint || DEFAULT_FEISHU_MCP_ENDPOINT;
    this.fetchImpl = fetchImpl;
    this.timeoutMs = timeoutMs;
    this.retryDelayMs = retryDelayMs;
    this.maxPages = maxPages;
    this.sessionId = null;
    this.initialized = false;
    this._initPromise = null;
    this._nextId = 1;
    this._spacesCache = null;
  }

  _headers(extra = {}) {
    return {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'x-mcp-token': this.token,
      ...(this.sessionId ? { 'mcp-session-id': this.sessionId } : {}),
      ...extra,
    };
  }

  async _post(payload, { attempts = 1, idempotent = false } = {}) {
    let response;
    try {
      response = await fetchWithRetry(this.endpoint, {
        method: 'POST',
        headers: this._headers(),
        body: JSON.stringify(payload),
        timeoutMs: this.timeoutMs,
        retryDelayMs: this.retryDelayMs,
        responseType: 'text',
        attempts,
        idempotent,
        fetchImpl: this.fetchImpl,
      });
    } catch (error) {
      if (error instanceof HttpError) {
        if (error.status === 401 || error.status === 403) {
          throw new FeishuMcpError('飞书项目 MCP Token 无效或已过期，请重新保存并验证 Token。', {
            code: 'feishu_token_invalid',
            status: error.status,
            cause: error,
          });
        }
        if (!error.status || error.code === 'network' || error.code === 'timeout' || error.code === 'aborted') {
          throw new FeishuMcpError(`飞书项目 MCP 网络请求失败：${error.message}`, {
            code: 'feishu_mcp_network_error',
            status: error.status,
            cause: error,
          });
        }
        throw new FeishuMcpError(`飞书项目 MCP 请求失败：${error.message}`, {
          code: 'feishu_mcp_http_error',
          status: error.status,
          cause: error,
        });
      }
      throw new FeishuMcpError(`飞书项目 MCP 请求失败：${error instanceof Error ? error.message : String(error)}`, {
        code: 'feishu_mcp_network_error',
        cause: error,
      });
    }
    const sessionId = response.headers?.get?.('mcp-session-id') ?? null;
    if (sessionId) this.sessionId = sessionId;
    const messages = parseRpcMessages(response.data, response.headers?.get?.('content-type') ?? '');
    return { status: response.status, messages };
  }

  async _initialize() {
    const { messages } = await this._post(
      {
        jsonrpc: '2.0',
        id: this._nextId++,
        method: 'initialize',
        params: {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: { name: CLIENT_NAME, version: CLIENT_VERSION },
        },
      },
      { attempts: 2, idempotent: true },
    );
    const response = messages.find((m) => m && m.id !== undefined && m.id !== null) ?? messages[0];
    if (!response) {
      throw new FeishuMcpError('飞书项目 MCP initialize 未返回结果', { code: 'feishu_mcp_protocol_error' });
    }
    if (response.error) {
      throw new FeishuMcpError(
        `飞书项目 MCP initialize 失败：${response.error.message ?? JSON.stringify(response.error)}`,
        { code: 'feishu_mcp_protocol_error' },
      );
    }
    // notifications/initialized — a notification (no id); the server normally answers 202.
    try {
      await this._post({ jsonrpc: '2.0', method: 'notifications/initialized' }, { attempts: 1 });
    } catch (error) {
      // Some MCP servers reject the notification body when a session is not required; tolerate.
      if (!(error instanceof FeishuMcpError && error.status === 400)) throw error;
    }
    this.initialized = true;
  }

  async ensureSession() {
    if (this.initialized) return;
    if (!this._initPromise) {
      this._initPromise = this._initialize().catch((error) => {
        this._initPromise = null;
        this.initialized = false;
        throw error;
      });
    }
    await this._initPromise;
  }

  _resetSession() {
    this.initialized = false;
    this._initPromise = null;
    this.sessionId = null;
  }

  async _rpc(method, params, { idempotent = false, allowSessionRetry = true } = {}) {
    await this.ensureSession();
    const id = this._nextId++;
    const { messages } = await this._post(
      { jsonrpc: '2.0', id, method, params },
      { attempts: idempotent ? 2 : 1, idempotent },
    );
    const response = messages.find((m) => m && m.id === id) ?? messages.find((m) => m && m.id !== undefined) ?? null;
    if (!response) {
      if (allowSessionRetry && this.sessionId) {
        this._resetSession();
        return this._rpc(method, params, { idempotent, allowSessionRetry: false });
      }
      throw new FeishuMcpError(`飞书项目 MCP ${method} 未返回有效响应`, { code: 'feishu_mcp_protocol_error' });
    }
    if (response.error) {
      const message = response.error.message ?? JSON.stringify(response.error);
      if (allowSessionRetry && /session/i.test(String(message))) {
        this._resetSession();
        return this._rpc(method, params, { idempotent, allowSessionRetry: false });
      }
      throw new FeishuMcpError(`飞书项目 MCP ${method} 失败：${message}`, { code: 'feishu_mcp_protocol_error' });
    }
    return response.result;
  }

  /**
   * Call an MCP tool and return its decoded payload.
   * Throws FeishuMcpError when the tool reports isError or the JSON-RPC layer fails.
   */
  async callTool(name, args = {}) {
    const result = await this._rpc('tools/call', { name, arguments: args });
    if (result && result.isError) {
      const message = toolErrorText(result);
      const code = /401|403|token|unauthor/i.test(message) ? 'feishu_token_invalid' : 'feishu_tool_error';
      throw new FeishuMcpError(`飞书项目工具 ${name} 返回错误：${message}`, { code, tool: name });
    }
    return parseToolResult(result);
  }

  /* ----------------------------------------------------------- domain: spaces / verify */

  async listSpaces() {
    const data = await this.callTool('search_project_info', {});
    let spaces = normalizeSpaces(data);
    if (!spaces.length) spaces = normalizeSpaces(data?.data);
    this._spacesCache = spaces;
    return spaces;
  }

  async verify() {
    const spaces = await this.listSpaces();
    return { ok: true, spaces, statuses: [] };
  }

  async resolveSpace(projectKey) {
    const key = String(projectKey ?? '');
    if (!key) return null;
    let spaces = this._spacesCache;
    if (!spaces) {
      try {
        spaces = await this.listSpaces();
      } catch {
        spaces = [];
      }
    }
    return (
      spaces.find((s) => s.id === key) ??
      spaces.find((s) => s.simpleName && s.simpleName === key) ??
      spaces.find((s) => s.name && s.name === key) ??
      null
    );
  }

  /* -------------------------------------------------------- domain: my stories */

  async _listTodoAll() {
    const items = [];
    let total = Infinity;
    for (let page = 1; page <= this.maxPages; page += 1) {
      const data = await this.callTool('list_todo', { action: 'todo', todo_scope: 'all', page_num: page });
      const list = toList(data, ['list', 'items', 'todos']);
      items.push(...list);
      total = Number(data?.total ?? data?.count ?? total);
      if (list.length < 50 || items.length >= total) break;
    }
    return items;
  }

  /**
   * Fallback when list_todo is unavailable (or returns no usable stories): query stories I
   * participate in via MQL. Only the `需求` (story) work-item type is ever queried.
   */
  async _loadMyStoriesViaMql({ projectKey = '' } = {}) {
    const wanted = String(projectKey ?? '').trim();
    let spaces;
    if (wanted) {
      let space = null;
      try {
        space = await this.resolveSpace(wanted);
      } catch {
        /* keep null: the MQL query falls back to the raw project key as the table space */
      }
      spaces = [space ?? { id: wanted, name: wanted, simpleName: wanted }];
    } else {
      spaces = (await this.listSpaces()).slice(0, 3);
    }
    const rows = [];
    let lastError = null;
    let anySucceeded = false;
    for (const space of spaces) {
      const spaceName = space.name || space.simpleName || space.id;
      const mql = `SELECT \`work_item_id\`, \`name\`, \`work_item_status\` FROM \`${escapeMql(spaceName)}\`.\`需求\` WHERE array_contains(all_participate_persons(), current_login_user())`;
      try {
        const data = await this.searchByMqlAll({ projectKey: space.id, mql, maxPages: 2 });
        anySucceeded = true;
        for (const row of data.rows) {
          const workItemId = String(row.work_item_id ?? row.id ?? '');
          if (!workItemId) continue;
          const type = String(row.work_item_type_key ?? row.work_item_type ?? '');
          if (type && type !== 'story') continue;
          const key = space.simpleName || space.id;
          rows.push({
            workItemId,
            projectKey: key,
            title: String(row.name ?? row.work_item_name ?? `需求 ${workItemId}`),
            url: feishuUrl(key, 'story', workItemId),
            status: labelOf(row.work_item_status) || '进行中',
          });
        }
      } catch (error) {
        lastError = error;
      }
    }
    if (!anySucceeded && lastError) throw lastError;
    return rows;
  }

  /**
   * "我参与/指派给我的需求" list. ONLY story work items are returned; defect/issue/task items
   * from list_todo are filtered out. Prefers list_todo (verified) and falls back to MQL.
   *
   * @param {string} [projectKey] limit to one space (id / simpleName / name)
   * @returns {Promise<Array<{workItemId:string, projectKey:string, title:string, url:string, status:string}>>}
   */
  async loadMyStories(projectKey = '') {
    const wanted = String(projectKey ?? '').trim();
    let items;
    try {
      items = await this._listTodoAll();
    } catch (error) {
      try {
        return await this._loadMyStoriesViaMql({ projectKey: wanted });
      } catch {
        throw error;
      }
    }
    let spaces;
    try {
      spaces = await this.listSpaces();
    } catch {
      spaces = [];
    }
    const seen = new Set();
    const out = [];
    for (const item of items) {
      if (!item || typeof item !== 'object') continue;
      const info = item.work_item_info ?? item.workItemInfo ?? item;
      const type = String(
        info.work_item_type_key ?? info.type_key ?? info.work_item_type ?? item.work_item_type_key ?? '',
      );
      // Strict: only story work items may cross this boundary.
      if (type !== 'story') continue;
      const workItemId = String(info.work_item_id ?? info.id ?? item.work_item_id ?? '');
      if (!workItemId || workItemId === 'undefined') continue;
      const projectKeyRaw = String(item.project_key ?? info.project_key ?? info.projectKey ?? '');
      const space = spaces.find(
        (s) => s.id === projectKeyRaw || s.simpleName === projectKeyRaw || s.name === projectKeyRaw,
      );
      if (
        wanted &&
        !(projectKeyRaw === wanted || (space && [space.id, space.simpleName, space.name].includes(wanted)))
      ) {
        continue;
      }
      const key = space?.simpleName || space?.id || projectKeyRaw;
      const dedupeKey = `${key}:${workItemId}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      const status =
        labelOf(item.state_info?.end_state_key_name) ||
        labelOf(item.state_info?.start_state_key_name) ||
        labelOf(item.work_item_status_name) ||
        labelOf(item.status) ||
        '进行中';
      const title = String(
        info.work_item_name ?? info.name ?? item.work_item_name ?? item.name ?? `需求 ${workItemId}`,
      );
      out.push({
        workItemId,
        projectKey: key,
        title,
        url: feishuUrl(key, 'story', workItemId),
        status,
      });
    }
    return out;
  }

  /* ----------------------------------------------------------- domain: dev node */

  /**
   * Read the workflow nodes of a work item so the binding UI can offer a real node list.
   * The node key (`state_6` etc.) is template-stable across work items in the same workflow,
   * while `id` (node_uuid) is unique per work item.
   *
   * @returns {Promise<Array<{id:string,key:string,name:string,status:string|null}>>}
   */
  async listWorkItemNodes({ projectKey, workItemId } = {}) {
    const pk = String(projectKey ?? '').trim();
    const workItem = String(workItemId ?? '').trim();
    if (!pk || !workItem) return [];
    const detail = await this.callTool('get_node_detail', {
      project_key: pk,
      work_item_id: workItem,
      node_id_list: ['_all'],
    });
    return collectWorkflowNodes(detail);
  }

  /**
   * Best-effort lookup of the 「开发联调节点」 name. The real MCP has no dedicated
   * "list project nodes" tool, so this tries `get_node_detail` with project_key + node_id_list
   * (and, when needed, via the first story of the project). Returns `{ok:false, message}` when
   * the tool is unavailable or the node cannot be resolved; it never fabricates a name.
   *
   * @returns {Promise<{ok:true, id:string, name:string}|{ok:false, message:string}>}
   */
  async getDevNode({ projectKey, devNodeId, workItemId = null, storyId = null } = {}) {
    const pk = String(projectKey ?? '').trim();
    const id = String(devNodeId ?? '').trim();
    if (!pk || !id) return { ok: false, message: '缺少 projectKey 或 devNodeId，无法查询开发联调节点。' };
    const tried = [];
    let toolUnavailable = false;
    const attempt = async (args, story) => {
      try {
        const detail = await this.callTool('get_node_detail', args);
        const node = findNodeInPayload(detail, id);
        if (node) return node;
        tried.push(`未在${story ? `需求 ${story} 的` : '项目'}节点列表中找到节点「${id}」`);
      } catch (error) {
        if (error instanceof FeishuMcpError && error.code === 'feishu_token_invalid') throw error;
        if (isUnknownToolError(error)) toolUnavailable = true;
        tried.push(error instanceof Error ? error.message : String(error));
      }
      return null;
    };

    let story = String(workItemId ?? storyId ?? '').trim();
    if (story) {
      const found = await attempt({ project_key: pk, work_item_id: story, node_id_list: [id] }, story);
      if (found) return { ok: true, id, name: found.name };
    } else {
      const found = await attempt({ project_key: pk, node_id_list: [id] });
      if (found) return { ok: true, id, name: found.name };
    }
    if (toolUnavailable) {
      return { ok: false, message: '当前飞书项目 MCP 未提供节点查询能力，无法读取开发联调节点名称。' };
    }
    if (!story) {
      try {
        const stories = await this.loadMyStories(pk);
        story = String(stories[0]?.workItemId ?? '');
      } catch {
        story = '';
      }
      if (story) {
        const found = await attempt({ project_key: pk, work_item_id: story, node_id_list: [id] }, story);
        if (found) return { ok: true, id, name: found.name };
      }
    }
    return { ok: false, message: `无法读取开发联调节点「${id}」：${tried[0] ?? 'MCP 未返回可用的节点信息'}` };
  }

  /* ----------------------------------------------------------- domain: dev tasks */

  /**
   * Search for an existing dev task by title. Never throws for "not found".
   * Tries node subtasks of the story first (when storyId is known), then MQL on 子任务 / 任务.
   *
   * @returns {Promise<{id:string, url:string|null}|null>}
   */
  async findExistingDevTask({ projectKey, title, storyId = null, devNodeId = null } = {}) {
    const pk = String(projectKey ?? '').trim();
    const fullTitle = String(title ?? '').trim();
    if (!pk || !fullTitle) return null;

    if (storyId) {
      try {
        const args = { project_key: pk, work_item_id: String(storyId), need_sub_task: true };
        if (devNodeId) args.node_id_list = [String(devNodeId)];
        const detail = await this.callTool('get_node_detail', args);
        const found = findSubtaskByTitle(detail, fullTitle);
        if (found) {
          return { id: found.id, url: found.url || feishuUrl(pk, 'sub_task', found.id) };
        }
      } catch {
        /* fall through to MQL */
      }
    }

    try {
      let space = null;
      try {
        space = await this.resolveSpace(pk);
      } catch {
        space = null;
      }
      const spaceName = space?.name || space?.simpleName || space?.id || pk;
      const key = space?.simpleName || space?.id || pk;
      for (const table of ['子任务', '任务']) {
        const mql = `SELECT \`work_item_id\`, \`name\` FROM \`${escapeMql(spaceName)}\`.\`${table}\` WHERE \`name\` = '${escapeMql(fullTitle)}'`;
        try {
          const data = await this.searchByMqlAll({ projectKey: space?.id || pk, mql, maxPages: 1 });
          const row = data.rows.find((r) => String(r.name ?? '') === fullTitle) ?? data.rows[0];
          if (!row) continue;
          const id = String(row.work_item_id ?? row.id ?? '');
          if (id) return { id, url: feishuUrl(key, 'sub_task', id) };
        } catch {
          /* unknown table: try the next one */
        }
      }
    } catch {
      /* search is best effort */
    }
    return null;
  }

  /**
   * Create the 【前端】<title> dev task under the story's dev node, idempotently.
   *
   * @returns {Promise<{ok:true, id:string, url:string|null, reused:boolean}>}
   * @throws {FeishuMcpError} code `feishu_task_sync_failed` (or `feishu_token_invalid`)
   */
  async createDevTask({
    projectKey,
    devNodeId,
    storyId,
    storyUrl = null,
    title,
    estimateHours,
    verificationPoints,
    idempotencyKey = null,
  } = {}) {
    const pk = String(projectKey ?? '').trim();
    const nodeId = String(devNodeId ?? '').trim();
    const story = String(storyId ?? '').trim();
    const baseTitle = String(title ?? '').trim();
    if (!pk || !nodeId || !story || !baseTitle) {
      throw new FeishuMcpError('创建飞书开发联调任务缺少必要参数（projectKey / devNodeId / storyId / title）。', {
        code: 'feishu_task_sync_failed',
        tool: 'update_node_subtask',
      });
    }
    const fullTitle = baseTitle.startsWith(DEV_TASK_PREFIX) ? baseTitle : `${DEV_TASK_PREFIX}${baseTitle}`;
    const estimate = normalizeEstimate(estimateHours);
    const description = buildTaskDescription({ storyUrl, verificationPoints, idempotencyKey });

    try {
      const existing = await this.findExistingDevTask({
        projectKey: pk,
        title: fullTitle,
        storyId: story,
        devNodeId: nodeId,
      });
      if (existing) return { ok: true, id: existing.id, url: existing.url ?? null, reused: true };

      const fields = [{ field_key: 'name', field_value: fullTitle }];
      if (estimate !== undefined) fields.push({ field_key: 'estimate', field_value: estimate });
      fields.push({ field_key: 'description', field_value: description });
      const args = {
        project_key: pk,
        work_item_id: story,
        node_id: nodeId,
        action: 'create',
        fields,
      };

      let created;
      try {
        created = await this.callTool('update_node_subtask', args);
      } catch (error) {
        if (error instanceof FeishuMcpError && error.code === 'feishu_token_invalid') throw error;
        const message = error instanceof Error ? error.message : String(error);
        // A retry after a lost response may hit "already exists"; reuse the existing task.
        if (/already\s*exist|已存在|重复|duplicate/i.test(message)) {
          const again = await this.findExistingDevTask({
            projectKey: pk,
            title: fullTitle,
            storyId: story,
            devNodeId: nodeId,
          });
          if (again) return { ok: true, id: again.id, url: again.url ?? null, reused: true };
        }
        if (isUnknownToolError(error)) {
          // Only when the tool itself is missing do we fall back; the failed call created nothing.
          const again = await this.findExistingDevTask({
            projectKey: pk,
            title: fullTitle,
            storyId: story,
            devNodeId: nodeId,
          });
          if (again) return { ok: true, id: again.id, url: again.url ?? null, reused: true };
          const fallbackArgs = {
            project_key: pk,
            work_item_type: 'task',
            fields: [
              { field_key: 'name', field_value: fullTitle },
              { field_key: 'description', field_value: description },
              ...(estimate !== undefined ? [{ field_key: 'estimate', field_value: estimate }] : []),
              { field_key: 'parent_work_item', field_value: [Number.isFinite(Number(story)) ? Number(story) : story] },
            ],
          };
          created = await this.callTool('create_workitem', fallbackArgs);
        } else {
          throw error;
        }
      }

      let id = extractTaskId(created);
      if (!id) {
        const again = await this.findExistingDevTask({
          projectKey: pk,
          title: fullTitle,
          storyId: story,
          devNodeId: nodeId,
        });
        if (again) return { ok: true, id: again.id, url: again.url ?? null, reused: false };
        throw new FeishuMcpError('飞书项目已创建开发联调任务但未返回任务 ID，请稍后重试同步。', {
          code: 'feishu_task_sync_failed',
          tool: 'update_node_subtask',
        });
      }
      const url = extractTaskUrl(created) || feishuUrl(pk, 'sub_task', id);
      return { ok: true, id, url, reused: false };
    } catch (error) {
      if (error instanceof FeishuMcpError && error.code === 'feishu_token_invalid') throw error;
      if (error instanceof FeishuMcpError && error.code === 'feishu_task_sync_failed') throw error;
      const message = error instanceof Error ? error.message : String(error);
      throw new FeishuMcpError(`创建飞书开发联调任务失败：${message}`, {
        code: 'feishu_task_sync_failed',
        status: error instanceof FeishuMcpError ? error.status : 0,
        tool: 'update_node_subtask',
        cause: error,
      });
    }
  }

  /* ---------------------------------------------------------------- domain: MQL search */

  /**
   * Run a search_by_mql query and follow its session pagination.
   * @returns {Promise<{rows: object[], count: number, totalRows: number}>}
   */
  async searchByMqlAll({ projectKey, mql, maxPages = this.maxPages }) {
    const firstData = await this.callTool('search_by_mql', { project_key: projectKey, mql });
    const first = decodeMqlResponse(firstData);
    const rows = [...first.rows];
    const pages = Math.min(maxPages, Math.max(1, Math.ceil((first.count || 0) / 50)));
    if (first.sessionId && first.groupId !== null && pages > 1) {
      for (let page = 2; page <= pages; page += 1) {
        try {
          const nextData = await this.callTool('search_by_mql', {
            project_key: projectKey,
            session_id: first.sessionId,
            group_pagination_list: [{ group_id: first.groupId, page_num: page }],
          });
          const next = decodeMqlResponse(nextData);
          rows.push(...next.rows);
        } catch {
          break;
        }
      }
    }
    return { rows, count: first.count, totalRows: rows.length };
  }
}

export { parseFeishuWorkItemUrl, parseWorkItemId };
