import { useEffect, type ReactNode } from 'react';
import type { Decorator, Preview } from '@storybook/react-vite';
import '../src/client/styles/styles.css';
import './preview.css';

type ThemeName = 'light' | 'dark';

function StoryFrame({ theme, wrapRoot, children }: { theme: ThemeName; wrapRoot: boolean; children: ReactNode }) {
  useEffect(() => {
    const html = document.documentElement;
    html.dataset.appearance = theme;
    html.dataset.theme = theme;
    html.classList.toggle('dark', theme === 'dark');
    document.body.dataset.theme = theme;
    document.body.toggleAttribute('data-ds-dark-theme', theme === 'dark');
    return () => {
      delete html.dataset.appearance;
      delete html.dataset.theme;
      html.classList.remove('dark');
      delete document.body.dataset.theme;
      document.body.removeAttribute('data-ds-dark-theme');
    };
  }, [theme]);
  return (
    <div className="fsp-story-frame" data-appearance={theme} data-theme={theme}>
      {wrapRoot ? (
        <div className="fsp-root fsp-story-root" data-testid="fsp-story-root" data-appearance={theme}>
          {children}
        </div>
      ) : (
        children
      )}
    </div>
  );
}

const withFspFrame: Decorator = (Story, context) => {
  const theme: ThemeName = context.globals.theme === 'dark' ? 'dark' : 'light';
  const wrapRoot = context.parameters.fspRoot !== false;
  return (
    <StoryFrame theme={theme} wrapRoot={wrapRoot}>
      <Story />
    </StoryFrame>
  );
};

const preview: Preview = {
  decorators: [withFspFrame],
  globalTypes: {
    theme: {
      name: 'Theme',
      description: 'Preview theme — data-appearance / data-ds-dark-theme (tokens) + data-theme (liquid-glass engine)',
      defaultValue: 'light',
      toolbar: {
        title: 'Theme',
        icon: 'circlehollow',
        items: [
          { value: 'light', title: 'Light' },
          { value: 'dark', title: 'Dark' },
        ],
        dynamicTitle: true,
      },
    },
  },
  initialGlobals: { theme: 'light' },
  parameters: {
    layout: 'fullscreen',
    backgrounds: { disable: true },
    controls: { disable: true },
    actions: { disable: true },
    options: {
      storySort: {
        order: ['00 基础与组件', '01 业务页面', '02 抽屉与弹窗', '03 状态与提醒', '04 空态与异常'],
      },
    },
  },
};

export default preview;
