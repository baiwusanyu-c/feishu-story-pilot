// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { HttpError, fetchWithRetry, isAuthStatus } from '../../src/host/clients/http.js';
import {
  FeishuMcpError,
  FeishuProjectClient,
  decodeMqlResponse,
  decodeMqlValue,
  escapeMql,
  feishuUrl,
  labelOf,
  normalizeSpaces,
  parseFeishuWorkItemUrl,
  parseRpcMessages,
  parseToolResult,
  parseWorkItemId,
} from '../../src/host/clients/feishu-project.js';
import * as legacyFeishuMcp from '../../src/host/clients/feishu-mcp.js';
import { FeishuDocClient, parseFeishuDocCredential, parseFeishuDocToken } from '../../src/host/clients/feishu-doc.js';
import { ApifoxClient, ApifoxError } from '../../src/host/clients/apifox.js';
import { CodeupClient, CodeupError } from '../../src/host/clients/codeup.js';
import { GithubClient, GithubError } from '../../src/host/clients/github.js';
import { StoryPilotError } from '../../src/host/errors.js';

/* ------------------------------------------------------------------ test helpers */

function jsonResponse(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function sseResponse(messages, status = 200, headers = {}) {
  const body = messages.map((message) => `event: message\ndata: ${JSON.stringify(message)}\n\n`).join('');
  return new Response(body, { status, headers: { 'content-type': 'text/event-stream', ...headers } });
}

function parseBody(init) {
  try {
    return init?.body ? JSON.parse(String(init.body)) : undefined;
  } catch {
    return init?.body;
  }
}

function createFetch(responder) {
  const requests = [];
  const fetchImpl = async (url, init = {}) => {
    const entry = {
      url: String(url),
      method: init.method ?? 'GET',
      headers: init.headers ?? {},
      body: parseBody(init),
    };
    requests.push(entry);
    return responder(entry, requests.length);
  };
  return { fetchImpl, requests };
}

function toolPayload(value) {
  return { content: [{ type: 'text', text: JSON.stringify(value) }] };
}

function toolError(message) {
  return { content: [{ type: 'text', text: message }], isError: true };
}

const baseSpaces = {
  projects: [{ project_key: 'chapanda_project', name: '国内专属云空间', simple_name: 'chapanda_project' }],
};

function createMcpFetch(handler, { sse = false, sessionId = 'sess-1', notificationStatus = 202 } = {}) {
  const requests = [];
  const fetchImpl = async (url, init = {}) => {
    const body = parseBody(init);
    const entry = { url: String(url), method: init.method ?? 'GET', headers: init.headers ?? {}, body };
    requests.push(entry);
    if (!body || typeof body !== 'object') return jsonResponse({ error: 'bad request' }, 400);
    if (body.method === 'initialize') {
      const response = {
        jsonrpc: '2.0',
        id: body.id,
        result: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          serverInfo: { name: 'mock-feishu', version: '1.0.0' },
        },
      };
      const headers = sessionId ? { 'mcp-session-id': sessionId } : {};
      return sse ? sseResponse([response], 200, headers) : jsonResponse(response, 200, headers);
    }
    if (body.method === 'notifications/initialized') return new Response('', { status: notificationStatus });
    if (body.method === 'tools/call') {
      const outcome = await handler(body.params?.name, body.params?.arguments ?? {}, entry);
      if (outcome instanceof Response) return outcome;
      return sse
        ? sseResponse([{ jsonrpc: '2.0', id: body.id, result: outcome }])
        : jsonResponse({ jsonrpc: '2.0', id: body.id, result: outcome });
    }
    return jsonResponse({ jsonrpc: '2.0', id: body.id, error: { code: -32601, message: 'method not found' } });
  };
  return { fetchImpl, requests };
}

function toolServer(overrides = {}) {
  return createMcpFetch(async (name, args) => {
    if (Object.prototype.hasOwnProperty.call(overrides, name)) return overrides[name](args);
    if (name === 'search_project_info') return toolPayload(baseSpaces);
    if (name === 'search_by_mql') return toolPayload({ data: {} });
    if (name === 'list_todo') return toolPayload({ total: 0, list: [] });
    return toolError(`unexpected tool ${name}`);
  });
}

/* ========================================================================== MCP helpers */

describe('Feishu MCP parsing helpers', () => {
  it('parseRpcMessages handles SSE frames, JSON arrays, JSON objects and junk', () => {
    const sse = [
      'event: message',
      'data: {"jsonrpc":"2.0","id":1,"result":{"ok":true}}',
      '',
      ': keep-alive',
      '',
      'data: not-json',
      '',
      'data: {"jsonrpc":"2.0","id":2}',
      '',
    ].join('\n');
    expect(parseRpcMessages(sse, 'text/event-stream')).toEqual([
      { jsonrpc: '2.0', id: 1, result: { ok: true } },
      { jsonrpc: '2.0', id: 2 },
    ]);
    expect(parseRpcMessages('[{"a":1},{"b":2}]', 'application/json')).toEqual([{ a: 1 }, { b: 2 }]);
    expect(parseRpcMessages('{"a":1}', 'application/json')).toEqual([{ a: 1 }]);
    expect(parseRpcMessages('', 'application/json')).toEqual([]);
    expect(parseRpcMessages('not-json', 'application/json')).toEqual([]);
    expect(parseRpcMessages(null, null)).toEqual([]);
    // SSE block with only comments / malformed data is ignored
    expect(parseRpcMessages('data: \n\n', 'text/event-stream')).toEqual([]);
  });

  it('parseToolResult prefers structuredContent, then the first JSON text, then plain text', () => {
    expect(parseToolResult({ structuredContent: { x: 1 }, content: [{ type: 'text', text: '{"x":0}' }] })).toEqual({
      x: 1,
    });
    expect(
      parseToolResult({
        content: [
          { type: 'text', text: 'log-id' },
          { type: 'text', text: '{"ok":true}' },
        ],
      }),
    ).toEqual({
      ok: true,
    });
    expect(parseToolResult({ content: [{ type: 'text', text: 'hello' }] })).toBe('hello');
    expect(
      parseToolResult({
        content: [
          { type: 'text', text: 'a' },
          { type: 'text', text: 'b' },
        ],
      }),
    ).toBe('a\nb');
    expect(parseToolResult({ foo: 1 })).toEqual({ foo: 1 });
    expect(parseToolResult(null)).toBeNull();
    expect(parseToolResult(undefined)).toBeNull();
    expect(parseToolResult({ content: [], isError: false })).toBeNull();
    expect(parseToolResult({ isError: true })).toBeNull();
  });

  it('decodeMqlValue decodes every protobuf-ish value shape', () => {
    expect(decodeMqlValue(null)).toBeNull();
    expect(decodeMqlValue({})).toBeNull();
    expect(decodeMqlValue({ value: 'raw' })).toBe('raw');
    expect(decodeMqlValue({ value: { long_value: '42' } })).toBe(42);
    expect(decodeMqlValue({ value: { long_value: null } })).toBeNull();
    expect(decodeMqlValue({ value: { string_value: 'text' } })).toBe('text');
    expect(decodeMqlValue({ value: { bool_value: true } })).toBe(true);
    expect(decodeMqlValue({ value: { double_value: 1.5 } })).toBe(1.5);
    expect(decodeMqlValue({ value: { text_value: 'long text' } })).toBe('long text');
    expect(
      decodeMqlValue({
        value: {
          user_value_list: [
            { user_key: 'u1', name_cn: '张三', email: 'a@b.c' },
            { key: 'u2', name: 'Li' },
          ],
        },
      }),
    ).toEqual([
      { key: 'u1', name: '张三', email: 'a@b.c' },
      { key: 'u2', name: 'Li', email: '' },
    ]);
    expect(decodeMqlValue({ value: { key_label_value: { key: 'doing', label: '进行中' } } })).toEqual({
      key: 'doing',
      label: '进行中',
    });
    expect(decodeMqlValue({ value: { key_label_value: null } })).toBeNull();
    expect(
      decodeMqlValue({
        value: {
          key_label_value_list: [
            { key: 'a', label: 'A' },
            { key: 'b', label: 'B' },
          ],
        },
      }),
    ).toEqual([
      { key: 'a', label: 'A' },
      { key: 'b', label: 'B' },
    ]);
    expect(decodeMqlValue({ value: { something_else: 'fallback' } })).toBe('fallback');
    expect(decodeMqlValue({ value: {} })).toBeNull();
  });

  it('decodeMqlResponse flattens rows, reads count/session/group and tolerates odd payloads', () => {
    expect(decodeMqlResponse(null)).toEqual({ rows: [], count: 0, sessionId: null, groupId: null });
    const decoded = decodeMqlResponse({
      session_id: 'sess-mql',
      list: [{ count: 60, group_infos: [{ group_id: 'g1' }] }],
      data: {
        g1: [
          {
            moql_field_list: [
              { key: 'work_item_id', value: { string_value: '7001' } },
              { key: 'name', value: { string_value: '需求 A' } },
              { value: { string_value: 'missing-key-ignored' } },
              null,
            ],
          },
          { field_list: [{ key: 'name', value: { string_value: '需求 B' } }] },
        ],
        notRows: { ignored: true },
      },
    });
    expect(decoded).toEqual({
      rows: [{ work_item_id: '7001', name: '需求 A' }, { name: '需求 B' }],
      count: 60,
      sessionId: 'sess-mql',
      groupId: 'g1',
    });
    expect(decodeMqlResponse({ list: [{ count: 0, group_infos: [] }], data: null })).toEqual({
      rows: [],
      count: 0,
      sessionId: null,
      groupId: null,
    });
    expect(decodeMqlResponse({ list: [{ group_infos: [{ id: 'g2', count: 3 }] }] })).toMatchObject({
      groupId: 'g2',
      count: 3,
    });
  });

  it('labelOf/normalizeSpaces/escapeMql/feishuUrl handle edge shapes', () => {
    expect(labelOf('进行中')).toBe('进行中');
    expect(labelOf(12)).toBe('12');
    expect(labelOf(null)).toBe('');
    expect(labelOf(undefined)).toBe('');
    expect(labelOf([])).toBe('');
    expect(labelOf([{ label: '第一个' }])).toBe('第一个');
    expect(labelOf({ label: 'L' })).toBe('L');
    expect(labelOf({ name: 'N' })).toBe('N');
    expect(labelOf({ value: 'V' })).toBe('V');
    expect(labelOf({ key: 'K' })).toBe('K');
    expect(labelOf({})).toBe('');

    expect(normalizeSpaces({ projects: [{ project_key: 'p1', name: '空间一', simple_name: 'p1' }] })).toEqual([
      { id: 'p1', name: '空间一', simpleName: 'p1' },
    ]);
    expect(normalizeSpaces({ spaces: [{ id: 'p2', project_name: '空间二' }] })).toEqual([
      { id: 'p2', name: '空间二', simpleName: null },
    ]);
    expect(normalizeSpaces({ list: [{ simple_name: 'p3' }] })).toEqual([
      { id: 'p3', name: undefined, simpleName: 'p3' },
    ]);
    expect(normalizeSpaces(null)).toEqual([]);
    expect(normalizeSpaces({ projects: [{ name: '没有 id' }] })).toEqual([]);

    expect(escapeMql("a'b\\c")).toBe("a\\'b\\\\c");
    expect(escapeMql(null)).toBe('');

    expect(feishuUrl('chapanda_project', 'story', '712374811')).toBe(
      'https://project.feishu.cn/chapanda_project/story/detail/712374811',
    );
    expect(feishuUrl('', 'story', '1')).toBe('https://project.feishu.cn/project/story/detail/1');
    expect(parseWorkItemId('https://project.feishu.cn/p/story/detail/712374811')).toBe('712374811');
    expect(parseFeishuWorkItemUrl('https://project.feishu.cn/p/story/detail/712374811')).toMatchObject({
      workItemId: '712374811',
      projectKey: 'p',
      journey: 'story',
    });
  });

  it('feishu-mcp.js is a compatibility re-export of feishu-project.js', () => {
    expect(legacyFeishuMcp.FeishuProjectClient).toBe(FeishuProjectClient);
    expect(legacyFeishuMcp.FeishuMcpClient).toBe(FeishuProjectClient);
    expect(legacyFeishuMcp.FeishuMcpError).toBe(FeishuMcpError);
    expect(legacyFeishuMcp.FEISHU_MCP_SHIM_VERSION).toBe(1);
  });
});

/* ========================================================================== FeishuProjectClient */

describe('FeishuProjectClient — session, verify and spaces', () => {
  it('verify() initializes over SSE with the story-pilot clientInfo, lists spaces and reuses the session id', async () => {
    const server = createMcpFetch(
      async (name) => {
        if (name === 'search_project_info') {
          return toolPayload({
            projects: [
              { project_key: 'chapanda_project', name: '国内专属云空间', simple_name: 'chapanda_project' },
              { project_key: '6791b5de6c4a6b6275d749cf', name: '国内共享云空间', simple_name: 'saas-customized' },
            ],
          });
        }
        return toolError(`unexpected tool ${name}`);
      },
      { sse: true },
    );
    const client = new FeishuProjectClient({ token: 'tok-abc-123456', fetchImpl: server.fetchImpl, retryDelayMs: 0 });
    const verified = await client.verify();
    expect(verified).toEqual({
      ok: true,
      spaces: [
        { id: 'chapanda_project', name: '国内专属云空间', simpleName: 'chapanda_project' },
        { id: '6791b5de6c4a6b6275d749cf', name: '国内共享云空间', simpleName: 'saas-customized' },
      ],
      statuses: [],
    });

    const [init, notification, call] = server.requests;
    expect(init.url).toBe('https://project.feishu.cn/mcp_server/v1');
    expect(init.headers['x-mcp-token']).toBe('tok-abc-123456');
    expect(init.body.method).toBe('initialize');
    expect(init.body.params.clientInfo.name).toBe('feishu-story-pilot');
    expect(notification.body.method).toBe('notifications/initialized');
    expect(call.body.method).toBe('tools/call');
    expect(call.body.params.name).toBe('search_project_info');
    expect(call.headers['mcp-session-id']).toBe('sess-1');

    expect(await client.resolveSpace('chapanda_project')).toMatchObject({ id: 'chapanda_project' });
    expect(await client.resolveSpace('国内专属云空间')).toMatchObject({ id: 'chapanda_project' });
    expect(await client.resolveSpace('missing')).toBeNull();
    expect(await client.resolveSpace('')).toBeNull();
  });

  it('resolveSpace loads spaces lazily and tolerates a failed space lookup', async () => {
    const server = toolServer({
      search_project_info: () => toolPayload({ projects: [{ project_key: 'p1', name: 'P1', simple_name: 'p1' }] }),
    });
    const client = new FeishuProjectClient({ token: 't', fetchImpl: server.fetchImpl, retryDelayMs: 0 });
    expect(await client.resolveSpace('p1')).toMatchObject({ id: 'p1', simpleName: 'p1' });

    const failing = toolServer({ search_project_info: () => toolError('space lookup failed') });
    const failingClient = new FeishuProjectClient({ token: 't', fetchImpl: failing.fetchImpl, retryDelayMs: 0 });
    expect(await failingClient.resolveSpace('p1')).toBeNull();
  });

  it('listSpaces unwraps a nested {data:{projects}} payload', async () => {
    const server = toolServer({
      search_project_info: () => toolPayload({ data: { projects: [{ id: 's1', project_name: 'Space One' }] } }),
    });
    const client = new FeishuProjectClient({ token: 't', fetchImpl: server.fetchImpl, retryDelayMs: 0 });
    expect(await client.listSpaces()).toEqual([{ id: 's1', name: 'Space One', simpleName: null }]);
  });
});

