import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { randomId, randomRequestId, parseWorkItemId, parseFeishuWorkItemUrl } from '../../src/host/util/ids.js';
import { createSerialQueue, sleep } from '../../src/host/util/lock.js';
import { pathExists, ensureDir, readJsonSafe, writeJsonAtomic, writeTextAtomic } from '../../src/host/util/jsonfile.js';
import { makeTempDir } from './helpers.js';

describe('util/ids', () => {
  it('generates prefixed random ids', () => {
    expect(randomId()).toMatch(/^id-[a-f0-9]{8}$/);
    expect(randomId('project')).toMatch(/^project-[a-f0-9]{8}$/);
    expect(randomRequestId()).toMatch(/^fsp-[a-z0-9]+-[a-f0-9]{8}$/);
    expect(randomId()).not.toBe(randomId());
  });

  it('parses work item ids from raw strings and URLs', () => {
    expect(parseWorkItemId(null)).toBeNull();
    expect(parseWorkItemId(undefined)).toBeNull();
    expect(parseWorkItemId('no digits here')).toBeNull();
    expect(parseWorkItemId('12345')).toBeNull();
    expect(parseWorkItemId('  #712374811 ')).toBe('712374811');
    expect(parseWorkItemId(712374811)).toBe('712374811');
  });

  it('parses Feishu work item URLs with and without a detail segment', () => {
    expect(parseFeishuWorkItemUrl('')).toBeNull();
    expect(parseFeishuWorkItemUrl('   ')).toBeNull();
    expect(parseFeishuWorkItemUrl('abc')).toBeNull();
    expect(parseFeishuWorkItemUrl('712374811')).toEqual({
      workItemId: '712374811',
      projectKey: null,
      journey: 'story',
    });
    expect(parseFeishuWorkItemUrl('https://project.feishu.cn/chapanda_project/story/detail/712374811')).toEqual({
      workItemId: '712374811',
      projectKey: 'chapanda_project',
      journey: 'story',
    });
    expect(parseFeishuWorkItemUrl('https://project.feishu.cn/chapanda_project/issue/detail/712374812?x=1')).toEqual({
      workItemId: '712374812',
      projectKey: 'chapanda_project',
      journey: 'issue',
    });
    // A URL without a detail segment still yields the project key.
    expect(parseFeishuWorkItemUrl('https://project.feishu.cn/chapanda_project/712374813')).toEqual({
      workItemId: '712374813',
      projectKey: 'chapanda_project',
      journey: 'story',
    });
    // Percent-encoded project key segment is decoded.
    expect(parseFeishuWorkItemUrl('https://x.test/%E5%B0%8F%E7%BB%84/story/detail/712374814')?.projectKey).toBe('小组');
  });
});

describe('util/lock', () => {
  it('serializes tasks in order and keeps running after a failure', async () => {
    const enqueue = createSerialQueue();
    const order = [];
    const first = enqueue(async () => {
      order.push('a-start');
      await sleep(15);
      order.push('a-end');
      return 'a';
    });
    const second = enqueue(async () => {
      order.push('b');
      throw new Error('b failed');
    });
    const third = enqueue(async () => {
      order.push('c');
      return 'c';
    });
    expect(await first).toBe('a');
    await expect(second).rejects.toThrow('b failed');
    expect(await third).toBe('c');
    expect(order).toEqual(['a-start', 'a-end', 'b', 'c']);
  });

  it('sleep clamps invalid or negative durations', async () => {
    const start = Date.now();
    await sleep(0);
    await sleep(-5);
    await sleep('not a number');
    expect(Date.now() - start).toBeLessThan(500);
  });
});

describe('util/jsonfile', () => {
  it('checks paths and creates directories', async () => {
    const base = await makeTempDir('fsp-json-');
    const dir = path.join(base, 'a', 'b');
    expect(await pathExists(dir)).toBe(false);
    await ensureDir(dir);
    expect(await pathExists(dir)).toBe(true);
    await ensureDir(dir); // idempotent
  });

  it('writes JSON atomically and reads it back', async () => {
    const base = await makeTempDir('fsp-json-write-');
    const file = path.join(base, 'nested', 'data.json');
    await writeJsonAtomic(file, { hello: '世界', n: 1 });
    const text = await fs.readFile(file, 'utf8');
    expect(text).toContain('"hello": "世界"');
    expect(text.endsWith('\n')).toBe(true);
    expect((await readJsonSafe(file)).data).toEqual({ hello: '世界', n: 1 });

    const modeFile = path.join(base, 'mode.json');
    await writeJsonAtomic(modeFile, { ok: true }, { mode: 0o600 });
    expect((await readJsonSafe(modeFile)).data).toEqual({ ok: true });

    const textFile = path.join(base, 'nested2', 'note.md');
    await writeTextAtomic(textFile, 'hello\n');
    expect(await fs.readFile(textFile, 'utf8')).toBe('hello\n');
  });

  it('reports missing, empty and corrupt files without throwing', async () => {
    const base = await makeTempDir('fsp-json-read-');
    const missing = path.join(base, 'missing.json');
    expect(await readJsonSafe(missing)).toEqual({ data: undefined, missing: true, corrupt: false });

    const empty = path.join(base, 'empty.json');
    await fs.writeFile(empty, '   ', 'utf8');
    expect(await readJsonSafe(empty)).toMatchObject({ missing: true, corrupt: false });

    const corrupt = path.join(base, 'corrupt.json');
    await fs.writeFile(corrupt, '{not json', 'utf8');
    const withBackup = await readJsonSafe(corrupt);
    expect(withBackup).toMatchObject({ missing: false, corrupt: true, data: undefined });
    expect(withBackup.error).toBeTruthy();
    expect(withBackup.backupPath).toBeTruthy();
    expect(await fs.readFile(withBackup.backupPath, 'utf8')).toBe('{not json');
    const files = await fs.readdir(base);
    expect(files.some((name) => name.includes('corrupt.json.corrupt-'))).toBe(true);

    const noBackup = await readJsonSafe(corrupt, { backupCorrupt: false });
    expect(noBackup.corrupt).toBe(true);
    expect(noBackup.backupPath).toBeUndefined();
  });

  it('rethrows unexpected read errors (e.g. a directory)', async () => {
    const base = await makeTempDir('fsp-json-dir-');
    await expect(readJsonSafe(base)).rejects.toBeTruthy();
  });

  it('rejects when the target cannot be replaced', async () => {
    const base = await makeTempDir('fsp-json-fail-');
    const targetDir = path.join(base, 'target-dir');
    await fs.mkdir(targetDir, { recursive: true });
    await expect(writeJsonAtomic(targetDir, { a: 1 })).rejects.toBeTruthy();
    // No temporary files are left behind.
    const leftovers = (await fs.readdir(base)).filter((name) => name.endsWith('.tmp'));
    expect(leftovers).toEqual([]);
    await expect(writeTextAtomic(targetDir, 'x')).rejects.toBeTruthy();
  });
});
