import type { ReactNode } from 'react';
import { RefreshCw, TriangleAlert, Sparkles, X } from 'lucide-react';
import { AppearanceProvider, useDocumentTheme, type AppearanceState } from './appearance';
import { ActionButton } from './components/ActionButton';
import { EmptyState, SkeletonPage } from './components/EmptyState';
import { DialogHost } from './components/Dialogs';
import { TaskDrawer } from './components/TaskDrawer';
import { GlassToaster } from './components/liquid-glass/glass-toast';
import { toast as appToaster } from './toast';
import { AppProvider, useApp } from './state/AppContext';
import { useAppController, type UseAppControllerOptions } from './state/useAppController';
import { ProjectsPage } from './pages/ProjectsPage';
import { ProjectDetailPage } from './pages/ProjectDetailPage';
import { WizardPage } from './pages/WizardPage';
import { WorkbenchPage } from './pages/WorkbenchPage';
import { SettingsPage } from './pages/SettingsPage';
import { RemindersPage } from './pages/RemindersPage';
import type { StoryPilotApi } from './types';
import type { AppRoute } from './lib/route';
import type { DialogState, DrawerState, WizardState } from './state/appReducer';
import type { PickDirectory } from './directory-picker';
import { relativeTime } from './lib/format';

export interface StoryPilotAppProps {
  api: StoryPilotApi;
  initialSnapshot?: UseAppControllerOptions['initialSnapshot'];
  initialRoute?: AppRoute;
  initialDialog?: DialogState | null;
  initialDrawer?: DrawerState;
  initialWizard?: WizardState | null;
  pickDirectory?: PickDirectory;
  syncHash?: boolean;
  appearance?: AppearanceState;
}

function ReminderToast() {
  const { state, actions } = useApp();
  const reminder = state.activeReminder;
  if (!reminder) return null;
  return (
    <aside className="strong-toast" role="alert" data-testid="strong-toast" aria-live="assertive">
      <div className="toast-head">
        <div className="toast-logo">
          <Sparkles size={14} aria-hidden />
        </div>
        <div className="toast-app">需求领航员</div>
        <span className="toast-time">{relativeTime(reminder.at)}</span>
        <button
          type="button"
          className="btn ghost btn-xs right"
          aria-label="关闭提醒"
          onClick={() => actions.dismissReminder(reminder.id)}
        >
          <X size={13} aria-hidden />
        </button>
      </div>
      <div className="toast-title">{reminder.title}</div>
      <div className="toast-body">
        {reminder.body}
        <br />
        点击回到对应流程节点。
      </div>
      <div className="toast-actions fsp-action-row">
        <ActionButton
          tone="clear"
          size="sm"
          onClick={() => actions.dismissReminder(reminder.id)}
          data-testid="reminder-later"
        >
          稍后处理
        </ActionButton>
        <ActionButton
          tone="primary"
          size="sm"
          onClick={() => void actions.reminderAction()}
          data-testid="reminder-action"
        >
          {reminder.actionLabel || '查看'}
        </ActionButton>
      </div>
    </aside>
  );
}