describe('FeishuProjectClient — loadMyStories', () => {
  const list = [
    {
      work_item_info: { work_item_id: 712374811, work_item_type_key: 'story', work_item_name: '数据面板二期需求' },
      project_key: 'chapanda_project',
      state_info: { end_state_key_name: '进行中' },
    },
    {
      work_item_info: { work_item_id: 712374812, work_item_type_key: 'issue', work_item_name: '一个缺陷' },
      project_key: 'chapanda_project',
      status: '待处理',
    },
    {
      work_item_info: { work_item_id: 712374811, work_item_type_key: 'story', work_item_name: '重复故事' },
      project_key: 'chapanda_project',
    },
    {
      work_item_info: { work_item_id: 712374813, work_item_type_key: 'story', work_item_name: '另一个空间故事' },
      project_key: 'other_space',
      state_info: { start_state_key_name: '待开始' },
    },
    {
      work_item_info: { work_item_id: '', work_item_type_key: 'story', work_item_name: '没有 ID' },
      project_key: 'chapanda_project',
    },
    {
      work_item_info: { work_item_id: 712374814, work_item_name: '类型缺失' },
      project_key: 'chapanda_project',
    },
    null,
    {
      work_item_info: { work_item_id: 712374815, work_item_type_key: 'task', work_item_name: '任务' },
      project_key: 'chapanda_project',
    },
    {
      project_key: 'chapanda_project',
      work_item_type_key: 'story',
      work_item_id: 712374816,
      name: '扁平结构故事',
      work_item_status_name: '已完成',
    },
  ];

  function storiesServer() {
    return toolServer({
      search_project_info: () =>
        toolPayload({
          projects: [
            { project_key: 'chapanda_project', name: '国内专属云空间', simple_name: 'chapanda_project' },
            { project_key: 'proj-id-2', name: '其他空间', simple_name: 'other_space' },
          ],
        }),
      list_todo: () => toolPayload({ total: list.length, list }),
    });
  }

  it('returns only story work items, dedupes by space+id and builds story URLs', async () => {
    const server = storiesServer();
    const client = new FeishuProjectClient({ token: 't', fetchImpl: server.fetchImpl, retryDelayMs: 0 });
    const stories = await client.loadMyStories();
    expect(stories).toEqual([
      {
        workItemId: '712374811',
        projectKey: 'chapanda_project',
        title: '数据面板二期需求',
        url: 'https://project.feishu.cn/chapanda_project/story/detail/712374811',
        status: '进行中',
      },
      {
        workItemId: '712374813',
        projectKey: 'other_space',
        title: '另一个空间故事',
        url: 'https://project.feishu.cn/other_space/story/detail/712374813',
        status: '待开始',
      },
      {
        workItemId: '712374816',
        projectKey: 'chapanda_project',
        title: '扁平结构故事',
        url: 'https://project.feishu.cn/chapanda_project/story/detail/712374816',
        status: '已完成',
      },
    ]);
    // No defect/issue/task item can ever leak through.
    expect(stories.every((story) => story.url.includes('/story/detail/'))).toBe(true);
    expect(JSON.stringify(stories)).not.toContain('一个缺陷');
    expect(JSON.stringify(stories)).not.toContain('任务');
  });

  it('filters by space simpleName, space id and raw project_key', async () => {
    const server = storiesServer();
    const client = new FeishuProjectClient({ token: 't', fetchImpl: server.fetchImpl, retryDelayMs: 0 });
    expect((await client.loadMyStories('chapanda_project')).map((story) => story.workItemId)).toEqual([
      '712374811',
      '712374816',
    ]);
    expect((await client.loadMyStories('proj-id-2')).map((story) => story.workItemId)).toEqual(['712374813']);
    expect((await client.loadMyStories('other_space')).map((story) => story.workItemId)).toEqual(['712374813']);
    expect(await client.loadMyStories('unknown_space')).toEqual([]);
  });

  it('paginates list_todo until total is reached', async () => {
    const page1 = Array.from({ length: 50 }, (_, index) => ({
      work_item_info: {
        work_item_id: String(800000 + index),
        work_item_type_key: 'story',
        work_item_name: `故事 ${index}`,
      },
      project_key: 'p1',
    }));
    const page2 = [
      {
        work_item_info: { work_item_id: '800050', work_item_type_key: 'story', work_item_name: '故事 50' },
        project_key: 'p1',
      },
    ];
    const server = toolServer({
      search_project_info: () => toolPayload({ projects: [{ project_key: 'p1', name: 'P1', simple_name: 'p1' }] }),
      list_todo: (args) => toolPayload({ total: 51, list: args.page_num === 1 ? page1 : page2 }),
    });
    const client = new FeishuProjectClient({ token: 't', fetchImpl: server.fetchImpl, retryDelayMs: 0 });
    const stories = await client.loadMyStories();
    expect(stories).toHaveLength(51);
    expect(stories[50]).toMatchObject({
      workItemId: '800050',
      projectKey: 'p1',
      title: '故事 50',
      url: 'https://project.feishu.cn/p1/story/detail/800050',
      status: '进行中',
    });
    expect(server.requests.filter((request) => request.body?.params?.name === 'list_todo')).toHaveLength(2);
  });

  it('falls back to MQL (需求 only) when list_todo is unavailable, with session pagination', async () => {
    const mqlRow = (id, name, type) => ({
      moql_field_list: [
        { key: 'work_item_id', value: { string_value: id } },
        { key: 'name', value: { string_value: name } },
        ...(type ? [{ key: 'work_item_type_key', value: { string_value: type } }] : []),
      ],
    });
    const server = toolServer({
      list_todo: () => toolError('unknown tool list_todo'),
      search_by_mql: (args) => {
        if (args.session_id) {
          return toolPayload({
            data: {
              g1: [
                {
                  moql_field_list: [
                    { key: 'work_item_id', value: { string_value: '7002' } },
                    { key: 'name', value: { string_value: '需求B' } },
                    { key: 'work_item_status', value: { key_label_value: { key: 'doing', label: '进行中' } } },
                  ],
                },
              ],
            },
          });
        }
        return toolPayload({
          list: [{ count: 60, group_infos: [{ group_id: 'g1' }] }],
          session_id: 'sess-mql',
          data: {
            g1: [
              {
                moql_field_list: [
                  { key: 'work_item_id', value: { string_value: '7001' } },
                  { key: 'name', value: { string_value: '需求A' } },
                  { key: 'work_item_status', value: { key_label_value: { key: 'doing', label: '进行中' } } },
                ],
              },
              mqlRow('7003', '需求C', 'issue'),
            ],
          },
        });
      },
    });
    const client = new FeishuProjectClient({ token: 't', fetchImpl: server.fetchImpl, retryDelayMs: 0 });
    const stories = await client.loadMyStories('chapanda_project');
    expect(stories).toEqual([
      {
        workItemId: '7001',
        projectKey: 'chapanda_project',
        title: '需求A',
        url: 'https://project.feishu.cn/chapanda_project/story/detail/7001',
        status: '进行中',
      },
      {
        workItemId: '7002',
        projectKey: 'chapanda_project',
        title: '需求B',
        url: 'https://project.feishu.cn/chapanda_project/story/detail/7002',
        status: '进行中',
      },
    ]);
    const mqlCalls = server.requests.filter((request) => request.body?.params?.name === 'search_by_mql');
    expect(mqlCalls).toHaveLength(2);
    expect(mqlCalls[0].body.params.arguments.mql).toContain('`需求`');
    expect(mqlCalls[1].body.params.arguments.session_id).toBe('sess-mql');
    expect(mqlCalls[1].body.params.arguments.group_pagination_list).toEqual([{ group_id: 'g1', page_num: 2 }]);

    // No projectKey: scans up to three spaces returned by search_project_info.
    const unscoped = await client.loadMyStories();
    expect(unscoped.map((story) => story.workItemId)).toEqual(['7001', '7002']);
  });

  it('surfaces the original list_todo error when the MQL fallback also fails', async () => {
    const server = toolServer({
      list_todo: () => toolError('list_todo unavailable'),
      search_by_mql: () => toolError('mql unavailable'),
    });
    const client = new FeishuProjectClient({ token: 't', fetchImpl: server.fetchImpl, retryDelayMs: 0 });
    const error = await client.loadMyStories().catch((caught) => caught);
    expect(error).toBeInstanceOf(FeishuMcpError);
    expect(error.code).toBe('feishu_tool_error');
    expect(error.message).toContain('list_todo unavailable');
  });

  it('searchByMqlAll stops paginating when a later page fails', async () => {
    const server = toolServer({
      search_by_mql: (args) => {
        if (args.session_id) return toolError('page 2 failed');
        return toolPayload({
          list: [{ count: 120, group_infos: [{ group_id: 'g1' }] }],
          session_id: 'sess-1',
          data: {
            g1: [
              {
                moql_field_list: [
                  { key: 'work_item_id', value: { string_value: '9001' } },
                  { key: 'name', value: { string_value: '第一页' } },
                ],
              },
            ],
          },
        });
      },
    });
    const client = new FeishuProjectClient({ token: 't', fetchImpl: server.fetchImpl, retryDelayMs: 0 });
    const result = await client.searchByMqlAll({ projectKey: 'p1', mql: 'SELECT 1' });
    expect(result.rows).toEqual([{ work_item_id: '9001', name: '第一页' }]);
    expect(result.count).toBe(120);
    expect(result.totalRows).toBe(1);
  });
});

describe('FeishuProjectClient — dev node lookup', () => {
  it('returns the node name from get_node_detail without fabricating anything', async () => {
    const server = toolServer({
      get_node_detail: () => toolPayload({ nodes: [{ node_id: 'dev-node-1', node_name: '开发联调', state: 'doing' }] }),
    });
    const client = new FeishuProjectClient({ token: 't', fetchImpl: server.fetchImpl, retryDelayMs: 0 });
    expect(await client.getDevNode({ projectKey: 'chapanda_project', devNodeId: 'dev-node-1' })).toEqual({
      ok: true,
      id: 'dev-node-1',
      name: '开发联调',
    });
    const call = server.requests.find((request) => request.body?.params?.name === 'get_node_detail');
    expect(call.body.params.arguments).toEqual({ project_key: 'chapanda_project', node_id_list: ['dev-node-1'] });
  });

  it('passes workItemId through and matches nested state_key nodes', async () => {
    const server = toolServer({
      get_node_detail: () =>
        toolPayload({ node_info: { nodes: [{ state_key: 'dev-node-1', state_name: '开发联调' }] } }),
    });
    const client = new FeishuProjectClient({ token: 't', fetchImpl: server.fetchImpl, retryDelayMs: 0 });
    expect(
      await client.getDevNode({ projectKey: 'chapanda_project', devNodeId: 'dev-node-1', workItemId: '712374811' }),
    ).toEqual({ ok: true, id: 'dev-node-1', name: '开发联调' });
    const call = server.requests.find((request) => request.body?.params?.name === 'get_node_detail');
    expect(call.body.params.arguments).toEqual({
      project_key: 'chapanda_project',
      work_item_id: '712374811',
      node_id_list: ['dev-node-1'],
    });
  });

  it('retries via the first story of the project when the project-level lookup has no node', async () => {
    let nodeCalls = 0;
    const server = toolServer({
      get_node_detail: () => {
        nodeCalls += 1;
        if (nodeCalls === 1) return toolPayload({ nodes: [{ node_id: 'other-node', node_name: '别的节点' }] });
        return toolPayload({ nodes: [{ node_id: 'dev-node-1', node_name: '开发联调' }] });
      },
      list_todo: () =>
        toolPayload({
          total: 1,
          list: [
            {
              work_item_info: { work_item_id: '712374811', work_item_type_key: 'story', work_item_name: '需求' },
              project_key: 'chapanda_project',
            },
          ],
        }),
    });
    const client = new FeishuProjectClient({ token: 't', fetchImpl: server.fetchImpl, retryDelayMs: 0 });
    expect(await client.getDevNode({ projectKey: 'chapanda_project', devNodeId: 'dev-node-1' })).toEqual({
      ok: true,
      id: 'dev-node-1',
      name: '开发联调',
    });
    expect(nodeCalls).toBe(2);
    const second = server.requests.filter((request) => request.body?.params?.name === 'get_node_detail')[1];
    expect(second.body.params.arguments).toEqual({
      project_key: 'chapanda_project',
      work_item_id: '712374811',
      node_id_list: ['dev-node-1'],
    });
  });

  it('reports a readable {ok:false} when the tool is unavailable, the node is missing or args are missing', async () => {
    const unavailable = toolServer({ get_node_detail: () => toolError('unknown tool: get_node_detail') });
    const unavailableClient = new FeishuProjectClient({
      token: 't',
      fetchImpl: unavailable.fetchImpl,
      retryDelayMs: 0,
    });
    expect(await unavailableClient.getDevNode({ projectKey: 'p1', devNodeId: 'dev-node-1' })).toEqual({
      ok: false,
      message: '当前飞书项目 MCP 未提供节点查询能力，无法读取开发联调节点名称。',
    });
    expect(unavailable.requests.filter((request) => request.body?.params?.name === 'list_todo')).toHaveLength(0);

    expect(await unavailableClient.getDevNode({})).toEqual({
      ok: false,
      message: '缺少 projectKey 或 devNodeId，无法查询开发联调节点。',
    });

    const missing = toolServer({
      get_node_detail: () => toolPayload({ nodes: [{ node_id: 'some-other-node', node_name: '其他' }] }),
      list_todo: () => toolError('no stories'),
      search_by_mql: () => toolError('no stories'),
    });
    const missingClient = new FeishuProjectClient({ token: 't', fetchImpl: missing.fetchImpl, retryDelayMs: 0 });
    const result = await missingClient.getDevNode({ projectKey: 'chapanda_project', devNodeId: 'dev-node-1' });
    expect(result.ok).toBe(false);
    expect(result.message).toContain('dev-node-1');
  });

  it('rethrows token failures from get_node_detail', async () => {
    const server = toolServer({ get_node_detail: () => toolError('401 token invalid') });
    const client = new FeishuProjectClient({ token: 't', fetchImpl: server.fetchImpl, retryDelayMs: 0 });
    await expect(client.getDevNode({ projectKey: 'p1', devNodeId: 'dev-node-1' })).rejects.toMatchObject({
      code: 'feishu_token_invalid',
    });
  });
});

describe('FeishuProjectClient — workflow node listing', () => {
  it('lists every workflow node from the real get_node_detail payload', async () => {
    const server = toolServer({
      get_node_detail: () =>
        toolPayload({
          workflow_template: { template_id: 2219778 },
          list: [
            {
              basic: {
                node_uuid: 'node_state_16_712374811',
                node_key: 'state_16',
                name: '技术设计评审',
                status: 'doing',
              },
            },
            {
              basic: {
                node_uuid: 'node_state_6_712374811',
                node_key: 'state_6',
                name: '开发联调',
                status: 'not_started',
              },
            },
          ],
        }),
    });
    const client = new FeishuProjectClient({ token: 't', fetchImpl: server.fetchImpl, retryDelayMs: 0 });
    expect(await client.listWorkItemNodes({ projectKey: 'p1', workItemId: '712374811' })).toEqual([
      { id: 'node_state_16_712374811', key: 'state_16', name: '技术设计评审', status: 'doing' },
      { id: 'node_state_6_712374811', key: 'state_6', name: '开发联调', status: 'not_started' },
    ]);
    const call = server.requests.find((request) => request.body?.params?.name === 'get_node_detail');
    expect(call.body.params.arguments).toEqual({
      project_key: 'p1',
      work_item_id: '712374811',
      node_id_list: ['_all'],
    });
  });

  it('normalizes alternate node payloads, skips nameless entries and returns empty for missing args', async () => {
    const server = toolServer({
      get_node_detail: () =>
        toolPayload({
          node_info: {
            nodes: [
              { node_id: 'dev-node-1', node_name: '开发联调', state: 'doing' },
              { node_id: 'missing-name' },
              { state_key: 'state_8', state_name: '提测' },
            ],
          },
        }),
    });
    const client = new FeishuProjectClient({ token: 't', fetchImpl: server.fetchImpl, retryDelayMs: 0 });
    expect(await client.listWorkItemNodes({ projectKey: 'p1', workItemId: '712374811' })).toEqual([
      { id: 'dev-node-1', key: 'dev-node-1', name: '开发联调', status: 'doing' },
      { id: 'state_8', key: 'state_8', name: '提测', status: null },
    ]);
    expect(await client.listWorkItemNodes({})).toEqual([]);
    expect(await client.listWorkItemNodes({ projectKey: 'p1' })).toEqual([]);
  });
});

