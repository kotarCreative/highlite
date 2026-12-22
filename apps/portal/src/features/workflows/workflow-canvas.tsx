import {
  BookOpen,
  Bot,
  Brain,
  ChevronRight,
  ListTree,
  Maximize2,
  Minus,
  PencilLine,
  Plus,
  RotateCcw,
  Split,
  Square,
  Zap,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Separator } from '@/components/ui/separator';
import { cn } from '@/lib/utils';
import type { WorkflowPlan, WorkflowPlanFlowStep } from '../../../convex/automations/workflowPlan';
import {
  buildWorkflowGraph,
  clampWorkflowScale,
  fitWorkflowView,
  panWorkflowView,
  resetWorkflowView,
  WORKFLOW_NARROW_MIN_SCALE,
  WORKFLOW_TRIGGER_NODE_ID,
  workflowWorldPoint,
  zoomWorkflowViewAt,
} from './workflow-graph';
import type {
  WorkflowGraphEdge,
  WorkflowGraphNode,
  WorkflowNodeKind,
  WorkflowView,
} from './workflow-graph';

type NodePresentation = {
  label: string;
  icon: LucideIcon;
  surface: string;
  badge: string;
};

const NODE_PRESENTATION: Record<WorkflowNodeKind, NodePresentation> = {
  trigger: {
    label: 'Trigger',
    icon: Zap,
    surface: 'border-highlight-foreground/20 bg-highlight/20',
    badge: 'bg-highlight text-highlight-foreground',
  },
  read: {
    label: 'Read',
    icon: BookOpen,
    surface: 'border-border bg-card',
    badge: 'bg-secondary text-secondary-foreground',
  },
  write: {
    label: 'Write',
    icon: PencilLine,
    surface: 'border-warning/40 bg-card',
    badge: 'bg-warning/15 text-warning',
  },
  judge: {
    label: 'Judgment',
    icon: Brain,
    surface: 'border-border bg-card',
    badge: 'bg-secondary text-secondary-foreground',
  },
  agent: {
    label: 'Agent',
    icon: Bot,
    surface: 'border-highlight-foreground/20 bg-highlight/10',
    badge: 'bg-highlight text-highlight-foreground',
  },
  condition: {
    label: 'Condition',
    icon: Split,
    surface: 'border-border bg-card',
    badge: 'bg-secondary text-secondary-foreground',
  },
  stop: {
    label: 'Stop',
    icon: Square,
    surface: 'border-dashed border-border bg-muted/30',
    badge: 'bg-muted text-muted-foreground',
  },
};

function edgeStroke(edge: WorkflowGraphEdge): string {
  if (edge.kind === 'true') return 'var(--success)';
  if (edge.kind === 'false') return 'var(--muted-foreground)';
  if (edge.kind === 'start') return 'var(--foreground)';
  return 'var(--muted-foreground)';
}

function edgeOpacity(edge: WorkflowGraphEdge): number {
  if (edge.kind === 'true') return 0.9;
  if (edge.kind === 'start') return 0.5;
  return 0.55;
}

function WorkflowNodeButton({
  node,
  selected,
  disabled = false,
  onSelect,
}: {
  node: WorkflowGraphNode;
  selected: boolean;
  disabled?: boolean;
  onSelect: (id: string) => void;
}) {
  const presentation = NODE_PRESENTATION[node.kind];
  const Icon = presentation.icon;

  return (
    <button
      type="button"
      data-workflow-node
      data-workflow-node-id={node.id}
      aria-current={selected ? 'step' : undefined}
      title={node.detail}
      disabled={disabled}
      onClick={() => onSelect(node.id)}
      className={cn(
        'absolute flex flex-col overflow-hidden rounded-2xl border px-3.5 py-3 text-left shadow-sm transition-[border-color,box-shadow,background-color] outline-none',
        'focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring',
        !disabled && 'hover:border-foreground/30',
        'disabled:cursor-not-allowed disabled:opacity-60',
        presentation.surface,
        selected && 'border-foreground/40 shadow-md ring-2 ring-ring/40',
      )}
      style={{
        left: node.x,
        top: node.y,
        width: node.width,
        height: node.height,
      }}
    >
      <span className="flex items-center gap-2">
        <span
          className={cn(
            'inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-semibold tracking-wide uppercase',
            presentation.badge,
          )}
        >
          <Icon aria-hidden="true" className="size-3" />
          {presentation.label}
        </span>
        {node.stepNumber !== null ? (
          <span className="ml-auto font-mono text-[10px] text-muted-foreground">
            {String(node.stepNumber).padStart(2, '0')}
          </span>
        ) : null}
      </span>
      <span className="mt-2 line-clamp-2 text-sm leading-5 font-semibold">{node.title}</span>
      <span className="mt-1 line-clamp-2 text-xs leading-5 text-muted-foreground">
        {node.detail}
      </span>
    </button>
  );
}

