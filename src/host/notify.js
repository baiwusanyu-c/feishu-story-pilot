/**
 * Notification center + best-effort desktop delivery.
 *
 * Notifications are persisted (front of `state.notifications`) with a dedupe key so repeated
 * stage events never spam the user. Desktop delivery is strictly best-effort: a failure is
 * logged and swallowed because the client still shows the in-app strong toast from the
 * notification frame.
 */
import { randomId } from './util/ids.js';

function asText(value, fallback = '') {
  if (value === null || value === undefined) return fallback;
  return String(value);
}

/**
 * Notification center bound to the registry state (`getState` / `mutate`).
 */
export class NotificationCenter {
  constructor({ getState, mutate, desktopNotifier = null, now = () => new Date(), logger = null, makeId = null } = {}) {
    this.getState = getState;
    this.mutate = mutate;
    this.desktopNotifier = desktopNotifier;
    this.now = now;
    this.logger = logger;
    this.makeId = makeId;
  }

  _isoNow() {
    try {
      const value = typeof this.now === 'function' ? this.now() : new Date();
      const date = value instanceof Date ? value : new Date(value);
      if (!Number.isNaN(date.getTime())) return date.toISOString();
    } catch {
      /* fall through */
    }
    return new Date().toISOString();
  }

  _isDisabled() {
    const state = typeof this.getState === 'function' ? this.getState() : null;
    return state?.settings?.notificationsEnabled === false;
  }

  async _notifyDesktop(record) {
    if (typeof this.desktopNotifier !== 'function') return;
    try {
      await this.desktopNotifier(record);
    } catch (error) {
      try {
        this.logger?.warn?.(
          `[feishu-story-pilot] 桌面通知发送失败：${error instanceof Error ? error.message : String(error)}`,
        );
      } catch {
        /* logging must never break notification delivery */
      }
    }
  }

  /**
   * Emit a notification record. Returns null when notifications are disabled or a record with
   * the same dedupe key already exists.
   */
  async emit(input = {}) {
    if (this._isDisabled()) return null;
    const data = input && typeof input === 'object' ? input : {};
    const stage = asText(data.stage);
    const kind = asText(data.kind, 'done');
    const explicitKey = data.dedupeKey !== undefined && data.dedupeKey !== null ? String(data.dedupeKey) : '';
    const dedupeKey = explicitKey || `${asText(data.iterationId)}:${stage}:${kind}`;
    const record = await this.mutate((draft) => {
      if (!draft || typeof draft !== 'object') return null;
      if (draft.settings?.notificationsEnabled === false) return null;
      const list = Array.isArray(draft.notifications) ? draft.notifications : [];
      if (list.some((item) => item && item.dedupeKey === dedupeKey)) return null;
      const id = typeof this.makeId === 'function' ? this.makeId() : randomId('ntf');
      const next = {
        id: asText(id),
        iterationId: asText(data.iterationId),
        projectId: asText(data.projectId),
        projectTitle: asText(data.projectTitle),
        storyTitle: asText(data.storyTitle),
        workItemId: asText(data.workItemId),
        stage,
        kind,
        title: asText(data.title, '需求领航员提醒'),
        body: asText(data.body),
        actionLabel: data.actionLabel ?? null,
        createdAt: this._isoNow(),
        read: false,
        clickedAt: null,
        dedupeKey,
      };
      draft.notifications = [next, ...list];
      return next;
    });
    if (!record) return null;
    await this._notifyDesktop(record);
    return record;
  }

  /** Mark one notification read (and stamp clickedAt). No-op when nothing changes. */
  async markRead(id) {
    const state = typeof this.getState === 'function' ? this.getState() : null;
    const existing = Array.isArray(state?.notifications)
      ? state.notifications.find((item) => item && item.id === id)
      : null;
    if (!existing || existing.read) return false;
    const changed = await this.mutate((draft) => {
      const list = Array.isArray(draft?.notifications) ? draft.notifications : [];
      const record = list.find((item) => item && item.id === id);
      if (!record || record.read) return false;
      record.read = true;
      record.clickedAt = this._isoNow();
      return true;
    });
    return Boolean(changed);
  }

  /** Mark every notification read. No-op (no mutate) when all are already read. */
  async markAllRead() {
    const state = typeof this.getState === 'function' ? this.getState() : null;
    const list = Array.isArray(state?.notifications) ? state.notifications : [];
    if (!list.some((item) => item && !item.read)) return 0;
    const changed = await this.mutate((draft) => {
      const items = Array.isArray(draft?.notifications) ? draft.notifications : [];
      let count = 0;
      for (const record of items) {
        if (!record || record.read) continue;
        record.read = true;
        count += 1;
      }
      return count;
    });
    return Number.isFinite(Number(changed)) ? Number(changed) : 0;
  }

  /** Send a test notification (used by Settings → 提醒). */
  async sendTest({ iteration = null } = {}) {
    if (this._isDisabled()) return { ok: false, message: '阶段强提醒已关闭，未发送通知' };
    const record = await this.emit({
      iterationId: iteration?.id ?? iteration?.iterationId ?? '',
      projectId: iteration?.projectId ?? '',
      projectTitle: iteration?.projectTitle ?? '',
      storyTitle: iteration?.title ?? iteration?.storyTitle ?? '',
      workItemId: iteration?.workItemId ?? '',
      stage: iteration?.stage ?? 'clarify',
      kind: 'done',
      title: '需求领航员 · 测试通知',
      body: '这是一条测试通知：阶段强提醒与通知中心已正常工作。',
      actionLabel: '查看需求',
      dedupeKey: `test:${Date.now()}`,
    });
    if (!record) {
      if (this._isDisabled()) return { ok: false, message: '阶段强提醒已关闭，未发送通知' };
      return { ok: false, message: '测试通知未发送，请稍后重试' };
    }
    return { ok: true, message: '测试通知已发送' };
  }
}

/**
 * Build a best-effort desktop notifier from a Cordis-like context. Tries, in order:
 * `ctx.get('notifications').notify(...)` → `ctx.get('ui').notify(...)` → `ctx.notifications.notify(...)`.
 * Never throws; when no channel exists it is a no-op because the client shows the in-app toast.
 */
export function createDesktopNotifier(ctx, { logger } = {}) {
  const warn = (message) => {
    try {
      logger?.warn?.(message);
    } catch {
      /* ignore */
    }
  };
  return async function notifyDesktop(record) {
    if (!record) return;
    const payload = {
      title: asText(record.title),
      body: asText(record.body),
      tag: asText(record.id),
    };
    const candidates = [];
    let fromGet = null;
    try {
      if (typeof ctx?.get === 'function') {
        const notifications = ctx.get('notifications');
        fromGet = notifications;
        if (notifications && typeof notifications.notify === 'function') {
          candidates.push(() => notifications.notify(payload));
        }
        const ui = ctx.get('ui');
        if (ui && typeof ui.notify === 'function') {
          candidates.push(() => ui.notify(payload));
        }
      }
    } catch (error) {
      warn(`[feishu-story-pilot] 读取桌面通知服务失败：${error instanceof Error ? error.message : String(error)}`);
    }
    try {
      const fallback = ctx?.notifications;
      if (fallback && fallback !== fromGet && typeof fallback.notify === 'function') {
        candidates.push(() => fallback.notify(payload));
      }
    } catch {
      /* accessing ctx.notifications must never throw */
    }
    for (const call of candidates) {
      try {
        await call();
        return;
      } catch (error) {
        warn(`[feishu-story-pilot] 桌面通知发送失败：${error instanceof Error ? error.message : String(error)}`);
      }
    }
  };
}
