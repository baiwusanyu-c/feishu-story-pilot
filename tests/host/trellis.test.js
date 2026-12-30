// @vitest-environment node
import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { TrellisProbe, createTrellisProbe } from '../../src/host/trellis.js';
import { makeTempDir } from './helpers.js';

/** Create a project tree with the requested Trellis pieces. */
async function seedProject({ trellis = true, startSkill = true, finishSkill = true, taskScript = true } = {}) {
  const root = await makeTempDir('fsp-trellis-');
  if (trellis) await fs.mkdir(path.join(root, '.trellis'), { recursive: true });
  if (startSkill) await fs.mkdir(path.join(root, '.dsh', 'skills', 'trellis-start'), { recursive: true });
  if (finishSkill) await fs.mkdir(path.join(root, '.dsh', 'skills', 'trellis-finish-work'), { recursive: true });
  if (taskScript) {
    await fs.mkdir(path.join(root, '.trellis', 'scripts'), { recursive: true });
    await fs.writeFile(path.join(root, '.trellis', 'scripts', 'task.py'), 'print("help")\n', 'utf8');
  }
  return root;
}

function makeExec({ version = '0.6.17', versionFail = false, taskHelpFail = false, versionText = null } = {}) {
  const calls = [];
  const exec = async (file, args) => {
    calls.push({ file, args });
    const key = `${file} ${args.join(' ')}`;
    if (args.includes('--version')) {
      if (versionFail) {
        const error = new Error('not found');
        error.code = 'ENOENT';
        throw error;
      }
      return { stdout: versionText ?? `trellis ${version}\n`, stderr: '' };
    }
    if (args.length && String(args[0]).endsWith('task.py')) {
      if (taskHelpFail) {
        const error = new Error('task failed');
        error.stderr = 'boom from task.py';
        throw error;
      }
      return { stdout: 'usage: task.py ...', stderr: '' };
    }
    const error = new Error(`unexpected exec ${key}`);
    error.code = 127;
    throw error;
  };
  return { exec, calls };
}

describe('TrellisProbe.probe', () => {
  it('passes when .trellis, skill views, task.py and the CLI are available', async () => {
    const root = await seedProject();
    const { exec } = makeExec();
    const probe = new TrellisProbe({ execFileImpl: exec });
    const result = await probe.probe(root);
    expect(result).toMatchObject({ ok: true, version: '0.6.17', versionMatches: true, warnings: [], missing: [] });
    expect(result.checks).toEqual({ trellisDir: true, startSkill: true, finishSkill: true, taskHelp: true, cli: true });
  });

  it('lists every missing piece for an uninitialized project', async () => {
    const root = await makeTempDir('fsp-trellis-empty-');
    const { exec } = makeExec({ versionFail: true });
    const result = await new TrellisProbe({ execFileImpl: exec }).probe(root);
    expect(result.ok).toBe(false);
    expect(result.checks).toEqual({
      trellisDir: false,
      startSkill: false,
      finishSkill: false,
      taskHelp: false,
      cli: false,
    });
    expect(result.missing.join('\n')).toContain('未找到 .trellis/ 目录');
    expect(result.missing.join('\n')).toContain('trellis-start');
    expect(result.missing.join('\n')).toContain('trellis CLI 不可用');
    expect(result.warnings.join('\n')).toContain('trellis-finish-work');
  });

  it('reports a failing task.py with the last stderr line', async () => {
    const root = await seedProject();
    const { exec } = makeExec({ taskHelpFail: true });
    const result = await new TrellisProbe({ execFileImpl: exec }).probe(root);
    expect(result.ok).toBe(false);
    expect(result.checks.taskHelp).toBe(false);
    expect(result.missing.join('\n')).toContain('task.py --help 运行失败');
    expect(result.missing.join('\n')).toContain('boom from task.py');
  });

  it('keeps ok=true when only trellis-finish-work is missing (warning only)', async () => {
    const root = await seedProject({ finishSkill: false });
    const { exec } = makeExec();
    const result = await new TrellisProbe({ execFileImpl: exec }).probe(root);
    expect(result.ok).toBe(true);
    expect(result.checks.finishSkill).toBe(false);
    expect(result.warnings.join('\n')).toContain('trellis-finish-work');
  });

  it('warns on a version mismatch and when the version cannot be parsed', async () => {
    const root = await seedProject();
    const mismatch = await new TrellisProbe({ execFileImpl: makeExec({ version: '0.5.0' }).exec }).probe(root);
    expect(mismatch.ok).toBe(true);
    expect(mismatch.version).toBe('0.5.0');
    expect(mismatch.versionMatches).toBe(false);
    expect(mismatch.warnings.join('\n')).toContain('0.5.0');
    expect(mismatch.warnings.join('\n')).toContain('0.6.17');

    const weird = await new TrellisProbe({
      execFileImpl: makeExec({ versionText: 'trellis unknown-build\n' }).exec,
    }).probe(root);
    expect(weird.version).toBeNull();
    expect(weird.warnings.join('\n')).toContain('未识别到版本号');
  });

  it('accepts skill views in any of the generated platform folders', async () => {
    const root = await makeTempDir('fsp-trellis-views-');
    await fs.mkdir(path.join(root, '.trellis'), { recursive: true });
    await fs.mkdir(path.join(root, '.claude', 'skills', 'trellis-start'), { recursive: true });
    await fs.mkdir(path.join(root, '.agents', 'skills', 'trellis-finish-work'), { recursive: true });
    await fs.mkdir(path.join(root, '.trellis', 'scripts'), { recursive: true });
    await fs.writeFile(path.join(root, '.trellis', 'scripts', 'task.py'), '', 'utf8');
    const result = await new TrellisProbe({ execFileImpl: makeExec().exec }).probe(root);
    expect(result.checks.startSkill).toBe(true);
    expect(result.checks.finishSkill).toBe(true);
    expect(result.ok).toBe(true);
  });

  it('treats a non-directory .trellis path as missing', async () => {
    const root = await makeTempDir('fsp-trellis-file-');
    await fs.writeFile(path.join(root, '.trellis'), 'file', 'utf8');
    const result = await new TrellisProbe({ execFileImpl: makeExec().exec }).probe(root);
    expect(result.checks.trellisDir).toBe(false);
    expect(result.ok).toBe(false);
  });

  it('provides gate() as an alias and createTrellisProbe factory', async () => {
    const root = await seedProject();
    const probe = createTrellisProbe({ execFileImpl: makeExec().exec });
    expect(probe).toBeInstanceOf(TrellisProbe);
    expect((await probe.gate(root)).ok).toBe(true);
    // Probe never throws for a missing project path.
    const missing = await probe.probe(path.join(root, 'no-such-dir'));
    expect(missing.ok).toBe(false);
  });

  it('handles a null/empty path without throwing', async () => {
    const probe = new TrellisProbe({ execFileImpl: makeExec().exec });
    const result = await probe.probe(null);
    expect(result.ok).toBe(false);
  });
});
