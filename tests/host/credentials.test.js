// @vitest-environment node
import { describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  CREDENTIAL_KINDS,
  CREDENTIAL_LABELS,
  DSH_KEY_BY_KIND,
  CredentialStore,
  assertCredentialKind,
  credentialTail,
  defaultCredentialMeta,
  defaultCredentialState,
  dshKeyFor,
  extractGlobalFeishuToken,
  extractGlobalLarkApp,
  isCredentialKind,
} from '../../src/host/credentials.js';
import { StoryPilotError } from '../../src/host/errors.js';

class FakeDshCredentials {
  constructor({ failRead = false, failWrite = false, failDelete = false } = {}) {
    this.map = new Map();
    this.calls = [];
    this.failRead = failRead;
    this.failWrite = failWrite;
    this.failDelete = failDelete;
  }

  async readRecord(key) {
    this.calls.push(['readRecord', key]);
    if (this.failRead) throw new Error('read boom');
    return this.map.get(key);
  }

  async modifyRecord(key, mutate) {
    this.calls.push(['modifyRecord', key]);
    if (this.failWrite) throw new Error('write boom');
    const current = this.map.get(key);
    const next = await mutate(current);
    if (next !== undefined) this.map.set(key, next);
    return next ?? current;
  }

  async deleteRecord(key) {
    this.calls.push(['deleteRecord', key]);
    if (this.failDelete) throw new Error('delete boom');
    this.map.delete(key);
  }
}