describe('FeishuProjectClient — findExistingDevTask / createDevTask', () => {
  const STORY_ID = '712374812';
  const STORY_URL = 'https://project.feishu.cn/chapanda_project/story/detail/712374812';

  it('finds an existing subtask through get_node_detail and builds the URL when absent', async () => {
    let payload = {
      nodes: [
        {
          node_id: 'dev-node',
          node_name: '开发联调',
          sub_tasks: [
            { task_id: 't-1', name: '【前端】商品列表', url: 'https://project.feishu.cn/p/sub_task/detail/t-1' },
          ],
        },
      ],
    };
    const server = toolServer({ get_node_detail: () => toolPayload(payload) });
    const client = new FeishuProjectClient({ token: 't', fetchImpl: server.fetchImpl, retryDelayMs: 0 });
    expect(
      await client.findExistingDevTask({
        projectKey: 'chapanda_project',
        title: '【前端】商品列表',
        storyId: STORY_ID,
        devNodeId: 'dev-node',
      }),
    ).toEqual({ id: 't-1', url: 'https://project.feishu.cn/p/sub_task/detail/t-1' });
    const args = server.requests.find((request) => request.body?.params?.name === 'get_node_detail').body.params
      .arguments;
    expect(args).toEqual({
      project_key: 'chapanda_project',
      work_item_id: STORY_ID,
      need_sub_task: true,
      node_id_list: ['dev-node'],
    });

    payload = { nodes: [{ node_id: 'dev-node', task_list: [{ id: 't-2', task_name: '【前端】详情' }] }] };
    expect(
      await client.findExistingDevTask({ projectKey: 'chapanda_project', title: '【前端】详情', storyId: STORY_ID }),
    ).toEqual({ id: 't-2', url: 'https://project.feishu.cn/chapanda_project/sub_task/detail/t-2' });
    expect(await client.findExistingDevTask({})).toBeNull();
    expect(await client.findExistingDevTask({ projectKey: 'chapanda_project', title: '' })).toBeNull();
  });

  it('falls back to MQL on 子任务 / 任务 and returns null when not found (never throws)', async () => {
    const server = toolServer({
      search_by_mql: (args) => {
        if (String(args.mql).includes('`子任务`')) {
          return toolPayload({
            data: {
              g: [
                {
                  moql_field_list: [
                    { key: 'work_item_id', value: { string_value: 'sub-77' } },
                    { key: 'name', value: { string_value: '【前端】商品列表' } },
                  ],
                },
              ],
            },
          });
        }
        return toolError('unexpected table');
      },
    });
    const client = new FeishuProjectClient({ token: 't', fetchImpl: server.fetchImpl, retryDelayMs: 0 });
    expect(await client.findExistingDevTask({ projectKey: 'chapanda_project', title: '【前端】商品列表' })).toEqual({
      id: 'sub-77',
      url: 'https://project.feishu.cn/chapanda_project/sub_task/detail/sub-77',
    });
    const mql = server.requests.find((request) => request.body?.params?.name === 'search_by_mql').body.params.arguments
      .mql;
    expect(mql).toContain('`子任务`');

    const secondTable = toolServer({
      search_by_mql: (args) => {
        if (String(args.mql).includes('`子任务`')) return toolError('unknown table');
        return toolPayload({
          data: {
            g: [
              {
                moql_field_list: [
                  { key: 'work_item_id', value: { string_value: 'task-88' } },
                  { key: 'name', value: { string_value: '【前端】另一任务' } },
                ],
              },
            ],
          },
        });
      },
    });
    const secondClient = new FeishuProjectClient({ token: 't', fetchImpl: secondTable.fetchImpl, retryDelayMs: 0 });
    expect(
      await secondClient.findExistingDevTask({ projectKey: 'chapanda_project', title: '【前端】另一任务' }),
    ).toEqual({ id: 'task-88', url: 'https://project.feishu.cn/chapanda_project/sub_task/detail/task-88' });

    const missing = toolServer({});
    const missingClient = new FeishuProjectClient({ token: 't', fetchImpl: missing.fetchImpl, retryDelayMs: 0 });
    expect(
      await missingClient.findExistingDevTask({ projectKey: 'chapanda_project', title: '【前端】不存在' }),
    ).toBeNull();

    const brokenNode = toolServer({
      get_node_detail: () => toolError('node detail failed'),
      search_project_info: () => toolError('space lookup failed'),
      search_by_mql: () => toolError('mql failed'),
    });
    const brokenClient = new FeishuProjectClient({ token: 't', fetchImpl: brokenNode.fetchImpl, retryDelayMs: 0 });
    expect(
      await brokenClient.findExistingDevTask({
        projectKey: 'chapanda_project',
        title: '【前端】商品列表',
        storyId: STORY_ID,
      }),
    ).toBeNull();
  });

  it('reuses an existing task for the 【前端】<title> name without calling update_node_subtask', async () => {
    const server = toolServer({
      get_node_detail: () =>
        toolPayload({ nodes: [{ node_id: 'dev-node', sub_tasks: [{ task_id: 't-1', name: '【前端】商品列表' }] }] }),
      update_node_subtask: () => toolPayload({ task_id: 'should-not-be-created' }),
    });
    const client = new FeishuProjectClient({ token: 't', fetchImpl: server.fetchImpl, retryDelayMs: 0 });
    const result = await client.createDevTask({
      projectKey: 'chapanda_project',
      devNodeId: 'dev-node',
      storyId: STORY_ID,
      storyUrl: STORY_URL,
      title: '商品列表',
      estimateHours: 8,
      verificationPoints: ['列表刷新', '空态'],
      idempotencyKey: 'iter-1-task-1',
    });
    expect(result).toMatchObject({ ok: true, id: 't-1', reused: true });
    expect(server.requests.filter((request) => request.body?.params?.name === 'update_node_subtask')).toHaveLength(0);
  });

  it('creates 【前端】<title> with estimate + description and returns the new task id/url', async () => {
    const server = toolServer({
      get_node_detail: () => toolPayload({ nodes: [{ node_id: 'dev-node', sub_tasks: [] }] }),
      update_node_subtask: () =>
        toolPayload({ task_id: 't-9', url: 'https://project.feishu.cn/chapanda_project/task/9' }),
    });
    const client = new FeishuProjectClient({ token: 't', fetchImpl: server.fetchImpl, retryDelayMs: 0 });
    const result = await client.createDevTask({
      projectKey: 'chapanda_project',
      devNodeId: 'dev-node',
      storyId: STORY_ID,
      storyUrl: STORY_URL,
      title: '商品列表',
      estimateHours: 8,
      verificationPoints: ['列表刷新', '空态'],
      idempotencyKey: 'iter-1-task-1',
    });
    expect(result).toEqual({
      ok: true,
      id: 't-9',
      url: 'https://project.feishu.cn/chapanda_project/task/9',
      reused: false,
    });
    const call = server.requests.find((request) => request.body?.params?.name === 'update_node_subtask');
    const args = call.body.params.arguments;
    expect(args).toMatchObject({
      project_key: 'chapanda_project',
      work_item_id: STORY_ID,
      node_id: 'dev-node',
      action: 'create',
    });
    const fields = Object.fromEntries(args.fields.map((field) => [field.field_key, field.field_value]));
    expect(fields.name).toBe('【前端】商品列表');
    expect(fields.estimate).toBe(8);
    expect(fields.description).toContain(`需求链接：${STORY_URL}`);
    expect(fields.description).toContain('验证点：');
    expect(fields.description).toContain('1. 列表刷新');
    expect(fields.description).toContain('2. 空态');
    expect(fields.description).toContain('幂等键：iter-1-task-1');
  });

  it('does not double-prefix 【前端】 and omits optional fields when absent', async () => {
    const server = toolServer({
      get_node_detail: () => toolPayload({ nodes: [{ node_id: 'dev-node', sub_tasks: [] }] }),
      update_node_subtask: () => toolPayload({ data: { task_id: 't-10' } }),
    });
    const client = new FeishuProjectClient({ token: 't', fetchImpl: server.fetchImpl, retryDelayMs: 0 });
    const result = await client.createDevTask({
      projectKey: 'chapanda_project',
      devNodeId: 'dev-node',
      storyId: STORY_ID,
      title: '【前端】已带前缀',
      verificationPoints: '单个验证点',
    });
    expect(result).toEqual({
      ok: true,
      id: 't-10',
      url: 'https://project.feishu.cn/chapanda_project/sub_task/detail/t-10',
      reused: false,
    });
    const args = server.requests.find((request) => request.body?.params?.name === 'update_node_subtask').body.params
      .arguments;
    const fieldKeys = args.fields.map((field) => field.field_key);
    expect(fieldKeys).toEqual(['name', 'description']);
    const fields = Object.fromEntries(args.fields.map((field) => [field.field_key, field.field_value]));
    expect(fields.name).toBe('【前端】已带前缀');
    expect(fields.description).toBe('验证点：\n1. 单个验证点');
  });

  it('re-finds the task when the create response omits the id; throws when it still cannot be found', async () => {
    let nodeCalls = 0;
    const server = toolServer({
      get_node_detail: () => {
        nodeCalls += 1;
        if (nodeCalls === 1) return toolPayload({ nodes: [{ node_id: 'dev-node', sub_tasks: [] }] });
        return toolPayload({
          nodes: [{ node_id: 'dev-node', sub_tasks: [{ task_id: 't-found', name: '【前端】商品列表' }] }],
        });
      },
      update_node_subtask: () => ({ content: [] }),
    });
    const client = new FeishuProjectClient({ token: 't', fetchImpl: server.fetchImpl, retryDelayMs: 0 });
    const found = await client.createDevTask({
      projectKey: 'chapanda_project',
      devNodeId: 'dev-node',
      storyId: STORY_ID,
      title: '商品列表',
    });
    expect(found).toEqual({
      ok: true,
      id: 't-found',
      url: 'https://project.feishu.cn/chapanda_project/sub_task/detail/t-found',
      reused: false,
    });

    const empty = toolServer({
      get_node_detail: () => toolPayload({ nodes: [{ node_id: 'dev-node', sub_tasks: [] }] }),
      update_node_subtask: () => ({ content: [] }),
    });
    const failing = new FeishuProjectClient({ token: 't', fetchImpl: empty.fetchImpl, retryDelayMs: 0 });
    const error = await failing
      .createDevTask({ projectKey: 'chapanda_project', devNodeId: 'dev-node', storyId: STORY_ID, title: '没有回执' })
      .catch((caught) => caught);
    expect(error).toBeInstanceOf(FeishuMcpError);
    expect(error.code).toBe('feishu_task_sync_failed');
    expect(error.message).toContain('未返回任务 ID');
  });

  it('reuses the existing task on an "already exists" error and falls back to create_workitem on unknown tool', async () => {
    let nodeCalls = 0;
    const alreadyExists = toolServer({
      get_node_detail: () => {
        nodeCalls += 1;
        if (nodeCalls === 1) return toolPayload({ nodes: [{ node_id: 'dev-node', sub_tasks: [] }] });
        return toolPayload({
          nodes: [{ node_id: 'dev-node', sub_tasks: [{ task_id: 't-exist', name: '【前端】商品列表' }] }],
        });
      },
      update_node_subtask: () => toolError('A task with the same name already exists'),
    });
    const alreadyClient = new FeishuProjectClient({ token: 't', fetchImpl: alreadyExists.fetchImpl, retryDelayMs: 0 });
    expect(
      await alreadyClient.createDevTask({
        projectKey: 'chapanda_project',
        devNodeId: 'dev-node',
        storyId: STORY_ID,
        title: '商品列表',
      }),
    ).toMatchObject({ ok: true, id: 't-exist', reused: true });

    const unknownTool = toolServer({
      get_node_detail: () => toolPayload({ nodes: [{ node_id: 'dev-node', sub_tasks: [] }] }),
      update_node_subtask: () => toolError('unknown tool update_node_subtask'),
      create_workitem: () => toolPayload({ work_item_id: 'cw-1' }),
    });
    const unknownClient = new FeishuProjectClient({ token: 't', fetchImpl: unknownTool.fetchImpl, retryDelayMs: 0 });
    const fallback = await unknownClient.createDevTask({
      projectKey: 'chapanda_project',
      devNodeId: 'dev-node',
      storyId: STORY_ID,
      title: '商品列表',
      estimateHours: '4',
      verificationPoints: ['验证一'],
    });
    expect(fallback).toMatchObject({ ok: true, id: 'cw-1', reused: false });
    const createCall = unknownTool.requests.find((request) => request.body?.params?.name === 'create_workitem');
    expect(createCall).toBeTruthy();
    const args = createCall.body.params.arguments;
    expect(args.project_key).toBe('chapanda_project');
    expect(args.work_item_type).toBe('task');
    const fields = Object.fromEntries(args.fields.map((field) => [field.field_key, field.field_value]));
    expect(fields.name).toBe('【前端】商品列表');
    expect(fields.estimate).toBe(4);
    expect(fields.parent_work_item).toEqual([712374812]);

    // If the lookup after an unknown-tool error finds the task, do not call create_workitem.
    let findCalls = 0;
    const raced = toolServer({
      get_node_detail: () => {
        findCalls += 1;
        if (findCalls === 1) return toolPayload({ nodes: [{ node_id: 'dev-node', sub_tasks: [] }] });
        return toolPayload({
          nodes: [{ node_id: 'dev-node', sub_tasks: [{ task_id: 't-race', name: '【前端】竞态' }] }],
        });
      },
      update_node_subtask: () => toolError('unknown tool update_node_subtask'),
      create_workitem: () => toolPayload({ work_item_id: 'cw-should-not-happen' }),
    });
    const racedClient = new FeishuProjectClient({ token: 't', fetchImpl: raced.fetchImpl, retryDelayMs: 0 });
    expect(
      await racedClient.createDevTask({
        projectKey: 'chapanda_project',
        devNodeId: 'dev-node',
        storyId: STORY_ID,
        title: '竞态',
      }),
    ).toMatchObject({ ok: true, id: 't-race', reused: true });
    expect(raced.requests.filter((request) => request.body?.params?.name === 'create_workitem')).toHaveLength(0);
  });

  it('maps create failures to feishu_task_sync_failed and preserves token errors', async () => {
    const boom = toolServer({
      get_node_detail: () => toolPayload({ nodes: [{ node_id: 'dev-node', sub_tasks: [] }] }),
      update_node_subtask: () => toolError('boom from the gateway'),
    });
    const boomClient = new FeishuProjectClient({ token: 't', fetchImpl: boom.fetchImpl, retryDelayMs: 0 });
    const error = await boomClient
      .createDevTask({ projectKey: 'chapanda_project', devNodeId: 'dev-node', storyId: STORY_ID, title: '失败任务' })
      .catch((caught) => caught);
    expect(error).toBeInstanceOf(FeishuMcpError);
    expect(error.code).toBe('feishu_task_sync_failed');
    expect(error.message).toContain('创建飞书开发联调任务失败');
    expect(error.message).toContain('boom from the gateway');

    const token = toolServer({
      get_node_detail: () => toolPayload({ nodes: [{ node_id: 'dev-node', sub_tasks: [] }] }),
      update_node_subtask: () => toolError('401 token invalid'),
    });
    const tokenClient = new FeishuProjectClient({ token: 't', fetchImpl: token.fetchImpl, retryDelayMs: 0 });
    await expect(
      tokenClient.createDevTask({
        projectKey: 'chapanda_project',
        devNodeId: 'dev-node',
        storyId: STORY_ID,
        title: 'x',
      }),
    ).rejects.toMatchObject({ code: 'feishu_token_invalid' });

    const missing = new FeishuProjectClient({ token: 't', fetchImpl: async () => jsonResponse({}), retryDelayMs: 0 });
    const missingError = await missing.createDevTask({ title: 'x' }).catch((caught) => caught);
    expect(missingError).toBeInstanceOf(FeishuMcpError);
    expect(missingError.code).toBe('feishu_task_sync_failed');
  });
});

describe('FeishuProjectClient — error mapping', () => {
  it('maps HTTP 401/500 and network failures to stable codes', async () => {
    const unauthorized = new FeishuProjectClient({
      token: 't',
      fetchImpl: async () => jsonResponse({ message: 'bad token' }, 401),
      retryDelayMs: 0,
    });
    await expect(unauthorized.verify()).rejects.toMatchObject({ code: 'feishu_token_invalid', status: 401 });

    let serverCalls = 0;
    const server = new FeishuProjectClient({
      token: 't',
      fetchImpl: async () => {
        serverCalls += 1;
        return jsonResponse({ message: 'oops' }, 500);
      },
      retryDelayMs: 0,
    });
    await expect(server.verify()).rejects.toMatchObject({ code: 'feishu_mcp_http_error', status: 500 });
    expect(serverCalls).toBe(2);

    let networkCalls = 0;
    const network = new FeishuProjectClient({
      token: 't',
      fetchImpl: async () => {
        networkCalls += 1;
        throw new TypeError('socket hang up');
      },
      retryDelayMs: 0,
    });
    await expect(network.verify()).rejects.toMatchObject({ code: 'feishu_mcp_network_error' });
    expect(networkCalls).toBe(2);
  });

  it('maps empty / JSON-RPC-error initialize responses and tolerates a 400 on the initialized notification', async () => {
    const empty = new FeishuProjectClient({
      token: 't',
      fetchImpl: async () => new Response('', { status: 200 }),
      retryDelayMs: 0,
    });
    await expect(empty.verify()).rejects.toMatchObject({ code: 'feishu_mcp_protocol_error' });

    const rpcError = new FeishuProjectClient({
      token: 't',
      fetchImpl: async () => jsonResponse({ jsonrpc: '2.0', id: 1, error: { code: -32600, message: 'bad init' } }),
      retryDelayMs: 0,
    });
    const initError = await rpcError.verify().catch((caught) => caught);
    expect(initError.code).toBe('feishu_mcp_protocol_error');
    expect(initError.message).toContain('bad init');

    const tolerated = createMcpFetch(
      async (name) => (name === 'search_project_info' ? toolPayload(baseSpaces) : toolError('unexpected')),
      { notificationStatus: 400 },
    );
    const toleratedClient = new FeishuProjectClient({ token: 't', fetchImpl: tolerated.fetchImpl, retryDelayMs: 0 });
    expect((await toleratedClient.verify()).ok).toBe(true);
  });

  it('retries once when a session disappears or expires', async () => {
    const emptyTool = toolServer({ search_project_info: () => new Response('', { status: 200 }) });
    const emptyClient = new FeishuProjectClient({ token: 't', fetchImpl: emptyTool.fetchImpl, retryDelayMs: 0 });
    await expect(emptyClient.verify()).rejects.toMatchObject({ code: 'feishu_mcp_protocol_error' });
    expect(emptyTool.requests.filter((request) => request.body?.method === 'initialize')).toHaveLength(2);

    let attempts = 0;
    const expired = toolServer({
      search_project_info: () => {
        attempts += 1;
        if (attempts === 1) {
          return jsonResponse({ jsonrpc: '2.0', id: 999, error: { code: -32000, message: 'session expired' } });
        }
        return toolPayload(baseSpaces);
      },
    });
    const expiredClient = new FeishuProjectClient({ token: 't', fetchImpl: expired.fetchImpl, retryDelayMs: 0 });
    expect((await expiredClient.verify()).ok).toBe(true);
    expect(attempts).toBe(2);

    const noSession = createMcpFetch(
      async (name) => (name === 'search_project_info' ? new Response('', { status: 200 }) : toolError('unexpected')),
      { sessionId: null },
    );
    const noSessionClient = new FeishuProjectClient({ token: 't', fetchImpl: noSession.fetchImpl, retryDelayMs: 0 });
    await expect(noSessionClient.verify()).rejects.toMatchObject({ code: 'feishu_mcp_protocol_error' });

    const rpcFailure = toolServer({
      search_project_info: () =>
        jsonResponse({ jsonrpc: '2.0', id: 999, error: { code: -32000, message: 'bad things happened' } }),
    });
    const rpcClient = new FeishuProjectClient({ token: 't', fetchImpl: rpcFailure.fetchImpl, retryDelayMs: 0 });
    const rpcCaught = await rpcClient.verify().catch((caught) => caught);
    expect(rpcCaught.code).toBe('feishu_mcp_protocol_error');
    expect(rpcCaught.message).toContain('bad things happened');
  });

  it('maps tool isError payloads to feishu_tool_error / feishu_token_invalid', async () => {
    const generic = toolServer({ search_project_info: () => toolError('something went wrong') });
    const genericClient = new FeishuProjectClient({ token: 't', fetchImpl: generic.fetchImpl, retryDelayMs: 0 });
    await expect(genericClient.verify()).rejects.toMatchObject({ code: 'feishu_tool_error' });

    const auth = toolServer({ search_project_info: () => toolError('401 unauthorized') });
    const authClient = new FeishuProjectClient({ token: 't', fetchImpl: auth.fetchImpl, retryDelayMs: 0 });
    await expect(authClient.verify()).rejects.toMatchObject({ code: 'feishu_token_invalid' });

    const jsonError = toolServer({
      search_project_info: () => ({ content: [{ type: 'text', text: '{"error":"json tool error"}' }], isError: true }),
    });
    const jsonClient = new FeishuProjectClient({ token: 't', fetchImpl: jsonError.fetchImpl, retryDelayMs: 0 });
    const jsonCaught = await jsonClient.verify().catch((caught) => caught);
    expect(jsonCaught.message).toContain('json tool error');

    const messageError = toolServer({
      search_project_info: () => ({
        content: [{ type: 'text', text: '{"message":"json message error"}' }],
        isError: true,
      }),
    });
    const messageClient = new FeishuProjectClient({ token: 't', fetchImpl: messageError.fetchImpl, retryDelayMs: 0 });
    const messageCaught = await messageClient.verify().catch((caught) => caught);
    expect(messageCaught.message).toContain('json message error');

    const noText = toolServer({
      search_project_info: () => ({ content: [], isError: true }),
    });
    const noTextClient = new FeishuProjectClient({ token: 't', fetchImpl: noText.fetchImpl, retryDelayMs: 0 });
    const noTextCaught = await noTextClient.verify().catch((caught) => caught);
    expect(noTextCaught.message).toContain('飞书项目工具调用失败');
  });
});

