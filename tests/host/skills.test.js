import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  SKILL_IDS,
  SKILL_CATALOG,
  BUILTIN_SKILL_FILES,
  sha256Hex,
  getSkillCatalogEntry,
  normalizeSkillFilePath,
  listSkillViews,
  effectiveSkillRefs,
  SkillStore,
} from '../../src/host/skills.js';
import { StoryPilotError } from '../../src/host/errors.js';

const NOW = '2026-12-29T08:00:00.000Z';

function makePackage(overrides = {}) {
  return {
    skillId: 'story-clarify',
    version: '1.4.0',
    entry: 'SKILL.md',
    files: {
      'SKILL.md': '# 需求澄清 1.4.0\n\n更新后的入口文件。\n',
      'notes.md': '补充说明\n',
    },
    ...overrides,
  };
}

const asJson = (pkg) => JSON.stringify(pkg);

describe('skills catalog', () => {
  it('exposes the six built-in skill ids in catalog order', () => {
    expect(SKILL_IDS).toEqual([
      'story-clarify',
      'api-apifox',
      'api-yunxiao',
      'api-local-md',
      'api-feishu-doc',
      'api-infer',
    ]);
    expect(SKILL_IDS).toHaveLength(6);
  });

  it('catalog entries carry name, stage, dependencies and builtin version', () => {
    const byId = Object.fromEntries(SKILL_CATALOG.map((entry) => [entry.skillId, entry]));
    expect(byId['story-clarify']).toMatchObject({
      name: '需求澄清任务拆分',
      stageLabel: '需求澄清',
      dependencies: ['飞书文档', '项目代码'],
      builtinVersion: '1.3.0',
    });
    expect(byId['api-apifox']).toMatchObject({
      name: 'Apifox API 接口实现',
      stageLabel: 'API 实现',
      dependencies: ['Apifox MCP'],
      builtinVersion: '1.2.0',
    });
    expect(byId['api-yunxiao']).toMatchObject({
      name: '云效文件 API 接口实现',
      stageLabel: 'API 实现',
      dependencies: ['云效'],
      builtinVersion: '1.0.0',
    });
    expect(byId['api-local-md']).toMatchObject({
      name: '本地 Markdown API 接口实现',
      stageLabel: 'API 实现',
      dependencies: ['本地文件快照'],
      builtinVersion: '1.1.0',
    });
    expect(byId['api-feishu-doc']).toMatchObject({
      name: '飞书云文档 API 接口实现',
      stageLabel: 'API 实现',
      dependencies: ['飞书云文档'],
      builtinVersion: '1.1.0',
    });
    expect(byId['api-infer']).toMatchObject({
      name: 'PRD + 项目代码推导 API',
      stageLabel: 'API 实现',
      dependencies: ['PRD', '项目代码'],
      builtinVersion: '1.0.0',
    });
    expect(SKILL_CATALOG).toHaveLength(6);
    // catalog is immutable at the top level
    expect(Object.isFrozen(SKILL_CATALOG)).toBe(true);
    expect(Object.isFrozen(byId['story-clarify'].dependencies)).toBe(true);
  });

  it('ships non-empty SKILL.md and entry files with stage contract and report schema', () => {
    for (const skillId of SKILL_IDS) {
      const files = BUILTIN_SKILL_FILES[skillId];
      expect(Object.keys(files).sort()).toEqual(['SKILL.md', 'entry.md']);
      expect(Object.isFrozen(files)).toBe(true);
      const all = Object.values(files).join('\n');
      expect(files['SKILL.md'].length).toBeGreaterThan(200);
      expect(files['entry.md'].length).toBeGreaterThan(100);
      expect(files['SKILL.md']).toContain(skillId);
      expect(all).toContain('story_pilot_report');
      expect(all).toContain('.story-pilot/result.json');
      for (const key of [
        'status',
        'summary',
        'artifacts',
        'changedFiles',
        'evidence',
        'openQuestions',
        'behaviorChanged',
        'affectedTaskIds',
      ]) {
        expect(files['SKILL.md']).toContain(key);
      }
      const catalog = getSkillCatalogEntry(skillId);
      expect(files['SKILL.md']).toContain(catalog.name);
      expect(files['SKILL.md']).toContain(catalog.stageLabel);
    }
    expect(Object.isFrozen(BUILTIN_SKILL_FILES)).toBe(true);
  });

  it('getSkillCatalogEntry finds known ids and returns null for unknown', () => {
    expect(getSkillCatalogEntry('api-infer')?.name).toBe('PRD + 项目代码推导 API');
    expect(getSkillCatalogEntry('nope')).toBeNull();
    expect(getSkillCatalogEntry(undefined)).toBeNull();
  });
});

describe('sha256Hex', () => {
  it('hashes text with sha256 and is stable', () => {
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(sha256Hex('abc')).toBe(sha256Hex('abc'));
    expect(sha256Hex('abc')).toHaveLength(64);
  });

  it('coerces null/undefined safely', () => {
    expect(sha256Hex(null)).toBe(sha256Hex(''));
    expect(sha256Hex(undefined)).toBe(sha256Hex(''));
    expect(sha256Hex(123)).toBe(sha256Hex('123'));
  });
});

