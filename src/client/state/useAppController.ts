import { useCallback, useEffect, useMemo, useReducer, useRef } from 'react';
import { toast } from '@/toast';
import {
  StoryPilotApiError,
  type ApiDocsInput,
  type ConnectorKind,
  type CreateIterationInput,
  type FeishuNodeListResult,
  type FeishuSpaceListResult,
  type FeishuStoryListResult,
  type FlowNodeKey,
  type Iteration,
  type NotificationRecord,
  type Project,
  type ProjectApifoxSaveInput,
  type ProjectApifoxVerifyResult,
  type ProjectBindingInput,
  type ProjectConfigPatch,
  type SaveCredentialInput,
  type SettingsPatch,
  type SkillId,
  type Snapshot,
  type SnapshotFrame,
  type StoryPilotApi,
  type TaskPatch,
} from '../types';
import { currentHash, parseRoute, routeToHash, type AppRoute, type SettingsSection } from '../lib/route';
import {
  appReducer,
  createInitialState,
  currentIteration,
  currentProject,
  currentTask,
  hasBranchConflict,
  type AppState,
  type ConfirmAction,
  type DialogState,
  type DrawerMode,
  type DrawerState,
  type WizardState,
} from './appReducer';
import { NODE_LABEL } from '../lib/format';
import { normalizeScenario } from '../lib/fixtures';

export interface UseAppControllerOptions {
  initialSnapshot?: Snapshot | null;
  initialRoute?: AppRoute;
  initialDialog?: DialogState | null;
  initialDrawer?: DrawerState;
  initialWizard?: WizardState | null;
  /** Tests and Storybook turn hash routing off so they fully own initial state. */
  syncHash?: boolean;
}

export function messageOf(error: unknown): string {
  if (error instanceof StoryPilotApiError) return error.message;
  if (error instanceof Error) return error.message;
  return String(error);
}

export interface AppActions {
  navigate(route: AppRoute): void;
  goProjects(): void;
  goSettings(section?: SettingsSection): void;
  goReminders(): void;
  openProject(projectId: string): void;
  openWorkbench(projectId: string, iterationId: string, node?: FlowNodeKey): void;
  openNode(node: FlowNodeKey): void;
  openWizard(projectId: string): void;
  setSettingsSection(section: SettingsSection): void;
  openDrawer(taskId: string, mode: DrawerMode): void;
  closeDrawer(): void;
  openDialog(dialog: NonNullable<DialogState>): void;
  closeDialog(): void;

  openAddProject(prefill?: string): void;
  addProject(path: string, title?: string): Promise<boolean>;
  refreshProject(projectId: string): Promise<Project | null>;
  requestRemoveProject(projectId: string): void;
  updateProjectDefaults(projectId: string, patch: ProjectConfigPatch): Promise<boolean>;
  saveProjectApifox(projectId: string, input: ProjectApifoxSaveInput): Promise<ProjectApifoxVerifyResult | null>;
  verifyProjectApifox(projectId: string): Promise<ProjectApifoxVerifyResult | null>;
  listProjectApifoxProjects(
    projectId: string,
  ): Promise<{ ok: boolean; message: string; projects: Array<{ id: string | number; name: string }> } | null>;
  pickReferenceFiles(projectId: string): Promise<{ ok: boolean; files: string[]; cancelled?: boolean } | null>;
  pickMarkdownFile(projectId: string): Promise<{ ok: boolean; file: string | null; cancelled?: boolean } | null>;
  saveProjectSelfCheck(projectId: string, prompt: string | null): Promise<boolean>;
  openBinding(projectId: string): void;
  saveBinding(projectId: string, input: ProjectBindingInput): Promise<boolean>;
  removeBinding(projectId: string): Promise<boolean>;
  verifyBinding(projectId: string): Promise<boolean>;
  loadMyStories(projectId: string): Promise<void>;
  listFeishuSpaces(projectId: string): Promise<FeishuSpaceListResult | null>;
  listFeishuStories(projectId: string, projectKey: string): Promise<FeishuStoryListResult | null>;
  listFeishuWorkItemNodes(
    projectId: string,
    projectKey: string,
    workItemId: string,
  ): Promise<FeishuNodeListResult | null>;

  startWizard(projectId: string): void;
  patchWizard(patch: Partial<WizardState>): void;
  goWizardStep(step: number): void;
  cancelWizard(): void;
  createIteration(): Promise<boolean>;

  startClarify(iterationId: string): Promise<boolean>;
  reworkClarify(iterationId: string): Promise<boolean>;
  retryStage(iterationId: string, node: FlowNodeKey): Promise<boolean>;
  updateTask(iterationId: string, taskId: string, patch: TaskPatch): Promise<boolean>;
  approveTask(iterationId: string, taskId: string): Promise<boolean>;
  rejectTask(iterationId: string, taskId: string, feedback: string): Promise<boolean>;
  unlockTask(iterationId: string, taskId: string): Promise<boolean>;
  approveAllTasks(iterationId: string): Promise<boolean>;

  submitDesignFeedback(iterationId: string, text: string): Promise<boolean>;
  approveDesign(iterationId: string, taskId: string): Promise<boolean>;

  submitApiFeedback(iterationId: string, text: string): Promise<boolean>;
  answerApiQuestions(iterationId: string, answers: Array<{ questionId: string; answer: string }>): Promise<boolean>;

  syncFeishuTasks(iterationId: string): Promise<boolean>;
  startImplementation(iterationId: string): Promise<boolean>;
  retryTask(iterationId: string, taskId: string): Promise<boolean>;

  startAcceptance(iterationId: string): Promise<boolean>;
  submitAcceptance(iterationId: string, taskId: string, passed: boolean, feedback?: string): Promise<boolean>;

  saveTaskSelfCheck(iterationId: string, taskId: string, prompt: string | null, andStart?: boolean): Promise<boolean>;
  startSelfCheck(iterationId: string, taskId?: string): Promise<boolean>;

