import { useEffect, useState, useSyncExternalStore } from 'react';
import { GitBranch } from 'lucide-react';
import { StoryPilotApp } from './App';
import type { AppearancePreference, AppearanceState } from './appearance';
import { createHttpStoryPilotApi, readSnapshotOnce } from './api';
import { createDirectoryPicker, desktopDirectoryPicker, type PickDirectory } from './directory-picker';
import cssText from './styles/styles.css?inline';
import type { Snapshot } from './types';

const NS = 'feishuStoryPilot';
let api = createHttpStoryPilotApi();

function StoryPilotIcon({ size = 18 }: { size?: number; active?: boolean }) {
  return (
    <span
      className="fsp-nav-icon"
      aria-hidden
      style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}
    >
      <GitBranch size={size} strokeWidth={1.9} />
    </span>
  );
}

/** Non-interactive sidebar trailing badge: number of iterations waiting for a human. */
function StoryPilotTrailing({ wide = true }: { wide?: boolean; active?: boolean }) {
  const [count, setCount] = useState<number | null>(null);
  useEffect(() => {
    let alive = true;
    void readSnapshotOnce(api)
      .then((snapshot) => {
        if (!alive) return;
        const waiting = snapshot.iterations.filter(
          (iteration) =>
            iteration.status === 'active' &&
            Object.values(iteration.stages).some((stage) => stage?.status === 'waiting'),
        ).length;
        setCount(waiting);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);
  if (!count) return null;
  if (!wide) return <span className="fsp-nav-dot" aria-hidden data-testid="fsp-nav-dot" />;
  return (
    <span className="fsp-nav-badge" aria-hidden data-testid="fsp-nav-badge">
      {count}
    </span>
  );
}

export const inject = ['slots', 'locale', 'uiWorkspace', 'theme'];

interface ThemeSnapshotLike {
  preference: string;
  active: { colorScheme: 'light' | 'dark' };
}

interface ClientContext {
  effect(callback: () => (() => void) | void, label?: string): void;
  slots: {
    inject(name: string, callback: () => (() => void) | void): (() => void) | void;
    register(options: Record<string, unknown>, component: unknown): () => void;
  };
  locale: {
    register(ns: string, dicts: Record<string, Record<string, string>>): () => void;
    bind(ns: string): (key: string, params?: Record<string, unknown>) => string;
    getSnapshot(): { active: string };
    subscribe(listener: () => void): () => void;
    setLocale(id: string): void;
  };
  theme: {
    getTheme(): ThemeSnapshotLike;
    setTheme(id: string): void;
  };
  on(event: 'theme/change', listener: (snapshot: ThemeSnapshotLike) => void): () => void;
  uiWorkspace: {
    pickDirectory(): Promise<string | null>;
  };
}

export function apply(ctx: ClientContext): void {
  const subscribeLocale = (onChange: () => void): (() => void) => ctx.locale.subscribe(onChange);
  const getLocaleSnapshot = () => ctx.locale.getSnapshot();
  ctx.effect(() => ctx.locale.register(NS, { zh: {}, en: {} }), 'feishu-story-pilot: dictionaries');
  const t = ctx.locale.bind(NS);

  const appearanceListeners = new Set<() => void>();
  const subscribeAppearance = (onChange: () => void): (() => void) => {
    appearanceListeners.add(onChange);
    return () => {
      appearanceListeners.delete(onChange);
    };
  };
  const getAppearanceSnapshot = () => ctx.theme.getTheme();
  ctx.effect(
    () =>
      ctx.on('theme/change', () => {
        for (const listener of appearanceListeners) listener();
      }),
    'feishu-story-pilot: theme',
  );

  const pickDirectory: PickDirectory = createDirectoryPicker(
    {
      desktop: desktopDirectoryPicker(),
      uiWorkspace: ctx.uiWorkspace,
    },
    '当前环境没有可用的系统文件夹选择器，请直接输入项目文件夹的绝对路径。',
  );

  ctx.effect(() => {
    const style = document.createElement('style');
    style.setAttribute('data-feishu-story-pilot-style', '');
    style.textContent = cssText;

    // DSH plugins share one document. Other plugins can append unscoped global sheets
    // (e.g. a later plugin styling .card/.btn with its own undefined tokens). Our rules are
    // scoped with zero-specificity :where(.fsp-root, .fsp-scope), so a sheet injected after
    // ours would win on equal specificity and override colors, borders and spacing.
    // Keep our sheet last in <head> so the intended cascade wins regardless of plugin order.
    const keepLast = (): void => {
      // A detached sheet belongs to a cleaned-up apply(); never resurrect it.
      if (!style.isConnected || document.head.lastElementChild === style) return;
      document.head.appendChild(style);
    };
    const observer = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        for (const node of mutation.addedNodes) {
          if (node === style || !(node instanceof HTMLElement)) continue;
          // Our own sheets (there can be more than one during plugin reloads or tests)
          // must never chase each other to the end of <head>.
          if (node.hasAttribute('data-feishu-story-pilot-style')) continue;
          const isStylesheet =
            node.tagName === 'STYLE' ||
            (node.tagName === 'LINK' && (node as HTMLLinkElement).rel.toLowerCase() === 'stylesheet');
          if (isStylesheet) {
            keepLast();
            return;
          }
        }
      }
    });
    document.head.appendChild(style);
    observer.observe(document.head, { childList: true });
    return () => {
      observer.disconnect();
      style.remove();
    };
  }, 'feishu-story-pilot: styles');

  api = createHttpStoryPilotApi();

  ctx.slots.inject('sidebar.panellist', () =>
    ctx.slots.register(
      {
        name: 'sidebar.panellist',
        id: 'feishu-story-pilot',
        order: 37,
        locale: NS,
        label: () => '需求领航员',
      },
      StoryPilotIcon,
    ),
  );
  ctx.slots.inject('sidebar.panellist.trailing', () =>
    ctx.slots.register(
      {
        name: 'sidebar.panellist.trailing',
        id: 'feishu-story-pilot',
        order: 0,
      },
      StoryPilotTrailing,
    ),
  );
  ctx.slots.inject('main', () =>
    ctx.slots.register(
      {
        name: 'main',
        key: 'feishu-story-pilot',
        locale: NS,
      },
      function StoryPilotPage() {
        const theme = useSyncExternalStore(subscribeAppearance, getAppearanceSnapshot, getAppearanceSnapshot);
        void subscribeLocale;
        void getLocaleSnapshot;
        void t;
        const appearance: AppearanceState = {
          preference: theme.preference,
          scheme: theme.active.colorScheme,
          setPreference: (next: AppearancePreference) => ctx.theme.setTheme(next),
        };
        return <StoryPilotApp api={api} syncHash pickDirectory={pickDirectory} appearance={appearance} />;
      },
    ),
  );
}

export type { Snapshot };
export { api as storyPilotApi };
