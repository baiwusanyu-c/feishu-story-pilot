import type {
  AgentKind,
  ApiMode,
  ApiSourceKind,
  ConnectorKind,
  FlowNodeKey,
  Iteration,
  RemoteStory,
  SettingsView,
  SkillId,
  SkillUploadPreview,
  Snapshot,
  SnapshotFrame,
  Task,
  TaskPatch,
} from '../types';
import type { AppRoute, SettingsSection } from '../lib/route';
import { FLOW_NODES } from '../lib/route';

export type DrawerMode =
  'detail' | 'approve' | 'edit' | 'implement' | 'accept' | 'self-check-settings' | 'self-check-progress';

export type DrawerState = { kind: 'task'; taskId: string; mode: DrawerMode } | null;

export type ConfirmAction =
  | { type: 'removeProject'; projectId: string }
  | { type: 'cancelIteration'; iterationId: string }
  | { type: 'removeBinding'; projectId: string }
  | { type: 'restoreSkillDefault'; skillId: SkillId }
  | { type: 'rollbackSkill'; skillId: SkillId };

export type DialogState =
  | { kind: 'add-project'; prefill?: string }
  | {
      kind: 'confirm';
      title: string;
      description: string;
      confirmLabel: string;
      tone?: 'danger' | 'default';
      action: ConfirmAction;
    }
  | { kind: 'info'; title: string; message: string }
  | { kind: 'binding'; projectId: string }
  | { kind: 'recovery-config'; iterationId: string }
  | { kind: 'credential'; connectorKind: ConnectorKind }
  | { kind: 'agent-config' }
  | { kind: 'log'; iterationId: string; title: string; relPath?: string }
  | { kind: 'skill-content'; skillId: SkillId; version?: string }
  | { kind: 'skill-edit'; skillId: SkillId }
  | {
      kind: 'skill-upload';
      fileName: string;
      content: string;
      preview: SkillUploadPreview | null;
      loading: boolean;
      error: string | null;
    }
  | null;

export interface WizardState {
  projectId: string;
  step: number;
  workItemId: string;
  storyTitle: string;
  storyUrl: string;
  prdUrl: string;
  agent: AgentKind;
  developmentBranch: string;
  targetBranch: string;
  apiSource: ApiSourceKind;
  apiLocation: string;
  apiLink: string;
  apiMode: ApiMode;
  mockPrefix: string;
  realPrefix: string;
  referenceFiles: string[];
  stories: RemoteStory[];
  storiesLoading: boolean;
  storiesError: string | null;
}

export interface AppState {
  snapshot: Snapshot | null;
  rev: number;
  loading: boolean;
  streamError: string | null;
  route: AppRoute;
  drawer: DrawerState;
  dialog: DialogState;
  busy: Record<string, boolean>;
  settingsSection: SettingsSection;
  wizard: WizardState | null;
  /** Latest notification surfaced by the Host (drives the desktop-style reminder toast). */
  activeReminder: {
    id: string;
    iterationId: string;
    projectId: string;
    stage: FlowNodeKey;
    title: string;
    body: string;
    actionLabel?: string | null;
    at: string;
  } | null;
  reminderDismissed: Record<string, boolean>;
}

export type AppAction =
  | { type: 'snapshot'; frame: SnapshotFrame }
  | { type: 'stream-error'; message: string }
  | { type: 'stream-ready' }
  | { type: 'navigate'; route: AppRoute }
  | { type: 'open-drawer'; drawer: NonNullable<DrawerState> }
  | { type: 'close-drawer' }
  | { type: 'open-dialog'; dialog: NonNullable<DialogState> }
  | { type: 'close-dialog' }
  | { type: 'set-busy'; key: string; busy: boolean }
  | { type: 'set-settings-section'; section: SettingsSection }
  | { type: 'wizard-init'; wizard: WizardState }
  | { type: 'wizard-patch'; patch: Partial<WizardState> }
  | { type: 'wizard-step'; step: number }
  | { type: 'wizard-clear' }
  | { type: 'reminder-show'; reminder: NonNullable<AppState['activeReminder']> }
  | { type: 'reminder-dismiss'; id: string };

