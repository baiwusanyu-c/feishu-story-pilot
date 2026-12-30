import type { InputHTMLAttributes, ReactNode, SelectHTMLAttributes, TextareaHTMLAttributes } from 'react';
import { cn } from '../lib/cn';

export function FormField({ label, children, hint }: { label: ReactNode; children: ReactNode; hint?: ReactNode }) {
  return (
    <div className="form-field">
      <label>{label}</label>
      {children}
      {hint ? <div className="caption mt6">{hint}</div> : null}
    </div>
  );
}

export function Textarea({
  className,
  ...rest
}: TextareaHTMLAttributes<HTMLTextAreaElement> & { 'aria-label'?: string }) {
  return <textarea className={cn('fsp-textarea', className)} {...rest} />;
}

export function Select({ className, children, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select className={cn('fsp-select', className)} {...rest}>
      {children}
    </select>
  );
}

export function Input({ className, ...rest }: InputHTMLAttributes<HTMLInputElement>) {
  return <input className={cn('fsp-text-input', className)} {...rest} />;
}

export function RadioRow<T extends string>({
  name,
  value,
  options,
  onChange,
  ariaLabel,
  disabled,
}: {
  name: string;
  value: T | null;
  options: Array<{ value: T; label: string; tone?: 'danger' | 'success' | 'default' }>;
  onChange: (next: T) => void;
  ariaLabel?: string;
  disabled?: boolean;
}) {
  return (
    <div className="radio-row" role="radiogroup" aria-label={ariaLabel}>
      {options.map((option) => (
        <label key={option.value} className={cn('radio', value === option.value && 'is-on')}>
          <input
            type="radio"
            name={name}
            value={option.value}
            checked={value === option.value}
            disabled={disabled}
            onChange={() => onChange(option.value)}
            className="fsp-radio-input"
          />
          {option.label}
        </label>
      ))}
    </div>
  );
}

export function Toggle({
  checked,
  onChange,
  label,
  disabled = false,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      className={cn('switch', checked && 'is-on')}
      onClick={() => onChange(!checked)}
    />
  );
}