describe('normalizeSkillFilePath', () => {
  it('normalizes slashes and dot segments', () => {
    expect(normalizeSkillFilePath('SKILL.md')).toBe('SKILL.md');
    expect(normalizeSkillFilePath('scripts\\run.mjs')).toBe('scripts/run.mjs');
    expect(normalizeSkillFilePath('./docs//guide.md')).toBe('docs/guide.md');
    expect(normalizeSkillFilePath(' a/b.md ')).toBe('a/b.md');
  });

  it('rejects traversal, absolute and dangerous paths', () => {
    expect(normalizeSkillFilePath('../secret.md')).toBeNull();
    expect(normalizeSkillFilePath('a/../b.md')).toBeNull();
    expect(normalizeSkillFilePath('/etc/passwd')).toBeNull();
    expect(normalizeSkillFilePath('C:\\Windows\\win.ini')).toBeNull();
    expect(normalizeSkillFilePath('a:b.md')).toBeNull();
    expect(normalizeSkillFilePath('docs/a<b.md')).toBeNull();
    expect(normalizeSkillFilePath('docs/a?b.md')).toBeNull();
    expect(normalizeSkillFilePath('docs/a\u0001b.md')).toBeNull();
    expect(normalizeSkillFilePath('a\0b.md')).toBeNull();
    expect(normalizeSkillFilePath('')).toBeNull();
    expect(normalizeSkillFilePath('  ')).toBeNull();
    expect(normalizeSkillFilePath(null)).toBeNull();
    expect(normalizeSkillFilePath('./')).toBeNull();
  });
});