/* ========================================================================== FeishuDocClient */

describe('FeishuDocClient', () => {
  const accessToken = 'feishu-user-access-token-1234';

  it('verify() calls /authen/v1/user_info with a Bearer token and returns the user detail', async () => {
    let body = { code: 0, data: { name: '张三', email: 'zhang@example.com' } };
    const { fetchImpl, requests } = createFetch(() => jsonResponse(body));
    const client = new FeishuDocClient({ token: accessToken, fetchImpl, retryDelayMs: 0 });
    expect(await client.verify()).toEqual({
      ok: true,
      message: '飞书云文档连接正常',
      detail: '张三 · zhang@example.com',
      apiOk: true,
    });
    expect(requests[0].url).toBe('https://open.feishu.cn/open-apis/authen/v1/user_info');
    expect(requests[0].headers.authorization).toBe(`Bearer ${accessToken}`);

    body = { code: 0, data: { user: { en_name: 'Li Si', enterprise_email: 'li@corp.example' } } };
    expect(await client.verify()).toMatchObject({ ok: true, detail: 'Li Si · li@corp.example' });

    body = { code: 0, data: { user_id: 'u_1' } };
    expect(await client.verify()).toMatchObject({ ok: true, detail: 'u_1' });

    body = { name: '王五' };
    expect(await client.verify()).toMatchObject({ ok: true, detail: '王五' });

    body = { code: 0, data: {} };
    expect(await client.verify()).toMatchObject({ ok: true, detail: null });
  });

  it('verify() maps auth failures, other API errors, server errors and network errors without throwing', async () => {
    const statusOf = async (responder) =>
      new FeishuDocClient({
        token: 'bad-token',
        fetchImpl: createFetch(responder).fetchImpl,
        retryDelayMs: 0,
      }).verify();

    expect(await statusOf(() => jsonResponse({ message: 'unauthorized' }, 401))).toEqual({
      ok: false,
      message: '飞书云文档凭证无效或已过期',
      status: 'auth_failed',
      apiOk: false,
    });
    expect((await statusOf(() => jsonResponse({ message: 'forbidden' }, 403))).status).toBe('auth_failed');
    expect((await statusOf(() => jsonResponse({ code: 99991663, msg: 'Invalid access token' }))).status).toBe(
      'auth_failed',
    );
    expect((await statusOf(() => jsonResponse({ code: 99991663, msg: 'Invalid access token' }, 400))).status).toBe(
      'auth_failed',
    );

    const other = new FeishuDocClient({
      token: 'bad-token',
      fetchImpl: createFetch(() => jsonResponse({ code: 99991600, msg: 'something else' })).fetchImpl,
      retryDelayMs: 0,
    });
    const otherResult = await other.verify();
    expect(otherResult).toMatchObject({ ok: false, status: 'unknown', apiOk: false });
    expect(otherResult.message).toContain('something else');
    expect(otherResult.message).toContain('99991600');

    const server = createFetch(() => jsonResponse({ message: 'server down' }, 500));
    const serverResult = await new FeishuDocClient({
      token: 't',
      fetchImpl: server.fetchImpl,
      retryDelayMs: 0,
    }).verify();
    expect(serverResult.status).toBe('unreachable');
    expect(serverResult.message).toContain('server down');
    expect(server.requests).toHaveLength(2);

    const network = createFetch(() => {
      throw new TypeError('socket hang up');
    });
    const networkToken = 'doc-access-token-1234';
    const networkResult = await new FeishuDocClient({
      token: networkToken,
      fetchImpl: network.fetchImpl,
      retryDelayMs: 0,
    }).verify();
    expect(networkResult.status).toBe('unreachable');
    expect(networkResult.message).toContain('网络请求失败');
    expect(networkResult.message).not.toContain(networkToken);
    expect(network.requests).toHaveLength(2);
  });

  it('parseFeishuDocToken parses docx/docs links, lark tenants and raw tokens; rejects junk', () => {
    expect(parseFeishuDocToken('https://chapanda.feishu.cn/docx/doxcnABCDEFGH123?from=copylink')).toBe(
      'doxcnABCDEFGH123',
    );
    expect(parseFeishuDocToken('https://chapanda.feishu.cn/docx/doxcnABCDEFGH123/')).toBe('doxcnABCDEFGH123');
    expect(parseFeishuDocToken('https://chapanda.feishu.cn/docs/doccnABCDEFGH123')).toBe('doccnABCDEFGH123');
    expect(parseFeishuDocToken('https://x.larksuite.com/docx/doxcnABCDEFGH123')).toBe('doxcnABCDEFGH123');
    expect(parseFeishuDocToken('https://x.larkoffice.com/docs/doccnABCDEFGH123')).toBe('doccnABCDEFGH123');
    expect(parseFeishuDocToken('doxcnRAWTOKEN123456')).toBe('doxcnRAWTOKEN123456');
    expect(parseFeishuDocToken('https://chapanda.feishu.cn/docx/doxcn%20bad')).toBeNull();
    expect(parseFeishuDocToken('https://example.com/docx/doxcnABCDEFGH123')).toBeNull();
    expect(parseFeishuDocToken('https://chapanda.feishu.cn/wiki/wikcnABCDEFGH123')).toBeNull();
    expect(parseFeishuDocToken('https://chapanda.feishu.cn/docx/ab')).toBeNull();
    expect(parseFeishuDocToken('not-a-url')).toBeNull();
    expect(parseFeishuDocToken('')).toBeNull();
    expect(parseFeishuDocToken(null)).toBeNull();
    expect(parseFeishuDocToken('https://x.feishu.cn/docx/%E0%A4%A')).toBeNull();
    expect(parseFeishuDocToken('http://[')).toBeNull();
    expect(parseFeishuDocToken('chapanda.feishu.cn/docx/doxcnABCDEFGH123')).toBeNull();
  });

  it('fetchDocument returns token/title/content/sha256/fetchedAt and hits raw_content with the Bearer token', async () => {
    const content = '# PRD\n\n- 需求 A';
    const now = new Date('2026-12-29T05:00:00.000Z');
    const { fetchImpl, requests } = createFetch(() =>
      jsonResponse({ code: 0, data: { title: '商品列表 PRD', content } }),
    );
    const client = new FeishuDocClient({ token: accessToken, fetchImpl, retryDelayMs: 0, now: () => now });
    const doc = await client.fetchDocument({ url: 'https://chapanda.feishu.cn/docx/doxcnABCDEFGH123?from=copylink' });
    expect(doc).toEqual({
      token: 'doxcnABCDEFGH123',
      title: '商品列表 PRD',
      content,
      sha256: createHash('sha256').update(content, 'utf8').digest('hex'),
      fetchedAt: '2026-12-29T05:00:00.000Z',
    });
    expect(requests[0].url).toBe(
      'https://open.feishu.cn/open-apis/docx/v1/documents/doxcnABCDEFGH123/raw_content?lang=0',
    );
    expect(requests[0].headers.authorization).toBe(`Bearer ${accessToken}`);
  });

  it('fetchDocument accepts raw tokens / raw_content / document titles and omits title when absent', async () => {
    const { fetchImpl } = createFetch(() =>
      jsonResponse({ code: 0, data: { raw_content: '内容一', document: { title: '嵌套标题' } } }),
    );
    const client = new FeishuDocClient({
      token: 't',
      fetchImpl,
      retryDelayMs: 0,
      now: () => '2026-12-29T06:00:00.000Z',
    });
    const doc = await client.fetchDocument({ url: 'doxcnRAWTOKEN123456' });
    expect(doc).toMatchObject({ token: 'doxcnRAWTOKEN123456', title: '嵌套标题', content: '内容一' });
    expect(doc.fetchedAt).toBe('2026-12-29T06:00:00.000Z');

    const noTitle = createFetch(() => jsonResponse({ code: 0, data: { rawContent: '内容二' } }));
    const noTitleDoc = await new FeishuDocClient({
      token: 't',
      fetchImpl: noTitle.fetchImpl,
      retryDelayMs: 0,
    }).fetchDocument({
      url: 'doxcnRAWTOKEN123456',
    });
    expect(noTitleDoc).not.toHaveProperty('title');
    expect(noTitleDoc.content).toBe('内容二');
  });

  it('fetchDocument throws prd_invalid for bad links or empty content', async () => {
    const client = new FeishuDocClient({
      token: 't',
      fetchImpl: createFetch(() => jsonResponse({ code: 0, data: {} })).fetchImpl,
      retryDelayMs: 0,
    });
    await expect(client.fetchDocument({ url: 'not-a-url' })).rejects.toMatchObject({ code: 'prd_invalid' });
    await expect(client.fetchDocument({})).rejects.toMatchObject({ code: 'prd_invalid' });
    await expect(client.fetchDocument({ url: 'doxcnRAWTOKEN123456' })).rejects.toMatchObject({ code: 'prd_invalid' });

    const emptyString = new FeishuDocClient({
      token: 't',
      fetchImpl: createFetch(() => jsonResponse({ code: 0, data: { content: '   ' } })).fetchImpl,
      retryDelayMs: 0,
    });
    await expect(emptyString.fetchDocument({ url: 'doxcnRAWTOKEN123456' })).rejects.toMatchObject({
      code: 'prd_invalid',
    });
  });

  it('fetchDocument throws prd_unreachable for API / auth / HTTP / network failures without leaking secrets', async () => {
    const token = 'doxcnABCDEFGH123';
    const run = (responder) =>
      new FeishuDocClient({
        token: accessToken,
        fetchImpl: createFetch(responder).fetchImpl,
        retryDelayMs: 0,
      }).fetchDocument({
        url: `https://chapanda.feishu.cn/docx/${token}`,
      });

    const apiError = await run(() => jsonResponse({ code: 1770002, msg: 'document not found' })).catch(
      (error) => error,
    );
    expect(apiError).toBeInstanceOf(StoryPilotError);
    expect(apiError.code).toBe('prd_unreachable');
    expect(apiError.message).toContain('document not found');
    expect(apiError.message).toContain('1770002');
    expect(apiError.message).toContain('尾号');
    expect(apiError.message).not.toContain(token);
    expect(apiError.message).not.toContain(accessToken);

    const authCode = await run(() => jsonResponse({ code: 99991663, msg: 'Invalid access token' })).catch(
      (error) => error,
    );
    expect(authCode.code).toBe('prd_unreachable');
    expect(authCode.message).toContain('凭证无效或已过期');

    const authHttp = await run(() => jsonResponse({ message: 'unauthorized' }, 401)).catch((error) => error);
    expect(authHttp.code).toBe('prd_unreachable');
    expect(authHttp.message).toContain('凭证无效或已过期');

    const server = createFetch(() => jsonResponse({ message: 'server error' }, 500));
    const serverError = await new FeishuDocClient({ token: accessToken, fetchImpl: server.fetchImpl, retryDelayMs: 0 })
      .fetchDocument({ url: `https://chapanda.feishu.cn/docx/${token}` })
      .catch((error) => error);
    expect(serverError.code).toBe('prd_unreachable');
    expect(serverError.message).toContain('server error');
    expect(server.requests).toHaveLength(2);

    const network = createFetch(() => {
      throw new TypeError('socket hang up');
    });
    const networkError = await new FeishuDocClient({
      token: accessToken,
      fetchImpl: network.fetchImpl,
      retryDelayMs: 0,
    })
      .fetchDocument({ url: `https://chapanda.feishu.cn/docx/${token}` })
      .catch((error) => error);
    expect(networkError.code).toBe('prd_unreachable');
    expect(networkError.message).toContain('网络请求失败');
    expect(networkError.message).not.toContain(token);
    expect(networkError.message).not.toContain(accessToken);
  });

  it('fetchDocuments accepts strings, raw tokens and {url} entries, and is fail-fast', async () => {
    let call = 0;
    const { fetchImpl } = createFetch(() => {
      call += 1;
      if (call === 1) return jsonResponse({ code: 0, data: { title: 'One', content: 'one' } });
      if (call === 2) return jsonResponse({ code: 0, data: { document: { title: 'Two' }, rawContent: 'two' } });
      return jsonResponse({ code: 0, data: { content: 'three' } });
    });
    const client = new FeishuDocClient({ token: 't', fetchImpl, retryDelayMs: 0 });
    const docs = await client.fetchDocuments([
      'https://chapanda.feishu.cn/docx/doxcnONE12345678',
      'doxcnTWO12345678',
      { url: 'https://chapanda.feishu.cn/docs/doccnTHREE12345678' },
    ]);
    expect(docs.map((doc) => doc.content)).toEqual(['one', 'two', 'three']);
    expect(docs[0].title).toBe('One');
    expect(docs[1].title).toBe('Two');
    expect(docs[2]).not.toHaveProperty('title');

    const single = await client.fetchDocuments('doxcnTHREE12345678');
    expect(single).toHaveLength(1);
    expect(await client.fetchDocuments()).toEqual([]);
    expect(await client.fetchDocuments(null)).toEqual([]);
    await expect(client.fetchDocuments(['not-a-url'])).rejects.toMatchObject({ code: 'prd_invalid' });
  });
});

/* ========================================================================== ApifoxClient */

function createApifoxMcpFetch(
  handler,
  { sse = false, sessionId = 'apifox-sess-1', tools = [{ name: 'discoverMethods' }, { name: 'readMethod' }] } = {},
) {
  const requests = [];
  const fetchImpl = async (url, init = {}) => {
    const body = parseBody(init);
    const entry = { url: String(url), method: init.method ?? 'GET', headers: init.headers ?? {}, body };
    requests.push(entry);
    if (!body || typeof body !== 'object') return jsonResponse({ error: 'bad request' }, 400);
    if (body.method === 'initialize') {
      const response = {
        jsonrpc: '2.0',
        id: body.id,
        result: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          serverInfo: { name: 'apifox-mcp-server', version: '1.0.0' },
        },
      };
      return sse
        ? sseResponse([response], 200, { 'mcp-session-id': sessionId })
        : jsonResponse(response, 200, { 'mcp-session-id': sessionId });
    }
    if (body.method === 'tools/list') {
      return jsonResponse({ jsonrpc: '2.0', id: body.id, result: { tools } });
    }
    if (body.method === 'tools/call') {
      const outcome = await handler(body.params?.name, body.params?.arguments ?? {}, entry);
      if (outcome instanceof Response) return outcome;
      return jsonResponse({ jsonrpc: '2.0', id: body.id, result: outcome });
    }
    return jsonResponse({ jsonrpc: '2.0', id: body.id, error: { code: -32601, message: 'method not found' } });
  };
  return { fetchImpl, requests };
}

describe('ApifoxClient', () => {
  it('uses MCP initialize → tools/list → readMethod(listProjects) with the required headers', async () => {
    const server = createApifoxMcpFetch(() =>
      toolPayload({
        success: true,
        data: [
          { id: 1, name: '商品中心' },
          { projectId: 2, projectName: '订单中心' },
          { id: '' },
          { id: 1, name: 'dup' },
        ],
      }),
    );
    const client = new ApifoxClient({ token: 'apifox-token-1234', fetchImpl: server.fetchImpl, retryDelayMs: 0 });
    const tools = await client.listTools();
    expect(tools.map((tool) => tool.name)).toEqual(['discoverMethods', 'readMethod']);
    const projects = await client.listProjects();
    expect(projects).toEqual([
      { id: 1, name: '商品中心' },
      { id: 2, name: '订单中心' },
    ]);
    expect(server.requests.map((request) => request.body.method)).toEqual(['initialize', 'tools/list', 'tools/call']);
    expect(server.requests[0].url).toBe('https://api.apifox.com/mcp');
    expect(server.requests[0].headers.authorization).toBe('Bearer apifox-token-1234');
    expect(server.requests[0].headers['x-apifox-api-version']).toBe('2025-09-01');
    expect(server.requests[1].headers['mcp-session-id']).toBe('apifox-sess-1');
    expect(server.requests[2].body.params).toEqual({
      name: 'readMethod',
      arguments: { method: 'listProjects', params: {} },
    });
  });

  it('parses SSE MCP responses and supports a custom endpoint', async () => {
    const server = createApifoxMcpFetch(() => toolPayload({ success: true, data: [{ id: 7, name: 'SSE 项目' }] }), {
      sse: true,
    });
    const client = new ApifoxClient({
      token: 't',
      endpoint: 'https://apifox.example.test/',
      fetchImpl: server.fetchImpl,
      retryDelayMs: 0,
    });
    expect(await client.listProjects()).toEqual([{ id: 7, name: 'SSE 项目' }]);
    expect(server.requests[0].url).toBe('https://apifox.example.test/mcp');
  });

  it('verify() returns projects on success, checks the configured project and maps failures', async () => {
    const okServer = createApifoxMcpFetch(() => toolPayload({ success: true, data: [{ id: '1', name: '商品中心' }] }));
    const verified = await new ApifoxClient({
      token: 't',
      fetchImpl: okServer.fetchImpl,
      retryDelayMs: 0,
    }).verify();
    expect(verified).toMatchObject({ ok: true, message: 'Apifox 连接正常', apiOk: true });
    expect(verified.detail).toContain('MCP 可用 · 2 个工具');
    expect(verified.projects).toEqual([{ id: '1', name: '商品中心' }]);

    const matched = await new ApifoxClient({
      token: 't',
      fetchImpl: okServer.fetchImpl,
      retryDelayMs: 0,
    }).verify({ projectId: '1' });
    expect(matched).toMatchObject({ ok: true, project: { id: '1', name: '商品中心' } });
    expect(matched.detail).toContain('商品中心');

    const missing = await new ApifoxClient({
      token: 't',
      fetchImpl: okServer.fetchImpl,
      retryDelayMs: 0,
    }).verify({ projectId: '999' });
    expect(missing).toMatchObject({ ok: false, status: 'permission_denied', apiOk: false });
    expect(missing.message).toContain('Apifox 项目中未找到或无权访问');

    const auth = await new ApifoxClient({
      token: 't',
      fetchImpl: async () => jsonResponse({ message: 'unauthorized' }, 401),
      retryDelayMs: 0,
    }).verify();
    expect(auth).toMatchObject({ ok: false, status: 'auth_failed' });

    const network = await new ApifoxClient({
      token: 't',
      fetchImpl: async () => {
        throw new Error('boom');
      },
      retryDelayMs: 0,
    }).verify();
    expect(network).toMatchObject({ ok: false, status: 'unreachable' });

    const html = await new ApifoxClient({
      token: 't',
      fetchImpl: async () =>
        new Response('<html>help</html>', { status: 200, headers: { 'content-type': 'text/html' } }),
      retryDelayMs: 0,
    }).verify();
    expect(html).toMatchObject({ ok: false, status: 'unknown', apiOk: false });
    expect(html.message).toContain('非 JSON-RPC');

    const rpcError = await new ApifoxClient({
      token: 't',
      fetchImpl: async () => jsonResponse({ jsonrpc: '2.0', id: 1, error: { code: -32000, message: 'token revoked' } }),
      retryDelayMs: 0,
    }).verify();
    expect(rpcError).toMatchObject({ ok: false, status: 'unknown', apiOk: false });
    expect(rpcError.message).toContain('token revoked');
  });

  it('resolveScope maps a path / project name to a visible project best-effort', async () => {
    const server = createApifoxMcpFetch(() =>
      toolPayload({
        success: true,
        data: [
          { id: 1, name: '商品中心' },
          { id: 2, name: '订单中心' },
        ],
      }),
    );
    const client = new ApifoxClient({ token: 't', fetchImpl: server.fetchImpl, retryDelayMs: 0 });
    expect(await client.resolveScope({ projectName: '订单中心' })).toEqual({ projectId: 2, projectName: '订单中心' });
    expect(await client.resolveScope({ path: '商品中心 / 商品 / SKU' })).toEqual({
      projectId: 1,
      projectName: '商品中心',
    });
    expect(await client.resolveScope({ projectName: '不存在' })).toEqual({ projectName: '不存在' });
    expect(await client.resolveScope()).toEqual({ projectName: '' });
  });
});