async function makeTempDir(prefix = 'fsp-cred-') {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

const globalServers = {
  version: 1,
  servers: {
    'feishu-project': {
      transport: 'streamable-http',
      url: 'https://project.feishu.cn/mcp_server/v1',
      headers: { 'X-Mcp-Token': '${secret:feishuMcpToken}' },
    },
  },
};
const globalSecrets = { feishuMcpToken: 'global-token-abcd1234' };

describe('credential metadata & helpers', () => {
  it('enumerates five connector kinds with Chinese labels', () => {
    expect([...CREDENTIAL_KINDS]).toEqual(['feishuProject', 'feishuDoc', 'apifox', 'yunxiao', 'github']);
    expect(CREDENTIAL_LABELS).toEqual({
      feishuProject: '飞书项目',
      feishuDoc: '飞书云文档',
      apifox: 'Apifox MCP',
      yunxiao: '云效 Codeup',
      github: 'GitHub',
    });
    expect(CREDENTIAL_KINDS.every((kind) => isCredentialKind(kind))).toBe(true);
    expect(isCredentialKind('nope')).toBe(false);
    expect(assertCredentialKind('feishuDoc')).toBe('feishuDoc');
    expect(() => assertCredentialKind('nope')).toThrow(StoryPilotError);
    expect(() => assertCredentialKind('nope')).toThrow(/未知的凭证类型/);
    expect(dshKeyFor('apifox')).toBe('feishu-story-pilot:apifox');
    expect(dshKeyFor('github')).toBe(DSH_KEY_BY_KIND.github);
    expect(DSH_KEY_BY_KIND.feishuProject).toBe('feishu-story-pilot:feishuProject');
    expect(DSH_KEY_BY_KIND.feishuDoc).toBe('feishu-story-pilot:feishuDoc');
    expect(DSH_KEY_BY_KIND.yunxiao).toBe('feishu-story-pilot:yunxiao');
  });

  it('defaultCredentialMeta has the full non-secret state for every kind and no shared objects', () => {
    const meta = defaultCredentialMeta();
    expect(Object.keys(meta).sort()).toEqual([...CREDENTIAL_KINDS].sort());
    const expected = {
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
    for (const kind of CREDENTIAL_KINDS) {
      expect(meta[kind]).toEqual(expected);
      expect(defaultCredentialState()).toEqual(expected);
    }
    meta.feishuProject.tail = '1234';
    expect(meta.feishuDoc.tail).toBeNull();
    expect(meta.feishuProject).not.toBe(meta.feishuDoc);
  });

  it('credentialTail masks everything but the last 4 chars', () => {
    expect(credentialTail('abcdefghijkl')).toBe('ijkl');
    expect(credentialTail('abc')).toBe('****');
    expect(credentialTail('')).toBeNull();
    expect(credentialTail(null)).toBeNull();
  });
});

describe('CredentialStore — DSH credential store mode', () => {
  it('writes every kind as an api-key record under feishu-story-pilot:<kind>, reads it, clears it', async () => {
    const dataDir = await makeTempDir();
    const dsh = new FakeDshCredentials();
    const store = new CredentialStore({ dataDir, credentials: dsh, env: {} });
    const values = {
      feishuProject: 'project-token-1234',
      feishuDoc: 'doc-token-1234',
      apifox: 'apifox-token-1234',
      yunxiao: 'yunxiao-pat-1234',
      github: 'github-pat-1234',
    };
    for (const kind of CREDENTIAL_KINDS) {
      const result = await store.write(kind, values[kind], 'dsh');
      expect(result).toEqual({ storageMode: 'dsh', filePath: null });
      expect(dsh.map.get(DSH_KEY_BY_KIND[kind])).toEqual({ kind: 'api-key', key: values[kind] });
      expect(await store.read(kind)).toBe(values[kind]);
    }
    await store.clear('feishuProject');
    expect(await store.read('feishuProject')).toBeNull();
    expect(dsh.map.has(DSH_KEY_BY_KIND.feishuProject)).toBe(false);
    expect(await store.read('github')).toBe('github-pat-1234');

    const other = new CredentialStore({ dataDir, credentials: dsh, env: {} });
    await other.write('apifox', 'default-mode-1234');
    expect(await other.read('apifox')).toBe('default-mode-1234');
  });

  it('reads raw string records, ignores malformed records and tolerates read errors', async () => {
    const dataDir = await makeTempDir();
    const dsh = new FakeDshCredentials();
    dsh.map.set(DSH_KEY_BY_KIND.github, 'plain-github-token-1234');
    dsh.map.set(DSH_KEY_BY_KIND.yunxiao, { kind: 'other', key: 'ignored' });
    const store = new CredentialStore({ dataDir, credentials: dsh, env: {} });
    expect(await store.read('github')).toBe('plain-github-token-1234');
    expect(await store.read('yunxiao')).toBeNull();
    expect(await store.read('apifox')).toBeNull();

    const failing = new CredentialStore({ dataDir, credentials: new FakeDshCredentials({ failRead: true }), env: {} });
    expect(await failing.read('feishuDoc')).toBeNull();
  });

  it('wraps DSH write failures and tolerates missing/failing deleteRecord', async () => {
    const dataDir = await makeTempDir();
    const store = new CredentialStore({ dataDir, credentials: new FakeDshCredentials({ failWrite: true }), env: {} });
    const failure = await store.write('github', 'ghp_abcdef123456', 'dsh').catch((error) => error);
    expect(failure).toBeInstanceOf(StoryPilotError);
    expect(failure.code).toBe('credential_write_failed');
    expect(failure.message).toContain('写入 DSH 凭据库失败');

    const failingDelete = new CredentialStore({
      dataDir,
      credentials: new FakeDshCredentials({ failDelete: true }),
      env: {},
    });
    await expect(failingDelete.clear('github')).resolves.toBeUndefined();

    const noDelete = { readRecord: async () => null, modifyRecord: async () => undefined };
    const noDeleteStore = new CredentialStore({ dataDir, credentials: noDelete, env: {} });
    await expect(noDeleteStore.clear('github')).resolves.toBeUndefined();
  });

  it('uses the local protected file for dsh mode when modifyRecord is unavailable', async () => {
    const dataDir = await makeTempDir();
    const readOnlyDsh = { readRecord: async () => null };
    const store = new CredentialStore({ dataDir, credentials: readOnlyDsh, env: {} });
    await store.write('feishuDoc', 'local-fallback-1234', 'dsh');
    const file = path.join(dataDir, 'secrets', 'credentials.json');
    expect(JSON.parse(await fs.readFile(file, 'utf8'))).toEqual({ feishuDoc: 'local-fallback-1234' });
    expect(await store.read('feishuDoc')).toBe('local-fallback-1234');
  });
});

describe('CredentialStore — local fallback file', () => {
  it('falls back to <dataDir>/secrets/credentials.json when DSH credentials are unavailable', async () => {
    const dataDir = await makeTempDir();
    const store = new CredentialStore({ dataDir, credentials: null, env: {} });
    await store.write('feishuProject', 'local-secret-5678', 'dsh');
    const file = path.join(dataDir, 'secrets', 'credentials.json');
    expect(JSON.parse(await fs.readFile(file, 'utf8'))).toEqual({ feishuProject: 'local-secret-5678' });

    const modesFile = path.join(dataDir, 'secrets', 'credential-modes.json');
    expect(JSON.parse(await fs.readFile(modesFile, 'utf8'))).toEqual({
      feishuProject: { storageMode: 'dsh', filePath: null },
    });

    await store.write('apifox', 'second-local-secret-1234', 'dsh');
    expect(JSON.parse(await fs.readFile(file, 'utf8'))).toEqual({
      feishuProject: 'local-secret-5678',
      apifox: 'second-local-secret-1234',
    });
    expect(await store.read('apifox')).toBe('second-local-secret-1234');

    await store.clear('apifox');
    expect(JSON.parse(await fs.readFile(file, 'utf8'))).toEqual({ feishuProject: 'local-secret-5678' });
    await store.clear('feishuProject');
    expect(JSON.parse(await fs.readFile(file, 'utf8'))).toEqual({});
    expect(await store.read('feishuProject')).toBeNull();
  });

  it('read() tolerates a corrupt local fallback file', async () => {
    const dataDir = await makeTempDir();
    await fs.mkdir(path.join(dataDir, 'secrets'), { recursive: true });
    await fs.writeFile(path.join(dataDir, 'secrets', 'credentials.json'), '{broken', 'utf8');
    const store = new CredentialStore({ dataDir, env: {} });
    expect(await store.read('github')).toBeNull();
  });

  it('tolerates invalid entries in the persisted mode cache', async () => {
    const dataDir = await makeTempDir();
    await fs.mkdir(path.join(dataDir, 'secrets'), { recursive: true });
    const modesFile = path.join(dataDir, 'secrets', 'credential-modes.json');
    await fs.writeFile(
      modesFile,
      JSON.stringify({
        notAKind: { storageMode: 'file', filePath: '/tmp/x.json' },
        github: { storageMode: 'weird' },
        apifox: { storageMode: 'file', filePath: 123 },
        feishuDoc: { storageMode: 'dsh', filePath: null },
      }),
      'utf8',
    );
    const store = new CredentialStore({ dataDir, env: {} });
    expect(await store.read('github')).toBeNull();
    expect(await store.read('apifox')).toBeNull();
    expect(await store.read('feishuDoc')).toBeNull();

    const corruptDir = await makeTempDir();
    await fs.mkdir(path.join(corruptDir, 'secrets'), { recursive: true });
    await fs.writeFile(path.join(corruptDir, 'secrets', 'credential-modes.json'), 'not-json', 'utf8');
    const corruptStore = new CredentialStore({ dataDir: corruptDir, env: {} });
    expect(await corruptStore.read('github')).toBeNull();
    // non-object modes payloads are ignored too
    for (const payload of ['[]', 'null', '42']) {
      const bufferDir = await makeTempDir();
      await fs.mkdir(path.join(bufferDir, 'secrets'), { recursive: true });
      await fs.writeFile(path.join(bufferDir, 'secrets', 'credential-modes.json'), payload, 'utf8');
      const bufferStore = new CredentialStore({ dataDir: bufferDir, env: {} });
      expect(await bufferStore.read('github')).toBeNull();
    }
  });

  it('write still succeeds when the mode cache cannot be written', async () => {
    const dataDir = await makeTempDir();
    await fs.mkdir(path.join(dataDir, 'secrets', 'credential-modes.json'), { recursive: true });
    const store = new CredentialStore({ dataDir, env: {} });
    await expect(store.write('github', 'github-secret-1234', 'dsh')).resolves.toEqual({
      storageMode: 'dsh',
      filePath: null,
    });
    expect(await store.read('github')).toBe('github-secret-1234');
  });
});

describe('CredentialStore — external file mode', () => {
  it('writes {kind: value} into the external JSON file, keeps only the path in meta, and survives a restart', async () => {
    const dataDir = await makeTempDir();
    const dir = await makeTempDir();
    const file = path.join(dir, 'secret.json');
    const meta = defaultCredentialMeta();
    const dsh = new FakeDshCredentials();
    const store = new CredentialStore({ dataDir, credentials: dsh, meta, env: {} });
    const result = await store.write('apifox', 'pat-secret-9999', 'file', file);
    expect(result).toEqual({ storageMode: 'file', filePath: file });
    expect(JSON.parse(await fs.readFile(file, 'utf8'))).toEqual({ apifox: 'pat-secret-9999' });
    expect(dsh.map.size).toBe(0);
    expect(JSON.stringify(meta)).not.toContain('pat-secret-9999');
    expect(meta.apifox).toMatchObject({ storageMode: 'file', filePath: file });

    const restarted = new CredentialStore({ dataDir, credentials: null, env: {} });
    expect(await restarted.read('apifox')).toBe('pat-secret-9999');

    const other = new CredentialStore({ dataDir: await makeTempDir(), credentials: null, env: {} });
    expect(await other.read('apifox', { storageMode: 'file', filePath: file })).toBe('pat-secret-9999');
    expect(await other.read('apifox', { storageMode: 'dsh' })).toBeNull();
  });

  it('shared file keeps the other kinds when one is cleared', async () => {
    const dataDir = await makeTempDir();
    const dir = await makeTempDir();
    const file = path.join(dir, 'shared.json');
    const store = new CredentialStore({ dataDir, credentials: null, env: {} });
    await store.write('feishuDoc', 'doc-token-1111', 'file', file);
    await store.write('github', 'github-token-2222', 'file', file);
    expect(JSON.parse(await fs.readFile(file, 'utf8'))).toEqual({
      feishuDoc: 'doc-token-1111',
      github: 'github-token-2222',
    });
    expect(await store.read('feishuDoc')).toBe('doc-token-1111');
    expect(await store.read('github')).toBe('github-token-2222');
    await store.clear('feishuDoc');
    expect(JSON.parse(await fs.readFile(file, 'utf8'))).toEqual({ github: 'github-token-2222' });
    expect(await store.read('feishuDoc')).toBeNull();
    expect(await store.read('github')).toBe('github-token-2222');
    // clearing again is harmless
    await expect(store.clear('feishuDoc')).resolves.toBeUndefined();
  });

  it('preserves legacy {kind,value}, {credentials:{...}} and singleton {value} file shapes', async () => {
    const dataDir = await makeTempDir();
    const dir = await makeTempDir();
    const store = new CredentialStore({ dataDir, env: {} });

    const legacy = path.join(dir, 'legacy.json');
    await fs.writeFile(legacy, JSON.stringify({ kind: 'github', value: 'old-secret-1234' }), 'utf8');
    await store.write('github', 'new-secret-5678', 'file', legacy);
    expect(JSON.parse(await fs.readFile(legacy, 'utf8'))).toEqual({
      kind: 'github',
      value: 'new-secret-5678',
      github: 'new-secret-5678',
    });
    await store.clear('github', { storageMode: 'file', filePath: legacy });
    expect(JSON.parse(await fs.readFile(legacy, 'utf8'))).toEqual({});

    const nested = path.join(dir, 'nested.json');
    await fs.writeFile(nested, JSON.stringify({ credentials: { apifox: 'old-apifox-1234' } }), 'utf8');
    await store.write('apifox', 'new-apifox-5678', 'file', nested);
    expect(JSON.parse(await fs.readFile(nested, 'utf8'))).toEqual({
      credentials: { apifox: 'new-apifox-5678' },
      apifox: 'new-apifox-5678',
    });
    await store.clear('apifox', { storageMode: 'file', filePath: nested });
    expect(JSON.parse(await fs.readFile(nested, 'utf8'))).toEqual({ credentials: {} });

    const singleton = path.join(dir, 'singleton.json');
    await fs.writeFile(singleton, JSON.stringify({ value: 'old-single-1234' }), 'utf8');
    await store.write('yunxiao', 'new-single-5678', 'file', singleton);
    expect(JSON.parse(await fs.readFile(singleton, 'utf8'))).toEqual({
      value: 'new-single-5678',
      yunxiao: 'new-single-5678',
      kind: 'yunxiao',
    });
  });

  it('path-only saves keep an existing secret and never persist the path as a secret', async () => {
    const dataDir = await makeTempDir();
    const dir = await makeTempDir();
    const file = path.join(dir, 'prefilled.json');
    await fs.writeFile(file, JSON.stringify({ feishuProject: 'existing-secret-1234' }), 'utf8');
    const store = new CredentialStore({ dataDir, env: {} });
    await store.write('feishuProject', file, 'file', file);
    await store.write('feishuProject', '', 'file', file);
    expect(await store.read('feishuProject')).toBe('existing-secret-1234');
    expect(JSON.parse(await fs.readFile(file, 'utf8'))).toEqual({ feishuProject: 'existing-secret-1234' });

    const missing = path.join(dir, 'missing.json');
    await expect(store.write('github', missing, 'file', missing)).rejects.toMatchObject({ code: 'invalid_credential' });
    await expect(store.write('github', '', 'file', missing)).rejects.toMatchObject({ code: 'invalid_credential' });
  });

  it('rejects invalid kinds, empty values, relative paths and unknown modes', async () => {
    const dataDir = await makeTempDir();
    const store = new CredentialStore({ dataDir, env: {} });
    await expect(store.write('not-a-kind', 'x', 'dsh')).rejects.toMatchObject({ code: 'invalid_credential' });
    await expect(store.write('github', '   ', 'dsh')).rejects.toMatchObject({ code: 'invalid_credential' });
    await expect(store.write('github', 'x', 'file', 'relative/secret.json')).rejects.toMatchObject({
      code: 'invalid_settings',
    });
    await expect(store.write('github', 'x', 'file', null)).rejects.toMatchObject({ code: 'invalid_settings' });
    await expect(store.write('github', 'x', 'weird')).rejects.toMatchObject({ code: 'invalid_settings' });
    await expect(store.read('not-a-kind')).rejects.toMatchObject({ code: 'invalid_credential' });
    await expect(store.clear('not-a-kind')).rejects.toMatchObject({ code: 'invalid_credential' });
    expect(() => store.metaFor('not-a-kind')).toThrow(StoryPilotError);
  });

  it('read() handles missing, corrupt and unreadable external files', async () => {
    const dataDir = await makeTempDir();
    const dir = await makeTempDir();
    const store = new CredentialStore({ dataDir, env: {} });
    expect(await store.read('github', { storageMode: 'file', filePath: path.join(dir, 'nope.json') })).toBeNull();
    expect(await store.read('github', { storageMode: 'file', filePath: null })).toBeNull();

    const corrupt = path.join(dir, 'corrupt.json');
    await fs.writeFile(corrupt, '{not json', 'utf8');
    expect(await store.read('github', { storageMode: 'file', filePath: corrupt })).toBeNull();

    const blocker = path.join(dir, 'blocker');
    await fs.writeFile(blocker, 'x', 'utf8');
    const unreadable = path.join(blocker, 'secret.json');
    expect(await store.read('github', { storageMode: 'file', filePath: unreadable })).toBeNull();
    const writeFailure = await store.write('github', 'secret-1234', 'file', unreadable).catch((error) => error);
    expect(writeFailure).toBeInstanceOf(StoryPilotError);
    expect(writeFailure.code).toBe('credential_write_failed');
  });

  it('meta object tracks storage references only; metaFor works with and without meta', async () => {
    const dataDir = await makeTempDir();
    const dir = await makeTempDir();
    const file = path.join(dir, 'meta.json');
    const meta = defaultCredentialMeta();
    const store = new CredentialStore({ dataDir, meta, env: {} });
    await store.write('feishuDoc', 'doc-secret-1234', 'file', file);
    expect(store.metaFor('feishuDoc')).toMatchObject({ storageMode: 'file', filePath: file });
    expect(meta.feishuDoc.tail).toBeNull();
    expect(JSON.stringify(meta)).not.toContain('doc-secret-1234');
    await store.clear('feishuDoc', { storageMode: 'file', filePath: file });
    expect(meta.feishuDoc).toMatchObject({ storageMode: null, filePath: null });
    expect(JSON.parse(await fs.readFile(file, 'utf8'))).toEqual({});

    const store2 = new CredentialStore({ dataDir: await makeTempDir(), env: {} });
    expect(store2.metaFor('github')).toMatchObject({ storageMode: null, filePath: null, status: 'unconfigured' });
    await store2.write('github', 'github-secret-1234', 'dsh');
    expect(store2.metaFor('github')).toMatchObject({ storageMode: 'dsh', filePath: null });
  });

  it('redact masks all but the last four chars', () => {
    const store = new CredentialStore({ env: {} });
    expect(store.redact('')).toBe('');
    expect(store.redact(null)).toBe('');
    expect(store.redact('abcdefghijkl')).toBe('****ijkl');
    expect(store.redact('abc')).toBe('****');
    expect(store.redact('abcd')).toBe('****');
  });
});

describe('extractGlobalFeishuToken', () => {
  it('resolves ${secret:...} from secrets root/nested and reports the server name', () => {
    expect(extractGlobalFeishuToken({ servers: globalServers, secrets: globalSecrets, env: {} })).toEqual({
      token: 'global-token-abcd1234',
      source: 'global-mcp',
      serverName: 'feishu-project',
    });
    expect(
      extractGlobalFeishuToken({
        servers: globalServers,
        secrets: { secrets: { feishuMcpToken: 'nested-token-abcd1234' } },
        env: {},
      }),
    ).toEqual({ token: 'nested-token-abcd1234', source: 'global-mcp', serverName: 'feishu-project' });
  });

  it('supports env overrides and ${env:...} placeholders', () => {
    expect(
      extractGlobalFeishuToken({
        servers: globalServers,
        secrets: globalSecrets,
        env: { FEISHU_MCP_TOKEN: 'env-token-99999999' },
      }),
    ).toEqual({
      token: 'env-token-99999999',
      source: 'env',
      serverName: null,
    });
    expect(
      extractGlobalFeishuToken({
        servers: globalServers,
        secrets: globalSecrets,
        env: { FEISHU_STORY_PILOT_FEISHU_TOKEN: 'env-story-token-1234' },
      }).source,
    ).toBe('env');
    expect(
      extractGlobalFeishuToken({
        servers: globalServers,
        secrets: globalSecrets,
        env: { FEISHU_STORY_PILOT_TOKEN: 'env-pilot-token-1234' },
      }).source,
    ).toBe('env');
    const envServers = {
      servers: {
        feishu: {
          url: 'https://project.feishu.cn/mcp_server/v1',
          headers: { 'X-Mcp-Token': '${env:MY_FEISHU_TOKEN}' },
        },
      },
    };
    expect(
      extractGlobalFeishuToken({
        servers: envServers,
        secrets: {},
        env: { MY_FEISHU_TOKEN: 'placeholder-env-token-1234' },
      }),
    ).toEqual({ token: 'placeholder-env-token-1234', source: 'global-mcp', serverName: 'feishu' });
  });

  it('reads literal tokens from object/array/string headers, cfg.token, cfg.env and url-matched servers', () => {
    const literal = (cfg, name = 'feishu') =>
      extractGlobalFeishuToken({ servers: { servers: { [name]: cfg } }, secrets: {}, env: {} });
    expect(literal({ headers: { 'x-mcp-token': 'literal-token-1234' } })).toEqual({
      token: 'literal-token-1234',
      source: 'global-mcp',
      serverName: 'feishu',
    });
    expect(literal({ headers: [{ name: 'X-Mcp-Token', value: 'array-token-1234' }] }).token).toBe('array-token-1234');
    expect(literal({ headers: 'X-Mcp-Token: string-token-1234' }).token).toBe('string-token-1234');
    expect(literal({ token: 'cfg-token-1234' }).token).toBe('cfg-token-1234');
    expect(literal({ env: { X_MCP_TOKEN: 'envmap-token-1234' } }).token).toBe('envmap-token-1234');
    expect(
      literal(
        { url: 'https://project.feishu.cn/mcp_server/v1', headers: { 'X-Mcp-Token': 'url-token-1234' } },
        'whatever',
      ),
    ).toEqual({ token: 'url-token-1234', source: 'global-mcp', serverName: 'whatever' });
    expect(literal({ headers: { 'X-Mcp-Token': 'short' } })).toBeNull();
    expect(literal({ headers: { 'X-Mcp-Token': '${secret:missing}' } })).toBeNull();
  });

  it('recognizes mcpServers, array and flat server maps; ignores non-Feishu entries', () => {
    expect(
      extractGlobalFeishuToken({
        servers: { mcpServers: { meego: { headers: { 'X-Mcp-Token': 'mcp-servers-token-1234' } } } },
        secrets: {},
        env: {},
      }),
    ).toEqual({ token: 'mcp-servers-token-1234', source: 'global-mcp', serverName: 'meego' });
    expect(
      extractGlobalFeishuToken({
        servers: { servers: [{ name: 'feishu-project', headers: { 'X-Mcp-Token': 'array-servers-token-1234' } }] },
        secrets: {},
        env: {},
      }),
    ).toEqual({ token: 'array-servers-token-1234', source: 'global-mcp', serverName: 'feishu-project' });
    expect(
      extractGlobalFeishuToken({
        servers: { 'feishu-project': { headers: { 'X-Mcp-Token': 'flat-map-token-1234' } } },
        secrets: {},
        env: {},
      }),
    ).toEqual({ token: 'flat-map-token-1234', source: 'global-mcp', serverName: 'feishu-project' });
    expect(
      extractGlobalFeishuToken({
        servers: { servers: { lark: { headers: { 'X-Mcp-Token': 'non-feishu-token-1234' } } } },
        secrets: {},
        env: {},
      }),
    ).toBeNull();
    // array-server entry without a name still matches by URL
    expect(
      extractGlobalFeishuToken({
        servers: {
          servers: [
            { url: 'https://project.feishu.cn/mcp_server/v1', headers: { 'X-Mcp-Token': 'unnamed-token-1234' } },
          ],
        },
        secrets: {},
        env: {},
      }),
    ).toEqual({ token: 'unnamed-token-1234', source: 'global-mcp', serverName: null });
  });

  it('falls back to direct secrets keys and returns null when nothing qualifies', () => {
    expect(extractGlobalFeishuToken({ servers: null, secrets: globalSecrets, env: {} })).toEqual({
      token: 'global-token-abcd1234',
      source: 'secrets',
      serverName: null,
    });
    expect(
      extractGlobalFeishuToken({
        servers: null,
        secrets: { secrets: { feishu_mcp_token: 'snake-secret-token-1234' } },
        env: {},
      }),
    ).toEqual({ token: 'snake-secret-token-1234', source: 'secrets', serverName: null });
    expect(
      extractGlobalFeishuToken({ servers: null, secrets: { FEISHU_MCP_TOKEN: 'upper-secret-token-1234' }, env: {} }),
    ).toEqual({ token: 'upper-secret-token-1234', source: 'secrets', serverName: null });
    expect(extractGlobalFeishuToken({ servers: null, secrets: { feishuMcpToken: 'short' }, env: {} })).toBeNull();
    expect(extractGlobalFeishuToken({ servers: null, secrets: null, env: {} })).toBeNull();
    expect(extractGlobalFeishuToken({})).toBeNull();
  });
});

describe('CredentialStore — global Feishu import', () => {
  async function writeGlobalFiles(dir, { servers = globalServers, secrets = globalSecrets } = {}) {
    const serversFile = path.join(dir, 'servers.json');
    const secretsFile = path.join(dir, 'secrets.json');
    if (servers !== null) await fs.writeFile(serversFile, JSON.stringify(servers), 'utf8');
    if (secrets !== null) await fs.writeFile(secretsFile, JSON.stringify(secrets), 'utf8');
    return { serversFile, secretsFile };
  }

  it('globalImportAvailable reflects env and global file existence', async () => {
    const dir = await makeTempDir();
    const serversFile = path.join(dir, 'servers.json');
    const secretsFile = path.join(dir, 'secrets.json');
    const missingConfig = {
      dataDir: dir,
      globalMcpServersFile: path.join(dir, 'none-1.json'),
      globalSecretsFile: path.join(dir, 'none-2.json'),
    };
    const store = new CredentialStore({ config: missingConfig, env: {} });
    expect(store.globalImportAvailable()).toBe(false);

    await fs.writeFile(serversFile, JSON.stringify(globalServers), 'utf8');
    const withFiles = new CredentialStore({
      config: { ...missingConfig, globalMcpServersFile: serversFile, globalSecretsFile: secretsFile },
      env: {},
    });
    expect(withFiles.globalImportAvailable()).toBe(true);

    for (const env of [
      { FEISHU_MCP_TOKEN: 'env-token-12345678' },
      { FEISHU_STORY_PILOT_FEISHU_TOKEN: 'env-token-12345678' },
      { FEISHU_STORY_PILOT_TOKEN: 'env-token-12345678' },
    ]) {
      const envStore = new CredentialStore({ config: missingConfig, env });
      expect(envStore.globalImportAvailable()).toBe(true);
    }

    const throwing = new CredentialStore({
      config: { ...missingConfig, globalMcpServersFile: serversFile, globalSecretsFile: secretsFile },
      env: {},
      fsSyncImpl: {
        existsSync() {
          throw new Error('boom');
        },
      },
    });
    expect(throwing.globalImportAvailable()).toBe(false);
  });

  it('readGlobalFeishuToken reads temp config files, prefers env and returns null when missing', async () => {
    const dir = await makeTempDir();
    const { serversFile, secretsFile } = await writeGlobalFiles(dir);
    const config = { dataDir: dir, globalMcpServersFile: serversFile, globalSecretsFile: secretsFile };
    const store = new CredentialStore({ config, env: {} });
    expect(await store.readGlobalFeishuToken()).toEqual({
      token: 'global-token-abcd1234',
      source: 'global-mcp',
      serverName: 'feishu-project',
    });

    const envStore = new CredentialStore({ config, env: { FEISHU_MCP_TOKEN: 'env-token-99999999' } });
    expect(await envStore.readGlobalFeishuToken()).toEqual({ token: 'env-token-99999999', source: 'env' });

    const missing = new CredentialStore({
      config: {
        dataDir: dir,
        globalMcpServersFile: path.join(dir, 'no.json'),
        globalSecretsFile: path.join(dir, 'no2.json'),
      },
      env: {},
    });
    expect(await missing.readGlobalFeishuToken()).toBeNull();

    const badFile = path.join(dir, 'bad.json');
    await fs.writeFile(badFile, 'not-json', 'utf8');
    const bad = new CredentialStore({
      config: { dataDir: dir, globalMcpServersFile: badFile, globalSecretsFile: badFile },
      env: {},
    });
    expect(await bad.readGlobalFeishuToken()).toBeNull();

    // secrets-only config is enough
    const secretsOnlyDir = await makeTempDir();
    const secretsOnly = await writeGlobalFiles(secretsOnlyDir, { servers: null });
    const secretsOnlyStore = new CredentialStore({
      config: {
        dataDir: secretsOnlyDir,
        globalMcpServersFile: secretsOnly.serversFile,
        globalSecretsFile: secretsOnly.secretsFile,
      },
      env: {},
    });
    expect(await secretsOnlyStore.readGlobalFeishuToken()).toEqual({
      token: 'global-token-abcd1234',
      source: 'secrets',
    });
  });

  it('importGlobalFeishu copies the token into the DSH store only and reports the tail', async () => {
    const dir = await makeTempDir();
    const { serversFile, secretsFile } = await writeGlobalFiles(dir);
    const dsh = new FakeDshCredentials();
    const meta = defaultCredentialMeta();
    const store = new CredentialStore({
      dataDir: dir,
      credentials: dsh,
      meta,
      config: { dataDir: dir, globalMcpServersFile: serversFile, globalSecretsFile: secretsFile },
      env: {},
    });
    // reading the global token alone never persists anything
    await store.readGlobalFeishuToken();
    expect(dsh.map.size).toBe(0);
    expect(JSON.stringify(meta)).not.toContain('global-token-abcd1234');

    const result = await store.importGlobalFeishu();
    expect(result).toMatchObject({ ok: true, tail: '1234' });
    expect(result.message).toContain('尾号 1234');
    expect(result.message).toContain('全局 MCP');
    expect(dsh.map.get(DSH_KEY_BY_KIND.feishuProject)).toEqual({ kind: 'api-key', key: 'global-token-abcd1234' });
    expect(JSON.stringify(meta)).not.toContain('global-token-abcd1234');
    expect(await store.read('feishuProject')).toBe('global-token-abcd1234');

    const envStore = new CredentialStore({
      dataDir: await makeTempDir(),
      config: { dataDir: dir, globalMcpServersFile: serversFile, globalSecretsFile: secretsFile },
      env: { FEISHU_MCP_TOKEN: 'env-import-token-9999' },
    });
    const envResult = await envStore.importGlobalFeishu();
    expect(envResult.ok).toBe(true);
    expect(envResult.message).toContain('环境变量');
    expect(envResult.tail).toBe('9999');

    const secretsDir = await makeTempDir();
    const secretsOnly = await writeGlobalFiles(secretsDir, { servers: null });
    const secretsStore = new CredentialStore({
      dataDir: await makeTempDir(),
      config: {
        dataDir: secretsDir,
        globalMcpServersFile: secretsOnly.serversFile,
        globalSecretsFile: secretsOnly.secretsFile,
      },
      env: {},
    });
    const secretsResult = await secretsStore.importGlobalFeishu();
    expect(secretsResult.ok).toBe(true);
    expect(secretsResult.message).toContain('全局 secrets 配置');
  });

  it('importGlobalFeishu returns readable failures for missing tokens and write errors', async () => {
    const dir = await makeTempDir();
    const none = new CredentialStore({
      dataDir: dir,
      config: {
        dataDir: dir,
        globalMcpServersFile: path.join(dir, 'nope.json'),
        globalSecretsFile: path.join(dir, 'nope2.json'),
      },
      env: {},
    });
    expect(await none.importGlobalFeishu()).toEqual({
      ok: false,
      tail: null,
      message: '未能从全局 MCP 配置找到飞书项目 Token，请在设置页手动粘贴。',
    });

    const { serversFile, secretsFile } = await writeGlobalFiles(dir);
    const failing = new CredentialStore({
      dataDir: await makeTempDir(),
      credentials: new FakeDshCredentials({ failWrite: true }),
      config: { dataDir: dir, globalMcpServersFile: serversFile, globalSecretsFile: secretsFile },
      env: {},
    });
    const failure = await failing.importGlobalFeishu();
    expect(failure.ok).toBe(false);
    expect(failure.tail).toBeNull();
    expect(failure.message).toContain('导入全局飞书项目 Token 失败');
  });
});

describe('CredentialStore — additional edge cases', () => {
  it('reads legacy {kind,value}, {credentials:{...}} and singleton {value} external files', async () => {
    const dataDir = await makeTempDir();
    const dir = await makeTempDir();
    const store = new CredentialStore({ dataDir, env: {} });
    const legacy = path.join(dir, 'legacy-read.json');
    await fs.writeFile(legacy, JSON.stringify({ kind: 'apifox', value: 'legacy-read-secret-1234' }), 'utf8');
    expect(await store.read('apifox', { storageMode: 'file', filePath: legacy })).toBe('legacy-read-secret-1234');
    const nested = path.join(dir, 'nested-read.json');
    await fs.writeFile(nested, JSON.stringify({ credentials: { github: 'nested-read-secret-1234' } }), 'utf8');
    expect(await store.read('github', { storageMode: 'file', filePath: nested })).toBe('nested-read-secret-1234');
    const singleton = path.join(dir, 'singleton-read.json');
    await fs.writeFile(singleton, JSON.stringify({ value: 'singleton-read-secret-1234' }), 'utf8');
    expect(await store.read('github', { storageMode: 'file', filePath: singleton })).toBe('singleton-read-secret-1234');

    for (const payload of ['null', '[]', '42']) {
      const file = path.join(dir, `nonobject-${payload}.json`);
      await fs.writeFile(file, payload, 'utf8');
      expect(await store.read('github', { storageMode: 'file', filePath: file })).toBeNull();
      await expect(store.clear('github', { storageMode: 'file', filePath: file })).resolves.toBeUndefined();
    }

    // clearing a nested-only file skips the missing top-level key
    await store.clear('github', { storageMode: 'file', filePath: nested });
    expect(JSON.parse(await fs.readFile(nested, 'utf8'))).toEqual({ credentials: {} });
    // clearing a legacy-only file removes kind/value
    await store.clear('apifox', { storageMode: 'file', filePath: legacy });
    expect(JSON.parse(await fs.readFile(legacy, 'utf8'))).toEqual({});
  });

  it('reads an unreadable directory path as missing and overwrites non-object JSON files on write', async () => {
    const dataDir = await makeTempDir();
    const dir = await makeTempDir();
    const store = new CredentialStore({ dataDir, env: {} });
    const directoryAsFile = await makeTempDir();
    expect(await store.read('github', { storageMode: 'file', filePath: directoryAsFile })).toBeNull();

    const arrayFile = path.join(dir, 'array.json');
    await fs.writeFile(arrayFile, '[]', 'utf8');
    await store.write('github', 'written-over-array-1234', 'file', arrayFile);
    expect(JSON.parse(await fs.readFile(arrayFile, 'utf8'))).toEqual({ github: 'written-over-array-1234' });
    const nullFile = path.join(dir, 'null.json');
    await fs.writeFile(nullFile, 'null', 'utf8');
    await store.write('yunxiao', 'written-over-null-1234', 'file', nullFile);
    expect(JSON.parse(await fs.readFile(nullFile, 'utf8'))).toEqual({ yunxiao: 'written-over-null-1234' });
  });

  it('tolerates missing env/config/meta, a null storageMode and a custom default secret file', async () => {
    const dataDir = await makeTempDir();
    const nullEnvStore = new CredentialStore({ dataDir, env: null });
    await nullEnvStore.write('apifox', 'null-env-secret-1234', null);
    expect(await nullEnvStore.read('apifox')).toBe('null-env-secret-1234');
    await expect(nullEnvStore.write('github', undefined, 'dsh')).rejects.toMatchObject({ code: 'invalid_credential' });

    const emptyMeta = {};
    const metaStore = new CredentialStore({ dataDir: await makeTempDir(), meta: emptyMeta, env: {} });
    await metaStore.write('github', 'meta-missing-kind-1234', 'dsh');
    expect(emptyMeta.github).toMatchObject({ storageMode: 'dsh', filePath: null });
    expect(metaStore.metaFor('apifox')).toMatchObject({ status: 'unconfigured' });

    const dir = await makeTempDir();
    const customSecret = path.join(dir, 'custom-secrets.json');
    const customStore = new CredentialStore({
      dataDir: dir,
      config: { secretFilePathDefault: customSecret },
      env: {},
    });
    await customStore.write('github', 'custom-secret-1234', 'dsh');
    expect(JSON.parse(await fs.readFile(customSecret, 'utf8'))).toEqual({ github: 'custom-secret-1234' });
  });

  it('honours a meta file mode with no path and skips malformed DSH api-key records', async () => {
    const meta = defaultCredentialMeta();
    meta.github = { ...meta.github, storageMode: 'file', filePath: null };
    const store = new CredentialStore({ dataDir: await makeTempDir(), meta, env: {} });
    expect(await store.read('github')).toBeNull();

    const dsh = new FakeDshCredentials();
    dsh.map.set(DSH_KEY_BY_KIND.apifox, { kind: 'api-key' });
    dsh.map.set(DSH_KEY_BY_KIND.github, { kind: 'api-key', key: '   ' });
    const dshStore = new CredentialStore({ dataDir: await makeTempDir(), credentials: dsh, env: {} });
    expect(await dshStore.read('apifox')).toBeNull();
    expect(await dshStore.read('github')).toBeNull();
  });

  it('importGlobalFeishu labels an unnamed global MCP entry with a fallback name', async () => {
    const dir = await makeTempDir();
    const serversFile = path.join(dir, 'servers.json');
    const secretsFile = path.join(dir, 'secrets.json');
    await fs.writeFile(
      serversFile,
      JSON.stringify({
        servers: [
          {
            url: 'https://project.feishu.cn/mcp_server/v1',
            headers: { 'X-Mcp-Token': 'unnamed-import-token-1234' },
          },
        ],
      }),
      'utf8',
    );
    await fs.writeFile(secretsFile, '{}', 'utf8');
    const store = new CredentialStore({
      dataDir: await makeTempDir(),
      config: { dataDir: dir, globalMcpServersFile: serversFile, globalSecretsFile: secretsFile },
      env: {},
    });
    const result = await store.importGlobalFeishu();
    expect(result).toMatchObject({ ok: true, tail: '1234' });
    expect(result.message).toContain('全局 MCP（feishu-project）');
  });

  it('extractGlobalFeishuToken handles placeholder failures, header variants and odd server containers', () => {
    const literal = (cfg, extra = {}) =>
      extractGlobalFeishuToken({
        servers: { servers: { feishu: cfg } },
        secrets: extra.secrets ?? {},
        env: extra.env ?? {},
      });
    expect(
      extractGlobalFeishuToken({
        servers: { servers: { feishu: { headers: { 'X-Mcp-Token': '${env:MISSING_ENV}' } } } },
        secrets: {},
        env: {},
      }),
    ).toBeNull();
    expect(
      extractGlobalFeishuToken({
        servers: { servers: { feishu: { headers: { 'X-Mcp-Token': '${secret:feishuMcpToken}' } } } },
        secrets: null,
        env: {},
      }),
    ).toBeNull();
    expect(
      extractGlobalFeishuToken({
        servers: {
          servers: [null, 'junk', { name: 'feishu', headers: { 'X-Mcp-Token': 'array-junk-token-1234' } }],
        },
        secrets: {},
        env: {},
      }),
    ).toEqual({ token: 'array-junk-token-1234', source: 'global-mcp', serverName: 'feishu' });
    expect(
      extractGlobalFeishuToken({
        servers: [{ name: 'feishu', headers: { 'X-Mcp-Token': 'top-array-token-1234' } }],
        secrets: {},
        env: {},
      }),
    ).toEqual({ token: 'top-array-token-1234', source: 'global-mcp', serverName: 'feishu' });
    expect(
      extractGlobalFeishuToken({
        servers: {
          'feishu-project': { headers: { 'X-Mcp-Token': 'flat-extra-token-1234' } },
          note: 'x',
          list: [1],
        },
        secrets: {},
        env: {},
      }),
    ).toEqual({ token: 'flat-extra-token-1234', source: 'global-mcp', serverName: 'feishu-project' });
    expect(
      extractGlobalFeishuToken({
        servers: {
          servers: { feishu: null, 'feishu-project': { headers: { 'X-Mcp-Token': 'null-entry-token-1234' } } },
        },
        secrets: {},
        env: {},
      }),
    ).toEqual({ token: 'null-entry-token-1234', source: 'global-mcp', serverName: 'feishu-project' });

    // A non-token header / null header value falls through to cfg.token.
    expect(literal({ headers: { authorization: 'Bearer x' }, token: 'cfg-fallback-token-1234' }).token).toBe(
      'cfg-fallback-token-1234',
    );
    expect(literal({ headers: { 'X-Mcp-Token': null }, token: 'null-header-token-1234' }).token).toBe(
      'null-header-token-1234',
    );
    // Header arrays skip anonymous entries, accept name or key, and tolerate a null value.
    expect(
      literal({ headers: [{ name: 'X-Mcp-Token', value: null }], token: 'null-array-value-token-1234' }).token,
    ).toBe('null-array-value-token-1234');
    expect(
      literal({
        headers: [{}, { name: 'X-Mcp-Token' }, { key: 'X-Mcp-Token', value: 'array-key-token-1234' }],
      }).token,
    ).toBe('array-key-token-1234');
    // String headers without a token and env maps without a token key fall back to cfg.token.
    expect(literal({ headers: 'Authorization: Bearer x', token: 'string-fallback-token-1234' }).token).toBe(
      'string-fallback-token-1234',
    );
    expect(literal({ env: { OTHER: 'x' }, token: 'env-fallback-token-1234' }).token).toBe('env-fallback-token-1234');
    expect(literal({})).toBeNull();

    // Array server names: id-only and key-only entries still report a serverName.
    expect(
      extractGlobalFeishuToken({
        servers: { servers: [{ id: 'feishu-id', headers: { 'X-Mcp-Token': 'id-name-token-1234' } }] },
        secrets: {},
        env: {},
      }),
    ).toEqual({ token: 'id-name-token-1234', source: 'global-mcp', serverName: 'feishu-id' });
    expect(
      extractGlobalFeishuToken({
        servers: { servers: [{ key: 'feishu-key', headers: { 'X-Mcp-Token': 'key-name-token-1234' } }] },
        secrets: {},
        env: {},
      }),
    ).toEqual({ token: 'key-name-token-1234', source: 'global-mcp', serverName: 'feishu-key' });
  });
});

describe('Feishu OpenAPI MCP (lark-mcp) app credentials', () => {
  const larkServers = {
    version: 1,
    servers: {
      'feishu-project': {
        transport: 'streamable-http',
        url: 'https://project.feishu.cn/mcp_server/v1',
        headers: { 'X-Mcp-Token': '${secret:feishuMcpToken}' },
      },
      'lark-mcp': {
        transport: 'stdio',
        command: 'cmd.exe',
        args: ['/c', 'lark-mcp', 'mcp'],
        env: {
          APP_ID: '${secret:larkAppId}',
          APP_SECRET: '${secret:larkAppSecret}',
        },
      },
    },
  };
  const larkSecrets = {
    feishuMcpToken: 'global-token-abcd1234',
    larkAppId: 'cli_lark_app_1234',
    larkAppSecret: 'lark-app-secret-5678',
  };

  it('extracts App ID / App Secret from global lark-mcp env placeholders and does not reuse Feishu Project token', () => {
    expect(extractGlobalLarkApp({ servers: larkServers, secrets: larkSecrets, env: {} })).toEqual({
      appId: 'cli_lark_app_1234',
      appSecret: 'lark-app-secret-5678',
      source: 'global-mcp',
      serverName: 'lark-mcp',
    });
    expect(extractGlobalLarkApp({ servers: { servers: {} }, secrets: larkSecrets, env: {} })).toEqual({
      appId: 'cli_lark_app_1234',
      appSecret: 'lark-app-secret-5678',
      source: 'secrets',
      serverName: null,
    });
    expect(
      extractGlobalLarkApp({
        servers: {
          servers: {
            lark: {
              command: 'npx',
              args: ['-y', '@larksuiteoapi/lark-mcp', 'mcp', '-a', 'cli_args_app_1111', '-s', 'args-secret-2222'],
            },
          },
        },
        secrets: {},
        env: {},
      }),
    ).toEqual({
      appId: 'cli_args_app_1111',
      appSecret: 'args-secret-2222',
      source: 'global-mcp',
      serverName: 'lark',
    });
    expect(extractGlobalLarkApp({ servers: { servers: {} }, secrets: {}, env: {} })).toBeNull();
  });

  it('importGlobalFeishuDoc stores app credentials as one DSH value and returns only App ID tail', async () => {
    const dir = await makeTempDir();
    const serversFile = path.join(dir, 'servers.json');
    const secretsFile = path.join(dir, 'secrets.json');
    await fs.writeFile(serversFile, JSON.stringify(larkServers), 'utf8');
    await fs.writeFile(secretsFile, JSON.stringify(larkSecrets), 'utf8');
    const dsh = new FakeDshCredentials();
    const store = new CredentialStore({
      dataDir: dir,
      credentials: dsh,
      config: { dataDir: dir, globalMcpServersFile: serversFile, globalSecretsFile: secretsFile },
      env: {},
    });

    const result = await store.importGlobalFeishuDoc();
    expect(result).toMatchObject({ ok: true, tail: '1234', appId: 'cli_lark_app_1234' });
    expect(result.message).toContain('lark-mcp');
    expect(dsh.map.get(DSH_KEY_BY_KIND.feishuDoc)).toEqual({
      kind: 'api-key',
      key: JSON.stringify({ type: 'app', appId: 'cli_lark_app_1234', appSecret: 'lark-app-secret-5678' }),
    });
    expect(JSON.stringify(result)).not.toContain('lark-app-secret-5678');

    const none = new CredentialStore({
      dataDir: await makeTempDir(),
      config: {
        dataDir: dir,
        globalMcpServersFile: path.join(dir, 'none.json'),
        globalSecretsFile: path.join(dir, 'none2.json'),
      },
      env: {},
    });
    expect(await none.importGlobalFeishuDoc()).toMatchObject({ ok: false, tail: null });

    const placeholderDir = await makeTempDir();
    const placeholderServersFile = path.join(placeholderDir, 'servers.json');
    const placeholderSecretsFile = path.join(placeholderDir, 'secrets.json');
    await fs.writeFile(placeholderServersFile, JSON.stringify(larkServers), 'utf8');
    await fs.writeFile(
      placeholderSecretsFile,
      JSON.stringify({ larkAppId: 'REPLACE_WITH_LARK_APP_ID', larkAppSecret: 'REPLACE_WITH_LARK_APP_SECRET' }),
      'utf8',
    );
    const placeholderStore = new CredentialStore({
      dataDir: await makeTempDir(),
      config: {
        dataDir: placeholderDir,
        globalMcpServersFile: placeholderServersFile,
        globalSecretsFile: placeholderSecretsFile,
      },
      env: {},
    });
    const placeholderResult = await placeholderStore.importGlobalFeishuDoc();
    expect(placeholderResult.ok).toBe(false);
    expect(placeholderResult.message).toContain('占位符');
  });
});
