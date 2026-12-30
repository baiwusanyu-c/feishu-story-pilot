import type { FlowNodeKey } from '../types';

export type SettingsSection = 'connectors' | 'skills' | 'self-check' | 'reminders';

export type AppRoute =
  | { page: 'projects' }
  | { page: 'project'; projectId: string }
  | { page: 'wizard'; projectId: string; step?: number }
  | { page: 'workbench'; projectId: string; iterationId: string; node?: FlowNodeKey }
  | { page: 'settings'; section?: SettingsSection }
  | { page: 'reminders' };

export const FLOW_NODES: readonly FlowNodeKey[] = [
  'clarify',
  'design',
  'api',
  'implement',
  'accept',
  'self-check',
  'recovery',
  'submit',
];

export const SETTINGS_SECTIONS: readonly SettingsSection[] = ['connectors', 'skills', 'self-check', 'reminders'];

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function parseRoute(hash: string | null | undefined): AppRoute {
  const raw = (hash ?? '').replace(/^#/, '').replace(/^\/+/, '');
  if (!raw) return { page: 'projects' };
  const [pathPart = '', queryPart = ''] = raw.split('?');
  const segments = pathPart.split('/').filter(Boolean).map(safeDecode);
  const params = new URLSearchParams(queryPart);

  if (segments[0] === 'settings') {
    let maybe = segments[1] as string | undefined;
    // Backwards-compatible hash aliases from the old four-section layout.
    if (maybe === 'defaults') maybe = 'self-check';
    if (maybe === 'agents') maybe = 'connectors';
    const section =
      maybe && SETTINGS_SECTIONS.includes(maybe as SettingsSection) ? (maybe as SettingsSection) : undefined;
    return { page: 'settings', ...(section ? { section } : {}) };
  }
  if (segments[0] === 'reminders') return { page: 'reminders' };
  if (segments[0] !== 'projects' || segments.length < 2) return { page: 'projects' };

  const projectId = segments[1] ?? '';
  const rest = segments[2];
  if (rest === 'wizard') {
    const stepRaw = Number(params.get('step'));
    const step = Number.isInteger(stepRaw) && stepRaw >= 1 && stepRaw <= 3 ? stepRaw : undefined;
    return { page: 'wizard', projectId, ...(step ? { step } : {}) };
  }
  if (rest === 'iterations' && segments[3]) {
    const iterationId = segments[3];
    const nodeRaw = segments[4] as FlowNodeKey | undefined;
    const node = nodeRaw && FLOW_NODES.includes(nodeRaw) ? nodeRaw : undefined;
    return { page: 'workbench', projectId, iterationId, ...(node ? { node } : {}) };
  }
  return { page: 'project', projectId };
}

export function routeToHash(route: AppRoute): string {
  switch (route.page) {
    case 'projects':
      return '#/projects';
    case 'settings': {
      return route.section ? `#/settings/${route.section}` : '#/settings';
    }
    case 'reminders':
      return '#/reminders';
    case 'project':
      return `#/projects/${encodeURIComponent(route.projectId)}`;
    case 'wizard': {
      const query = route.step ? `?step=${route.step}` : '';
      return `#/projects/${encodeURIComponent(route.projectId)}/wizard${query}`;
    }
    case 'workbench': {
      const base = `#/projects/${encodeURIComponent(route.projectId)}/iterations/${encodeURIComponent(route.iterationId)}`;
      return route.node ? `${base}/${route.node}` : base;
    }
    default:
      return '#/projects';
  }
}

export function currentHash(): string {
  if (typeof window === 'undefined') return '#/projects';
  return window.location.hash || '#/projects';
}

export function readInitialRoute(): AppRoute {
  if (typeof window === 'undefined') return { page: 'projects' };
  return parseRoute(window.location.hash);
}
