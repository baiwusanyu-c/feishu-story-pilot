import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ActionButton, TextButton, actionMaterial } from '@/components/ActionButton';
import AppInput from '@/components/AppInput';
import { Chip } from '@/components/Chip';
import { Drawer, Modal } from '@/components/Drawer';
import { EmptyState, SkeletonPage } from '@/components/EmptyState';
import { FlowBoard } from '@/components/FlowBoard';
import { FormField, Input, RadioRow, Select, Textarea, Toggle } from '@/components/Form';
import { Crumb, PageHeader } from '@/components/PageHeader';
import { SimpleSummary } from '@/components/SimpleSummary';
import { TaskRow } from '@/components/TaskRow';
import { deriveFlow } from '@/lib/flow';
import { createFixedDemoSnapshot } from '@/lib/fixtures';
import type { FlowNodeView } from '@/lib/flow';
import type { FlowNodeKey } from '@/types';

function FormHarness() {
  const [text, setText] = useState('');
  const [choice, setChoice] = useState<string | null>(null);
  const [on, setOn] = useState(false);
  return (
    <div>
      <FormField label="字段名" hint="字段提示">
        <Input
          aria-label="文本输入"
          className="custom-input"
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
      </FormField>
      <FormField label="下拉">
        <Select aria-label="选择" className="custom-select" defaultValue="b">
          <option value="a">A</option>
          <option value="b">B</option>
        </Select>
      </FormField>
      <Textarea
        aria-label="多行"
        className="custom-area"
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
      <RadioRow
        name="choice"
        ariaLabel="我的选择"
        value={choice}
        onChange={(next) => setChoice(next)}
        options={[
          { value: 'x', label: '选项 X', tone: 'danger' },
          { value: 'y', label: '选项 Y', tone: 'success' },
        ]}
      />
      <Toggle checked={on} onChange={setOn} label="开关" />
      <output data-testid="state">{`${text}|${choice ?? 'none'}|${on ? 'on' : 'off'}`}</output>
    </div>
  );
}

