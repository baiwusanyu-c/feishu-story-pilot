// @vitest-environment node
import { beforeAll, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  GitOps,
  GitError,
  parseNameStatusZ,
  isValidCommitEmail,
  createGitOps,
  samePath,
  isInside,
} from '../../src/host/git.js';
import { StoryPilotError } from '../../src/host/errors.js';

/** Build a fake execFileImpl from ordered route rules. */
function createExec(routes) {
  const calls = [];
  const exec = async (file, args, options) => {
    calls.push({ file, args, options });
    const key = args.join(' ');
    for (const route of routes) {
      const matched =
        typeof route.match === 'function'
          ? route.match({ file, args, key })
          : route.match instanceof RegExp
            ? route.match.test(key)
            : key.includes(route.match);
      if (!matched) continue;
      if (route.fail) {
        const error = new Error(route.stderr || 'command failed');
        error.code = route.code ?? 1;
        error.stdout = route.stdout ?? '';
        error.stderr = route.stderr ?? 'command failed';
        throw error;
      }
      return { stdout: route.stdout ?? '', stderr: route.stderr ?? '' };
    }
    const error = new Error(`unexpected exec: ${file} ${key}`);
    error.stderr = error.message;
    error.code = 127;
    throw error;
  };
  return { exec, calls };
}

