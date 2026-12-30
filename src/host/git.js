/**
 * Git subprocess wrapper for feishu-story-pilot — array arguments only, never a shell.
 *
 * Every write operation asserts that its cwd is inside the plugin-managed worktrees root of
 * the project, so the main checkout can never be modified by accident. Read-only inspection
 * of the main repo uses `git -C <repo>`. Existing stage/task worktrees are never reset,
 * deleted or switched: a conflicting path/branch is reported as a
 * StoryPilotError('worktree_conflict') and left for the user/agent to resolve.
 *
 * Branch layout:
 *   story/<storyKey>/<stageKey>       design | api | recovery stage worktree
 *   story/<storyKey>/task-<NN>        per-task worktree (NN is two digits)
 *   verify/<date>_id_<workItemId>[_r<N>]  local validation integration branch
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import { StoryPilotError } from './errors.js';
import { parseRemoteUrl } from './remote-url.js';

const defaultExecFile = promisify(execFile);

/** Stages that own a long-lived story worktree under the managed root. */
const STAGE_KEYS = new Set(['design', 'api', 'recovery']);

/** Temporary integration worktrees created by ensureValidationBranch share this prefix. */
const VALIDATION_WORKTREE_PREFIX = 'wt-verify-';

/** The managed worktrees directory sits next to (never inside) the project checkout. */
const WORKTREES_DIR = '.fsp-worktrees';

/** Project hooks (simple-git-hooks / husky) cannot run in fresh host worktrees. */
function mergeEnv() {
  return { ...process.env, SKIP_SIMPLE_GIT_HOOKS: '1', HUSKY: '0' };
}

export class GitError extends Error {
  constructor(message, { code = 'git_failed', args = [], cwd = '', exitCode = null, stderr = '', stdout = '' } = {}) {
    super(message);
    this.name = 'GitError';
    this.code = code;
    this.args = args;
    this.cwd = cwd;
    this.exitCode = exitCode;
    this.stderr = stderr;
    this.stdout = stdout;
  }
}

function samePath(a, b) {
  return path.relative(path.resolve(String(a)), path.resolve(String(b))) === '';
}

