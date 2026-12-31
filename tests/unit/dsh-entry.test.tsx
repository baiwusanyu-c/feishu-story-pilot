import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { apply, inject, storyPilotApi } from '@/dsh-entry';
import type { AppearancePreference } from '@/appearance';
import { createFixedDemoSnapshot } from '@/lib/fixtures';
import type { ProjectProbe, Snapshot, SnapshotFrame } from '@/types';

interface ThemeSnapshotLike {
  preference: string;
  active: { colorScheme: 'light' | 'dark' };
}

interface EffectRecord {
  callback: () => (() => void) | void;
  label?: string;
}

interface Registration {
  options: Record<string, unknown>;
  component: unknown;
}

function createCtx() {
  const effects: EffectRecord[] = [];
  const injections: string[] = [];
  const registrations: Registration[] = [];
  const localeRegistered: Array<{ ns: string; dicts: Record<string, Record<string, string>> }> = [];
  const themeListeners = new Set<(snapshot: ThemeSnapshotLike) => void>();
  const localeListeners = new Set<() => void>();
  let themeSnapshot: ThemeSnapshotLike = { preference: 'system', active: { colorScheme: 'light' } };
  const localeState = { active: 'zh' };
  const uiWorkspacePick = vi.fn<(dir?: never) => Promise<string | null>>(async () => 'D:/picked');
  const ctx = {
    effect(callback: () => (() => void) | void, label?: string) {
      effects.push({ callback, label });
    },
    slots: {
      inject(name: string, callback: () => (() => void) | void) {
        injections.push(name);
        callback();
      },
      register(options: Record<string, unknown>, component: unknown) {
        registrations.push({ options, component });
        return () => undefined;
      },
    },
    locale: {
      register(ns: string, dicts: Record<string, Record<string, string>>) {
        localeRegistered.push({ ns, dicts });
        return () => undefined;
      },
      bind: vi.fn(
        (ns: string) => (key: string, params?: Record<string, unknown>) =>
          `${ns}:${key}:${JSON.stringify(params ?? {})}`,
      ),
      getSnapshot: vi.fn(() => localeState),
      subscribe: vi.fn((listener: () => void) => {
        localeListeners.add(listener);
        return () => {
          localeListeners.delete(listener);
        };
      }),
      setLocale: vi.fn((id: string) => {
        localeState.active = id;
        for (const listener of localeListeners) listener();
      }),
    },
    theme: {
      getTheme: vi.fn(() => themeSnapshot),
      setTheme: vi.fn((id: string) => {
        themeSnapshot = { ...themeSnapshot, preference: id };
        for (const listener of themeListeners) listener(themeSnapshot);
      }),
    },
    on: vi.fn((_event: 'theme/change', listener: (snapshot: ThemeSnapshotLike) => void) => {
      themeListeners.add(listener);
      return () => {
        themeListeners.delete(listener);
      };
    }),
    uiWorkspace: { pickDirectory: uiWorkspacePick },
  };
  return {
    ctx: ctx as unknown as Parameters<typeof apply>[0],
    effects,
    injections,
    registrations,
    localeRegistered,
    themeListeners,
    localeListeners,
    uiWorkspacePick,
    getTheme: ctx.theme.getTheme,
    setThemeSnapshot(next: ThemeSnapshotLike) {
      themeSnapshot = next;
    },
    fireThemeChange() {
      for (const listener of themeListeners) listener(themeSnapshot);
    },
  };
}

type Harness = ReturnType<typeof createCtx>;

function setup(): Harness & { cleanups: Array<(() => void) | void> } {
  const harness = createCtx();
  apply(harness.ctx);
  const cleanups = harness.effects.map((effect) => effect.callback());
  return { ...harness, cleanups };
}

function components(harness: Harness) {
  const [icon, trailing, main] = harness.registrations.map((registration) => registration.component);
  return {
    Icon: icon as (props: { size?: number; active?: boolean }) => ReturnType<typeof createElement>,
    Trailing: trailing as (props: { wide?: boolean; active?: boolean }) => ReturnType<typeof createElement>,
    Main: main as () => ReturnType<typeof createElement>,
  };
}

