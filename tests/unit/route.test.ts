import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  FLOW_NODES,
  SETTINGS_SECTIONS,
  currentHash,
  parseRoute,
  readInitialRoute,
  routeToHash,
  type AppRoute,
  type SettingsSection,
} from '@/lib/route';

afterEach(() => {
  vi.unstubAllGlobals();
  window.location.hash = '';
});

describe('route constants', () => {
  it('exposes the eight flow nodes in order', () => {
    expect([...FLOW_NODES]).toEqual([
      'clarify',
      'design',
      'api',
      'implement',
      'accept',
      'self-check',
      'recovery',
      'submit',
    ]);
  });

  it('exposes the four settings sections', () => {
    expect([...SETTINGS_SECTIONS]).toEqual(['connectors', 'skills', 'self-check', 'reminders']);
  });
});

describe('parseRoute', () => {
  it('falls back to the projects page for empty or missing hashes', () => {
    expect(parseRoute(null)).toEqual({ page: 'projects' });
    expect(parseRoute(undefined)).toEqual({ page: 'projects' });
    expect(parseRoute('')).toEqual({ page: 'projects' });
    expect(parseRoute('#')).toEqual({ page: 'projects' });
    expect(parseRoute('#/')).toEqual({ page: 'projects' });
    expect(parseRoute('#///')).toEqual({ page: 'projects' });
    expect(parseRoute('#/projects')).toEqual({ page: 'projects' });
    expect(parseRoute('#/projects/')).toEqual({ page: 'projects' });
  });

  it('parses the projects page', () => {
    expect(parseRoute('#/projects')).toEqual({ page: 'projects' });
    expect(parseRoute('projects')).toEqual({ page: 'projects' });
  });

  it('parses settings with and without a known section', () => {
    expect(parseRoute('#/settings')).toEqual({ page: 'settings' });
    expect(parseRoute('#/settings/connectors')).toEqual({ page: 'settings', section: 'connectors' });
    expect(parseRoute('#/settings/skills')).toEqual({ page: 'settings', section: 'skills' });
    expect(parseRoute('#/settings/self-check')).toEqual({ page: 'settings', section: 'self-check' });
    expect(parseRoute('#/settings/reminders')).toEqual({ page: 'settings', section: 'reminders' });
    // Legacy section names redirect to their new homes.
    expect(parseRoute('#/settings/defaults')).toEqual({ page: 'settings', section: 'self-check' });
    expect(parseRoute('#/settings/agents')).toEqual({ page: 'settings', section: 'connectors' });
    expect(parseRoute('#/settings/unknown')).toEqual({ page: 'settings' });
    expect(parseRoute('#/settings/skills?tab=x')).toEqual({ page: 'settings', section: 'skills' });
    // Trailing segments beyond the section are ignored.
    expect(parseRoute('#/settings/skills/extra')).toEqual({ page: 'settings', section: 'skills' });
  });

  it('parses the reminders page', () => {
    expect(parseRoute('#/reminders')).toEqual({ page: 'reminders' });
    expect(parseRoute('#/reminders/anything')).toEqual({ page: 'reminders' });
  });

  it('returns projects for unknown roots and incomplete project paths', () => {
    expect(parseRoute('#/wat')).toEqual({ page: 'projects' });
    expect(parseRoute('#/projects/p1/unknown')).toEqual({ page: 'project', projectId: 'p1' });
    expect(parseRoute('#/projects/p1/iterations')).toEqual({ page: 'project', projectId: 'p1' });
    expect(parseRoute('#/projects/p1/iterations/')).toEqual({ page: 'project', projectId: 'p1' });
  });

  it('parses a project page', () => {
    expect(parseRoute('#/projects/p-panda')).toEqual({ page: 'project', projectId: 'p-panda' });
    expect(parseRoute('/projects/p-panda')).toEqual({ page: 'project', projectId: 'p-panda' });
    expect(parseRoute('projects/p-panda')).toEqual({ page: 'project', projectId: 'p-panda' });
  });

  it('parses wizard steps and rejects out-of-range or invalid steps', () => {
    expect(parseRoute('#/projects/p/wizard')).toEqual({ page: 'wizard', projectId: 'p' });
    expect(parseRoute('#/projects/p/wizard?step=1')).toEqual({ page: 'wizard', projectId: 'p', step: 1 });
    expect(parseRoute('#/projects/p/wizard?step=3')).toEqual({ page: 'wizard', projectId: 'p', step: 3 });
    expect(parseRoute('#/projects/p/wizard?step=2&other=1')).toEqual({ page: 'wizard', projectId: 'p', step: 2 });
    expect(parseRoute('#/projects/p/wizard?step=0')).toEqual({ page: 'wizard', projectId: 'p' });
    expect(parseRoute('#/projects/p/wizard?step=4')).toEqual({ page: 'wizard', projectId: 'p' });
    expect(parseRoute('#/projects/p/wizard?step=5')).toEqual({ page: 'wizard', projectId: 'p' });
    expect(parseRoute('#/projects/p/wizard?step=2.5')).toEqual({ page: 'wizard', projectId: 'p' });
    expect(parseRoute('#/projects/p/wizard?step=abc')).toEqual({ page: 'wizard', projectId: 'p' });
    expect(parseRoute('#/projects/p/wizard?step=')).toEqual({ page: 'wizard', projectId: 'p' });
  });

  it('parses workbench routes with a valid node', () => {
    for (const node of FLOW_NODES) {
      expect(parseRoute(`#/projects/p/iterations/it/${node}`)).toEqual({
        page: 'workbench',
        projectId: 'p',
        iterationId: 'it',
        node,
      });
    }
  });

  it('drops unknown flow nodes on workbench routes', () => {
    expect(parseRoute('#/projects/p/iterations/it')).toEqual({
      page: 'workbench',
      projectId: 'p',
      iterationId: 'it',
    });
    expect(parseRoute('#/projects/p/iterations/it/bogus')).toEqual({
      page: 'workbench',
      projectId: 'p',
      iterationId: 'it',
    });
    expect(parseRoute('#/projects/p/iterations/it/design/extra')).toEqual({
      page: 'workbench',
      projectId: 'p',
      iterationId: 'it',
      node: 'design',
    });
  });

  it('decodes percent-encoded segments safely', () => {
    expect(parseRoute('#/projects/my%20project')).toEqual({ page: 'project', projectId: 'my project' });
    expect(parseRoute('#/projects/%E9%A1%B9%E7%9B%AE')).toEqual({ page: 'project', projectId: '项目' });
    expect(parseRoute('#/projects/a%2Fb/iterations/it%2B1')).toEqual({
      page: 'workbench',
      projectId: 'a/b',
      iterationId: 'it+1',
    });
    // A malformed escape must not throw; the raw segment is used as-is.
    expect(parseRoute('#/projects/%E0%A4%A')).toEqual({ page: 'project', projectId: '%E0%A4%A' });
    expect(parseRoute('#/projects/bad%')).toEqual({ page: 'project', projectId: 'bad%' });
  });

  it('handles query strings on non-wizard routes without leaking them into ids', () => {
    expect(parseRoute('#/projects/p?x=1')).toEqual({ page: 'project', projectId: 'p' });
    expect(parseRoute('#/projects/p/iterations/it/design?from=notification')).toEqual({
      page: 'workbench',
      projectId: 'p',
      iterationId: 'it',
      node: 'design',
    });
    expect(parseRoute('#/settings?section=skills')).toEqual({ page: 'settings' });
    expect(parseRoute('#/reminders?x=1')).toEqual({ page: 'reminders' });
  });
});

