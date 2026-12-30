/**
 * Self-check prompt resolution and project storage.
 *
 * Four levels resolve through one explicit chain:
 *   task override > project override (<project>/.story-pilot/self-check.md) > global custom > built-in.
 *
 * The project file is a regular repository file: we never add it to .gitignore and never commit it.
 * The caller writes only the prompt itself; whether to track it in Git is the user's decision.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { BUILTIN_SELF_CHECK_PROMPT } from './prompts.js';
import { sha256Hex } from './skills.js';
import { writeTextAtomic } from './util/jsonfile.js';

export const PROJECT_SELF_CHECK_DIR = '.story-pilot';
export const PROJECT_SELF_CHECK_FILE = 'self-check.md';
export const PROJECT_SELF_CHECK_RELATIVE_PATH = `${PROJECT_SELF_CHECK_DIR}/${PROJECT_SELF_CHECK_FILE}`;

/** Normalize prompt text without changing meaningful internal formatting. */
export function normalizeSelfCheckPrompt(value) {
  if (typeof value !== 'string') return '';
  return value
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/g, ''))
    .join('\n')
    .trim();
}

/** Built-in checklist (normalized). */
export function getBuiltinSelfCheckPrompt() {
  return normalizeSelfCheckPrompt(BUILTIN_SELF_CHECK_PROMPT);
}

/** Global custom prompt when configured, otherwise the built-in template. */
export function getGlobalSelfCheckPrompt(state) {
  return normalizeSelfCheckPrompt(state?.settings?.globalSelfCheckPrompt) || getBuiltinSelfCheckPrompt();
}

/** Whether a global custom prompt is configured (non-empty after normalization). */
export function isGlobalSelfCheckPromptCustom(state) {
  return normalizeSelfCheckPrompt(state?.settings?.globalSelfCheckPrompt).length > 0;
}

/** Absolute path of the project-level override file. */
export function projectSelfCheckPromptPath(projectPath) {
  return path.join(String(projectPath ?? ''), PROJECT_SELF_CHECK_DIR, PROJECT_SELF_CHECK_FILE);
}

/**
 * Read a project override. Missing (or unreadable) files mean "inherit"; a broken file must not
 * crash snapshot building or block a run.
 */
export function readProjectSelfCheckPrompt(projectPath) {
  if (!projectPath) return null;
  try {
    return normalizeSelfCheckPrompt(fs.readFileSync(projectSelfCheckPromptPath(projectPath), 'utf8')) || null;
  } catch {
    return null;
  }
}

/** Persist an explicit project override. Throws for empty text after normalization. */
export async function writeProjectSelfCheckPrompt(projectPath, prompt) {
  const normalized = normalizeSelfCheckPrompt(prompt);
  if (!normalized) throw new Error('自检提示词不能为空');
  await writeTextAtomic(projectSelfCheckPromptPath(projectPath), `${normalized}\n`);
}

/** Remove a project override. A missing file (already inheriting) is a successful no-op. */
export async function removeProjectSelfCheckPrompt(projectPath) {
  try {
    await fsp.unlink(projectSelfCheckPromptPath(projectPath));
  } catch (error) {
    if (error?.code !== 'ENOENT' && error?.code !== 'ENOTDIR') throw error;
  }
}

function clampRounds(value, fallback) {
  const coerce = (raw) => {
    const n = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : raw;
    return typeof n === 'number' && Number.isFinite(n) ? Math.trunc(n) : null;
  };
  const primary = coerce(value);
  const secondary = coerce(fallback);
  const base = primary ?? secondary ?? 3;
  return Math.min(10, Math.max(1, base));
}

/**
 * Resolve the baseline (project > global > built-in) for an iteration, freezing the effective
 * prompt hash and the clamped max-rounds setting.
 */
export function resolveSelfCheckBaseline({ state, projectPath, maxRounds } = {}) {
  const projectPrompt = readProjectSelfCheckPrompt(projectPath);
  const globalPrompt = normalizeSelfCheckPrompt(state?.settings?.globalSelfCheckPrompt) || null;
  const builtinPrompt = getBuiltinSelfCheckPrompt();
  const source = projectPrompt ? 'project' : globalPrompt ? 'global' : 'builtin';
  const prompt = projectPrompt || globalPrompt || builtinPrompt;
  const fallbackRounds = state?.settings?.selfCheckMaxRounds ?? 3;
  return {
    source,
    projectPrompt,
    globalPrompt,
    builtinPrompt,
    promptSha256: sha256Hex(prompt),
    maxRounds: clampRounds(maxRounds, fallbackRounds),
  };
}

/**
 * Resolve the effective prompt for one task: non-empty task prompt wins, otherwise inherit the
 * baseline prompt and source.
 */
export function resolveTaskSelfCheckPrompt({ taskPrompt, baseline } = {}) {
  const own = normalizeSelfCheckPrompt(taskPrompt);
  if (own) return { prompt: own, source: 'task', promptSha256: sha256Hex(own) };
  const projectPrompt = normalizeSelfCheckPrompt(baseline?.projectPrompt) || null;
  const globalPrompt = normalizeSelfCheckPrompt(baseline?.globalPrompt) || null;
  const builtinPrompt = normalizeSelfCheckPrompt(baseline?.builtinPrompt) || getBuiltinSelfCheckPrompt();
  const prompt = projectPrompt || globalPrompt || builtinPrompt;
  const source = projectPrompt ? 'project' : globalPrompt ? 'global' : 'builtin';
  return { prompt, source, promptSha256: sha256Hex(prompt) };
}
