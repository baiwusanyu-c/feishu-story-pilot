// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { FeishuDocClient, parseFeishuDocRef, parseFeishuDocToken } from '../../src/host/clients/feishu-doc.js';
import { StoryPilotError } from '../../src/host/errors.js';
import { createTestHost } from './helpers.js';

const accessToken = 'u-test-access-token-123456';
const wikiUrl = 'https://chapanda.feishu.cn/wiki/1hexwodio1x7amkyRUhcnF96nQb?open_in_browser=true&from=from_copylink';

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function createFetch(responder) {
  const requests = [];
  const fetchImpl = async (url, init = {}) => {
    const entry = {
      url: String(url),
      method: init.method ?? 'GET',
      headers: init.headers ?? {},
    };
    requests.push(entry);
    return responder(entry, requests.length);
  };
  return { fetchImpl, requests };
}

describe('FeishuDocClient — wiki links', () => {
  it('recognises /wiki/<token> links while keeping parseFeishuDocToken for document/raw tokens', () => {
    expect(parseFeishuDocRef(wikiUrl)).toEqual({
      kind: 'wiki',
      token: '1hexwodio1x7amkyRUhcnF96nQb',
    });
    expect(parseFeishuDocRef('https://chapanda.feishu.cn/docx/doxcnABCDEFGH123')).toEqual({
      kind: 'docx',
      token: 'doxcnABCDEFGH123',
    });
    expect(parseFeishuDocRef('doxcnRAWTOKEN123456')).toEqual({
      kind: 'raw',
      token: 'doxcnRAWTOKEN123456',
    });
    expect(parseFeishuDocRef('https://example.com/wiki/1hexwodio1x7amkyRUhcnF96nQb')).toBeNull();
    expect(parseFeishuDocRef('')).toBeNull();
    expect(parseFeishuDocToken(wikiUrl)).toBeNull();
  });

  it('resolves a wiki node to its docx token, then reads raw_content with that token', async () => {
    const content = '# 飞书机器人消息优化 PRD\n\n- 支持白名单';
    const { fetchImpl, requests } = createFetch((_entry, call) => {
      if (call === 1) {
        return jsonResponse({
          code: 0,
          data: {
            node: {
              node_token: '1hexwodio1x7amkyRUhcnF96nQb',
              obj_token: 'doxcnRESOLVEDDOC123',
              obj_type: 'docx',
              title: '飞书机器人消息优化 PRD',
            },
          },
        });
      }
      return jsonResponse({ code: 0, data: { title: '飞书机器人消息优化 PRD', content } });
    });
    const client = new FeishuDocClient({ token: accessToken, fetchImpl, retryDelayMs: 0 });

    const doc = await client.fetchDocument({ url: wikiUrl });

    expect(doc).toMatchObject({
      token: 'doxcnRESOLVEDDOC123',
      title: '飞书机器人消息优化 PRD',
      content,
    });
    expect(requests).toHaveLength(2);
    expect(requests[0].url).toBe(
      'https://open.feishu.cn/open-apis/wiki/v2/spaces/get_node?token=1hexwodio1x7amkyRUhcnF96nQb',
    );
    expect(requests[0].headers.authorization).toBe(`Bearer ${accessToken}`);
    expect(requests[1].url).toBe(
      'https://open.feishu.cn/open-apis/docx/v1/documents/doxcnRESOLVEDDOC123/raw_content?lang=0',
    );
    expect(requests[1].headers.authorization).toBe(`Bearer ${accessToken}`);
  });

  it('rejects wiki nodes that do not point at a readable docx document', async () => {
    const missingToken = createFetch(() =>
      jsonResponse({ code: 0, data: { node: { obj_type: 'docx', title: '缺少 token' } } }),
    );
    await expect(
      new FeishuDocClient({ token: accessToken, fetchImpl: missingToken.fetchImpl, retryDelayMs: 0 }).fetchDocument({
        url: wikiUrl,
      }),
    ).rejects.toMatchObject({ code: 'prd_invalid' });
    expect(missingToken.requests).toHaveLength(1);

    const sheet = createFetch(() =>
      jsonResponse({ code: 0, data: { node: { obj_token: 'shtcnSHEET123', obj_type: 'sheet' } } }),
    );
    const sheetError = await new FeishuDocClient({
      token: accessToken,
      fetchImpl: sheet.fetchImpl,
      retryDelayMs: 0,
    })
      .fetchDocument({ url: wikiUrl })
      .catch((error) => error);
    expect(sheetError).toBeInstanceOf(StoryPilotError);
    expect(sheetError.code).toBe('prd_invalid');
    expect(sheetError.message).toContain('sheet');
    expect(sheet.requests).toHaveLength(1);
  });

  it('maps wiki resolution permission, auth and API errors without leaking tokens', async () => {
    const run = async (responder) => {
      const { fetchImpl, requests } = createFetch(responder);
      const error = await new FeishuDocClient({ token: accessToken, fetchImpl, retryDelayMs: 0 })
        .fetchDocument({ url: wikiUrl })
        .catch((caught) => caught);
      return { error, requests };
    };

    const api = await run(() => jsonResponse({ code: 1770002, msg: 'node not found' }));
    expect(api.error.code).toBe('prd_unreachable');
    expect(api.error.message).toContain('解析飞书知识库链接失败');
    expect(api.error.message).toContain('node not found');
    expect(api.error.message).toContain('尾号');
    expect(api.error.message).not.toContain('1hexwodio1x7amkyRUhcnF96nQb');
    expect(api.error.message).not.toContain(accessToken);

    const forbidden = await run(() => jsonResponse({ code: 1770032, msg: 'forbidden' }, 403));
    expect(forbidden.error.code).toBe('prd_unreachable');
    expect(forbidden.error.message).toContain('没有该知识库节点或文档的阅读权限');

    const auth = await run(() => jsonResponse({ code: 99991663, msg: 'Invalid access token' }));
    expect(auth.error.code).toBe('prd_unreachable');
    expect(auth.error.message).toContain('凭证无效或已过期');

    const network = await run(() => {
      throw new TypeError('socket hang up');
    });
    expect(network.error.code).toBe('prd_unreachable');
    expect(network.error.message).toContain('网络请求失败');
    expect(network.error.message).not.toContain(accessToken);
  });

  it('refreshes an app tenant token once when wiki resolution returns 401', async () => {
    let authCalls = 0;
    let wikiCalls = 0;
    const requests = [];
    const fetchImpl = async (url, init = {}) => {
      const requestUrl = String(url);
      requests.push({ url: requestUrl, headers: init.headers ?? {} });
      if (requestUrl.includes('/auth/v3/tenant_access_token/internal')) {
        authCalls += 1;
        return jsonResponse({ code: 0, tenant_access_token: `tenant-${authCalls}`, expire: 7200 });
      }
      if (requestUrl.includes('/wiki/v2/spaces/get_node')) {
        wikiCalls += 1;
        if (wikiCalls === 1) return jsonResponse({ message: 'access token expired' }, 401);
        return jsonResponse({ code: 0, data: { node: { obj_token: 'doxcnAPPDOC123', obj_type: 'docx' } } });
      }
      return jsonResponse({ code: 0, data: { content: 'app content' } });
    };
    const client = new FeishuDocClient({
      token: JSON.stringify({ type: 'app', appId: 'cli_test_app', appSecret: 'secret_test_value' }),
      fetchImpl,
      retryDelayMs: 0,
    });

    const doc = await client.fetchDocument({ url: wikiUrl });

    expect(doc).toMatchObject({ token: 'doxcnAPPDOC123', content: 'app content' });
    expect(authCalls).toBe(2);
    expect(wikiCalls).toBe(2);
    const wikiRequests = requests.filter((request) => request.url.includes('/wiki/v2/spaces/get_node'));
    expect(wikiRequests).toHaveLength(2);
    expect(wikiRequests[1]?.headers.authorization).toBe('Bearer tenant-2');
  });

  it('names both docx and wiki forms in the invalid-link message', async () => {
    const client = new FeishuDocClient({
      token: accessToken,
      fetchImpl: createFetch(() => jsonResponse({ code: 0, data: {} })).fetchImpl,
      retryDelayMs: 0,
    });
    const error = await client.fetchDocument({ url: 'not-a-url' }).catch((caught) => caught);
    expect(error.code).toBe('prd_invalid');
    expect(error.message).toContain('/docx/<token>');
    expect(error.message).toContain('/wiki/<token>');
  });

  it('lets createIteration persist the resolved docx snapshot from a wiki PRD link', async () => {
    const host = await createTestHost();
    const content = '# 飞书机器人消息优化 PRD\n\n- 白名单';
    const { fetchImpl } = createFetch((_entry, call) => {
      if (call === 1) {
        return jsonResponse({
          code: 0,
          data: { node: { obj_token: 'doxcnRESOLVEDDOC123', obj_type: 'docx' } },
        });
      }
      return jsonResponse({ code: 0, data: { title: '飞书机器人消息优化', content } });
    });
    host.service.overrides.clients.feishuDoc = new FeishuDocClient({
      token: accessToken,
      fetchImpl,
      retryDelayMs: 0,
    });

    const iteration = await host.service.createIteration({
      projectId: host.project.id,
      workItemId: '712374811',
      title: '飞书机器人消息优化',
      prdUrl: wikiUrl,
      agent: 'codex',
      developmentBranch: 'feature/712374811-product-filter',
      targetBranch: 'qa',
      apiSource: 'infer',
      apiMode: 'mock',
    });

    expect(iteration.prd).toMatchObject({
      url: wikiUrl,
      token: 'doxcnRESOLVEDDOC123',
      title: '飞书机器人消息优化',
      content,
    });
    await host.service.runner.waitForIdle();
  });
});