export function createInitialState(options: {
  route: AppRoute;
  snapshot?: Snapshot | null;
  drawer?: DrawerState;
  dialog?: DialogState | null;
  wizard?: WizardState | null;
}): AppState {
  const { route, snapshot = null, drawer = null, dialog = null, wizard = null } = options;
  return {
    snapshot,
    rev: snapshot?.rev ?? 0,
    loading: snapshot === null,
    streamError: null,
    route,
    drawer: route.page === 'workbench' ? drawer : null,
    dialog,
    busy: {},
    settingsSection: route.page === 'settings' && route.section ? route.section : 'connectors',
    wizard,
    activeReminder: null,
    reminderDismissed: {},
  };
}

function findIteration(snapshot: Snapshot | null, iterationId: string | null | undefined): Iteration | null {
  if (!snapshot || !iterationId) return null;
  return snapshot.iterations.find((iteration) => iteration.id === iterationId) ?? null;
}

function reconcile(state: AppState, snapshot: Snapshot): AppState {
  let route = state.route;
  let drawer = state.drawer;
  let dialog = state.dialog;

  if (route.page === 'project') {
    const projectId = route.projectId;
    if (!snapshot.projects.some((project) => project.id === projectId)) route = { page: 'projects' };
  }
  if (route.page === 'wizard') {
    const projectId = route.projectId;
    if (!snapshot.projects.some((project) => project.id === projectId)) route = { page: 'projects' };
  }
  if (route.page === 'workbench') {
    const current = route;
    const iteration = findIteration(snapshot, current.iterationId);
    if (!iteration || iteration.projectId !== current.projectId) {
      route = snapshot.projects.some((project) => project.id === current.projectId)
        ? { page: 'project', projectId: current.projectId }
        : { page: 'projects' };
      drawer = null;
    } else if (current.node && !FLOW_NODES.includes(current.node)) {
      route = { ...current, node: undefined };
    }
  }
  if (drawer?.kind === 'task') {
    const taskId = drawer.taskId;
    const current = route;
    const iteration = current.page === 'workbench' ? findIteration(snapshot, current.iterationId) : null;
    if (!iteration || !iteration.tasks.some((task) => task.taskId === taskId)) drawer = null;
  }
  if (dialog && !dialogStillValid(dialog, snapshot)) dialog = null;
  return { ...state, snapshot, rev: snapshot.rev, loading: false, streamError: null, route, drawer, dialog };
}

function dialogStillValid(dialog: NonNullable<DialogState>, snapshot: Snapshot): boolean {
  switch (dialog.kind) {
    case 'binding':
      return snapshot.projects.some((project) => project.id === dialog.projectId);
    case 'recovery-config':
      return snapshot.iterations.some((iteration) => iteration.id === dialog.iterationId);
    case 'log':
      return snapshot.iterations.some((iteration) => iteration.id === dialog.iterationId);
    default:
      return true;
  }
}

