import {
  StoryPilotApiError,
  type AnswerInput,
  type ApiDocsInput,
  type ConnectorKind,
  type CreateIterationInput,
  type FeishuNodeListResult,
  type FeishuSpaceListResult,
  type FeishuStoryListResult,
  type Iteration,
  type NotificationRecord,
  type Project,
  type ProjectApifoxSaveInput,
  type ProjectApifoxVerifyResult,
  type ProjectBindingInput,
  type ProjectConfigPatch,
  type ProjectProbe,
  type RemoteStory,
  type SaveCredentialInput,
  type SettingsPatch,
  type SettingsView,
  type SkillContent,
  type SkillId,
  type SkillPackageInput,
  type SkillUploadPreview,
  type Snapshot,
  type SnapshotFrame,
  type StoryPilotApi,
  type TaskPatch,
  type VerifyResult,
} from './types';

const DEFAULT_BASE = '/api/feishu-story-pilot';

interface RpcEnvelope {
  ok: boolean;
  value?: unknown;
  error?: { code?: string; message?: string };
}

export interface HttpStoryPilotApiOptions {
  basePath?: string;
  fetchImpl?: typeof fetch;
}

function abortError(): Error {
  const error = new Error('The operation was aborted');
  error.name = 'AbortError';
  return error;
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(abortError());
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(abortError());
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export function parseSseChunk(buffer: string, onData: (payload: string) => void): string {
  const normalized = buffer.replace(/\r\n/g, '\n');
  let start = 0;
  let index = normalized.indexOf('\n\n', start);
  while (index !== -1) {
    const block = normalized.slice(start, index);
    const dataLines: string[] = [];
    for (const line of block.split('\n')) {
      if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
    }
    if (dataLines.length > 0) onData(dataLines.join('\n'));
    start = index + 2;
    index = normalized.indexOf('\n\n', start);
  }
  return normalized.slice(start);
}

function retryDelay(attempt: number): number {
  return Math.min(8_000, 400 * 2 ** Math.min(attempt, 5));
}

/**
 * Client transport used by the DSH plugin. Every method is an authenticated same-origin Host
 * Fetch call; `watchSnapshot` consumes the Host's push stream (SSE) and reconnects with capped
 * backoff when the carrier drops.
 */
export function createHttpStoryPilotApi(options: HttpStoryPilotApiOptions = {}): StoryPilotApi {
  const base = (options.basePath ?? DEFAULT_BASE).replace(/\/$/, '');
  const fetchImpl = options.fetchImpl ?? ((...args: Parameters<typeof fetch>) => fetch(...args));

  async function call<T>(method: string, args: unknown[] = []): Promise<T> {
    let response: Response;
    try {
      response = await fetchImpl(`${base}/rpc`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ method, args }),
        credentials: 'same-origin',
      });
    } catch (error) {
      throw new StoryPilotApiError('network', error instanceof Error ? error.message : String(error));
    }
    let envelope: RpcEnvelope | null;
    try {
      envelope = (await response.json()) as RpcEnvelope;
    } catch {
      envelope = null;
    }
    if (!response.ok) {
      const error = envelope?.error;
      throw new StoryPilotApiError(
        error?.code ?? `http_${response.status}`,
        error?.message ?? `Host 返回 HTTP ${response.status}`,
      );
    }
    if (!envelope || envelope.ok !== true) {
      throw new StoryPilotApiError(
        envelope?.error?.code ?? 'rpc_failed',
        envelope?.error?.message ?? 'Host RPC 返回了无法识别的结果',
      );
    }
    return envelope.value as T;
  }

  async function consumeSnapshotStream(
    body: ReadableStream<Uint8Array>,
    signal: AbortSignal,
    onFrame: (frame: SnapshotFrame) => void,
  ): Promise<boolean> {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let received = false;
    try {
      while (!signal.aborted) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer = parseSseChunk(buffer + decoder.decode(value, { stream: true }), (data) => {
          try {
            const frame = JSON.parse(data) as SnapshotFrame;
            if (frame && (frame.type === 'snapshot' || frame.type === 'heartbeat' || frame.type === 'notification')) {
              received = true;
              onFrame(frame);
            }
          } catch {
            /* ignore malformed keep-alive; the next snapshot frame re-syncs the view */
          }
        });
      }
    } finally {
      try {
        reader.releaseLock();
      } catch {
        /* already released by abort */
      }
    }
    return received;
  }

  return {
    async watchSnapshot(signal, onFrame) {
      let attempt = 0;
      let everReceived = false;
      while (!signal.aborted) {
        try {
          const response = await fetchImpl(`${base}/watch`, {
            method: 'GET',
            headers: { accept: 'text/event-stream', 'cache-control': 'no-cache' },
            credentials: 'same-origin',
            cache: 'no-store',
            signal,
          });
          if (!response.ok) throw new Error(`watch route returned HTTP ${response.status}`);
          if (!response.body) throw new Error('watch route returned no stream');
          attempt = 0;
          const gotFrame = await consumeSnapshotStream(response.body, signal, (frame) => {
            everReceived = true;
            onFrame(frame);
          });
          if (gotFrame) everReceived = true;
          if (signal.aborted) break;
          if (!everReceived) attempt += 1;
          await sleep(retryDelay(attempt), signal);
        } catch (error) {
          if (signal.aborted) break;
          attempt += 1;
          if (!everReceived && attempt >= 4) {
            throw new StoryPilotApiError(
              'stream_unavailable',
              `无法连接 Host 实时流：${error instanceof Error ? error.message : String(error)}`,
            );
          }
          await sleep(retryDelay(attempt), signal).catch(() => undefined);
        }
      }
    },

    probeProject: (path) => call<ProjectProbe>('probeProject', [path]),
    addProject: (path, title) => call<Project>('addProject', [path, title]),
    refreshProject: (projectId) => call<Project>('refreshProject', [projectId]),
    removeProject: async (id) => {
      await call<void>('removeProject', [id]);
    },
    updateProjectConfig: (id, patch: ProjectConfigPatch) => call<Project>('updateProjectConfig', [id, patch]),
    saveProjectApifox: (projectId: string, input: ProjectApifoxSaveInput) =>
      call<ProjectApifoxVerifyResult>('saveProjectApifox', [projectId, input]),
    verifyProjectApifox: (projectId: string) => call<ProjectApifoxVerifyResult>('verifyProjectApifox', [projectId]),
    listProjectApifoxProjects: (projectId: string) =>
      call<{ ok: boolean; message: string; projects: Array<{ id: string | number; name: string }> }>(
        'listProjectApifoxProjects',
        [projectId],
      ),
    pickReferenceFiles: (projectId: string) =>
      call<{ ok: boolean; files: string[]; cancelled?: boolean }>('pickReferenceFiles', [projectId]),
    pickMarkdownFile: (projectId: string) =>
      call<{ ok: boolean; file: string | null; cancelled?: boolean }>('pickMarkdownFile', [projectId]),
    saveBinding: (projectId, input: ProjectBindingInput) => call<Project>('saveBinding', [projectId, input]),
    verifyBinding: (projectId) => call<VerifyResult>('verifyBinding', [projectId]),
    loadMyStories: (projectId) => call<RemoteStory[]>('loadMyStories', [projectId]),
    listFeishuSpaces: (projectId) => call<FeishuSpaceListResult>('listFeishuSpaces', [projectId]),
    listFeishuStories: (projectId, projectKey) =>
      call<FeishuStoryListResult>('listFeishuStories', [projectId, projectKey]),
    listFeishuWorkItemNodes: (projectId, projectKey, workItemId) =>
      call<FeishuNodeListResult>('listFeishuWorkItemNodes', [projectId, projectKey, workItemId]),

    createIteration: (input: CreateIterationInput) => call<Iteration>('createIteration', [input]),
    cancelIteration: (id) => call<Iteration>('cancelIteration', [id]),
    getIteration: (id) => call<Iteration>('getIteration', [id]),

    startClarify: (id) => call<Iteration>('startClarify', [id]),
    reworkClarify: (id) => call<Iteration>('reworkClarify', [id]),
    retryStage: (iterationId, node) => call<Iteration>('retryStage', [iterationId, node]),
    updateTask: (iterationId, taskId, patch: TaskPatch) => call<Iteration>('updateTask', [iterationId, taskId, patch]),
    approveTask: (iterationId, taskId) => call<Iteration>('approveTask', [iterationId, taskId]),
    rejectTask: (iterationId, taskId, feedback) => call<Iteration>('rejectTask', [iterationId, taskId, feedback]),
    unlockTask: (iterationId, taskId) => call<Iteration>('unlockTask', [iterationId, taskId]),
    approveAllTasks: (iterationId) => call<Iteration>('approveAllTasks', [iterationId]),

    submitDesignFeedback: (iterationId, text) => call<Iteration>('submitDesignFeedback', [iterationId, text]),
    approveDesign: (iterationId, taskId) => call<Iteration>('approveDesign', [iterationId, taskId]),

    submitApiFeedback: (iterationId, text) => call<Iteration>('submitApiFeedback', [iterationId, text]),
    answerApiQuestions: (iterationId, answers: AnswerInput[]) =>
      call<Iteration>('answerApiQuestions', [iterationId, answers]),

    syncFeishuTasks: (iterationId) => call<Iteration>('syncFeishuTasks', [iterationId]),
    startImplementation: (iterationId) => call<Iteration>('startImplementation', [iterationId]),
    retryTask: (iterationId, taskId) => call<Iteration>('retryTask', [iterationId, taskId]),

    startAcceptance: (iterationId) => call<Iteration>('startAcceptance', [iterationId]),
    submitAcceptance: (iterationId, taskId, passed, feedback) =>
      call<Iteration>('submitAcceptance', [iterationId, taskId, passed, feedback]),

    saveTaskSelfCheck: (iterationId, taskId, prompt) =>
      call<Iteration>('saveTaskSelfCheck', [iterationId, taskId, prompt]),
    startSelfCheck: (iterationId, taskId) => call<Iteration>('startSelfCheck', [iterationId, taskId]),

    recoverySwitchPrefix: (iterationId) => call<Iteration>('recoverySwitchPrefix', [iterationId]),
    recoveryConfigureDocs: (iterationId, input: ApiDocsInput) =>
      call<Iteration>('recoveryConfigureDocs', [iterationId, input]),
    approveRecovery: (iterationId) => call<Iteration>('approveRecovery', [iterationId]),
    skipRecovery: (iterationId) => call<Iteration>('skipRecovery', [iterationId]),

    createMr: (iterationId) => call<Iteration>('createMr', [iterationId]),

    getSettings: () => call<SettingsView>('getSettings'),
    setSettings: (patch: SettingsPatch) => call<SettingsView>('setSettings', [patch]),
    saveCredential: (kind: ConnectorKind, input: SaveCredentialInput) =>
      call<SettingsView>('saveCredential', [kind, input]),
    clearCredential: (kind: ConnectorKind) => call<SettingsView>('clearCredential', [kind]),
    verifyConnector: (kind: ConnectorKind, projectId?: string) =>
      call<VerifyResult>('verifyConnector', [kind, projectId]),
    importGlobalFeishu: (kind) => call<VerifyResult>('importGlobalFeishu', kind ? [kind] : []),
    sendTestNotification: () => call<VerifyResult>('sendTestNotification'),

    previewSkillUpload: (input: SkillPackageInput) => call<SkillUploadPreview>('previewSkillUpload', [input]),
    editSkill: (skillId: SkillId, input: { files: Record<string, string> }) =>
      call<SettingsView>('editSkill', [skillId, input]),
    confirmSkillUpload: (previewId) => call<SettingsView>('confirmSkillUpload', [previewId]),
    restoreSkillDefault: (skillId: SkillId) => call<SettingsView>('restoreSkillDefault', [skillId]),
    rollbackSkill: (skillId: SkillId) => call<SettingsView>('rollbackSkill', [skillId]),
    readSkill: (skillId: SkillId, version?: string) => call<SkillContent>('readSkill', [skillId, version]),

    listNotifications: () => call<NotificationRecord[]>('listNotifications'),
    markNotificationRead: async (id) => {
      await call<void>('markNotificationRead', [id]);
    },
    markAllNotificationsRead: async () => {
      await call<void>('markAllNotificationsRead');
    },

    readLog: (iterationId, relPath) =>
      call<{ path: string; content: string; format: 'json' | 'text'; exists: boolean }>('readLog', [
        iterationId,
        relPath,
      ]),
  };
}

/** Read one snapshot for non-streaming surfaces (e.g. the sidebar trailing badge). */
export function readSnapshotOnce(api: StoryPilotApi): Promise<Snapshot> {
  const controller = new AbortController();
  return new Promise((resolve, reject) => {
    let settled = false;
    void Promise.resolve(
      api.watchSnapshot(controller.signal, (frame) => {
        if (!settled && frame.type === 'snapshot' && frame.snapshot) {
          settled = true;
          controller.abort();
          resolve(frame.snapshot);
        }
      }),
    ).catch((error: unknown) => {
      if (!settled) {
        settled = true;
        reject(error);
      }
    });
  });
}
