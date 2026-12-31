import {
  Children,
  isValidElement,
  type ChangeEvent,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
  useState,
} from 'react';
import { cn } from '../lib/cn';
import { APP_INPUT_OPTICS, AppInput } from './AppInput';
import { GlassLayer } from './liquid-glass/glass-layer';
import { GlassSelect, type GlassSelectOption } from './liquid-glass/glass-select';
import { GlassButtonGroup, GlassButtonGroupItem } from './liquid-glass/glass-button-group';
import { Switch } from './liquid-glass/controls/Switch';

export function FormField({ label, children, hint }: { label: ReactNode; children: ReactNode; hint?: ReactNode }) {
  return (
    <div className="form-field">
      <label>{label}</label>
      {children}
      {hint ? <div className="caption mt6">{hint}</div> : null}
    </div>
  );
}

/** Multiline field on the same glass surface as GlassInput (the kit ships no textarea). */
export function Textarea({
  className,
  ...rest
}: TextareaHTMLAttributes<HTMLTextAreaElement> & { 'aria-label'?: string }) {
  return (
    <div className="fsp-glass-textarea" data-glass-host="">
      <GlassLayer material="clear" surface="hybrid" swell={false} droplet="none" optics={APP_INPUT_OPTICS} />
      <textarea className={cn('fsp-textarea', className)} {...rest} />
    </div>
  );
}

/**
 * Adapter for the kit's GlassSelect: keeps the familiar native <select> contract for labels,
 * forms and tests while the visible dropdown is drawn by the liquid-glass kit. The native select
 * lies transparently over the trigger, so programmatic selection and keyboard/screen-reader
 * semantics still work without showing a second, native-looking control.
 */
export function Select({
  className,
  children,
  value,
  defaultValue,
  onChange,
  disabled,
  name,
  id,
  'aria-label': ariaLabel,
  'data-testid': dataTestId,
}: SelectHTMLAttributes<HTMLSelectElement> & { 'data-testid'?: string; 'aria-label'?: string }) {
  const options: GlassSelectOption[] = [];
  Children.forEach(children, (child) => {
    if (!isValidElement<{ value?: string | number; children?: ReactNode; disabled?: boolean }>(child)) return;
    if (child.type !== 'option') return;
    options.push({
      value: String(child.props.value ?? ''),
      label: child.props.children,
      disabled: child.props.disabled,
    });
  });
  const [inner, setInner] = useState(defaultValue !== undefined ? String(defaultValue) : '');
  const controlled = value !== undefined;
  const current = controlled ? String(value) : inner;
  const emit = (next: string | null) => {
    const nextValue = next ?? '';
    if (!controlled) setInner(nextValue);
    onChange?.({
      target: { value: nextValue, name: name ?? '', id: id ?? '' },
      currentTarget: { value: nextValue, name: name ?? '', id: id ?? '' },
    } as ChangeEvent<HTMLSelectElement>);
  };
  return (
    <div className={cn('fsp-select-wrap', className)}>
      <GlassSelect
        label=""
        options={options}
        value={current}
        onValueChange={emit}
        disabled={disabled}
        className="w-full fsp-select-glass"
        triggerId={id}
      />
      <select
        className="fsp-select-native"
        value={current}
        onChange={(event) => {
          if (!controlled) setInner(event.target.value);
          onChange?.(event);
        }}
        disabled={disabled}
        name={name}
        id={id}
        aria-label={ariaLabel}
        data-testid={dataTestId}
      >
        {children}
      </select>
    </div>
  );
}

/** Text field drawn by the liquid-glass kit, adapted to native change events. */
export function Input({
  className,
  onChange,
  value,
  defaultValue,
  disabled,
  readOnly,
  size: _size,
  ...rest
}: InputHTMLAttributes<HTMLInputElement>) {
  void _size;
  const [inner, setInner] = useState(defaultValue !== undefined ? String(defaultValue) : '');
  const controlled = value !== undefined;
  const current = controlled ? String(value ?? '') : inner;
  const cleanedClassName = className?.replace(/\bfsp-text-input\b/g, '').trim();
  const handleValueChange = (next: string) => {
    if (!controlled) setInner(next);
    onChange?.({
      target: { value: next },
      currentTarget: { value: next },
    } as ChangeEvent<HTMLInputElement>);
  };
  const showClear = rest.type !== 'number' && !disabled && !readOnly && current !== '';
  return (
    <AppInput
      {...rest}
      value={current}
      onValueChange={handleValueChange}
      onChange={onChange}
      disabled={disabled}
      readOnly={readOnly}
      clearable={false}
      end={
        showClear ? (
          <button
            type="button"
            className="fsp-input-clear"
            aria-label="清空"
            title="清空"
            data-testid="input-clear"
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              handleValueChange('');
              event.currentTarget.closest('[data-glass-host]')?.querySelector('input')?.focus();
            }}
          >
            <svg
              aria-hidden
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={2.25}
              strokeLinecap="round"
            >
              <path d="M7 7l10 10M17 7 7 17" />
            </svg>
          </button>
        ) : null
      }
      className={cn('w-full', cleanedClassName)}
      inputClassName={cleanedClassName || undefined}
    />
  );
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
  options: Array<{ value: T; label: string; tone?: 'danger' | 'success' | 'default'; testId?: string }>;
  onChange: (next: T) => void;
  ariaLabel?: string;
  disabled?: boolean;
}) {
  return (
    <div className="radio-row" role="radiogroup" aria-label={ariaLabel} data-radio-name={name}>
      <GlassButtonGroup
        aria-label={ariaLabel}
        size="sm"
        material="clear"
        disabled={disabled}
        className="fsp-radio-group"
      >
        {options.map((option) => (
          <GlassButtonGroupItem
            key={option.value}
            role="radio"
            aria-checked={value === option.value}
            aria-label={option.label}
            disabled={disabled}
            className={cn('fsp-radio-item', value === option.value && 'is-on')}
            onClick={() => onChange(option.value)}
            data-testid={option.testId}
          >
            {option.label}
          </GlassButtonGroupItem>
        ))}
      </GlassButtonGroup>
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
    <Switch
      checked={checked}
      onChange={onChange}
      label=""
      ariaLabel={label}
      size="sm"
      color="#42b883"
      disabled={disabled}
    />
  );
}