describe('FlowBoard', () => {
  const snapshot = createFixedDemoSnapshot('clarify');
  const iteration = snapshot.iterations[0]!;

  it('renders every flow node with visual state and reports clicks', async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(<FlowBoard flow={deriveFlow(iteration)} active="clarify" onSelect={onSelect} />);

    expect(screen.getByTestId('flow-board')).toBeInTheDocument();
    const clarify = document.querySelector('[data-node="clarify"]') as HTMLElement;
    expect(clarify).toHaveAttribute('aria-current', 'step');
    expect(clarify).toHaveAttribute('data-visual', 'waiting');
    expect(clarify).toHaveAccessibleName('需求澄清：2 项待审批');
    expect(clarify.textContent).toBe('需求澄清');
    expect(clarify.querySelector('.fn-dot')).not.toBeNull();

    const design = document.querySelector('[data-node="design"]') as HTMLElement;
    expect(design).not.toHaveAttribute('aria-current');
    expect(design).toHaveAttribute('data-visual', 'future');
    expect(design).toHaveAttribute('data-node', 'design');

    expect(document.querySelectorAll('.flow-node')).toHaveLength(8);
    await user.click(screen.getByRole('button', { name: /^API 实现/ }));
    expect(onSelect).toHaveBeenCalledWith('api');
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it('falls back to a future placeholder node when the flow lacks an entry', () => {
    const flow: FlowNodeView[] = [];
    render(<FlowBoard flow={flow} active="implement" onSelect={() => undefined} />);
    const implement = document.querySelector('[data-node="implement"]') as HTMLElement;
    expect(implement).toHaveAttribute('aria-current', 'step');
    expect(implement).toHaveAttribute('data-visual', 'future');
    expect(implement).toHaveAttribute('aria-label', '需求实现：');
    const skipped = deriveFlow(createFixedDemoSnapshot('submit').iterations[0]!).find(
      (node) => node.key === 'clarify',
    )!;
    expect(skipped.visual).toBe('done');
  });

  it('renders future nodes as label pills without step numbers', () => {
    render(<FlowBoard flow={deriveFlow(iteration)} active="clarify" onSelect={() => undefined} />);
    const submit = document.querySelector('[data-node="submit"]') as HTMLElement;
    expect(submit).toHaveAttribute('data-visual', 'future');
    expect(submit.textContent).toBe('完成提测');
  });

  it('keeps the label and visual state for skipped and running nodes', () => {
    const flow: FlowNodeView[] = [
      { key: 'design', step: '2A', label: '页面设计', visual: 'skipped', meta: '无需设计' },
      { key: 'api', step: '2B', label: 'API 实现', visual: 'running', meta: '运行中' },
    ];
    const active: FlowNodeKey = 'design';
    render(<FlowBoard flow={flow} active={active} onSelect={() => undefined} />);
    const design = document.querySelector('[data-node="design"]')!;
    const api = document.querySelector('[data-node="api"]')!;
    expect(design.textContent).toBe('页面设计');
    expect(design).toHaveAttribute('data-visual', 'skipped');
    expect(api.textContent).toBe('API 实现');
    expect(api).toHaveAttribute('data-visual', 'running');
  });
});

describe('Form components', () => {
  it('warps plain inputs with fsp classes and controlled state', async () => {
    const user = userEvent.setup();
    render(<FormHarness />);
    expect(screen.getByText('字段名')).toBeInTheDocument();
    expect(screen.getByText('字段提示')).toBeInTheDocument();

    const input = screen.getByLabelText('文本输入');
    expect(input).toHaveClass('custom-input');
    expect(input.closest('.fsp-input')).toHaveClass('fsp-input', 'custom-input');
    await user.type(input, '你好');
    expect(input).toHaveValue('你好');
    expect(screen.getByLabelText('多行')).toHaveValue('你好');
    expect(screen.getByLabelText('多行')).toHaveClass('fsp-textarea', 'custom-area');

    const select = screen.getByLabelText('选择');
    expect(select.closest('.fsp-select-wrap')).toHaveClass('fsp-select-wrap', 'custom-select');
    await user.selectOptions(select, 'a');
    expect(select).toHaveValue('a');
  });

  it('RadioRow and Toggle report changes and respect disabled', async () => {
    const user = userEvent.setup();
    render(<FormHarness />);
    const group = screen.getByRole('radiogroup', { name: '我的选择' });
    expect(group).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: '选项 X' })).not.toBeChecked();
    await user.click(screen.getByText('选项 X'));
    expect(screen.getByRole('radio', { name: '选项 X' })).toBeChecked();
    expect(screen.getByTestId('state').textContent).toBe('|x|off');
    await user.click(screen.getByRole('radio', { name: '选项 Y' }));
    expect(screen.getByTestId('state').textContent).toBe('|y|off');

    const toggle = screen.getByRole('switch', { name: '开关' });
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByTestId('state').textContent).toBe('|y|on');
  });

  it('supports a minimal FormField without a hint', () => {
    render(
      <FormField label="仅有标签">
        <span>内容</span>
      </FormField>,
    );
    expect(screen.getByText('仅有标签')).toBeInTheDocument();
    expect(screen.getByText('内容')).toBeInTheDocument();
    expect(document.querySelector('.form-field .caption')).toBeNull();
  });

  it('honors disabled on Toggle and RadioRow', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const onToggle = vi.fn();
    render(
      <>
        <RadioRow name="d" value={null} options={[{ value: 'a', label: '甲' }]} onChange={onChange} disabled />
        <Toggle checked={false} onChange={onToggle} label="禁用开关" disabled />
      </>,
    );
    await user.click(screen.getByText('甲'));
    await user.click(screen.getByRole('switch', { name: '禁用开关' }));
    expect(onChange).not.toHaveBeenCalled();
    expect(onToggle).not.toHaveBeenCalled();
    expect(screen.getByRole('switch', { name: '禁用开关' })).toBeDisabled();
  });
});