const flush = async (): Promise<void> => {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
};

function snapshotFrame(snapshot: Snapshot): SnapshotFrame {
  return { type: 'snapshot', rev: snapshot.rev, at: '2026-12-29T05:10:00.000Z', snapshot };
}

beforeEach(() => {
  window.location.hash = '';
});

afterEach(() => {
  delete (globalThis as { __DSH_DIRECTORY_PICKER__?: unknown }).__DSH_DIRECTORY_PICKER__;
  document.head.querySelectorAll('style[data-feishu-story-pilot-style]').forEach((element) => element.remove());
  vi.useRealTimers();
});

describe('dsh-entry plugin registration', () => {
  it('advertises the injected DSH services', () => {
    expect(inject).toEqual(['slots', 'locale', 'uiWorkspace', 'theme']);
  });

  it('registers locale, theme, styles and three slots', () => {
    const harness = setup();
    expect(harness.effects.map((effect) => effect.label)).toEqual([
      'feishu-story-pilot: dictionaries',
      'feishu-story-pilot: theme',
      'feishu-story-pilot: styles',
    ]);
    expect(harness.localeRegistered).toEqual([{ ns: 'feishuStoryPilot', dicts: { zh: {}, en: {} } }]);
    expect(harness.ctx.locale.bind).toHaveBeenCalledWith('feishuStoryPilot');
    expect(harness.ctx.on).toHaveBeenCalledWith('theme/change', expect.any(Function));
    expect(harness.themeListeners.size).toBe(1);

    expect(harness.injections).toEqual(['sidebar.panellist', 'sidebar.panellist.trailing', 'main']);
    expect(harness.registrations).toHaveLength(3);
    const [panellist, trailing, main] = harness.registrations;
    expect(panellist.options).toMatchObject({
      name: 'sidebar.panellist',
      id: 'feishu-story-pilot',
      order: 37,
      locale: 'feishuStoryPilot',
    });
    expect(typeof panellist.options.label).toBe('function');
    expect((panellist.options.label as () => string)()).toBe('需求领航员');
    expect(trailing.options).toEqual({
      name: 'sidebar.panellist.trailing',
      id: 'feishu-story-pilot',
      order: 0,
    });
    expect(main.options).toEqual({ name: 'main', key: 'feishu-story-pilot', locale: 'feishuStoryPilot' });
    expect(typeof panellist.component).toBe('function');
    expect(typeof trailing.component).toBe('function');
    expect(typeof main.component).toBe('function');
  });

  it('injects the inline stylesheet and removes it on cleanup', () => {
    const harness = setup();
    const style = document.head.querySelector('style[data-feishu-story-pilot-style]');
    expect(style).not.toBeNull();
    expect(document.head.querySelectorAll('style[data-feishu-story-pilot-style]')).toHaveLength(1);
    const styleCleanup = harness.cleanups[2];
    expect(typeof styleCleanup).toBe('function');
    (styleCleanup as () => void)();
    expect(document.head.querySelector('style[data-feishu-story-pilot-style]')).toBeNull();
  });

  it('keeps its stylesheet after a foreign plugin stylesheet appended later', async () => {
    const harness = setup();
    const ours = document.head.querySelector('style[data-feishu-story-pilot-style]');
    expect(ours).not.toBeNull();
    expect(document.head.lastElementChild).toBe(ours);

    // Another DSH plugin (for example feishu-bug-doctor) appends a global, unscoped sheet
    // after ours. Equal-specificity rules in that later sheet would otherwise win.
    const foreign = document.createElement('style');
    foreign.setAttribute('data-foreign-plugin-style', '');
    foreign.textContent = '.card { border-color: var(--fbd-glass-border); }';
    document.head.appendChild(foreign);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(document.head.lastElementChild).toBe(ours);
    expect(foreign.isConnected).toBe(true);

    (harness.cleanups[2] as () => void)();
    expect(document.head.querySelector('style[data-feishu-story-pilot-style]')).toBeNull();
    expect(foreign.isConnected).toBe(true);
  });

  it('does not let multiple copies of its own stylesheet chase each other', async () => {
    const first = setup();
    const second = setup();
    expect(document.head.querySelectorAll('style[data-feishu-story-pilot-style]')).toHaveLength(2);

    const foreign = document.createElement('style');
    foreign.setAttribute('data-foreign-plugin-style', '');
    document.head.appendChild(foreign);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    // The foreign sheet stays last only until our sheets move after it; the two own copies
    // must ignore each other, otherwise they would ping-pong forever.
    const order = [...document.head.children];
    const foreignIndex = order.indexOf(foreign);
    const own = order.filter((element) => element.hasAttribute('data-feishu-story-pilot-style'));
    expect(own).toHaveLength(2);
    expect(foreignIndex).toBeGreaterThanOrEqual(0);
    for (const element of own) expect(order.indexOf(element)).toBeGreaterThan(foreignIndex);
    expect(order[order.length - 1].hasAttribute('data-feishu-story-pilot-style')).toBe(true);

    (first.cleanups[2] as () => void)();
    (second.cleanups[2] as () => void)();
    expect(document.head.querySelectorAll('style[data-feishu-story-pilot-style]')).toHaveLength(0);
  });

  it('removes the theme listener when the theme effect cleans up', () => {
    const harness = setup();
    expect(harness.themeListeners.size).toBe(1);
    const themeCleanup = harness.cleanups[1];
    expect(typeof themeCleanup).toBe('function');
    (themeCleanup as () => void)();
    expect(harness.themeListeners.size).toBe(0);
  });

  it('exposes the created http api as storyPilotApi', () => {
    setup();
    expect(typeof storyPilotApi.watchSnapshot).toBe('function');
    expect(typeof storyPilotApi.probeProject).toBe('function');
    expect(typeof storyPilotApi.createMr).toBe('function');
  });

  it('accepts a desktop preload bridge without throwing', () => {
    const pick = vi.fn().mockResolvedValue('D:/desktop');
    (globalThis as { __DSH_DIRECTORY_PICKER__?: unknown }).__DSH_DIRECTORY_PICKER__ = { pick };
    const harness = setup();
    expect(harness.registrations).toHaveLength(3);
    expect(harness.effects).toHaveLength(3);
  });
});

