import type { FlowNodeKey } from '../types';
import type { FlowNodeView } from '../lib/flow';
import { NODE_LABELS } from '../lib/flow';
import { cn } from '../lib/cn';

const GLYPH: Record<string, string> = {
  done: '✓',
  waiting: '!',
  blocked: '!',
  running: '…',
  skipped: '–',
};

export interface FlowBoardProps {
  flow: FlowNodeView[];
  active: FlowNodeKey;
  onSelect: (key: FlowNodeKey) => void;
}

function FlowNodeButton({
  node,
  active,
  onSelect,
}: {
  node: FlowNodeView;
  active: boolean;
  onSelect: (key: FlowNodeKey) => void;
}) {
  const glyph = GLYPH[node.visual] ?? node.step;
  return (
    <button
      type="button"
      className={cn('flow-node', `is-${node.visual}`, active && 'is-active')}
      aria-current={active ? 'step' : undefined}
      aria-label={`${node.label}：${node.meta}`}
      data-node={node.key}
      data-visual={node.visual}
      onClick={() => onSelect(node.key)}
    >
      <div className="fn-top">
        <span className="fn-step" aria-hidden>
          {glyph}
        </span>
        <span>{node.step}</span>
      </div>
      <div className="fn-label">{node.label}</div>
      <div className="fn-meta">{node.meta}</div>
    </button>
  );
}

/**
 * Fixed top flow navigator. Clicking a node only switches the visible node view; it never changes
 * business state or triggers an action. Design and API are rendered as a parallel pair.
 */
export function FlowBoard({ flow, active, onSelect }: FlowBoardProps) {
  const byKey = new Map(flow.map((node) => [node.key, node]));
  const at = (key: FlowNodeKey): FlowNodeView =>
    byKey.get(key) ?? { key, step: '', label: NODE_LABELS[key], visual: 'future', meta: '' };
  const seq: FlowNodeKey[] = ['implement', 'accept', 'self-check', 'recovery', 'submit'];
  return (
    <section className="panel flow-board" aria-label="阶段导航" data-testid="flow-board">
      <div className="flow-caption">
        <span>
          <b>流程导航</b> · 点击节点切换阶段视图，不改变流程状态
        </span>
        <span>
          当前步骤：<b>{NODE_LABELS[active]}</b>
        </span>
      </div>
      <div className="flow-track">
        <FlowNodeButton node={at('clarify')} active={active === 'clarify'} onSelect={onSelect} />
        <span className="flow-arrow" aria-hidden>
          ›
        </span>
        <div className="flow-parallel">
          <FlowNodeButton node={at('design')} active={active === 'design'} onSelect={onSelect} />
          <FlowNodeButton node={at('api')} active={active === 'api'} onSelect={onSelect} />
        </div>
        <div className="flow-merge" aria-hidden>
          <i />
          <span />
          <b>›</b>
        </div>
        {seq.map((key, index) => (
          <span key={key} style={{ display: 'contents' }}>
            <FlowNodeButton node={at(key)} active={active === key} onSelect={onSelect} />
            {index < seq.length - 1 ? (
              <span className="flow-arrow" aria-hidden>
                ›
              </span>
            ) : null}
          </span>
        ))}
      </div>
    </section>
  );
}