  recoverySwitchPrefix(iterationId: string): Promise<boolean>;
  openRecoveryConfig(iterationId: string): void;
  recoveryConfigureDocs(iterationId: string, input: ApiDocsInput): Promise<boolean>;
  approveRecovery(iterationId: string): Promise<boolean>;
  skipRecovery(iterationId: string): Promise<boolean>;

  createMr(iterationId: string): Promise<boolean>;
  requestCancelIteration(iterationId: string): void;

  saveSettings(patch: SettingsPatch): Promise<boolean>;
  toggleNotifications(on: boolean): Promise<boolean>;
  openCredentialDialog(kind: ConnectorKind): void;
  openAgentConfigDialog(): void;
  saveCredential(kind: ConnectorKind, input: SaveCredentialInput): Promise<boolean>;
  clearCredential(kind: ConnectorKind): Promise<boolean>;
  verifyConnector(kind: ConnectorKind, projectId?: string): Promise<boolean>;
  importGlobalFeishu(kind?: Extract<ConnectorKind, 'feishuProject' | 'feishuDoc'>): Promise<boolean>;
  sendTestNotification(): Promise<boolean>;

  previewSkillUpload(fileName: string, content: string): Promise<boolean>;
  confirmSkillUpload(): Promise<boolean>;
  requestRestoreSkillDefault(skillId: SkillId): void;
  requestRollbackSkill(skillId: SkillId): void;
  openSkillContent(skillId: SkillId, version?: string): Promise<boolean>;
  openSkillEdit(skillId: SkillId): void;
  saveSkillEdit(skillId: SkillId, files: Record<string, string>): Promise<boolean>;

  openLog(iterationId: string, title: string, relPath?: string): Promise<boolean>;
  markNotificationRead(id: string): Promise<void>;
  markAllNotificationsRead(): Promise<void>;
  clickNotification(record: NotificationRecord): Promise<void>;
  dismissReminder(id: string): void;
  reminderAction(): Promise<void>;
  confirmDialogAction(): Promise<void>;
  refreshSnapshot(): Promise<void>;
}

function errorHint(error: unknown): string {
  return messageOf(error);
}

function bindingLookupFailure(error: unknown, label: string): string {
  if (error instanceof StoryPilotApiError && error.code === 'unknown_method') {
    return '当前后台插件版本较旧，请重新加载「需求领航员」插件或重启 DSH 后重试';
  }
  return `${label}：${errorHint(error)}`;
}