/* ========================================================================== CodeupClient */

describe('CodeupClient', () => {
  it('verifies repositories, creates a change request and checks merge status (with repo cache + headers)', async () => {
    const requests = [];
    const fetchImpl = async (url, init = {}) => {
      const u = String(url);
      requests.push({ url: u, method: init.method, headers: init.headers, body: parseBody(init) });
      if (u.includes('/repositories?') && init.method === 'GET') {
        return jsonResponse([
          {
            id: 99,
            name: 'demo-app',
            pathWithNamespace: 'bigdata/Frontend/demo-app',
            webUrl: 'https://codeup.aliyun.com/org-1/bigdata/Frontend/demo-app',
          },
        ]);
      }
      if (u.endsWith('/repositories/99/changeRequests') && init.method === 'POST') {
        return jsonResponse({
          localId: 42,
          webUrl: 'https://codeup.aliyun.com/org-1/bigdata/Frontend/demo-app',
          detailUrl: 'https://codeup.aliyun.com/org-1/bigdata/Frontend/demo-app/change/42',
        });
      }
      if (u.endsWith('/repositories/99/changeRequests/42')) return jsonResponse({ localId: 42, status: 'MERGED' });
      return jsonResponse({ message: 'not found' }, 404);
    };
    const client = new CodeupClient({ token: 'yunxiao_pat_123', fetchImpl, retryDelayMs: 0 });
    const verified = await client.verify({ orgId: 'org-1', repo: 'bigdata/Frontend/demo-app', repoName: 'demo-app' });
    expect(verified.ok).toBe(true);
    expect(verified.repository.id).toBe(99);
    expect(requests[0].headers['x-yunxiao-token']).toBe('yunxiao_pat_123');
    expect(requests[0].url).toContain('/oapi/v1/codeup/organizations/org-1/repositories?search=demo-app');

    const mr = await client.createChangeRequest({
      orgId: 'org-1',
      repo: 'bigdata/Frontend/demo-app',
      repoName: 'demo-app',
      title: 'feat(ui): 商品列表[712374811]',
      description: '## 摘要',
      sourceBranch: 'feat/iter-1',
      targetBranch: 'qa',
    });
    expect(mr).toMatchObject({
      platform: 'yunxiao',
      id: '42',
      number: '42',
      url: 'https://codeup.aliyun.com/org-1/bigdata/Frontend/demo-app/change/42',
      merged: false,
    });
    const post = requests.find((request) => request.method === 'POST');
    expect(post.url).toContain('/oapi/v1/codeup/organizations/org-1/repositories/99/changeRequests');
    expect(post.body).toMatchObject({
      sourceBranch: 'feat/iter-1',
      targetBranch: 'qa',
      sourceProjectId: 99,
      targetProjectId: 99,
    });
    expect(post.body).not.toHaveProperty('createFrom');
    expect(requests.filter((request) => request.url.includes('/repositories?'))).toHaveLength(1);
    expect(
      await client.getChangeRequest({
        orgId: 'org-1',
        repo: 'bigdata/Frontend/demo-app',
        repoName: 'demo-app',
        id: '42',
      }),
    ).toMatchObject({ merged: true });

    const auth = new CodeupClient({
      token: 'bad',
      fetchImpl: async () => jsonResponse({ message: 'unauthorized' }, 401),
      retryDelayMs: 0,
    });
    const authError = await auth.verify({ orgId: 'org-1', repo: 'x' }).catch((error) => error);
    expect(authError).toBeInstanceOf(CodeupError);
    expect(authError.code).toBe('codeup_auth_failed');
  });

  it('prefers detailUrl, recognizes merged flags/statuses and surfaces errorDescription', async () => {
    const responses = {
      alpha: { localId: 1, merged: true },
      beta: { localId: 2, isMerged: true },
      gamma: { localId: 3, status: '已合并' },
      delta: { result: { localId: 4, state: 'MERGED' } },
      epsilon: { data: { localId: 5 } },
    };
    const requests = [];
    const fetchImpl = async (url, init = {}) => {
      const u = String(url);
      requests.push({ url: u, method: init.method, body: parseBody(init) });
      if (u.includes('/repositories?') && init.method === 'GET') {
        const search = new URL(u).searchParams.get('search');
        return jsonResponse([{ id: 70, name: search, pathWithNamespace: `org/${search}` }]);
      }
      if (u.endsWith('/repositories/70/changeRequests') && init.method === 'POST') {
        const u2 = requests[requests.length - 1];
        expect(u2).toBeTruthy();
        return jsonResponse({ localId: 77, detailUrl: 'https://codeup.aliyun.com/org-1/org/demo-app/change/77' });
      }
      return jsonResponse({ localId: 77, status: 'UNDER_REVIEW' });
    };
    const client = new CodeupClient({ token: 'tok', fetchImpl, retryDelayMs: 0 });
    const mr = await client.createChangeRequest({
      orgId: 'org-1',
      repo: 'org/demo-app',
      title: 'feat: x',
      description: 'desc',
      sourceBranch: 'feat/x',
      targetBranch: 'qa',
    });
    expect(mr.url).toBe('https://codeup.aliyun.com/org-1/org/demo-app/change/77');
    expect(mr.merged).toBe(false);
    expect(await client.getChangeRequest({ orgId: 'org-1', repo: 'org/demo-app', id: '77' })).toMatchObject({
      merged: false,
    });

    // merged flag / status variants & unwrap shapes
    for (const [repo, response] of Object.entries(responses)) {
      const variantFetch = async (url, init = {}) => {
        const u = String(url);
        if (u.includes('/repositories?') && init.method === 'GET') {
          return jsonResponse([{ id: 70, name: repo, pathWithNamespace: `org/${repo}` }]);
        }
        if (u.endsWith('/repositories/70/changeRequests') && init.method === 'POST') return jsonResponse(response);
        return jsonResponse({ message: 'not found' }, 404);
      };
      const variantClient = new CodeupClient({ token: 'tok', fetchImpl: variantFetch, retryDelayMs: 0 });
      const created = await variantClient.createChangeRequest({
        orgId: 'org-1',
        repo: `org/${repo}`,
        title: 't',
        description: 'd',
        sourceBranch: 's',
        targetBranch: 'qa',
      });
      expect(created.id).toBe(
        String(responses[repo].localId ?? responses[repo].result?.localId ?? responses[repo].data?.localId),
      );
      const expectedMerged = ['alpha', 'beta', 'gamma', 'delta'].includes(repo);
      expect(created.merged).toBe(expectedMerged);
    }

    const failing = new CodeupClient({
      token: 'tok',
      retryDelayMs: 0,
      fetchImpl: async () =>
        jsonResponse(
          {
            code: 400,
            errorCode: 'BAD_REQUEST',
            errorDescription: 'No enum constant CodeReviewCreateFromEnum.BUG_DOCTOR',
            errorMessage: '400 BAD_REQUEST - No enum constant CodeReviewCreateFromEnum.BUG_DOCTOR',
          },
          400,
        ),
    });
    const failure = await failing
      .verify({ orgId: 'org-1', repo: 'org/demo-app', repoName: 'demo-app' })
      .catch((error) => error);
    expect(failure).toBeInstanceOf(CodeupError);
    expect(failure.code).toBe('codeup_api_error');
    expect(failure.status).toBe(400);
    expect(failure.message).toContain('No enum constant CodeReviewCreateFromEnum.BUG_DOCTOR');
    expect(failure.message).toContain('HTTP 400');
    expect(failure.message).not.toContain('"errorCode"');
  });

  it('normalizes repository payloads, caches repositories and reports missing repo/id errors', async () => {
    const requests = [];
    const fetchImpl = async (url, init = {}) => {
      const u = String(url);
      requests.push({ url: u, method: init.method, body: parseBody(init) });
      if (u.includes('/organizations/org-a/repositories') && !u.includes('/changeRequests') && init.method === 'GET') {
        const search = new URL(u).searchParams.get('search');
        if (search === 'missing' || search === 'ghost') return jsonResponse([]);
        if (search === 'broken') return jsonResponse([{ id: 'abc', name: 'broken', pathWithNamespace: 'org/broken' }]);
        if (search === 'beta') return jsonResponse([{ id: '13', name: 'beta', pathWithNamespace: 'org/beta' }]);
        if (search === 'nested')
          return jsonResponse({ data: { list: [{ id: 21, name: 'nested', pathWithNamespace: 'org/nested' }] } });
        if (search === 'web')
          return jsonResponse([{ id: 31, name: 'web-repo', webUrl: 'https://codeup.aliyun.com/org/web' }]);
        if (search === 'x') return jsonResponse([{ id: 41, name: 'other' }]);
        return jsonResponse({
          result: [
            {
              repositoryId: 12,
              repositoryName: 'alpha',
              path_with_namespace: 'org/alpha',
              web_url: 'https://codeup/org/alpha',
              default_branch: 'main',
            },
            null,
            { id: '14', name: 'beta' },
          ],
        });
      }
      if (u.endsWith('/repositories/13/changeRequests') && init.method === 'POST') {
        return jsonResponse({ localId: '55', state: 'MERGED' });
      }
      return jsonResponse({ message: 'not found' }, 404);
    };
    const client = new CodeupClient({ token: 't', fetchImpl, retryDelayMs: 0 });
    const list = await client.listRepositories('org-a', '');
    expect(list).toHaveLength(2);
    expect(list[0]).toMatchObject({
      id: 12,
      name: 'alpha',
      pathWithNamespace: 'org/alpha',
      webUrl: 'https://codeup/org/alpha',
      defaultBranch: 'main',
    });
    expect(list[1]).toMatchObject({ id: '14', name: 'beta' });
    expect(await client.listRepositories('org-a', 'nested')).toEqual([
      {
        id: 21,
        name: 'nested',
        pathWithNamespace: 'org/nested',
        webUrl: null,
        defaultBranch: null,
        raw: { id: 21, name: 'nested', pathWithNamespace: 'org/nested' },
      },
    ]);
    expect(await client.listRepositories('org-a', 'missing')).toEqual([]);

    expect(await client.verify({ orgId: 'org-a', repo: 'org/web' })).toMatchObject({ repository: { id: 31 } });
    expect(await client.verify({ orgId: 'org-a', repo: 'unknown/x' })).toMatchObject({ repository: { id: 41 } });
    expect(await client.verify({ orgId: 'org-a', repo: 'org/beta' })).toMatchObject({ repository: { id: '13' } });

    const betaMr = await client.createChangeRequest({
      orgId: 'org-a',
      repo: 'org/beta',
      title: 't',
      description: 'd',
      sourceBranch: 's',
      targetBranch: 'qa',
    });
    expect(betaMr).toMatchObject({ id: '55', merged: true });

    const missingOrg = await client.verify({ repo: 'x' }).catch((error) => error);
    expect(missingOrg).toMatchObject({ code: 'codeup_org_missing' });
    const missingRepo = await client
      .createChangeRequest({ orgId: 'org-a', repo: 'org/ghost', title: 't' })
      .catch((error) => error);
    expect(missingRepo).toMatchObject({ code: 'codeup_repo_not_found' });
    const missingId = await client
      .createChangeRequest({ orgId: 'org-a', repo: 'org/broken', title: 't' })
      .catch((error) => error);
    expect(missingId).toMatchObject({ code: 'codeup_repo_id_missing' });
    const missingInfo = await client.createChangeRequest({}).catch((error) => error);
    expect(missingInfo).toMatchObject({ code: 'codeup_repo_missing' });

    // getChangeRequest swallows lookup errors
    expect(await client.getChangeRequest({ orgId: 'org-a', repo: 'org/ghost', id: '1' })).toEqual({
      merged: false,
      raw: null,
    });
    // cached repository means no extra repositories?search= call for beta
    expect(requests.filter((request) => request.url.includes('search=beta'))).toHaveLength(1);
  });

  it('maps 404 / network failures to readable codes', async () => {
    const notFound = new CodeupClient({
      token: 't',
      fetchImpl: async () => jsonResponse({ message: 'missing' }, 404),
      retryDelayMs: 0,
    });
    expect(await notFound.verify({ orgId: 'org-1', repo: 'x' }).catch((error) => error)).toMatchObject({
      code: 'codeup_not_found',
      status: 404,
    });

    const network = new CodeupClient({
      token: 't',
      fetchImpl: async () => {
        throw new TypeError('fetch failed');
      },
      retryDelayMs: 0,
    });
    const networkError = await network.verify({ orgId: 'org-1', repo: 'x' }).catch((error) => error);
    expect(networkError).toBeInstanceOf(CodeupError);
    expect(networkError.code).toBe('codeup_api_error');
    expect(networkError.message).toContain('网络请求失败');
  });
});

/* ========================================================================== GithubClient */

