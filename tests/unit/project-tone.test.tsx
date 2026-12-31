import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { StoryPilotApp } from '@/App';
import { createFixedDemoSnapshot } from '@/lib/fixtures';
import { MockStoryPilotApi } from '@/lib/mockApi';
import { PROJECT_TONES, assignProjectTones } from '@/lib/projectTone';

describe('project icon tones', () => {
  it('gives every visible project card a distinct tone from the green palette', () => {
    const snapshot = createFixedDemoSnapshot('clarify');
    const api = new MockStoryPilotApi(snapshot);
    render(<StoryPilotApp api={api} initialSnapshot={snapshot} initialRoute={{ page: 'projects' }} syncHash={false} />);

    const tones = snapshot.projects.map((project) => {
      const icon = screen.getByTestId(`project-card-${project.id}`).querySelector('.project-icon');
      expect(icon).not.toBeNull();
      return icon?.getAttribute('data-tone') ?? '';
    });

    expect(tones.every((tone) => (PROJECT_TONES as readonly string[]).includes(tone))).toBe(true);
    expect(new Set(tones).size).toBe(snapshot.projects.length);
  });

  it('keeps an existing project tone stable and avoids collisions for up to the palette size', () => {
    const ids = ['p-panda', 'p-data', 'p-claw', 'p-portal', 'p-admin', 'p-dashboard', 'p-extra'];
    const projects = ids.map((id) => ({ id, title: id }));
    const assigned = assignProjectTones(projects);

    expect([...assigned.entries()]).toEqual([...assignProjectTones(projects).entries()]);
    expect(new Set(ids.slice(0, PROJECT_TONES.length).map((id) => assigned.get(id))).size).toBe(PROJECT_TONES.length);

    const extended = assignProjectTones([...projects, { id: 'p-later', title: 'later' }]);
    expect(extended.get('p-panda')).toBe(assigned.get('p-panda'));
    expect(extended.get('p-data')).toBe(assigned.get('p-data'));

    const renamed = assignProjectTones([{ id: 'p-panda', title: 'Renamed project' }]);
    expect(renamed.get('p-panda')).toBe(assignProjectTones([{ id: 'p-panda', title: 'Other title' }]).get('p-panda'));
  });
});
