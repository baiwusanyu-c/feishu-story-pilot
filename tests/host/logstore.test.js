import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  LOG_SCHEMA_VERSION,
  STAGE_KEYS,
  LogValidationError,
  logDirName,
  normalizeTaskNumber,
  redactSecrets,
  validateLogDoc,
  PilotLogStore,
} from '../../src/host/logstore.js';

let projectDir;

beforeEach(async () => {
  projectDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fsp-logstore-'));
});

afterEach(async () => {
  await fs.rm(projectDir, { recursive: true, force: true });
});

function makeDoc(overrides = {}) {
  return {
    schemaVersion: 1,
    storyId: '712374811',
    iterationId: 'iter-1',
    stageKey: 'clarify',
    round: 1,
    status: 'running',
    startedAt: '2026-12-29T00:00:00.000Z',
    finishedAt: null,
    skillRefs: [{ skillId: 'story-clarify', version: '1.3.0', source: 'builtin', sha256: 'abc' }],
    evidence: ['npm test'],
    error: null,
    ...overrides,
  };
}

const DIR = '2026-12-29_id_712374811';

describe('log constants and naming', () => {
  it('exposes schema version and stage keys', () => {
    expect(LOG_SCHEMA_VERSION).toBe(1);
    expect(STAGE_KEYS).toEqual([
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
    expect(Object.isFrozen(STAGE_KEYS)).toBe(true);
  });

  it('builds date + work item directory names and revision suffix', () => {
    expect(logDirName({ date: '2026-12-29', workItemId: '712374811' })).toBe('2026-12-29_id_712374811');
    expect(logDirName({ date: '2026-12-29', workItemId: '712374811', revision: 1 })).toBe('2026-12-29_id_712374811');
    expect(logDirName({ date: '2026-12-29', workItemId: '712374811', revision: 2 })).toBe('2026-12-29_id_712374811_r2');
    expect(logDirName({ date: '2026-12-29', workItemId: '712374811', revision: '3' })).toBe(
      '2026-12-29_id_712374811_r3',
    );
    expect(logDirName({ date: '2026-12-29', workItemId: '712374811', revision: 0 })).toBe('2026-12-29_id_712374811');
    expect(logDirName({ date: '2026-12-29', workItemId: '712374811', revision: -2 })).toBe('2026-12-29_id_712374811');
    expect(logDirName({ date: '2026-12-29', workItemId: '712374811', revision: 'nope' })).toBe(
      '2026-12-29_id_712374811',
    );
    expect(logDirName({ date: '2026-12-29', workItemId: 'abc/../def' })).toBe('2026-12-29_id_abc_def');
    expect(logDirName({ date: '2026-12-29', workItemId: 'a b' })).toBe('2026-12-29_id_a_b');
    expect(logDirName({ date: '2026-12-29', workItemId: '' })).toBe('2026-12-29_id_unknown');
    expect(logDirName({ date: '2026-12-29' })).toBe('2026-12-29_id_unknown');
  });

  it('normalizes date inputs', () => {
    expect(logDirName({ date: '2026-12-29T10:20:30.000Z', workItemId: '1' })).toBe('2026-12-29_id_1');
    expect(logDirName({ date: new Date('2026-12-29T10:20:30.000Z'), workItemId: '1' })).toBe('2026-12-29_id_1');
    expect(logDirName({ date: '2026-12-29', workItemId: '1' })).toBe('2026-12-29_id_1');
    // missing date falls back to today
    expect(logDirName({ workItemId: '1' })).toMatch(/^\d{4}-\d{2}-\d{2}_id_1$/);
    expect(logDirName()).toMatch(/^\d{4}-\d{2}-\d{2}_id_unknown$/);
    expect(() => logDirName({ date: 'not-a-date', workItemId: '1' })).toThrowError(
      expect.objectContaining({ name: 'StoryPilotError', code: 'invalid_log_date' }),
    );
    expect(() => logDirName({ date: 42, workItemId: '1' })).toThrowError(
      expect.objectContaining({ code: 'invalid_log_date' }),
    );
    expect(() => logDirName({ date: new Date('nope'), workItemId: '1' })).toThrowError(
      expect.objectContaining({ code: 'invalid_log_date' }),
    );
  });

  it('normalizes task numbers and ids to task-<nn> tokens', () => {
    expect(normalizeTaskNumber('T-02')).toBe('02');
    expect(normalizeTaskNumber('t-2')).toBe('02');
    expect(normalizeTaskNumber('T2')).toBe('02');
    expect(normalizeTaskNumber('task-02')).toBe('02');
    expect(normalizeTaskNumber('T-100')).toBe('100');
    expect(normalizeTaskNumber(2)).toBe('02');
    expect(normalizeTaskNumber('2')).toBe('02');
    expect(normalizeTaskNumber('abc')).toBe('abc');
    expect(normalizeTaskNumber('T-abc')).toBe('abc');
    expect(normalizeTaskNumber('T-../evil')).toBe('evil');
    expect(() => normalizeTaskNumber('')).toThrowError(expect.objectContaining({ code: 'invalid_task_id' }));
    expect(() => normalizeTaskNumber(null)).toThrowError(expect.objectContaining({ code: 'invalid_task_id' }));
    expect(() => normalizeTaskNumber('T-')).toThrowError(expect.objectContaining({ code: 'invalid_task_id' }));
    expect(() => normalizeTaskNumber('..')).toThrowError(expect.objectContaining({ code: 'invalid_task_id' }));
  });
});

describe('redactSecrets', () => {
  it('replaces secret-like keys recursively and redacts Bearer strings', () => {
    const input = {
      authorization: 'Bearer abcdef123456',
      cookie: 'session=1',
      token: 't',
      secret: 's',
      password: 'p',
      apiKey: 'k1',
      api_key: 'k2',
      API_KEY: 'k3',
      name: '保留',
      count: 3,
      enabled: true,
      nothing: null,
      nested: {
        accessToken: 'at',
        list: [{ password: 'p' }, { safe: 'v' }, 'Bearer abcdef123456'],
      },
      header: 'Bearer abcdef123456',
      mixed: 'prefix Bearer abcdef123456 suffix',
      other: 'plain text',
    };
    const redacted = redactSecrets(input);
    expect(redacted.authorization).toBe('***');
    expect(redacted.cookie).toBe('***');
    expect(redacted.token).toBe('***');
    expect(redacted.secret).toBe('***');
    expect(redacted.password).toBe('***');
    expect(redacted.apiKey).toBe('***');
    expect(redacted.api_key).toBe('***');
    expect(redacted.API_KEY).toBe('***');
    expect(redacted.name).toBe('保留');
    expect(redacted.count).toBe(3);
    expect(redacted.enabled).toBe(true);
    expect(redacted.nothing).toBeNull();
    expect(redacted.nested.accessToken).toBe('***');
    expect(redacted.nested.list[0]).toEqual({ password: '***' });
    expect(redacted.nested.list[1]).toEqual({ safe: 'v' });
    expect(redacted.nested.list[2]).toBe('Bearer ***');
    expect(redacted.header).toBe('Bearer ***');
    expect(redacted.mixed).toBe('prefix Bearer *** suffix');
    expect(redacted.other).toBe('plain text');
    // original is untouched
    expect(input.token).toBe('t');
  });

  it('redacts extra secrets in string values (length >= 6 only)', () => {
    const result = redactSecrets({ note: 'token is supersecret and also topsecret', list: ['supersecret'] }, [
      'supersecret',
      'topsecret',
      'short',
      '',
      null,
      123,
    ]);
    expect(result.note).toBe('token is *** and also ***');
    expect(result.list).toEqual(['***']);
    // short extra secrets are ignored
    expect(redactSecrets({ note: 'short' }, ['short']).note).toBe('short');
    // non-array extraSecrets is ignored
    expect(redactSecrets({ note: 'supersecret' }, 'supersecret').note).toBe('supersecret');
  });

  it('passes through primitives, converts Dates and guards cycles', () => {
    expect(redactSecrets(null)).toBeNull();
    expect(redactSecrets(undefined)).toBeUndefined();
    expect(redactSecrets(42)).toBe(42);
    expect(redactSecrets(true)).toBe(true);
    expect(redactSecrets('Bearer abcdef123456')).toBe('Bearer ***');
    expect(redactSecrets(new Date('2026-12-29T00:00:00.000Z'))).toBe('2026-12-29T00:00:00.000Z');
    const cyclic = { name: 'x' };
    cyclic.self = cyclic;
    expect(redactSecrets(cyclic)).toEqual({ name: 'x', self: '[Circular]' });
  });

  it('never throws (returns a safe marker when walking fails)', () => {
    const hostile = {
      get boom() {
        throw new Error('getter exploded');
      },
    };
    expect(redactSecrets(hostile)).toBe('[REDACTED]');
    const nested = {
      outer: {
        get inner() {
          throw new Error('nested getter');
        },
      },
    };
    expect(redactSecrets(nested)).toBe('[REDACTED]');
  });
});

describe('validateLogDoc', () => {
  it('accepts a complete doc and allows extra fields', () => {
    expect(validateLogDoc(makeDoc())).toEqual({ ok: true, errors: [] });
    expect(validateLogDoc(makeDoc({ finishedAt: '2026-12-29T01:00:00.000Z', extra: { any: 1 }, bugId: 'x' }))).toEqual({
      ok: true,
      errors: [],
    });
  });

  it('accepts task-scoped docs without stageKey and numeric ids', () => {
    const doc = makeDoc({ stageKey: undefined, taskId: 'T-01', round: 0 });
    expect(validateLogDoc(doc).ok).toBe(true);
    expect(validateLogDoc(makeDoc({ stageKey: undefined, taskId: 2 })).ok).toBe(true);
    expect(validateLogDoc(makeDoc({ stageKey: undefined, taskId: 'T-01', storyId: 123, iterationId: 456 })).ok).toBe(
      true,
    );
    expect(validateLogDoc(makeDoc({ taskId: 'T-01' })).ok).toBe(true);
  });

  it('rejects non-object documents with LogValidationError', () => {
    for (const value of [null, undefined, [], 'x', 42]) {
      let caught;
      try {
        validateLogDoc(value);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(LogValidationError);
      expect(caught.name).toBe('LogValidationError');
      expect(caught.code).toBe('invalid_log');
      expect(caught.errors).toEqual(['日志文档必须是 JSON 对象']);
      expect(caught.message).toContain('日志文档必须是 JSON 对象');
    }
  });

  it('reports every missing required field', () => {
    let caught;
    try {
      validateLogDoc({});
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(LogValidationError);
    const joined = caught.errors.join('\n');
    expect(joined).toContain('schemaVersion');
    expect(joined).toContain('storyId');
    expect(joined).toContain('iterationId');
    expect(joined).toContain('stageKey 或 taskId');
    expect(joined).toContain('round');
    expect(joined).toContain('status');
    expect(joined).toContain('startedAt');
    expect(joined).toContain('finishedAt');
    expect(joined).toContain('skillRefs');
    expect(joined).toContain('evidence');
    expect(joined).toContain('error');
    expect(caught.errors.length).toBeGreaterThanOrEqual(10);
  });

  it('validates individual field types and values', () => {
    const badSchema = [];
    for (const schemaVersion of [0, -1, '1', null, NaN]) {
      badSchema.push(validateErrors(makeDoc({ schemaVersion })));
    }
    expect(badSchema.every((errors) => errors.some((msg) => msg.includes('schemaVersion')))).toBe(true);

    expect(validateErrors(makeDoc({ storyId: '' }))).toContain('storyId 缺失');
    expect(validateErrors(makeDoc({ storyId: null }))).toContain('storyId 缺失');
    expect(validateErrors(makeDoc({ iterationId: '  ' }))).toContain('iterationId 缺失');
    expect(validateErrors(makeDoc({ iterationId: NaN }))).toContain('iterationId 缺失');

    expect(validateErrors(makeDoc({ stageKey: 'unknown-stage' })).some((msg) => msg.includes('stageKey 非法'))).toBe(
      true,
    );
    expect(validateErrors(makeDoc({ stageKey: 'clarify', taskId: '' }))).toEqual([]);
    const noStageOrTask = validateErrors(makeDoc({ stageKey: null, taskId: '  ' }));
    expect(noStageOrTask).toContain('必须提供 stageKey 或 taskId');

    for (const round of [-1, 1.5, '1', null, undefined]) {
      expect(validateErrors(makeDoc({ round })).some((msg) => msg.includes('round'))).toBe(true);
    }
    expect(validateErrors(makeDoc({ status: '' }))).toContain('status 缺失');
    expect(validateErrors(makeDoc({ status: 123 }))).toContain('status 缺失');
    expect(validateErrors(makeDoc({ startedAt: '' }))).toContain('startedAt 缺失');
    expect(validateErrors(makeDoc({ startedAt: 123 }))).toContain('startedAt 缺失');
  });

  it('requires finishedAt to be present and null or a string', () => {
    const missing = makeDoc();
    delete missing.finishedAt;
    expect(validateErrors(missing).some((msg) => msg.includes('finishedAt 缺失'))).toBe(true);
    expect(validateErrors(makeDoc({ finishedAt: undefined }))).toContain('finishedAt 必须是 ISO 字符串或 null');
    expect(validateErrors(makeDoc({ finishedAt: '' }))).toContain('finishedAt 必须是 ISO 字符串或 null');
    expect(validateErrors(makeDoc({ finishedAt: 123 }))).toContain('finishedAt 必须是 ISO 字符串或 null');
    expect(validateErrors(makeDoc({ finishedAt: null }))).toEqual([]);
    expect(validateErrors(makeDoc({ finishedAt: '2026-12-29T01:00:00.000Z' }))).toEqual([]);
  });

  it('validates skillRefs shape', () => {
    expect(validateErrors(makeDoc({ skillRefs: 'nope' }))).toContain('skillRefs 必须是数组');
    const nonObject = validateErrors(makeDoc({ skillRefs: ['x'] }));
    expect(nonObject).toContain('skillRefs[0] 必须是对象');
    const missing = validateErrors(makeDoc({ skillRefs: [{}] }));
    for (const key of ['skillId', 'version', 'source', 'sha256']) {
      expect(missing).toContain(`skillRefs[0].${key} 缺失`);
    }
    expect(
      validateErrors(makeDoc({ skillRefs: [{ skillId: 'a', version: '1', source: 'builtin', sha256: 'x' }] })),
    ).toEqual([]);
    expect(validateErrors(makeDoc({ skillRefs: [] }))).toEqual([]);
  });

  it('validates evidence and error', () => {
    expect(validateErrors(makeDoc({ evidence: 'x' }))).toContain('evidence 必须是数组');
    expect(validateErrors(makeDoc({ evidence: null }))).toContain('evidence 必须是数组');
    expect(validateErrors(makeDoc({ error: undefined }))).toContain('error 必须是字符串或 null');
    expect(validateErrors(makeDoc({ error: 42 }))).toContain('error 必须是字符串或 null');
    expect(validateErrors(makeDoc({ error: 'boom' }))).toEqual([]);
    expect(validateErrors(makeDoc({ error: null }))).toEqual([]);
  });

  it('throws with a readable combined message', () => {
    expect(() => validateLogDoc(makeDoc({ status: '', round: -1 }))).toThrowError(/日志文档校验失败/);
    expect(() => validateLogDoc(makeDoc({ status: '', round: -1 }))).toThrowError(LogValidationError);
  });
});

function validateErrors(doc) {
  try {
    validateLogDoc(doc);
    return [];
  } catch (error) {
    expect(error).toBeInstanceOf(LogValidationError);
    return error.errors;
  }
}

describe('PilotLogStore', () => {
  let store;

  beforeEach(() => {
    store = new PilotLogStore({ pilotLogDir: '.pilot-log', now: () => new Date('2026-12-29T00:00:00.000Z') });
  });

  it('normalizes the configured log directory', () => {
    expect(store.pilotLogDir).toBe('.pilot-log');
    expect(new PilotLogStore({ pilotLogDir: '.pilot-log/' }).pilotLogDir).toBe('.pilot-log');
    expect(new PilotLogStore({ pilotLogDir: 'my-logs' }).pilotLogDir).toBe('my-logs');
    expect(new PilotLogStore({ pilotLogDir: '../escape' }).pilotLogDir).toBe('.pilot-log');
    expect(new PilotLogStore({ pilotLogDir: 'a/b' }).pilotLogDir).toBe('.pilot-log');
    expect(new PilotLogStore({ pilotLogDir: '' }).pilotLogDir).toBe('.pilot-log');
    expect(new PilotLogStore({ pilotLogDir: 42 }).pilotLogDir).toBe('.pilot-log');
    expect(new PilotLogStore().pilotLogDir).toBe('.pilot-log');
    expect(store.logRoot(projectDir)).toBe(path.resolve(projectDir, '.pilot-log'));
  });

  it('appends the log dir to .gitignore once and creates the file when absent', async () => {
    const ignorePath = path.join(projectDir, '.gitignore');
    const first = await store.ensureGitignore(projectDir);
    expect(first).toEqual({ changed: true, reason: 'appended' });
    expect(await fs.readFile(ignorePath, 'utf8')).toBe('.pilot-log/\n');

    const second = await store.ensureGitignore(projectDir);
    expect(second).toEqual({ changed: false, reason: 'already-ignored' });
    expect(await fs.readFile(ignorePath, 'utf8')).toBe('.pilot-log/\n');
  });

  it('preserves existing .gitignore content and newline style', async () => {
    const ignorePath = path.join(projectDir, '.gitignore');
    await fs.writeFile(ignorePath, 'node_modules/', 'utf8');
    expect(await store.ensureGitignore(projectDir)).toEqual({ changed: true, reason: 'appended' });
    expect(await fs.readFile(ignorePath, 'utf8')).toBe('node_modules/\n.pilot-log/\n');

    await fs.writeFile(ignorePath, 'node_modules/\n', 'utf8');
    const store2 = new PilotLogStore({ pilotLogDir: 'logs' });
    expect(await store2.ensureGitignore(projectDir)).toEqual({ changed: true, reason: 'appended' });
    expect(await fs.readFile(ignorePath, 'utf8')).toBe('node_modules/\nlogs/\n');
  });

  it('detects already-ignored variants without duplicating', async () => {
    for (const existing of ['.pilot-log', '.pilot-log/', '/.pilot-log/', './.pilot-log/', '.pilot-log\r\n']) {
      const ignorePath = path.join(projectDir, '.gitignore');
      await fs.writeFile(ignorePath, existing, 'utf8');
      expect(await store.ensureGitignore(projectDir)).toEqual({ changed: false, reason: 'already-ignored' });
      expect(await fs.readFile(ignorePath, 'utf8')).toBe(existing);
    }
    // an empty file is treated as absent content and filled in
    const ignorePath = path.join(projectDir, '.gitignore');
    await fs.writeFile(ignorePath, '', 'utf8');
    expect(await store.ensureGitignore(projectDir)).toEqual({ changed: true, reason: 'appended' });
    expect(await fs.readFile(ignorePath, 'utf8')).toBe('.pilot-log/\n');
  });

  it('rejects empty project paths for gitignore and writes', async () => {
    await expect(store.ensureGitignore('')).rejects.toMatchObject({ code: 'invalid_path' });
    await expect(store.writeIteration('', DIR, makeDoc())).rejects.toMatchObject({ code: 'invalid_path' });
    await expect(store.writeIteration(null, DIR, makeDoc())).rejects.toMatchObject({ code: 'invalid_path' });
  });

  it('writes iteration.json atomically with schemaVersion and redaction', async () => {
    const result = await store.writeIteration(projectDir, DIR, {
      storyId: '712374811',
      iterationId: 'iter-1',
      stageKey: 'clarify',
      round: 1,
      status: 'running',
      startedAt: '2026-12-29T00:00:00.000Z',
      finishedAt: null,
      skillRefs: [],
      evidence: [],
      error: null,
      auth: { token: 'super-secret-token', note: 'Bearer abcdef123456' },
    });
    const abs = path.join(projectDir, '.pilot-log', DIR, 'iteration.json');
    expect(result.absPath).toBe(abs);
    expect(result.path).toBe(`.pilot-log/${DIR}/iteration.json`);
    const written = JSON.parse(await fs.readFile(abs, 'utf8'));
    expect(written.schemaVersion).toBe(1);
    expect(written.auth).toEqual({ token: '***', note: 'Bearer ***' });
    expect(written.iterationId).toBe('iter-1');
  });

  it('writes stage rounds under stages/<stageKey>/round-<nn>.json', async () => {
    const first = await store.writeStageRound(projectDir, DIR, 'clarify', 1, makeDoc());
    expect(first.path).toBe(`.pilot-log/${DIR}/stages/clarify/round-01.json`);
    expect(JSON.parse(await fs.readFile(first.absPath, 'utf8')).stageKey).toBe('clarify');
    const tenth = await store.writeStageRound(
      projectDir,
      DIR,
      'self-check',
      10,
      makeDoc({ stageKey: 'self-check', round: 10 }),
    );
    expect(tenth.path).toBe(`.pilot-log/${DIR}/stages/self-check/round-10.json`);
    expect(await fs.readFile(tenth.absPath, 'utf8')).toContain('"round": 10');
  });

  it('rejects invalid stage keys and rounds', async () => {
    await expect(store.writeStageRound(projectDir, DIR, 'unknown', 1, makeDoc())).rejects.toMatchObject({
      code: 'invalid_stage_key',
    });
    for (const round of [0, -1, 1.5, 'x', '', null]) {
      await expect(store.writeStageRound(projectDir, DIR, 'clarify', round, makeDoc())).rejects.toMatchObject({
        code: 'invalid_round',
      });
    }
    // numeric string rounds are accepted
    const result = await store.writeStageRound(projectDir, DIR, 'clarify', '2', makeDoc({ round: 2 }));
    expect(result.path).toContain('round-02.json');
  });

  it('writes task rounds under tasks/task-<nn>/round-<nn>.json and normalizes task ids', async () => {
    const fromLabel = await store.writeTaskRound(
      projectDir,
      DIR,
      'T-02',
      1,
      makeDoc({ stageKey: undefined, taskId: 'T-02' }),
    );
    expect(fromLabel.path).toBe(`.pilot-log/${DIR}/tasks/task-02/round-01.json`);
    const fromNumber = await store.writeTaskRound(
      projectDir,
      DIR,
      3,
      4,
      makeDoc({ stageKey: undefined, taskId: 'T-03' }),
    );
    expect(fromNumber.path).toBe(`.pilot-log/${DIR}/tasks/task-03/round-04.json`);
    const fromTaskLabel = await store.writeTaskRound(
      projectDir,
      DIR,
      'task-12',
      12,
      makeDoc({ stageKey: undefined, taskId: 'T-12' }),
    );
    expect(fromTaskLabel.path).toBe(`.pilot-log/${DIR}/tasks/task-12/round-12.json`);
    expect(JSON.parse(await fs.readFile(fromLabel.absPath, 'utf8')).taskId).toBe('T-02');
    await expect(store.writeTaskRound(projectDir, DIR, '', 1, makeDoc())).rejects.toMatchObject({
      code: 'invalid_task_id',
    });
    await expect(store.writeTaskRound(projectDir, DIR, 'T-01', 0, makeDoc())).rejects.toMatchObject({
      code: 'invalid_round',
    });
  });

  it('writes artifacts index, external and notifications documents', async () => {
    const artifacts = await store.writeArtifactsIndex(projectDir, DIR, {
      artifacts: [{ path: 'docs/a.md', kind: 'design' }],
    });
    expect(artifacts.path).toBe(`.pilot-log/${DIR}/artifacts/index.json`);
    expect(JSON.parse(await fs.readFile(artifacts.absPath, 'utf8'))).toMatchObject({
      schemaVersion: 1,
      artifacts: [{ path: 'docs/a.md', kind: 'design' }],
    });

    const external = await store.writeExternal(projectDir, DIR, {
      schemaVersion: 2,
      doc: { url: 'https://example.test/doc', token: 'tok-123456' },
    });
    expect(external.path).toBe(`.pilot-log/${DIR}/external.json`);
    const externalDoc = JSON.parse(await fs.readFile(external.absPath, 'utf8'));
    expect(externalDoc.schemaVersion).toBe(2);
    expect(externalDoc.doc).toEqual({ url: 'https://example.test/doc', token: '***' });

    const notifications = await store.writeNotifications(projectDir, DIR, [
      { id: 'n1', title: 'done', token: 'secret-token' },
      { id: 'n2', title: 'waiting' },
    ]);
    expect(notifications.path).toBe(`.pilot-log/${DIR}/notifications.json`);
    const notificationDoc = JSON.parse(await fs.readFile(notifications.absPath, 'utf8'));
    expect(notificationDoc.schemaVersion).toBe(1);
    expect(notificationDoc.notifications).toHaveLength(2);
    expect(notificationDoc.notifications[0].token).toBe('***');
  });

  it('handles notification object/null payloads and non-object docs', async () => {
    const objectPayload = await store.writeNotifications(projectDir, 'd-obj', { custom: 'yes' });
    expect(JSON.parse(await fs.readFile(objectPayload.absPath, 'utf8'))).toEqual({
      schemaVersion: 1,
      custom: 'yes',
    });
    const nullPayload = await store.writeNotifications(projectDir, 'd-null', null);
    expect(JSON.parse(await fs.readFile(nullPayload.absPath, 'utf8'))).toEqual({ schemaVersion: 1, records: null });
    const stringDoc = await store.writeExternal(projectDir, 'd-str', 'raw-value');
    expect(JSON.parse(await fs.readFile(stringDoc.absPath, 'utf8'))).toEqual({
      schemaVersion: 1,
      value: 'raw-value',
    });
    const arrayDoc = await store.writeExternal(projectDir, 'd-arr', ['a']);
    expect(JSON.parse(await fs.readFile(arrayDoc.absPath, 'utf8'))).toEqual({
      schemaVersion: 1,
      value: ['a'],
    });
    const nullDoc = await store.writeExternal(projectDir, 'd-nulldoc', null);
    expect(JSON.parse(await fs.readFile(nullDoc.absPath, 'utf8'))).toEqual({ schemaVersion: 1, value: null });
  });

  it('supports a custom log directory', async () => {
    const custom = new PilotLogStore({ pilotLogDir: 'pilot-logs' });
    const result = await custom.writeIteration(projectDir, DIR, makeDoc());
    expect(result.path).toBe(`pilot-logs/${DIR}/iteration.json`);
    expect(await fs.readFile(path.join(projectDir, 'pilot-logs', DIR, 'iteration.json'), 'utf8')).toContain(
      '"iterationId": "iter-1"',
    );
  });

  it('rejects path traversal and absolute paths in dirName and relPath', async () => {
    const badPaths = ['../outside.json', 'a/../b.json', '/etc/passwd', 'C:/Windows/x.json', '..\\evil.json', '', '   '];
    for (const bad of badPaths) {
      await expect(store.writeIteration(projectDir, DIR, makeDoc())).resolves.toBeTruthy();
      await expect(store.read(projectDir, DIR, bad)).rejects.toMatchObject({ code: 'invalid_path' });
    }
    for (const badDir of ['..', '../other', '/abs', 'C:\\abs', '', 'a/../b']) {
      await expect(store.writeIteration(projectDir, badDir, makeDoc())).rejects.toMatchObject({ code: 'invalid_path' });
      await expect(store.read(projectDir, badDir, 'iteration.json')).rejects.toMatchObject({ code: 'invalid_path' });
    }
  });

  it('reads JSON files with redaction and pretty formatting', async () => {
    await store.writeIteration(projectDir, DIR, makeDoc());
    const read = await store.read(projectDir, DIR);
    expect(read.exists).toBe(true);
    expect(read.format).toBe('json');
    expect(read.path).toBe(`.pilot-log/${DIR}/iteration.json`);
    expect(read.content).toContain('\n  "storyId": "712374811"');
    expect(JSON.parse(read.content).iterationId).toBe('iter-1');

    // A raw file written outside the store still gets redacted on read.
    const rawPath = path.join(projectDir, '.pilot-log', DIR, 'raw.json');
    await fs.writeFile(
      rawPath,
      JSON.stringify({ token: 'abc', nested: { apiKey: 'k' }, header: 'Bearer abcdef123456' }),
      'utf8',
    );
    const rawRead = await store.read(projectDir, DIR, 'raw.json');
    expect(JSON.parse(rawRead.content)).toEqual({
      token: '***',
      nested: { apiKey: '***' },
      header: 'Bearer ***',
    });

    // Corrupt JSON is returned as redacted text and still reported as json format.
    const corruptPath = path.join(projectDir, '.pilot-log', DIR, 'corrupt.json');
    await fs.writeFile(corruptPath, 'not json Bearer abcdef123456', 'utf8');
    const corruptRead = await store.read(projectDir, DIR, 'corrupt.json');
    expect(corruptRead).toMatchObject({ format: 'json', exists: true });
    expect(corruptRead.content).toBe('not json Bearer ***');
  });

  it('reads text files, raw fallback log files, nested files and missing files', async () => {
    await fs.mkdir(path.join(projectDir, '.pilot-log', DIR), { recursive: true });
    await fs.writeFile(path.join(projectDir, '.pilot-log', DIR, 'notes.txt'), 'hello Bearer abcdef123456', 'utf8');
    const text = await store.read(projectDir, DIR, 'notes.txt');
    expect(text).toEqual({
      path: `.pilot-log/${DIR}/notes.txt`,
      content: 'hello Bearer ***',
      format: 'text',
      exists: true,
    });

    const missing = await store.read(projectDir, DIR, 'missing.json');
    expect(missing).toEqual({
      path: `.pilot-log/${DIR}/missing.json`,
      content: '',
      format: 'json',
      exists: false,
    });
    const missingText = await store.read(projectDir, DIR, 'missing.txt');
    expect(missingText).toMatchObject({ format: 'text', exists: false, content: '' });

    // reading a directory behaves like a missing file
    await fs.mkdir(path.join(projectDir, '.pilot-log', DIR, 'folder.json'), { recursive: true });
    expect(await store.read(projectDir, DIR, 'folder.json')).toMatchObject({ exists: false, content: '' });

    await store.writeStageRound(projectDir, DIR, 'design', 2, makeDoc({ stageKey: 'design', round: 2 }));
    const nested = await store.read(projectDir, DIR, 'stages/design/round-02.json');
    expect(nested.exists).toBe(true);
    expect(JSON.parse(nested.content).round).toBe(2);

    const iteration = await store.readIteration(projectDir, DIR);
    expect(iteration.exists).toBe(false);
    await store.writeIteration(projectDir, DIR, makeDoc());
    expect((await store.readIteration(projectDir, DIR)).exists).toBe(true);
  });

  it('lists stage rounds in stage order and filters by stage', async () => {
    expect(await store.listStageRounds(projectDir, DIR)).toEqual([]);
    await store.writeStageRound(projectDir, DIR, 'clarify', 2, makeDoc({ round: 2 }));
    await store.writeStageRound(projectDir, DIR, 'clarify', 1, makeDoc({ round: 1 }));
    await store.writeStageRound(projectDir, DIR, 'design', 1, makeDoc({ stageKey: 'design', round: 1 }));
    // stray file in the stage dir is ignored
    await fs.writeFile(path.join(projectDir, '.pilot-log', DIR, 'stages', 'clarify', 'notes.txt'), 'x', 'utf8');

    const all = await store.listStageRounds(projectDir, DIR);
    expect(all).toEqual([
      {
        stageKey: 'clarify',
        round: 1,
        path: `.pilot-log/${DIR}/stages/clarify/round-01.json`,
      },
      {
        stageKey: 'clarify',
        round: 2,
        path: `.pilot-log/${DIR}/stages/clarify/round-02.json`,
      },
      {
        stageKey: 'design',
        round: 1,
        path: `.pilot-log/${DIR}/stages/design/round-01.json`,
      },
    ]);
    expect(await store.listStageRounds(projectDir, DIR, 'clarify')).toHaveLength(2);
    expect(await store.listStageRounds(projectDir, DIR, 'api')).toEqual([]);
    await expect(store.listStageRounds(projectDir, DIR, 'nope')).rejects.toMatchObject({
      code: 'invalid_stage_key',
    });
    await expect(store.listStageRounds(projectDir, '../escape')).rejects.toMatchObject({ code: 'invalid_path' });
  });

  it('does not silently accept invalid JSON writes when validation is called explicitly', async () => {
    // write methods do not enforce the full log schema for auxiliary docs
    const result = await store.writeArtifactsIndex(projectDir, DIR, { schemaVersion: 1, artifacts: [] });
    expect(JSON.parse(await fs.readFile(result.absPath, 'utf8')).artifacts).toEqual([]);
    expect(() => validateLogDoc({ schemaVersion: 1 })).toThrowError(LogValidationError);
  });
});
