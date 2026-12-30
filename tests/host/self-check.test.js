import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  PROJECT_SELF_CHECK_DIR,
  PROJECT_SELF_CHECK_FILE,
  PROJECT_SELF_CHECK_RELATIVE_PATH,
  normalizeSelfCheckPrompt,
  getBuiltinSelfCheckPrompt,
  getGlobalSelfCheckPrompt,
  isGlobalSelfCheckPromptCustom,
  projectSelfCheckPromptPath,
  readProjectSelfCheckPrompt,
  writeProjectSelfCheckPrompt,
  removeProjectSelfCheckPrompt,
  resolveSelfCheckBaseline,
  resolveTaskSelfCheckPrompt,
} from '../../src/host/self-check.js';
import { BUILTIN_SELF_CHECK_PROMPT } from '../../src/host/prompts.js';
import { sha256Hex } from '../../src/host/skills.js';

let tmpRoot;

beforeEach(async () => {
  tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'fsp-selfcheck-'));
});

afterEach(async () => {
  await fs.rm(tmpRoot, { recursive: true, force: true });
});

describe('self-check constants', () => {
  it('exposes project storage constants', () => {
    expect(PROJECT_SELF_CHECK_DIR).toBe('.story-pilot');
    expect(PROJECT_SELF_CHECK_FILE).toBe('self-check.md');
    expect(PROJECT_SELF_CHECK_RELATIVE_PATH).toBe('.story-pilot/self-check.md');
    expect(projectSelfCheckPromptPath('C:/repo')).toBe(path.join('C:/repo', '.story-pilot', 'self-check.md'));
  });
});

describe('normalizeSelfCheckPrompt', () => {
  it('returns empty string for non-strings', () => {
    expect(normalizeSelfCheckPrompt(undefined)).toBe('');
    expect(normalizeSelfCheckPrompt(null)).toBe('');
    expect(normalizeSelfCheckPrompt(42)).toBe('');
    expect(normalizeSelfCheckPrompt({})).toBe('');
  });

  it('normalizes newlines, trailing whitespace and outer whitespace only', () => {
    const input = '  第一行  \r\n第二行\t \r第三行 \r\n\r\n  缩进保留  \n  ';
    expect(normalizeSelfCheckPrompt(input)).toBe('第一行\n第二行\n第三行\n\n  缩进保留');
  });

  it('is idempotent', () => {
    const once = normalizeSelfCheckPrompt(' a  \r\n b\r\n');
    expect(normalizeSelfCheckPrompt(once)).toBe(once);
    expect(normalizeSelfCheckPrompt('a\n\n\nb ')).toBe('a\n\n\nb');
  });
});

describe('builtin / global prompt', () => {
  it('builtin prompt is the normalized exported template with all checklist areas', () => {
    const builtin = getBuiltinSelfCheckPrompt();
    expect(builtin).toBe(normalizeSelfCheckPrompt(BUILTIN_SELF_CHECK_PROMPT));
    expect(builtin.length).toBeGreaterThan(60);
    for (const keyword of [
      '需求边界',
      '验证点',
      '证据',
      '组件',
      '类型',
      'API',
      '过度设计',
      '测试',
      '文档',
      '残留风险',
    ]) {
      expect(builtin).toContain(keyword);
    }
    expect(builtin.split('\n').every((line) => line === line.trimEnd())).toBe(true);
  });

  it('global prompt prefers custom text and falls back to builtin', () => {
    const builtin = getBuiltinSelfCheckPrompt();
    expect(getGlobalSelfCheckPrompt(undefined)).toBe(builtin);
    expect(getGlobalSelfCheckPrompt({})).toBe(builtin);
    expect(getGlobalSelfCheckPrompt({ settings: {} })).toBe(builtin);
    expect(getGlobalSelfCheckPrompt({ settings: { globalSelfCheckPrompt: null } })).toBe(builtin);
    expect(getGlobalSelfCheckPrompt({ settings: { globalSelfCheckPrompt: '   \r\n ' } })).toBe(builtin);
    expect(getGlobalSelfCheckPrompt({ settings: { globalSelfCheckPrompt: '  检查边界  \r\n核对证据 ' } })).toBe(
      '检查边界\n核对证据',
    );
    expect(getGlobalSelfCheckPrompt({ settings: { globalSelfCheckPrompt: 123 } })).toBe(builtin);
  });

  it('reports whether a global custom prompt is configured', () => {
    expect(isGlobalSelfCheckPromptCustom(undefined)).toBe(false);
    expect(isGlobalSelfCheckPromptCustom({})).toBe(false);
    expect(isGlobalSelfCheckPromptCustom({ settings: { globalSelfCheckPrompt: null } })).toBe(false);
    expect(isGlobalSelfCheckPromptCustom({ settings: { globalSelfCheckPrompt: '  \n\t ' } })).toBe(false);
    expect(isGlobalSelfCheckPromptCustom({ settings: { globalSelfCheckPrompt: 'x' } })).toBe(true);
  });
});

