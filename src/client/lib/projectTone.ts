/**
 * Deterministic icon tones for project cards.
 *
 * Every tone stays inside the product's green family (emerald → teal → aqua → lime → olive → sage)
 * so cards remain visually distinguishable without breaking the green brand. Tones are chosen from
 * the stable project id and skip tones already taken by earlier cards, which guarantees that the
 * first six visible projects never share an icon colour.
 */
export const PROJECT_TONES = ['jade', 'teal', 'aqua', 'lime', 'olive', 'sage'] as const;

export type ProjectTone = (typeof PROJECT_TONES)[number];

interface ProjectToneInput {
  id: string;
  title?: string;
}

/** FNV-1a: small, deterministic, and independent of title/name changes. */
function stableHash(value: string): number {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

export function assignProjectTones(projects: ReadonlyArray<ProjectToneInput>): Map<string, ProjectTone> {
  const assigned = new Map<string, ProjectTone>();
  const used = new Set<ProjectTone>();

  for (const project of projects) {
    if (assigned.has(project.id)) continue;
    const start = stableHash(project.id) % PROJECT_TONES.length;
    let picked = PROJECT_TONES[start];
    for (let offset = 0; offset < PROJECT_TONES.length; offset += 1) {
      const candidate = PROJECT_TONES[(start + offset) % PROJECT_TONES.length];
      if (!used.has(candidate)) {
        picked = candidate;
        break;
      }
    }
    used.add(picked);
    assigned.set(project.id, picked);
  }

  return assigned;
}
