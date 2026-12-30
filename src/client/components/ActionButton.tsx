import { LoaderCircle } from 'lucide-react';
import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { GlassButton, type GlassButtonProps } from './liquid-glass/glass-button';
import { cn } from '../lib/cn';

export type ActionTone = 'primary' | 'clear' | 'danger' | 'success';

export interface ActionButtonProps extends Omit<GlassButtonProps, 'children' | 'size' | 'material'> {
  tone?: ActionTone;
  size?: 'sm' | 'md' | 'lg';
  children?: ReactNode;
  loading?: boolean;
}

const TONE_CLASS: Record<ActionTone, string> = {
  primary: 'fsp-gbtn-primary bg-[var(--fsp-btn-primary-bg)] text-[var(--fsp-btn-primary-fg)]',
  clear: 'fsp-gbtn-clear',
  danger: 'fsp-gbtn-danger bg-[var(--fsp-danger-solid)] text-white',
  success: 'fsp-gbtn-success text-[var(--fsp-fg-success)]',
};

export function actionMaterial(tone: ActionTone): 'tinted' | 'clear' {
  return tone === 'primary' || tone === 'danger' ? 'tinted' : 'clear';
}

/**
 * Thin semantic wrapper over the real liquid-glass GlassButton: it only picks the material and
 * the documented background/text class hooks. No engine, shader or button internals are replaced.
 */
export function ActionButton({
  tone = 'clear',
  size = 'sm',
  children,
  loading = false,
  className,
  disabled,
  icon,
  iconPosition = 'start',
  ...rest
}: ActionButtonProps) {
  return (
    <GlassButton
      size={size}
      material={actionMaterial(tone)}
      className={cn('fsp-gbtn', TONE_CLASS[tone], className)}
      disabled={disabled || loading}
      icon={loading ? <LoaderCircle className="animate-spin" aria-hidden /> : icon}
      iconPosition={iconPosition}
      {...rest}
    >
      <span className="fsp-gbtn-label">{children}</span>
    </GlassButton>
  );
}

export interface TextButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  tone?: 'muted' | 'danger' | 'brand';
  children?: ReactNode;
}

/** Low-emphasis inline text action (查看 / 修改 / 审批). Not a primary control surface. */
export function TextButton({ tone = 'muted', className, type = 'button', ...rest }: TextButtonProps) {
  return (
    <button
      type={type}
      className={cn(
        'fsp-text-btn',
        tone === 'muted' && 'link-muted',
        tone === 'brand' && 'link',
        tone === 'danger' && 'fsp-text-btn-danger',
        className,
      )}
      {...rest}
    />
  );
}