describe('PageHeader and Crumb', () => {
  it('renders tagline, title, subtitle, meta and actions', () => {
    const { rerender } = render(
      <PageHeader
        tagline="TAGLINE"
        title="页面标题"
        subtitle="副标题"
        meta={<span>元信息</span>}
        actions={<button type="button">动作</button>}
      />,
    );
    expect(screen.getByTestId('page-header')).toBeInTheDocument();
    expect(screen.getByText('TAGLINE')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: '页面标题' })).toBeInTheDocument();
    expect(screen.getByText('副标题')).toBeInTheDocument();
    expect(screen.getByText('元信息')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '动作' })).toBeInTheDocument();

    rerender(<PageHeader tagline="T" title="极简" />);
    expect(document.querySelector('.page-sub')).toBeNull();
    expect(document.querySelector('.meta-line')).toBeNull();
    expect(document.querySelector('.head-actions')).toBeNull();
  });

  it('renders the pill home link, chevrons and only clickable crumb items as links', async () => {
    const user = userEvent.setup();
    const goProjects = vi.fn();
    const openProject = vi.fn();
    render(
      <Crumb onHome={goProjects} items={[{ label: 'panda-claw-web', onClick: openProject }, { label: '当前页' }]} />,
    );
    const nav = screen.getByRole('navigation', { name: '面包屑' });
    expect(nav).toBeInTheDocument();
    const home = screen.getByRole('link', { name: '需求领航员' });
    expect(home).toHaveAttribute('href', '#/projects');
    expect(home).toHaveClass('crumb-home');
    expect(home.querySelector('.crumb-icon')).not.toBeNull();
    expect(nav.querySelectorAll('.crumb-sep')).toHaveLength(2);
    expect(screen.getByRole('link', { name: 'panda-claw-web' })).toHaveAttribute('href', '#'); // default href fallback
    expect(screen.getByText('当前页')).toHaveAttribute('aria-current', 'page');
    expect(screen.getByText('panda-claw-web')).toHaveAttribute('href', '#');

    fireEvent.click(home, { metaKey: true });
    expect(goProjects).not.toHaveBeenCalled();
    await user.click(home);
    expect(goProjects).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('link', { name: 'panda-claw-web' }));
    expect(openProject).toHaveBeenCalledTimes(1);
  });
});

describe('SimpleSummary', () => {
  it('renders kicker, title, description, metrics and children', () => {
    render(
      <SimpleSummary
        kicker="任务清单 v2"
        title="4 个任务"
        description="说明文字"
        metrics={[
          { value: 4, label: '当前任务' },
          { value: 2, label: '待审批', tone: 'wait' },
          { value: 1, label: '已通过', tone: 'ok' },
        ]}
        className="extra"
      >
        <div>附加内容</div>
      </SimpleSummary>,
    );
    const summary = screen.getByTestId('simple-summary');
    expect(summary).toHaveClass('simple-summary', 'extra');
    expect(screen.getByText('任务清单 v2')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: '4 个任务' })).toBeInTheDocument();
    expect(screen.getByText('说明文字')).toBeInTheDocument();
    expect(screen.getByText('附加内容')).toBeInTheDocument();
    expect(document.querySelectorAll('.ss-metric')).toHaveLength(3);
    expect(document.querySelector('.ss-metric.wait')).not.toBeNull();
    expect(document.querySelector('.ss-metric.ok')).not.toBeNull();
  });

  it('omits optional description, metrics and children', () => {
    render(<SimpleSummary kicker="K" title="T" />);
    expect(document.querySelector('.ss-metrics')).toBeNull();
    expect(screen.getByTestId('simple-summary').querySelector('p')).toBeNull();
  });
});

describe('TaskRow', () => {
  it('renders an interactive title, chips, description and actions', async () => {
    const user = userEvent.setup();
    const onOpen = vi.fn();
    render(
      <TaskRow
        orb="!"
        orbTone="wait"
        title="任务标题"
        chips={<span>标签</span>}
        description="任务描述"
        actions={<button type="button">详情</button>}
        selected
        onOpen={onOpen}
        testId="row-1"
        className="custom-row"
      />,
    );
    const row = screen.getByTestId('row-1');
    expect(row).toHaveClass('task-row', 'compact', 'is-selected', 'custom-row');
    expect(row).toHaveAttribute('data-selected', 'true');
    expect(document.querySelector('.task-orb.wait')).not.toBeNull();
    expect(screen.getByText('任务描述')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '详情' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '任务标题' }));
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it('renders a static title when no onOpen is provided and hides absent details', () => {
    render(<TaskRow title="静态标题" compact={false} orb="2" />);
    expect(screen.queryByRole('button')).toBeNull();
    const row = document.querySelector('.task-row')!;
    expect(row).not.toHaveClass('compact');
    expect(row).not.toHaveAttribute('data-selected');
    expect(row.querySelector('.task-desc')).toBeNull();
    expect(row.querySelector('.task-actions')).toBeNull();
    expect(document.querySelector('.task-orb')).toHaveAttribute('aria-hidden', 'true');
  });
});

