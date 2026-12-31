import { useLayoutEffect, useRef, useState } from 'react';
import type { FlowNodeKey } from '../types';
import type { FlowNodeView } from '../lib/flow';
import { NODE_LABELS } from '../lib/flow';
import { cn } from '../lib/cn';
import { GlassLayer } from './liquid-glass/glass-layer';

export interface FlowBoardProps {
  flow: FlowNodeView[];
  active: FlowNodeKey;
  onSelect: (key: FlowNodeKey) => void;
}

type EdgeTone = 'done' | 'live' | 'future' | 'idle';

interface FlowLink {
  key: string;
  d: string;
  tone: EdgeTone;
}

/** Edges of the pipeline, including the design ∥ api split and merge. */
const FLOW_EDGES: ReadonlyArray<readonly [FlowNodeKey, FlowNodeKey]> = [
  ['clarify', 'design'],
  ['clarify', 'api'],
  ['design', 'implement'],
  ['api', 'implement'],
  ['implement', 'accept'],
  ['accept', 'self-check'],
  ['self-check', 'recovery'],
  ['recovery', 'submit'],
];

function edgeToneOf(from: FlowNodeView | undefined, to: FlowNodeView | undefined): EdgeTone {
  if (!from || !to) return 'idle';
  if (to.visual === 'running') return 'live';
  if (from.visual === 'done' || from.visual === 'skipped') return 'done';
  if (to.visual === 'future') return 'future';
  return 'idle';
}

/** Feishu-Project-style pill node: a status dot and a label, drawn on a Liquid Glass lens. */
function FlowNodeButton({
  node,
  active,
  onSelect,
}: {
  node: FlowNodeView;
  active: boolean;
  onSelect: (key: FlowNodeKey) => void;
}) {
  return (
    <button
      type="button"
      className={cn('flow-node', `is-${node.visual}`, active && 'is-active')}
      aria-current={active ? 'step' : undefined}
      aria-label={`${node.label}：${node.meta}`}
      title={node.meta ? `${node.label} · ${node.meta}` : node.label}
      data-node={node.key}
      data-visual={node.visual}
      data-glass-host=""
      onClick={() => onSelect(node.key)}
    >
      <GlassLayer material="clear" surface="hybrid" swell={false} pull={false} droplet="none" />
      <span className="fn-dot" aria-hidden />
      <span className="fn-label">{node.label}</span>
    </button>
  );
}

/**
 * Fixed top flow navigator. Clicking a node only switches the visible node view; it never changes
 * business state or triggers an action. Design and API are rendered as a parallel pair, split and
 * merged with measured Bezier connectors rather than arrow glyphs.
 */
export function FlowBoard({ flow, active, onSelect }: FlowBoardProps) {
  const byKey = new Map(flow.map((node) => [node.key, node]));
  const at = (key: FlowNodeKey): FlowNodeView =>
    byKey.get(key) ?? { key, step: '', label: NODE_LABELS[key], visual: 'future', meta: '' };
  const seq: FlowNodeKey[] = ['implement', 'accept', 'self-check', 'recovery', 'submit'];
  const railRef = useRef<HTMLDivElement>(null);
  const [links, setLinks] = useState<FlowLink[]>([]);
  const [railSize, setRailSize] = useState({ w: 0, h: 0 });

  useLayoutEffect(() => {
    const rail = railRef.current;
    if (!rail) return;
    let cancelled = false;
    const apply = (nextLinks: FlowLink[], nextSize: { w: number; h: number }): void => {
      if (cancelled) return;
      setLinks((prev) =>
        prev.length === nextLinks.length &&
        prev.every((link, index) => link.d === nextLinks[index].d && link.tone === nextLinks[index].tone)
          ? prev
          : nextLinks,
      );
      setRailSize((prev) => (prev.w === nextSize.w && prev.h === nextSize.h ? prev : nextSize));
    };
    const measure = (): void => {
      const railRect = rail.getBoundingClientRect();
      const rectOf = (key: FlowNodeKey): DOMRect | null =>
        rail.querySelector<HTMLElement>(`[data-node="${key}"]`)?.getBoundingClientRect() ?? null;
      const nextLinks: FlowLink[] = [];
      for (const [fromKey, toKey] of FLOW_EDGES) {
        const from = rectOf(fromKey);
        const to = rectOf(toKey);
        if (!from || !to || from.width === 0 || to.width === 0) continue;
        const x1 = from.right - railRect.left;
        const y1 = from.top - railRect.top + from.height / 2;
        const x2 = to.left - railRect.left;
        const y2 = to.top - railRect.top + to.height / 2;
        const dx = Math.max(10, Math.min(26, Math.abs(x2 - x1) * 0.55));
        const d =
          Math.abs(y2 - y1) < 0.75
            ? `M ${x1} ${y1} L ${x2} ${y2}`
            : `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
        nextLinks.push({ key: `${fromKey}-${toKey}`, d, tone: edgeToneOf(at(fromKey), at(toKey)) });
      }
      apply(nextLinks, { w: Math.ceil(railRect.width), h: Math.ceil(railRect.height) });
    };
    measure();
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null;
    if (observer) {
      observer.observe(rail);
      rail.querySelectorAll<HTMLElement>('[data-node]').forEach((node) => observer.observe(node));
    }
    window.addEventListener('resize', measure);
    // Web fonts can change pill widths after the first layout pass.
    void document.fonts?.ready?.then(() => measure()).catch(() => undefined);
    return () => {
      cancelled = true;
      observer?.disconnect();
      window.removeEventListener('resize', measure);
    };
    // `flow` is derived from the iteration; `at` only reads the same snapshot.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flow]);

  const activeNode = at(active);
  return (
    <section className="panel flow-board" aria-label="阶段导航" data-testid="flow-board">
      <div className="flow-caption">
        <span className="flow-caption-title">
          <b>流程导航</b>
          <span className="flow-caption-hint">点击节点切换阶段视图，不改变流程状态</span>
        </span>
        <span className="flow-current">
          当前：<b>{activeNode.label}</b>
          {activeNode.meta ? <span className="flow-current-meta"> · {activeNode.meta}</span> : null}
        </span>
      </div>
      <div className="flow-rail">
        <div className="flow-rail-inner" ref={railRef}>
          {railSize.w > 0 && railSize.h > 0 ? (
            <svg
              className="flow-links"
              aria-hidden="true"
              width={railSize.w}
              height={railSize.h}
              viewBox={`0 0 ${railSize.w} ${railSize.h}`}
            >
              {links.map((link) => (
                <path key={link.key} className={`flow-link is-${link.tone}`} d={link.d} fill="none" />
              ))}
            </svg>
          ) : null}
          <FlowNodeButton node={at('clarify')} active={active === 'clarify'} onSelect={onSelect} />
          <div className="flow-branch">
            <FlowNodeButton node={at('design')} active={active === 'design'} onSelect={onSelect} />
            <FlowNodeButton node={at('api')} active={active === 'api'} onSelect={onSelect} />
          </div>
          {seq.map((key) => (
            <FlowNodeButton key={key} node={at(key)} active={active === key} onSelect={onSelect} />
          ))}
        </div>
      </div>
    </section>
  );
}