export function appReducer(state: AppState, action: AppAction): AppState {
  switch (action.type) {
    case 'snapshot': {
      const frame = action.frame;
      if (frame.type === 'notification' && frame.notification) {
        const notification = frame.notification;
        if (state.reminderDismissed[notification.id]) return state;
        return {
          ...state,
          activeReminder: {
            id: notification.id,
            iterationId: notification.iterationId,
            projectId: notification.projectId,
            stage: notification.stage,
            title: notification.title,
            body: notification.body,
            actionLabel: notification.actionLabel ?? null,
            at: notification.createdAt,
          },
        };
      }
      if (frame.type !== 'snapshot' || !frame.snapshot) {
        return { ...state, rev: Math.max(state.rev, frame.rev) };
      }
      if (state.snapshot && frame.snapshot.rev < state.rev) return state;
      return reconcile(state, frame.snapshot);
    }
    case 'stream-error':
      return { ...state, loading: false, streamError: action.message };
    case 'stream-ready':
      return state.streamError ? { ...state, streamError: null } : state;
    case 'navigate': {
      const route = action.route;
      const section = route.page === 'settings' ? (route.section ?? 'connectors') : state.settingsSection;
      return {
        ...state,
        route,
        drawer: null,
        dialog: null,
        settingsSection: section,
        activeReminder: state.activeReminder,
      };
    }
    case 'open-drawer':
      return { ...state, drawer: action.drawer };
    case 'close-drawer':
      return { ...state, drawer: null };
    case 'open-dialog':
      return { ...state, dialog: action.dialog };
    case 'close-dialog':
      return { ...state, dialog: null };
    case 'set-busy': {
      if (Boolean(state.busy[action.key]) === action.busy) return state;
      const busy = { ...state.busy };
      if (action.busy) busy[action.key] = true;
      else delete busy[action.key];
      return { ...state, busy };
    }
    case 'set-settings-section':
      return {
        ...state,
        settingsSection: action.section,
        route: state.route.page === 'settings' ? { page: 'settings', section: action.section } : state.route,
      };
    case 'wizard-init':
      return { ...state, wizard: action.wizard };
    case 'wizard-patch':
      return state.wizard ? { ...state, wizard: { ...state.wizard, ...action.patch } } : state;
    case 'wizard-step':
      return state.wizard ? { ...state, wizard: { ...state.wizard, step: action.step } } : state;
    case 'wizard-clear':
      return { ...state, wizard: null };
    case 'reminder-show':
      return { ...state, activeReminder: action.reminder };
    case 'reminder-dismiss': {
      const reminderDismissed = { ...state.reminderDismissed, [action.id]: true };
      return {
        ...state,
        reminderDismissed,
        activeReminder: state.activeReminder?.id === action.id ? null : state.activeReminder,
      };
    }
    default:
      return state;
  }
}

/* ------------------------------------------------------------------ selectors */

export function currentProject(state: AppState) {
  const route = state.route;
  if (route.page === 'project' || route.page === 'wizard' || route.page === 'workbench') {
    return state.snapshot?.projects.find((project) => project.id === route.projectId) ?? null;
  }
  return null;
}

export function currentIteration(state: AppState): Iteration | null {
  if (state.route.page !== 'workbench' || !state.snapshot) return null;
  const iterationId = state.route.iterationId;
  return state.snapshot.iterations.find((iteration) => iteration.id === iterationId) ?? null;
}

export function currentTask(state: AppState): Task | null {
  if (!state.drawer || state.drawer.kind !== 'task') return null;
  const taskId = state.drawer.taskId;
  const iteration = currentIteration(state);
  return iteration?.tasks.find((task) => task.taskId === taskId) ?? null;
}

export function activeIterationNode(state: AppState): FlowNodeKey | null {
  const iteration = currentIteration(state);
  if (!iteration) return null;
  if (state.route.page === 'workbench' && state.route.node) return state.route.node;
  return iteration.stage;
}

export function settingsOf(state: AppState): SettingsView | null {
  return state.snapshot?.settings ?? null;
}

/** Apply a task patch locally (used by the edit drawer to show instant feedback before save). */
export function applyTaskPatchLocally(task: Task, patch: TaskPatch): Task {
  return { ...task, ...patch };
}

/** True when the given project has another active iteration on the same development branch. */
export function hasBranchConflict(
  snapshot: Snapshot | null,
  projectId: string,
  branch: string,
  exceptIterationId?: string,
): boolean {
  if (!snapshot) return false;
  return snapshot.iterations.some(
    (iteration) =>
      iteration.status === 'active' &&
      iteration.projectId === projectId &&
      iteration.developmentBranch === branch &&
      iteration.id !== exceptIterationId,
  );
}