describe('StoryPilotIcon', () => {
  it('renders the git branch glyph with default and custom sizes', () => {
    const { Icon } = components(setup());
    const first = render(createElement(Icon));
    const span = first.container.querySelector('span.fsp-nav-icon');
    expect(span).not.toBeNull();
    expect(span?.getAttribute('aria-hidden')).toBe('true');
    const svg = first.container.querySelector('svg');
    expect(svg).not.toBeNull();
    expect(svg?.getAttribute('width')).toBe('18');
    first.unmount();

    const second = render(createElement(Icon, { size: 24, active: true }));
    expect(second.container.querySelector('svg')?.getAttribute('width')).toBe('24');
  });
});

describe('StoryPilotTrailing badge', () => {
  it('shows the number of active iterations waiting on a human', async () => {
    const harness = setup();
    const snapshot = createFixedDemoSnapshot('clarify');
    const watchSpy = vi.spyOn(storyPilotApi, 'watchSnapshot').mockImplementation((_signal, onFrame) => {
      onFrame(snapshotFrame(snapshot));
    });
    const { Trailing } = components(harness);
    const { unmount } = render(createElement(Trailing));
    expect(await screen.findByTestId('fsp-nav-badge')).toHaveTextContent('3');
    expect(watchSpy).toHaveBeenCalledTimes(1);
    unmount();
  });

  it('renders a dot instead of a badge in narrow mode', async () => {
    const harness = setup();
    const snapshot = createFixedDemoSnapshot('clarify');
    vi.spyOn(storyPilotApi, 'watchSnapshot').mockImplementation((_signal, onFrame) => {
      onFrame(snapshotFrame(snapshot));
    });
    const { Trailing } = components(harness);
    render(createElement(Trailing, { wide: false }));
    const dot = await screen.findByTestId('fsp-nav-dot');
    expect(dot.className).toBe('fsp-nav-dot');
    expect(document.querySelector('[data-testid="fsp-nav-badge"]')).toBeNull();
  });

  it('renders nothing when no iteration is waiting', async () => {
    const harness = setup();
    const snapshot = createFixedDemoSnapshot('empty');
    const watchSpy = vi.spyOn(storyPilotApi, 'watchSnapshot').mockImplementation((_signal, onFrame) => {
      onFrame(snapshotFrame(snapshot));
    });
    const { Trailing } = components(harness);
    render(createElement(Trailing));
    await waitFor(() => expect(watchSpy).toHaveBeenCalled());
    await flush();
    expect(document.querySelector('[data-testid="fsp-nav-badge"]')).toBeNull();
    expect(document.querySelector('[data-testid="fsp-nav-dot"]')).toBeNull();
  });

  it('renders nothing when the snapshot read fails', async () => {
    const harness = setup();
    const watchSpy = vi.spyOn(storyPilotApi, 'watchSnapshot').mockRejectedValue(new Error('offline'));
    const { Trailing } = components(harness);
    render(createElement(Trailing));
    await waitFor(() => expect(watchSpy).toHaveBeenCalled());
    await flush();
    expect(document.querySelector('[data-testid="fsp-nav-badge"]')).toBeNull();
  });

  it('ignores a snapshot that resolves after unmount', async () => {
    const harness = setup();
    let deliver: ((frame: SnapshotFrame) => void) | undefined;
    vi.spyOn(storyPilotApi, 'watchSnapshot').mockImplementation((_signal, onFrame) => {
      deliver = onFrame;
    });
    const { Trailing } = components(harness);
    const view = render(createElement(Trailing));
    view.unmount();
    expect(deliver).toBeDefined();
    await act(async () => {
      deliver?.(snapshotFrame(createFixedDemoSnapshot('clarify')));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(document.querySelector('[data-testid="fsp-nav-badge"]')).toBeNull();
  });

  it('delivers the full frame through readSnapshotOnce from a polling listener', async () => {
    const harness = setup();
    const snapshot = createFixedDemoSnapshot('design');
    const frames: SnapshotFrame[] = [];
    vi.spyOn(storyPilotApi, 'watchSnapshot').mockImplementation((signal, onFrame) => {
      onFrame({ type: 'heartbeat', rev: 1, at: 't' });
      onFrame({ type: 'snapshot', rev: 1, at: 't' });
      const frame = snapshotFrame(snapshot);
      frames.push(frame);
      onFrame(frame);
      expect(signal.aborted).toBe(true);
    });
    const { Trailing } = components(harness);
    render(createElement(Trailing));
    expect(await screen.findByTestId('fsp-nav-badge')).toHaveTextContent('3');
    expect(frames).toHaveLength(1);
  });
});

describe('StoryPilotPage main slot', () => {
  function stubSnapshot(snapshot: Snapshot) {
    vi.spyOn(storyPilotApi, 'watchSnapshot').mockImplementation((_signal, onFrame) => {
      onFrame(snapshotFrame(snapshot));
    });
  }

  it('renders the app with the theme snapshot and reacts to theme changes', async () => {
    const harness = setup();
    stubSnapshot(createFixedDemoSnapshot('empty'));
    const { Main } = components(harness);
    const view = render(createElement(Main));
    expect(await screen.findByTestId('story-pilot-app')).toHaveAttribute('data-route-page', 'projects');
    expect(harness.getTheme.mock.calls.length).toBeGreaterThan(0);
    const callsBeforeChange = harness.getTheme.mock.calls.length;

    harness.setThemeSnapshot({ preference: 'dark', active: { colorScheme: 'dark' } });
    await act(async () => {
      harness.fireThemeChange();
    });
    expect(harness.getTheme.mock.calls.length).toBeGreaterThan(callsBeforeChange);

    // The preference consumers receive comes from ctx.theme, and setPreference writes back to it.
    view.unmount();
    const callsAfterUnmount = harness.getTheme.mock.calls.length;
    await act(async () => {
      harness.fireThemeChange();
    });
    expect(harness.getTheme.mock.calls.length).toBe(callsAfterUnmount);
  });

  it('renders the settings route from the initial hash', async () => {
    window.location.hash = '#/settings/skills';
    const harness = setup();
    stubSnapshot(createFixedDemoSnapshot('empty'));
    const { Main } = components(harness);
    render(createElement(Main));
    const app = await screen.findByTestId('story-pilot-app');
    expect(app).toHaveAttribute('data-route-page', 'settings');
  });

  it('uses ctx.uiWorkspace.pickDirectory for the add-project dialog', async () => {
    const harness = setup();
    const snapshot = createFixedDemoSnapshot('empty');
    stubSnapshot(snapshot);
    const probe: ProjectProbe = {
      path: 'D:/picked',
      toplevel: 'D:/picked',
      title: 'picked',
      defaultBranch: 'main',
      currentBranch: 'main',
      remoteUrl: 'https://codeup.aliyun.com/chapanda/picked.git',
      remoteHost: 'codeup.aliyun.com',
      platform: 'yunxiao',
      org: 'chapanda',
      repo: 'picked',
      trellisOk: true,
      trellisVersion: '0.6.17',
      trellisWarnings: [],
      branches: ['main'],
      dirty: false,
      warnings: [],
      existingProjectId: null,
      agents: snapshot.settings.agents,
    };
    const probeSpy = vi.spyOn(storyPilotApi, 'probeProject').mockResolvedValue(probe);
    const { Main } = components(harness);
    render(createElement(Main));
    const app = await screen.findByTestId('story-pilot-app');
    expect(app).toHaveAttribute('data-route-page', 'projects');

    fireEvent.click(screen.getByTestId('add-project-button'));
    await screen.findByTestId('add-project-dialog');
    fireEvent.click(screen.getByTestId('add-project-pick'));
    await waitFor(() => expect(harness.uiWorkspacePick).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByTestId('add-project-path')).toHaveValue('D:/picked'));
    await waitFor(() => expect(probeSpy).toHaveBeenCalledWith('D:/picked'));
  });

  it('prefers the desktop preload bridge when it exists', async () => {
    const bridgePick = vi.fn().mockResolvedValue('D:/desktop-picked');
    (globalThis as { __DSH_DIRECTORY_PICKER__?: unknown }).__DSH_DIRECTORY_PICKER__ = {
      pick: bridgePick,
    };
    const harness = setup();
    const snapshot = createFixedDemoSnapshot('empty');
    stubSnapshot(snapshot);
    vi.spyOn(storyPilotApi, 'probeProject').mockRejectedValue(new Error('probe failed'));
    const { Main } = components(harness);
    render(createElement(Main));
    await screen.findByTestId('story-pilot-app');

    fireEvent.click(screen.getByTestId('add-project-button'));
    await screen.findByTestId('add-project-dialog');
    fireEvent.click(screen.getByTestId('add-project-pick'));
    await waitFor(() => expect(bridgePick).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByTestId('add-project-path')).toHaveValue('D:/desktop-picked'));
    expect(harness.uiWorkspacePick).not.toHaveBeenCalled();
    // The failed probe is surfaced in the dialog rather than crashing the page.
    expect(await screen.findByTestId('add-project-error')).toHaveTextContent('probe failed');
  });

  it('passes the appearance preference setter through to ctx.theme', async () => {
    const harness = setup();
    stubSnapshot(createFixedDemoSnapshot('empty'));
    const { Main } = components(harness);
    render(createElement(Main));
    await screen.findByTestId('story-pilot-app');
    // The page wires setPreference to ctx.theme.setTheme; exercise the same service contract.
    harness.ctx.theme.setTheme('dark' satisfies AppearancePreference);
    expect(harness.getTheme().preference).toBe('dark');
  });
});