describe('project self-check file', () => {
  it('reads null when there is no project path or file', () => {
    expect(readProjectSelfCheckPrompt(null)).toBeNull();
    expect(readProjectSelfCheckPrompt(undefined)).toBeNull();
    expect(readProjectSelfCheckPrompt('')).toBeNull();
    expect(readProjectSelfCheckPrompt(tmpRoot)).toBeNull();
  });

  it('writes normalized content atomically, reads it back and leaves .gitignore untouched', async () => {
    await fs.writeFile(path.join(tmpRoot, '.gitignore'), 'node_modules/\n', 'utf8');
    await writeProjectSelfCheckPrompt(tmpRoot, '  第一行  \r\n第二行\t\r\n');
    const target = path.join(tmpRoot, '.story-pilot', 'self-check.md');
    expect(await fs.readFile(target, 'utf8')).toBe('第一行\n第二行\n');
    expect(readProjectSelfCheckPrompt(tmpRoot)).toBe('第一行\n第二行');
    // no .gitignore mutation
    expect(await fs.readFile(path.join(tmpRoot, '.gitignore'), 'utf8')).toBe('node_modules/\n');
    // directory is created behind the scenes
    expect((await fs.stat(path.join(tmpRoot, '.story-pilot'))).isDirectory()).toBe(true);
  });

  it('creates no .gitignore when absent', async () => {
    await writeProjectSelfCheckPrompt(tmpRoot, '检查');
    await expect(fs.access(path.join(tmpRoot, '.gitignore'))).rejects.toThrow();
  });

  it('overwrites an existing override', async () => {
    await writeProjectSelfCheckPrompt(tmpRoot, '旧内容');
    await writeProjectSelfCheckPrompt(tmpRoot, '新内容');
    expect(readProjectSelfCheckPrompt(tmpRoot)).toBe('新内容');
  });

  it('rejects empty or non-string prompts', async () => {
    await expect(writeProjectSelfCheckPrompt(tmpRoot, '')).rejects.toThrow('自检提示词不能为空');
    await expect(writeProjectSelfCheckPrompt(tmpRoot, '  \r\n\t ')).rejects.toThrow('自检提示词不能为空');
    await expect(writeProjectSelfCheckPrompt(tmpRoot, null)).rejects.toThrow('自检提示词不能为空');
    await expect(fs.access(path.join(tmpRoot, '.story-pilot', 'self-check.md'))).rejects.toThrow();
  });

  it('treats a whitespace-only project file as inheriting (null)', async () => {
    await fs.mkdir(path.join(tmpRoot, '.story-pilot'), { recursive: true });
    await fs.writeFile(path.join(tmpRoot, '.story-pilot', 'self-check.md'), '  \r\n\t ', 'utf8');
    expect(readProjectSelfCheckPrompt(tmpRoot)).toBeNull();
  });

  it('never throws for unreadable project overrides', async () => {
    // directory in place of the file -> EISDIR
    await fs.mkdir(path.join(tmpRoot, '.story-pilot', 'self-check.md'), { recursive: true });
    expect(readProjectSelfCheckPrompt(tmpRoot)).toBeNull();
  });

  it('removes the override and tolerates a missing file', async () => {
    await writeProjectSelfCheckPrompt(tmpRoot, '检查');
    await removeProjectSelfCheckPrompt(tmpRoot);
    await expect(fs.access(path.join(tmpRoot, '.story-pilot', 'self-check.md'))).rejects.toThrow();
    await expect(removeProjectSelfCheckPrompt(tmpRoot)).resolves.toBeUndefined();
  });

  it('tolerates ENOTDIR when the project path is a file', async () => {
    const file = path.join(tmpRoot, 'not-a-dir');
    await fs.writeFile(file, 'x', 'utf8');
    await expect(removeProjectSelfCheckPrompt(file)).resolves.toBeUndefined();
    expect(readProjectSelfCheckPrompt(file)).toBeNull();
  });
});

