/**
 * feishu-story-pilot — Host half (Cordis plugin, plain ESM, Node 24).
 *
 * Registers authenticated exact Fetch routes on the DSH connection:
 *   POST /api/feishu-story-pilot/rpc
 *   GET  /api/feishu-story-pilot/watch   (SSE: snapshot on connect, on each mutation, heartbeat,
 *                                          plus notification frames for new strong reminders)
 *
 * The browser calls these same-origin paths; DSH's authenticated `/api` carrier enforces the
 * owner session. On apply we construct the service, load the persisted registry, reconcile
 * interrupted jobs and mark any running work as interrupted (never replayed automatically).
 * Everything is registered as effects, so disabling/removing the bundle removes routes and tools.
 */
import { StoryPilotService } from './src/host/service.js';
import { createRpcHandler, createWatchHandler, ROUTES } from './src/host/rpc.js';
import { registerStoryPilotTools } from './src/host/tools.js';
import { DEFAULT_CONFIG } from './src/host/config.js';

export const name = 'feishu-story-pilot';
// sessionController is a required host dependency: DSH 0.4.0-rc.2's dynamic-plugin sandbox only
// guarantees declared services, and waiting for it also avoids probing before the provider is
// active (which used to report DSH as unavailable right after a DSH upgrade).
export const inject = ['connection', 'credentials', 'sessionController'];

/**
 * Cordis entry point.
 * @param {object} ctx Cordis context (connection, credentials, optional tools/sessionController)
 * @param {object} [config] patch config (merged with defaults)
 */
export function apply(ctx, config = {}) {
  const service = new StoryPilotService({
    config,
    ctx,
    credentials: ctx?.credentials ?? null,
  });

  // Start loading the registry + reconciling immediately; routes await `service.whenReady()`.
  void service.whenReady().catch((error) => {
    try {
      service.logger?.error?.('[feishu-story-pilot] init failed', error);
    } catch {
      /* ignore */
    }
  });

  const rpcHandler = createRpcHandler(service);
  const watchHandler = createWatchHandler(service, {
    heartbeatMs: service.config.watchHeartbeatMs ?? DEFAULT_CONFIG.watchHeartbeatMs,
  });

  ctx.effect(
    () =>
      ctx.connection.fetch.register({
        path: ROUTES.rpc,
        methods: ['POST'],
        requestBody: 'buffered',
        fetch: rpcHandler,
      }),
    'feishu-story-pilot: POST /api/feishu-story-pilot/rpc',
  );

  // SSE watch route (the route table requires requestBody even for GET; it is unused).
  ctx.effect(
    () =>
      ctx.connection.fetch.register({
        path: ROUTES.watch,
        methods: ['GET'],
        requestBody: 'buffered',
        fetch: watchHandler,
      }),
    'feishu-story-pilot: GET /api/feishu-story-pilot/watch (SSE)',
  );

  // Optional `story_pilot_report` / `story_pilot_status` tools (best effort; no-op if tools absent).
  const tryRegisterTools = (scope) => {
    try {
      registerStoryPilotTools(scope, service);
    } catch (error) {
      try {
        service.logger?.warn?.('[feishu-story-pilot] register tools failed', error?.message ?? error);
      } catch {
        /* ignore */
      }
    }
  };
  try {
    if (typeof ctx.inject === 'function') {
      ctx.inject(['tools'], (toolsCtx) => tryRegisterTools(toolsCtx));
    } else if (ctx.tools) {
      tryRegisterTools(ctx);
    }
  } catch {
    /* optional tools service unavailable */
  }

  // Stop background jobs when the plugin unloads.
  ctx.effect(
    () => () => {
      try {
        service.dispose?.();
      } catch {
        /* ignore */
      }
    },
    'feishu-story-pilot: dispose service',
  );

  return service;
}

export { StoryPilotService, ROUTES, createRpcHandler, createWatchHandler };
export { DEFAULT_CONFIG } from './src/host/config.js';
