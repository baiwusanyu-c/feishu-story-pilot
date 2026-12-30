import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { REGISTRY_SCHEMA_VERSION, Registry, createEmptyState, normalizeState } from '../../src/host/registry.js';
import { DEFAULT_CONFIG, isValidPilotLogDir, resolveConfig } from '../../src/host/config.js';
import { StoryPilotError, credentialTail, sanitizeMessage, errorMessage } from '../../src/host/errors.js';
import { makeTempDir } from './helpers.js';

describe('config resolution', () => {
  it('applies defaults and clamps invalid scalars', () => {
    const cfg = resolveConfig({
      dataDir: '  D:/tmp/fsp  ',
      concurrency: 99,
      selfCheckMaxRounds: 0,
      pilotLogDir: '../escape',
      tickIntervalMs: 5,
      watchHeartbeatMs: 'abc',
      retryDelayMs: 0,
      gitExecutable: '  git  ',
      agentCommands: { codex: { command: 'codex-cli', args: [] } },
    });
    expect(cfg.dataDir).toBe('D:/tmp/fsp');
    expect(cfg.concurrency).toBe(DEFAULT_CONFIG.concurrency);
    expect(cfg.selfCheckMaxRounds).toBe(DEFAULT_CONFIG.selfCheckMaxRounds);
    expect(cfg.pilotLogDir).toBe(DEFAULT_CONFIG.pilotLogDir);
    expect(cfg.tickIntervalMs).toBe(DEFAULT_CONFIG.tickIntervalMs);
    expect(cfg.watchHeartbeatMs).toBe(DEFAULT_CONFIG.watchHeartbeatMs);
    expect(cfg.retryDelayMs).toBe(0);
    expect(cfg.gitExecutable).toBe('git');
    expect(cfg.agentCommands.codex.command).toBe('codex-cli');
    expect(resolveConfig(null).dataDir).toBe(DEFAULT_CONFIG.dataDir);
    expect(resolveConfig({ concurrency: '4', selfCheckMaxRounds: '7' })).toMatchObject({
      concurrency: 4,
      selfCheckMaxRounds: 7,
    });
  });

  it('validates the pilot log directory name', () => {
    expect(isValidPilotLogDir('.pilot-log')).toBe(true);
    expect(isValidPilotLogDir('')).toBe(false);
    expect(isValidPilotLogDir('../x')).toBe(false);
    expect(isValidPilotLogDir('a/b')).toBe(false);
    expect(isValidPilotLogDir(42)).toBe(false);
  });
});

describe('errors helpers', () => {
  it('sanitizes tokens, bearer headers and stack lines', () => {
    expect(sanitizeMessage('x-mcp-token: abcdef123456')).not.toContain('abcdef123456');
    expect(sanitizeMessage('Authorization: Bearer abcdefghijklmnop')).toBe('Authorization: ***');
    expect(sanitizeMessage('failed with u-abcdefghijklmnop and more\nstack line')).not.toContain('u-abcdefghijklmnop');
    expect(sanitizeMessage('a', ['secret-value-123'])).toBe('a');
    expect(sanitizeMessage('token secret-value-123 end', ['secret-value-123'])).toBe('token *** end');
    expect(credentialTail('abcdef123456')).toBe('3456');
    expect(credentialTail('abc')).toBe('****');
    expect(credentialTail('')).toBeNull();
    const err = new StoryPilotError('code_x', 'message', { details: { a: 1 } });
    expect(err.code).toBe('code_x');
    expect(err.details).toEqual({ a: 1 });
    expect(errorMessage(err)).toBe('message');
    expect(errorMessage(new Error('plain'))).toBe('plain');
    expect(errorMessage('raw')).toBe('raw');
  });
});