function AppShell({ pickDirectory }: { pickDirectory?: PickDirectory }) {
  const { state } = useApp();
  if (!state.snapshot) {
    if (state.streamError) {
      return (
        <div className="fsp-root">
          <div className="fsp-scroll">
            <main className="main">
              <div className="content">
                <EmptyState
                  icon={<TriangleAlert size={19} aria-hidden />}
                  title="无法读取需求领航员的数据"
                  description={`Host 侧暂时没有响应：${state.streamError}。请确认 DSH 仍在运行，然后重试；已有日志不受影响。`}
                  action={
                    <ActionButton
                      tone="primary"
                      size="md"
                      icon={<RefreshCw size={14} />}
                      onClick={() => {
                        if (typeof window !== 'undefined') window.location.reload();
                      }}
                    >
                      重新连接
                    </ActionButton>
                  }
                />
              </div>
            </main>
          </div>
        </div>
      );
    }
    return <SkeletonPage title="需求领航员" />;
  }

  const route = state.route;
  let page: ReactNode;
  if (route.page === 'projects') page = <ProjectsPage />;
  else if (route.page === 'settings') page = <SettingsPage />;
  else if (route.page === 'reminders') page = <RemindersPage />;
  else if (route.page === 'wizard') page = <WizardPage />;
  else if (route.page === 'project') page = <ProjectDetailPage projectId={route.projectId} />;
  else page = <WorkbenchPage projectId={route.projectId} iterationId={route.iterationId} />;

  const drawerOpen = state.drawer !== null || state.dialog !== null;

  return (
    <div
      className="fsp-root"
      data-testid="story-pilot-app"
      data-route-page={route.page}
      data-route-node={route.page === 'workbench' ? (route.node ?? '') : undefined}
    >
      <div
        id="fsp-scroll"
        className="fsp-scroll"
        inert={drawerOpen ? true : undefined}
        aria-hidden={drawerOpen ? true : undefined}
      >
        <main className="main">
          <div className="content">
            {state.streamError ? (
              <div className="fsp-error-banner" role="alert">
                <TriangleAlert size={15} aria-hidden />
                <div className="fsp-banner-text">
                  <strong>实时数据连接中断</strong>
                  <span>{state.streamError} · 当前展示的是最近一次快照，界面仍可继续操作。</span>{' '}
                  <button
                    type="button"
                    className="link fsp-plain-btn"
                    onClick={() => {
                      if (typeof window !== 'undefined') window.location.reload();
                    }}
                  >
                    重新连接 →
                  </button>
                </div>
              </div>
            ) : null}
            {page}
            <div className="sr-only" aria-live="polite" data-testid="route-announcer">
              {route.page === 'projects'
                ? '本地项目'
                : route.page === 'settings'
                  ? '设置'
                  : route.page === 'reminders'
                    ? '提醒中心'
                    : route.page === 'wizard'
                      ? '新建迭代'
                      : route.page === 'project'
                        ? '项目详情'
                        : '迭代工作台'}
            </div>
          </div>
        </main>
      </div>
      <ReminderToast />
      <TaskDrawer />
      <DialogHost pickDirectory={pickDirectory} />
      <GlassToaster toaster={appToaster} title="通知" offset={72} />
      <div className="sr-only" aria-live="polite" data-testid="announcer" />
      <span className="sr-only" data-testid="app-busy-count">
        {Object.keys(state.busy).length}
      </span>
      <span className="sr-only" data-testid="app-project-count">
        {state.snapshot.projects.length}
      </span>
    </div>
  );
}

export function StoryPilotApp({
  api,
  initialSnapshot,
  initialRoute,
  initialDialog,
  initialDrawer,
  initialWizard,
  pickDirectory,
  syncHash = true,
  appearance,
}: StoryPilotAppProps) {
  useDocumentTheme(appearance);
  return (
    <AppearanceProvider value={appearance ?? null}>
      <StoryPilotAppInner
        api={api}
        initialSnapshot={initialSnapshot}
        initialRoute={initialRoute}
        initialDialog={initialDialog}
        initialDrawer={initialDrawer}
        initialWizard={initialWizard}
        pickDirectory={pickDirectory}
        syncHash={syncHash}
      />
    </AppearanceProvider>
  );
}

function StoryPilotAppInner({
  api,
  initialSnapshot,
  initialRoute,
  initialDialog,
  initialDrawer,
  initialWizard,
  pickDirectory,
  syncHash = true,
}: Omit<StoryPilotAppProps, 'appearance'>) {
  const controller = useAppController(api, {
    initialSnapshot,
    initialRoute,
    initialDialog,
    initialDrawer,
    initialWizard,
    syncHash,
  });
  return (
    <AppProvider controller={controller}>
      <AppShell pickDirectory={pickDirectory} />
    </AppProvider>
  );
}

export default StoryPilotApp;