function isInside(parent, child) {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/**
 * Parse `git diff --name-status -z` output into `{status, path, oldPath?}` entries.
 * With `-z`, records are NUL-separated and paths are not quoted; rename/copy records carry
 * both the old and the new path. Exported for unit tests.
 */
export function parseNameStatusZ(output) {
  const tokens = String(output ?? '').split('\0');
  const entries = [];
  let i = 0;
  while (i < tokens.length) {
    const status = String(tokens[i]).replace(/^\n+/, '').trim();
    i += 1;
    if (!status) continue;
    const code = status[0].toUpperCase();
    if (code === 'R' || code === 'C') {
      const oldPath = tokens[i];
      const newPath = tokens[i + 1];
      i += 2;
      if (!oldPath || !newPath) break;
      entries.push({ status, path: newPath, oldPath });
    } else {
      const filePath = tokens[i];
      i += 1;
      if (!filePath) continue;
      entries.push({ status, path: filePath });
    }
  }
  return entries;
}

/** Turn `diff --name-status` output into the `{path, status}` shape used by the runner. */
function parseChangedEntries(output) {
  return parseNameStatusZ(output).map((entry) => ({
    path: entry.path,
    status: entry.status[0].toUpperCase(),
  }));
}

/** Keep a branch/story token safe to embed in a single directory name. */
function pathSafeSegment(value) {
  return String(value ?? '')
    .trim()
    .replace(/[\\/:*?"<>|\s]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

function gitFailureText(result) {
  return (result?.stderr || result?.stdout || '').trim().split('\n').slice(-2).join(' ').slice(0, 300);
}

/** Commit identities are a real mailbox; STORY_PILOT / local placeholders must never be used. */
export function isValidCommitEmail(value) {
  const email = String(value ?? '').trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return false;
  return !/story[-_.\s]?pilot/i.test(email);
}

/** `git -c user.name=... -c user.email=...` prefix for host-created commits. */
function identityArgs(identity) {
  if (!identity?.email || !isValidCommitEmail(identity.email)) return [];
  return ['-c', `user.name=${identity.name || identity.email}`, '-c', `user.email=${identity.email}`];
}

/** Normalise a task number (1, '1', '01', 'T-02') to the two-digit NN used in branch/path names. */
function normalizeTaskNumber(value) {
  const text = String(value ?? '').trim();
  const match = /(\d+)/.exec(text);
  const num = match ? Number(match[1]) : NaN;
  if (!Number.isInteger(num) || num < 1) {
    throw new GitError(`任务序号必须是正整数：${text || '空'}`, { code: 'git_invalid_args' });
  }
  return String(num).padStart(2, '0');
}

/** Prefer an explicit taskNumber, then task.taskId ('T-02'), then the 0-based task.index + 1. */
function resolveTaskNumber(task, taskNumber) {
  if (taskNumber !== undefined && taskNumber !== null && String(taskNumber).trim() !== '') {
    return normalizeTaskNumber(taskNumber);
  }
  if (task?.taskId !== undefined && task?.taskId !== null) {
    const match = /(\d+)/.exec(String(task.taskId));
    if (match) return normalizeTaskNumber(match[1]);
  }
  if (Number.isInteger(task?.index)) return normalizeTaskNumber(task.index + 1);
  throw new GitError('ensureTaskWorktree 需要 task.taskId / task.index 或 taskNumber', {
    code: 'git_invalid_args',
  });
}

function storyKeyOf(iteration) {
  const storyKey = String(iteration?.storyKey ?? '').trim();
  if (!storyKey) throw new GitError('缺少 iteration.storyKey', { code: 'git_invalid_args' });
  return storyKey;
}

function resolveBaseBranch({ baseBranch, iteration, project }) {
  const explicit = String(baseBranch ?? '').trim();
  if (explicit) return explicit;
  const development = String(iteration?.developmentBranch ?? '').trim();
  if (development) return development;
  const fallback = String(project?.defaultBranch ?? '').trim();
  return fallback || 'main';
}

/** Revision suffix for a validation branch: explicit revision, or a storyKey/id ending in `-rN`. */
function validationRevisionOf(iteration) {
  const revision = Number(iteration?.revision);
  if (Number.isFinite(revision) && revision >= 2) return Math.floor(revision);
  for (const value of [iteration?.storyKey, iteration?.id]) {
    const match = /-r(\d+)$/.exec(String(value ?? '').trim());
    if (match && Number(match[1]) >= 2) return Number(match[1]);
  }
  return 0;
}

function validationBranchNameOf(iteration, date) {
  const workItemId = String(iteration?.workItemId ?? '').trim();
  if (!workItemId) throw new GitError('缺少 iteration.workItemId', { code: 'git_invalid_args' });
  const day = String(date ?? '').trim() || String(iteration?.createdAt ?? '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) {
    throw new GitError('无法确定验证分支日期：请传入 date 或提供 iteration.createdAt', {
      code: 'git_invalid_args',
    });
  }
  const revision = validationRevisionOf(iteration);
  const suffix = revision >= 2 ? `_r${revision}` : '';
  return `verify/${day}_id_${workItemId}${suffix}`;
}

function normalizeTaskBranches(taskBranches) {
  const list = Array.isArray(taskBranches) ? taskBranches : taskBranches ? [taskBranches] : [];
  return list
    .map((item) => {
      if (typeof item === 'string') return item.trim();
      if (item && typeof item === 'object') return String(item.branch ?? '').trim();
      return '';
    })
    .filter(Boolean);
}

function summarizeDirty(lines) {
  const names = lines.slice(0, 3).map((line) => {
    const body = line.slice(3).trim();
    return body || line.trim();
  });
  const more = lines.length > names.length ? ' 等' : '';
  return `${lines.length} 个未提交改动：${names.join('、')}${more}`;
}

export class GitOps {
  /**
   * @param {object} [options]
   * @param {Function} [options.execFileImpl] async (file, args, options) => {stdout, stderr}
   * @param {string} [options.gitExecutable]
   * @param {string|null} [options.worktreesRoot] explicit root; default <project parent>/.fsp-worktrees/<basename>
   * @param {object|null} [options.logger]
   * @param {object} [options.fsImpl]
   */
  constructor({
    execFileImpl = defaultExecFile,
    gitExecutable = 'git',
    worktreesRoot = null,
    logger = null,
    fsImpl = fs,
  } = {}) {
    this.exec = execFileImpl;
    this.git = gitExecutable || 'git';
    this.worktreesRoot = worktreesRoot ? path.resolve(worktreesRoot) : null;
    this.logger = logger;
    this.fs = fsImpl;
  }

  async _run(args, { cwd, allowFail = false, timeoutMs = 120_000, env = null } = {}) {
    const options = {
      cwd,
      windowsHide: true,
      maxBuffer: 32 * 1024 * 1024,
      encoding: 'utf8',
      timeout: timeoutMs,
      ...(env ? { env } : {}),
    };
    try {
      const result = await this.exec(this.git, args, options);
      const stdout = String(result?.stdout ?? '').replace(/\r\n/g, '\n');
      const stderr = String(result?.stderr ?? '').replace(/\r\n/g, '\n');
      return { ok: true, stdout, stderr, exitCode: 0 };
    } catch (error) {
      const stdout = String(error?.stdout ?? '').replace(/\r\n/g, '\n');
      const stderr = String(error?.stderr ?? error?.message ?? '').replace(/\r\n/g, '\n');
      const exitCode = typeof error?.code === 'number' ? error.code : null;
      if (allowFail) return { ok: false, stdout, stderr, exitCode };
      throw new GitError(`git ${args.join(' ')} 失败：${stderr.trim().split('\n').slice(-3).join(' ').slice(0, 600)}`, {
        args,
        cwd: cwd ?? '',
        exitCode,
        stderr,
        stdout,
      });
    }
  }

  async _git(cwd, args, opts = {}) {
    return this._run(['-C', cwd, ...args], { cwd: cwd ?? undefined, ...opts });
  }

  /* ------------------------------------------------------------------ read / probe */

  async toplevel(dir) {
    const res = await this._git(dir, ['rev-parse', '--show-toplevel'], { allowFail: true });
    if (!res.ok || !res.stdout.trim()) return null;
    return path.resolve(res.stdout.trim());
  }

  async remoteUrlOf(repoPath) {
    let res = await this._git(repoPath, ['remote', 'get-url', 'origin'], { allowFail: true });
    if (res.ok && res.stdout.trim()) return res.stdout.trim().split('\n')[0].trim();
    res = await this._git(repoPath, ['config', '--get', 'remote.origin.url'], { allowFail: true });
    if (res.ok && res.stdout.trim()) return res.stdout.trim();
    res = await this._git(repoPath, ['remote', '-v'], { allowFail: true });
    if (res.ok && res.stdout.trim()) {
      const line = res.stdout.split('\n').find((l) => /\s\(fetch\)\s*$/.test(l)) ?? res.stdout.split('\n')[0];
      return line?.replace(/\s+\(fetch\)\s*$/, '').split(/\s+/)[1] ?? '';
    }
    return '';
  }

  async lsRemoteHeads(repoPath, branch = null) {
    const args = ['ls-remote', '--heads', 'origin'];
    if (branch) args.push(`refs/heads/${branch}`);
    const res = await this._git(repoPath, args, { allowFail: false, timeoutMs: 60_000 });
    const names = [];
    for (const line of res.stdout.split('\n')) {
      const match = /\trefs\/heads\/(.+)$/.exec(line.trim()) ?? /refs\/heads\/(.+)$/.exec(line);
      if (match) names.push(match[1].trim());
    }
    return names;
  }

  async listRemoteBranches(repoPath) {
    try {
      return await this.lsRemoteHeads(repoPath);
    } catch {
      const res = await this._git(repoPath, ['for-each-ref', '--format=%(refname:short)', 'refs/heads'], {
        allowFail: true,
      });
      if (!res.ok) return [];
      return res.stdout
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean);
    }
  }

  async remoteBranchExists(repoPath, branch) {
    const target = String(branch ?? '').trim();
    if (!target) return false;
    const names = await this.lsRemoteHeads(repoPath, target);
    return names.includes(target);
  }

  async defaultBranchOf(repoPath) {
    const sym = await this._git(repoPath, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'], {
      allowFail: true,
    });
    if (sym.ok && sym.stdout.trim()) return sym.stdout.trim().replace(/^origin\//, '');
    const ls = await this._git(repoPath, ['ls-remote', '--symref', 'origin', 'HEAD'], {
      allowFail: true,
      timeoutMs: 60_000,
    });
    if (ls.ok) {
      const match = /^ref:\s+refs\/heads\/([^\s]+)\s+HEAD/m.exec(ls.stdout);
      if (match) return match[1];
    }
    const branches = await this.listRemoteBranches(repoPath);
    if (branches.includes('main')) return 'main';
    if (branches.includes('master')) return 'master';
    return branches[0] ?? 'main';
  }

  async probe(projectPath) {
    const abs = path.resolve(String(projectPath ?? ''));
    try {
      const stat = await this.fs.stat(abs);
      if (!stat.isDirectory()) {
        throw new StoryPilotError('invalid_path', '这个路径不是文件夹，请输入本地 Git 仓库的绝对路径。');
      }
    } catch (error) {
      if (error instanceof StoryPilotError) throw error;
      throw new StoryPilotError('invalid_path', `项目路径不存在或不可读：${abs}`);
    }
    const top = await this.toplevel(abs);
    if (!top) throw new StoryPilotError('not_git_repo', `不是 Git 仓库（git rev-parse --show-toplevel 失败）：${abs}`);
    const rawRemote = await this.remoteUrlOf(top);
    const parsed = parseRemoteUrl(rawRemote);
    const branches = await this.listRemoteBranches(top);
    const defaultBranch = await this.defaultBranchOf(top);
    const current = await this.currentBranch(top);
    const porcelainRes = await this._git(top, ['status', '--porcelain'], { allowFail: true });
    const porcelain = porcelainRes.ok ? porcelainRes.stdout : '';
    const dirtyLines = porcelain ? porcelain.split('\n').filter((line) => line.trim()) : [];
    const dirty = dirtyLines.length > 0;
    const warnings = [];
    if (!rawRemote) warnings.push('仓库没有 origin 远端；无法 push 或创建 MR/PR');
    if (parsed.platform === 'unsupported' && rawRemote) warnings.push(`不支持的远端主机：${parsed.host || '未知'}`);
    return {
      path: abs,
      toplevel: top,
      title: path.basename(top),
      defaultBranch,
      currentBranch: current || null,
      remoteUrl: parsed.remoteUrl,
      remoteHost: parsed.host,
      platform: parsed.platform,
      org: parsed.orgId ?? null,
      repo: parsed.repo ?? null,
      branches,
      dirty,
      dirtySummary: dirty ? summarizeDirty(dirtyLines) : null,
      warnings,
    };
  }

  /* -------------------------------------------------------------------- worktrees */

  worktreesRootFor(project) {
    if (this.worktreesRoot) return this.worktreesRoot;
    const projectPath = project?.path ?? project;
    if (!projectPath) throw new StoryPilotError('invalid_path', '缺少项目路径，无法确定 worktree 根目录。');
    const abs = path.resolve(String(projectPath));
    return path.join(path.dirname(abs), WORKTREES_DIR, path.basename(abs));
  }

  stageWorktreePath(project, storyKey, stageKey) {
    const key = String(stageKey ?? '').trim();
    if (!STAGE_KEYS.has(key)) {
      throw new GitError(`不支持的阶段 worktree：${key || '空'}（仅支持 design / api / recovery）`, {
        code: 'git_invalid_args',
      });
    }
    const story = pathSafeSegment(storyKey);
    if (!story) throw new GitError('stageWorktreePath 需要 storyKey', { code: 'git_invalid_args' });
    return path.join(this.worktreesRootFor(project), `wt-story-${story}-${key}`);
  }

  taskWorktreePath(project, storyKey, taskNumber) {
    const story = pathSafeSegment(storyKey);
    if (!story) throw new GitError('taskWorktreePath 需要 storyKey', { code: 'git_invalid_args' });
    return path.join(this.worktreesRootFor(project), `wt-story-${story}-task-${normalizeTaskNumber(taskNumber)}`);
  }

  /** Convenience: `branchKind` is a stage key (`design`/`api`/`recovery`) or `task`. */
  worktreePathFor(project, storyKey, branchKind, taskNumber) {
    const kind = String(branchKind ?? '').trim();
    if (kind === 'task') return this.taskWorktreePath(project, storyKey, taskNumber);
    if (STAGE_KEYS.has(kind)) return this.stageWorktreePath(project, storyKey, kind);
    throw new GitError(`不支持的 worktree 类型：${kind || '空'}`, { code: 'git_invalid_args' });
  }

  /** Path of a temporary validation integration worktree under the managed root. */
  validationWorktreePath(project, workItemId, stamp = Date.now()) {
    return path.join(
      this.worktreesRootFor(project),
      `${VALIDATION_WORKTREE_PREFIX}${pathSafeSegment(workItemId)}-${stamp}`,
    );
  }

  /** Path of a temporary "integrate <branch>" worktree under the managed root. */
  integrationWorktreePath(project, branch, label = 'sync') {
    const safeLabel = pathSafeSegment(label) || 'sync';
    const safeBranch = pathSafeSegment(branch) || 'branch';
    return path.join(this.worktreesRootFor(project), `wt-integrate-${safeLabel}-${safeBranch}`);
  }

  _isManagedWorktree(cwd, project) {
    return isInside(this.worktreesRootFor(project), path.resolve(String(cwd ?? '')));
  }

  /** Throws unless `cwd` is strictly inside the plugin-managed worktrees root of the project. */
  assertWorktreeCwd(cwd, project) {
    const resolved = path.resolve(String(cwd ?? ''));
    if (!this._isManagedWorktree(resolved, project)) {
      const root = this.worktreesRootFor(project);
      throw new StoryPilotError(
        'unsafe_cwd',
        `拒绝在非插件 worktree 目录执行写操作：${resolved}（worktree 根 ${root}）`,
      );
    }
    return resolved;
  }

  async _isWorktreeAt(wtPath) {
    const res = await this._git(wtPath, ['rev-parse', '--show-toplevel'], { allowFail: true });
    return res.ok && samePath(res.stdout.trim(), wtPath);
  }

  async _dirExists(dir) {
    try {
      const stat = await this.fs.stat(dir);
      return stat.isDirectory();
    } catch {
      return false;
    }
  }

  async branchExists(projectPath, branch) {
    const target = String(branch ?? '').trim();
    if (!target) return false;
    const res = await this._git(projectPath, ['show-ref', '--verify', '--quiet', `refs/heads/${target}`], {
      allowFail: true,
    });
    return res.ok;
  }

  /**
   * Shared "reuse, then attach local branch, then fetch remote branch, then create from base"
   * flow. Never removes, resets or switches an existing worktree.
   * @returns {Promise<{worktree:string, branch:string, reused:boolean, baseBranch:string}>}
   */
  async _ensureWorktreeAt({ project, branch, worktree, baseBranch }) {
    const repo = project?.path ?? project;
    const devBranch = baseBranch;
    if (await this._dirExists(worktree)) {
      if (!(await this._isWorktreeAt(worktree))) {
        throw new StoryPilotError(
          'worktree_conflict',
          `worktree 路径已存在但不是有效的 git worktree：${worktree}；未自动删除或重建，请人工检查。`,
        );
      }
      const current = await this.currentBranch(worktree);
      if (current && current !== branch) {
        throw new StoryPilotError(
          'worktree_conflict',
          `worktree 当前位于分支 ${current}，与期望分支 ${branch} 不一致；未自动切换分支。`,
        );
      }
      return { worktree, branch, reused: true, baseBranch: devBranch };
    }
    await this._git(repo, ['worktree', 'prune'], { allowFail: true });
    if (await this.branchExists(repo, branch)) {
      await this._git(repo, ['worktree', 'add', worktree, branch]);
      return { worktree, branch, reused: false, baseBranch: devBranch };
    }
    let remoteHasBranch = false;
    try {
      remoteHasBranch = await this.remoteBranchExists(repo, branch);
    } catch {
      /* remote lookup failed (offline / no origin): fall through to the local base branch */
    }
    if (remoteHasBranch) {
      await this._git(repo, ['fetch', 'origin', branch], { allowFail: true, timeoutMs: 120_000 });
      const add = await this._git(repo, ['worktree', 'add', '-b', branch, worktree, `origin/${branch}`], {
        allowFail: true,
      });
      if (add.ok) return { worktree, branch, reused: false, baseBranch: devBranch };
    }
    await this._git(repo, ['worktree', 'add', '-b', branch, worktree, devBranch]);
    return { worktree, branch, reused: false, baseBranch: devBranch };
  }

  /**
   * Ensure a TEMPORARY worktree used to integrate branches into `branch` from a managed context.
   *
   * - If `branch` is not checked out anywhere: the temp worktree checks out `branch` directly.
   * - If `branch` is checked out in the user's main checkout: the temp worktree checks out a
   *   fresh temporary branch `fsp-integrate/...` created at `branch`, so the user's main checkout
   *   is never touched. The runner then calls `finalizeIntegrationWorktree` to fast-forward the
   *   real branch (refusing when the main checkout is dirty).
   * - If another plugin-managed worktree holds `branch`: refuse with `worktree_conflict`.
   *
   * @returns {Promise<{worktree:string, branch:string, created:boolean, targetBranch?:string, temporaryBranch?:boolean}>}
   */
  async ensureIntegrationWorktree({ project, branch, baseBranch = branch, label = 'sync', reuseExisting = false }) {
    const repo = project?.path;
    if (!repo) throw new GitError('ensureIntegrationWorktree 需要 project.path', { code: 'git_invalid_args' });
    const targetBranch = String(branch ?? '').trim();
    if (!targetBranch) throw new GitError('ensureIntegrationWorktree 需要 branch', { code: 'git_invalid_args' });
    const base = String(baseBranch ?? '').trim() || targetBranch;
    const root = this.worktreesRootFor(project);
    const worktree = this.integrationWorktreePath(project, targetBranch, label);
    const worktrees = await this.listWorktrees(repo);
    const holder = worktrees.find((entry) => entry.branch === targetBranch && !samePath(entry.path, worktree));
    if (holder && isInside(root, holder.path)) {
      throw new StoryPilotError(
        'worktree_conflict',
        `分支 ${targetBranch} 已被其他插件 worktree 检出：${holder.path}；未自动切换，请先清理后重试。`,
      );
    }
    const mainHolder = holder ?? null;
    if (await this._dirExists(worktree)) {
      const valid = await this._isWorktreeAt(worktree);
      if (!valid) {
        throw new StoryPilotError(
          'worktree_conflict',
          `集成 worktree 路径已存在但不是有效的 worktree：${worktree}；未自动删除或重建。`,
        );
      }
      const current = await this.currentBranch(worktree);
      if (current === targetBranch) {
        if (!reuseExisting) {
          throw new StoryPilotError(
            'worktree_conflict',
            `集成 worktree 已存在：${worktree}；未指定复用，未自动删除或重建。`,
          );
        }
        return { worktree, branch: targetBranch, created: false };
      }
      if (current.startsWith('fsp-integrate/')) {
        // A previous interrupted integration left its temporary checkout; adopt it for retry.
        return { worktree, branch: current, targetBranch, temporaryBranch: true, created: false };
      }
      throw new StoryPilotError(
        'worktree_conflict',
        `集成 worktree 路径已存在但检出的不是分支 ${targetBranch}（当前 ${current || 'detached'}）：${worktree}；未自动切换或重建。`,
      );
    }
    await this._git(repo, ['worktree', 'prune'], { allowFail: true });
    if (mainHolder) {
      const safeTarget = pathSafeSegment(targetBranch) || 'branch';
      const safeLabel = pathSafeSegment(label) || 'sync';
      const tempBranch = `fsp-integrate/${safeTarget}-${safeLabel}-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e4).toString(36)}`;
      await this._git(repo, ['worktree', 'add', '-b', tempBranch, worktree, targetBranch]);
      return { worktree, branch: tempBranch, targetBranch, temporaryBranch: true, created: true };
    }
    if (await this.branchExists(repo, targetBranch)) {
      await this._git(repo, ['worktree', 'add', worktree, targetBranch]);
    } else {
      await this._git(repo, ['worktree', 'add', '-b', targetBranch, worktree, base]);
    }
    return { worktree, branch: targetBranch, created: true };
  }

  /**
   * Fast-forward the target branch after merges were done in a temporary integration worktree.
   *
   * - `temporaryBranch` falsy: the integration worktree checked out the target branch itself and
   *   the merge commits already moved it; nothing else to do.
   * - target checked out in the user's main checkout: refuse if the main checkout is dirty or on
   *   another branch; otherwise `git merge --ff-only <head>` there (Runner may update main
   *   checkout, the Code Agent never does).
   * - target not checked out anywhere: fast-forward `refs/heads/<target>` with `update-ref`.
   *
   * @returns {Promise<{head:string, targetBranch:string}>}
   */
  async finalizeIntegrationWorktree({ project, worktree, targetBranch, temporaryBranch = null }) {
    const repo = project?.path;
    if (!repo) throw new GitError('finalizeIntegrationWorktree 需要 project.path', { code: 'git_invalid_args' });
    const target = String(targetBranch ?? '').trim();
    if (!target) throw new GitError('finalizeIntegrationWorktree 需要 targetBranch', { code: 'git_invalid_args' });
    const head = await this.head(worktree);
    if (!temporaryBranch) return { head, targetBranch: target };
    const worktrees = await this.listWorktrees(repo);
    const holder = worktrees.find((entry) => entry.branch === target && !samePath(entry.path, worktree));
    if (holder) {
      if (!isInside(this.worktreesRootFor(project), holder.path)) {
        const status = await this._git(holder.path, ['status', '--porcelain'], { allowFail: true });
        if (status.stdout.trim()) {
          throw new StoryPilotError(
            'branch_checked_out',
            `开发主分支 ${target} 正在主检出中被占用且有未提交改动，请先处理后再重试`,
          );
        }
        const current = await this.currentBranch(holder.path);
        if (current !== target) {
          throw new StoryPilotError(
            'branch_checked_out',
            `开发主分支 ${target} 正在主检出中被占用（当前分支 ${current || '未知'}），请先切换后重试`,
          );
        }
        await this._git(holder.path, ['merge', '--ff-only', head], { timeoutMs: 120_000, env: mergeEnv() });
        return { head, targetBranch: target };
      }
      throw new StoryPilotError('worktree_conflict', `分支 ${target} 已被其他插件 worktree 检出：${holder.path}`);
    }
    const old = (
      await this._git(repo, ['rev-parse', '--verify', `refs/heads/${target}`], { allowFail: true })
    ).stdout.trim();
    if (old) {
      const ancestor = await this._git(repo, ['merge-base', '--is-ancestor', old, head], { allowFail: true });
      if (!ancestor.ok) {
        throw new StoryPilotError('merge_not_fast_forward', `无法把 ${target} 快进到 ${head}（不是快进合并）`);
      }
    }
    await this._git(repo, ['update-ref', `refs/heads/${target}`, head], { timeoutMs: 60_000 });
    return { head, targetBranch: target };
  }

  /**
   * Ensure the per-stage worktree (`story/<storyKey>/<stageKey>`) exists. Reuses a valid
   * worktree on the same branch; never recreates or switches a conflicting one.
   * @returns {Promise<{worktree:string, branch:string, reused:boolean, baseBranch:string}>}
   */
  async ensureStageWorktree({ project, iteration, stageKey, baseBranch }) {
    const storyKey = storyKeyOf(iteration);
    const worktree = this.stageWorktreePath(project, storyKey, stageKey);
    const branch = `story/${storyKey}/${String(stageKey).trim()}`;
    const base = resolveBaseBranch({ baseBranch, iteration, project });
    return this._ensureWorktreeAt({ project, branch, worktree, baseBranch: base });
  }

  /**
   * Ensure the per-task worktree (`story/<storyKey>/task-<NN>`). NN comes from `taskNumber`,
   * `task.taskId` (e.g. 'T-02'), or `task.index + 1`.
   * @returns {Promise<{worktree:string, branch:string, reused:boolean, baseBranch:string}>}
   */
  async ensureTaskWorktree({ project, iteration, task, baseBranch, taskNumber }) {
    const storyKey = storyKeyOf(iteration);
    const nn = resolveTaskNumber(task, taskNumber);
    const worktree = this.taskWorktreePath(project, storyKey, nn);
    const branch = `story/${storyKey}/task-${nn}`;
    const base = resolveBaseBranch({ baseBranch, iteration, project });
    return this._ensureWorktreeAt({ project, branch, worktree, baseBranch: base });
  }

  /**
   * Build the local validation branch by sequentially merging every task branch in a temporary
   * integration worktree under the managed root. The branch is kept (never deleted); only the
   * temporary worktree is removed on success. On conflict the merge is left in progress in the
   * temp worktree so the agent can resolve it there and call completeValidationMerge.
   * @returns {Promise<{branch:string, commit:string|null, merged:string[], conflicts:string[],
   *   integrationWorktree:string|null, conflictSource?:string}>}
   */
  async ensureValidationBranch({ project, iteration, taskBranches, date, baseBranch }) {
    const repo = project?.path;
    if (!repo) throw new GitError('ensureValidationBranch 需要 project.path', { code: 'git_invalid_args' });
    const branch = validationBranchNameOf(iteration, date);
    const base = resolveBaseBranch({ baseBranch, iteration, project });
    const root = this.worktreesRootFor(project);
    const worktrees = await this.listWorktrees(repo);
    const checkedOut = worktrees.find((entry) => entry.branch === branch);
    if (checkedOut) {
      const managedTemp =
        isInside(root, checkedOut.path) && path.basename(checkedOut.path).startsWith(VALIDATION_WORKTREE_PREFIX);
      if (!managedTemp) {
        throw new StoryPilotError(
          'worktree_conflict',
          `验证分支 ${branch} 已被其他 worktree 检出：${checkedOut.path}；未自动切换或删除，请人工处理后重试。`,
        );
      }
      // Reset: drop the stale temporary integration worktree; the branch itself stays.
      await this._git(repo, ['worktree', 'remove', '--force', checkedOut.path], { timeoutMs: 120_000 });
      await this._git(repo, ['worktree', 'prune'], { allowFail: true });
    }
    let stamp = Date.now();
    let worktree = this.validationWorktreePath(project, iteration.workItemId, stamp);
    while (await this._dirExists(worktree)) {
      stamp += 1;
      worktree = this.validationWorktreePath(project, iteration.workItemId, stamp);
    }
    if (await this.branchExists(repo, branch)) {
      await this._git(repo, ['worktree', 'add', worktree, branch]);
    } else {
      await this._git(repo, ['worktree', 'add', '-b', branch, worktree, base]);
    }
    const merged = [];
    for (const sourceBranch of normalizeTaskBranches(taskBranches)) {
      const result = await this.mergeBranchInto({ project, worktree, sourceBranch });
      if (result.conflict) {
        return {
          branch,
          commit: null,
          merged,
          conflicts: result.conflicts,
          integrationWorktree: worktree,
          conflictSource: sourceBranch,
        };
      }
      merged.push(sourceBranch);
    }
    const commit = (await this._git(repo, ['rev-parse', branch])).stdout.trim();
    await this._git(repo, ['worktree', 'remove', '--force', worktree], { timeoutMs: 120_000 });
    await this._git(repo, ['worktree', 'prune'], { allowFail: true });
    return { branch, commit, merged, conflicts: [], integrationWorktree: null };
  }

  /* ------------------------------------------------------------------ merges */

  /** Paths with unresolved merge conflicts (`git diff --name-only --diff-filter=U`). */
  async unmergedFiles(worktree) {
    const res = await this._git(worktree, ['diff', '--name-only', '--diff-filter=U'], { allowFail: true });
    return res.stdout
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
  }

  /**
   * Generic `git merge --no-ff` of `sourceBranch` into the worktree's current branch. On a
   * conflict the merge is left in progress (for completeValidationMerge) and `{conflict:true}`
   * is returned; any other failure aborts the merge and throws.
   * @returns {Promise<{merged:boolean, conflict:boolean, conflicts:string[], message:string}>}
   */
  async mergeBranchInto({ project, worktree, sourceBranch, message }) {
    this.assertWorktreeCwd(worktree, project);
    const branch = String(sourceBranch ?? '').trim();
    if (!branch) throw new GitError('mergeBranchInto 需要 sourceBranch', { code: 'git_invalid_args' });
    const customMessage = String(message ?? '').trim();
    const args = ['merge', '--no-ff', ...(customMessage ? ['-m', customMessage] : ['--no-edit']), branch];
    const res = await this._git(worktree, args, {
      allowFail: true,
      timeoutMs: 180_000,
      // Fresh host worktrees have no node_modules, so project hooks cannot run here; the
      // merge commit is generated by the plugin itself.
      env: mergeEnv(),
    });
    if (res.ok) return { merged: true, conflict: false, conflicts: [], message: res.stdout.trim() };
    const conflicts = await this.unmergedFiles(worktree);
    if (conflicts.length) {
      return { merged: false, conflict: true, conflicts, message: gitFailureText(res) };
    }
    await this._git(worktree, ['merge', '--abort'], { allowFail: true });
    throw new GitError(`合并 ${branch} 失败：${gitFailureText(res)}`, {
      args: ['-C', worktree, ...args],
      cwd: worktree,
      exitCode: res.exitCode,
      stderr: res.stderr,
      stdout: res.stdout,
    });
  }

  /**
   * After the agent resolved conflicts in the temporary integration worktree: stage everything,
   * refuse if unmerged paths remain, commit with an explicit `-m` message, and return the new
   * commit hash. The runner removes the temp worktree afterwards via removeWorktree.
   * @returns {Promise<{commit:string}>}
   */
  async completeValidationMerge({ project, worktree, sourceBranch, message, identity, name, email }) {
    this.assertWorktreeCwd(worktree, project);
    await this._git(worktree, ['add', '-A']);
    const conflicts = await this.unmergedFiles(worktree);
    if (conflicts.length) {
      const error = new GitError(`合并冲突尚未全部解决：${conflicts.join('、')}`, {
        code: 'merge_conflicts_pending',
        cwd: worktree,
        stdout: conflicts.join('\n'),
      });
      error.conflicts = conflicts;
      throw error;
    }
    const customMessage = String(message ?? '').trim();
    const subject = customMessage || `merge(validation): 合入 ${String(sourceBranch ?? '').trim() || '任务分支'}`;
    const resolvedIdentity =
      identity ??
      (String(email ?? '').trim() ? { name: String(name ?? '').trim() || String(email).trim(), email } : null);
    const args = [...identityArgs(resolvedIdentity), '-C', worktree, 'commit', '-m', subject];
    await this._run(args, { cwd: worktree, env: mergeEnv() });
    return { commit: await this.head(worktree) };
  }

  /* ------------------------------------------------------------------ inspection */

  async head(worktree) {
    const res = await this._git(worktree, ['rev-parse', 'HEAD']);
    return res.stdout.trim();
  }

  async currentBranch(worktree) {
    const res = await this._git(worktree, ['rev-parse', '--abbrev-ref', 'HEAD'], { allowFail: true });
    return res.ok ? res.stdout.trim() : '';
  }

  async status(worktree) {
    const porcelain = await this._git(worktree, ['status', '--porcelain']);
    let diffStat;
    try {
      diffStat = (await this._git(worktree, ['diff', '--stat'])).stdout.trim();
    } catch {
      diffStat = '';
    }
    return { dirty: porcelain.stdout.trim().length > 0, porcelain: porcelain.stdout.trim(), diffStat };
  }

  async commitInfo(worktree) {
    const res = await this._git(worktree, ['log', '-1', '--format=%H%x1f%s%x1f%B']);
    const parts = res.stdout.split('\x1f');
    return {
      hash: (parts[0] ?? '').trim(),
      subject: (parts[1] ?? '').trim(),
      body: parts.slice(2).join('\x1f').trim(),
    };
  }

  async commitsBetween(worktree, baseRef, headRef = 'HEAD') {
    const base = String(baseRef ?? '').trim();
    if (!base) throw new GitError('commitsBetween 需要 baseRef', { code: 'git_invalid_args' });
    const head = String(headRef ?? '').trim() || 'HEAD';
    const res = await this._git(worktree, ['log', '--reverse', '--format=%H%x1f%s', `${base}..${head}`]);
    return res.stdout
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const [hash = '', subject = ''] = line.split('\x1f');
        return { hash: hash.trim(), subject: subject.trim() };
      });
  }

  /**
   * Commit divergence between `baseRef` and `headRef` (default HEAD):
   * `ahead` = commits only in head, `behind` = commits only in base.
   * @returns {Promise<{ahead:number, behind:number}>}
   */
  async aheadBehind(worktree, baseRef, headRef = 'HEAD') {
    const base = String(baseRef ?? '').trim();
    if (!base) throw new GitError('aheadBehind 需要 baseRef', { code: 'git_invalid_args' });
    const head = String(headRef ?? '').trim() || 'HEAD';
    const res = await this._git(worktree, ['rev-list', '--left-right', '--count', `${base}...${head}`]);
    const [behind = '0', ahead = '0'] = res.stdout.trim().split(/\s+/);
    return { ahead: Number(ahead) || 0, behind: Number(behind) || 0 };
  }

  /**
   * Diff entries `{path, status}` between baseRef and headRef (default HEAD), using
   * `git diff --name-status -z`. Missing/unresolvable base refs yield an empty list so a fresh
   * branch never crashes the run.
   */
  async changedFiles(worktree, baseRef, headRef = 'HEAD') {
    const base = String(baseRef ?? '').trim();
    if (!base) return [];
    const head = String(headRef ?? '').trim() || 'HEAD';
    const res = await this._git(worktree, ['diff', '--name-status', '-z', `${base}..${head}`], {
      allowFail: true,
    });
    if (!res.ok) {
      this.logger?.warn?.(`[feishu-story-pilot] changedFiles 无法比较 ${base}..${head}：${gitFailureText(res)}`);
      return [];
    }
    return parseChangedEntries(res.stdout);
  }

  /** Working-tree changes (staged + unstaged vs HEAD) in the same `{path, status}` shape. */
  async changedFilesVsHead(worktree) {
    const res = await this._git(worktree, ['diff', '--name-status', '-z', 'HEAD'], { allowFail: true });
    if (!res.ok) return [];
    return parseChangedEntries(res.stdout);
  }

  /* ------------------------------------------------------------------ write actions */

  async commitAll({ worktree, project, subject, body, identity }) {
    this.assertWorktreeCwd(worktree, project);
    const title = String(subject ?? '').trim();
    if (!title) throw new GitError('commitAll 需要提交标题', { code: 'git_invalid_args' });
    await this._git(worktree, ['add', '-A']);
    const args = [...identityArgs(identity), '-C', worktree, 'commit', '-m', title];
    const description = String(body ?? '').trim();
    if (description) args.push('-m', description);
    await this._run(args, { cwd: worktree });
    return this.commitInfo(worktree);
  }

  /**
   * Push `branch` to `origin` (never force). `worktree` may be a managed worktree or the
   * project root itself: push only talks to the network and never modifies the working tree.
   * @returns {Promise<true>}
   */
  async push({ project, worktree, branch }) {
    const resolved = path.resolve(String(worktree ?? ''));
    const allowed = this._isManagedWorktree(resolved, project) || (project?.path && samePath(project.path, resolved));
    if (!allowed) {
      throw new StoryPilotError(
        'unsafe_cwd',
        `拒绝在非插件 worktree 目录执行写操作：${resolved}（push 仅允许插件 worktree 或项目根目录）`,
      );
    }
    const target = String(branch ?? '').trim();
    if (!target) throw new GitError('push 需要目标分支', { code: 'git_invalid_args' });
    await this._git(resolved, ['push', '-u', 'origin', target], { timeoutMs: 180_000 });
    return true;
  }

  /**
   * Remove a worktree directory (never a branch); always prunes. `force` (default true)
   * removes even with local modifications. Missing worktrees are treated as success so
   * cleanup can be retried safely.
   * @returns {Promise<{ok:true, removed:boolean, path:string, message:string}>}
   */
  async removeWorktree({ project, worktree, force = true }) {
    const repo = project?.path;
    if (!repo) throw new GitError('removeWorktree 需要 project.path', { code: 'git_invalid_args' });
    const resolved = path.resolve(String(worktree ?? ''));
    this.assertWorktreeCwd(resolved, project);
    if (!(await this._dirExists(resolved))) {
      await this._git(repo, ['worktree', 'prune'], { allowFail: true });
      return { ok: true, removed: false, path: resolved, message: 'worktree 不存在，无需清理' };
    }
    const args = force ? ['worktree', 'remove', '--force', resolved] : ['worktree', 'remove', resolved];
    const res = await this._git(repo, args, {
      allowFail: true,
      timeoutMs: 120_000,
    });
    if (!res.ok) {
      throw new GitError(`git worktree remove 失败：${gitFailureText(res)}`, {
        args: ['-C', repo, ...args],
        cwd: repo,
        stderr: res.stderr,
        stdout: res.stdout,
      });
    }
    await this._git(repo, ['worktree', 'prune'], { allowFail: true });
    return { ok: true, removed: true, path: resolved, message: 'worktree 已清理，分支保留' };
  }

  async listWorktrees(projectPath) {
    const res = await this._git(projectPath, ['worktree', 'list', '--porcelain'], { allowFail: true });
    if (!res.ok) return [];
    const entries = [];
    let current = null;
    for (const line of res.stdout.split('\n')) {
      if (line.startsWith('worktree ')) {
        current = { path: line.slice('worktree '.length).trim(), branch: null, head: null };
        entries.push(current);
      } else if (current && line.startsWith('branch ')) {
        current.branch = line.slice('branch '.length).replace('refs/heads/', '');
      } else if (current && line.startsWith('HEAD ')) {
        current.head = line.slice('HEAD '.length).trim();
      }
    }
    return entries;
  }

  /** Delete a local branch on explicit request (e.g. cleanup after the user confirms). */
  async deleteBranch(projectPath, branch, { force = false } = {}) {
    const repo = String(projectPath ?? '').trim();
    const target = String(branch ?? '').trim();
    if (!repo || !target) throw new GitError('deleteBranch 需要项目路径与分支名', { code: 'git_invalid_args' });
    await this._git(repo, ['branch', force ? '-D' : '-d', target]);
    return true;
  }
}

export function createGitOps(options = {}) {
  return new GitOps(options);
}

export { samePath, isInside };
