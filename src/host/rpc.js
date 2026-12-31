/**
 * Host Fetch routes (authenticated by the DSH connection):
 *   POST /api/feishu-story-pilot/rpc    {method, args} -> {ok:true, value} | {ok:false, error}
 *   GET  /api/feishu-story-pilot/watch  SSE: initial snapshot, snapshot per mutation, notification
 *                                       frames for new reminders, 15s heartbeat
 *
 * Envelope rules:
 *   - malformed body / non-array args / unknown method => HTTP 400 with the same error envelope
 *   - domain or validation errors => HTTP 200 {ok:false, error:{code,message}}
 *   - never include stack traces or secrets in the response
 */
import { StoryPilotError, sanitizeMessage } from './errors.js';

/** Every RPC method of the StoryPilotApi contract (watchSnapshot is served over SSE). */
export const RPC_METHODS = Object.freeze([
  'probeProject',
  'addProject',
  'refreshProject',
  'removeProject',
  'updateProjectConfig',
  'saveBinding',
  'verifyBinding',
  'loadMyStories',
  'listFeishuSpaces',
  'listFeishuStories',
  'listFeishuWorkItemNodes',
  'createIteration',
  'cancelIteration',
  'getIteration',
  'startClarify',
  'reworkClarify',
  'retryStage',
  'updateTask',
  'approveTask',
  'rejectTask',
  'unlockTask',
  'approveAllTasks',
  'submitDesignFeedback',
  'approveDesign',
  'submitApiFeedback',
  'answerApiQuestions',
  'syncFeishuTasks',
  'startImplementation',
  'retryTask',
  'startAcceptance',
  'submitAcceptance',
  'saveTaskSelfCheck',
  'startSelfCheck',
  'recoverySwitchPrefix',
  'recoveryConfigureDocs',
  'approveRecovery',
  'skipRecovery',
  'createMr',
  'getSettings',
  'setSettings',
  'saveCredential',
  'clearCredential',
  'verifyConnector',
  'saveProjectApifox',
  'verifyProjectApifox',
  'listProjectApifoxProjects',
  'pickReferenceFiles',
  'pickMarkdownFile',
  'importGlobalFeishu',
  'sendTestNotification',
  'previewSkillUpload',
  'editSkill',
  'confirmSkillUpload',
  'restoreSkillDefault',
  'rollbackSkill',
  'readSkill',
  'listNotifications',
  'markNotificationRead',
  'markAllNotificationsRead',
  'readLog',
]);

export const CONTRACT_METHODS = Object.freeze([...RPC_METHODS, 'watchSnapshot']);

export const ROUTES = Object.freeze({
  rpc: '/api/feishu-story-pilot/rpc',
  watch: '/api/feishu-story-pilot/watch',
});

const JSON_HEADERS = Object.freeze({
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
});

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });
}

function errorEnvelope(code, message) {
  return { ok: false, error: { code, message } };
}

/** Create the RPC route handler bound to a service instance. */
export function createRpcHandler(service, { logger = null } = {}) {
  return async function handleRpc(request) {
    if (typeof service?.whenReady === 'function') {
      try {
        await service.whenReady();
      } catch {
        /* service init errors are recorded on health; keep serving */
      }
    }
    if (request.method && request.method !== 'POST') {
      return jsonResponse(errorEnvelope('method_not_allowed', 'RPC 仅支持 POST'), 405);
    }
    let envelope;
    try {
      envelope = await request.json();
    } catch {
      return jsonResponse(errorEnvelope('bad_request', '请求体必须是 JSON 对象 {method, args}'), 400);
    }
    if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) {
      return jsonResponse(errorEnvelope('bad_request', '请求体必须是 JSON 对象 {method, args}'), 400);
    }
    if (typeof envelope.method !== 'string' || !envelope.method.trim()) {
      return jsonResponse(errorEnvelope('bad_request', '缺少 method 字段'), 400);
    }
    const method = envelope.method;
    if (!CONTRACT_METHODS.includes(method)) {
      return jsonResponse(errorEnvelope('unknown_method', `未知的 RPC 方法：${method}`), 400);
    }
    const args = envelope.args === undefined || envelope.args === null ? [] : envelope.args;
    if (!Array.isArray(args)) {
      return jsonResponse(errorEnvelope('bad_request', 'args 必须是数组'), 400);
    }
    if (method === 'watchSnapshot') {
      return jsonResponse(
        errorEnvelope('unsupported', 'watchSnapshot 请使用 GET /api/feishu-story-pilot/watch（SSE）'),
        200,
      );
    }
    try {
      const value = await service.invoke(method, args);
      return jsonResponse({ ok: true, value: value === undefined ? null : value }, 200);
    } catch (error) {
      if (error instanceof StoryPilotError) {
        return jsonResponse(errorEnvelope(error.code, error.message), 200);
      }
      const log = logger ?? service?.logger;
      if (log && typeof log.error === 'function') {
        log.error(`[feishu-story-pilot] ${method} 内部错误`, error);
      }
      return jsonResponse(
        errorEnvelope('internal', sanitizeMessage(error instanceof Error ? error.message : 'Host 内部错误')),
        200,
      );
    }
  };
}