describe('registry state', () => {
  it('creates an empty state with defaults', () => {
    const state = createEmptyState({ now: new Date('2026-12-29T00:00:00.000Z') });
    expect(state.schemaVersion).toBe(REGISTRY_SCHEMA_VERSION);
    expect(state.projects).toEqual([]);
    expect(state.iterations).toEqual([]);
    expect(state.notifications).toEqual([]);
    expect(state.settings).toMatchObject({
      globalSelfCheckPrompt: null,
      notificationsEnabled: true,
      selfCheckMaxRounds: 3,
    });
    expect(state.credentialMeta.feishuProject.status).toBe('unconfigured');
    expect(state.skillState).toEqual({});
  });

  it('normalizes partial / corrupt persisted state', () => {
    const fixedNow = new Date('2026-12-29T00:00:00.000Z');
    expect(normalizeState(null, { now: fixedNow })).toEqual(createEmptyState({ now: fixedNow }));
    expect(normalizeState('garbage').projects).toEqual([]);
    const state = normalizeState({
      rev: '5',
      projects: 'bad',
      iterations: null,
      notifications: { x: 1 },
      skillState: [],
      health: [],
      settings: {
        globalSelfCheckPrompt: '  my prompt  ',
        selfCheckMaxRounds: 99,
        notificationsEnabled: false,
        savedAt: 5,
      },
      credentialMeta: { feishuProject: { tail: 'abcd', status: 'connected' } },
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    expect(state.rev).toBe(5);
    expect(state.projects).toEqual([]);
    expect(state.iterations).toEqual([]);
    expect(state.notifications).toEqual([]);
    expect(state.skillState).toEqual({});
    expect(state.settings.globalSelfCheckPrompt).toBe('my prompt');
    expect(state.settings.selfCheckMaxRounds).toBe(DEFAULT_CONFIG.selfCheckMaxRounds);
    expect(state.settings.notificationsEnabled).toBe(false);
    expect(state.settings.savedAt).toBeNull();
    expect(state.credentialMeta.feishuProject).toMatchObject({ tail: 'abcd', status: 'connected' });
    expect(state.credentialMeta.github.status).toBe('unconfigured');
  });
});

describe('Registry persistence', () => {
  it('loads, mutates, bumps rev, persists and notifies listeners', async () => {
    const dataDir = await makeTempDir('fsp-registry-');
    const registry = new Registry({ dataDir, config: DEFAULT_CONFIG, now: () => new Date('2026-12-29T01:00:00.000Z') });
    await registry.load();
    expect(registry.loadedFromDisk).toBe(false);
    const seen = [];
    const off = registry.onChange((state) => seen.push(state.rev));
    off(); // remove then re-add to also cover unsubscribe
    registry.onChange((state) => seen.push(state.rev));
    registry.onChange('not a function');
    await registry.mutate((draft) => {
      draft.settings.notificationsEnabled = false;
    });
    expect(registry.rev).toBe(1);
    expect(seen).toEqual([1]);
    const persisted = JSON.parse(await fs.readFile(path.join(dataDir, 'data', 'registry.json'), 'utf8'));
    expect(persisted.settings.notificationsEnabled).toBe(false);
    expect(persisted.rev).toBe(1);
    registry.snapshotBuilder = (state) => ({ rev: state.rev });
    expect(registry.snapshot()).toEqual({ rev: 1 });
    // A fresh instance loads from disk.
    const second = new Registry({ dataDir, config: DEFAULT_CONFIG });
    await second.load();
    expect(second.loadedFromDisk).toBe(true);
    expect(second.state.settings.notificationsEnabled).toBe(false);
  });

  it('backs up a corrupt registry file and starts from an empty state', async () => {
    const dataDir = await makeTempDir('fsp-registry-corrupt-');
    const file = path.join(dataDir, 'data', 'registry.json');
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, '{not json', 'utf8');
    const warnings = [];
    const registry = new Registry({ dataDir, config: DEFAULT_CONFIG, logger: { warn: (msg) => warnings.push(msg) } });
    await registry.load();
    expect(registry.corruptBackup).toBeTruthy();
    expect(registry.state.projects).toEqual([]);
    expect(warnings.join(' ')).toContain('registry.json 损坏');
    const files = await fs.readdir(path.dirname(file));
    expect(files.some((name) => name.includes('.corrupt-'))).toBe(true);
  });

  it('reloads from disk before mutating when another instance wrote first', async () => {
    const dataDir = await makeTempDir('fsp-registry-stale-');
    const a = new Registry({ dataDir, config: DEFAULT_CONFIG });
    const b = new Registry({ dataDir, config: DEFAULT_CONFIG });
    await a.load();
    await b.load();
    await a.mutate((draft) => {
      draft.settings.globalSelfCheckPrompt = 'from A';
    });
    await b.mutate((draft) => {
      draft.settings.selfCheckMaxRounds = 6;
    });
    const final = JSON.parse(await fs.readFile(path.join(dataDir, 'data', 'registry.json'), 'utf8'));
    expect(final.settings.globalSelfCheckPrompt).toBe('from A');
    expect(final.settings.selfCheckMaxRounds).toBe(6);
  });

  it('tolerates a broken snapshot listener', async () => {
    const dataDir = await makeTempDir('fsp-registry-listener-');
    const warnings = [];
    const registry = new Registry({ dataDir, config: DEFAULT_CONFIG, logger: { warn: (msg) => warnings.push(msg) } });
    await registry.load();
    registry.onChange(() => {
      throw new Error('listener boom');
    });
    await registry.mutate((draft) => {
      draft.settings.savedAt = 'x';
    });
    expect(warnings.join(' ')).toContain('snapshot listener failed');
  });
});