async function makeTempDir(prefix = 'fsp-git-') {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

function caught(fn) {
  try {
    fn();
  } catch (error) {
    return error;
  }
  return null;
}

const FS_ROOT = path.parse(process.cwd()).root;

describe('parseNameStatusZ', () => {
  it('parses added/modified/deleted, renames and copies from -z output', () => {
    const zOutput =
      'M\0src/a.ts\0A\0tests/a.test.ts\0D\0src/removed.ts\0R100\0src/old.ts\0src/new.ts\0C100\0src/base.ts\0src/copy.ts\0';
    expect(parseNameStatusZ(zOutput)).toEqual([
      { status: 'M', path: 'src/a.ts' },
      { status: 'A', path: 'tests/a.test.ts' },
      { status: 'D', path: 'src/removed.ts' },
      { status: 'R100', path: 'src/new.ts', oldPath: 'src/old.ts' },
      { status: 'C100', path: 'src/copy.ts', oldPath: 'src/base.ts' },
    ]);
  });

  it('keeps spaces/unicode and skips empty or truncated records', () => {
    expect(parseNameStatusZ('A\0docs/a file with space.md\0M\0src/中文.ts\0')).toEqual([
      { status: 'A', path: 'docs/a file with space.md' },
      { status: 'M', path: 'src/中文.ts' },
    ]);
    expect(parseNameStatusZ('')).toEqual([]);
    expect(parseNameStatusZ(null)).toEqual([]);
    expect(parseNameStatusZ('M\0')).toEqual([]);
    expect(parseNameStatusZ('R100\0only-old\0')).toEqual([]);
    expect(parseNameStatusZ('\nM\0x\0')).toEqual([{ status: 'M', path: 'x' }]);
  });
});

describe('isValidCommitEmail', () => {
  it('accepts real mailboxes and rejects malformed or story-pilot placeholder emails', () => {
    expect(isValidCommitEmail('chenzhihui@chabaidao.com')).toBe(true);
    expect(isValidCommitEmail(' dev@example.co ')).toBe(true);
    expect(isValidCommitEmail('story-pilot@example.com')).toBe(false);
    expect(isValidCommitEmail('STORY_PILOT@example.com')).toBe(false);
    expect(isValidCommitEmail('storypilot@example.com')).toBe(false);
    expect(isValidCommitEmail('story.pilot@example.com')).toBe(false);
    expect(isValidCommitEmail('')).toBe(false);
    expect(isValidCommitEmail('not-an-email')).toBe(false);
    expect(isValidCommitEmail('a@b')).toBe(false);
    expect(isValidCommitEmail('a b@c.com')).toBe(false);
    expect(isValidCommitEmail(null)).toBe(false);
  });
});

describe('samePath / isInside', () => {
  it('compares resolved paths and strictly-contained directories', () => {
    const base = path.join(FS_ROOT, 'work', 'demo', 'wt');
    expect(samePath(base, base + path.sep)).toBe(true);
    expect(samePath(path.join(base, 'a'), path.join(base, 'b'))).toBe(false);
    const root = path.join(FS_ROOT, 'work', 'root');
    expect(isInside(root, path.join(root, 'sub'))).toBe(true);
    expect(isInside(root, root)).toBe(false);
    expect(isInside(root, path.resolve(root, '..', 'other'))).toBe(false);
  });
});

describe('GitOps probe', () => {
  it('parses toplevel, remote, branches, current branch and dirty status for a yunxiao workspace', async () => {
    const repoDir = await makeTempDir();
    const { exec, calls } = createExec([
      { match: 'rev-parse --show-toplevel', stdout: `${repoDir}\n` },
      {
        match: 'remote get-url origin',
        stdout: 'https://codeup.aliyun.com/6489c0a1d2963c5649be4bc5/bigdata/Frontend/demo-app.git\n',
      },
      { match: 'ls-remote --heads origin', stdout: 'abc\trefs/heads/main\ndef\trefs/heads/feature/x\n' },
      { match: 'symbolic-ref --quiet --short refs/remotes/origin/HEAD', stdout: 'origin/main\n' },
      { match: 'rev-parse --abbrev-ref HEAD', stdout: 'feature/x\n' },
      { match: 'status --porcelain', stdout: ' M src/a.ts\n?? src/new.ts\n' },
    ]);
    const git = new GitOps({ execFileImpl: exec });
    const probe = await git.probe(repoDir);
    expect(probe).toMatchObject({
      path: path.resolve(repoDir),
      toplevel: path.resolve(repoDir),
      title: path.basename(repoDir),
      defaultBranch: 'main',
      currentBranch: 'feature/x',
      remoteHost: 'codeup.aliyun.com',
      platform: 'yunxiao',
      org: '6489c0a1d2963c5649be4bc5',
      repo: 'bigdata/Frontend/demo-app',
      dirty: true,
      warnings: [],
    });
    expect(probe.remoteUrl).toBe('https://codeup.aliyun.com/6489c0a1d2963c5649be4bc5/bigdata/Frontend/demo-app.git');
    expect(probe.branches).toEqual(['main', 'feature/x']);
    expect(probe.dirtySummary).toContain('2 个未提交改动');
    expect(probe.dirtySummary).toContain('src/a.ts');
    expect(probe.dirtySummary).toContain('src/new.ts');
    expect(calls[0].file).toBe('git');
    expect(calls[0].args).toEqual(['-C', path.resolve(repoDir), 'rev-parse', '--show-toplevel']);
    expect(calls.every((c) => Array.isArray(c.args))).toBe(true);
  });

  it('probes a github remote and maps it to platform github without an org', async () => {
    const repoDir = await makeTempDir();
    const { exec } = createExec([
      { match: 'rev-parse --show-toplevel', stdout: `${repoDir}\n` },
      { match: 'remote get-url origin', stdout: 'git@github.com:acme/demo-app.git\n' },
      { match: 'ls-remote --heads origin', stdout: 'abc\trefs/heads/main\n' },
      { match: 'symbolic-ref --quiet --short refs/remotes/origin/HEAD', stdout: 'origin/main\n' },
      { match: 'rev-parse --abbrev-ref HEAD', stdout: 'main\n' },
      { match: 'status --porcelain', stdout: '' },
    ]);
    const probe = await new GitOps({ execFileImpl: exec }).probe(repoDir);
    expect(probe).toMatchObject({
      platform: 'github',
      remoteHost: 'github.com',
      org: null,
      repo: 'acme/demo-app',
      defaultBranch: 'main',
      currentBranch: 'main',
      dirty: false,
      dirtySummary: null,
    });
    expect(probe.warnings).toEqual([]);
  });

  it('probes without origin: local branches, null branch, clean status and warnings', async () => {
    const repoDir = await makeTempDir();
    const { exec, calls } = createExec([
      { match: 'rev-parse --show-toplevel', stdout: `${repoDir}\n` },
      { match: 'remote get-url origin', fail: true },
      { match: 'config --get remote.origin.url', fail: true },
      { match: 'remote -v', fail: true },
      { match: 'ls-remote --heads origin', fail: true },
      { match: 'for-each-ref --format=%(refname:short) refs/heads', stdout: 'feature/local\n' },
      { match: 'symbolic-ref --quiet --short refs/remotes/origin/HEAD', fail: true },
      { match: 'ls-remote --symref origin HEAD', fail: true },
      { match: 'rev-parse --abbrev-ref HEAD', fail: true },
      { match: 'status --porcelain', fail: true },
    ]);
    const probe = await new GitOps({ execFileImpl: exec }).probe(repoDir);
    expect(probe).toMatchObject({
      defaultBranch: 'feature/local',
      currentBranch: null,
      remoteUrl: '',
      remoteHost: '',
      platform: 'unsupported',
      org: null,
      repo: null,
      branches: ['feature/local'],
      dirty: false,
      dirtySummary: null,
    });
    expect(probe.warnings).toEqual(['仓库没有 origin 远端；无法 push 或创建 MR/PR']);
    expect(calls.some((c) => c.args.includes('for-each-ref'))).toBe(true);
  });

  it('warns about an unsupported remote host', async () => {
    const repoDir = await makeTempDir();
    const { exec } = createExec([
      { match: 'rev-parse --show-toplevel', stdout: `${repoDir}\n` },
      { match: 'remote get-url origin', stdout: 'https://git.example.com/team/project.git\n' },
      { match: 'ls-remote --heads origin', stdout: '' },
      { match: 'symbolic-ref --quiet --short refs/remotes/origin/HEAD', fail: true },
      { match: 'ls-remote --symref origin HEAD', fail: true },
      { match: 'rev-parse --abbrev-ref HEAD', stdout: 'main\n' },
      { match: 'status --porcelain', stdout: '' },
    ]);
    const probe = await new GitOps({ execFileImpl: exec }).probe(repoDir);
    expect(probe.platform).toBe('unsupported');
    expect(probe.defaultBranch).toBe('main');
    expect(probe.warnings).toEqual(['不支持的远端主机：git.example.com']);
  });

  it('warns about an unparsable remote and summarises more than three dirty entries', async () => {
    const repoDir = await makeTempDir();
    const { exec } = createExec([
      { match: 'rev-parse --show-toplevel', stdout: `${repoDir}\n` },
      { match: 'remote get-url origin', stdout: 'not a url\n' },
      { match: 'ls-remote --heads origin', stdout: '' },
      { match: 'symbolic-ref --quiet --short refs/remotes/origin/HEAD', fail: true },
      { match: 'ls-remote --symref origin HEAD', fail: true },
      { match: 'rev-parse --abbrev-ref HEAD', stdout: 'main\n' },
      { match: 'status --porcelain', stdout: '?? \n M a.ts\n M b.ts\n M c.ts\n' },
    ]);
    const probe = await new GitOps({ execFileImpl: exec }).probe(repoDir);
    expect(probe.platform).toBe('unsupported');
    expect(probe.warnings).toEqual(['不支持的远端主机：未知']);
    expect(probe.dirty).toBe(true);
    expect(probe.dirtySummary).toBe('4 个未提交改动：??、a.ts、b.ts 等');
  });

  it('rejects a missing path, a file, and a non-git directory', async () => {
    const base = await makeTempDir();
    const file = path.join(base, 'not-a-dir.txt');
    await fs.writeFile(file, 'x');
    const git = new GitOps({ execFileImpl: createExec([]).exec });
    await expect(git.probe(path.join(base, 'missing'))).rejects.toMatchObject({ code: 'invalid_path' });
    await expect(git.probe(file)).rejects.toMatchObject({ code: 'invalid_path' });
    const notGit = createExec([
      { match: 'rev-parse --show-toplevel', fail: true, stderr: 'fatal: not a git repository' },
    ]);
    await expect(new GitOps({ execFileImpl: notGit.exec }).probe(base)).rejects.toMatchObject({
      code: 'not_git_repo',
    });
    await expect(new GitOps({ execFileImpl: notGit.exec }).probe(undefined)).rejects.toMatchObject({
      code: 'not_git_repo',
    });
  });

  it('remoteUrlOf falls back to config and remote -v output', async () => {
    const repoDir = await makeTempDir();
    const viaConfig = createExec([
      { match: 'remote get-url origin', fail: true },
      { match: 'config --get remote.origin.url', stdout: 'https://codeup.aliyun.com/org/repo.git\n' },
    ]);
    expect(await new GitOps({ execFileImpl: viaConfig.exec }).remoteUrlOf(repoDir)).toBe(
      'https://codeup.aliyun.com/org/repo.git',
    );
    const viaRemoteV = createExec([
      { match: 'remote get-url origin', fail: true },
      { match: 'config --get remote.origin.url', fail: true },
      {
        match: 'remote -v',
        stdout: 'origin\thttps://github.com/acme/demo.git (fetch)\norigin\thttps://github.com/acme/demo.git (push)\n',
      },
    ]);
    expect(await new GitOps({ execFileImpl: viaRemoteV.exec }).remoteUrlOf(repoDir)).toBe(
      'https://github.com/acme/demo.git',
    );
    const none = createExec([
      { match: 'remote get-url origin', fail: true },
      { match: 'config --get remote.origin.url', fail: true },
      { match: 'remote -v', fail: true },
    ]);
    expect(await new GitOps({ execFileImpl: none.exec }).remoteUrlOf(repoDir)).toBe('');
    const viaPlainLine = createExec([
      { match: 'remote get-url origin', fail: true },
      { match: 'config --get remote.origin.url', fail: true },
      { match: 'remote -v', stdout: 'origin\thttps://github.com/acme/plain.git\n' },
    ]);
    expect(await new GitOps({ execFileImpl: viaPlainLine.exec }).remoteUrlOf(repoDir)).toBe(
      'https://github.com/acme/plain.git',
    );
    const malformed = createExec([
      { match: 'remote get-url origin', fail: true },
      { match: 'config --get remote.origin.url', fail: true },
      { match: 'remote -v', stdout: 'origin\n' },
    ]);
    expect(await new GitOps({ execFileImpl: malformed.exec }).remoteUrlOf(repoDir)).toBe('');
  });

  it('lsRemoteHeads / remoteBranchExists / branchExists / defaultBranchOf work and fall back', async () => {
    const repoDir = await makeTempDir();
    const { exec, calls } = createExec([
      { match: 'ls-remote --heads origin refs/heads/feature/x', stdout: 'abc\trefs/heads/feature/x\n' },
      { match: 'ls-remote --heads origin refs/heads/missing', stdout: '' },
      { match: 'ls-remote --heads origin', stdout: 'abc\trefs/heads/main\ndef\trefs/heads/feature/x\n' },
      { match: 'symbolic-ref --quiet --short refs/remotes/origin/HEAD', fail: true },
      { match: 'ls-remote --symref origin HEAD', stdout: 'ref: refs/heads/develop\tHEAD\nabc\tHEAD\n' },
      { match: 'show-ref --verify --quiet refs/heads/feature/x', stdout: '' },
      { match: 'show-ref --verify --quiet refs/heads/missing', fail: true },
    ]);
    const git = new GitOps({ execFileImpl: exec });
    expect(await git.remoteBranchExists(repoDir, 'feature/x')).toBe(true);
    expect(await git.remoteBranchExists(repoDir, 'missing')).toBe(false);
    expect(await git.remoteBranchExists(repoDir, '')).toBe(false);
    expect(await git.remoteBranchExists(repoDir, null)).toBe(false);
    expect(await git.lsRemoteHeads(repoDir)).toEqual(['main', 'feature/x']);
    expect(await git.defaultBranchOf(repoDir)).toBe('develop');
    expect(await git.branchExists(repoDir, 'feature/x')).toBe(true);
    expect(await git.branchExists(repoDir, 'missing')).toBe(false);
    expect(await git.branchExists(repoDir, '')).toBe(false);
    expect(await git.branchExists(repoDir, null)).toBe(false);
    const remoteCall = calls.find(
      (c) => c.args.includes('ls-remote') && c.args.includes('--heads') && c.args.at(-1) === 'origin',
    );
    expect(remoteCall.args).toEqual(['-C', repoDir, 'ls-remote', '--heads', 'origin']);
  });

  it('defaultBranchOf falls back to master, main, or the first branch; listRemoteBranches falls back locally', async () => {
    const repoDir = path.join(FS_ROOT, 'work', 'demo');
    const baseRoutes = [
      { match: 'symbolic-ref --quiet --short refs/remotes/origin/HEAD', fail: true },
      { match: 'ls-remote --symref origin HEAD', fail: true },
    ];
    const master = createExec([...baseRoutes, { match: 'ls-remote --heads origin', stdout: 'a\trefs/heads/master\n' }]);
    expect(await new GitOps({ execFileImpl: master.exec }).defaultBranchOf(repoDir)).toBe('master');
    const noSymref = createExec([
      { match: 'symbolic-ref --quiet --short refs/remotes/origin/HEAD', fail: true },
      { match: 'ls-remote --symref origin HEAD', stdout: 'abc\tHEAD\n' },
      { match: 'ls-remote --heads origin', stdout: 'a\trefs/heads/main\n' },
    ]);
    expect(await new GitOps({ execFileImpl: noSymref.exec }).defaultBranchOf(repoDir)).toBe('main');
    const localMain = createExec([
      ...baseRoutes,
      { match: 'ls-remote --heads origin', fail: true },
      { match: 'for-each-ref --format=%(refname:short) refs/heads', stdout: 'main\n' },
    ]);
    expect(await new GitOps({ execFileImpl: localMain.exec }).defaultBranchOf(repoDir)).toBe('main');
    const none = createExec([
      ...baseRoutes,
      { match: 'ls-remote --heads origin', fail: true },
      { match: 'for-each-ref --format=%(refname:short) refs/heads', fail: true },
    ]);
    const git = new GitOps({ execFileImpl: none.exec });
    expect(await git.listRemoteBranches(repoDir)).toEqual([]);
    expect(await git.defaultBranchOf(repoDir)).toBe('main');
  });

  it('GitError carries args, cwd, exit code, stdout and stderr for failures', async () => {
    const repoDir = await makeTempDir();
    const { exec } = createExec([
      { match: 'ls-remote --heads origin', fail: true, stderr: 'fatal: could not read Username\nmore', code: 128 },
    ]);
    const error = await new GitOps({ execFileImpl: exec }).lsRemoteHeads(repoDir).catch((e) => e);
    expect(error).toBeInstanceOf(GitError);
    expect(error.code).toBe('git_failed');
    expect(error.args).toEqual(['-C', repoDir, 'ls-remote', '--heads', 'origin']);
    expect(error.cwd).toBe(repoDir);
    expect(error.exitCode).toBe(128);
    expect(error.stderr).toContain('could not read Username');
    expect(error.message).toContain('git');
  });
});

describe('GitOps worktree path helpers & safety guards', () => {
  const base = path.join(FS_ROOT, 'work');
  const project = { path: path.join(base, 'demo-app'), title: 'Demo App' };
  const root = path.join(base, '.fsp-worktrees', 'demo-app');

  it('builds managed roots and stage/task/integration worktree paths', () => {
    const git = new GitOps({ execFileImpl: async () => ({ stdout: '', stderr: '' }) });
    expect(git.worktreesRootFor(project)).toBe(root);
    expect(git.worktreesRootFor(project.path)).toBe(root);
    expect(git.stageWorktreePath(project, '712374811', 'design')).toBe(path.join(root, 'wt-story-712374811-design'));
    expect(git.stageWorktreePath(project, '712374811', 'api')).toBe(path.join(root, 'wt-story-712374811-api'));
    expect(git.stageWorktreePath(project, '712374811', 'recovery')).toBe(
      path.join(root, 'wt-story-712374811-recovery'),
    );
    expect(git.taskWorktreePath(project, '712374811', 1)).toBe(path.join(root, 'wt-story-712374811-task-01'));
    expect(git.taskWorktreePath(project, '712374811', '01')).toBe(path.join(root, 'wt-story-712374811-task-01'));
    expect(git.taskWorktreePath(project, '712374811', 'T-12')).toBe(path.join(root, 'wt-story-712374811-task-12'));
    expect(git.worktreePathFor(project, '712374811', 'task', 2)).toBe(path.join(root, 'wt-story-712374811-task-02'));
    expect(git.worktreePathFor(project, '712374811', 'design')).toBe(path.join(root, 'wt-story-712374811-design'));
    expect(git.integrationWorktreePath(project, 'feature/712374811-product-filter', 'sync')).toBe(
      path.join(root, 'wt-integrate-sync-feature_712374811-product-filter'),
    );
    expect(git.integrationWorktreePath(project, 'feature/x', '')).toBe(path.join(root, 'wt-integrate-sync-feature_x'));
    expect(git.integrationWorktreePath(project, '', 'sync')).toBe(path.join(root, 'wt-integrate-sync-branch'));
  });

  it('uses an explicit worktreesRoot directly (no project basename segment)', () => {
    const explicit = path.join(base, 'custom-root');
    const git = new GitOps({ execFileImpl: async () => ({ stdout: '', stderr: '' }), worktreesRoot: explicit });
    expect(git.worktreesRootFor(project)).toBe(path.resolve(explicit));
    expect(git.stageWorktreePath(project, '712374811', 'design')).toBe(
      path.join(explicit, 'wt-story-712374811-design'),
    );
    expect(git.taskWorktreePath(project, '712374811', '02')).toBe(path.join(explicit, 'wt-story-712374811-task-02'));
  });

  it('rejects invalid stage kinds, task numbers, worktree kinds and missing project/story keys', () => {
    const git = new GitOps({ execFileImpl: async () => ({ stdout: '', stderr: '' }) });
    expect(() => git.stageWorktreePath(project, '712374811', 'unit')).toThrow(GitError);
    expect(() => git.stageWorktreePath(project, '712374811', '')).toThrow(/不支持的阶段 worktree/);
    expect(() => git.stageWorktreePath(project, '712374811', undefined)).toThrow(/不支持的阶段 worktree/);
    expect(() => git.stageWorktreePath(project, '', 'design')).toThrow(/需要 storyKey/);
    expect(() => git.stageWorktreePath(project, undefined, 'design')).toThrow(/需要 storyKey/);
    expect(() => git.taskWorktreePath(project, '712374811', 'abc')).toThrow(/任务序号/);
    expect(() => git.taskWorktreePath(project, '712374811', 0)).toThrow(/任务序号/);
    expect(() => git.taskWorktreePath(project, '712374811', undefined)).toThrow(/任务序号/);
    expect(() => git.taskWorktreePath(project, '712374811', '')).toThrow(/任务序号/);
    expect(() => git.taskWorktreePath(project, '', 1)).toThrow(/需要 storyKey/);
    expect(() => git.taskWorktreePath(project, undefined, 1)).toThrow(/需要 storyKey/);
    expect(() => git.worktreePathFor(project, '712374811', 'unknown')).toThrow(/不支持的 worktree 类型/);
    expect(() => git.worktreePathFor(project, '712374811', undefined)).toThrow(/不支持的 worktree 类型：空/);
    expect(caught(() => git.worktreesRootFor(null))).toBeInstanceOf(StoryPilotError);
  });

  it('assertWorktreeCwd accepts paths strictly inside the managed root and rejects everything else', () => {
    const git = new GitOps({
      execFileImpl: async () => {
        throw new Error('no exec expected');
      },
    });
    const good = path.join(root, 'wt-story-712374811-design');
    expect(git.assertWorktreeCwd(good, project)).toBe(path.resolve(good));
    expect(git.assertWorktreeCwd(path.join(good, 'src'), project)).toBe(path.join(path.resolve(good), 'src'));
    for (const bad of [project.path, base, root, path.join(base, 'other', 'wt-x')]) {
      expect(() => git.assertWorktreeCwd(bad, project)).toThrow(StoryPilotError);
    }
    expect(() => git.assertWorktreeCwd(null, project)).toThrow(StoryPilotError);
    expect(() => git.assertWorktreeCwd(undefined, project)).toThrow(StoryPilotError);
    const error = caught(() => git.assertWorktreeCwd(project.path, project));
    expect(error.code).toBe('unsafe_cwd');
  });
});

describe('GitOps ensureStageWorktree / ensureTaskWorktree', () => {
  let base;
  let repoDir;
  let root;
  let project;
  const iteration = {
    storyKey: '712374811',
    workItemId: '712374811',
    developmentBranch: 'feature/712374811-product-filter',
  };

  beforeAll(async () => {
    base = await makeTempDir();
    repoDir = path.join(base, 'demo-app');
    root = path.join(base, '.fsp-worktrees', 'demo-app');
    project = { path: repoDir, title: 'demo-app', defaultBranch: 'main' };
  });

  it('creates story/<key>/design from baseBranch when no branch exists', async () => {
    const branch = 'story/712374811/design';
    const wt = path.join(root, 'wt-story-712374811-design');
    const { exec, calls } = createExec([
      { match: 'worktree prune', stdout: '' },
      { match: `show-ref --verify --quiet refs/heads/${branch}`, fail: true },
      { match: `ls-remote --heads origin refs/heads/${branch}`, stdout: '' },
      { match: 'worktree add', stdout: '' },
    ]);
    const git = new GitOps({ execFileImpl: exec });
    const result = await git.ensureStageWorktree({
      project,
      iteration,
      stageKey: 'design',
      baseBranch: 'feature/dev',
    });
    expect(result).toEqual({ worktree: wt, branch, reused: false, baseBranch: 'feature/dev' });
    const addCall = calls.find((c) => c.args.includes('add'));
    expect(addCall.args).toEqual(['-C', repoDir, 'worktree', 'add', '-b', branch, wt, 'feature/dev']);
    expect(addCall.file).toBe('git');
    expect(addCall.args.every((a) => typeof a === 'string')).toBe(true);
  });

  it('reuses an existing valid worktree on the same branch without any add/remove', async () => {
    const wt = path.join(root, 'wt-story-712374811-api');
    const branch = 'story/712374811/api';
    await fs.mkdir(wt, { recursive: true });
    const { exec, calls } = createExec([
      { match: (m) => m.key.includes(wt) && m.key.includes('rev-parse --show-toplevel'), stdout: `${wt}\n` },
      { match: (m) => m.key.includes(wt) && m.key.includes('rev-parse --abbrev-ref HEAD'), stdout: `${branch}\n` },
    ]);
    const git = new GitOps({ execFileImpl: exec });
    const result = await git.ensureStageWorktree({ project, iteration, stageKey: 'api', baseBranch: 'feature/dev' });
    expect(result).toEqual({ worktree: wt, branch, reused: true, baseBranch: 'feature/dev' });
    expect(calls.some((c) => c.args.includes('add'))).toBe(false);
    expect(calls.some((c) => c.args.includes('remove'))).toBe(false);
  });

  it('refuses a path that exists but is not a valid worktree (no destructive calls)', async () => {
    const wt = path.join(root, 'wt-story-712374811-design');
    await fs.mkdir(wt, { recursive: true });
    const { exec, calls } = createExec([
      {
        match: (m) => m.key.includes(wt) && m.key.includes('rev-parse --show-toplevel'),
        fail: true,
        stderr: 'fatal: not a git repository',
      },
    ]);
    const error = await new GitOps({ execFileImpl: exec })
      .ensureStageWorktree({ project, iteration, stageKey: 'design', baseBranch: 'main' })
      .catch((e) => e);
    expect(error).toBeInstanceOf(StoryPilotError);
    expect(error.code).toBe('worktree_conflict');
    expect(calls.some((c) => c.args.includes('add') || c.args.includes('remove'))).toBe(false);
    await fs.rm(wt, { recursive: true, force: true });
  });

  it('refuses to adopt a worktree checked out on a different branch', async () => {
    const wt = path.join(root, 'wt-story-712374811-recovery');
    await fs.mkdir(wt, { recursive: true });
    const { exec, calls } = createExec([
      { match: (m) => m.key.includes(wt) && m.key.includes('rev-parse --show-toplevel'), stdout: `${wt}\n` },
      {
        match: (m) => m.key.includes(wt) && m.key.includes('rev-parse --abbrev-ref HEAD'),
        stdout: 'story/712374811/task-01\n',
      },
    ]);
    const error = await new GitOps({ execFileImpl: exec })
      .ensureStageWorktree({ project, iteration, stageKey: 'recovery', baseBranch: 'main' })
      .catch((e) => e);
    expect(error).toBeInstanceOf(StoryPilotError);
    expect(error.code).toBe('worktree_conflict');
    expect(error.message).toContain('不一致');
    expect(calls.some((c) => c.args.includes('add') || c.args.includes('remove') || c.args.includes('checkout'))).toBe(
      false,
    );
    await fs.rm(wt, { recursive: true, force: true });
  });

  it('attaches an existing local branch with worktree add <path> <branch>', async () => {
    const branch = 'story/712374811/recovery';
    const wt = path.join(root, 'wt-story-712374811-recovery');
    const { exec, calls } = createExec([
      { match: 'worktree prune', stdout: '' },
      { match: `show-ref --verify --quiet refs/heads/${branch}`, stdout: '' },
      { match: 'worktree add', stdout: '' },
    ]);
    const result = await new GitOps({ execFileImpl: exec }).ensureStageWorktree({
      project,
      iteration,
      stageKey: 'recovery',
      baseBranch: 'main',
    });
    expect(result).toEqual({ worktree: wt, branch, reused: false, baseBranch: 'main' });
    const add = calls.find((c) => c.args.includes('add'));
    expect(add.args).toEqual(['-C', repoDir, 'worktree', 'add', wt, branch]);
    expect(calls.some((c) => c.args.includes('ls-remote'))).toBe(false);
  });

  it('fetches and tracks a remote-only branch', async () => {
    const branch = 'story/712374811/design';
    const wt = path.join(root, 'wt-story-712374811-design');
    const { exec, calls } = createExec([
      { match: 'worktree prune', stdout: '' },
      { match: `show-ref --verify --quiet refs/heads/${branch}`, fail: true },
      { match: `ls-remote --heads origin refs/heads/${branch}`, stdout: `abc\trefs/heads/${branch}\n` },
      { match: `fetch origin ${branch}`, stdout: '' },
      { match: (m) => m.key.includes('worktree add') && m.key.includes(`origin/${branch}`), stdout: '' },
    ]);
    const result = await new GitOps({ execFileImpl: exec }).ensureStageWorktree({
      project,
      iteration,
      stageKey: 'design',
      baseBranch: 'main',
    });
    expect(result).toEqual({ worktree: wt, branch, reused: false, baseBranch: 'main' });
    expect(calls.some((c) => c.args.includes('fetch') && c.args.includes(branch))).toBe(true);
    const add = calls.find((c) => c.args.includes('add'));
    expect(add.args).toEqual(['-C', repoDir, 'worktree', 'add', '-b', branch, wt, `origin/${branch}`]);
  });

  it('falls back to baseBranch when the remote branch cannot be attached', async () => {
    const branch = 'story/712374811/design';
    const wt = path.join(root, 'wt-story-712374811-design');
    const { exec, calls } = createExec([
      { match: 'worktree prune', stdout: '' },
      { match: `show-ref --verify --quiet refs/heads/${branch}`, fail: true },
      { match: `ls-remote --heads origin refs/heads/${branch}`, stdout: `abc\trefs/heads/${branch}\n` },
      { match: `fetch origin ${branch}`, stdout: '' },
      {
        match: (m) => m.key.includes('worktree add') && m.key.includes(`origin/${branch}`),
        fail: true,
        stderr: 'fatal: invalid reference',
      },
      { match: 'worktree add', stdout: '' },
    ]);
    const result = await new GitOps({ execFileImpl: exec }).ensureStageWorktree({
      project,
      iteration,
      stageKey: 'design',
      baseBranch: 'main',
    });
    expect(result).toEqual({ worktree: wt, branch, reused: false, baseBranch: 'main' });
    const adds = calls.filter((c) => c.args.includes('add'));
    expect(adds).toHaveLength(2);
    expect(adds[1].args).toEqual(['-C', repoDir, 'worktree', 'add', '-b', branch, wt, 'main']);
  });

  it('tolerates a failed remote lookup and creates from baseBranch', async () => {
    const branch = 'story/712374811/design';
    const wt = path.join(root, 'wt-story-712374811-design');
    const { exec, calls } = createExec([
      { match: 'worktree prune', stdout: '' },
      { match: `show-ref --verify --quiet refs/heads/${branch}`, fail: true },
      { match: `ls-remote --heads origin refs/heads/${branch}`, fail: true, stderr: 'fatal: could not read Username' },
      { match: 'worktree add', stdout: '' },
    ]);
    const result = await new GitOps({ execFileImpl: exec }).ensureStageWorktree({
      project,
      iteration,
      stageKey: 'design',
      baseBranch: 'main',
    });
    expect(result).toEqual({ worktree: wt, branch, reused: false, baseBranch: 'main' });
    expect(calls.some((c) => c.args.includes('fetch'))).toBe(false);
  });

  it('resolves the stage base branch from project.defaultBranch when no explicit/iteration branch exists', async () => {
    const branch = 'story/712374811/design';
    const wt = path.join(root, 'wt-story-712374811-design');
    const { exec, calls } = createExec([
      { match: 'worktree prune', stdout: '' },
      { match: `show-ref --verify --quiet refs/heads/${branch}`, stdout: '' },
      { match: 'worktree add', stdout: '' },
    ]);
    const result = await new GitOps({ execFileImpl: exec }).ensureStageWorktree({
      project: { path: repoDir, defaultBranch: 'develop' },
      iteration: { storyKey: '712374811' },
      stageKey: 'design',
    });
    expect(result).toEqual({ worktree: wt, branch, reused: false, baseBranch: 'develop' });
    const add = calls.find((c) => c.args.includes('add'));
    expect(add.args).toEqual(['-C', repoDir, 'worktree', 'add', wt, branch]);
  });

  it('derives the task NN from task.taskId and creates story/<key>/task-<NN>', async () => {
    const branch = 'story/712374811/task-02';
    const wt = path.join(root, 'wt-story-712374811-task-02');
    const { exec, calls } = createExec([
      { match: 'worktree prune', stdout: '' },
      { match: `show-ref --verify --quiet refs/heads/${branch}`, fail: true },
      { match: `ls-remote --heads origin refs/heads/${branch}`, stdout: '' },
      { match: 'worktree add', stdout: '' },
    ]);
    const result = await new GitOps({ execFileImpl: exec }).ensureTaskWorktree({
      project: { path: repoDir, defaultBranch: 'develop' },
      iteration: { storyKey: '712374811' },
      task: { taskId: 'T-02' },
    });
    expect(result).toEqual({ worktree: wt, branch, reused: false, baseBranch: 'develop' });
    const add = calls.find((c) => c.args.includes('add'));
    expect(add.args).toEqual(['-C', repoDir, 'worktree', 'add', '-b', branch, wt, 'develop']);
  });

  it('uses task.index + 1 and reuses an existing task worktree', async () => {
    const branch = 'story/712374811/task-05';
    const wt = path.join(root, 'wt-story-712374811-task-05');
    await fs.mkdir(wt, { recursive: true });
    const { exec } = createExec([
      { match: (m) => m.key.includes(wt) && m.key.includes('rev-parse --show-toplevel'), stdout: `${wt}\n` },
      { match: (m) => m.key.includes(wt) && m.key.includes('rev-parse --abbrev-ref HEAD'), stdout: `${branch}\n` },
    ]);
    const result = await new GitOps({ execFileImpl: exec }).ensureTaskWorktree({
      project,
      iteration,
      task: { index: 4 },
    });
    expect(result).toEqual({ worktree: wt, branch, reused: true, baseBranch: iteration.developmentBranch });
  });

  it('honours an explicit taskNumber override and defaults the base to main', async () => {
    const branch = 'story/712374811/task-01';
    const wt = path.join(root, 'wt-story-712374811-task-01');
    await fs.mkdir(wt, { recursive: true });
    const { exec } = createExec([
      { match: (m) => m.key.includes(wt) && m.key.includes('rev-parse --show-toplevel'), stdout: `${wt}\n` },
      { match: (m) => m.key.includes(wt) && m.key.includes('rev-parse --abbrev-ref HEAD'), stdout: `${branch}\n` },
    ]);
    const result = await new GitOps({ execFileImpl: exec }).ensureTaskWorktree({
      project: { path: repoDir },
      iteration: { storyKey: '712374811' },
      task: { taskId: 'T-09', index: 4 },
      taskNumber: '1',
    });
    expect(result).toEqual({ worktree: wt, branch, reused: true, baseBranch: 'main' });
  });

  it('rejects a missing task identifier or missing iteration.storyKey without calling git', async () => {
    const { exec, calls } = createExec([]);
    const git = new GitOps({ execFileImpl: exec });
    await expect(git.ensureTaskWorktree({ project, iteration, task: { taskId: 'T-abc' } })).rejects.toMatchObject({
      code: 'git_invalid_args',
    });
    await expect(git.ensureTaskWorktree({ project, iteration: {}, task: { taskId: 'T-01' } })).rejects.toMatchObject({
      code: 'git_invalid_args',
    });
    await expect(git.ensureStageWorktree({ project, iteration: {}, stageKey: 'design' })).rejects.toMatchObject({
      code: 'git_invalid_args',
    });
    expect(calls).toHaveLength(0);
  });
});

describe('GitOps ensureIntegrationWorktree', () => {
  let base;
  let repoDir;
  let root;
  let project;
  const branch = 'feature/712374811-product-filter';
  const wt = () => path.join(root, 'wt-integrate-sync-feature_712374811-product-filter');

  beforeAll(async () => {
    base = await makeTempDir();
    repoDir = path.join(base, 'demo-app');
    root = path.join(base, '.fsp-worktrees', 'demo-app');
    project = { path: repoDir, title: 'demo-app', defaultBranch: 'main' };
  });

  it('creates a temporary worktree on an existing local branch', async () => {
    const porcelain = [`worktree ${repoDir}`, 'HEAD aaa', 'branch refs/heads/main', ''].join('\n');
    const { exec, calls } = createExec([
      { match: 'worktree list --porcelain', stdout: porcelain },
      { match: 'worktree prune', stdout: '' },
      { match: `show-ref --verify --quiet refs/heads/${branch}`, stdout: '' },
      { match: 'worktree add', stdout: '' },
    ]);
    const result = await new GitOps({ execFileImpl: exec }).ensureIntegrationWorktree({ project, branch });
    expect(result).toEqual({ worktree: wt(), branch, created: true });
    const add = calls.find((c) => c.args.includes('add'));
    expect(add.args).toEqual(['-C', repoDir, 'worktree', 'add', wt(), branch]);
  });

  it('creates the branch from baseBranch when it does not exist locally and sanitises label/branch', async () => {
    const label = 'api sync';
    const target = path.join(root, 'wt-integrate-api_sync-feature_712374811-product-filter');
    const porcelain = [`worktree ${repoDir}`, 'HEAD aaa', 'branch refs/heads/main', ''].join('\n');
    const { exec, calls } = createExec([
      { match: 'worktree list --porcelain', stdout: porcelain },
      { match: 'worktree prune', stdout: '' },
      { match: `show-ref --verify --quiet refs/heads/${branch}`, fail: true },
      { match: 'worktree add', stdout: '' },
    ]);
    const result = await new GitOps({ execFileImpl: exec }).ensureIntegrationWorktree({
      project,
      branch,
      baseBranch: 'main',
      label,
    });
    expect(result).toEqual({ worktree: target, branch, created: true });
    const add = calls.find((c) => c.args.includes('add'));
    expect(add.args).toEqual(['-C', repoDir, 'worktree', 'add', '-b', branch, target, 'main']);
  });

  it('uses a temporary fsp-integrate branch when the target branch is held by the main checkout', async () => {
    const porcelain = [`worktree ${repoDir}`, 'HEAD aaa', `branch refs/heads/${branch}`, ''].join('\n');
    const { exec, calls } = createExec([
      { match: 'worktree list --porcelain', stdout: porcelain },
      { match: 'worktree prune', stdout: '' },
      { match: 'worktree add', stdout: '' },
    ]);
    const result = await new GitOps({ execFileImpl: exec }).ensureIntegrationWorktree({
      project,
      branch,
      baseBranch: branch,
      label: 'sync',
    });
    expect(result.worktree).toBe(wt());
    expect(result.branch).toMatch(/^fsp-integrate\//);
    expect(result.targetBranch).toBe(branch);
    expect(result.temporaryBranch).toBe(true);
    expect(result.created).toBe(true);
    const add = calls.find((c) => c.args.includes('add'));
    expect(add.args).toEqual(['-C', repoDir, 'worktree', 'add', '-b', result.branch, wt(), branch]);
    // The user's main checkout is never touched by ensureIntegrationWorktree.
    expect(calls.some((c) => c.args.includes('merge') || c.args.includes('checkout') || c.args.includes('reset'))).toBe(
      false,
    );
  });

  it('rejects a leftover path checked out on an unrelated branch', async () => {
    const target = wt();
    await fs.mkdir(target, { recursive: true });
    const porcelain = [`worktree ${repoDir}`, 'HEAD aaa', 'branch refs/heads/main', ''].join('\n');
    const { exec } = createExec([
      { match: 'worktree list --porcelain', stdout: porcelain },
      { match: (m) => m.key.includes(target) && m.key.includes('rev-parse --show-toplevel'), stdout: `${target}\n` },
      { match: (m) => m.key.includes(target) && m.key.includes('rev-parse --abbrev-ref HEAD'), stdout: 'some/other\n' },
    ]);
    const error = await new GitOps({ execFileImpl: exec })
      .ensureIntegrationWorktree({ project, branch, reuseExisting: true })
      .catch((e) => e);
    expect(error).toBeInstanceOf(StoryPilotError);
    expect(error.code).toBe('worktree_conflict');
  });

  it('adopts a leftover temporary fsp-integrate checkout for retry', async () => {
    const target = wt();
    await fs.mkdir(target, { recursive: true });
    const porcelain = [`worktree ${repoDir}`, 'HEAD aaa', 'branch refs/heads/main', ''].join('\n');
    const { exec, calls } = createExec([
      { match: 'worktree list --porcelain', stdout: porcelain },
      { match: (m) => m.key.includes(target) && m.key.includes('rev-parse --show-toplevel'), stdout: `${target}\n` },
      {
        match: (m) => m.key.includes(target) && m.key.includes('rev-parse --abbrev-ref HEAD'),
        stdout: 'fsp-integrate/old\n',
      },
    ]);
    const result = await new GitOps({ execFileImpl: exec }).ensureIntegrationWorktree({ project, branch });
    expect(result).toEqual({
      worktree: target,
      branch: 'fsp-integrate/old',
      targetBranch: branch,
      temporaryBranch: true,
      created: false,
    });
    expect(calls.some((c) => c.args.includes('add') || c.args.includes('remove'))).toBe(false);
  });

  it('refuses a branch held by another managed worktree', async () => {
    const heldBranch = 'story/712374811/design';
    const holder = path.join(root, 'wt-story-712374811-design');
    const porcelain = [
      `worktree ${repoDir}`,
      'HEAD aaa',
      'branch refs/heads/main',
      '',
      `worktree ${holder}`,
      'HEAD bbb',
      `branch refs/heads/${heldBranch}`,
      '',
    ].join('\n');
    const { exec, calls } = createExec([{ match: 'worktree list --porcelain', stdout: porcelain }]);
    const error = await new GitOps({ execFileImpl: exec })
      .ensureIntegrationWorktree({ project, branch: heldBranch })
      .catch((e) => e);
    expect(error).toBeInstanceOf(StoryPilotError);
    expect(error.code).toBe('worktree_conflict');
    expect(calls.some((c) => c.args.includes('add'))).toBe(false);
  });

  it('reuses an existing temp worktree on the right branch only when reuseExisting is true', async () => {
    const target = wt();
    await fs.mkdir(target, { recursive: true });
    const porcelain = [
      `worktree ${repoDir}`,
      'HEAD aaa',
      'branch refs/heads/main',
      '',
      `worktree ${target}`,
      'HEAD bbb',
      `branch refs/heads/${branch}`,
      '',
    ].join('\n');
    const routes = [
      { match: 'worktree list --porcelain', stdout: porcelain },
      { match: (m) => m.key.includes(target) && m.key.includes('rev-parse --show-toplevel'), stdout: `${target}\n` },
      { match: (m) => m.key.includes(target) && m.key.includes('rev-parse --abbrev-ref HEAD'), stdout: `${branch}\n` },
    ];
    const reuse = createExec(routes);
    const result = await new GitOps({ execFileImpl: reuse.exec }).ensureIntegrationWorktree({
      project,
      branch,
      reuseExisting: true,
    });
    expect(result).toEqual({ worktree: target, branch, created: false });
    expect(reuse.calls.some((c) => c.args.includes('add') || c.args.includes('remove'))).toBe(false);

    const refused = createExec(routes);
    const error = await new GitOps({ execFileImpl: refused.exec })
      .ensureIntegrationWorktree({ project, branch })
      .catch((e) => e);
    expect(error).toBeInstanceOf(StoryPilotError);
    expect(error.code).toBe('worktree_conflict');
    expect(refused.calls.some((c) => c.args.includes('add') || c.args.includes('remove'))).toBe(false);
  });

  it('refuses an existing path that is not a worktree on the right branch', async () => {
    const target = path.join(root, 'wt-integrate-sync-feature_x');
    await fs.mkdir(target, { recursive: true });
    const { exec, calls } = createExec([
      { match: 'worktree list --porcelain', stdout: '' },
      { match: (m) => m.key.includes(target) && m.key.includes('rev-parse --show-toplevel'), stdout: `${target}\n` },
      { match: (m) => m.key.includes(target) && m.key.includes('rev-parse --abbrev-ref HEAD'), stdout: 'main\n' },
    ]);
    const error = await new GitOps({ execFileImpl: exec })
      .ensureIntegrationWorktree({ project, branch: 'feature/x', reuseExisting: true })
      .catch((e) => e);
    expect(error).toBeInstanceOf(StoryPilotError);
    expect(error.code).toBe('worktree_conflict');
    expect(calls.some((c) => c.args.includes('add') || c.args.includes('remove'))).toBe(false);
  });

  it('requires project.path and branch without calling git', async () => {
    const { exec, calls } = createExec([]);
    const git = new GitOps({ execFileImpl: exec });
    await expect(git.ensureIntegrationWorktree({ project: null, branch: 'x' })).rejects.toMatchObject({
      code: 'git_invalid_args',
    });
    await expect(git.ensureIntegrationWorktree({ project })).rejects.toMatchObject({
      code: 'git_invalid_args',
    });
    await expect(git.ensureIntegrationWorktree({ project, branch: '   ' })).rejects.toMatchObject({
      code: 'git_invalid_args',
    });
    expect(calls).toHaveLength(0);
  });

  it('defaults baseBranch to the target branch when baseBranch is null', async () => {
    const localBranch = 'feature/null-base';
    const target = path.join(root, 'wt-integrate-sync-feature_null-base');
    const { exec, calls } = createExec([
      { match: 'worktree list --porcelain', stdout: '' },
      { match: 'worktree prune', stdout: '' },
      { match: `show-ref --verify --quiet refs/heads/${localBranch}`, fail: true },
      { match: 'worktree add', stdout: '' },
    ]);
    const result = await new GitOps({ execFileImpl: exec }).ensureIntegrationWorktree({
      project,
      branch: localBranch,
      baseBranch: null,
    });
    expect(result).toEqual({ worktree: target, branch: localBranch, created: true });
    const add = calls.find((c) => c.args.includes('add'));
    expect(add.args).toEqual(['-C', repoDir, 'worktree', 'add', '-b', localBranch, target, localBranch]);
  });
});

describe('GitOps finalizeIntegrationWorktree', () => {
  const base = path.join(FS_ROOT, 'work-fin');
  const repoDir = path.join(base, 'demo-app');
  const root = path.join(base, '.fsp-worktrees', 'demo-app');
  const worktree = path.join(root, 'wt-integrate-sync-feature_712374811-product-filter');
  const project = { path: repoDir, title: 'demo-app', defaultBranch: 'main' };
  const branch = 'feature/712374811-product-filter';
  const head = 'abc1234deadbeef';
  const porcelainMain = [`worktree ${repoDir}`, 'HEAD aaa', `branch refs/heads/${branch}`, ''].join('\n');
  const porcelainMainOther = [`worktree ${repoDir}`, 'HEAD aaa', 'branch refs/heads/main', ''].join('\n');

  it('returns the head without extra git calls when no temporary branch was used', async () => {
    const { exec, calls } = createExec([{ match: (m) => m.key.includes('rev-parse HEAD'), stdout: `${head}\n` }]);
    const result = await new GitOps({ execFileImpl: exec }).finalizeIntegrationWorktree({
      project,
      worktree,
      targetBranch: branch,
    });
    expect(result).toEqual({ head, targetBranch: branch });
    expect(calls).toHaveLength(1);
  });

  it('fast-forwards a clean main checkout that holds the target branch', async () => {
    const { exec, calls } = createExec([
      { match: (m) => m.key.includes('rev-parse HEAD'), stdout: `${head}\n` },
      { match: 'worktree list --porcelain', stdout: porcelainMain },
      { match: (m) => m.key.includes(repoDir) && m.key.includes('status --porcelain'), stdout: '' },
      { match: (m) => m.key.includes(repoDir) && m.key.includes('rev-parse --abbrev-ref HEAD'), stdout: `${branch}\n` },
      { match: (m) => m.key.includes(repoDir) && m.key.includes('merge --ff-only'), stdout: 'Updating\n' },
    ]);
    const result = await new GitOps({ execFileImpl: exec }).finalizeIntegrationWorktree({
      project,
      worktree,
      targetBranch: branch,
      temporaryBranch: 'fsp-integrate/x',
    });
    expect(result).toEqual({ head, targetBranch: branch });
    const merge = calls.find((c) => c.args.includes('merge'));
    expect(merge.args).toContain('--ff-only');
    expect(merge.args).toContain(head);
  });

  it('refuses a dirty main checkout or one that is on another branch', async () => {
    const dirty = createExec([
      { match: (m) => m.key.includes('rev-parse HEAD'), stdout: `${head}\n` },
      { match: 'worktree list --porcelain', stdout: porcelainMain },
      { match: (m) => m.key.includes(repoDir) && m.key.includes('status --porcelain'), stdout: ' M src/a.ts\n' },
    ]);
    await expect(
      new GitOps({ execFileImpl: dirty.exec }).finalizeIntegrationWorktree({
        project,
        worktree,
        targetBranch: branch,
        temporaryBranch: 'fsp-integrate/x',
      }),
    ).rejects.toMatchObject({ code: 'branch_checked_out' });

    const wrongBranch = createExec([
      { match: (m) => m.key.includes('rev-parse HEAD'), stdout: `${head}\n` },
      { match: 'worktree list --porcelain', stdout: porcelainMain },
      { match: (m) => m.key.includes(repoDir) && m.key.includes('status --porcelain'), stdout: '' },
      { match: (m) => m.key.includes(repoDir) && m.key.includes('rev-parse --abbrev-ref HEAD'), stdout: 'main\n' },
    ]);
    await expect(
      new GitOps({ execFileImpl: wrongBranch.exec }).finalizeIntegrationWorktree({
        project,
        worktree,
        targetBranch: branch,
        temporaryBranch: 'fsp-integrate/x',
      }),
    ).rejects.toMatchObject({ code: 'branch_checked_out' });
  });

  it('moves the target ref with update-ref when the branch is not checked out anywhere', async () => {
    const { exec, calls } = createExec([
      { match: (m) => m.key.includes('rev-parse HEAD'), stdout: `${head}\n` },
      { match: 'worktree list --porcelain', stdout: porcelainMainOther },
      { match: (m) => m.key.includes(`rev-parse --verify refs/heads/${branch}`), stdout: 'old0001\n' },
      { match: (m) => m.key.includes('merge-base --is-ancestor'), stdout: '' },
      { match: (m) => m.key.includes('update-ref'), stdout: '' },
    ]);
    const result = await new GitOps({ execFileImpl: exec }).finalizeIntegrationWorktree({
      project,
      worktree,
      targetBranch: branch,
      temporaryBranch: 'fsp-integrate/x',
    });
    expect(result).toEqual({ head, targetBranch: branch });
    const update = calls.find((c) => c.args.includes('update-ref'));
    expect(update.args).toEqual(['-C', repoDir, 'update-ref', `refs/heads/${branch}`, head]);
  });

  it('refuses a non-fast-forward ref move and an integration branch held by a managed worktree', async () => {
    const nonFf = createExec([
      { match: (m) => m.key.includes('rev-parse HEAD'), stdout: `${head}\n` },
      { match: 'worktree list --porcelain', stdout: porcelainMainOther },
      { match: (m) => m.key.includes('rev-parse --verify'), stdout: 'old0001\n' },
      { match: (m) => m.key.includes('merge-base --is-ancestor'), fail: true, stderr: 'not ancestor' },
    ]);
    await expect(
      new GitOps({ execFileImpl: nonFf.exec }).finalizeIntegrationWorktree({
        project,
        worktree,
        targetBranch: branch,
        temporaryBranch: 'fsp-integrate/x',
      }),
    ).rejects.toMatchObject({ code: 'merge_not_fast_forward' });

    const held = [
      'worktree ' + repoDir,
      'HEAD aaa',
      'branch refs/heads/main',
      '',
      'worktree ' + path.join(root, 'wt-other'),
      'HEAD bbb',
      `branch refs/heads/${branch}`,
      '',
    ].join('\n');
    const managedHolder = createExec([
      { match: (m) => m.key.includes('rev-parse HEAD'), stdout: `${head}\n` },
      { match: 'worktree list --porcelain', stdout: held },
    ]);
    await expect(
      new GitOps({ execFileImpl: managedHolder.exec }).finalizeIntegrationWorktree({
        project,
        worktree,
        targetBranch: branch,
        temporaryBranch: 'fsp-integrate/x',
      }),
    ).rejects.toMatchObject({ code: 'worktree_conflict' });
  });

  it('requires project.path and targetBranch', async () => {
    const git = new GitOps({ execFileImpl: async () => ({ stdout: '', stderr: '' }) });
    await expect(
      git.finalizeIntegrationWorktree({ project: null, worktree, targetBranch: branch }),
    ).rejects.toMatchObject({
      code: 'git_invalid_args',
    });
    await expect(git.finalizeIntegrationWorktree({ project, worktree, targetBranch: '' })).rejects.toMatchObject({
      code: 'git_invalid_args',
    });
  });
});

describe('GitOps ensureValidationBranch', () => {
  const base = path.join(FS_ROOT, 'work');
  const repoDir = path.join(base, 'demo-app');
  const root = path.join(base, '.fsp-worktrees', 'demo-app');
  const project = { path: repoDir, defaultBranch: 'main' };
  const iteration = {
    storyKey: '712374788',
    workItemId: '712374788',
    createdAt: '2026-12-28T05:00:00.000Z',
    developmentBranch: 'feature/712374788-order-state',
  };
  const branch = 'verify/2026-12-28_id_712374788';
  const mainOnly = () => [`worktree ${repoDir}`, 'HEAD aaa', 'branch refs/heads/main', ''].join('\n');

  it('creates the branch from the development branch, merges every task branch and removes only the temp worktree', async () => {
    const b1 = 'story/712374788/task-01';
    const b2 = 'story/712374788/task-02';
    const { exec, calls } = createExec([
      { match: 'worktree list --porcelain', stdout: mainOnly() },
      { match: `show-ref --verify --quiet refs/heads/${branch}`, fail: true },
      { match: 'worktree add', stdout: '' },
      { match: `merge --no-ff --no-edit ${b1}`, stdout: 'Merge made by the ort strategy.' },
      { match: `merge --no-ff --no-edit ${b2}`, stdout: 'Already up to date.' },
      { match: `rev-parse ${branch}`, stdout: 'abc123def\n' },
      {
        match: (m) => m.args.includes('worktree') && m.args.includes('remove') && m.args.includes('--force'),
        stdout: '',
      },
      { match: 'worktree prune', stdout: '' },
    ]);
    const result = await new GitOps({ execFileImpl: exec }).ensureValidationBranch({
      project,
      iteration,
      taskBranches: [b1, { branch: b2 }],
    });
    expect(result).toEqual({
      branch,
      commit: 'abc123def',
      merged: [b1, b2],
      conflicts: [],
      integrationWorktree: null,
    });
    const add = calls.find((c) => c.args.includes('worktree') && c.args.includes('add'));
    expect(add.args.slice(0, 6)).toEqual(['-C', repoDir, 'worktree', 'add', '-b', branch]);
    const wtPath = add.args[6];
    expect(path.dirname(wtPath)).toBe(root);
    expect(path.basename(wtPath).startsWith('wt-verify-712374788-')).toBe(true);
    expect(add.args[7]).toBe('feature/712374788-order-state');
    const mergeCalls = calls.filter((c) => c.args.includes('merge'));
    expect(mergeCalls.map((c) => c.args)).toEqual([
      ['-C', wtPath, 'merge', '--no-ff', '--no-edit', b1],
      ['-C', wtPath, 'merge', '--no-ff', '--no-edit', b2],
    ]);
    expect(mergeCalls[0].options.env.SKIP_SIMPLE_GIT_HOOKS).toBe('1');
    expect(mergeCalls[0].options.env.HUSKY).toBe('0');
    const remove = calls.find((c) => c.args.includes('remove'));
    expect(remove.args).toEqual(['-C', repoDir, 'worktree', 'remove', '--force', wtPath]);
    expect(calls.some((c) => c.args.includes('branch'))).toBe(false);
  });

  it('stops on the first conflict and keeps the integration worktree and merge in progress', async () => {
    const b1 = 'story/712374788/task-01';
    const b2 = 'story/712374788/task-02';
    const b3 = 'story/712374788/task-03';
    const { exec, calls } = createExec([
      { match: 'worktree list --porcelain', stdout: mainOnly() },
      { match: `show-ref --verify --quiet refs/heads/${branch}`, fail: true },
      { match: 'worktree add', stdout: '' },
      { match: `merge --no-ff --no-edit ${b1}`, stdout: 'ok' },
      {
        match: `merge --no-ff --no-edit ${b2}`,
        fail: true,
        stderr: 'CONFLICT (content): Merge conflict in src/a.ts\nCONFLICT (content): Merge conflict in src/b.ts',
      },
      { match: 'diff --name-only --diff-filter=U', stdout: 'src/a.ts\nsrc/b.ts\n' },
    ]);
    const result = await new GitOps({ execFileImpl: exec }).ensureValidationBranch({
      project,
      iteration,
      taskBranches: [b1, b2, b3],
    });
    const add = calls.find((c) => c.args.includes('add') && c.args.includes('worktree'));
    const wtPath = add.args[6];
    expect(result).toEqual({
      branch,
      commit: null,
      merged: [b1],
      conflicts: ['src/a.ts', 'src/b.ts'],
      integrationWorktree: wtPath,
      conflictSource: b2,
    });
    expect(calls.some((c) => c.args.includes('remove'))).toBe(false);
    expect(calls.some((c) => c.args.includes('--abort'))).toBe(false);
    expect(calls.some((c) => c.args.includes(b3))).toBe(false);
  });

  it('removes a stale temporary integration worktree and starts from the existing validation branch', async () => {
    const stale = path.join(root, 'wt-verify-712374788-1');
    const porcelain = [
      `worktree ${repoDir}`,
      'HEAD aaa',
      'branch refs/heads/main',
      '',
      `worktree ${stale}`,
      'HEAD old',
      `branch refs/heads/${branch}`,
      '',
    ].join('\n');
    const { exec, calls } = createExec([
      { match: 'worktree list --porcelain', stdout: porcelain },
      { match: (m) => m.key.includes(stale) && m.key.includes('worktree remove --force'), stdout: '' },
      { match: 'worktree prune', stdout: '' },
      { match: `show-ref --verify --quiet refs/heads/${branch}`, stdout: '' },
      { match: (m) => m.key.includes('worktree add') && !m.key.includes(' -b '), stdout: '' },
      { match: `rev-parse ${branch}`, stdout: 'def456\n' },
      { match: (m) => m.args.includes('remove') && !m.args.includes(stale), stdout: '' },
    ]);
    const result = await new GitOps({ execFileImpl: exec }).ensureValidationBranch({
      project,
      iteration,
      taskBranches: [],
    });
    expect(result).toEqual({ branch, commit: 'def456', merged: [], conflicts: [], integrationWorktree: null });
    expect(calls.some((c) => c.args.includes(stale) && c.args.includes('remove'))).toBe(true);
    const add = calls.find((c) => c.args.includes('add') && c.args.includes('worktree'));
    expect(add.args).toHaveLength(6);
    expect(add.args.slice(0, 4)).toEqual(['-C', repoDir, 'worktree', 'add']);
    expect(path.dirname(add.args[4])).toBe(root);
    expect(add.args[5]).toBe(branch);
    expect(add.args.includes('-b')).toBe(false);
  });

  it('refuses a validation branch checked out outside the managed root', async () => {
    const porcelain = [`worktree ${repoDir}`, 'HEAD aaa', `branch refs/heads/${branch}`, ''].join('\n');
    const { exec, calls } = createExec([{ match: 'worktree list --porcelain', stdout: porcelain }]);
    const error = await new GitOps({ execFileImpl: exec })
      .ensureValidationBranch({ project, iteration, taskBranches: [] })
      .catch((e) => e);
    expect(error).toBeInstanceOf(StoryPilotError);
    expect(error.code).toBe('worktree_conflict');
    expect(calls.some((c) => c.args.includes('add') || c.args.includes('remove'))).toBe(false);
  });

  it('appends _r<revision> for revision >= 2 and supports the storyKey -rN suffix', async () => {
    const revisionBranch = 'verify/2026-12-28_id_712374788_r2';
    const routesFor = (b) => [
      { match: 'worktree list --porcelain', stdout: '' },
      { match: `show-ref --verify --quiet refs/heads/${b}`, fail: true },
      { match: 'worktree add', stdout: '' },
      { match: `rev-parse ${b}`, stdout: 'ccc\n' },
      { match: (m) => m.args.includes('remove'), stdout: '' },
      { match: 'worktree prune', stdout: '' },
    ];
    const byRevision = createExec(routesFor(revisionBranch));
    const r1 = await new GitOps({ execFileImpl: byRevision.exec }).ensureValidationBranch({
      project,
      iteration: { ...iteration, revision: 2 },
      taskBranches: [null, {}],
    });
    expect(r1.branch).toBe(revisionBranch);
    const byStoryKey = createExec(routesFor(revisionBranch));
    const r2 = await new GitOps({ execFileImpl: byStoryKey.exec }).ensureValidationBranch({
      project,
      iteration: { ...iteration, storyKey: '712374788-r2' },
    });
    expect(r2.branch).toBe(revisionBranch);
    const byId = createExec(routesFor(revisionBranch));
    const r3 = await new GitOps({ execFileImpl: byId.exec }).ensureValidationBranch({
      project,
      iteration: { ...iteration, id: 'it-712374788-r2' },
      taskBranches: '   ',
    });
    expect(r3.branch).toBe(revisionBranch);
  });

  it('supports an explicit date and bumps the temp timestamp when the path already exists', async () => {
    const fixed = 1700000000000;
    const spy = vi.spyOn(Date, 'now').mockReturnValue(fixed);
    const datedBranch = 'verify/2027-01-02_id_712374788';
    const tempBase = await makeTempDir();
    const tempRepo = path.join(tempBase, 'demo-app');
    const tempRoot = path.join(tempBase, '.fsp-worktrees', 'demo-app');
    await fs.mkdir(path.join(tempRoot, `wt-verify-712374788-${fixed}`), { recursive: true });
    const { exec, calls } = createExec([
      { match: 'worktree list --porcelain', stdout: '' },
      { match: `show-ref --verify --quiet refs/heads/${datedBranch}`, fail: true },
      { match: 'worktree add', stdout: '' },
      { match: `rev-parse ${datedBranch}`, stdout: 'ddd\n' },
      { match: (m) => m.args.includes('remove'), stdout: '' },
      { match: 'worktree prune', stdout: '' },
    ]);
    const result = await new GitOps({ execFileImpl: exec }).ensureValidationBranch({
      project: { path: tempRepo, defaultBranch: 'main' },
      iteration,
      taskBranches: [],
      date: '2027-01-02',
    });
    expect(result).toEqual({
      branch: datedBranch,
      commit: 'ddd',
      merged: [],
      conflicts: [],
      integrationWorktree: null,
    });
    const add = calls.find((c) => c.args.includes('add') && c.args.includes('worktree'));
    expect(add.args[6]).toBe(path.join(tempRoot, `wt-verify-712374788-${fixed + 1}`));
    spy.mockRestore();
  });

  it('requires project.path, workItemId and a resolvable date', async () => {
    const { exec, calls } = createExec([]);
    const git = new GitOps({ execFileImpl: exec });
    await expect(git.ensureValidationBranch({ project: null, iteration, taskBranches: [] })).rejects.toMatchObject({
      code: 'git_invalid_args',
    });
    await expect(
      git.ensureValidationBranch({ project, iteration: { ...iteration, workItemId: '' }, taskBranches: [] }),
    ).rejects.toMatchObject({ code: 'git_invalid_args' });
    await expect(
      git.ensureValidationBranch({ project, iteration: { ...iteration, createdAt: '' }, taskBranches: [] }),
    ).rejects.toMatchObject({ code: 'git_invalid_args' });
    expect(calls).toHaveLength(0);
  });
});

describe('GitOps mergeBranchInto / completeValidationMerge / unmergedFiles', () => {
  const base = path.join(FS_ROOT, 'work');
  const repoDir = path.join(base, 'demo-app');
  const root = path.join(base, '.fsp-worktrees', 'demo-app');
  const project = { path: repoDir, title: 'demo-app' };
  const wt = path.join(root, 'wt-verify-712374788-1');

  it('mergeBranchInto runs --no-ff --no-edit, skips project hooks, and reports success', async () => {
    const { exec, calls } = createExec([
      { match: 'merge --no-ff --no-edit story/712374788/task-01', stdout: 'Already up to date.\n' },
    ]);
    const result = await new GitOps({ execFileImpl: exec }).mergeBranchInto({
      project,
      worktree: wt,
      sourceBranch: 'story/712374788/task-01',
    });
    expect(result).toEqual({ merged: true, conflict: false, conflicts: [], message: 'Already up to date.' });
    expect(calls).toHaveLength(1);
    expect(calls[0].args).toEqual(['-C', wt, 'merge', '--no-ff', '--no-edit', 'story/712374788/task-01']);
    expect(calls[0].options.env.SKIP_SIMPLE_GIT_HOOKS).toBe('1');
    expect(calls[0].options.env.HUSKY).toBe('0');
  });

  it('mergeBranchInto passes a custom message with -m', async () => {
    const { exec, calls } = createExec([{ match: 'merge --no-ff -m custom merge story/x', stdout: 'Merge made' }]);
    const result = await new GitOps({ execFileImpl: exec }).mergeBranchInto({
      project,
      worktree: wt,
      sourceBranch: 'story/x',
      message: 'custom merge',
    });
    expect(result).toMatchObject({ merged: true, conflict: false });
    expect(calls[0].args).toEqual(['-C', wt, 'merge', '--no-ff', '-m', 'custom merge', 'story/x']);
  });

  it('mergeBranchInto leaves a conflicted merge in progress and returns conflict paths', async () => {
    const { exec, calls } = createExec([
      {
        match: 'merge --no-ff --no-edit story/x',
        fail: true,
        stderr: 'CONFLICT (content): Merge conflict in src/a.ts',
      },
      { match: 'diff --name-only --diff-filter=U', stdout: 'src/a.ts\n' },
    ]);
    const result = await new GitOps({ execFileImpl: exec }).mergeBranchInto({
      project,
      worktree: wt,
      sourceBranch: 'story/x',
    });
    expect(result).toEqual({
      merged: false,
      conflict: true,
      conflicts: ['src/a.ts'],
      message: 'CONFLICT (content): Merge conflict in src/a.ts',
    });
    expect(calls.some((c) => c.args.includes('--abort'))).toBe(false);
    expect(calls.some((c) => c.args.includes('remove'))).toBe(false);
  });

  it('mergeBranchInto aborts and throws when merge fails without unmerged paths', async () => {
    const { exec, calls } = createExec([
      {
        match: 'merge --no-ff --no-edit story/x',
        fail: true,
        stderr: "fatal: 'story/x' does not point to a commit",
      },
      { match: 'diff --name-only --diff-filter=U', stdout: '' },
      { match: 'merge --abort', stdout: '' },
    ]);
    const error = await new GitOps({ execFileImpl: exec })
      .mergeBranchInto({ project, worktree: wt, sourceBranch: 'story/x' })
      .catch((e) => e);
    expect(error).toBeInstanceOf(GitError);
    expect(error.stderr).toContain('does not point to a commit');
    expect(error.args).toEqual(['-C', wt, 'merge', '--no-ff', '--no-edit', 'story/x']);
    expect(calls.some((c) => c.args.includes('--abort'))).toBe(true);
  });

  it('mergeBranchInto guards cwd and sourceBranch before calling git', async () => {
    const { exec, calls } = createExec([]);
    const git = new GitOps({ execFileImpl: exec });
    await expect(git.mergeBranchInto({ project, worktree: repoDir, sourceBranch: 'story/x' })).rejects.toMatchObject({
      code: 'unsafe_cwd',
    });
    await expect(git.mergeBranchInto({ project, worktree: wt, sourceBranch: '  ' })).rejects.toMatchObject({
      code: 'git_invalid_args',
    });
    await expect(git.mergeBranchInto({ project, worktree: wt, sourceBranch: undefined })).rejects.toMatchObject({
      code: 'git_invalid_args',
    });
    expect(calls).toHaveLength(0);
  });

  it('unmergedFiles lists conflict paths and returns [] when clean', async () => {
    const { exec, calls } = createExec([
      { match: 'diff --name-only --diff-filter=U', stdout: 'src/a.ts\n\nsrc/b.ts\n' },
    ]);
    expect(await new GitOps({ execFileImpl: exec }).unmergedFiles(wt)).toEqual(['src/a.ts', 'src/b.ts']);
    expect(calls[0].args).toEqual(['-C', wt, 'diff', '--name-only', '--diff-filter=U']);
    const clean = createExec([{ match: 'diff --name-only --diff-filter=U', fail: true, stderr: 'fatal: bad' }]);
    expect(await new GitOps({ execFileImpl: clean.exec }).unmergedFiles(wt)).toEqual([]);
  });

  it('completeValidationMerge stages all, commits with -m and identity, and returns the new commit', async () => {
    const { exec, calls } = createExec([
      { match: 'add -A', stdout: '' },
      { match: 'diff --name-only --diff-filter=U', stdout: '' },
      { match: 'commit -m merge(validation): 合入 story/712374788/task-02', stdout: '' },
      { match: 'rev-parse HEAD', stdout: 'mergecommit\n' },
    ]);
    const identity = { name: '陈智辉', email: 'chenzhihui@chabaidao.com' };
    const result = await new GitOps({ execFileImpl: exec }).completeValidationMerge({
      project,
      worktree: wt,
      sourceBranch: 'story/712374788/task-02',
      message: 'merge(validation): 合入 story/712374788/task-02',
      identity,
    });
    expect(result).toEqual({ commit: 'mergecommit' });
    expect(calls.map((c) => c.args)).toEqual([
      ['-C', wt, 'add', '-A'],
      ['-C', wt, 'diff', '--name-only', '--diff-filter=U'],
      [
        '-c',
        'user.name=陈智辉',
        '-c',
        'user.email=chenzhihui@chabaidao.com',
        '-C',
        wt,
        'commit',
        '-m',
        'merge(validation): 合入 story/712374788/task-02',
      ],
      ['-C', wt, 'rev-parse', 'HEAD'],
    ]);
    const commitCall = calls.find((c) => c.args.includes('commit'));
    expect(commitCall.options.env.SKIP_SIMPLE_GIT_HOOKS).toBe('1');
  });

  it('completeValidationMerge uses a default merge message and accepts top-level name/email', async () => {
    const defaultMessage = createExec([
      { match: 'add -A', stdout: '' },
      { match: 'diff --name-only --diff-filter=U', stdout: '' },
      { match: 'commit -m', stdout: '' },
      { match: 'rev-parse HEAD', stdout: 'h2\n' },
    ]);
    const plain = await new GitOps({ execFileImpl: defaultMessage.exec }).completeValidationMerge({
      project,
      worktree: wt,
      sourceBranch: 'story/712374788/task-02',
    });
    expect(plain).toEqual({ commit: 'h2' });
    const plainCommit = defaultMessage.calls.find((c) => c.args.includes('commit'));
    expect(plainCommit.args).toEqual(['-C', wt, 'commit', '-m', 'merge(validation): 合入 story/712374788/task-02']);

    const named = createExec([
      { match: 'add -A', stdout: '' },
      { match: 'diff --name-only --diff-filter=U', stdout: '' },
      { match: 'commit -m resolve conflict', stdout: '' },
      { match: 'rev-parse HEAD', stdout: 'h3\n' },
    ]);
    const withName = await new GitOps({ execFileImpl: named.exec }).completeValidationMerge({
      project,
      worktree: wt,
      sourceBranch: 'story/712374788/task-02',
      message: 'resolve conflict',
      name: 'Dev Bot',
      email: 'dev@example.com',
    });
    expect(withName).toEqual({ commit: 'h3' });
    const namedCommit = named.calls.find((c) => c.args.includes('commit'));
    expect(namedCommit.args).toEqual([
      '-c',
      'user.name=Dev Bot',
      '-c',
      'user.email=dev@example.com',
      '-C',
      wt,
      'commit',
      '-m',
      'resolve conflict',
    ]);
  });

  it('completeValidationMerge refuses to commit while unmerged paths remain', async () => {
    const { exec, calls } = createExec([
      { match: 'add -A', stdout: '' },
      { match: 'diff --name-only --diff-filter=U', stdout: 'src/a.ts\nsrc/b.ts\n' },
    ]);
    const error = await new GitOps({ execFileImpl: exec })
      .completeValidationMerge({ project, worktree: wt, sourceBranch: 'story/x' })
      .catch((e) => e);
    expect(error).toBeInstanceOf(GitError);
    expect(error.code).toBe('merge_conflicts_pending');
    expect(error.conflicts).toEqual(['src/a.ts', 'src/b.ts']);
    expect(calls.some((c) => c.args.includes('commit'))).toBe(false);
  });

  it('completeValidationMerge defaults the message to 任务分支 and uses email when name is missing', async () => {
    const bare = createExec([
      { match: 'add -A', stdout: '' },
      { match: 'diff --name-only --diff-filter=U', stdout: '' },
      { match: 'commit -m', stdout: '' },
      { match: 'rev-parse HEAD', stdout: 'h4\n' },
    ]);
    const r1 = await new GitOps({ execFileImpl: bare.exec }).completeValidationMerge({ project, worktree: wt });
    expect(r1).toEqual({ commit: 'h4' });
    expect(bare.calls.find((c) => c.args.includes('commit')).args).toEqual([
      '-C',
      wt,
      'commit',
      '-m',
      'merge(validation): 合入 任务分支',
    ]);

    const emailOnly = createExec([
      { match: 'add -A', stdout: '' },
      { match: 'diff --name-only --diff-filter=U', stdout: '' },
      { match: 'commit -m', stdout: '' },
      { match: 'rev-parse HEAD', stdout: 'h5\n' },
    ]);
    const r2 = await new GitOps({ execFileImpl: emailOnly.exec }).completeValidationMerge({
      project,
      worktree: wt,
      sourceBranch: 'story/x',
      email: 'dev@example.com',
    });
    expect(r2).toEqual({ commit: 'h5' });
    expect(emailOnly.calls.find((c) => c.args.includes('commit')).args).toEqual([
      '-c',
      'user.name=dev@example.com',
      '-c',
      'user.email=dev@example.com',
      '-C',
      wt,
      'commit',
      '-m',
      'merge(validation): 合入 story/x',
    ]);
  });

  it('completeValidationMerge refuses cwd outside the managed root before touching git', async () => {
    const { exec, calls } = createExec([]);
    const error = await new GitOps({ execFileImpl: exec })
      .completeValidationMerge({ project, worktree: repoDir, sourceBranch: 'story/x' })
      .catch((e) => e);
    expect(error).toBeInstanceOf(StoryPilotError);
    expect(error.code).toBe('unsafe_cwd');
    expect(calls).toHaveLength(0);
  });
});

describe('GitOps inspection & changed files', () => {
  const base = path.join(FS_ROOT, 'work');
  const repoDir = path.join(base, 'demo-app');
  const root = path.join(base, '.fsp-worktrees', 'demo-app');
  const wt = path.join(root, 'wt-story-712374811-task-01');

  it('head / currentBranch / status / commitInfo parse their git output', async () => {
    const { exec, calls } = createExec([
      { match: 'rev-parse HEAD', stdout: 'abc123\n' },
      { match: 'rev-parse --abbrev-ref HEAD', stdout: 'story/712374811/task-01\n' },
      { match: 'status --porcelain', stdout: ' M src/a.ts\n' },
      { match: 'diff --stat', stdout: ' src/a.ts | 2 +-\n 1 file changed\n' },
      {
        match: 'log -1 --format=%H%x1f%s%x1f%B',
        stdout: 'abc123\x1ffix(ui): 修复[712374811]\x1fbody line\nCo-Authored-By: x\n',
      },
    ]);
    const git = new GitOps({ execFileImpl: exec });
    expect(await git.head(wt)).toBe('abc123');
    expect(await git.currentBranch(wt)).toBe('story/712374811/task-01');
    expect(await git.status(wt)).toEqual({
      dirty: true,
      porcelain: 'M src/a.ts',
      diffStat: 'src/a.ts | 2 +-\n 1 file changed',
    });
    expect(await git.commitInfo(wt)).toEqual({
      hash: 'abc123',
      subject: 'fix(ui): 修复[712374811]',
      body: 'body line\nCo-Authored-By: x',
    });
    expect(calls.some((c) => c.args.includes('log'))).toBe(true);
    const emptyInfo = createExec([{ match: 'log -1 --format=%H%x1f%s%x1f%B', stdout: '' }]);
    expect(await new GitOps({ execFileImpl: emptyInfo.exec }).commitInfo(wt)).toEqual({
      hash: '',
      subject: '',
      body: '',
    });
  });

  it('status handles a clean worktree and a failing diffStat; currentBranch returns "" on failure', async () => {
    const { exec } = createExec([
      { match: 'status --porcelain', stdout: '' },
      { match: 'diff --stat', fail: true, stderr: 'fatal: bad' },
      { match: 'rev-parse --abbrev-ref HEAD', fail: true, stderr: 'fatal: ambiguous argument' },
    ]);
    const git = new GitOps({ execFileImpl: exec });
    expect(await git.status(wt)).toEqual({ dirty: false, porcelain: '', diffStat: '' });
    expect(await git.currentBranch(wt)).toBe('');
  });

  it('commitAll stages everything, commits with identity and returns commitInfo', async () => {
    const { exec, calls } = createExec([
      { match: 'add -A', stdout: '' },
      { match: 'commit -m feat(story): 实现任务[712374811]', stdout: '' },
      { match: 'log -1 --format=%H%x1f%s%x1f%B', stdout: 'c1\x1ffeat(story): 实现任务[712374811]\x1fbody\n' },
    ]);
    const identity = { name: '陈智辉', email: 'chenzhihui@chabaidao.com' };
    const info = await new GitOps({ execFileImpl: exec }).commitAll({
      worktree: wt,
      project: { path: repoDir, title: 'demo-app' },
      subject: 'feat(story): 实现任务[712374811]',
      body: 'body',
      identity,
    });
    expect(info).toEqual({ hash: 'c1', subject: 'feat(story): 实现任务[712374811]', body: 'body' });
    const commitCall = calls.find((c) => c.args.includes('commit'));
    expect(commitCall.args).toEqual([
      '-c',
      'user.name=陈智辉',
      '-c',
      'user.email=chenzhihui@chabaidao.com',
      '-C',
      wt,
      'commit',
      '-m',
      'feat(story): 实现任务[712374811]',
      '-m',
      'body',
    ]);
  });

  it('commitAll without identity/body uses plain args and ignores a placeholder identity', async () => {
    const plain = createExec([
      { match: 'add -A', stdout: '' },
      { match: 'commit -m chore: x', stdout: '' },
      { match: 'log -1 --format=%H%x1f%s%x1f%B', stdout: 'c2\x1fchore: x\x1f' },
    ]);
    const info = await new GitOps({ execFileImpl: plain.exec }).commitAll({
      worktree: wt,
      project: { path: repoDir },
      subject: 'chore: x',
    });
    expect(info.hash).toBe('c2');
    expect(plain.calls.find((c) => c.args.includes('commit')).args).toEqual(['-C', wt, 'commit', '-m', 'chore: x']);

    const placeholder = createExec([
      { match: 'add -A', stdout: '' },
      { match: 'commit -m chore: y', stdout: '' },
      { match: 'log -1 --format=%H%x1f%s%x1f%B', stdout: 'c3\x1fchore: y\x1f' },
    ]);
    await new GitOps({ execFileImpl: placeholder.exec }).commitAll({
      worktree: wt,
      project: { path: repoDir },
      subject: 'chore: y',
      identity: { name: 'story-pilot', email: 'story-pilot@example.com' },
    });
    expect(placeholder.calls.find((c) => c.args.includes('commit')).args).toEqual([
      '-C',
      wt,
      'commit',
      '-m',
      'chore: y',
    ]);

    const emailOnly = createExec([
      { match: 'add -A', stdout: '' },
      { match: 'commit -m chore: z', stdout: '' },
      { match: 'log -1 --format=%H%x1f%s%x1f%B', stdout: 'c4\x1fchore: z\x1f' },
    ]);
    await new GitOps({ execFileImpl: emailOnly.exec }).commitAll({
      worktree: wt,
      project: { path: repoDir },
      subject: 'chore: z',
      identity: { email: 'dev@example.com' },
    });
    expect(emailOnly.calls.find((c) => c.args.includes('commit')).args).toEqual([
      '-c',
      'user.name=dev@example.com',
      '-c',
      'user.email=dev@example.com',
      '-C',
      wt,
      'commit',
      '-m',
      'chore: z',
    ]);
  });

  it('commitAll guards cwd and requires a subject', async () => {
    const { exec, calls } = createExec([]);
    const git = new GitOps({ execFileImpl: exec });
    await expect(git.commitAll({ worktree: repoDir, project: { path: repoDir }, subject: 'x' })).rejects.toMatchObject({
      code: 'unsafe_cwd',
    });
    await expect(git.commitAll({ worktree: wt, project: { path: repoDir }, subject: '  ' })).rejects.toMatchObject({
      code: 'git_invalid_args',
    });
    await expect(git.commitAll({ worktree: wt, project: { path: repoDir }, subject: undefined })).rejects.toMatchObject(
      { code: 'git_invalid_args' },
    );
    expect(calls).toHaveLength(0);
  });

  it('commitsBetween lists commits oldest first between refs and requires a baseRef', async () => {
    const { exec, calls } = createExec([
      { match: 'log --reverse --format=%H%x1f%s base1..HEAD', stdout: 'h1\x1ffeat: one\nh2\x1ffix: two\n' },
    ]);
    const git = new GitOps({ execFileImpl: exec });
    expect(await git.commitsBetween(wt, 'base1')).toEqual([
      { hash: 'h1', subject: 'feat: one' },
      { hash: 'h2', subject: 'fix: two' },
    ]);
    expect(calls[0].args).toEqual(['-C', wt, 'log', '--reverse', '--format=%H%x1f%s', 'base1..HEAD']);
    const explicit = createExec([
      { match: 'log --reverse --format=%H%x1f%s base1..topic', stdout: 'h3\x1fchore: three\n' },
    ]);
    expect(await new GitOps({ execFileImpl: explicit.exec }).commitsBetween(wt, 'base1', 'topic')).toEqual([
      { hash: 'h3', subject: 'chore: three' },
    ]);
    await expect(git.commitsBetween(wt, '')).rejects.toMatchObject({ code: 'git_invalid_args' });
    await expect(git.commitsBetween(wt, null)).rejects.toMatchObject({ code: 'git_invalid_args' });
    expect(await git.commitsBetween(wt, 'base1', null)).toEqual([
      { hash: 'h1', subject: 'feat: one' },
      { hash: 'h2', subject: 'fix: two' },
    ]);
  });

  it('changedFiles parses --name-status -z into {path,status} entries with single-letter status', async () => {
    const zOutput =
      'M\0src/a.ts\0A\0tests/a.test.ts\0R100\0src/old.ts\0src/new.ts\0C100\0src/base.ts\0src/copy.ts\0D\0src/removed.ts\0';
    const { exec, calls } = createExec([{ match: 'diff --name-status -z base123..HEAD', stdout: zOutput }]);
    const files = await new GitOps({ execFileImpl: exec }).changedFiles(wt, 'base123');
    expect(files).toEqual([
      { path: 'src/a.ts', status: 'M' },
      { path: 'tests/a.test.ts', status: 'A' },
      { path: 'src/new.ts', status: 'R' },
      { path: 'src/copy.ts', status: 'C' },
      { path: 'src/removed.ts', status: 'D' },
    ]);
    expect(calls[0].args).toEqual(['-C', wt, 'diff', '--name-status', '-z', 'base123..HEAD']);
    expect((await new GitOps({ execFileImpl: exec }).changedFiles(wt, 'base123', null)).map((f) => f.path)).toEqual([
      'src/a.ts',
      'tests/a.test.ts',
      'src/new.ts',
      'src/copy.ts',
      'src/removed.ts',
    ]);
  });

  it('changedFiles uses an explicit head ref and returns [] for a missing base or failed diff', async () => {
    const explicit = createExec([{ match: 'diff --name-status -z base123..abc999', stdout: 'M\0docs/a.md\0' }]);
    expect(await new GitOps({ execFileImpl: explicit.exec }).changedFiles(wt, 'base123', 'abc999')).toEqual([
      { path: 'docs/a.md', status: 'M' },
    ]);
    expect(explicit.calls[0].args.at(-1)).toBe('base123..abc999');

    const noBase = createExec([]);
    const git2 = new GitOps({ execFileImpl: noBase.exec });
    expect(await git2.changedFiles(wt, '')).toEqual([]);
    expect(await git2.changedFiles(wt, null)).toEqual([]);
    expect(await git2.changedFiles(wt, undefined)).toEqual([]);
    expect(noBase.calls).toHaveLength(0);

    const warnings = [];
    const failed = createExec([
      { match: 'diff --name-status -z gone..HEAD', fail: true, stderr: 'fatal: bad revision gone' },
    ]);
    const git3 = new GitOps({ execFileImpl: failed.exec, logger: { warn: (message) => warnings.push(message) } });
    expect(await git3.changedFiles(wt, 'gone')).toEqual([]);
    expect(warnings.join(' ')).toContain('changedFiles 无法比较 gone..HEAD');
  });

  it('changedFilesVsHead diffs the working tree against HEAD and degrades to []', async () => {
    const { exec, calls } = createExec([{ match: 'diff --name-status -z HEAD', stdout: 'M\0src/a.ts\0A\0src/b.ts\0' }]);
    const files = await new GitOps({ execFileImpl: exec }).changedFilesVsHead(wt);
    expect(files).toEqual([
      { path: 'src/a.ts', status: 'M' },
      { path: 'src/b.ts', status: 'A' },
    ]);
    expect(calls[0].args).toEqual(['-C', wt, 'diff', '--name-status', '-z', 'HEAD']);
    const empty = createExec([{ match: 'diff --name-status -z HEAD', fail: true, stderr: 'fatal: no HEAD' }]);
    expect(await new GitOps({ execFileImpl: empty.exec }).changedFilesVsHead(wt)).toEqual([]);
  });

  it('aheadBehind parses left/right counts and requires a base ref', async () => {
    const { exec, calls } = createExec([{ match: 'rev-list --left-right --count main...HEAD', stdout: '2\t3\n' }]);
    const git = new GitOps({ execFileImpl: exec });
    expect(await git.aheadBehind(wt, 'main')).toEqual({ ahead: 3, behind: 2 });
    expect(calls[0].args).toEqual(['-C', wt, 'rev-list', '--left-right', '--count', 'main...HEAD']);
    const explicit = createExec([{ match: 'rev-list --left-right --count main...topic', stdout: '0\t5\n' }]);
    expect(await new GitOps({ execFileImpl: explicit.exec }).aheadBehind(wt, 'main', 'topic')).toEqual({
      ahead: 5,
      behind: 0,
    });
    await expect(git.aheadBehind(wt, null)).rejects.toMatchObject({ code: 'git_invalid_args' });
    expect(await git.aheadBehind(wt, 'main', null)).toEqual({ ahead: 3, behind: 2 });
    const noCalls = createExec([]);
    await expect(new GitOps({ execFileImpl: noCalls.exec }).aheadBehind(wt, '')).rejects.toMatchObject({
      code: 'git_invalid_args',
    });
    expect(noCalls.calls).toHaveLength(0);
  });
});

describe('GitOps push', () => {
  const base = path.join(FS_ROOT, 'work');
  const repoDir = path.join(base, 'demo-app');
  const root = path.join(base, '.fsp-worktrees', 'demo-app');
  const project = { path: repoDir, title: 'demo-app' };
  const wt = path.join(root, 'wt-story-712374811-task-01');

  it('pushes a managed worktree branch to origin without ever forcing', async () => {
    const { exec, calls } = createExec([{ match: 'push -u origin story/712374811/task-01', stdout: '' }]);
    expect(
      await new GitOps({ execFileImpl: exec }).push({
        project,
        worktree: wt,
        branch: 'story/712374811/task-01',
      }),
    ).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0].args).toEqual(['-C', wt, 'push', '-u', 'origin', 'story/712374811/task-01']);
    expect(calls[0].args.some((a) => a === '--force' || a === '-f' || a === '--force-with-lease')).toBe(false);
  });

  it('also accepts the project root for pushing the development/main branch', async () => {
    const { exec, calls } = createExec([{ match: 'push -u origin feature/712374811-product-filter', stdout: '' }]);
    expect(
      await new GitOps({ execFileImpl: exec }).push({
        project,
        worktree: repoDir,
        branch: 'feature/712374811-product-filter',
      }),
    ).toBe(true);
    expect(calls[0].args).toEqual(['-C', repoDir, 'push', '-u', 'origin', 'feature/712374811-product-filter']);
  });

  it('refuses other directories and missing branches, and surfaces stderr on failure', async () => {
    const outside = path.join(base, 'elsewhere');
    const { exec, calls } = createExec([
      { match: 'push -u origin story/x', fail: true, stderr: 'fatal: unable to access remote: 403' },
    ]);
    const git = new GitOps({ execFileImpl: exec });
    await expect(git.push({ project, worktree: outside, branch: 'story/x' })).rejects.toMatchObject({
      code: 'unsafe_cwd',
    });
    await expect(git.push({ project, worktree: undefined, branch: 'story/x' })).rejects.toMatchObject({
      code: 'unsafe_cwd',
    });
    await expect(git.push({ project, worktree: wt, branch: '' })).rejects.toMatchObject({
      code: 'git_invalid_args',
    });
    await expect(git.push({ project, worktree: wt, branch: undefined })).rejects.toMatchObject({
      code: 'git_invalid_args',
    });
    const error = await git.push({ project, worktree: wt, branch: 'story/x' }).catch((e) => e);
    expect(error).toBeInstanceOf(GitError);
    expect(error.stderr).toContain('403');
    expect(error.args).toEqual(['-C', wt, 'push', '-u', 'origin', 'story/x']);
    expect(calls).toHaveLength(1);
  });
});