describe('Chip, ActionButton, TextButton, AppInput', () => {
  it('renders Chip tones, dots, icons and title', () => {
    const { rerender } = render(
      <Chip tone="brand" dot icon={<span data-testid="icon">i</span>} className="extra" title="提示">
        品牌
      </Chip>,
    );
    const chip = screen.getByText('品牌');
    expect(chip).toHaveClass('chip', 'chip-brand', 'extra');
    expect(chip).toHaveAttribute('title', '提示');
    expect(chip.querySelector('.dot')).not.toBeNull();
    expect(screen.getByTestId('icon')).toBeInTheDocument();

    rerender(<Chip>默认</Chip>);
    expect(screen.getByText('默认')).toHaveClass('chip-neutral');
    expect(screen.getByText('默认').querySelector('.dot')).toBeNull();

    for (const [tone, cls] of [
      ['green', 'chip-green'],
      ['amber', 'chip-amber'],
      ['red', 'chip-red'],
      ['blue', 'chip-blue'],
      ['outline', 'chip-outline'],
    ] as const) {
      rerender(<Chip tone={tone}>x</Chip>);
      expect(screen.getByText('x')).toHaveClass(cls);
    }
  });

  it('ActionButton picks material by tone and blocks presses while loading or disabled', async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    expect(actionMaterial('primary')).toBe('tinted');
    expect(actionMaterial('danger')).toBe('tinted');
    expect(actionMaterial('clear')).toBe('clear');
    expect(actionMaterial('success')).toBe('clear');

    const { rerender } = render(
      <ActionButton tone="primary" size="md" onClick={onClick} data-testid="action">
        执行
      </ActionButton>,
    );
    const button = screen.getByTestId('action');
    expect(button).toHaveClass('fsp-gbtn', 'fsp-gbtn-primary');
    expect(button).not.toBeDisabled();
    await user.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);

    rerender(
      <ActionButton tone="danger" loading onClick={onClick} data-testid="action">
        执行
      </ActionButton>,
    );
    expect(screen.getByTestId('action')).toBeDisabled();
    expect(screen.getByTestId('action')).toHaveClass('fsp-gbtn-danger');
    await user.click(screen.getByTestId('action'));
    expect(onClick).toHaveBeenCalledTimes(1);

    rerender(
      <ActionButton tone="clear" disabled onClick={onClick} data-testid="action">
        执行
      </ActionButton>,
    );
    expect(screen.getByTestId('action')).toBeDisabled();
    expect(screen.getByTestId('action')).toHaveClass('fsp-gbtn-clear');

    rerender(
      <ActionButton tone="success" icon={<span data-testid="suffix">+</span>} iconPosition="end" data-testid="action">
        成功
      </ActionButton>,
    );
    expect(screen.getByTestId('action')).toHaveClass('fsp-gbtn-success');
    expect(screen.getByTestId('suffix')).toBeInTheDocument();
  });

  it('TextButton renders its tones and forwards clicks', async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    const { rerender } = render(
      <TextButton onClick={onClick} data-testid="text-btn">
        文本
      </TextButton>,
    );
    expect(screen.getByTestId('text-btn')).toHaveClass('fsp-text-btn', 'link-muted');
    await user.click(screen.getByTestId('text-btn'));
    expect(onClick).toHaveBeenCalledTimes(1);

    rerender(
      <TextButton tone="brand" className="c" data-testid="text-btn">
        文本
      </TextButton>,
    );
    expect(screen.getByTestId('text-btn')).toHaveClass('link', 'c');
    rerender(
      <TextButton tone="danger" type="submit" data-testid="text-btn">
        文本
      </TextButton>,
    );
    expect(screen.getByTestId('text-btn')).toHaveClass('fsp-text-btn-danger');
    expect(screen.getByTestId('text-btn')).toHaveAttribute('type', 'submit');
  });

  it('AppInput wraps GlassInput and accepts typed input', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const onValueChange = vi.fn();
    render(
      <AppInput
        aria-label="项目名称"
        className="w-80"
        value=""
        onChange={onChange}
        onValueChange={onValueChange}
        clearable={false}
      />,
    );
    const input = screen.getByLabelText('项目名称');
    expect(input.closest('.fsp-input')).not.toBeNull();
    await user.type(input, 'ab');
    expect(onChange).toHaveBeenCalled();
    expect(onValueChange).toHaveBeenCalled();
    expect(onValueChange.mock.calls.map((call) => call[0])).toContain('a');
  });

  it('renders the Form Input clear action inside the field and clears controlled text', async () => {
    const user = userEvent.setup();
    function ClearableInput() {
      const [text, setText] = useState('abc');
      return <Input aria-label="可清空输入" value={text} onChange={(event) => setText(event.target.value)} />;
    }
    render(<ClearableInput />);
    const input = screen.getByLabelText('可清空输入');
    const clear = screen.getByRole('button', { name: '清空' });
    expect(input.closest('.fsp-input')).toContainElement(clear);
    expect(clear).toHaveAttribute('data-testid', 'input-clear');
    await user.click(clear);
    expect(input).toHaveValue('');
    expect(screen.queryByRole('button', { name: '清空' })).toBeNull();
  });
});