describe('listSkillViews / effectiveSkillRefs', () => {
  it('returns builtin views for an empty state', () => {
    const views = listSkillViews({});
    expect(views).toHaveLength(6);
    const clarify = views.find((view) => view.skillId === 'story-clarify');
    expect(clarify).toMatchObject({
      skillId: 'story-clarify',
      name: '需求澄清任务拆分',
      stageLabel: '需求澄清',
      dependencies: ['飞书文档', '项目代码'],
      version: '1.3.0',
      source: 'builtin',
      builtinVersion: '1.3.0',
      hasOverride: false,
      previousVersion: null,
      updatedAt: null,
      files: ['SKILL.md', 'entry.md'],
    });
    expect(clarify.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(views.every((view) => view.source === 'builtin' && view.hasOverride === false)).toBe(true);
  });

  it('tolerates missing/odd skill state', () => {
    expect(listSkillViews(undefined)).toHaveLength(6);
    expect(listSkillViews(null)).toHaveLength(6);
    expect(listSkillViews('broken')).toHaveLength(6);
    const views = listSkillViews({ 'story-clarify': { current: null, history: 'nope' }, 'api-infer': 'x' });
    expect(views.find((view) => view.skillId === 'story-clarify').source).toBe('builtin');
    expect(views.find((view) => view.skillId === 'api-infer').source).toBe('builtin');
  });

  it('uses upload current and exposes previousVersion when history has >= 2 entries', () => {
    const skillState = {
      'story-clarify': {
        current: {
          version: '1.5.0',
          sha256: 'sha-150',
          files: { 'SKILL.md': 'x', 'extra.md': 'y' },
          at: '2026-12-29T01:00:00.000Z',
        },
        history: [
          { version: '1.4.0', sha256: 'sha-140', files: { 'SKILL.md': 'a' }, at: '2026-12-28T01:00:00.000Z' },
          {
            version: '1.5.0',
            sha256: 'sha-150',
            files: { 'SKILL.md': 'x', 'extra.md': 'y' },
            at: '2026-12-29T01:00:00.000Z',
          },
        ],
      },
    };
    const views = listSkillViews(skillState);
    const clarify = views.find((view) => view.skillId === 'story-clarify');
    expect(clarify).toMatchObject({
      version: '1.5.0',
      source: 'upload',
      sha256: 'sha-150',
      builtinVersion: '1.3.0',
      hasOverride: true,
      previousVersion: '1.4.0',
      updatedAt: '2026-12-29T01:00:00.000Z',
      files: ['SKILL.md', 'extra.md'],
    });
  });

  it('sets previousVersion null with a single upload and marks other skills builtin', () => {
    const views = listSkillViews({
      'story-clarify': {
        current: { version: '1.4.0', sha256: 'sha-140', files: { 'SKILL.md': 'a' }, at: '2026-12-29T01:00:00.000Z' },
        history: [{ version: '1.4.0', sha256: 'sha-140', files: { 'SKILL.md': 'a' }, at: '2026-12-29T01:00:00.000Z' }],
      },
    });
    const clarify = views.find((view) => view.skillId === 'story-clarify');
    expect(clarify.previousVersion).toBeNull();
    expect(clarify.hasOverride).toBe(true);
    const apifox = views.find((view) => view.skillId === 'api-apifox');
    expect(apifox.source).toBe('builtin');
    expect(apifox.hasOverride).toBe(false);
  });

  it('keeps builtin view after restore (current null, history retained)', () => {
    const views = listSkillViews({
      'story-clarify': {
        current: null,
        history: [{ version: '1.4.0', sha256: 'sha-140', files: { 'SKILL.md': 'a' }, at: '2026-12-29T01:00:00.000Z' }],
      },
    });
    const clarify = views.find((view) => view.skillId === 'story-clarify');
    expect(clarify.source).toBe('builtin');
    expect(clarify.version).toBe('1.3.0');
    expect(clarify.hasOverride).toBe(false);
    expect(clarify.previousVersion).toBeNull();
    expect(clarify.updatedAt).toBeNull();
  });

  it('tolerates an upload current with missing fields', () => {
    const views = listSkillViews({
      'story-clarify': {
        current: { files: null },
        history: [],
      },
    });
    const clarify = views.find((view) => view.skillId === 'story-clarify');
    expect(clarify).toMatchObject({
      source: 'upload',
      version: '',
      sha256: '',
      hasOverride: true,
      previousVersion: null,
      updatedAt: null,
      files: [],
    });
  });

  it('effectiveSkillRefs returns exactly the snapshot fields', () => {
    const refs = effectiveSkillRefs({});
    expect(refs).toHaveLength(6);
    for (const ref of refs) {
      expect(Object.keys(ref).sort()).toEqual(['name', 'sha256', 'skillId', 'source', 'stageLabel', 'version']);
      expect(ref.sha256).toMatch(/^[0-9a-f]{64}$/);
    }
    const uploaded = effectiveSkillRefs({
      'api-infer': {
        current: { version: '2.0.0', sha256: 'abc', files: { 'SKILL.md': 'x' }, at: NOW },
        history: [{ version: '2.0.0', sha256: 'abc', files: { 'SKILL.md': 'x' }, at: NOW }],
      },
    });
    expect(uploaded.find((ref) => ref.skillId === 'api-infer')).toEqual({
      skillId: 'api-infer',
      name: 'PRD + 项目代码推导 API',
      stageLabel: 'API 实现',
      version: '2.0.0',
      source: 'upload',
      sha256: 'abc',
    });
  });
});

describe('SkillStore', () => {
  let root;
  let dataDir;
  let state;
  let store;
  let logger;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'fsp-skills-'));
    dataDir = path.join(root, 'data');
    state = { skillState: {} };
    logger = { info: vi.fn(), warn: vi.fn() };
    store = new SkillStore({
      dataDir,
      getState: () => state,
      mutate: async (fn) => {
        return fn(state);
      },
      logger,
      now: () => new Date(NOW),
    });
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  async function preview(pkg, fileName = 'skill.json') {
    return store.previewUpload({ fileName, content: typeof pkg === 'string' ? pkg : asJson(pkg) });
  }

  it('previews a valid package with diff status and metadata', async () => {
    const builtinSkill = BUILTIN_SKILL_FILES['story-clarify']['SKILL.md'];
    const result = await preview(
      makePackage({
        files: {
          'SKILL.md': '# 需求澄清 1.4.0\n\n更新后的入口文件。\n',
          'entry.md': builtinSkill, // not matching builtin entry.md but matching SKILL.md content
          'notes.md': '补充说明\n',
        },
      }),
    );
    expect(result.previewId).toMatch(/^preview-\d+$/);
    expect(result).toMatchObject({
      skillId: 'story-clarify',
      skillName: '需求澄清任务拆分',
      version: '1.4.0',
      currentVersion: '1.3.0',
      scripts: [],
      valid: true,
      errors: [],
      warnings: [],
      requiresConfirmation: true,
    });
    expect(result.contentSha256).toMatch(/^[0-9a-f]{64}$/);
    const files = Object.fromEntries(result.files.map((file) => [file.path, file]));
    expect(Object.keys(files).sort()).toEqual(['SKILL.md', 'entry.md', 'notes.md']);
    expect(files['notes.md']).toMatchObject({ status: 'added', executable: false, size: '补充说明\n'.length });
    expect(files['SKILL.md'].status).toBe('modified');
    expect(files['SKILL.md'].preview).toContain('需求澄清 1.4.0');
    expect(files['SKILL.md'].preview.length).toBeLessThanOrEqual(200);
    expect(files['SKILL.md'].sha256).toBe(sha256Hex('# 需求澄清 1.4.0\n\n更新后的入口文件。\n'));
    expect(result.diffSummary[0]).toContain('新增 1 个文件');
    expect(result.diffSummary[0]).toContain('修改 2 个文件');
    expect(result.diffSummary[0]).toContain('未变 0 个文件');
    expect(result.diffSummary[1]).toBe('版本：v1.3.0 → v1.4.0');
    expect(logger.info).toHaveBeenCalledTimes(1);
  });

  it('marks identical builtin files as unchanged', async () => {
    const result = await preview({
      skillId: 'story-clarify',
      version: '1.3.0',
      entry: 'SKILL.md',
      files: { ...BUILTIN_SKILL_FILES['story-clarify'] },
    });
    expect(result.valid).toBe(true);
    expect(result.files.every((file) => file.status === 'unchanged')).toBe(true);
    expect(result.diffSummary[0]).toBe('新增 0 个文件，修改 0 个文件，未变 2 个文件');
  });

  it('previews scripts with warning, executable flags and diff summary', async () => {
    const result = await preview(
      makePackage({
        scripts: ['scripts/run.mjs'],
        files: {
          'SKILL.md': '# v1.4.0\n',
          'scripts/run.mjs': 'console.log("hi");\n',
        },
      }),
    );
    expect(result.valid).toBe(true);
    expect(result.scripts).toEqual(['scripts/run.mjs']);
    expect(result.warnings).toEqual(['上传的技能内容会被选定 Code Agent 执行，请确认来源可信。']);
    expect(result.diffSummary.some((line) => line.includes('可执行脚本：scripts/run.mjs'))).toBe(true);
    const script = result.files.find((file) => file.path === 'scripts/run.mjs');
    expect(script.executable).toBe(true);
    expect(result.files.find((file) => file.path === 'SKILL.md').executable).toBe(false);
  });

  it('diffs against the current upload when an override is active', async () => {
    const first = await preview(makePackage());
    await store.confirmUpload(first.previewId);
    const second = await preview(
      makePackage({
        version: '1.5.0',
        files: {
          'SKILL.md': '# 需求澄清 1.4.0\n\n更新后的入口文件。\n', // unchanged vs upload
          'notes.md': '补充说明\n', // unchanged vs upload
          'extra.md': '新文件\n', // added
        },
      }),
    );
    expect(second.currentVersion).toBe('1.4.0');
    expect(second.files.find((file) => file.path === 'SKILL.md').status).toBe('unchanged');
    expect(second.files.find((file) => file.path === 'notes.md').status).toBe('unchanged');
    expect(second.files.find((file) => file.path === 'extra.md').status).toBe('added');
    expect(second.diffSummary[1]).toBe('版本：v1.4.0 → v1.5.0');
  });

  it('treats a weird current without files/version as an empty diff base', async () => {
    state.skillState = {
      'story-clarify': {
        current: { sha256: 'x', files: null, at: NOW },
        history: [],
      },
    };
    const result = await preview(makePackage({ version: '1.0.0' }));
    expect(result.currentVersion).toBe('1.3.0');
    expect(result.files.every((file) => file.status === 'added')).toBe(true);
  });

  it('returns invalid previews for bad JSON without throwing', async () => {
    const result = await preview('{ not json');
    expect(result.valid).toBe(false);
    expect(result.requiresConfirmation).toBe(false);
    expect(result.errors).toContain('技能包不是合法的 JSON 文件');
    expect(result.errors).toContain('skillId 不匹配：只能覆盖六个内置技能之一');
    expect(result.skillId).toBe('story-clarify');
    expect(result.skillName).toBe('未知技能');
    expect(result.currentVersion).toBe('—');
    expect(result.files).toEqual([]);
    expect(result.contentSha256).toBe(sha256Hex('{ not json'));
    expect(result.diffSummary[0]).toBe('新增 0 个文件，修改 0 个文件，未变 0 个文件');
  });

  it('rejects non-object JSON packages', async () => {
    const result = await preview('[1,2,3]');
    expect(result.valid).toBe(false);
    expect(result.errors).toContain('技能包必须是 JSON 对象');
    expect(result.errors).toContain('skillId 不匹配：只能覆盖六个内置技能之一');
  });

  it('rejects unknown skillId, bad version, missing entry and missing files', async () => {
    const unknownSkill = await preview(makePackage({ skillId: 'other-skill' }));
    expect(unknownSkill.valid).toBe(false);
    expect(unknownSkill.errors).toContain('skillId 不匹配：只能覆盖六个内置技能之一');
    expect(unknownSkill.skillName).toBe('未知技能');

    const badVersion = await preview(makePackage({ version: 'v1.4' }));
    expect(badVersion.errors).toContain('version 非法：需要语义化版本号，例如 1.4.0');

    const missingEntry = await preview(makePackage({ entry: '' }));
    expect(missingEntry.errors).toContain('缺少入口文件 entry');

    const missingEntryFile = await preview(makePackage({ entry: 'README.md' }));
    expect(missingEntryFile.errors).toContain('入口文件不存在或为空：README.md');

    const entryWithBadPath = await preview(makePackage({ entry: '../SKILL.md' }));
    expect(entryWithBadPath.errors).toContain('入口文件路径不合法：../SKILL.md');

    const emptyEntry = await preview(makePackage({ files: { 'SKILL.md': '   \n' } }));
    expect(emptyEntry.errors).toContain('入口文件不存在或为空：SKILL.md');

    const noFiles = await preview(makePackage({ files: {} }));
    expect(noFiles.errors).toContain('技能包至少需要一个文件');

    const filesArray = await preview(makePackage({ files: [] }));
    expect(filesArray.errors).toContain('files 必须是以文件路径为键的对象');
  });

  it('validates file contents and paths', async () => {
    const result = await preview(
      makePackage({
        files: {
          'SKILL.md': '# ok',
          'bad-content.md': 42,
          'empty.md': '',
          '../escape.md': 'x',
          'a/b.md': 'one',
          'a\\b.md': 'two',
        },
      }),
    );
    expect(result.valid).toBe(false);
    expect(result.errors).toContain('文件内容必须是字符串：bad-content.md');
    expect(result.errors).toContain('文件内容不能为空：empty.md');
    expect(result.errors).toContain('文件路径不合法：../escape.md');
    expect(result.errors).toContain('文件路径重复：a/b.md');
    expect(result.files.map((file) => file.path)).toEqual(['SKILL.md', 'a/b.md']);
  });

  it('validates scripts entries', async () => {
    const notArray = await preview(makePackage({ scripts: 'scripts/run.mjs' }));
    expect(notArray.errors).toContain('scripts 必须是字符串数组');

    const mixed = await preview(makePackage({ scripts: [123, 456, 'scripts/missing.mjs', '../bad.mjs'] }));
    expect(mixed.errors).toContain('scripts 必须是字符串数组');
    expect(mixed.errors).toContain('脚本不存在：scripts/missing.mjs');
    expect(mixed.errors).toContain('脚本路径不合法：../bad.mjs');
    expect(mixed.valid).toBe(false);

    const duplicate = await preview(
      makePackage({
        scripts: ['scripts/run.mjs', 'scripts/run.mjs'],
        files: { 'SKILL.md': '# ok', 'scripts/run.mjs': 'x' },
      }),
    );
    expect(duplicate.valid).toBe(true);
    expect(duplicate.scripts).toEqual(['scripts/run.mjs']);
  });

  it('confirmUpload writes files + manifest and updates state atomically', async () => {
    const pkg = makePackage({
      scripts: ['scripts/run.mjs'],
      files: {
        'SKILL.md': '# 需求澄清 1.4.0\n',
        'docs/guide.md': '指南\n',
        'scripts/run.mjs': 'console.log("run");\n',
      },
    });
    const result = await preview(pkg);
    const views = await store.confirmUpload(result.previewId);
    expect(Array.isArray(views)).toBe(true);
    expect(views).toHaveLength(6);

    const skillDir = path.join(dataDir, 'skills', 'story-clarify', '1.4.0');
    expect(await fs.readFile(path.join(skillDir, 'SKILL.md'), 'utf8')).toBe('# 需求澄清 1.4.0\n');
    expect(await fs.readFile(path.join(skillDir, 'docs', 'guide.md'), 'utf8')).toBe('指南\n');
    expect(await fs.readFile(path.join(skillDir, 'scripts', 'run.mjs'), 'utf8')).toBe('console.log("run");\n');

    const manifest = JSON.parse(await fs.readFile(path.join(skillDir, 'package.json'), 'utf8'));
    expect(manifest).toMatchObject({
      schemaVersion: 1,
      skillId: 'story-clarify',
      version: '1.4.0',
      entry: 'SKILL.md',
      scripts: ['scripts/run.mjs'],
      contentSha256: result.contentSha256,
      installedAt: NOW,
    });
    expect(manifest.files).toEqual([
      { path: 'SKILL.md', sha256: sha256Hex('# 需求澄清 1.4.0\n'), size: '# 需求澄清 1.4.0\n'.length },
      { path: 'docs/guide.md', sha256: sha256Hex('指南\n'), size: '指南\n'.length },
      { path: 'scripts/run.mjs', sha256: sha256Hex('console.log("run");\n'), size: 'console.log("run");\n'.length },
    ]);

    expect(state.skillState['story-clarify'].current).toMatchObject({
      version: '1.4.0',
      sha256: result.contentSha256,
      at: NOW,
    });
    expect(state.skillState['story-clarify'].current.files['SKILL.md']).toBe('# 需求澄清 1.4.0\n');
    expect(state.skillState['story-clarify'].history).toHaveLength(1);

    const view = views.find((item) => item.skillId === 'story-clarify');
    expect(view).toMatchObject({
      source: 'upload',
      version: '1.4.0',
      sha256: result.contentSha256,
      hasOverride: true,
      previousVersion: null,
      updatedAt: NOW,
      files: ['SKILL.md', 'docs/guide.md', 'scripts/run.mjs'],
    });

    // preview is consumed after a successful confirm
    await expect(store.confirmUpload(result.previewId)).rejects.toMatchObject({ code: 'preview_not_found' });
  });

  it('confirmUpload rejects invalid previews and unknown preview ids', async () => {
    const invalid = await preview(makePackage({ version: 'bad' }));
    await expect(store.confirmUpload(invalid.previewId)).rejects.toMatchObject({
      name: 'StoryPilotError',
      code: 'invalid_skill_package',
    });
    await expect(store.confirmUpload('preview-404')).rejects.toMatchObject({ code: 'preview_not_found' });
    // invalid previews are not consumed, confirming again reports the same error
    await expect(store.confirmUpload(invalid.previewId)).rejects.toMatchObject({ code: 'invalid_skill_package' });
  });

  it('confirmUpload falls back to state views when mutate does not return a value', async () => {
    const first = await preview(makePackage());
    const ignoringStore = new SkillStore({
      dataDir,
      getState: () => state,
      mutate: (fn) => {
        fn(state);
        return undefined;
      },
      now: () => new Date(NOW),
    });
    const result = await ignoringStore.previewUpload({ fileName: 'x.json', content: asJson(makePackage()) });
    const views = await ignoringStore.confirmUpload(result.previewId);
    expect(views).toHaveLength(6);
    expect(views.find((view) => view.skillId === 'story-clarify').version).toBe('1.4.0');
    expect(first.previewId).toBeTruthy();
  });

  it('confirmUpload wraps filesystem failures as skill_install_failed', async () => {
    // Make the dataDir path a regular file so package installation cannot create directories.
    const blocker = path.join(root, 'blocked-data-1777');
    await fs.writeFile(blocker, 'not a directory', 'utf8');
    const blockedStore = new SkillStore({
      dataDir: blocker,
      getState: () => state,
      mutate: (fn) => fn(state),
      now: () => new Date(NOW),
    });
    const result = await blockedStore.previewUpload({ fileName: 'x.json', content: asJson(makePackage()) });
    await expect(blockedStore.confirmUpload(result.previewId)).rejects.toMatchObject({
      name: 'StoryPilotError',
      code: 'skill_install_failed',
    });
  });

  it('supports multiple uploads, restoreDefault and rollback', async () => {
    const v1 = await preview(makePackage({ version: '1.4.0', files: { 'SKILL.md': '# v1.4.0\n' } }));
    await store.confirmUpload(v1.previewId);
    const v2 = await preview(makePackage({ version: '1.5.0', files: { 'SKILL.md': '# v1.5.0\n', 'extra.md': 'x' } }));
    let views = await store.confirmUpload(v2.previewId);
    let clarify = views.find((view) => view.skillId === 'story-clarify');
    expect(clarify).toMatchObject({
      version: '1.5.0',
      source: 'upload',
      previousVersion: '1.4.0',
      files: ['SKILL.md', 'extra.md'],
    });
    expect(state.skillState['story-clarify'].history).toHaveLength(2);

    // restore default keeps history
    views = await store.restoreDefault('story-clarify');
    clarify = views.find((view) => view.skillId === 'story-clarify');
    expect(clarify).toMatchObject({
      version: '1.3.0',
      source: 'builtin',
      hasOverride: false,
      previousVersion: null,
      files: ['SKILL.md', 'entry.md'],
    });
    expect(state.skillState['story-clarify'].current).toBeNull();
    expect(state.skillState['story-clarify'].history).toHaveLength(2);

    // rollback after restore has no current upload to roll back
    await expect(store.rollback('story-clarify')).rejects.toMatchObject({
      name: 'StoryPilotError',
      code: 'no_previous_version',
    });

    // restore then re-upload to get a rollback-able chain
    const v3 = await preview(makePackage({ version: '1.6.0', files: { 'SKILL.md': '# v1.6.0\n' } }));
    views = await store.confirmUpload(v3.previewId);
    clarify = views.find((view) => view.skillId === 'story-clarify');
    expect(clarify).toMatchObject({ version: '1.6.0', previousVersion: '1.5.0' });
    expect(state.skillState['story-clarify'].history).toHaveLength(3);

    views = await store.rollback('story-clarify');
    clarify = views.find((view) => view.skillId === 'story-clarify');
    expect(clarify).toMatchObject({
      version: '1.5.0',
      source: 'upload',
      previousVersion: '1.4.0',
      files: ['SKILL.md', 'extra.md'],
    });
    expect(state.skillState['story-clarify'].history).toHaveLength(2);

    views = await store.rollback('story-clarify');
    clarify = views.find((view) => view.skillId === 'story-clarify');
    expect(clarify).toMatchObject({ version: '1.4.0', source: 'upload', previousVersion: null });
    expect(state.skillState['story-clarify'].history).toHaveLength(1);

    await expect(store.rollback('story-clarify')).rejects.toMatchObject({ code: 'no_previous_version' });
  });

  it('restoreDefault and rollback validate the skill id and tolerate empty state', async () => {
    await expect(store.restoreDefault('nope')).rejects.toMatchObject({ code: 'skill_not_found' });
    await expect(store.rollback('nope')).rejects.toMatchObject({ code: 'skill_not_found' });
    state.skillState = {};
    const views = await store.restoreDefault('api-infer');
    expect(views).toHaveLength(6);
    expect(state.skillState['api-infer']).toEqual({ current: null, history: [] });
    await expect(store.rollback('api-infer')).rejects.toMatchObject({ code: 'no_previous_version' });
  });

  it('handles rollback when state has no skillState container', async () => {
    const freshState = {};
    const freshStore = new SkillStore({
      dataDir,
      getState: () => freshState,
      mutate: (fn) => fn(freshState),
      now: () => new Date(NOW),
    });
    await expect(freshStore.rollback('story-clarify')).rejects.toMatchObject({ code: 'no_previous_version' });
  });

  it('rolls back successfully and falls back to state views when mutate ignores its return value', async () => {
    state.skillState = {
      'api-infer': {
        current: { version: '2.0.0', sha256: 's2', files: { 'SKILL.md': 'x' }, at: NOW },
        history: [
          { version: '1.9.0', sha256: 's1', files: { 'SKILL.md': 'y' }, at: NOW },
          { version: '2.0.0', sha256: 's2', files: { 'SKILL.md': 'x' }, at: NOW },
        ],
      },
    };
    const ignoringStore = new SkillStore({
      dataDir,
      getState: () => state,
      mutate: (fn) => {
        fn(state);
        return undefined;
      },
      now: () => new Date(NOW),
    });
    const views = await ignoringStore.rollback('api-infer');
    expect(views).toHaveLength(6);
    expect(views.find((view) => view.skillId === 'api-infer').version).toBe('1.9.0');
    expect(state.skillState['api-infer'].history).toHaveLength(1);
  });

  it('rejects rollback when the previous history entry is corrupt', async () => {
    state.skillState = {
      'api-infer': {
        current: { version: '2.0.0', sha256: 's2', files: { 'SKILL.md': 'x' }, at: NOW },
        history: [null, { version: '2.0.0', sha256: 's2', files: { 'SKILL.md': 'x' }, at: NOW }],
      },
    };
    await expect(store.rollback('api-infer')).rejects.toMatchObject({ code: 'no_previous_version' });
  });

  it('tolerates corrupt history containers during confirm and restore', async () => {
    state.skillState = { 'story-clarify': { current: null, history: 'broken' } };
    const first = await preview(makePackage());
    await store.confirmUpload(first.previewId);
    expect(state.skillState['story-clarify'].history).toHaveLength(1);
    expect(state.skillState['story-clarify'].current.version).toBe('1.4.0');

    state.skillState['api-infer'] = {
      current: { version: '2.0.0', sha256: 's2', files: { 'SKILL.md': 'x' }, at: NOW },
      history: 'broken',
    };
    const views = await store.restoreDefault('api-infer');
    expect(views.find((view) => view.skillId === 'api-infer').source).toBe('builtin');
    expect(state.skillState['api-infer']).toEqual({ current: null, history: [] });
  });

  it('refuses a tampered preview whose files escape the skill directory', async () => {
    const result = await preview(makePackage());
    const stored = store.previews.get(result.previewId);
    stored.files = { '../escape.md': 'x' };
    await expect(store.confirmUpload(result.previewId)).rejects.toMatchObject({
      name: 'StoryPilotError',
      code: 'invalid_skill_package',
    });
    await expect(fs.access(path.join(dataDir, 'skills', 'story-clarify', 'escape.md'))).rejects.toThrow();
  });

  it('handles non-object mutate drafts and non-function clocks', async () => {
    const freshState = { skillState: {} };
    const nullDraftStore = new SkillStore({
      dataDir,
      getState: () => freshState,
      mutate: (fn) => fn(null),
      now: () => new Date(NOW),
    });
    const pending = await nullDraftStore.previewUpload({ fileName: 'x.json', content: asJson(makePackage()) });
    expect(await nullDraftStore.confirmUpload(pending.previewId)).toHaveLength(6);
    expect(await fs.readFile(path.join(dataDir, 'skills', 'story-clarify', '1.4.0', 'SKILL.md'), 'utf8')).toBe(
      '# 需求澄清 1.4.0\n\n更新后的入口文件。\n',
    );
    expect(await nullDraftStore.restoreDefault('api-infer')).toHaveLength(6);
    expect(await nullDraftStore.rollback('api-infer')).toHaveLength(6);

    const stringClock = new SkillStore({
      dataDir,
      getState: () => ({ skillState: {} }),
      mutate: (fn) => fn({ skillState: {} }),
      now: () => '2026-12-29T08:00:00.000Z',
    });
    expect(stringClock._nowIso()).toBe(NOW);
    const nonFunctionClock = new SkillStore({
      dataDir,
      getState: () => ({ skillState: {} }),
      mutate: (fn) => fn({ skillState: {} }),
      now: null,
    });
    expect(nonFunctionClock._nowIso()).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it('works without getState and validates versions used for installation paths', async () => {
    const bare = new SkillStore({ dataDir });
    expect(bare._stateSkillState()).toEqual({});
    const result = await bare.previewUpload({ fileName: 'x.json', content: asJson(makePackage({ version: '2.0.0' })) });
    expect(result.currentVersion).toBe('1.3.0');
    expect(() => bare._versionDir('story-clarify', '../escape')).toThrowError(
      expect.objectContaining({ code: 'skill_version_not_found' }),
    );

    const noContent = await bare.previewUpload({ fileName: 'x.json', content: null });
    expect(noContent.valid).toBe(false);
    expect(noContent.errors).toContain('技能包不是合法的 JSON 文件');
    expect(noContent.contentSha256).toBe(sha256Hex(''));

    const noArgs = await bare.previewUpload();
    expect(noArgs.valid).toBe(false);
    expect(noArgs.contentSha256).toBe(sha256Hex(''));
  });

  it('reports an unknown next version in the diff summary when version is missing', async () => {
    const result = await preview({ skillId: 'story-clarify', entry: 'SKILL.md', files: { 'SKILL.md': '# x' } });
    expect(result.valid).toBe(false);
    expect(result.version).toBe('');
    expect(result.diffSummary).toContain('版本：v1.3.0 → v未知');
  });

  it('reads uploads with missing version, missing file map or null contents defensively', async () => {
    state.skillState = {
      'api-infer': {
        current: { files: null, sha256: 'x', at: NOW },
        history: [],
      },
    };
    const noFiles = await store.read('api-infer');
    expect(noFiles).toMatchObject({ skillId: 'api-infer', version: '', source: 'upload' });
    expect(noFiles.files).toEqual([]);

    state.skillState = {
      'api-infer': {
        current: { version: '3.0.0', sha256: 'x', files: { 'SKILL.md': null, 'other.md': 'ok' }, at: NOW },
        history: [],
      },
    };
    const nullContent = await store.read('api-infer');
    expect(nullContent.files).toEqual([
      { path: 'SKILL.md', content: '' },
      { path: 'other.md', content: 'ok' },
    ]);
  });

  it('read returns builtin or effective upload content and historical versions', async () => {
    const builtinRead = await store.read('story-clarify');
    expect(builtinRead).toMatchObject({ skillId: 'story-clarify', version: '1.3.0', source: 'builtin' });
    expect(builtinRead.files.map((file) => file.path).sort()).toEqual(['SKILL.md', 'entry.md']);
    expect(builtinRead.files.find((file) => file.path === 'SKILL.md').content).toBe(
      BUILTIN_SKILL_FILES['story-clarify']['SKILL.md'],
    );

    const v1 = await preview(makePackage({ version: '1.4.0', files: { 'SKILL.md': '# v1.4.0\n' } }));
    await store.confirmUpload(v1.previewId);
    const v2 = await preview(makePackage({ version: '1.5.0', files: { 'SKILL.md': '# v1.5.0\n' } }));
    await store.confirmUpload(v2.previewId);

    const effective = await store.read('story-clarify');
    expect(effective).toMatchObject({ version: '1.5.0', source: 'upload' });
    expect(effective.files).toEqual([{ path: 'SKILL.md', content: '# v1.5.0\n' }]);

    const currentByVersion = await store.read('story-clarify', '1.5.0');
    expect(currentByVersion).toMatchObject({ version: '1.5.0', source: 'upload' });

    const older = await store.read('story-clarify', '1.4.0');
    expect(older).toMatchObject({ version: '1.4.0', source: 'upload' });
    expect(older.files).toEqual([{ path: 'SKILL.md', content: '# v1.4.0\n' }]);

    const builtinByVersion = await store.read('story-clarify', '1.3.0');
    expect(builtinByVersion).toMatchObject({ version: '1.3.0', source: 'builtin' });
    expect(builtinByVersion.files.find((file) => file.path === 'SKILL.md').content).toContain('# 需求澄清任务拆分');

    await expect(store.read('story-clarify', '9.9.9')).rejects.toMatchObject({ code: 'skill_version_not_found' });
    await expect(store.read('story-clarify', '../../etc')).rejects.toMatchObject({
      code: 'skill_version_not_found',
    });
    await expect(store.read('unknown-skill')).rejects.toMatchObject({ code: 'skill_not_found' });

    // empty version strings behave like "effective"
    expect((await store.read('story-clarify', '')).version).toBe('1.5.0');
    expect((await store.read('story-clarify', null)).version).toBe('1.5.0');

    // after restoring default, effective is builtin but historical uploads remain readable
    await store.restoreDefault('story-clarify');
    expect((await store.read('story-clarify')).source).toBe('builtin');
    expect(await store.read('story-clarify', '1.4.0')).toMatchObject({ version: '1.4.0', source: 'upload' });
  });

  it('read falls back to the installed package on disk when state is empty', async () => {
    const result = await preview(
      makePackage({ version: '1.4.0', files: { 'SKILL.md': '# from disk\n', 'a/b.md': 'B' } }),
    );
    await store.confirmUpload(result.previewId);
    const freshState = { skillState: {} };
    const freshStore = new SkillStore({
      dataDir,
      getState: () => freshState,
      mutate: (fn) => fn(freshState),
      now: () => new Date(NOW),
    });
    const read = await freshStore.read('story-clarify', '1.4.0');
    expect(read).toMatchObject({ skillId: 'story-clarify', version: '1.4.0', source: 'upload' });
    expect(Object.fromEntries(read.files.map((file) => [file.path, file.content]))).toEqual({
      'SKILL.md': '# from disk\n',
      'a/b.md': 'B',
    });

    // no package installed for this version -> not found
    await expect(freshStore.read('story-clarify', '1.9.9')).rejects.toMatchObject({ code: 'skill_version_not_found' });

    // corrupt manifest -> not found
    const corruptDir = path.join(dataDir, 'skills', 'api-infer', '2.0.0');
    await fs.mkdir(corruptDir, { recursive: true });
    await fs.writeFile(path.join(corruptDir, 'package.json'), '{ bad json', 'utf8');
    await expect(freshStore.read('api-infer', '2.0.0')).rejects.toMatchObject({ code: 'skill_version_not_found' });

    // manifest with no readable files -> not found
    const emptyDir = path.join(dataDir, 'skills', 'api-infer', '2.1.0');
    await fs.mkdir(emptyDir, { recursive: true });
    await fs.writeFile(
      path.join(emptyDir, 'package.json'),
      JSON.stringify({ skillId: 'api-infer', version: '2.1.0', files: [] }),
      'utf8',
    );
    await expect(freshStore.read('api-infer', '2.1.0')).rejects.toMatchObject({ code: 'skill_version_not_found' });

    // manifest listing a missing file only -> skipped
    const missingFileDir = path.join(dataDir, 'skills', 'api-infer', '2.2.0');
    await fs.mkdir(missingFileDir, { recursive: true });
    await fs.writeFile(
      path.join(missingFileDir, 'package.json'),
      JSON.stringify({
        skillId: 'api-infer',
        version: '2.2.0',
        files: [{ path: 'SKILL.md' }, { path: '../escape.md' }],
      }),
      'utf8',
    );
    await expect(freshStore.read('api-infer', '2.2.0')).rejects.toMatchObject({ code: 'skill_version_not_found' });

    // manifest for a different skill/version or with a non-array file list -> not found
    const wrongSkillDir = path.join(dataDir, 'skills', 'api-infer', '3.0.0');
    await fs.mkdir(wrongSkillDir, { recursive: true });
    await fs.writeFile(
      path.join(wrongSkillDir, 'package.json'),
      JSON.stringify({ skillId: 'other-skill', version: '3.0.0', files: [] }),
      'utf8',
    );
    await expect(freshStore.read('api-infer', '3.0.0')).rejects.toMatchObject({ code: 'skill_version_not_found' });

    const wrongVersionDir = path.join(dataDir, 'skills', 'api-infer', '3.1.0');
    await fs.mkdir(wrongVersionDir, { recursive: true });
    await fs.writeFile(
      path.join(wrongVersionDir, 'package.json'),
      JSON.stringify({ skillId: 'api-infer', version: '9.9.9', files: [] }),
      'utf8',
    );
    await expect(freshStore.read('api-infer', '3.1.0')).rejects.toMatchObject({ code: 'skill_version_not_found' });

    const objectFilesDir = path.join(dataDir, 'skills', 'api-infer', '3.2.0');
    await fs.mkdir(objectFilesDir, { recursive: true });
    await fs.writeFile(
      path.join(objectFilesDir, 'package.json'),
      JSON.stringify({ skillId: 'api-infer', version: '3.2.0', files: {} }),
      'utf8',
    );
    await expect(freshStore.read('api-infer', '3.2.0')).rejects.toMatchObject({ code: 'skill_version_not_found' });

    const noSkillDir = path.join(dataDir, 'skills', 'api-infer', '3.3.0');
    await fs.mkdir(noSkillDir, { recursive: true });
    await fs.writeFile(path.join(noSkillDir, 'package.json'), JSON.stringify({ version: '3.3.0' }), 'utf8');
    await expect(freshStore.read('api-infer', '3.3.0')).rejects.toMatchObject({ code: 'skill_version_not_found' });
  });

  it('confirmUpload handles a missing skillState container and non-object state', async () => {
    state = { skillState: null };
    store = new SkillStore({
      dataDir,
      getState: () => state,
      mutate: (fn) => fn(state),
      now: () => new Date(NOW),
    });
    const result = await preview(makePackage());
    const views = await store.confirmUpload(result.previewId);
    expect(views.find((view) => view.skillId === 'story-clarify').version).toBe('1.4.0');
    expect(state.skillState['story-clarify'].history).toHaveLength(1);

    // mutator ignores its return value: methods fall back to listSkillViews(state)
    const nullStateStore = new SkillStore({
      dataDir,
      getState: () => state,
      mutate: (fn) => {
        fn(state);
        return undefined;
      },
      now: () => new Date(NOW),
    });
    expect(await nullStateStore.restoreDefault('api-infer')).toHaveLength(6);
    const result2 = await nullStateStore.previewUpload({
      fileName: 'x.json',
      content: asJson(makePackage({ version: '1.6.0' })),
    });
    expect(await nullStateStore.confirmUpload(result2.previewId)).toHaveLength(6);
    // mutator returning null after mutating: methods still fall back to state views
    const nullReturnStore = new SkillStore({
      dataDir,
      getState: () => state,
      mutate: (fn) => {
        fn(state);
        return null;
      },
      now: () => new Date(NOW),
    });
    expect(await nullReturnStore.restoreDefault('api-infer')).toHaveLength(6);
    // rollback against a mutator that ignores the draft still rejects from inside the mutator
    state.skillState['story-clarify'] = {
      current: state.skillState['story-clarify'].current,
      history: [state.skillState['story-clarify'].current],
    };
    await expect(nullStateStore.rollback('story-clarify')).rejects.toMatchObject({ code: 'no_previous_version' });
  });

  it('uses default dataDir/now and survives a throwing clock', async () => {
    const defaultStore = new SkillStore({
      getState: () => ({ skillState: {} }),
      mutate: (fn) => fn({ skillState: {} }),
    });
    expect(path.isAbsolute(defaultStore.dataDir)).toBe(true);
    expect(defaultStore._nowIso()).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    const badClock = new SkillStore({
      dataDir,
      getState: () => ({ skillState: {} }),
      mutate: (fn) => fn({ skillState: {} }),
      now: () => new Date('not-a-date'),
    });
    expect(badClock._nowIso()).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    const throwingClock = new SkillStore({
      dataDir,
      getState: () => ({ skillState: {} }),
      mutate: (fn) => fn({ skillState: {} }),
      now: () => {
        throw new Error('clock down');
      },
    });
    expect(throwingClock._nowIso()).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });
});

describe('SkillStore errors', () => {
  it('errors are StoryPilotError instances with stable codes', () => {
    const error = new StoryPilotError('preview_not_found', 'x');
    expect(error).toBeInstanceOf(Error);
    expect(error.code).toBe('preview_not_found');
    expect(error.name).toBe('StoryPilotError');
  });
});