describe('GithubClient', () => {
  it('verifies, creates PRs, finds open PRs and checks merge status; headers are correct', async () => {
    const requests = [];
    const fetchImpl = async (url, init = {}) => {
      const u = String(url);
      requests.push({ url: u, method: init.method, headers: init.headers, body: parseBody(init) });
      if (u.endsWith('/user')) return jsonResponse({ login: 'acme-bot' });
      if (/\/repos\/acme\/demo-app$/.test(u)) {
        return jsonResponse({ full_name: 'acme/demo-app', default_branch: 'main', private: true });
      }
      if (init.method === 'GET' && u.includes('/repos/acme/demo-app/pulls?')) {
        return jsonResponse([{ id: 44, number: 3, html_url: 'https://github.com/acme/demo-app/pull/3' }]);
      }
      if (init.method === 'POST' && u.endsWith('/repos/acme/demo-app/pulls')) {
        return jsonResponse({ id: 1234, number: 7, html_url: 'https://github.com/acme/demo-app/pull/7' });
      }
      if (u.includes('/repos/acme/demo-app/pulls/7')) {
        return jsonResponse({ number: 7, html_url: 'https://github.com/acme/demo-app/pull/7', merged: true });
      }
      if (u.includes('/repos/acme/demo-app/pulls/8')) {
        return jsonResponse({ number: 8, merged_at: '2026-12-29T00:00:00Z' });
      }
      return jsonResponse({ message: 'not found' }, 404);
    };
    const client = new GithubClient({ token: 'ghp_test_token_123', fetchImpl, retryDelayMs: 0 });
    const verified = await client.verify({ owner: 'acme', repo: 'demo-app' });
    expect(verified).toEqual({
      ok: true,
      login: 'acme-bot',
      repository: { fullName: 'acme/demo-app', defaultBranch: 'main', private: true },
    });
    expect(requests[0].headers.authorization).toBe('Bearer ghp_test_token_123');
    expect(requests[0].headers['x-github-api-version']).toBe('2022-11-28');
    expect(requests[0].headers['user-agent']).toBe('feishu-story-pilot');

    expect(await client.verify()).toEqual({ ok: true, login: 'acme-bot', repository: null });

    const pr = await client.createPullRequest({
      owner: 'acme',
      repo: 'demo-app',
      title: 'feat(ui): 商品列表[712374811]',
      head: 'feat/iter-1',
      base: 'qa',
      body: '## 摘要',
    });
    expect(pr).toMatchObject({
      platform: 'github',
      id: '1234',
      number: 7,
      url: 'https://github.com/acme/demo-app/pull/7',
      label: 'GitHub PR #7',
      merged: false,
    });
    const post = requests.find((request) => request.method === 'POST');
    expect(post.body).toMatchObject({ head: 'feat/iter-1', base: 'qa', title: 'feat(ui): 商品列表[712374811]' });

    expect(
      await client.findOpenPull({ owner: 'acme', repo: 'demo-app', head: 'feat/iter-1', base: 'qa' }),
    ).toMatchObject({
      number: 3,
      url: 'https://github.com/acme/demo-app/pull/3',
    });
    const openRequest = requests.find((request) => request.url.includes('/pulls?'));
    expect(openRequest.url).toContain('state=open');
    expect(openRequest.url).toContain('head=acme%3Afeat%2Fiter-1');
    expect(openRequest.url).toContain('base=qa');

    expect(await client.getPullRequest({ owner: 'acme', repo: 'demo-app', number: 7 })).toMatchObject({ merged: true });
    expect(await client.getPullRequest({ owner: 'acme', repo: 'demo-app', number: 8 })).toMatchObject({ merged: true });
    expect(await client.getPullRequest({ owner: 'acme', repo: 'demo-app', number: 999 })).toEqual({
      merged: false,
      raw: null,
    });
  });

  it('returns the existing open PR on 422; maps auth/not-found errors and normalizes fallbacks', async () => {
    let postCount = 0;
    const fetchImpl = async (url, init = {}) => {
      const u = String(url);
      if (init.method === 'POST') {
        postCount += 1;
        return jsonResponse(
          { message: 'Validation Failed', errors: [{ message: 'A pull request already exists for acme:feat/bug-1.' }] },
          422,
        );
      }
      if (u.includes('/pulls?'))
        return jsonResponse([{ id: 44, number: 3, html_url: 'https://github.com/acme/demo-app/pull/3' }]);
      return jsonResponse({ message: 'not found' }, 404);
    };
    const client = new GithubClient({ token: 't', fetchImpl, retryDelayMs: 0 });
    const pr = await client.createPullRequest({
      owner: 'acme',
      repo: 'demo-app',
      title: 't',
      head: 'feat/bug-1',
      base: 'main',
      body: 'b',
    });
    expect(postCount).toBe(1);
    expect(pr.url).toContain('/pull/3');

    const stillFailing = new GithubClient({
      token: 't',
      retryDelayMs: 0,
      fetchImpl: async () => jsonResponse({ message: 'Validation Failed' }, 422),
    });
    await expect(
      stillFailing.createPullRequest({
        owner: 'acme',
        repo: 'demo-app',
        title: 't',
        head: 'h',
        base: 'main',
        body: 'b',
      }),
    ).rejects.toMatchObject({ code: 'github_api_error', status: 422 });

    const auth = new GithubClient({
      token: 'bad',
      fetchImpl: async () => jsonResponse({ message: 'Bad credentials' }, 401),
      retryDelayMs: 0,
    });
    const authError = await auth.verify().catch((error) => error);
    expect(authError).toBeInstanceOf(GithubError);
    expect(authError.code).toBe('github_auth_failed');
    expect(authError.status).toBe(401);

    const notFound = new GithubClient({
      token: 't',
      fetchImpl: async () => jsonResponse({ message: 'Not Found' }, 404),
      retryDelayMs: 0,
    });
    expect(await notFound.verify({ owner: 'acme', repo: 'missing' }).catch((error) => error)).toMatchObject({
      code: 'github_not_found',
    });

    const network = new GithubClient({
      token: 't',
      fetchImpl: async () => {
        throw new TypeError('fetch failed');
      },
      retryDelayMs: 0,
    });
    const netError = await network.verify().catch((error) => error);
    expect(netError).toBeInstanceOf(GithubError);
    expect(netError.code).toBe('github_api_error');
    expect(netError.message).toContain('网络请求失败');

    const server = new GithubClient({
      token: 't',
      fetchImpl: async () => jsonResponse({ message: 'boom' }, 500),
      retryDelayMs: 0,
    });
    expect(await server.verify().catch((error) => error)).toMatchObject({ code: 'github_api_error', status: 500 });

    // fallback pull normalization (id/url without html_url/number)
    const fallback = new GithubClient({
      token: 't',
      retryDelayMs: 0,
      fetchImpl: async () => jsonResponse([{ id: 9, url: 'https://api.github.com/repos/acme/demo-app/pulls/9' }]),
    });
    expect(await fallback.findOpenPull({ owner: 'acme', repo: 'demo-app', head: 'h', base: 'main' })).toMatchObject({
      id: '9',
      number: 9,
      url: 'https://api.github.com/repos/acme/demo-app/pulls/9',
      label: 'GitHub PR #9',
    });

    const emptyOpen = new GithubClient({
      token: 't',
      retryDelayMs: 0,
      fetchImpl: async () => jsonResponse([]),
    });
    expect(await emptyOpen.findOpenPull({ owner: 'acme', repo: 'demo-app', head: 'h', base: 'main' })).toBeNull();

    const failingOpen = new GithubClient({
      token: 't',
      retryDelayMs: 0,
      fetchImpl: async () => jsonResponse({ message: 'oops' }, 500),
    });
    expect(await failingOpen.findOpenPull({ owner: 'acme', repo: 'demo-app', head: 'h', base: 'main' })).toBeNull();

    const missingRepo = await client.createPullRequest({ title: 'x' }).catch((error) => error);
    expect(missingRepo).toBeInstanceOf(GithubError);
    expect(missingRepo.code).toBe('github_repo_missing');
  });
});

/* ========================================================================== fetchWithRetry / HttpError */

describe('fetchWithRetry', () => {
  it('retries GET on 5xx/429 then succeeds; POST is never retried unless idempotent', async () => {
    let getCalls = 0;
    const getFetch = async () => {
      getCalls += 1;
      return getCalls === 1 ? jsonResponse({ message: 'oops' }, 500) : jsonResponse({ ok: true });
    };
    const result = await fetchWithRetry('https://example.test/x', {
      method: 'GET',
      fetchImpl: getFetch,
      retryDelayMs: 0,
    });
    expect(getCalls).toBe(2);
    expect(result.data).toEqual({ ok: true });

    let retryCalls = 0;
    const retryFetch = async () => {
      retryCalls += 1;
      return retryCalls === 1 ? jsonResponse({ message: 'slow down' }, 429) : jsonResponse({ ok: true });
    };
    expect((await fetchWithRetry('https://example.test/y', { fetchImpl: retryFetch, retryDelayMs: 0 })).data).toEqual({
      ok: true,
    });
    expect(retryCalls).toBe(2);

    let postCalls = 0;
    const postFetch = async () => {
      postCalls += 1;
      return jsonResponse({ message: 'oops' }, 500);
    };
    await expect(
      fetchWithRetry('https://example.test/x', { method: 'POST', body: '{}', fetchImpl: postFetch, retryDelayMs: 0 }),
    ).rejects.toBeInstanceOf(HttpError);
    expect(postCalls).toBe(1);

    let idempotentCalls = 0;
    const idempotentFetch = async () => {
      idempotentCalls += 1;
      return idempotentCalls === 1 ? jsonResponse({ message: 'oops' }, 503) : jsonResponse({ ok: true });
    };
    await fetchWithRetry('https://example.test/x', {
      method: 'POST',
      body: '{}',
      idempotent: true,
      fetchImpl: idempotentFetch,
      retryDelayMs: 0,
    });
    expect(idempotentCalls).toBe(2);
  });

  it('does not retry a 400 and maps 401/403 codes', async () => {
    let badCalls = 0;
    const badFetch = async () => {
      badCalls += 1;
      return jsonResponse({ message: 'bad request' }, 400);
    };
    const bad = await fetchWithRetry('https://example.test/x', { fetchImpl: badFetch, retryDelayMs: 0 }).catch(
      (error) => error,
    );
    expect(bad).toBeInstanceOf(HttpError);
    expect(bad).toMatchObject({ status: 400, code: 'http_error', message: 'bad request（HTTP 400）' });
    expect(badCalls).toBe(1);

    const unauthorized = await fetchWithRetry('https://example.test/x', {
      fetchImpl: async () => jsonResponse({ message: 'bad token' }, 401),
      retryDelayMs: 0,
    }).catch((error) => error);
    expect(unauthorized).toMatchObject({ status: 401, code: 'unauthorized' });

    const forbidden = await fetchWithRetry('https://example.test/x', {
      fetchImpl: async () => jsonResponse({ message: 'nope' }, 403),
      retryDelayMs: 0,
    }).catch((error) => error);
    expect(forbidden).toMatchObject({ status: 403, code: 'forbidden' });
    expect(isAuthStatus(401)).toBe(true);
    expect(isAuthStatus(403)).toBe(true);
    expect(isAuthStatus(400)).toBe(false);
  });

  it('extracts readable messages from every error body shape', async () => {
    const shapes = [
      [{ message: 'm' }, 'm'],
      [{ msg: 'g' }, 'g'],
      [{ errorDescription: 'd' }, 'd'],
      [{ error_description: 'd2' }, 'd2'],
      [{ errorMessage: 'em' }, 'em'],
      [{ error: { message: 'inner' } }, 'inner'],
      [{ error: 'raw-error' }, 'raw-error'],
      [{ StatusMessage: 'sm' }, 'sm'],
      [{ Message: 'M' }, 'M'],
    ];
    for (const [body, expected] of shapes) {
      const error = await fetchWithRetry('https://example.test/x', {
        fetchImpl: async () => jsonResponse(body, 400),
        retryDelayMs: 0,
      }).catch((caught) => caught);
      expect(error).toBeInstanceOf(HttpError);
      expect(error.message).toBe(`${expected}（HTTP 400）`);
    }
    const plain = await fetchWithRetry('https://example.test/x', {
      fetchImpl: async () => new Response('plain text body', { status: 400 }),
      retryDelayMs: 0,
    }).catch((caught) => caught);
    expect(plain.message).toBe('plain text body（HTTP 400）');
    const empty = await fetchWithRetry('https://example.test/x', {
      fetchImpl: async () => new Response('', { status: 400 }),
      retryDelayMs: 0,
    }).catch((caught) => caught);
    expect(empty.message).toBe('HTTP 400（HTTP 400）');
  });

  it('maps timeouts, external aborts and network failures; retries a transient network error', async () => {
    const hangingFetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () =>
          reject(Object.assign(new Error('aborted'), { name: 'AbortError' })),
        );
      });
    const timeout = await fetchWithRetry('https://example.test/x', {
      fetchImpl: hangingFetch,
      timeoutMs: 20,
      retryDelayMs: 0,
      attempts: 1,
    }).catch((error) => error);
    expect(timeout).toMatchObject({ code: 'timeout', status: 0 });
    expect(timeout.message).toContain('请求超时');

    const controller = new AbortController();
    controller.abort();
    const aborted = await fetchWithRetry('https://example.test/x', {
      fetchImpl: async (_url, init) => {
        if (init.signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
        return jsonResponse({});
      },
      signal: controller.signal,
      retryDelayMs: 0,
      attempts: 1,
    }).catch((error) => error);
    expect(aborted).toMatchObject({ code: 'aborted', message: '请求已取消' });

    let flakyCalls = 0;
    const flakyFetch = async () => {
      flakyCalls += 1;
      if (flakyCalls === 1) throw new TypeError('fetch failed');
      return jsonResponse({ ok: true });
    };
    const recovered = await fetchWithRetry('https://example.test/x', { fetchImpl: flakyFetch, retryDelayMs: 0 });
    expect(flakyCalls).toBe(2);
    expect(recovered.data).toEqual({ ok: true });

    const alwaysFail = await fetchWithRetry('https://example.test/x', {
      fetchImpl: async () => {
        throw new TypeError('fetch failed');
      },
      retryDelayMs: 0,
    }).catch((error) => error);
    expect(alwaysFail).toMatchObject({ code: 'network', status: 0 });
    expect(alwaysFail.message).toContain('网络请求失败（example.test）');
    expect(alwaysFail.cause).toBeTruthy();
  });

  it('supports text/arrayBuffer responses, invalid JSON errors and read failures', async () => {
    const text = await fetchWithRetry('https://example.test/txt', {
      fetchImpl: async () => new Response('hello', { status: 200 }),
      responseType: 'text',
    });
    expect(text.data).toBe('hello');

    const binary = await fetchWithRetry('https://example.test/bin', {
      fetchImpl: async () => new Response(new Uint8Array([1, 2, 3]), { status: 200 }),
      responseType: 'arrayBuffer',
    });
    expect(binary.data.byteLength).toBe(3);

    const badJson = await fetchWithRetry('https://example.test/json', {
      fetchImpl: async () => new Response('not-json', { status: 200, headers: { 'content-type': 'application/json' } }),
      attempts: 1,
    }).catch((error) => error);
    expect(badJson).toBeInstanceOf(HttpError);
    expect(badJson).toMatchObject({ code: 'invalid_json', status: 200 });

    let readCalls = 0;
    const readFetch = async () => {
      readCalls += 1;
      if (readCalls === 1) {
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          text: async () => {
            throw new Error('stream broken');
          },
        };
      }
      return jsonResponse({ ok: true });
    };
    const readRecovered = await fetchWithRetry('https://example.test/x', { fetchImpl: readFetch, retryDelayMs: 0 });
    expect(readCalls).toBe(2);
    expect(readRecovered.data).toEqual({ ok: true });

    const alwaysReadFail = await fetchWithRetry('https://example.test/x', {
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        headers: new Headers(),
        text: async () => {
          throw new Error('stream broken');
        },
      }),
      retryDelayMs: 0,
    }).catch((error) => error);
    expect(alwaysReadFail).toMatchObject({ code: 'read_failed', status: 200 });
  });

  it('combines an external signal with the timeout signal and returns HttpError defaults', async () => {
    const controller = new AbortController();
    const result = await fetchWithRetry('https://example.test/x', {
      signal: controller.signal,
      fetchImpl: async () => jsonResponse({ ok: true }),
    });
    expect(result.data).toEqual({ ok: true });

    const plain = new HttpError('plain');
    expect(plain).toMatchObject({
      name: 'HttpError',
      status: 0,
      code: 'http_error',
      body: '',
      url: '',
      retryable: false,
    });
    const cause = new Error('root');
    expect(new HttpError('with cause', { cause }).cause).toBe(cause);
  });
});

/* ========================================================================== additional edge cases */

describe('Feishu MCP helpers — additional branches', () => {
  it('handles missing content types and nullish MQL value containers', () => {
    expect(parseRpcMessages('{"a":1}')).toEqual([{ a: 1 }]);
    expect(decodeMqlValue({ value: { user_value_list: [{}] } })).toEqual([{ key: '', name: '', email: '' }]);
    expect(decodeMqlValue({ value: { user_value_list: null } })).toEqual([]);
    expect(decodeMqlValue({ value: { key_label_value_list: null } })).toEqual([]);
    expect(decodeMqlResponse({ list: [null], data: { g: [{}, { moql_field_list: null, field_list: null }] } })).toEqual(
      {
        rows: [{}, {}],
        count: 0,
        sessionId: null,
        groupId: null,
      },
    );
    expect(decodeMqlResponse({ list: [{}], data: { g: [null] } })).toEqual({
      rows: [{}],
      count: 0,
      sessionId: null,
      groupId: null,
    });
  });
});

