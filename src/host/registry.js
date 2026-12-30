/**
 * Registry — the plugin's persisted state: projects / iterations / notifications / settings /
 * credential metadata / skill override state.
 *
 * - JSON at `<dataDir>/data/registry.json`, written atomically (tmp + rename)
 * - all mutations serialized through a queue; each bumps `rev` and notifies watchers
 * - corrupt files are moved aside (`.corrupt-<timestamp>.json`) and an empty state is used
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { readJsonSafe, writeJsonAtomic } from './util/jsonfile.js';
import { createSerialQueue } from './util/lock.js';
import { DEFAULT_CONFIG } from './config.js';
import { defaultCredentialMeta } from './credentials.js';
import { normalizeSelfCheckPrompt } from './self-check.js';

export const REGISTRY_SCHEMA_VERSION = 1;

function isoOf(now) {
  return now instanceof Date ? now.toISOString() : new Date(now).toISOString();
}

export function createEmptyState({ config = DEFAULT_CONFIG, now = new Date() } = {}) {
  const at = isoOf(now);
  return {
    schemaVersion: REGISTRY_SCHEMA_VERSION,
    rev: 0,
    createdAt: at,
    updatedAt: at,
    projects: [],
    iterations: [],
    notifications: [],
    settings: {
      globalSelfCheckPrompt: null,
      selfCheckMaxRounds: config.selfCheckMaxRounds ?? DEFAULT_CONFIG.selfCheckMaxRounds,
      notificationsEnabled: true,
      savedAt: null,
    },
    credentialMeta: defaultCredentialMeta(),
    skillState: {},
    health: {},
  };
}

/** Merge persisted state with safe defaults (tolerates older/partial files). */
export function normalizeState(raw, { config = DEFAULT_CONFIG, now = new Date() } = {}) {
  const base = createEmptyState({ config, now });
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base;
  const state = { ...base, ...raw };
  state.schemaVersion = REGISTRY_SCHEMA_VERSION;
  state.rev = Number.isFinite(Number(raw.rev)) ? Number(raw.rev) : 0;
  for (const key of ['projects', 'iterations', 'notifications']) {
    if (!Array.isArray(state[key])) state[key] = [];
  }
  for (const key of ['skillState', 'health']) {
    if (!state[key] || typeof state[key] !== 'object' || Array.isArray(state[key])) state[key] = {};
  }
  const settings = raw.settings && typeof raw.settings === 'object' ? raw.settings : {};
  state.settings = {
    globalSelfCheckPrompt: normalizeSelfCheckPrompt(settings.globalSelfCheckPrompt) || null,
    selfCheckMaxRounds:
      Number.isInteger(settings.selfCheckMaxRounds) &&
      settings.selfCheckMaxRounds >= 1 &&
      settings.selfCheckMaxRounds <= 10
        ? settings.selfCheckMaxRounds
        : (config.selfCheckMaxRounds ?? base.settings.selfCheckMaxRounds),
    notificationsEnabled: settings.notificationsEnabled !== false,
    savedAt: typeof settings.savedAt === 'string' ? settings.savedAt : null,
  };
  const meta = defaultCredentialMeta();
  if (raw.credentialMeta && typeof raw.credentialMeta === 'object' && !Array.isArray(raw.credentialMeta)) {
    for (const kind of Object.keys(meta)) {
      if (raw.credentialMeta[kind] && typeof raw.credentialMeta[kind] === 'object') {
        meta[kind] = { ...meta[kind], ...raw.credentialMeta[kind] };
      }
    }
  }
  state.credentialMeta = meta;
  state.createdAt = typeof raw.createdAt === 'string' ? raw.createdAt : base.createdAt;
  state.updatedAt = typeof raw.updatedAt === 'string' ? raw.updatedAt : base.updatedAt;
  return state;
}

export class Registry {
  constructor({ dataDir, config = DEFAULT_CONFIG, now = () => new Date(), logger = null }) {
    this.dataDir = dataDir;
    this.config = config;
    this.now = now;
    this.logger = logger;
    this.file = path.join(dataDir, 'data', 'registry.json');
    this.state = createEmptyState({ config, now: now() });
    this.listeners = new Set();
    this.snapshotBuilder = null;
    this._enqueue = createSerialQueue();
    this.corruptBackup = null;
    this.loadedFromDisk = false;
    this._diskStamp = null;
  }

  async _fileStamp() {
    try {
      const stat = await fs.stat(this.file);
      return `${stat.mtimeMs}:${stat.size}`;
    } catch {
      return null;
    }
  }

  /** A plugin reload can leave an old instance running; refresh before mutating if another wrote. */
  async _reloadIfStale() {
    const stamp = await this._fileStamp();
    if (stamp === null || stamp === this._diskStamp) return false;
    await this.load();
    return true;
  }

  async load() {
    const result = await readJsonSafe(this.file);
    if (result.corrupt) {
      this.corruptBackup = result.backupPath ?? null;
      if (this.logger && typeof this.logger.warn === 'function') {
        this.logger.warn(
          `[feishu-story-pilot] registry.json 损坏，已备份到 ${result.backupPath ?? '(备份失败)'}，使用空状态`,
        );
      }
      this.state = createEmptyState({ config: this.config, now: this.now() });
      this.loadedFromDisk = false;
      this._diskStamp = await this._fileStamp();
      return this;
    }
    if (result.data && typeof result.data === 'object') {
      this.state = normalizeState(result.data, { config: this.config, now: this.now() });
      this.loadedFromDisk = true;
    } else {
      this.state = createEmptyState({ config: this.config, now: this.now() });
      this.loadedFromDisk = false;
    }
    this._diskStamp = await this._fileStamp();
    return this;
  }

  get rev() {
    return this.state.rev;
  }

  onChange(listener) {
    if (typeof listener !== 'function') return () => {};
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  _notify() {
    for (const listener of [...this.listeners]) {
      try {
        listener(this.state);
      } catch (error) {
        if (this.logger && typeof this.logger.warn === 'function') {
          this.logger.warn('[feishu-story-pilot] snapshot listener failed', error?.message ?? error);
        }
      }
    }
  }

  /** Serialized read-modify-write. Bumps rev, persists atomically, notifies watchers. */
  mutate(mutator) {
    return this._enqueue(async () => {
      await this._reloadIfStale();
      const result = await mutator(this.state);
      this.state.rev = (Number(this.state.rev) || 0) + 1;
      this.state.updatedAt = isoOf(this.now());
      await this.persist();
      this._notify();
      return result;
    });
  }

  async persist() {
    await writeJsonAtomic(this.file, this.state);
    this._diskStamp = await this._fileStamp();
  }

  snapshot() {
    return typeof this.snapshotBuilder === 'function' ? this.snapshotBuilder(this.state) : null;
  }
}