describe('GitOps worktree cleanup, branches and factory', () => {
  let base;
  let repoDir;
  let root;
  let wt;
  let project;

  beforeAll(async () => {
    base = await makeTempDir();
    repoDir = path.join(base, 'demo-app');
    root = path.join(base, '.fsp-worktrees', 'demo-app');
    wt = path.join(root, 'wt-verify-712374788-1');
    project = { path: repoDir, title: 'demo-app' };
    await fs.mkdir(wt, { recursive: true });
  });

  it('removeWorktree(force) removes only the worktree directory and prunes; branches are untouched', async () => {
    const { exec, calls } = createExec([
      { match: `worktree remove --force ${wt}`, stdout: '' },
      { match: 'worktree prune', stdout: '' },
    ]);
    const result = await new GitOps({ execFileImpl: exec }).removeWorktree({ project, worktree: wt });
    expect(result).toEqual({
      ok: true,
      removed: true,
      path: path.resolve(wt),
      message: 'worktree 已清理，分支保留',
    });
    expect(calls.map((c) => c.args)).toEqual([
      ['-C', repoDir, 'worktree', 'remove', '--force', wt],
      ['-C', repoDir, 'worktree', 'prune'],
    ]);
    expect(calls.some((c) => c.args.includes('branch') || c.args.includes('--delete') || c.args.includes('-D'))).toBe(
      false,
    );
  });

  it('removeWorktree(force=false) runs a clean remove and throws on failure', async () => {
    const ok = createExec([
      { match: `worktree remove ${wt}`, stdout: '' },
      { match: 'worktree prune', stdout: '' },
    ]);
    const result = await new GitOps({ execFileImpl: ok.exec }).removeWorktree({
      project,
      worktree: wt,
      force: false,
    });
    expect(result.removed).toBe(true);
    expect(ok.calls[0].args).toEqual(['-C', repoDir, 'worktree', 'remove', wt]);

    const failed = createExec([
      { match: `worktree remove ${wt}`, fail: true, stderr: 'fatal: contains modified or untracked files' },
    ]);
    const error = await new GitOps({ execFileImpl: failed.exec })
      .removeWorktree({ project, worktree: wt, force: false })
      .catch((e) => e);
    expect(error).toBeInstanceOf(GitError);
    expect(error.stderr).toContain('modified or untracked');
    expect(failed.calls.some((c) => c.args.includes('prune'))).toBe(false);
  });

  it('removeWorktree treats a missing directory as success and still prunes', async () => {
    const missing = path.join(root, 'wt-verify-missing');
    const { exec, calls } = createExec([{ match: 'worktree prune', stdout: '' }]);
    const result = await new GitOps({ execFileImpl: exec }).removeWorktree({ project, worktree: missing });
    expect(result).toEqual({
      ok: true,
      removed: false,
      path: path.resolve(missing),
      message: 'worktree 不存在，无需清理',
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].args).toEqual(['-C', repoDir, 'worktree', 'prune']);
  });

  it('removeWorktree refuses paths outside the managed root and a missing project', async () => {
    const { exec, calls } = createExec([]);
    const git = new GitOps({ execFileImpl: exec });
    await expect(git.removeWorktree({ project, worktree: repoDir })).rejects.toMatchObject({ code: 'unsafe_cwd' });
    await expect(git.removeWorktree({ project, worktree: undefined })).rejects.toMatchObject({
      code: 'unsafe_cwd',
    });
    await expect(git.removeWorktree({ project: null, worktree: wt })).rejects.toMatchObject({
      code: 'git_invalid_args',
    });
    expect(calls).toHaveLength(0);
  });

  it('deleteBranch deletes a local branch with -d/-D and requires path + branch', async () => {
    const branch = 'verify/2026-12-28_id_712374788';
    const { exec, calls } = createExec([
      { match: `branch -D ${branch}`, stdout: 'Deleted branch' },
      { match: `branch -d ${branch}`, stdout: 'Deleted branch' },
    ]);
    const git = new GitOps({ execFileImpl: exec });
    expect(await git.deleteBranch(repoDir, branch, { force: true })).toBe(true);
    expect(await git.deleteBranch(repoDir, branch)).toBe(true);
    expect(calls[0].args).toEqual(['-C', repoDir, 'branch', '-D', branch]);
    expect(calls[1].args).toEqual(['-C', repoDir, 'branch', '-d', branch]);
    await expect(git.deleteBranch(repoDir, '  ')).rejects.toMatchObject({ code: 'git_invalid_args' });
    await expect(git.deleteBranch('', 'x')).rejects.toMatchObject({ code: 'git_invalid_args' });
    await expect(git.deleteBranch(undefined, 'x')).rejects.toMatchObject({ code: 'git_invalid_args' });
    await expect(git.deleteBranch(repoDir, undefined)).rejects.toMatchObject({ code: 'git_invalid_args' });
    const failure = createExec([
      { match: 'branch -d x', fail: true, stderr: 'error: the branch x is not fully merged' },
    ]);
    await expect(new GitOps({ execFileImpl: failure.exec }).deleteBranch(repoDir, 'x')).rejects.toBeInstanceOf(
      GitError,
    );
  });

  it('listWorktrees parses porcelain output including detached entries and degrades to []', async () => {
    const porcelain = [
      `worktree ${repoDir}`,
      'HEAD aaa111',
      'branch refs/heads/main',
      '',
      `worktree ${path.join(root, 'wt-story-712374811-design')}`,
      'HEAD bbb222',
      'branch refs/heads/story/712374811/design',
      '',
      `worktree ${path.join(base, 'detached')}`,
      'HEAD ccc333',
      'detached',
      '',
    ].join('\n');
    const { exec, calls } = createExec([{ match: 'worktree list --porcelain', stdout: porcelain }]);
    const entries = await new GitOps({ execFileImpl: exec }).listWorktrees(repoDir);
    expect(entries).toEqual([
      { path: repoDir, branch: 'main', head: 'aaa111' },
      { path: path.join(root, 'wt-story-712374811-design'), branch: 'story/712374811/design', head: 'bbb222' },
      { path: path.join(base, 'detached'), branch: null, head: 'ccc333' },
    ]);
    expect(calls[0].args).toEqual(['-C', repoDir, 'worktree', 'list', '--porcelain']);
    const failed = createExec([
      { match: 'worktree list --porcelain', fail: true, stderr: 'fatal: not a git repository' },
    ]);
    expect(await new GitOps({ execFileImpl: failed.exec }).listWorktrees(repoDir)).toEqual([]);
  });

  it('createGitOps returns a GitOps invoking the configured executable with cwd and defaults', async () => {
    const calls = [];
    const exec = async (file, args, options) => {
      calls.push({ file, args, options });
      return { stdout: 'abc\n', stderr: '' };
    };
    const git = createGitOps({ execFileImpl: exec, gitExecutable: 'git-custom' });
    expect(git).toBeInstanceOf(GitOps);
    expect(await git.head(wt)).toBe('abc');
    expect(calls[0].file).toBe('git-custom');
    expect(calls[0].options.cwd).toBe(wt);
    expect(calls[0].options.windowsHide).toBe(true);
    expect(calls[0].options.timeout).toBe(120_000);
    expect(calls[0].args).toEqual(['-C', wt, 'rev-parse', 'HEAD']);
    const blankExecutable = createGitOps({ execFileImpl: exec, gitExecutable: '' });
    await blankExecutable.head(wt);
    expect(calls[1].file).toBe('git');
  });

  it('_run tolerates results without stdout/stderr, plain Error failures and a missing cwd', async () => {
    const silent = new GitOps({ execFileImpl: async () => ({}) });
    expect(await silent.head(wt)).toBe('');
    const failing = new GitOps({
      execFileImpl: async () => {
        throw new Error('boom');
      },
    });
    const error = await failing.head(wt).catch((e) => e);
    expect(error).toBeInstanceOf(GitError);
    expect(error.exitCode).toBeNull();
    expect(error.stderr).toBe('boom');
    expect(error.message).toContain('boom');
    const noCwd = await failing._run(['version']).catch((e) => e);
    expect(noCwd).toBeInstanceOf(GitError);
    expect(noCwd.cwd).toBe('');
    expect(noCwd.args).toEqual(['version']);
  });
});
