import type { GlassOptics } from './liquid-glass/glass-layer';
import { GlassInput, type GlassInputProps } from './liquid-glass/glass-input';
import { cn } from '../lib/cn';

export const APP_INPUT_OPTICS: GlassOptics = {
  shadow: 0,
  shadowSoftness: 0,
  shadowOffset: 0,
  shadowFlush: true,
};

export function AppInput({ optics, className, ...rest }: GlassInputProps) {
  return <GlassInput {...rest} optics={{ ...APP_INPUT_OPTICS, ...optics }} className={cn('fsp-input', className)} />;
}

export default AppInput;
