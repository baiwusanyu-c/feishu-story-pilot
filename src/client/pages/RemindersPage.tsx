import { Bell, Info, Send } from 'lucide-react';
import { ActionButton } from '../components/ActionButton';
import { Chip } from '../components/Chip';
import { Crumb, PageHeader } from '../components/PageHeader';
import { EmptyState } from '../components/EmptyState';
import { Switch } from '../components/liquid-glass/controls/Switch';
import { useApp } from '../state/AppContext';
import { relativeTime } from '../lib/format';

export function RemindersPage() {
  const { state, actions } = useApp();
  const snapshot = state.snapshot;
  if (!snapshot) return null;
  const settings = snapshot.settings;
  const notifications = snapshot.notifications;
  const unread = notifications.filter((record) => !record.read).length;
  const sending = Boolean(state.busy['notify:test']);
  const toggling = Boolean(state.busy['settings:notifications']);

  return (
    <>
      <Crumb items={[{ label: '提醒中心' }]} onHome={() => actions.goProjects()} />
      <PageHeader
        tagline="STRONG REMINDER"
        title="阶段强提醒"
        subtitle="阶段完成、等待人工、阻塞或提测时，在桌面左下角弹出系统级通知窗，并写入通知中心。"
        actions={
          <>
            <Chip tone={settings.notificationsEnabled ? 'green' : 'neutral'}>
              <Bell size={11} aria-hidden /> {settings.notificationsEnabled ? '强提醒已开启' : '强提醒已关闭'}
            </Chip>
            <ActionButton
              tone="clear"
              size="md"
              loading={sending}
              icon={<Send size={13} aria-hidden />}
              onClick={() => void actions.sendTestNotification()}
              data-testid="send-test-notification"
            >
              发送测试通知
            </ActionButton>
          </>
        }
      />

      <div className="split-3">
        <section className="panel">
          <div className="panel-body">
            <div className="caption">触发策略</div>
            <div className="strong mt6" style={{ fontSize: 17 }}>
              每轮次 1 次
            </div>
            <div className="task-desc">同阶段同 round 不重复弹；任务级完成不单独强提醒。</div>
          </div>
        </section>
        <section className="panel">
          <div className="panel-body">
            <div className="caption">交互</div>
            <div className="strong mt6" style={{ fontSize: 17 }}>
              点击直达节点
            </div>
            <div className="task-desc">激活应用 → 打开对应迭代 → 选中对应流程节点。</div>
          </div>
        </section>
        <section className="panel">
          <div className="panel-body">
            <div className="caption">桌面位置</div>
            <div className="strong mt6" style={{ fontSize: 17 }}>
              左下角 · 不抢焦点
            </div>
            <div className="task-desc">按到达顺序向上堆叠；尊重系统免打扰。</div>
          </div>
        </section>
      </div>

      <div className="workbench-grid mt16" style={{ gridTemplateColumns: 'minmax(0,1fr) 360px' }}>
        <section className="panel" data-testid="notification-center">
          <div className="panel-head">
            <div>
              <div className="panel-title">
                <Bell size={15} aria-hidden /> 应用内提醒中心
              </div>
              <div className="panel-sub">关闭桌面弹窗但未处理时，这里与流程节点仍保留待办。</div>
            </div>
            <button
              type="button"
              className="quiet-link fsp-plain-btn"
              onClick={() => void actions.markAllNotificationsRead()}
              disabled={unread === 0}
              data-testid="mark-all-read"
            >
              全部标为已读 →
            </button>
          </div>
          <div className="panel-body" style={{ paddingTop: 2 }}>
            {notifications.length === 0 ? (
              <EmptyState
                icon={<Bell size={20} aria-hidden />}
                title="还没有提醒记录"
                description="阶段到达完成 / 等待人工 / 阻塞 / 提测节点时会在这里留下记录，并触发一次桌面强提醒。"
              />
            ) : (
              notifications.map((record) => (
                <button
                  key={record.id}
                  type="button"
                  className="nc-row nc-btn fsp-plain-btn"
                  data-testid={`notification-${record.id}`}
                  data-unread={!record.read}
                  onClick={() => void actions.clickNotification(record)}
                >
                  <span
                    className={`nc-dot${record.kind === 'blocked' || record.kind === 'failed' ? ' warn' : ''}`}
                    aria-hidden
                  />
                  <div className="grow">
                    <div className="row wrap">
                      <b>{record.title}</b>
                      <Chip tone={record.read ? 'neutral' : 'brand'}>{record.read ? '已读' : '未读'}</Chip>
                    </div>
                    <div className="task-desc">
                      {record.projectTitle} · #{record.workItemId} {record.storyTitle}
                      {record.body ? ` · ${record.body}` : ''}
                    </div>
                  </div>
                  <span className="caption">{relativeTime(record.createdAt)}</span>
                </button>
              ))
            )}
          </div>
        </section>
        <div className="stack gap14">
          <section className="panel">
            <div className="panel-head no-border">
              <div>
                <div className="panel-title">
                  <Bell size={15} aria-hidden /> 阶段强提醒
                </div>
              </div>
              <Switch
                label=""
                size="md"
                color="#42b883"
                checked={settings.notificationsEnabled}
                disabled={toggling}
                onChange={(next) => void actions.toggleNotifications(next)}
              />
            </div>
            <div className="panel-body" style={{ paddingTop: 2 }}>
              <div className="strong">所有项目、所有需求、每个阶段</div>
              <div className="caption mt6">
                开启后，阶段完成、等待人工、阻塞与提测结果都会触发强提醒；不再提供细粒度开关。
              </div>
            </div>
          </section>
          <div className="banner warn">
            <div className="icon-tile warn">
              <Info size={14} aria-hidden />
            </div>
            <div>
              <b>运行条件</b>
              <br />
              宿主需后台常驻或最小化到托盘；完全退出后不承诺继续弹窗。首次启用时向系统申请通知权限；若拒绝，可在系统设置中恢复。
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
