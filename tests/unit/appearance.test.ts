import { createElement } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import {
  APPEARANCE_PREFERENCES,
  AppearanceProvider,
  isAppearancePreference,
  resolveAppearance,
  useAppearance,
  type AppearancePreference,
  type AppearanceState,
} from '@/appearance';

function Probe() {
  const appearance = useAppearance();
  return createElement(
    'div',
    null,
    createElement(
      'span',
      { 'data-testid': 'state' },
      appearance ? `${appearance.preference}:${appearance.scheme}` : 'none',
    ),
    createElement('button', { type: 'button', onClick: () => appearance?.setPreference?.('dark') }, 'set'),
  );
}

describe('appearance helpers', () => {
  it('lists the three built-in preferences', () => {
    expect([...APPEARANCE_PREFERENCES]).toEqual(['light', 'dark', 'system']);
  });

  it('recognises only known preferences', () => {
    expect(isAppearancePreference('light')).toBe(true);
    expect(isAppearancePreference('dark')).toBe(true);
    expect(isAppearancePreference('system')).toBe(true);
    expect(isAppearancePreference('solarized')).toBe(false);
    expect(isAppearancePreference('')).toBe(false);
  });

  it('resolves explicit preferences regardless of the system scheme', () => {
    expect(resolveAppearance('light', true)).toBe('light');
    expect(resolveAppearance('light', false)).toBe('light');
    expect(resolveAppearance('dark', false)).toBe('dark');
    expect(resolveAppearance('dark', true)).toBe('dark');
  });

  it('resolves system and unknown theme ids through the OS scheme', () => {
    expect(resolveAppearance('system', true)).toBe('dark');
    expect(resolveAppearance('system', false)).toBe('light');
    expect(resolveAppearance('custom-theme', true)).toBe('dark');
    expect(resolveAppearance('', false)).toBe('light');
  });
});

describe('AppearanceProvider / useAppearance', () => {
  it('returns null without a provider', () => {
    render(createElement(Probe));
    expect(screen.getByTestId('state')).toHaveTextContent('none');
    expect(screen.getByRole('button')).toHaveTextContent('set');
  });

  it('returns the provided state and forwards setPreference', () => {
    const setPreference = vi.fn<(preference: AppearancePreference) => void>();
    const value: AppearanceState = { preference: 'system', scheme: 'dark', setPreference };
    render(createElement(AppearanceProvider, { value, children: createElement(Probe) }));
    expect(screen.getByTestId('state')).toHaveTextContent('system:dark');
    screen.getByRole('button').click();
    expect(setPreference).toHaveBeenCalledWith('dark');
  });

  it('supports a state without setPreference', () => {
    render(
      createElement(AppearanceProvider, {
        value: { preference: 'light', scheme: 'light' },
        children: createElement(Probe),
      }),
    );
    expect(screen.getByTestId('state')).toHaveTextContent('light:light');
    expect(() => screen.getByRole('button').click()).not.toThrow();
  });

  it('treats an explicit null value as no provider state', () => {
    render(createElement(AppearanceProvider, { value: null, children: createElement(Probe) }));
    expect(screen.getByTestId('state')).toHaveTextContent('none');
  });
});