function CanvasEdges({ edges }: { edges: readonly WorkflowGraphEdge[] }) {
  const markerIds: Record<WorkflowGraphEdge['kind'], string> = {
    start: 'workflow-arrow-start',
    next: 'workflow-arrow-next',
    true: 'workflow-arrow-true',
    false: 'workflow-arrow-false',
  };

  return (
    <>
      <defs>
        {(['start', 'next', 'true', 'false'] as const).map((kind) => {
          const sample = edges.find((edge) => edge.kind === kind);
          const stroke = sample ? edgeStroke(sample) : 'var(--muted-foreground)';
          return (
            <marker
              key={kind}
              id={markerIds[kind]}
              viewBox="0 0 8 8"
              refX="7"
              refY="4"
              markerWidth="7"
              markerHeight="7"
              orient="auto"
            >
              <path d="M 0 0 L 8 4 L 0 8 z" style={{ fill: stroke }} />
            </marker>
          );
        })}
      </defs>
      {edges.map((edge) => {
        const stroke = edgeStroke(edge);
        return (
          <g key={edge.id}>
            <path
              d={edge.path}
              style={{ stroke, fill: 'none' }}
              strokeWidth={edge.kind === 'true' ? 2.25 : 1.75}
              strokeDasharray={edge.kind === 'false' ? '5 6' : undefined}
              strokeLinecap="round"
              opacity={edgeOpacity(edge)}
              markerEnd={`url(#${markerIds[edge.kind]})`}
            />
            {edge.kind === 'next' ? null : (
              <g transform={`translate(${edge.labelX} ${edge.labelY})`}>
                <rect
                  x={-24}
                  y={-10}
                  width={48}
                  height={20}
                  rx={10}
                  style={{ fill: 'var(--card)', stroke }}
                  strokeOpacity={0.45}
                />
                <text
                  textAnchor="middle"
                  dominantBaseline="central"
                  className="text-[10px] font-semibold tracking-wide uppercase"
                  style={{ fill: stroke }}
                >
                  {edge.label}
                </text>
              </g>
            )}
          </g>
        );
      })}
    </>
  );
}

function useStepInspector(graph: ReturnType<typeof buildWorkflowGraph>) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = selectedId ? (graph.nodeById.get(selectedId) ?? null) : null;
  const stepCount = graph.nodes.filter((node) => node.stepNumber !== null).length;

  useEffect(() => {
    if (selectedId && !graph.nodeById.has(selectedId)) setSelectedId(null);
  }, [graph, selectedId]);

  return { selectedId, setSelectedId, selected, stepCount };
}

