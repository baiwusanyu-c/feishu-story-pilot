/**
 * Optional DSH tool registration (`story_pilot_report`, `story_pilot_status`).
 *
 * `ctx.tools.register` is best-effort: the plugin stays fully functional without it (the prompts
 * fall back to `.story-pilot/result.json` and the Runner always cross-checks git).
 */
import { buildStoryPilotReportTool, buildStoryPilotStatusTool } from './report.js';

/**
 * @param {object} scope a Cordis context (the plugin ctx or an injected child ctx)
 * @param {import('./service.js').StoryPilotService} service
 * @returns {{registered: string[]}}
 */
export function registerStoryPilotTools(scope, service) {
  const tools = scope?.tools ?? (typeof scope?.get === 'function' ? scope.get('tools') : undefined);
  if (!tools || typeof tools.register !== 'function') return { registered: [] };
  const registered = [];
  const registerOne = (tool) => {
    try {
      const dispose = tools.register(tool);
      if (typeof scope.effect === 'function') {
        scope.effect(
          () => () => {
            try {
              dispose?.();
            } catch {
              /* already disposed */
            }
          },
          `feishu-story-pilot: ${tool.name} tool`,
        );
      }
      registered.push(tool.name);
    } catch {
      /* a conflicting tool name must not break the plugin */
    }
  };
  registerOne(buildStoryPilotReportTool({ reportStore: service.reportStore }));
  registerOne(buildStoryPilotStatusTool({ service }));
  return { registered };
}
