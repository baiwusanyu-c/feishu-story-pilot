import { describe, it, expect } from 'vitest';
import { apply, inject, name, StoryPilotService, ROUTES } from '../../index.js';
import { FakeDshCredentials, makeTempDir, silentLogger } from './helpers.js';

function makeCtx() {
  const routes = [];
  const tools = [];
  const effects = [];
  const ctx = {
    connection: {
      fetch: {
        register(route) {
          routes.push(route);
          return () => undefined;
        },
      },
    },
    credentials: new FakeDshCredentials(),
    tools: {
      register(tool) {
        tools.push(tool);
        return () => undefined;
      },
    },
    effect(callback, label) {
      const dispose = callback();
      effects.push({ label, dispose });
    },
    inject(names, callback) {
      callback(ctx);
    },
    get(serviceName) {
      if (serviceName === 'tools') return ctx.tools;
      return undefined;
    },
    on() {
      return () => undefined;
    },
  };
  return { ctx, routes, tools, effects };
}

describe('plugin entry (index.js)', () => {
  it('declares the Cordis plugin identity and routes', () => {
    expect(name).toBe('feishu-story-pilot');
    expect(inject).toEqual(['connection', 'credentials', 'sessionController']);
    expect(ROUTES.rpc).toBe('/api/feishu-story-pilot/rpc');
  });

  it('registers RPC + SSE routes, tools, and disposes the service through an effect', async () => {
    const dataDir = await makeTempDir('fsp-entry-');
    const { ctx, routes, tools, effects } = makeCtx();
    const service = apply(ctx, { dataDir, watchHeartbeatMs: 30 });
    expect(service).toBeInstanceOf(StoryPilotService);
    await service.whenReady();
    expect(routes.map((route) => [route.path, route.methods])).toEqual([
      [ROUTES.rpc, ['POST']],
      [ROUTES.watch, ['GET']],
    ]);
    expect(routes.every((route) => route.requestBody === 'buffered')).toBe(true);
    // Exercise the RPC route end-to-end against the real service.
    const rpc = routes.find((route) => route.path === ROUTES.rpc);
    const response = await rpc.fetch({
      method: 'POST',
      json: async () => ({ method: 'getSettings', args: [] }),
    });
    const body = await response.json();
    expect(body.ok).toBe(true);
    expect(body.value.connectors).toHaveLength(5);
    expect(body.value.agents.length).toBeGreaterThan(0);
    // Tools are registered (report + status).
    expect(tools.map((tool) => tool.name)).toEqual(['story_pilot_report', 'story_pilot_status']);
    const statusTool = tools.find((tool) => tool.name === 'story_pilot_status');
    const status = await statusTool.execute({});
    expect(status.ok).toBe(true);
    expect(status.iterations).toEqual([]);
    // Dispose effect shuts the service down.
    const disposeEffect = effects.find((item) => item.label.includes('dispose'));
    expect(disposeEffect).toBeTruthy();
    disposeEffect.dispose();
    expect(service._disposed).toBe(true);
    await expect(service.tick()).resolves.toEqual({ ok: true });
  });

  it('does not require the optional tools service', async () => {
    const dataDir = await makeTempDir('fsp-entry-notools-');
    const { ctx, routes } = makeCtx();
    delete ctx.tools;
    ctx.inject = undefined;
    ctx.get = () => undefined;
    const service = apply(ctx, { dataDir });
    await service.whenReady();
    expect(routes).toHaveLength(2);
    expect(service.getSnapshot().projects).toEqual([]);
    void silentLogger;
  });
});