export function WorkflowCanvas({
  plan,
  steps,
  framed = false,
  disabled = false,
  onSelectStep,
}: {
  plan: WorkflowPlan;
  steps: readonly WorkflowPlanFlowStep[];
  framed?: boolean;
  disabled?: boolean;
  /** Called when the user selects a plan step by click or keyboard. */
  onSelectStep?: (id: string) => void;
}) {
  const graph = useMemo(() => buildWorkflowGraph(plan, steps), [plan, steps]);
  const { selectedId, setSelectedId, selected, stepCount } = useStepInspector(graph);

  const selectNode = useCallback(
    (id: string) => {
      if (disabled) return;
      setSelectedId(id);
      if (id !== WORKFLOW_TRIGGER_NODE_ID) onSelectStep?.(id);
    },
    [disabled, onSelectStep, setSelectedId],
  );

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [view, setView] = useState<WorkflowView>({ x: 0, y: 0, scale: 1 });
  const viewRef = useRef(view);
  viewRef.current = view;
  const fittedKey = useRef<string | null>(null);
  const [panning, setPanning] = useState(false);

  const graphKey = useMemo(
    () =>
      [
        graph.width,
        graph.height,
        ...graph.nodes.map((node) => `${node.id}:${node.x}:${node.y}`),
        ...graph.edges.map((edge) => `${edge.id}:${edge.path}`),
      ].join('|'),
    [graph],
  );

  useEffect(() => {
    const element = viewportRef.current;
    if (!element) return;
    if (typeof ResizeObserver === 'undefined') {
      setViewport({ width: element.clientWidth, height: element.clientHeight });
      return;
    }
    const observer = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (rect) setViewport({ width: rect.width, height: rect.height });
    });
    observer.observe(element);
    setViewport({ width: element.clientWidth, height: element.clientHeight });
    return () => observer.disconnect();
  }, []);

  const fit = useCallback(() => {
    const element = viewportRef.current;
    if (!element) return;
    setView(
      fitWorkflowView({
        graphWidth: graph.width,
        graphHeight: graph.height,
        viewportWidth: element.clientWidth,
        viewportHeight: element.clientHeight,
        padding: 32,
      }),
    );
  }, [graph.height, graph.width]);

  useEffect(() => {
    if (viewport.width <= 0 || viewport.height <= 0) return;
    if (fittedKey.current === graphKey) return;
    fittedKey.current = graphKey;
    setView(
      fitWorkflowView({
        graphWidth: graph.width,
        graphHeight: graph.height,
        viewportWidth: viewport.width,
        viewportHeight: viewport.height,
        padding: 32,
        minScale: viewport.width < 640 ? WORKFLOW_NARROW_MIN_SCALE : undefined,
      }),
    );
  }, [graph.height, graph.width, graphKey, viewport.height, viewport.width]);

  const reset = useCallback(() => {
    const element = viewportRef.current;
    if (!element) return;
    setView(
      resetWorkflowView({
        graphWidth: graph.width,
        graphHeight: graph.height,
        viewportWidth: element.clientWidth,
        viewportHeight: element.clientHeight,
      }),
    );
  }, [graph.height, graph.width]);

  const zoomBy = useCallback((factor: number) => {
    const element = viewportRef.current;
    if (!element) return;
    setView((current) =>
      zoomWorkflowViewAt(current, current.scale * factor, {
        x: element.clientWidth / 2,
        y: element.clientHeight / 2,
      }),
    );
  }, []);

  useEffect(() => {
    const element = viewportRef.current;
    if (!element) return;
    const handleWheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = element.getBoundingClientRect();
      if (event.ctrlKey || event.metaKey) {
        const factor = Math.exp(-event.deltaY * 0.0015);
        const point = { x: event.clientX - rect.left, y: event.clientY - rect.top };
        setView((current) => zoomWorkflowViewAt(current, current.scale * factor, point));
        return;
      }
      setView((current) => panWorkflowView(current, -event.deltaX, -event.deltaY));
    };
    element.addEventListener('wheel', handleWheel, { passive: false });
    return () => element.removeEventListener('wheel', handleWheel);
  }, []);

  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const drag = useRef<{
    pointerId: number;
    start: { x: number; y: number };
    origin: WorkflowView;
  } | null>(null);
  const pinch = useRef<{
    startDistance: number;
    startView: WorkflowView;
    world: { x: number; y: number };
  } | null>(null);

  function localPoint(event: React.PointerEvent<HTMLDivElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  function beginGesture() {
    const entries = [...pointers.current.entries()];
    if (entries.length === 0) {
      drag.current = null;
      pinch.current = null;
      setPanning(false);
      return;
    }
    if (entries.length === 1) {
      const [pointerId, point] = entries[0];
      drag.current = { pointerId, start: point, origin: viewRef.current };
      pinch.current = null;
      setPanning(true);
      return;
    }
    const [first, second] = entries;
    const mid = {
      x: (first[1].x + second[1].x) / 2,
      y: (first[1].y + second[1].y) / 2,
    };
    pinch.current = {
      startDistance: Math.hypot(first[1].x - second[1].x, first[1].y - second[1].y),
      startView: viewRef.current,
      world: workflowWorldPoint(viewRef.current, mid),
    };
    drag.current = null;
    setPanning(true);
  }

  function handlePointerDown(event: React.PointerEvent<HTMLDivElement>) {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const target = event.target;
    if (target instanceof Element && target.closest('[data-workflow-node]')) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    pointers.current.set(event.pointerId, localPoint(event));
    beginGesture();
  }

  function handlePointerMove(event: React.PointerEvent<HTMLDivElement>) {
    if (!pointers.current.has(event.pointerId)) return;
    pointers.current.set(event.pointerId, localPoint(event));
    const entries = [...pointers.current.values()];
    if (entries.length >= 2 && pinch.current) {
      const [first, second] = entries;
      const mid = {
        x: (first.x + second.x) / 2,
        y: (first.y + second.y) / 2,
      };
      const distance = Math.hypot(first.x - second.x, first.y - second.y);
      const scale = clampWorkflowScale(
        pinch.current.startView.scale * (distance / Math.max(1, pinch.current.startDistance)),
      );
      setView({
        scale,
        x: mid.x - pinch.current.world.x * scale,
        y: mid.y - pinch.current.world.y * scale,
      });
      return;
    }
    if (drag.current && drag.current.pointerId === event.pointerId) {
      const point = pointers.current.get(event.pointerId);
      if (!point) return;
      setView({
        ...drag.current.origin,
        x: drag.current.origin.x + (point.x - drag.current.start.x),
        y: drag.current.origin.y + (point.y - drag.current.start.y),
      });
    }
  }

  function handlePointerEnd(event: React.PointerEvent<HTMLDivElement>) {
    pointers.current.delete(event.pointerId);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    beginGesture();
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    const element = event.currentTarget;
    const amount = event.shiftKey ? 160 : 48;
    const point = { x: element.clientWidth / 2, y: element.clientHeight / 2 };
    switch (event.key) {
      case 'ArrowLeft':
        event.preventDefault();
        setView((current) => panWorkflowView(current, amount, 0));
        return;
      case 'ArrowRight':
        event.preventDefault();
        setView((current) => panWorkflowView(current, -amount, 0));
        return;
      case 'ArrowUp':
        event.preventDefault();
        setView((current) => panWorkflowView(current, 0, amount));
        return;
      case 'ArrowDown':
        event.preventDefault();
        setView((current) => panWorkflowView(current, 0, -amount));
        return;
      case '+':
      case '=':
        event.preventDefault();
        setView((current) => zoomWorkflowViewAt(current, current.scale * 1.2, point));
        return;
      case '-':
      case '_':
        event.preventDefault();
        setView((current) => zoomWorkflowViewAt(current, current.scale / 1.2, point));
        return;
      case '0':
        event.preventDefault();
        reset();
        return;
      case 'f':
      case 'F':
      case 'Home':
        event.preventDefault();
        fit();
        return;
      default:
    }
  }

  const helpId = 'workflow-canvas-help';
  const zoomPercent = Math.round(view.scale * 100);
  const gridSize = Math.max(12, 24 * view.scale);

  return (
    <section
      aria-labelledby="automation-flow-heading"
      className={cn('overflow-hidden', framed && 'rounded-xl border bg-card shadow-sm')}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="grid size-6 shrink-0 place-items-center rounded-full bg-highlight text-highlight-foreground">
            <Zap aria-hidden="true" className="size-3" />
          </span>
          <span className="text-xs font-medium">Session processed</span>
          <span className="hidden text-[11px] text-muted-foreground sm:inline">
            starts this plan
          </span>
        </div>
        <div className="flex items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label="Zoom out"
            onClick={() => zoomBy(1 / 1.2)}
          >
            <Minus aria-hidden="true" />
          </Button>
          <span
            aria-live="polite"
            className="w-10 text-center text-[11px] text-muted-foreground tabular-nums"
          >
            {zoomPercent}%
          </span>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label="Zoom in"
            onClick={() => zoomBy(1.2)}
          >
            <Plus aria-hidden="true" />
          </Button>
          <Separator orientation="vertical" className="mx-1 h-4" />
          <Button
            type="button"
            variant="ghost"
            size="xs"
            aria-label="Fit workflow to canvas"
            onClick={fit}
          >
            <Maximize2 aria-hidden="true" />
            <span className="hidden sm:inline">Fit</span>
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            aria-label="Reset zoom to 100%"
            onClick={reset}
          >
            <RotateCcw aria-hidden="true" />
            <span className="hidden sm:inline">100%</span>
          </Button>
        </div>
      </div>

      <p id={helpId} className="sr-only">
        Press arrow keys to pan, plus or minus to zoom, zero to reset to 100 percent, and F to fit
        the whole workflow. Drag the background to pan, or pinch and use Control or Command plus
        scroll to zoom.
      </p>

      <p className="border-b px-3 py-1.5 text-[10px] text-muted-foreground sm:hidden">
        Swipe to pan · pinch to zoom
      </p>

      <div
        ref={viewportRef}
        role="group"
        aria-roledescription="pan and zoom workflow canvas"
        aria-label="Exact executable workflow"
        aria-describedby={helpId}
        tabIndex={0}
        onKeyDown={handleKeyDown}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerEnd}
        onPointerCancel={handlePointerEnd}
        className={cn(
          'relative h-[clamp(20rem,52vh,40rem)] touch-none overflow-hidden bg-muted/10 outline-none select-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset',
          panning ? 'cursor-grabbing' : 'cursor-grab',
        )}
        style={{
          backgroundImage: 'radial-gradient(circle, var(--border) 1px, transparent 1px)',
          backgroundSize: `${gridSize}px ${gridSize}px`,
          backgroundPosition: `${view.x}px ${view.y}px`,
        }}
      >
        <div
          className="absolute top-0 left-0 origin-top-left"
          style={{
            width: graph.width,
            height: graph.height,
            transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`,
            willChange: 'transform',
          }}
        >
          <svg
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 overflow-visible"
            width={graph.width}
            height={graph.height}
            viewBox={`0 0 ${graph.width} ${graph.height}`}
          >
            <CanvasEdges edges={graph.edges} />
          </svg>
          {graph.nodes.map((node) => (
            <WorkflowNodeButton
              key={node.id}
              node={node}
              selected={node.id === selectedId}
              disabled={disabled}
              onSelect={selectNode}
            />
          ))}
        </div>
      </div>

      <div className="border-t px-4 py-3" aria-live="polite">
        {selected ? (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="outline" className="font-normal">
                {NODE_PRESENTATION[selected.kind].label}
              </Badge>
              <h3 className="text-sm font-semibold">{selected.title}</h3>
              <span className="ml-auto text-[11px] text-muted-foreground">
                {selected.id === WORKFLOW_TRIGGER_NODE_ID
                  ? 'Fixed trigger'
                  : `Step ${selected.stepNumber} of ${stepCount}`}
              </span>
            </div>
            {selected.kind === 'write' ? (
              <div className="rounded-lg border border-warning/30 bg-warning/5 px-3 py-2">
                <p className="text-[10px] font-semibold tracking-wide text-warning uppercase">
                  Approved write arguments
                </p>
                <p className="mt-1 font-mono text-xs leading-5">{selected.detail}</p>
              </div>
            ) : (
              <p className="max-w-3xl text-sm leading-6 text-muted-foreground">{selected.detail}</p>
            )}
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">
            Select a step to read its full details. Every write step lists its approved arguments
            here.
          </p>
        )}
      </div>

      <details className="group border-t">
        <summary className="flex cursor-pointer list-none items-center gap-2 px-4 py-2.5 text-xs font-medium text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
          <ListTree aria-hidden="true" className="size-3.5" />
          Read the flow as a list
          <ChevronRight
            aria-hidden="true"
            className="ml-auto size-3.5 transition-transform group-open:rotate-90"
          />
        </summary>
        <div className="border-t px-4 py-3">
          <ol className="space-y-3">
            {graph.nodes.map((node) => {
              const outgoing = graph.edges.filter((edge) => edge.from === node.id);
              return (
                <li key={node.id}>
                  <p className="text-sm">
                    <span className="font-medium">{node.title}</span>{' '}
                    <span className="text-[11px] tracking-wide text-muted-foreground uppercase">
                      {NODE_PRESENTATION[node.kind].label}
                    </span>
                  </p>
                  <p className="text-xs leading-5 text-muted-foreground">
                    {node.kind === 'write'
                      ? `Approved write arguments: ${node.detail}`
                      : node.detail}
                  </p>
                  {outgoing.length > 0 ? (
                    <ul className="mt-1 space-y-0.5">
                      {outgoing.map((edge) => (
                        <li key={edge.id} className="text-xs text-muted-foreground">
                          {edge.label} → {graph.nodeById.get(edge.to)?.title ?? edge.to}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </li>
              );
            })}
          </ol>
        </div>
      </details>
    </section>
  );
}