describe('resolveSelfCheckBaseline', () => {
  it('falls back to builtin with default rounds', () => {
    const baseline = resolveSelfCheckBaseline({ state: {}, projectPath: tmpRoot });
    const builtin = getBuiltinSelfCheckPrompt();
    expect(baseline).toEqual({
      source: 'builtin',
      projectPrompt: null,
      globalPrompt: null,
      builtinPrompt: builtin,
      promptSha256: sha256Hex(builtin),
      maxRounds: 3,
    });
  });

  it('uses custom global prompt when present', () => {
    const state = { settings: { globalSelfCheckPrompt: '  检查全局  \r\n', selfCheckMaxRounds: 5 } };
    const baseline = resolveSelfCheckBaseline({ state, projectPath: tmpRoot });
    expect(baseline.source).toBe('global');
    expect(baseline.projectPrompt).toBeNull();
    expect(baseline.globalPrompt).toBe('检查全局');
    expect(baseline.promptSha256).toBe(sha256Hex('检查全局'));
    expect(baseline.maxRounds).toBe(5);
  });

  it('project override beats global custom and builtin', async () => {
    const state = { settings: { globalSelfCheckPrompt: '全局自定义', selfCheckMaxRounds: 4 } };
    await writeProjectSelfCheckPrompt(tmpRoot, '项目覆盖');
    const baseline = resolveSelfCheckBaseline({ state, projectPath: tmpRoot });
    expect(baseline.source).toBe('project');
    expect(baseline.projectPrompt).toBe('项目覆盖');
    expect(baseline.globalPrompt).toBe('全局自定义');
    expect(baseline.promptSha256).toBe(sha256Hex('项目覆盖'));
  });

  it('whitespace-only project file inherits global / builtin', async () => {
    await writeProjectSelfCheckPrompt(tmpRoot, '项目覆盖');
    await fs.writeFile(path.join(tmpRoot, '.story-pilot', 'self-check.md'), ' \n ', 'utf8');
    const state = { settings: { globalSelfCheckPrompt: '全局自定义' } };
    const baseline = resolveSelfCheckBaseline({ state, projectPath: tmpRoot });
    expect(baseline.source).toBe('global');
    expect(baseline.projectPrompt).toBeNull();
    expect(baseline.promptSha256).toBe(sha256Hex('全局自定义'));
  });

  it('clamps maxRounds between 1 and 10 and accepts numeric strings', () => {
    const state = { settings: { selfCheckMaxRounds: 7 } };
    expect(resolveSelfCheckBaseline({ state, projectPath: tmpRoot, maxRounds: 0 }).maxRounds).toBe(1);
    expect(resolveSelfCheckBaseline({ state, projectPath: tmpRoot, maxRounds: -3 }).maxRounds).toBe(1);
    expect(resolveSelfCheckBaseline({ state, projectPath: tmpRoot, maxRounds: 99 }).maxRounds).toBe(10);
    expect(resolveSelfCheckBaseline({ state, projectPath: tmpRoot, maxRounds: 4 }).maxRounds).toBe(4);
    expect(resolveSelfCheckBaseline({ state, projectPath: tmpRoot, maxRounds: '6' }).maxRounds).toBe(6);
    expect(resolveSelfCheckBaseline({ state, projectPath: tmpRoot, maxRounds: 2.9 }).maxRounds).toBe(2);
    expect(resolveSelfCheckBaseline({ state, projectPath: tmpRoot, maxRounds: 'abc' }).maxRounds).toBe(7);
    expect(resolveSelfCheckBaseline({ state, projectPath: tmpRoot, maxRounds: NaN }).maxRounds).toBe(7);
    expect(resolveSelfCheckBaseline({ state, projectPath: tmpRoot, maxRounds: null }).maxRounds).toBe(7);
  });

  it('clamps the state default and falls back when state settings are missing or invalid', () => {
    expect(
      resolveSelfCheckBaseline({ state: { settings: { selfCheckMaxRounds: 20 } }, projectPath: tmpRoot }).maxRounds,
    ).toBe(10);
    expect(
      resolveSelfCheckBaseline({ state: { settings: { selfCheckMaxRounds: 0 } }, projectPath: tmpRoot }).maxRounds,
    ).toBe(1);
    expect(
      resolveSelfCheckBaseline({ state: { settings: { selfCheckMaxRounds: 'oops' } }, projectPath: tmpRoot }).maxRounds,
    ).toBe(3);
    expect(resolveSelfCheckBaseline({ state: null, projectPath: tmpRoot }).maxRounds).toBe(3);
    expect(resolveSelfCheckBaseline({}).maxRounds).toBe(3);
    expect(
      resolveSelfCheckBaseline({
        state: { settings: { selfCheckMaxRounds: 5 } },
        projectPath: tmpRoot,
        maxRounds: '   ',
      }).maxRounds,
    ).toBe(5);
  });

  it('produces a stable sha256 for the same effective prompt', async () => {
    await writeProjectSelfCheckPrompt(tmpRoot, '同一份自检');
    const first = resolveSelfCheckBaseline({ state: {}, projectPath: tmpRoot });
    const second = resolveSelfCheckBaseline({ state: {}, projectPath: tmpRoot });
    expect(first.promptSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(first.promptSha256).toBe(second.promptSha256);
    expect(first.promptSha256).toBe(sha256Hex('同一份自检'));
    expect(first.source).toBe('project');
  });

  it('works without a project path', () => {
    const baseline = resolveSelfCheckBaseline({ state: {}, projectPath: null });
    expect(baseline.source).toBe('builtin');
    expect(baseline.projectPrompt).toBeNull();
  });
});

describe('resolveTaskSelfCheckPrompt', () => {
  it('task-level prompt wins over the baseline', () => {
    const baseline = {
      source: 'project',
      projectPrompt: '项目提示词',
      globalPrompt: '全局提示词',
      builtinPrompt: '内置提示词',
    };
    const resolved = resolveTaskSelfCheckPrompt({ taskPrompt: '  任务级提示  \r\n第二行 ', baseline });
    expect(resolved.source).toBe('task');
    expect(resolved.prompt).toBe('任务级提示\n第二行');
    expect(resolved.promptSha256).toBe(sha256Hex('任务级提示\n第二行'));
  });

  it('falls back to project prompt and source', () => {
    const baseline = {
      source: 'project',
      projectPrompt: '项目提示词',
      globalPrompt: '全局提示词',
      builtinPrompt: '内置提示词',
    };
    for (const taskPrompt of [undefined, null, '', '   \r\n\t']) {
      const resolved = resolveTaskSelfCheckPrompt({ taskPrompt, baseline });
      expect(resolved).toEqual({
        prompt: '项目提示词',
        source: 'project',
        promptSha256: sha256Hex('项目提示词'),
      });
    }
  });

  it('falls back to global, then builtin', () => {
    const globalBaseline = { projectPrompt: null, globalPrompt: '全局提示词', builtinPrompt: '内置提示词' };
    expect(resolveTaskSelfCheckPrompt({ taskPrompt: null, baseline: globalBaseline })).toEqual({
      prompt: '全局提示词',
      source: 'global',
      promptSha256: sha256Hex('全局提示词'),
    });
    const builtinBaseline = { projectPrompt: null, globalPrompt: null, builtinPrompt: '内置提示词' };
    expect(resolveTaskSelfCheckPrompt({ taskPrompt: null, baseline: builtinBaseline })).toEqual({
      prompt: '内置提示词',
      source: 'builtin',
      promptSha256: sha256Hex('内置提示词'),
    });
  });

  it('tolerates a missing baseline and empty builtin', () => {
    const builtin = getBuiltinSelfCheckPrompt();
    const resolved = resolveTaskSelfCheckPrompt({ taskPrompt: null });
    expect(resolved).toEqual({
      prompt: builtin,
      source: 'builtin',
      promptSha256: sha256Hex(builtin),
    });
    const noBuiltin = resolveTaskSelfCheckPrompt({
      taskPrompt: '',
      baseline: { projectPrompt: '', globalPrompt: '  ', builtinPrompt: '' },
    });
    expect(noBuiltin.prompt).toBe(builtin);
    expect(noBuiltin.source).toBe('builtin');
  });

  it('ignores baseline.source and recomputes from the prompts', () => {
    const resolved = resolveTaskSelfCheckPrompt({
      taskPrompt: null,
      baseline: { source: 'project', projectPrompt: null, globalPrompt: '全局提示词', builtinPrompt: '内置' },
    });
    expect(resolved.source).toBe('global');
  });

  it('is deterministic for equal inputs', () => {
    const baseline = {
      projectPrompt: null,
      globalPrompt: null,
      builtinPrompt: getBuiltinSelfCheckPrompt(),
    };
    const a = resolveTaskSelfCheckPrompt({ taskPrompt: '', baseline });
    const b = resolveTaskSelfCheckPrompt({ taskPrompt: undefined, baseline });
    expect(a).toEqual(b);
    expect(a.promptSha256).toBe(sha256Hex(getBuiltinSelfCheckPrompt()));
  });
});
