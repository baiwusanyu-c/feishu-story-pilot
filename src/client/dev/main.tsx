import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { StoryPilotApp } from '../App';
import { resolveAppearance, type AppearancePreference } from '../appearance';
import { createDemoSnapshot, normalizeScenario } from '../lib/fixtures';
import { MockStoryPilotApi } from '../lib/mockApi';
import { parseRoute } from '../lib/route';
import type { Snapshot } from '../types';
import '../styles/styles.css';
import './dev.css';

const APPEARANCE_STORAGE_KEY = 'feishuStoryPilot.appearance';

function initialAppearance(): AppearancePreference {
  const query = new URLSearchParams(window.location.search).get('theme');
  if (query === 'light' || query === 'dark' || query === 'system') return query;
  try {
    const stored = window.localStorage.getItem(APPEARANCE_STORAGE_KEY);
    if (stored === 'light' || stored === 'dark' || stored === 'system') return stored;
  } catch {
    /* storage can be disabled in privacy modes */
  }
  return 'light';
}

function buildSnapshot(): Snapshot {
  const params = new URLSearchParams(window.location.search);
  if (params.get('state') === 'empty') return createDemoSnapshot({ scenario: 'empty' });
  return createDemoSnapshot({ scenario: normalizeScenario(params.get('scenario')) });
}

const snapshot = buildSnapshot();
const api = new MockStoryPilotApi(snapshot);
// Expose for Playwright state inspection when needed; harmless in the preview.
(window as unknown as { __storyPilotApi?: MockStoryPilotApi }).__storyPilotApi = api;
const hash = window.location.hash || '#/projects';
const route = parseRoute(hash);
if (!window.location.hash) window.history.replaceState(null, '', hash);

async function devPickDirectory(): Promise<string | null> {
  const fromQuery = new URLSearchParams(window.location.search).get('pick');
  if (fromQuery) return fromQuery;
  const answer = window.prompt(
    '（预览环境）输入要选择的项目文件夹绝对路径；真实 DSH 会打开系统文件夹选择器。',
    'D:\\chapanda-project\\new-project',
  );
  return answer?.trim() || null;
}

function DevApp() {
  const [appearancePreference, setAppearancePreference] = useState<AppearancePreference>(initialAppearance);
  const [systemDark, setSystemDark] = useState(() => window.matchMedia('(prefers-color-scheme: dark)').matches);
  const scheme = resolveAppearance(appearancePreference, systemDark);

  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (): void => setSystemDark(media.matches);
    onChange();
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    // Mirror DSH's theme presenter: the dark marker lives on <body>; tokens follow it.
    document.body.toggleAttribute('data-ds-dark-theme', scheme === 'dark');
    document.documentElement.style.colorScheme = scheme;
  }, [scheme]);

  useEffect(() => {
    document.title = '需求领航员 · feishu-story-pilot';
    try {
      window.localStorage.setItem(APPEARANCE_STORAGE_KEY, appearancePreference);
    } catch {
      /* see initialAppearance */
    }
    const url = new URL(window.location.href);
    if (url.searchParams.get('theme') !== appearancePreference) {
      url.searchParams.set('theme', appearancePreference);
      window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
    }
  }, [appearancePreference]);

  return (
    <StoryPilotApp
      api={api}
      initialSnapshot={snapshot}
      initialRoute={route}
      syncHash
      pickDirectory={devPickDirectory}
      appearance={{
        preference: appearancePreference,
        scheme,
        setPreference: setAppearancePreference,
      }}
    />
  );
}

const root = document.getElementById('root');
if (!root) throw new Error('Missing #root');

createRoot(root).render(
  <StrictMode>
    <DevApp />
  </StrictMode>,
);