/**
 * SSE watch handler. Immediately sends a snapshot; every registry mutation pushes a fresh
 * snapshot frame; a newly created notification gets one extra `notification` frame (used by the
 * desktop-style reminder toast); heartbeat every `heartbeatMs`; closes on abort.
 */
export function createWatchHandler(service, { heartbeatMs = 15_000, now = () => new Date() } = {}) {
  const interval = Math.max(10, Number(heartbeatMs) || 15_000);
  return async function handleWatch(request) {
    if (typeof service?.whenReady === 'function') {
      try {
        await service.whenReady();
      } catch {
        /* serve whatever snapshot we have */
      }
    }
    const encoder = new TextEncoder();
    let cleanup = () => {};
    const stream = new ReadableStream({
      start(controller) {
        let closed = false;
        let timer = null;
        let unsubscribe = null;
        let lastNotificationId = null;
        const closeSafely = () => {
          if (closed) return;
          closed = true;
          if (timer) clearInterval(timer);
          timer = null;
          try {
            unsubscribe?.();
          } catch {
            /* ignore */
          }
          unsubscribe = null;
          try {
            request.signal?.removeEventListener?.('abort', onAbort);
          } catch {
            /* ignore */
          }
          try {
            controller.close();
          } catch {
            /* already closed */
          }
        };
        const onAbort = () => closeSafely();
        cleanup = closeSafely;
        const send = (payload) => {
          if (closed) return;
          try {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
          } catch {
            closeSafely();
          }
        };
        const sendSnapshot = (initial = false) => {
          const snapshot = service.getSnapshot();
          if (!snapshot) return;
          send({ type: 'snapshot', rev: snapshot.rev, at: now().toISOString(), snapshot });
          const latest = snapshot.notifications?.[0];
          if (!latest) return;
          if (lastNotificationId === null) {
            // Do not replay old notifications as desktop toasts on connect.
            lastNotificationId = latest.id;
            return;
          }
          if (latest.id !== lastNotificationId) {
            lastNotificationId = latest.id;
            if (!latest.read && !initial) {
              send({ type: 'notification', rev: snapshot.rev, at: now().toISOString(), notification: latest });
            }
          }
        };
        if (request.signal?.aborted) {
          closeSafely();
          return;
        }
        sendSnapshot(true);
        unsubscribe = service.subscribe(() => {
          try {
            sendSnapshot(false);
          } catch {
            closeSafely();
          }
        });
        timer = setInterval(() => {
          try {
            send({ type: 'heartbeat', rev: service.getRev?.() ?? 0, at: now().toISOString() });
          } catch {
            closeSafely();
          }
        }, interval);
        if (request.signal) {
          if (request.signal.aborted) {
            closeSafely();
            return;
          }
          request.signal.addEventListener('abort', onAbort, { once: true });
        }
      },
      cancel() {
        cleanup();
      },
    });
    return new Response(stream, {
      status: 200,
      headers: {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        'x-accel-buffering': 'no',
        connection: 'keep-alive',
      },
    });
  };
}

/** Parse SSE text into `data:` JSON frames (helper for tests / smoke scripts). */
export function parseSseFrames(text) {
  const frames = [];
  for (const block of String(text ?? '')
    .replace(/\r\n/g, '\n')
    .split('\n\n')) {
    const data = block
      .split('\n')
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trimStart())
      .join('\n');
    if (!data) continue;
    try {
      frames.push(JSON.parse(data));
    } catch {
      /* ignore malformed frame */
    }
  }
  return frames;
}
