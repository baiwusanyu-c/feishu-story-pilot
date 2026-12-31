import { render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

const captured = vi.hoisted(() => ({ props: null as Record<string, unknown> | null }));

vi.mock('@/components/liquid-glass/glass-input', () => ({
  GlassInput: (props: Record<string, unknown>) => {
    captured.props = props;
    return <div data-testid="glass-input" data-surface={String(props.surface)} />;
  },
}));

import { AppInput } from '@/components/AppInput';

describe('AppInput', () => {
  it('uses the same hybrid glass surface as GlassSelect by default', () => {
    render(<AppInput aria-label="输入框" />);
    expect(captured.props?.surface).toBe('hybrid');
  });
});
