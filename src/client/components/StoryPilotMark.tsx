import storyPilotIconUrl from '../../../icon.svg';

/** Brand mark used by the home masthead. Decorative by default. */
export function StoryPilotMark({ size = 64, className }: { size?: number; className?: string }) {
  return (
    <img
      src={storyPilotIconUrl}
      width={size}
      height={size}
      className={className}
      alt=""
      aria-hidden="true"
      draggable={false}
    />
  );
}