export function useAppController(api: StoryPilotApi, options: UseAppControllerOptions = {}) {
  const {
    initialSnapshot = null,
    initialRoute,
    initialDialog = null,
    initialDrawer,
    initialWizard = null,
    syncHash = true,
  } = options;
  const [state, dispatch] = useReducer(appReducer, undefined, () =>
    createInitialState({
      route: initialRoute ?? (syncHash ? parseRoute(currentHash()) : { page: 'projects' }),
      snapshot: initialSnapshot,
      dialog: initialDialog,
      drawer: initialDrawer ?? null,
      wizard: initialWizard,
    }),
  );

  const stateRef = useRef(state);
  const apiRef = useRef(api);
  const routeRef = useRef(state.route);
  /** Synchronous in-flight guard: `state.busy` only updates after a re-render, so a sequential
   *  `await actions.x()` loop would otherwise be rejected by the next call in the same tick. */
  const runningRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  useEffect(() => {
    apiRef.current = api;
  }, [api]);

  useEffect(() => {
    routeRef.current = state.route;
  }, [state.route]);

  const navigate = useCallback(
    (route: AppRoute) => {
      if (syncHash && typeof window !== 'undefined') {
        const hash = routeToHash(route);
        if (window.location.hash !== hash) window.history.pushState(null, '', hash);
      }
      dispatch({ type: 'navigate', route });
    },
    [syncHash],
  );

  // Subscribe to the Host snapshot stream (SSE in DSH, in-memory emitter in previews).
  useEffect(() => {
    const controller = new AbortController();
    let alive = true;
    const onFrame = (frame: SnapshotFrame) => {
      if (!alive) return;
      if (frame.type === 'notification' && frame.notification) {
        dispatch({ type: 'snapshot', frame });
        return;
      }
      if (frame.type === 'snapshot' && frame.snapshot) {
        dispatch({ type: 'snapshot', frame });
        dispatch({ type: 'stream-ready' });
      } else if (frame.type === 'heartbeat') {
        dispatch({ type: 'snapshot', frame });
      }
    };
    Promise.resolve(apiRef.current.watchSnapshot(controller.signal, onFrame)).catch((error) => {
      if (!alive) return;
      dispatch({ type: 'stream-error', message: messageOf(error) });
    });
    return () => {
      alive = false;
      controller.abort();
    };
  }, []);

  // Browser back/forward and manual hash edits.
  useEffect(() => {
    if (!syncHash || typeof window === 'undefined') return undefined;
    const onHash = () => {
      const next = parseRoute(window.location.hash);
      const current = routeRef.current;
      if (routeToHash(next) !== routeToHash(current)) {
        dispatch({ type: 'navigate', route: next });
      }
    };
    window.addEventListener('hashchange', onHash);
    window.addEventListener('popstate', onHash);
    return () => {
      window.removeEventListener('hashchange', onHash);
      window.removeEventListener('popstate', onHash);
    };
  }, [syncHash]);

  // Support the preview's `?scenario=` deep links: it only seeds the initial state in dev/main.
  void normalizeScenario;

  const run = useCallback(async (key: string, fn: () => Promise<void>, fallback: string): Promise<boolean> => {
    if (runningRef.current.has(key)) return false;
    runningRef.current.add(key);
    dispatch({ type: 'set-busy', key, busy: true });
    try {
      await fn();
      return true;
    } catch (error) {
      toast.error(fallback, { description: errorHint(error) });
      return false;
    } finally {
      runningRef.current.delete(key);
      dispatch({ type: 'set-busy', key, busy: false });
    }
  }, []);

  const refreshSnapshot = useCallback(async () => {
    try {
      await apiRef.current.getSettings();
    } catch {
      /* the stream owns freshness; a failed read is surfaced by the next frame */
    }
  }, []);

  const actions = useMemo<AppActions>(() => {
    const openWorkbench = (projectId: string, iterationId: string, node?: FlowNodeKey) =>
      navigate({ page: 'workbench', projectId, iterationId, ...(node ? { node } : {}) });

    const withIteration = (iteration: Iteration, description?: string, title?: string): void => {
      if (title) toast.success(title, description ? { description } : undefined);
      void iteration;
    };

    const startClarify = (iterationId: string) =>
      run(
        `clarify:${iterationId}`,
        async () => {
          const iteration = await apiRef.current.startClarify(iterationId);
          withIteration(iteration, 'Agent 正在以架构师视角拆解任务；完成后待你逐条审批。', '需求澄清已开始');
        },
        '启动需求澄清失败',
      );

    return {
      navigate,
      goProjects: () => navigate({ page: 'projects' }),
      goSettings: (section?: SettingsSection) => navigate({ page: 'settings', ...(section ? { section } : {}) }),
      goReminders: () => navigate({ page: 'reminders' }),
      openProject: (projectId) => navigate({ page: 'project', projectId }),
      openWorkbench,
      openNode: (node) => {
        const route = routeRef.current;
        if (route.page === 'workbench') {
          navigate({ ...route, node });
        }
      },
      openWizard: (projectId) => {
        const project = stateRef.current.snapshot?.projects.find((p) => p.id === projectId);
        dispatch({
          type: 'wizard-init',
          wizard: {
            projectId,
            step: 1,
            workItemId: '',
            storyTitle: '',
            storyUrl: '',
            prdUrl: '',
            agent: project?.defaults.agent ?? 'codex',
            developmentBranch: project?.defaultBranch ?? 'main',
            targetBranch: project?.defaults.targetBranch ?? 'qa',
            apiSource: 'apifox',
            apiLocation: '',
            apiLink: '',
            apiMode: 'mock',
            mockPrefix: project?.defaults.apiMockPrefix ?? '/mock/',
            realPrefix: project?.defaults.apiRealPrefix ?? '/api/',
            referenceFiles: [...(project?.defaults.referenceFiles ?? [])],
            stories: [],
            storiesLoading: false,
            storiesError: null,
          },
        });
        navigate({ page: 'wizard', projectId, step: 1 });
      },
      setSettingsSection: (section) => {
        dispatch({ type: 'set-settings-section', section });
        if (syncHash && typeof window !== 'undefined') {
          const hash = routeToHash({ page: 'settings', section });
          if (window.location.hash !== hash) window.history.pushState(null, '', hash);
        }
      },
      openDrawer: (taskId, mode) => dispatch({ type: 'open-drawer', drawer: { kind: 'task', taskId, mode } }),
      closeDrawer: () => dispatch({ type: 'close-drawer' }),
      openDialog: (dialog) => dispatch({ type: 'open-dialog', dialog }),
      closeDialog: () => dispatch({ type: 'close-dialog' }),

      openAddProject: (prefill) =>
        dispatch({ type: 'open-dialog', dialog: { kind: 'add-project', ...(prefill ? { prefill } : {}) } }),
      addProject: async (path, title) => {
        let ok = false;
        await run(
          'add-project',
          async () => {
            const project = await apiRef.current.addProject(path, title);
            ok = true;
            dispatch({ type: 'close-dialog' });
            toast.success('项目已关联', { description: `${project.title} · ${project.path}` });
            navigate({ page: 'project', projectId: project.id });
          },
          '关联项目失败',
        );
        return ok;
      },
      refreshProject: async (projectId) => {
        let result: Project | null = null;
        await run(
          `project-refresh:${projectId}`,
          async () => {
            result = await apiRef.current.refreshProject(projectId);
            toast.success('项目分支已刷新', { description: `当前共 ${result.branches.length} 个分支` });
          },
          '刷新项目分支失败',
        );
        return result;
      },
      requestRemoveProject: (projectId) => {
        const project = stateRef.current.snapshot?.projects.find((p) => p.id === projectId);
        dispatch({
          type: 'open-dialog',
          dialog: {
            kind: 'confirm',
            title: '移除本地项目？',
            description: `只删除插件侧记录（${project?.title ?? projectId}）；仓库文件、分支、worktree 与日志都不会被删除。`,
            confirmLabel: '移除项目',
            tone: 'danger',
            action: { type: 'removeProject', projectId },
          },
        });
      },
      updateProjectDefaults: (projectId, patch) =>
        run(
          `project:${projectId}`,
          async () => {
            await apiRef.current.updateProjectConfig(projectId, patch);
            toast.success('项目设置已保存');
          },
          '项目设置保存失败',
        ),
      saveProjectApifox: async (projectId, input) => {
        let result: ProjectApifoxVerifyResult | null = null;
        await run(
          `project-apifox:${projectId}`,
          async () => {
            result = await apiRef.current.saveProjectApifox(projectId, input);
            if (result?.ok) toast.success(result.message, result.detail ? { description: result.detail } : undefined);
            else
              toast.error(
                result?.message ?? 'Apifox 连接测试失败',
                result?.detail ? { description: result.detail } : undefined,
              );
          },
          '保存 Apifox 配置失败',
        );
        return result;
      },
      verifyProjectApifox: async (projectId) => {
        let result: ProjectApifoxVerifyResult | null = null;
        await run(
          `project-apifox:${projectId}`,
          async () => {
            result = await apiRef.current.verifyProjectApifox(projectId);
            if (result?.ok) toast.success(result.message, result.detail ? { description: result.detail } : undefined);
            else
              toast.error(
                result?.message ?? 'Apifox 连接测试失败',
                result?.detail ? { description: result.detail } : undefined,
              );
          },
          'Apifox 连接测试失败',
        );
        return result;
      },
      listProjectApifoxProjects: async (projectId) => {
        let result: { ok: boolean; message: string; projects: Array<{ id: string | number; name: string }> } | null =
          null;
        await run(
          `project-apifox-list:${projectId}`,
          async () => {
            result = await apiRef.current.listProjectApifoxProjects(projectId);
            if (result?.ok) toast.success(result.message);
            else toast.error(result?.message ?? '读取 Apifox 项目失败');
          },
          '读取 Apifox 项目失败',
        );
        return result;
      },
      pickReferenceFiles: async (projectId) => {
        let result: { ok: boolean; files: string[]; cancelled?: boolean } | null = null;
        await run(
          `project-ref-pick:${projectId}`,
          async () => {
            result = await apiRef.current.pickReferenceFiles(projectId);
          },
          '打开系统文件选择器失败',
        );
        return result;
      },
      pickMarkdownFile: async (projectId) => {
        let result: { ok: boolean; file: string | null; cancelled?: boolean } | null = null;
        await run(
          `project-md-pick:${projectId}`,
          async () => {
            result = await apiRef.current.pickMarkdownFile(projectId);
          },
          '打开系统文件选择器失败',
        );
        return result;
      },
      saveProjectSelfCheck: (projectId, prompt) =>
        run(
          `project-self-check:${projectId}`,
          async () => {
            await apiRef.current.updateProjectConfig(projectId, { selfCheckPrompt: prompt });
            toast.success(prompt === null ? '已恢复继承全局默认' : '项目级自检提示词已保存', {
              description:
                prompt === null
                  ? '已删除 .story-pilot/self-check.md'
                  : '写入 .story-pilot/self-check.md，仅对之后的新迭代生效。',
            });
          },
          '项目级自检提示词保存失败',
        ),
      openBinding: (projectId) => dispatch({ type: 'open-dialog', dialog: { kind: 'binding', projectId } }),
      saveBinding: (projectId, input) =>
        run(
          `binding:${projectId}`,
          async () => {
            await apiRef.current.saveBinding(projectId, input);
            dispatch({ type: 'close-dialog' });
            toast.success('飞书绑定已保存');
          },
          '保存飞书绑定失败',
        ),
      removeBinding: (projectId) =>
        run(
          `binding:${projectId}`,
          async () => {
            await apiRef.current.updateProjectConfig(projectId, { defaults: {} });
            await apiRef.current.saveBinding(projectId, {
              connectorId: '',
              projectKey: '',
              devNodeId: '',
              accountLabel: null,
            });
            toast.success('已解除飞书绑定');
          },
          '解除绑定失败',
        ),
      verifyBinding: (projectId) =>
        run(
          `verify-binding:${projectId}`,
          async () => {
            const result = await apiRef.current.verifyBinding(projectId);
            if (result.ok) toast.success(result.message, result.detail ? { description: result.detail } : undefined);
            else toast.error(result.message, result.detail ? { description: result.detail } : undefined);
          },
          '验证飞书绑定失败',
        ),
      loadMyStories: async (projectId) => {
        dispatch({ type: 'wizard-patch', patch: { storiesLoading: true, storiesError: null } });
        try {
          const stories = await apiRef.current.loadMyStories(projectId);
          dispatch({ type: 'wizard-patch', patch: { stories, storiesLoading: false, storiesError: null } });
        } catch (error) {
          dispatch({ type: 'wizard-patch', patch: { storiesLoading: false, storiesError: messageOf(error) } });
        }
      },
      listFeishuSpaces: async (projectId) => {
        try {
          return await apiRef.current.listFeishuSpaces(projectId);
        } catch (error) {
          const message = bindingLookupFailure(error, '读取飞书空间失败');
          toast.error('读取飞书空间失败', { description: message });
          return { ok: false, message, spaces: [] };
        }
      },
      listFeishuStories: async (projectId, projectKey) => {
        try {
          return await apiRef.current.listFeishuStories(projectId, projectKey);
        } catch (error) {
          const message = bindingLookupFailure(error, '读取参与迭代失败');
          toast.error('读取参与迭代失败', { description: message });
          return { ok: false, message, stories: [] };
        }
      },
      listFeishuWorkItemNodes: async (projectId, projectKey, workItemId) => {
        try {
          return await apiRef.current.listFeishuWorkItemNodes(projectId, projectKey, workItemId);
        } catch (error) {
          const message = bindingLookupFailure(error, '读取开发联调节点失败');
          toast.error('读取开发联调节点失败', { description: message });
          return { ok: false, message, nodes: [] };
        }
      },

      startWizard: (projectId) => {
        const project = stateRef.current.snapshot?.projects.find((p) => p.id === projectId);
        dispatch({
          type: 'wizard-init',
          wizard: {
            projectId,
            step: 1,
            workItemId: '',
            storyTitle: '',
            storyUrl: '',
            prdUrl: '',
            agent: project?.defaults.agent ?? 'codex',
            developmentBranch: project?.defaultBranch ?? 'main',
            targetBranch: project?.defaults.targetBranch ?? 'qa',
            apiSource: 'apifox',
            apiLocation: '',
            apiLink: '',
            apiMode: 'mock',
            mockPrefix: project?.defaults.apiMockPrefix ?? '/mock/',
            realPrefix: project?.defaults.apiRealPrefix ?? '/api/',
            referenceFiles: [...(project?.defaults.referenceFiles ?? [])],
            stories: [],
            storiesLoading: false,
            storiesError: null,
          },
        });
        navigate({ page: 'wizard', projectId, step: 1 });
      },
      patchWizard: (patch) => dispatch({ type: 'wizard-patch', patch }),
      goWizardStep: (step) => {
        const route = routeRef.current;
        if (route.page === 'wizard') navigate({ page: 'wizard', projectId: route.projectId, step });
        dispatch({ type: 'wizard-step', step });
      },
      cancelWizard: () => {
        const route = routeRef.current;
        dispatch({ type: 'wizard-clear' });
        if (route.page === 'wizard') navigate({ page: 'project', projectId: route.projectId });
        else navigate({ page: 'projects' });
      },
      createIteration: async () => {
        const wizard = stateRef.current.wizard;
        if (!wizard) return false;
        let ok = false;
        await run(
          'create-iteration',
          async () => {
            const input: CreateIterationInput = {
              projectId: wizard.projectId,
              workItemId: wizard.workItemId,
              title: wizard.storyTitle,
              url: wizard.storyUrl || undefined,
              prdUrl: wizard.prdUrl,
              developmentBranch: wizard.developmentBranch,
              apiSource: wizard.apiSource,
              apiLocation: wizard.apiLocation || null,
              apiLink: wizard.apiLink || null,
              apiMode: wizard.apiMode,
            };
            const iteration = await apiRef.current.createIteration(input);
            ok = true;
            dispatch({ type: 'wizard-clear' });
            navigate({ page: 'workbench', projectId: iteration.projectId, iterationId: iteration.id, node: 'clarify' });
            toast.success('迭代已启动', { description: '配置已写入不可变快照，正在进入需求澄清。' });
          },
          '启动迭代失败',
        );
        return ok;
      },

      startClarify,
      reworkClarify: (iterationId) =>
        run(
          `clarify:${iterationId}`,
          async () => {
            await apiRef.current.reworkClarify(iterationId);
            toast.success('已退回并重新拆解', { description: '只重拆被退回的任务；已通过任务保持锁定。' });
          },
          '重新拆解失败',
        ),
      retryStage: (iterationId, node) =>
        run(
          `retry:${node}:${iterationId}`,
          async () => {
            const iteration = await apiRef.current.retryStage(iterationId, node);
            withIteration(
              iteration,
              `已重新启动「${NODE_LABEL[node]}」；进度会显示在流程导航下方，完成后继续后续流程。`,
              `重试${NODE_LABEL[node]}`,
            );
          },
          `重试${NODE_LABEL[node]}失败`,
        ),
      updateTask: (iterationId, taskId, patch) =>
        run(
          `task:${taskId}`,
          async () => {
            const iteration = await apiRef.current.updateTask(iterationId, taskId, patch);
            const task = iteration.tasks.find((t) => t.taskId === taskId);
            toast.success(`已保存 ${taskId}`, {
              description: task ? `版本 v${task.version} · 已回到待审批` : undefined,
            });
          },
          '保存任务失败',
        ),
      approveTask: (iterationId, taskId) =>
        run(
          `task:${taskId}`,
          async () => {
            const iteration = await apiRef.current.approveTask(iterationId, taskId);
            const waiting = iteration.tasks.filter((t) => t.approval === 'pending').length;
            const stage = iteration.stages.clarify;
            if (stage?.status === 'passed') {
              toast.success('任务清单已全部通过', {
                description: '已冻结清单；页面设计与 API 实现同时启动（无设计任务时自动跳过）。',
              });
            } else {
              toast.success(`${taskId} 已通过并锁定`, {
                description: waiting > 0 ? `还有 ${waiting} 个任务待审批。` : undefined,
              });
            }
          },
          '审批任务失败',
        ),
      rejectTask: (iterationId, taskId, feedback) =>
        run(
          `task:${taskId}`,
          async () => {
            await apiRef.current.rejectTask(iterationId, taskId, feedback);
            toast.success(`${taskId} 已退回`, { description: '填写了修改意见；重新拆解时只会处理退回的任务。' });
          },
          '退回任务失败',
        ),
      unlockTask: (iterationId, taskId) =>
        run(
          `task:${taskId}`,
          async () => {
            await apiRef.current.unlockTask(iterationId, taskId);
            toast.success(`${taskId} 已解锁`, { description: '修改后需要重新审批；已通过的其他任务不受影响。' });
          },
          '解锁任务失败',
        ),
      approveAllTasks: (iterationId) =>
        run(
          `approve-all:${iterationId}`,
          async () => {
            const iteration = await apiRef.current.approveAllTasks(iterationId);
            const pending = iteration.tasks.filter((t) => t.approval !== 'approved').length;
            if (pending > 0) {
              toast.error(`还有 ${pending} 个任务未通过`, { description: '请先逐条处理待审批与已退回的任务。' });
            } else {
              toast.success('清单已全部通过并冻结', { description: '页面设计与 API 实现已同时启动。' });
            }
          },
          '批量通过失败',
        ),

      submitDesignFeedback: (iterationId, text) =>
        run(
          `design:${iterationId}`,
          async () => {
            await apiRef.current.submitDesignFeedback(iterationId, text);
            toast.success('已提交给 Agent 修改', {
              description: '复用同一阶段会话，Agent 会读取最新 Artideck 工程与你的说明。',
            });
          },
          '提交设计修改说明失败',
        ),
      approveDesign: (iterationId, taskId) =>
        run(
          `design:${iterationId}`,
          async () => {
            const iteration = await apiRef.current.approveDesign(iterationId, taskId);
            if (iteration.stages.design?.status === 'passed') {
              toast.success('页面设计已全部通过', { description: '设计产物已冻结并进入下游提示词。' });
            } else {
              toast.success(`${taskId} 的设计已通过`, { description: '其他设计任务仍可在 Artideck 中查看 / 标注。' });
            }
          },
          '审批设计失败',
        ),

      submitApiFeedback: (iterationId, text) =>
        run(
          `api:${iterationId}`,
          async () => {
            await apiRef.current.submitApiFeedback(iterationId, text);
            toast.success('已提交给 Agent 修改', { description: '在当前 API 阶段会话重新生成，不新建任务线。' });
          },
          '提交 API 修改说明失败',
        ),
      answerApiQuestions: (iterationId, answers) =>
        run(
          `api:${iterationId}`,
          async () => {
            await apiRef.current.answerApiQuestions(iterationId, answers);
            toast.success('已补充 API 问题答案', { description: 'Agent 会按你的回答重跑当前 API 阶段。' });
          },
          '提交 API 问题答案失败',
        ),

      syncFeishuTasks: (iterationId) =>
        run(
          `sync-feishu:${iterationId}`,
          async () => {
            const iteration = await apiRef.current.syncFeishuTasks(iterationId);
            const failed = iteration.tasks.filter((t) => t.execution?.feishuTaskStatus === 'failed').length;
            if (failed > 0)
              toast.error(`仍有 ${failed} 个飞书任务同步失败`, {
                description: '本地 implementation 不受影响，可稍后幂等重试。',
              });
            else toast.success('飞书开发联调任务已同步');
          },
          '同步飞书任务失败',
        ),
      startImplementation: (iterationId) =>
        run(
          `implement:${iterationId}`,
          async () => {
            await apiRef.current.startImplementation(iterationId);
            toast.success('已开始任务实现', { description: '每个任务使用独立 worktree、分支与会话。' });
          },
          '开始任务实现失败',
        ),
      retryTask: (iterationId, taskId) =>
        run(
          `task:${taskId}`,
          async () => {
            await apiRef.current.retryTask(iterationId, taskId);
            toast.success(`${taskId} 已重新启动`, { description: '复用原 worktree、分支与会话；不会新建任务线。' });
          },
          '重试任务失败',
        ),

      startAcceptance: (iterationId) =>
        run(
          `accept-start:${iterationId}`,
          async () => {
            const iteration = await apiRef.current.startAcceptance(iterationId);
            if (iteration.validationBranch) {
              toast.success('验证分支已就绪', { description: `git switch ${iteration.validationBranch}` });
            }
          },
          '创建验证分支失败',
        ),
      submitAcceptance: (iterationId, taskId, passed, feedback) =>
        run(
          `accept:${taskId}`,
          async () => {
            const iteration = await apiRef.current.submitAcceptance(iterationId, taskId, passed, feedback);
            const task = iteration.tasks.find((t) => t.taskId === taskId);
            if (passed) {
              if (iteration.stages.accept?.status === 'passed') {
                toast.success('验收已全部通过', {
                  description: '已进入「自检与合入」；自检不会自动开始，需要你配置后手动触发。',
                });
              } else {
                toast.success(`${taskId} 验证通过`);
              }
            } else {
              toast.success(`${taskId} 已退回返工`, {
                description: '反馈已保存；会在原 worktree 与原会话返工，完成后回到待验收。',
              });
            }
            void task;
          },
          '提交验收失败',
        ),

      saveTaskSelfCheck: (iterationId, taskId, prompt, andStart = false) =>
        run(
          `self-check:${taskId}`,
          async () => {
            await apiRef.current.saveTaskSelfCheck(iterationId, taskId, prompt);
            if (andStart) {
              await apiRef.current.startSelfCheck(iterationId, taskId);
              toast.success(`${taskId} 自检已开始`, {
                description: '任务级提示词已快照；不通过时由 Agent 在当前 worktree 自动修复并重检。',
              });
            } else {
              toast.success(`${taskId} 自检设置已保存`, {
                description: prompt === null ? '留空：继承项目 → 全局 → 内置模板。' : '仅影响该任务。',
              });
            }
          },
          '保存自检设置失败',
        ),
      startSelfCheck: (iterationId, taskId) =>
        run(
          `selfcheck:${taskId ?? 'all'}:${iterationId}`,
          async () => {
            const iteration = await apiRef.current.startSelfCheck(iterationId, taskId);
            if (taskId) {
              toast.success(`${taskId} 自检已开始`);
            } else {
              const running = iteration.tasks.filter((t) => t.selfCheck?.status === 'running').length;
              toast.success('批量自检已开始', { description: running > 0 ? `${running} 个任务正在自检。` : undefined });
            }
          },
          '开始自检失败',
        ),

      recoverySwitchPrefix: (iterationId) =>
        run(
          `recovery:${iterationId}`,
          async () => {
            await apiRef.current.recoverySwitchPrefix(iterationId);
            toast.success('接口前缀已切换', {
              description: '统一接口函数不再走 Mock；请查看修改文件与校验证据后审批。',
            });
          },
          '切换真实前缀失败',
        ),
      openRecoveryConfig: (iterationId) =>
        dispatch({ type: 'open-dialog', dialog: { kind: 'recovery-config', iterationId } }),
      recoveryConfigureDocs: (iterationId, input) =>
        run(
          `recovery:${iterationId}`,
          async () => {
            await apiRef.current.recoveryConfigureDocs(iterationId, input);
            dispatch({ type: 'close-dialog' });
            toast.success('已重跑 API 实现并更新项目代码', {
              description: '已同步类型、统一函数与调用点；请查看修改文件与校验证据后审批。',
            });
          },
          '按 API 文档重跑失败',
        ),
      approveRecovery: (iterationId) =>
        run(
          `recovery:${iterationId}`,
          async () => {
            await apiRef.current.approveRecovery(iterationId);
            toast.success('Mock 回收已通过', { description: '进入「完成提测」。' });
          },
          '审批 Mock 回收失败',
        ),
      skipRecovery: (iterationId) =>
        run(
          `recovery:${iterationId}`,
          async () => {
            await apiRef.current.skipRecovery(iterationId);
            toast.success('已跳过 Mock 回收', { description: '跳过状态已写入日志与 MR 描述。' });
          },
          '跳过 Mock 回收失败',
        ),

      createMr: (iterationId) =>
        run(
          `submit:${iterationId}`,
          async () => {
            const iteration = await apiRef.current.createMr(iterationId);
            const mr = iteration.submit?.mr;
            if (mr) {
              toast.success(`${mr.platform === 'yunxiao' ? 'MR' : 'PR'} 已创建`, { description: `${mr.url}` });
            }
          },
          '创建 MR / PR 失败',
        ),
      requestCancelIteration: (iterationId) => {
        const iteration = stateRef.current.snapshot?.iterations.find((i) => i.id === iterationId);
        dispatch({
          type: 'open-dialog',
          dialog: {
            kind: 'confirm',
            title: '取消这个迭代？',
            description: `停止后续调度并保留已有产物、分支与日志（${iteration?.title ?? iterationId}）；不会自动删除 worktree、飞书任务或远端分支。`,
            confirmLabel: '取消迭代',
            tone: 'danger',
            action: { type: 'cancelIteration', iterationId },
          },
        });
      },

      saveSettings: (patch) =>
        run(
          'settings',
          async () => {
            await apiRef.current.setSettings(patch);
            toast.success('设置已保存');
          },
          '设置保存失败',
        ),
      toggleNotifications: (on) =>
        run(
          'settings:notifications',
          async () => {
            await apiRef.current.setSettings({ notificationsEnabled: on });
            toast.success(on ? '阶段强提醒已开启' : '阶段强提醒已关闭', {
              description: on
                ? '所有项目、所有需求、每个阶段都会提醒。'
                : '不再弹出桌面通知；应用内待办与节点状态仍保留。',
            });
          },
          '提醒开关保存失败',
        ),
      openCredentialDialog: (kind) =>
        dispatch({ type: 'open-dialog', dialog: { kind: 'credential', connectorKind: kind } }),
      openAgentConfigDialog: () => dispatch({ type: 'open-dialog', dialog: { kind: 'agent-config' } }),
      saveCredential: (kind, input) =>
        run(
          `credential:${kind}`,
          async () => {
            await apiRef.current.saveCredential(kind, input);
            dispatch({ type: 'close-dialog' });
            toast.success('凭证已保存', {
              description: '敏感值不会回显，也不会写进插件配置；宿主已自动测试连接，可随时点「测试」复验。',
            });
          },
          '凭证保存失败',
        ),
      clearCredential: (kind) =>
        run(
          `credential:${kind}`,
          async () => {
            await apiRef.current.clearCredential(kind);
            toast.success('凭证已清除');
          },
          '清除凭证失败',
        ),
      verifyConnector: (kind, projectId) =>
        run(
          `verify:${kind}`,
          async () => {
            const result = await apiRef.current.verifyConnector(kind, projectId);
            if (result.ok) toast.success(result.message, result.detail ? { description: result.detail } : undefined);
            else toast.error(result.message, result.detail ? { description: result.detail } : undefined);
          },
          '测试连接失败',
        ),
      importGlobalFeishu: (kind = 'feishuProject') =>
        run(
          'verify:import-feishu',
          async () => {
            const result = await apiRef.current.importGlobalFeishu(kind);
            if (result.ok) toast.success(result.message);
            else toast.error(result.message);
          },
          kind === 'feishuDoc' ? '导入全局飞书应用凭证失败' : '导入全局 Token 失败',
        ),
      sendTestNotification: () =>
        run(
          'notify:test',
          async () => {
            const result = await apiRef.current.sendTestNotification();
            if (result.ok) toast.success(result.message);
            else toast.error(result.message);
          },
          '发送测试通知失败',
        ),

      previewSkillUpload: (fileName, content) =>
        run(
          'skill-upload',
          async () => {
            dispatch({
              type: 'open-dialog',
              dialog: { kind: 'skill-upload', fileName, content, preview: null, loading: true, error: null },
            });
            try {
              const preview = await apiRef.current.previewSkillUpload({ fileName, content });
              dispatch({
                type: 'open-dialog',
                dialog: { kind: 'skill-upload', fileName, content, preview, loading: false, error: null },
              });
            } catch (error) {
              dispatch({
                type: 'open-dialog',
                dialog: {
                  kind: 'skill-upload',
                  fileName,
                  content,
                  preview: null,
                  loading: false,
                  error: messageOf(error),
                },
              });
            }
          },
          '解析技能包失败',
        ),
      confirmSkillUpload: () =>
        run(
          'skill-upload',
          async () => {
            const dialog = stateRef.current.dialog;
            if (!dialog || dialog.kind !== 'skill-upload' || !dialog.preview) return;
            if (!dialog.preview.valid) {
              toast.error('技能包校验未通过', { description: dialog.preview.errors.join('；') });
              return;
            }
            await apiRef.current.confirmSkillUpload(dialog.preview.previewId);
            dispatch({ type: 'close-dialog' });
            toast.success('内置技能已覆盖', {
              description: `${dialog.preview.skillName} v${dialog.preview.version} · 新版本将在下一迭代生效，运行中迭代保持启动快照。`,
            });
          },
          '覆盖内置技能失败',
        ),
      requestRestoreSkillDefault: (skillId) => {
        const skill = stateRef.current.snapshot?.settings.skills.find((s) => s.skillId === skillId);
        dispatch({
          type: 'open-dialog',
          dialog: {
            kind: 'confirm',
            title: '恢复内置默认？',
            description: `将 ${skill?.name ?? skillId} 恢复为内置版本 v${skill?.builtinVersion ?? '?'}；已上传的覆盖版本仍保留，之后可以回退或再次上传。`,
            confirmLabel: '恢复内置默认',
            action: { type: 'restoreSkillDefault', skillId },
          },
        });
      },
      requestRollbackSkill: (skillId) => {
        const skill = stateRef.current.snapshot?.settings.skills.find((s) => s.skillId === skillId);
        dispatch({
          type: 'open-dialog',
          dialog: {
            kind: 'confirm',
            title: '回退到上一覆盖版本？',
            description: `将 ${skill?.name ?? skillId} 回退到上一覆盖版本${skill?.previousVersion ? ` v${skill.previousVersion}` : ''}。`,
            confirmLabel: '回退上一版本',
            action: { type: 'rollbackSkill', skillId },
          },
        });
      },
      openSkillContent: (skillId, version) =>
        run(
          `skill-content:${skillId}`,
          async () => {
            await apiRef.current.readSkill(skillId, version);
            dispatch({
              type: 'open-dialog',
              dialog: { kind: 'skill-content', skillId, ...(version ? { version } : {}) },
            });
          },
          '读取技能内容失败',
        ),
      openSkillEdit: (skillId) => dispatch({ type: 'open-dialog', dialog: { kind: 'skill-edit', skillId } }),
      saveSkillEdit: (skillId, files) =>
        run(
          `skill-edit:${skillId}`,
          async () => {
            await apiRef.current.editSkill(skillId, { files });
            dispatch({ type: 'close-dialog' });
            toast.success('技能内容已保存', {
              description: '已生成新的覆盖版本；之后的新迭代使用，运行中的迭代保持启动快照。',
            });
          },
          '保存技能内容失败',
        ),

      openLog: (iterationId, title, relPath) =>
        run(
          `log:${iterationId}`,
          async () => {
            dispatch({
              type: 'open-dialog',
              dialog: { kind: 'log', iterationId, title, ...(relPath ? { relPath } : {}) },
            });
          },
          '读取运行日志失败',
        ),
      markNotificationRead: async (id) => {
        try {
          await apiRef.current.markNotificationRead(id);
        } catch {
          /* marking read is best-effort */
        }
      },
      markAllNotificationsRead: async () => {
        await run(
          'notifications:read-all',
          async () => {
            await apiRef.current.markAllNotificationsRead();
            toast.success('全部提醒已标为已读');
          },
          '标记已读失败',
        );
      },
      clickNotification: async (record) => {
        await actions.markNotificationRead(record.id);
        navigate({
          page: 'workbench',
          projectId: record.projectId,
          iterationId: record.iterationId,
          node: record.stage,
        });
      },
      dismissReminder: (id) => {
        dispatch({ type: 'reminder-dismiss', id });
        void apiRef.current.markNotificationRead(id).catch(() => undefined);
      },
      reminderAction: async () => {
        const reminder = stateRef.current.activeReminder;
        if (!reminder) return;
        await apiRef.current.markNotificationRead(reminder.id).catch(() => undefined);
        dispatch({ type: 'reminder-dismiss', id: reminder.id });
        navigate({
          page: 'workbench',
          projectId: reminder.projectId,
          iterationId: reminder.iterationId,
          node: reminder.stage,
        });
      },
      confirmDialogAction: async () => {
        const dialog = stateRef.current.dialog;
        if (!dialog || dialog.kind !== 'confirm') return;
        const action = dialog.action;
        await run(
          `confirm:${action.type}`,
          async () => {
            switch (action.type) {
              case 'removeProject':
                await apiRef.current.removeProject(action.projectId);
                dispatch({ type: 'close-dialog' });
                toast.success('项目已从插件侧移除');
                navigate({ page: 'projects' });
                break;
              case 'cancelIteration':
                await apiRef.current.cancelIteration(action.iterationId);
                dispatch({ type: 'close-dialog' });
                toast.success('迭代已取消', { description: '已保留产物、分支与日志。' });
                break;
              case 'removeBinding':
                break;
              case 'restoreSkillDefault':
                await apiRef.current.restoreSkillDefault(action.skillId);
                dispatch({ type: 'close-dialog' });
                toast.success('已恢复内置默认版本', { description: '新版本将在下一迭代生效。' });
                break;
              case 'rollbackSkill':
                await apiRef.current.rollbackSkill(action.skillId);
                dispatch({ type: 'close-dialog' });
                toast.success('已回退到上一覆盖版本', { description: '新版本将在下一迭代生效。' });
                break;
              default:
                break;
            }
          },
          '操作没有完成',
        );
      },
      refreshSnapshot,
    };
  }, [navigate, run, refreshSnapshot, syncHash]);

  // Keep the API object in sync when tests swap it between renders.
  useEffect(() => {
    apiRef.current = api;
  }, [api]);

  // Re-entering the wizard route without local wizard state rebuilds the draft from project defaults.
  useEffect(() => {
    if (state.route.page !== 'wizard') return;
    const route = state.route;
    const projectId = route.projectId;
    if (state.wizard && state.wizard.projectId === projectId) return;
    const project = state.snapshot?.projects.find((p) => p.id === projectId);
    if (!project) return;
    dispatch({
      type: 'wizard-init',
      wizard: {
        projectId: project.id,
        step: route.step ?? 1,
        workItemId: '',
        storyTitle: '',
        storyUrl: '',
        prdUrl: '',
        agent: project.defaults.agent,
        developmentBranch: project.defaultBranch,
        targetBranch: project.defaults.targetBranch,
        apiSource: 'apifox',
        apiLocation: '',
        apiLink: '',
        apiMode: 'mock',
        mockPrefix: project.defaults.apiMockPrefix,
        realPrefix: project.defaults.apiRealPrefix,
        referenceFiles: [...project.defaults.referenceFiles],
        stories: [],
        storiesLoading: false,
        storiesError: null,
      },
    });
  }, [state.route, state.wizard, state.snapshot]);

  return { state, dispatch, api, actions };
}

export type AppController = ReturnType<typeof useAppController>;

export { currentIteration, currentProject, currentTask, hasBranchConflict, NODE_LABEL };
export type { AppState, ConfirmAction, DialogState, DrawerMode, DrawerState, WizardState };