describe('FeishuProjectClient — alternate payload shapes', () => {
  it('loadMyStories handles alternate item field fallbacks, count-only totals and array responses', async () => {
    const spaces = { projects: [{ project_key: 'p1' }, { project_key: 'p2', name: 'P2', simple_name: null }] };
    const list = [
      { work_item_info: { id: 9001, work_item_type_key: 'story', name: '用 info.id' }, project_key: 'p1' },
      {
        work_item_info: { work_item_type_key: 'story', work_item_name: '回退 item id' },
        work_item_id: 9002,
        project_key: 'p1',
      },
      {
        work_item_info: { work_item_id: 9003, work_item_type_key: 'story' },
        work_item_name: '回退 item 标题',
        project_key: 'p1',
      },
      { work_item_info: { work_item_id: 9004, work_item_type_key: 'story' }, name: '回退 item 名', project_key: 'p1' },
      { work_item_info: { work_item_id: 9005, work_item_type_key: 'story' }, project_key: 'p1' },
      {
        work_item_info: {
          work_item_id: 9006,
          work_item_type_key: 'story',
          work_item_name: 'info key',
          project_key: 'p1',
        },
      },
      {
        work_item_info: {
          work_item_id: 9007,
          work_item_type_key: 'story',
          work_item_name: 'camel key',
          projectKey: 'p2',
        },
      },
      { work_item_info: { work_item_id: 9008, work_item_type_key: 'story', work_item_name: 'no key' } },
      {
        work_item_info: {
          work_item_id: 9009,
          work_item_type_key: 'story',
          work_item_name: 'raw fallback',
          project_key: 'p3',
        },
      },
    ];
    const server = toolServer({
      search_project_info: () => toolPayload(spaces),
      list_todo: () => toolPayload({ count: list.length, list }),
    });
    const client = new FeishuProjectClient({ token: 't', fetchImpl: server.fetchImpl, retryDelayMs: 0 });
    const stories = await client.loadMyStories();
    const byId = Object.fromEntries(stories.map((story) => [story.workItemId, story]));
    expect(stories).toHaveLength(9);
    expect(byId['9001']).toMatchObject({ title: '用 info.id', projectKey: 'p1', status: '进行中' });
    expect(byId['9002'].title).toBe('回退 item id');
    expect(byId['9003'].title).toBe('回退 item 标题');
    expect(byId['9004'].title).toBe('回退 item 名');
    expect(byId['9005'].title).toBe('需求 9005');
    expect(byId['9006']).toMatchObject({ projectKey: 'p1', url: 'https://project.feishu.cn/p1/story/detail/9006' });
    expect(byId['9007']).toMatchObject({ projectKey: 'p2', url: 'https://project.feishu.cn/p2/story/detail/9007' });
    expect(byId['9008']).toMatchObject({ projectKey: '', url: 'https://project.feishu.cn/project/story/detail/9008' });
    expect(byId['9009']).toMatchObject({ projectKey: 'p3', url: 'https://project.feishu.cn/p3/story/detail/9009' });

    const arrayServer = toolServer({
      search_project_info: () => toolPayload(spaces),
      list_todo: () =>
        toolPayload([
          {
            work_item_info: { work_item_id: '9100', work_item_type_key: 'story', work_item_name: '数组返回' },
            project_key: 'p1',
          },
        ]),
    });
    const arrayClient = new FeishuProjectClient({ token: 't', fetchImpl: arrayServer.fetchImpl, retryDelayMs: 0 });
    expect(await arrayClient.loadMyStories()).toEqual([
      {
        workItemId: '9100',
        projectKey: 'p1',
        title: '数组返回',
        url: 'https://project.feishu.cn/p1/story/detail/9100',
        status: '进行中',
      },
    ]);
  });

  it('MQL fallback handles alternate row/space fields and unknown project keys', async () => {
    const server = toolServer({
      list_todo: () => toolError('list_todo unavailable'),
      search_project_info: () => toolPayload({ projects: [{ id: 'p1' }] }),
      search_by_mql: () =>
        toolPayload({
          data: {
            g: [
              {
                moql_field_list: [
                  { key: 'id', value: { string_value: '9100' } },
                  { key: 'work_item_name', value: { string_value: 'MQL 回退' } },
                ],
              },
              { moql_field_list: [{ key: 'name', value: { string_value: '无 ID' } }] },
            ],
          },
        }),
    });
    const client = new FeishuProjectClient({ token: 't', fetchImpl: server.fetchImpl, retryDelayMs: 0 });
    expect(await client.loadMyStories()).toEqual([
      {
        workItemId: '9100',
        projectKey: 'p1',
        title: 'MQL 回退',
        url: 'https://project.feishu.cn/p1/story/detail/9100',
        status: '进行中',
      },
    ]);
    expect(await client.loadMyStories('ghost')).toEqual([
      {
        workItemId: '9100',
        projectKey: 'ghost',
        title: 'MQL 回退',
        url: 'https://project.feishu.cn/ghost/story/detail/9100',
        status: '进行中',
      },
    ]);
  });

  it('shares one initialize across concurrent ensureSession() calls and tolerates missing content types', async () => {
    const requests = [];
    const fetchImpl = async (url, init = {}) => {
      const body = parseBody(init);
      requests.push({ body, headers: init.headers ?? {} });
      if (body.method === 'initialize') {
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { capabilities: {} } }), {
          status: 200,
        });
      }
      if (body.method === 'notifications/initialized') return new Response('', { status: 202 });
      return jsonResponse({ jsonrpc: '2.0', id: body.id, result: { content: [] } });
    };
    const client = new FeishuProjectClient({ token: 't', fetchImpl, retryDelayMs: 0 });
    await Promise.all([client.ensureSession(), client.ensureSession()]);
    expect(requests.filter((request) => request.body.method === 'initialize')).toHaveLength(1);
    expect(client.initialized).toBe(true);
  });

  it('rethrows a 500 on the initialized notification and stringifies JSON-RPC errors without a message', async () => {
    const notification500 = createMcpFetch(async () => toolPayload(baseSpaces), { notificationStatus: 500 });
    const notificationClient = new FeishuProjectClient({
      token: 't',
      fetchImpl: notification500.fetchImpl,
      retryDelayMs: 0,
    });
    await expect(notificationClient.verify()).rejects.toMatchObject({ code: 'feishu_mcp_http_error', status: 500 });

    const initNoMessage = new FeishuProjectClient({
      token: 't',
      fetchImpl: async () => jsonResponse({ jsonrpc: '2.0', id: 1, error: { code: -1 } }),
      retryDelayMs: 0,
    });
    const initError = await initNoMessage.verify().catch((error) => error);
    expect(initError.code).toBe('feishu_mcp_protocol_error');
    expect(initError.message).toContain('"code":-1');

    const rpcNoMessage = toolServer({
      search_project_info: () => jsonResponse({ jsonrpc: '2.0', id: 999, error: { code: -32000 } }),
    });
    const rpcClient = new FeishuProjectClient({ token: 't', fetchImpl: rpcNoMessage.fetchImpl, retryDelayMs: 0 });
    const rpcError = await rpcClient.verify().catch((error) => error);
    expect(rpcError.code).toBe('feishu_mcp_protocol_error');
    expect(rpcError.message).toContain('"code":-32000');
  });

  it('extracts nested object errors from tool isError payloads', async () => {
    const nested = toolServer({
      search_project_info: () => ({
        content: [{ type: 'text', text: '{"error":{"message":"nested tool error"}}' }],
        isError: true,
      }),
    });
    const nestedClient = new FeishuProjectClient({ token: 't', fetchImpl: nested.fetchImpl, retryDelayMs: 0 });
    await expect(nestedClient.verify()).rejects.toThrow(/nested tool error/);

    const plainJson = toolServer({
      search_project_info: () => ({ content: [{ type: 'text', text: '{"foo":"bar"}' }], isError: true }),
    });
    const plainClient = new FeishuProjectClient({ token: 't', fetchImpl: plainJson.fetchImpl, retryDelayMs: 0 });
    await expect(plainClient.verify()).rejects.toThrow(/foo/);
  });
});

describe('FeishuProjectClient — dev node / dev task edge cases', () => {
  it('getDevNode handles storyId input, missing nodes, generic errors, null payloads and RPC unknown-tool errors', async () => {
    const success = toolServer({
      get_node_detail: () => toolPayload({ nodes: [{ node_id: 'dev-node-1', node_name: '开发联调' }] }),
    });
    const successClient = new FeishuProjectClient({ token: 't', fetchImpl: success.fetchImpl, retryDelayMs: 0 });
    expect(await successClient.getDevNode({ projectKey: 'p1', devNodeId: 'dev-node-1', storyId: '7200' })).toEqual({
      ok: true,
      id: 'dev-node-1',
      name: '开发联调',
    });
    expect(
      success.requests.find((request) => request.body?.params?.name === 'get_node_detail').body.params.arguments,
    ).toEqual({
      project_key: 'p1',
      work_item_id: '7200',
      node_id_list: ['dev-node-1'],
    });

    const missing = toolServer({ get_node_detail: () => toolPayload({ nodes: [] }) });
    const missingClient = new FeishuProjectClient({ token: 't', fetchImpl: missing.fetchImpl, retryDelayMs: 0 });
    const missingResult = await missingClient.getDevNode({
      projectKey: 'p1',
      devNodeId: 'missing',
      workItemId: '7200',
    });
    expect(missingResult.ok).toBe(false);
    expect(missing.requests.filter((request) => request.body?.params?.name === 'list_todo')).toHaveLength(0);

    let calls = 0;
    const generic = toolServer({
      get_node_detail: () => {
        calls += 1;
        return toolError('boom generic');
      },
      list_todo: () =>
        toolPayload({
          total: 1,
          list: [
            {
              work_item_info: { work_item_id: '7300', work_item_type_key: 'story', work_item_name: '需求' },
              project_key: 'p1',
            },
          ],
        }),
    });
    const genericClient = new FeishuProjectClient({ token: 't', fetchImpl: generic.fetchImpl, retryDelayMs: 0 });
    const genericResult = await genericClient.getDevNode({ projectKey: 'p1', devNodeId: 'dev-node-1' });
    expect(genericResult.ok).toBe(false);
    expect(genericResult.message).toContain('boom generic');
    expect(calls).toBe(2);

    const empty = toolServer({
      get_node_detail: () => ({ content: [] }),
      list_todo: () => toolPayload({ total: 0, list: [] }),
    });
    const emptyClient = new FeishuProjectClient({ token: 't', fetchImpl: empty.fetchImpl, retryDelayMs: 0 });
    expect((await emptyClient.getDevNode({ projectKey: 'p1', devNodeId: 'dev-node-1' })).ok).toBe(false);

    const rpcUnknown = toolServer({
      get_node_detail: () =>
        jsonResponse({ jsonrpc: '2.0', id: 999, error: { message: 'unknown tool get_node_detail' } }),
    });
    const rpcClient = new FeishuProjectClient({ token: 't', fetchImpl: rpcUnknown.fetchImpl, retryDelayMs: 0 });
    expect(await rpcClient.getDevNode({ projectKey: 'p1', devNodeId: 'dev-node-1' })).toEqual({
      ok: false,
      message: '当前飞书项目 MCP 未提供节点查询能力，无法读取开发联调节点名称。',
    });
  });

  it('findExistingDevTask handles task maps, sparse subtask arrays and MQL row fallbacks', async () => {
    let payload = {
      nodes: [{ node_id: 'dev-node', tasks: { a: { id: 't-map', sub_task_name: '【前端】映射任务' } } }],
    };
    const server = toolServer({ get_node_detail: () => toolPayload(payload) });
    const client = new FeishuProjectClient({ token: 't', fetchImpl: server.fetchImpl, retryDelayMs: 0 });
    expect(await client.findExistingDevTask({ projectKey: 'p1', title: '【前端】映射任务', storyId: '7200' })).toEqual({
      id: 't-map',
      url: 'https://project.feishu.cn/p1/sub_task/detail/t-map',
    });

    payload = {
      nodes: [
        {
          node_id: 'dev-node',
          sub_tasks: [
            null,
            'junk',
            { name: '【前端】无 ID' },
            { task_id: 't-wrong', name: '【前端】别的' },
            { work_item_id: 't-alt', work_item_name: '【前端】替代字段', detail_url: 'https://x/t-alt' },
            { task_id: 't-title', title: '【前端】标题字段' },
          ],
        },
      ],
    };
    expect(await client.findExistingDevTask({ projectKey: 'p1', title: '【前端】替代字段', storyId: '7200' })).toEqual({
      id: 't-alt',
      url: 'https://x/t-alt',
    });
    expect(await client.findExistingDevTask({ projectKey: 'p1', title: '【前端】标题字段', storyId: '7200' })).toEqual({
      id: 't-title',
      url: 'https://project.feishu.cn/p1/sub_task/detail/t-title',
    });
    expect(await client.findExistingDevTask({ projectKey: 'p1', title: '【前端】不存在', storyId: '7200' })).toBeNull();

    const mqlRow = toolServer({
      search_by_mql: () =>
        toolPayload({
          data: {
            g: [
              {
                moql_field_list: [
                  { key: 'id', value: { string_value: 'row-id-1' } },
                  { key: 'name', value: { string_value: '标题不匹配' } },
                ],
              },
            ],
          },
        }),
    });
    const mqlClient = new FeishuProjectClient({ token: 't', fetchImpl: mqlRow.fetchImpl, retryDelayMs: 0 });
    expect(await mqlClient.findExistingDevTask({ projectKey: 'chapanda_project', title: '【前端】商品列表' })).toEqual({
      id: 'row-id-1',
      url: 'https://project.feishu.cn/chapanda_project/sub_task/detail/row-id-1',
    });
  });

  it('createDevTask surfaces already-exists without a re-found task and handles odd ids/estimates', async () => {
    const already = toolServer({
      get_node_detail: () => toolPayload({ nodes: [{ node_id: 'dev-node', sub_tasks: [] }] }),
      update_node_subtask: () => toolError('task already exists'),
    });
    const alreadyClient = new FeishuProjectClient({ token: 't', fetchImpl: already.fetchImpl, retryDelayMs: 0 });
    const alreadyError = await alreadyClient
      .createDevTask({ projectKey: 'p1', devNodeId: 'dev-node', storyId: '7200', title: '重复' })
      .catch((error) => error);
    expect(alreadyError).toBeInstanceOf(FeishuMcpError);
    expect(alreadyError.code).toBe('feishu_task_sync_failed');
    expect(alreadyError.message).toContain('already exists');

    let calls = 0;
    const odd = toolServer({
      get_node_detail: () => toolPayload({ nodes: [{ node_id: 'dev-node', sub_tasks: [] }] }),
      update_node_subtask: () => {
        calls += 1;
        return calls === 1 ? toolPayload('str-task-id') : toolPayload([{}, { task_id: 'arr-task' }]);
      },
    });
    const oddClient = new FeishuProjectClient({ token: 't', fetchImpl: odd.fetchImpl, retryDelayMs: 0 });
    expect(
      await oddClient.createDevTask({
        projectKey: 'p1',
        devNodeId: 'dev-node',
        storyId: '7200',
        title: '字符串回执',
        estimateHours: '约两天',
      }),
    ).toMatchObject({ ok: true, id: 'str-task-id', reused: false });
    expect(
      await oddClient.createDevTask({ projectKey: 'p1', devNodeId: 'dev-node', storyId: '7200', title: '数组回执' }),
    ).toMatchObject({ ok: true, id: 'arr-task', reused: false });
    const firstCall = odd.requests.filter((request) => request.body?.params?.name === 'update_node_subtask')[0];
    const firstFields = Object.fromEntries(
      firstCall.body.params.arguments.fields.map((field) => [field.field_key, field.field_value]),
    );
    expect(firstFields.estimate).toBe('约两天');

    const fallback = toolServer({
      get_node_detail: () => toolPayload({ nodes: [{ node_id: 'dev-node', sub_tasks: [] }] }),
      update_node_subtask: () => toolError('unknown tool update_node_subtask'),
      create_workitem: () => toolPayload({ task_id: 'cw-2', web_url: 'https://project.feishu.cn/p1/task/cw-2' }),
    });
    const fallbackClient = new FeishuProjectClient({ token: 't', fetchImpl: fallback.fetchImpl, retryDelayMs: 0 });
    expect(
      await fallbackClient.createDevTask({
        projectKey: 'p1',
        devNodeId: 'dev-node',
        storyId: 'story-abc',
        title: '无工时任务',
      }),
    ).toEqual({ ok: true, id: 'cw-2', url: 'https://project.feishu.cn/p1/task/cw-2', reused: false });
    const fallbackCall = fallback.requests.find((request) => request.body?.params?.name === 'create_workitem');
    const fallbackFields = Object.fromEntries(
      fallbackCall.body.params.arguments.fields.map((field) => [field.field_key, field.field_value]),
    );
    expect(fallbackFields.parent_work_item).toEqual(['story-abc']);
    expect(fallbackFields.estimate).toBeUndefined();
  });
});

describe('FeishuDocClient — edge cases', () => {
  it('verify handles empty bodies and alternate error message fields', async () => {
    const empty = createFetch(() => new Response('', { status: 200 }));
    expect(await new FeishuDocClient({ token: 't', fetchImpl: empty.fetchImpl, retryDelayMs: 0 }).verify()).toEqual({
      ok: true,
      message: '飞书云文档连接正常',
      detail: null,
      apiOk: true,
    });
    const messageOnly = createFetch(() => jsonResponse({ code: 99991600, message: 'msg only' }));
    expect(
      (await new FeishuDocClient({ token: 't', fetchImpl: messageOnly.fetchImpl, retryDelayMs: 0 }).verify()).message,
    ).toContain('msg only');
    const noMessage = createFetch(() => jsonResponse({ code: 99991600 }));
    expect(
      (await new FeishuDocClient({ token: 't', fetchImpl: noMessage.fetchImpl, retryDelayMs: 0 }).verify()).message,
    ).toContain('未知错误');
  });

  it('fetchDocument accepts a flat payload, tolerates a non-function clock and reports alternate API errors', async () => {
    const flat = createFetch(() => jsonResponse({ code: 0, content: 'flat content', title: 'Flat' }));
    const flatClient = new FeishuDocClient({ token: 't', fetchImpl: flat.fetchImpl, retryDelayMs: 0, now: null });
    const flatDoc = await flatClient.fetchDocument({ url: 'doxcnRAWTOKEN123456' });
    expect(flatDoc).toMatchObject({ content: 'flat content', title: 'Flat' });
    expect(Number.isFinite(Date.parse(flatDoc.fetchedAt))).toBe(true);

    const empty = createFetch(() => new Response('', { status: 200 }));
    await expect(
      new FeishuDocClient({ token: 't', fetchImpl: empty.fetchImpl, retryDelayMs: 0 }).fetchDocument({
        url: 'doxcnRAWTOKEN123456',
      }),
    ).rejects.toMatchObject({ code: 'prd_invalid' });

    const messageOnly = createFetch(() => jsonResponse({ code: 1770003, message: 'msg-only-doc-error' }));
    const messageError = await new FeishuDocClient({ token: 't', fetchImpl: messageOnly.fetchImpl, retryDelayMs: 0 })
      .fetchDocument({ url: 'doxcnRAWTOKEN123456' })
      .catch((error) => error);
    expect(messageError.code).toBe('prd_unreachable');
    expect(messageError.message).toContain('msg-only-doc-error');

    const noMessage = createFetch(() => jsonResponse({ code: 1770004 }));
    const noMessageError = await new FeishuDocClient({ token: 't', fetchImpl: noMessage.fetchImpl, retryDelayMs: 0 })
      .fetchDocument({ url: 'doxcnRAWTOKEN123456' })
      .catch((error) => error);
    expect(noMessageError.code).toBe('prd_unreachable');
    expect(noMessageError.message).toContain('未知错误');
    expect(noMessageError.message).toContain('1770004');
  });
});

describe('ApifoxClient — edge cases', () => {
  it('normalizes array / envelope project payloads and rejects unusable tool text', async () => {
    const cases = [
      { payload: [{ id: 1, name: 'top' }], expected: [{ id: 1, name: 'top' }] },
      { payload: { success: true, data: { list: [{ id: 9, name: 'N' }] } }, expected: [{ id: 9, name: 'N' }] },
      { payload: { data: [{ id: 8 }] }, expected: [{ id: 8, name: '' }] },
      { payload: { data: [] }, expected: [] },
    ];
    for (const { payload, expected } of cases) {
      const server = createApifoxMcpFetch(() => toolPayload(payload));
      const client = new ApifoxClient({ token: 't', fetchImpl: server.fetchImpl, retryDelayMs: 0 });
      expect(await client.listProjects()).toEqual(expected);
    }
    const badText = createApifoxMcpFetch(() => ({ content: [{ type: 'text', text: 'oops' }] }));
    await expect(
      new ApifoxClient({ token: 't', fetchImpl: badText.fetchImpl, retryDelayMs: 0 }).listProjects(),
    ).rejects.toMatchObject({ code: 'apifox_parse_error' });
    const failed = createApifoxMcpFetch(() => toolPayload({ success: false, message: 'permission denied' }));
    await expect(
      new ApifoxClient({ token: 't', fetchImpl: failed.fetchImpl, retryDelayMs: 0 }).listProjects(),
    ).rejects.toMatchObject({ code: 'apifox_mcp_error' });
    const toolErrorServer = createApifoxMcpFetch(() => toolError('boom'));
    await expect(
      new ApifoxClient({ token: 't', fetchImpl: toolErrorServer.fetchImpl, retryDelayMs: 0 }).listProjects(),
    ).rejects.toMatchObject({ code: 'apifox_mcp_error' });
  });

  it('tolerates project-list failures during a token-only verify and rejects non-ApifoxError failures', async () => {
    const server = createApifoxMcpFetch(() => toolError('list denied'));
    const client = new ApifoxClient({ token: 't', fetchImpl: server.fetchImpl, retryDelayMs: 0 });
    const result = await client.verify();
    expect(result).toMatchObject({ ok: true, apiOk: true });
    expect(result.projects).toEqual([]);

    const client2 = new ApifoxClient({ token: 't', fetchImpl: server.fetchImpl, retryDelayMs: 0 });
    client2.listTools = async () => {
      throw new Error('unexpected boom');
    };
    const failed = await client2.verify();
    expect(failed).toMatchObject({ ok: false, status: 'unreachable', apiOk: false });
    expect(failed.message).toContain('unexpected boom');
  });

  it('resolveScope tolerates missing args and projects without a name', async () => {
    const server = createApifoxMcpFetch(() => toolPayload({ success: true, data: [{ id: 1 }] }));
    const empty = new ApifoxClient({ token: 't', fetchImpl: server.fetchImpl, retryDelayMs: 0 });
    expect(await empty.resolveScope()).toEqual({ projectName: '' });
    expect(await empty.resolveScope({ projectName: 'x' })).toEqual({ projectName: 'x' });
  });
});