describe('routeToHash', () => {
  it('serializes every route kind', () => {
    expect(routeToHash({ page: 'projects' })).toBe('#/projects');
    expect(routeToHash({ page: 'reminders' })).toBe('#/reminders');
    expect(routeToHash({ page: 'settings' })).toBe('#/settings');
    expect(routeToHash({ page: 'settings', section: 'skills' })).toBe('#/settings/skills');
    expect(routeToHash({ page: 'project', projectId: 'p' })).toBe('#/projects/p');
    expect(routeToHash({ page: 'wizard', projectId: 'p' })).toBe('#/projects/p/wizard');
    expect(routeToHash({ page: 'wizard', projectId: 'p', step: 3 })).toBe('#/projects/p/wizard?step=3');
    expect(routeToHash({ page: 'workbench', projectId: 'p', iterationId: 'it' })).toBe('#/projects/p/iterations/it');
    expect(routeToHash({ page: 'workbench', projectId: 'p', iterationId: 'it', node: 'submit' })).toBe(
      '#/projects/p/iterations/it/submit',
    );
  });

  it('encodes ids in project, wizard and workbench hashes', () => {
    expect(routeToHash({ page: 'project', projectId: 'a b/c' })).toBe('#/projects/a%20b%2Fc');
    expect(routeToHash({ page: 'wizard', projectId: '项目' })).toBe(`#/projects/${encodeURIComponent('项目')}/wizard`);
    expect(routeToHash({ page: 'workbench', projectId: 'p 1', iterationId: 'it#2', node: 'design' })).toBe(
      `#/projects/${encodeURIComponent('p 1')}/iterations/${encodeURIComponent('it#2')}/design`,
    );
  });

  it('falls back to projects for an unknown page', () => {
    const bogus = { page: 'nope' } as unknown as AppRoute;
    expect(routeToHash(bogus)).toBe('#/projects');
  });

  it('round-trips every route shape through parseRoute', () => {
    const routes: AppRoute[] = [
      { page: 'projects' },
      { page: 'reminders' },
      { page: 'settings' },
      ...[...SETTINGS_SECTIONS].map((section): AppRoute => ({ page: 'settings', section: section as SettingsSection })),
      { page: 'project', projectId: 'p-panda' },
      { page: 'project', projectId: 'a b/c' },
      { page: 'wizard', projectId: 'p-panda' },
      { page: 'wizard', projectId: 'p-panda', step: 2 },
      { page: 'workbench', projectId: 'p-panda', iterationId: 'it-712374811' },
      { page: 'workbench', projectId: 'p-panda', iterationId: 'it-712374811', node: 'self-check' },
    ];
    for (const route of routes) {
      expect(parseRoute(routeToHash(route))).toEqual(route);
    }
  });
});

describe('currentHash / readInitialRoute', () => {
  it('returns the projects hash when the location hash is empty', () => {
    window.location.hash = '';
    expect(currentHash()).toBe('#/projects');
    expect(readInitialRoute()).toEqual({ page: 'projects' });
  });

  it('reads the live location hash', () => {
    window.location.hash = '#/projects/p-panda/iterations/it-712374811/design';
    expect(currentHash()).toBe('#/projects/p-panda/iterations/it-712374811/design');
    expect(readInitialRoute()).toEqual({
      page: 'workbench',
      projectId: 'p-panda',
      iterationId: 'it-712374811',
      node: 'design',
    });
  });

  it('falls back to projects when no window global exists', () => {
    vi.stubGlobal('window', undefined);
    expect(currentHash()).toBe('#/projects');
    expect(readInitialRoute()).toEqual({ page: 'projects' });
  });
});