function DrawerHarness({ onClose }: { onClose?: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button type="button" onClick={() => setOpen(true)}>
        打开抽屉
      </button>
      {open ? (
        <Drawer
          title="抽屉标题"
          caption="抽屉说明"
          top={<span>顶部</span>}
          testId="my-drawer"
          onClose={() => {
            onClose?.();
            setOpen(false);
          }}
        >
          <input aria-label="抽屉输入" />
          <button type="button">最后一个按钮</button>
        </Drawer>
      ) : null}
    </div>
  );
}

describe('Drawer', () => {
  it('moves focus in, closes on Escape and restores focus to the opener', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<DrawerHarness onClose={onClose} />);
    const opener = screen.getByRole('button', { name: '打开抽屉' });
    await user.click(opener);
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(screen.getByTestId('my-drawer-overlay')).toBeInTheDocument();
    expect(screen.getByText('抽屉标题')).toBeInTheDocument();
    expect(screen.getByText('抽屉说明')).toBeInTheDocument();
    expect(screen.getByText('顶部')).toBeInTheDocument();
    // Close button inside the drawer receives focus when it opens.
    expect(dialog).toContainElement(document.activeElement as HTMLElement);

    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it('closes on scrim click and traps Tab focus inside the panel', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(
      <Drawer title="标题" onClose={onClose} testId="trap-drawer">
        <input aria-label="字段" />
        <button type="button">末项</button>
      </Drawer>,
    );
    const scrim = screen.getByRole('button', { name: '关闭抽屉' });
    const close = screen.getByRole('button', { name: '关闭' });
    const last = screen.getByRole('button', { name: '末项' });

    // jsdom has no layout: every element's offsetParent is null, which the focus trap uses to
    // skip hidden nodes. Give it a simple parent-based value for this test.
    const originalOffsetParent = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetParent');
    Object.defineProperty(HTMLElement.prototype, 'offsetParent', {
      configurable: true,
      get() {
        return this.parentElement;
      },
    });
    try {
      // Shift+Tab from the first focusable wraps to the last.
      close.focus();
      await user.tab({ shift: true });
      expect(document.activeElement).toBe(last);

      // Tab from the last focusable wraps back to the first.
      last.focus();
      await user.tab();
      expect(document.activeElement).toBe(close);

      // Tab from the middle moves normally.
      screen.getByLabelText('字段').focus();
      await user.tab();
      expect(document.activeElement).toBe(last);
    } finally {
      if (originalOffsetParent) Object.defineProperty(HTMLElement.prototype, 'offsetParent', originalOffsetParent);
      else delete (HTMLElement.prototype as { offsetParent?: unknown }).offsetParent;
    }

    await user.click(scrim);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('does not bubble clicks from the panel to the scrim', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(
      <Drawer title="标题" onClose={onClose} testId="click-drawer" closeLabel="收起">
        <span>内容</span>
      </Drawer>,
    );
    expect(screen.getByRole('button', { name: '收起' })).toBeInTheDocument();
    await user.click(screen.getByText('内容'));
    expect(onClose).not.toHaveBeenCalled();
  });
});