describe('CodeupClient — edge cases', () => {
  it('handles alias fields, empty lists, no-id repositories and null wire payloads', async () => {
    const requests = [];
    const fetchImpl = async (url, init = {}) => {
      const u = String(url);
      requests.push({ url: u, method: init.method });
      if (u.endsWith('/oapi/v1/ping')) return jsonResponse({ ok: true });
      if (u.includes('/organizations/org-a/repositories') && !u.includes('/changeRequests') && init.method === 'GET') {
        const search = new URL(u).searchParams.get('search');
        if (search === 'nullbody') return jsonResponse(null);
        if (search === 'empty-nested') return jsonResponse({ data: { items: [] } });
        if (search === 'weird') return jsonResponse('oops');
        if (search === 'ghost') return jsonResponse([]);
        if (search === 'noid') return jsonResponse([{ name: 'noid', pathWithNamespace: 'org/noid' }]);
        if (search === 'zero') return jsonResponse([{ id: '0', name: 'zero', pathWithNamespace: 'org/zero' }]);
        if (search === 'multi') {
          return jsonResponse({
            result: [{ repoId: 51, repositoryName: 'r51' }, { repository_id: 52, name: 'r52' }, { id: 53 }],
          });
        }
        if (search && search.startsWith('alias')) {
          const n = Number(search.slice(5));
          return jsonResponse([{ id: 100 + n, name: search, pathWithNamespace: `org/${search}` }]);
        }
        return jsonResponse([{ id: 41, name: 'other' }]);
      }
      if (init.method === 'POST' && /\/repositories\/\d+\/changeRequests$/.test(u)) {
        const repoId = Number(u.match(/repositories\/(\d+)\/changeRequests/)[1]);
        if (repoId === 107) return jsonResponse(null);
        const variants = {
          101: { local_id: 'alias-1' },
          102: { id: 'alias-2' },
          103: { changeRequestId: 'alias-3' },
          104: { change_request_id: 'alias-4' },
          105: { number: 'alias-5' },
          106: { foo: 'bar' },
        };
        return jsonResponse(variants[repoId] ?? { localId: 'fallback' });
      }
      if (init.method === 'GET' && u.endsWith('/repositories/41/changeRequests/99')) return jsonResponse(null);
      return jsonResponse({ message: 'not found' }, 404);
    };
    const client = new CodeupClient({ token: 't', fetchImpl, retryDelayMs: 0 });
    expect(await client.listRepositories('org-a', 'nullbody')).toEqual([]);
    expect(await client.listRepositories('org-a', 'empty-nested')).toEqual([]);
    expect(await client.listRepositories('org-a', 'weird')).toEqual([]);
    const multi = await client.listRepositories('org-a', 'multi');
    expect(multi).toHaveLength(3);
    expect(multi[0]).toMatchObject({ id: 51, name: 'r51' });
    expect(multi[1]).toMatchObject({ id: 52, name: 'r52' });
    expect(multi[2]).toMatchObject({ id: 53, name: null, pathWithNamespace: null, webUrl: null, defaultBranch: null });

    expect(await client.resolveRepository({ orgId: 'org-a' })).toMatchObject({ id: 41 });
    const freshClient = new CodeupClient({ token: 't', fetchImpl, retryDelayMs: 0 });
    const ghostError = await freshClient
      .resolveRepository({ orgId: 'org-a', repo: '', repoName: 'ghost' })
      .catch((error) => error);
    expect(ghostError).toMatchObject({ code: 'codeup_repo_not_found' });

    const noId = await client
      .createChangeRequest({ orgId: 'org-a', repo: 'org/noid', title: 't' })
      .catch((error) => error);
    expect(noId).toMatchObject({ code: 'codeup_repo_id_missing' });
    const zero = await client
      .createChangeRequest({ orgId: 'org-a', repo: 'org/zero', title: 't' })
      .catch((error) => error);
    expect(zero).toMatchObject({ code: 'codeup_repo_id_missing' });

    for (let n = 1; n <= 5; n += 1) {
      const created = await client.createChangeRequest({
        orgId: 'org-a',
        repo: `org/alias${n}`,
        title: 't',
        description: 'd',
        sourceBranch: 's',
        targetBranch: 'qa',
      });
      expect(created.id).toBe(`alias-${n}`);
    }
    const noLocalId = await client
      .createChangeRequest({ orgId: 'org-a', repo: 'org/alias6', title: 't' })
      .catch((error) => error);
    expect(noLocalId).toMatchObject({ code: 'codeup_parse_error' });
    const nullBody = await client
      .createChangeRequest({ orgId: 'org-a', repo: 'org/alias7', title: 't' })
      .catch((error) => error);
    expect(nullBody).toMatchObject({ code: 'codeup_parse_error' });

    expect(await client.getChangeRequest({ orgId: 'org-a', id: '99' })).toEqual({ merged: false, raw: {} });
    expect(await client.getChangeRequest({ orgId: 'org-a', repo: 'org/noid', id: '1' })).toEqual({
      merged: false,
      raw: null,
    });

    await expect(client._request('GET', '/oapi/v1/ping')).resolves.toEqual({ ok: true });
    await expect(client._request('POST', '/oapi/v1/ping', { query: { search: '' } })).resolves.toEqual({ ok: true });
    const pingRequests = requests.filter((request) => request.url.includes('/oapi/v1/ping'));
    expect(pingRequests.every((request) => !request.url.includes('?'))).toBe(true);
  });
});

describe('GithubClient — edge cases', () => {
  it('handles sparse pull payloads, empty query values and non-422 create errors', async () => {
    const requests = [];
    const fetchImpl = async (url, init = {}) => {
      const u = String(url);
      requests.push({ url: u, method: init.method });
      if (u.includes('/pulls?')) {
        if (u.includes('head=acme%3Aidonly')) {
          return jsonResponse([{ number: 5, html_url: 'https://github.com/acme/demo-app/pull/5' }]);
        }
        if (u.includes('head=acme%3Aurlonly')) return jsonResponse([{ id: 6 }]);
        if (u.includes('head=acme%3Anullpull')) return jsonResponse([null]);
        if (u.includes('head=acme%3Aemptyhead')) return jsonResponse([{ number: 7 }]);
        return jsonResponse([]);
      }
      if (u.endsWith('/user')) return jsonResponse({});
      return jsonResponse({ message: 'not found' }, 404);
    };
    const client = new GithubClient({ token: 't', fetchImpl, retryDelayMs: 0 });
    expect(await client.findOpenPull({ owner: 'acme', repo: 'demo-app', head: 'idonly', base: 'main' })).toMatchObject({
      id: '5',
      number: 5,
      merged: false,
    });
    expect(await client.findOpenPull({ owner: 'acme', repo: 'demo-app', head: 'urlonly', base: 'main' })).toMatchObject(
      {
        id: '6',
        number: 6,
        url: '',
      },
    );
    expect(await client.findOpenPull({ owner: 'acme', repo: 'demo-app', head: 'nullpull', base: 'main' })).toBeNull();
    expect(await client.findOpenPull({ owner: 'acme', repo: 'demo-app', head: 'emptyhead', base: '' })).toEqual({
      platform: 'github',
      id: '7',
      number: 7,
      url: '',
      label: 'GitHub PR #7',
      merged: false,
    });
    const emptyBaseRequest = requests.find((request) => request.url.includes('head=acme%3Aemptyhead'));
    expect(emptyBaseRequest.url).not.toContain('base=');

    expect(await client.verify()).toEqual({ ok: true, login: null, repository: null });
    await client._request('GET', '/user', { query: { search: '' } });
    expect(requests[requests.length - 1].url).toBe('https://api.github.com/user');

    const authCreate = new GithubClient({
      token: 'bad',
      retryDelayMs: 0,
      fetchImpl: async () => jsonResponse({ message: 'Bad credentials' }, 401),
    });
    const authError = await authCreate
      .createPullRequest({ owner: 'acme', repo: 'demo-app', title: 't', head: 'h', base: 'main', body: 'b' })
      .catch((error) => error);
    expect(authError).toBeInstanceOf(GithubError);
    expect(authError.code).toBe('github_auth_failed');
  });
});

describe('client constructor defaults', () => {
  it('constructs every client with missing optional arguments and empty endpoints', () => {
    const project = new FeishuProjectClient();
    expect(project.token).toBe('');
    expect(project.endpoint).toBe('https://project.feishu.cn/mcp_server/v1');
    expect(new FeishuProjectClient({ token: 't', endpoint: '' }).endpoint).toBe(
      'https://project.feishu.cn/mcp_server/v1',
    );

    const doc = new FeishuDocClient();
    expect(doc.token).toBe('');
    expect(doc.baseUrl).toBe('https://open.feishu.cn/open-apis');
    const doc2 = new FeishuDocClient({ token: undefined, baseUrl: '' });
    expect(doc2.token).toBe('');
    expect(doc2.baseUrl).toBe('https://open.feishu.cn/open-apis');

    const apifox = new ApifoxClient();
    expect(apifox.token).toBe('');
    expect(apifox.mcpUrl).toBe('https://api.apifox.com/mcp');
    expect(apifox.apiVersion).toBe('2025-09-01');
    const apifox2 = new ApifoxClient({ token: undefined, endpoint: '', apiVersion: '' });
    expect(apifox2.token).toBe('');
    expect(apifox2.mcpUrl).toBe('https://api.apifox.com/mcp');
    expect(apifox2.apiVersion).toBe('2025-09-01');

    const codeup = new CodeupClient();
    expect(codeup.token).toBe('');
    expect(codeup.baseUrl).toBe('https://openapi-rdc.aliyuncs.com');
    expect(new CodeupClient({ token: undefined, baseUrl: '' }).baseUrl).toBe('https://openapi-rdc.aliyuncs.com');

    const github = new GithubClient();
    expect(github.token).toBe('');
    expect(github.baseUrl).toBe('https://api.github.com');
    expect(new GithubClient({ token: undefined, baseUrl: '' }).baseUrl).toBe('https://api.github.com');
  });

  it('ApifoxError preserves an optional cause', () => {
    const cause = new Error('root');
    const error = new ApifoxError('boom', { cause });
    expect(error.cause).toBe(cause);
    expect(new ApifoxError('plain').cause).toBeUndefined();
  });
});

describe('fetchWithRetry — remaining branches', () => {
  it('works without AbortSignal.timeout and normalises non-Error failures', async () => {
    const descriptor = Object.getOwnPropertyDescriptor(AbortSignal, 'timeout');
    let stubbed = false;
    try {
      Object.defineProperty(AbortSignal, 'timeout', {
        configurable: true,
        value: () => {
          stubbed = true;
          throw new Error('not supported');
        },
      });
      const controller = new AbortController();
      const withSignal = await fetchWithRetry('https://example.test/x', {
        signal: controller.signal,
        fetchImpl: async (_url, init) => {
          expect(init.signal).toBe(controller.signal);
          return jsonResponse({ ok: true });
        },
      });
      expect(withSignal.data).toEqual({ ok: true });
      const withoutSignal = await fetchWithRetry('https://example.test/x', {
        fetchImpl: async (_url, init) => {
          expect(init.signal).toBeUndefined();
          return jsonResponse({ ok: true });
        },
      });
      expect(withoutSignal.data).toEqual({ ok: true });
      expect(stubbed).toBe(true);
    } finally {
      if (descriptor) Object.defineProperty(AbortSignal, 'timeout', descriptor);
      else delete AbortSignal.timeout;
    }

    const plainReject = await fetchWithRetry('https://example.test/x', {
      fetchImpl: async () => {
        throw 'plain failure';
      },
      retryDelayMs: 0,
    }).catch((error) => error);
    expect(plainReject.code).toBe('network');
    expect(plainReject.message).toContain('plain failure');

    const plainRead = await fetchWithRetry('https://example.test/x', {
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        headers: new Headers(),
        text: async () => {
          throw 'plain read failure';
        },
      }),
      retryDelayMs: 0,
    }).catch((error) => error);
    expect(plainRead.code).toBe('read_failed');
    expect(plainRead.message).toContain('plain read failure');
  });

  it('returns undefined data for an empty JSON body and falls back to the raw body for non-string error fields', async () => {
    const empty = await fetchWithRetry('https://example.test/x', {
      fetchImpl: async () => new Response('', { status: 200 }),
    });
    expect(empty.data).toBeUndefined();

    const numeric = await fetchWithRetry('https://example.test/x', {
      fetchImpl: async () => jsonResponse({ message: 123 }, 400),
      retryDelayMs: 0,
    }).catch((error) => error);
    expect(numeric.message).toBe('{"message":123}（HTTP 400）');

    const blank = await fetchWithRetry('https://example.test/x', {
      fetchImpl: async () => jsonResponse({ message: '   ' }, 400),
      retryDelayMs: 0,
    }).catch((error) => error);
    expect(blank.message).toBe('{"message":" "}（HTTP 400）');
  });
});

describe('FeishuDocClient — self-built app mode', () => {
  const appCredential = JSON.stringify({
    type: 'app',
    appId: 'cli_test_app_1234',
    appSecret: 'app-secret-value-5678',
  });

  it('parses app/user/non-JSON credential forms', () => {
    expect(parseFeishuDocCredential(appCredential)).toEqual({
      kind: 'app',
      appId: 'cli_test_app_1234',
      appSecret: 'app-secret-value-5678',
    });
    expect(parseFeishuDocCredential(JSON.stringify({ type: 'user', token: 'u-token' }))).toEqual({
      kind: 'user',
      token: 'u-token',
    });
    expect(parseFeishuDocCredential('raw-user-token')).toEqual({ kind: 'user', token: 'raw-user-token' });
    expect(parseFeishuDocCredential('')).toBeNull();
  });

  it('verify() exchanges App ID / App Secret for tenant_access_token and fetchDocument caches the token', async () => {
    const { fetchImpl, requests } = createFetch((request) => {
      if (request.url.endsWith('/auth/v3/tenant_access_token/internal')) {
        return jsonResponse({ code: 0, tenant_access_token: 't-tenant-token-1234', expire: 7200 });
      }
      if (request.url.includes('/raw_content')) {
        return jsonResponse({ code: 0, data: { content: '# PRD\n正文' } });
      }
      return jsonResponse({ code: 404 }, 404);
    });
    let clock = 1_700_000_000_000;
    const client = new FeishuDocClient({
      token: appCredential,
      fetchImpl,
      retryDelayMs: 0,
      now: () => new Date(clock),
    });
    expect(await client.verify()).toEqual({
      ok: true,
      message: '飞书云文档应用凭证有效',
      detail: '应用 …1234 · 需为目标文档添加应用权限',
      apiOk: true,
    });
    const doc = await client.fetchDocument({ url: 'https://chapanda.feishu.cn/docx/doxcnABCDEFGH123' });
    expect(doc.content).toBe('# PRD\n正文');
    await client.fetchDocument({ url: 'https://chapanda.feishu.cn/docx/doxcnABCDEFGH123' });

    const tokenRequests = requests.filter((request) => request.url.endsWith('/auth/v3/tenant_access_token/internal'));
    expect(tokenRequests).toHaveLength(1);
    expect(tokenRequests[0]).toMatchObject({
      method: 'POST',
      body: { app_id: 'cli_test_app_1234', app_secret: 'app-secret-value-5678' },
    });
    const docRequests = requests.filter((request) => request.url.includes('/raw_content'));
    expect(docRequests).toHaveLength(2);
    expect(docRequests[0].headers.authorization).toBe('Bearer t-tenant-token-1234');
    clock += 1000;
  });

  it('maps invalid app credentials and missing document permission to actionable errors', async () => {
    const badAuth = createFetch(() => jsonResponse({ code: 10003, msg: 'invalid param' }, 400));
    const badClient = new FeishuDocClient({ token: appCredential, fetchImpl: badAuth.fetchImpl, retryDelayMs: 0 });
    expect(await badClient.verify()).toEqual({
      ok: false,
      message: '飞书应用凭证无效：请检查 App ID / App Secret，并确认应用已发布。',
      status: 'auth_failed',
      apiOk: false,
    });

    const noPermission = createFetch((request) => {
      if (request.url.endsWith('/auth/v3/tenant_access_token/internal')) {
        return jsonResponse({ code: 0, tenant_access_token: 't-ok-1234', expire: 7200 });
      }
      return jsonResponse({ code: 1770032, msg: 'forbidden' });
    });
    const client = new FeishuDocClient({
      token: appCredential,
      fetchImpl: noPermission.fetchImpl,
      retryDelayMs: 0,
    });
    const error = await client
      .fetchDocument({ url: 'https://chapanda.feishu.cn/docx/doxcnABCDEFGH123' })
      .catch((err) => err);
    expect(error).toBeInstanceOf(StoryPilotError);
    expect(error.code).toBe('prd_unreachable');
    expect(error.message).toContain('没有该文档的阅读权限');
    expect(error.message).toContain('添加文档应用');
  });
});
