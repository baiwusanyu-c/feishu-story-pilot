import type { GlassOptics } from './liquid-glass/glass-layer';
import { GlassInput, type GlassInputProps } from './liquid-glass/glass-input';
import { cn } from '../lib/cn';

export const APP_INPUT_OPTICS: GlassOptics = {
  shadow: 0,
  shadowSoftness: 0,
  shadowOffset: 0,
  shadowFlush: true,
};

export function AppInput({ optics, className, surface = 'hybrid', ...rest }: GlassInputProps) {
  // Keep text fields on the same `hybrid` material as GlassSelect and glass textareas. Passing
  // custom optics would otherwise make GlassInput fall back to the `liquid` surface.
  return (
    <GlassInput
      {...rest}
      surface={surface}
      optics={{ ...APP_INPUT_OPTICS, ...optics }}
      className={cn('fsp-input', className)}
    />
  );
}

export default AppInput;
