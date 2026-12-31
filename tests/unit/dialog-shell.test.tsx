import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { StoryPilotApp } from '@/App';
import { DialogFooter, Drawer, Modal } from '@/components/Drawer';
import { createFixedDemoSnapshot } from '@/lib/fixtures';
import { MockStoryPilotApi } from '@/lib/mockApi';

describe('dialog shell structure', () => {
  it('renders a drawer with fixed header, scroll body and a dedicated footer slot', () => {
    const { container } = render(
      <Drawer title="抽屉标题" onClose={vi.fn()} testId="shell-drawer">
        <div>抽屉内容</div>
      </Drawer>,
    );
    const drawer = screen.getByTestId('shell-drawer');
    expect(drawer.querySelector('.drawer-head')).not.toBeNull();
    expect(drawer.querySelector('.drawer-body')).not.toBeNull();
    expect(drawer.querySelector('.drawer-foot')).not.toBeNull();
    expect(within(drawer).getByText('抽屉内容').closest('.drawer-body')).not.toBeNull();
    expect(container.querySelector('.drawer-foot .drawer-body')).toBeNull();
  });

  it('uses the same icon-only close button in drawers as modals', () => {
    render(
      <>
        <Drawer title="抽屉" onClose={vi.fn()} testId="close-drawer">
          内容
        </Drawer>
        <Modal title="弹窗" onClose={vi.fn()} testId="close-modal">
          内容
        </Modal>
      </>,
    );
    const drawer = screen.getByTestId('close-drawer');
    const modal = screen.getByTestId('close-modal');
    const drawerClose = within(drawer).getByRole('button', { name: '关闭' });
    const modalClose = within(modal).getByRole('button', { name: '关闭' });
    expect(drawerClose.textContent?.trim()).toBe('');
    expect(modalClose.textContent?.trim()).toBe('');
    expect(drawerClose.querySelector('svg')).not.toBeNull();
    expect(modalClose.querySelector('svg')).not.toBeNull();
    expect(drawerClose.className).toContain('fsp-dialog-close');
    expect(modalClose.className).toContain('fsp-dialog-close');
  });

  it('keeps header, body and footer in a modal even without footer actions', () => {
    render(
      <Modal title="极简弹窗" onClose={vi.fn()} testId="shell-modal">
        内容
      </Modal>,
    );
    const modal = screen.getByTestId('shell-modal');
    expect(modal.querySelector('.modal-head')).not.toBeNull();
    expect(modal.querySelector('.modal-body')).not.toBeNull();
    expect(modal.querySelector('.modal-foot')).not.toBeNull();
  });

  it('portals drawer footer actions into the fixed footer instead of the scroll body', () => {
    render(
      <Drawer title="抽屉" onClose={vi.fn()} testId="portal-drawer">
        <div>滚动内容</div>
        <DialogFooter>
          <button type="button">底部动作</button>
        </DialogFooter>
      </Drawer>,
    );
    const drawer = screen.getByTestId('portal-drawer');
    const foot = drawer.querySelector('.drawer-foot') as HTMLElement;
    const body = drawer.querySelector('.drawer-body') as HTMLElement;
    expect(within(foot).getByRole('button', { name: '底部动作' })).toBeInTheDocument();
    expect(within(body).queryByRole('button', { name: '底部动作' })).toBeNull();
  });

  it('portals modal footer actions into the fixed footer', () => {
    render(
      <Modal title="弹窗" onClose={vi.fn()} testId="portal-modal">
        <div>滚动内容</div>
        <DialogFooter>
          <button type="button">弹窗底部动作</button>
        </DialogFooter>
      </Modal>,
    );
    const modal = screen.getByTestId('portal-modal');
    const foot = modal.querySelector('.modal-foot') as HTMLElement;
    const body = modal.querySelector('.modal-body') as HTMLElement;
    expect(within(foot).getByRole('button', { name: '弹窗底部动作' })).toBeInTheDocument();
    expect(within(body).queryByRole('button', { name: '弹窗底部动作' })).toBeNull();
  });

  it('keeps project settings actions in the drawer footer', async () => {
    const user = userEvent.setup();
    const snapshot = createFixedDemoSnapshot('clarify');
    const api = new MockStoryPilotApi(snapshot);
    render(
      <StoryPilotApp
        api={api}
        initialSnapshot={snapshot}
        initialRoute={{ page: 'project', projectId: 'p-panda' }}
        syncHash={false}
      />,
    );
    await user.click(screen.getByTestId('open-project-settings'));
    const drawer = screen.getByTestId('project-settings-drawer');
    const foot = drawer.querySelector('.drawer-foot') as HTMLElement;
    expect(within(foot).getByTestId('save-project-settings')).toBeInTheDocument();
    expect(drawer.querySelector('.drawer-body [data-testid="save-project-settings"]')).toBeNull();
    const buttons = within(foot).getAllByRole('button');
    expect(buttons.map((button) => button.textContent?.trim())).toEqual(['取消', '保存项目设置']);
    expect(buttons[0]?.className).toContain('fsp-gbtn-clear');
    expect(buttons.at(-1)?.className).toContain('fsp-gbtn-primary');
    expect(foot.querySelector('.quiet-link')).toBeNull();
  });

  it('keeps task drawer actions in the footer', () => {
    const snapshot = createFixedDemoSnapshot('clarify');
    const api = new MockStoryPilotApi(snapshot);
    render(
      <StoryPilotApp
        api={api}
        initialSnapshot={snapshot}
        initialRoute={{
          page: 'workbench',
          projectId: 'p-panda',
          iterationId: 'it-712374811',
          node: 'clarify',
        }}
        initialDrawer={{ kind: 'task', taskId: 'T-01', mode: 'detail' }}
        syncHash={false}
      />,
    );
    const drawer = screen.getByTestId('task-drawer');
    const foot = drawer.querySelector('.drawer-foot') as HTMLElement;
    expect(within(foot).getByTestId('drawer-unlock-task')).toBeInTheDocument();
    expect(drawer.querySelector('.drawer-body [data-testid="drawer-unlock-task"]')).toBeNull();
  });

  it('puts the primary confirm last and renders its neighbour as a glass button', () => {
    const snapshot = createFixedDemoSnapshot('clarify');
    const api = new MockStoryPilotApi(snapshot);
    render(
      <StoryPilotApp
        api={api}
        initialSnapshot={snapshot}
        initialRoute={{
          page: 'workbench',
          projectId: 'p-panda',
          iterationId: 'it-712374811',
          node: 'clarify',
        }}
        initialDrawer={{ kind: 'task', taskId: 'T-02', mode: 'approve' }}
        syncHash={false}
      />,
    );
    const foot = screen.getByTestId('task-drawer').querySelector('.drawer-foot') as HTMLElement;
    const buttons = within(foot).getAllByRole('button');
    expect(buttons.map((button) => button.textContent?.trim())).toEqual(['查看任务详情', '提交审批']);
    expect(buttons[0]?.className).toContain('fsp-gbtn-clear');
    expect(buttons.at(-1)?.className).toContain('fsp-gbtn-primary');
    expect(foot.querySelector('.quiet-link')).toBeNull();
  });
});