function ModalHarness({ onClose }: { onClose?: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button type="button" onClick={() => setOpen(true)}>
        打开弹窗
      </button>
      {open ? (
        <Modal
          title="弹窗标题"
          description="弹窗说明"
          onClose={() => {
            onClose?.();
            setOpen(false);
          }}
          testId="my-modal"
          width={620}
          footer={<button type="button">底部动作</button>}
        >
          <input aria-label="弹窗输入" />
          <button type="button">内部末项</button>
        </Modal>
      ) : null}
    </div>
  );
}

describe('Modal', () => {
  it('renders title, description, footer and closes on Escape with focus restore', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<ModalHarness onClose={onClose} />);
    const opener = screen.getByRole('button', { name: '打开弹窗' });
    await user.click(opener);
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(screen.getByTestId('my-modal')).toBe(dialog);
    expect(document.querySelector('[data-slot="dialog-backdrop"]')).not.toBeNull();
    expect(screen.getByRole('heading', { name: '弹窗标题' })).toBeInTheDocument();
    expect(screen.getByText('弹窗说明')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '底部动作' })).toBeInTheDocument();
    expect(dialog.style.getPropertyValue('--fsp-dialog-width')).toBe('620px');
    expect(dialog).toContainElement(document.activeElement as HTMLElement);

    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it('traps Tab, closes by the close button and supports a minimal modal', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const { rerender } = render(
      <Modal title="极简" onClose={onClose}>
        <input aria-label="输入" />
      </Modal>,
    );
    expect(document.querySelector('.modal-foot')).not.toBeNull();
    expect(document.querySelector('.modal-head p')).toBeNull();
    expect(document.querySelector('.fsp-dialog')).toBeInTheDocument();

    const close = screen.getByRole('button', { name: '关闭' });
    const dialog = screen.getByRole('dialog');
    close.focus();
    await user.tab({ shift: true });
    expect(dialog).toContainElement(document.activeElement as HTMLElement);
    screen.getByLabelText('输入').focus();
    await user.tab();
    expect(dialog).toContainElement(document.activeElement as HTMLElement);

    // Footer actions remain reachable without the trap letting focus leave the dialog.
    rerender(
      <Modal title="极简" onClose={onClose} footer={<button type="button">底部</button>}>
        <input aria-label="输入" />
      </Modal>,
    );
    screen.getByLabelText('输入').focus();
    await user.tab();
    expect(dialog).toContainElement(document.activeElement as HTMLElement);

    await user.click(screen.getByRole('button', { name: '关闭' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('EmptyState and SkeletonPage', () => {
  it('renders icon, title, description and action', () => {
    const onClick = vi.fn();
    render(
      <EmptyState
        icon={<span data-testid="empty-icon">i</span>}
        title="空状态标题"
        description="空状态说明"
        action={
          <button type="button" onClick={onClick}>
            去处理
          </button>
        }
        className="custom-empty"
      />,
    );
    const state = screen.getByRole('status');
    expect(state).toHaveClass('fsp-empty', 'custom-empty');
    expect(screen.getByTestId('empty-icon')).toBeInTheDocument();
    expect(screen.getByText('空状态标题')).toBeInTheDocument();
    expect(screen.getByText('空状态说明')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '去处理' }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('renders a minimal EmptyState without optional slots', () => {
    render(<EmptyState title="仅标题" />);
    expect(document.querySelector('.fsp-empty-icon')).toBeNull();
    expect(document.querySelector('.fsp-empty-desc')).toBeNull();
    expect(document.querySelector('.fsp-empty-action')).toBeNull();
  });

  it('SkeletonPage renders loading placeholders with and without a title', () => {
    const { rerender } = render(<SkeletonPage title="需求领航员" />);
    expect(screen.getByTestId('page-loading')).toBeInTheDocument();
    expect(screen.getByText('正在加载需求领航员…')).toBeInTheDocument();
    expect(document.querySelectorAll('.fsp-skeleton').length).toBeGreaterThan(0);
    expect(document.querySelector('[aria-busy="true"]')).not.toBeNull();

    rerender(<SkeletonPage />);
    expect(screen.queryByText(/正在加载/)).toBeNull();
    expect(screen.getByTestId('page-loading')).toBeInTheDocument();
  });
});
