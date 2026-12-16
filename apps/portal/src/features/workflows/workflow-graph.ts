import type {
  WorkflowPlan,
  WorkflowPlanFlowStep,
  WorkflowStep,
} from '../../../convex/automations/workflowPlan';

/**
 * Pure geometry for the executable workflow canvas.
 *
 * The plan is a forward-only graph: every `next`/`trueNext`/`falseNext` points
 * to a later step. We use that ordering as the topological order, assign each
 * step to the longest-path layer, and draw only the links that exist in the
 * plan. The fixed trigger is a synthetic node whose single edge targets
 * `plan.start`; no other link is inferred.
 */

export const WORKFLOW_TRIGGER_NODE_ID = 'workflow-trigger';

export const WORKFLOW_NODE_WIDTH = 192;
export const WORKFLOW_NODE_HEIGHT = 136;
export const WORKFLOW_COLUMN_GAP = 48;
export const WORKFLOW_ROW_GAP = 64;
export const WORKFLOW_GRAPH_PADDING = 32;

export const WORKFLOW_MIN_SCALE = 0.25;
export const WORKFLOW_MAX_SCALE = 2;
/** Keep the first view legible on narrow screens; the user can pan or Fit out. */
export const WORKFLOW_NARROW_MIN_SCALE = 0.55;

export type WorkflowNodeKind =
  | 'trigger'
  | 'read'
  | 'write'
  | 'judge'
  | 'agent'
  | 'condition'
  | 'stop';

export type WorkflowGraphNode = {
  id: string;
  kind: WorkflowNodeKind;
  title: string;
  detail: string;
  /** Longest-path row. The fixed trigger is row 0. */
  layer: number;
  /** 1-based plan position, or null for the synthetic trigger. */
  stepNumber: number | null;
  x: number;
  y: number;
  width: number;
  height: number;
};

export type WorkflowEdgeKind = 'start' | 'next' | 'true' | 'false';

export type WorkflowGraphEdge = {
  id: string;
  from: string;
  to: string;
  kind: WorkflowEdgeKind;
  label: 'Start' | 'Then' | 'True' | 'False';
  path: string;
  labelX: number;
  labelY: number;
};

export type WorkflowGraph = {
  nodes: WorkflowGraphNode[];
  edges: WorkflowGraphEdge[];
  width: number;
  height: number;
  nodeById: ReadonlyMap<string, WorkflowGraphNode>;
  edgeById: ReadonlyMap<string, WorkflowGraphEdge>;
};

export type WorkflowView = {
  x: number;
  y: number;
  scale: number;
};

function kindFor(step: WorkflowStep): WorkflowNodeKind {
  if (step.type === 'mcp') return step.mode;
  return step.type;
}

function nextIds(step: WorkflowStep): string[] {
  if (step.type === 'condition') return [step.trueNext, step.falseNext];
  if (step.type === 'stop') return [];
  return [step.next];
}

function cubicPoint(
  start: { x: number; y: number },
  first: { x: number; y: number },
  second: { x: number; y: number },
  end: { x: number; y: number },
  t: number,
): { x: number; y: number } {
  const inverse = 1 - t;
  const a = inverse * inverse * inverse;
  const b = 3 * inverse * inverse * t;
  const c = 3 * inverse * t * t;
  const d = t * t * t;
  return {
    x: a * start.x + b * first.x + c * second.x + d * end.x,
    y: a * start.y + b * first.y + c * second.y + d * end.y,
  };
}

function edgeLabel(kind: WorkflowEdgeKind): WorkflowGraphEdge['label'] {
  if (kind === 'start') return 'Start';
  if (kind === 'true') return 'True';
  if (kind === 'false') return 'False';
  return 'Then';
}

export function buildWorkflowGraph(
  plan: WorkflowPlan,
  flowSteps: readonly WorkflowPlanFlowStep[],
): WorkflowGraph {
  const flowById = new Map(flowSteps.map((step) => [step.id, step]));
  const stepById = new Map(plan.steps.map((step) => [step.id, step]));

  const layers = new Map<string, number>();
  for (const step of plan.steps) layers.set(step.id, 1);
  layers.set(plan.start, 1);
  for (const step of plan.steps) {
    const layer = layers.get(step.id) ?? 1;
    for (const next of nextIds(step)) {
      if (!stepById.has(next)) continue;
      layers.set(next, Math.max(layers.get(next) ?? 1, layer + 1));
    }
  }

  const trigger: WorkflowGraphNode = {
    id: WORKFLOW_TRIGGER_NODE_ID,
    kind: 'trigger',
    title: 'Session processed',
    detail: 'Fixed trigger · starts when a portal recording finishes processing successfully.',
    layer: 0,
    stepNumber: null,
    x: 0,
    y: 0,
    width: WORKFLOW_NODE_WIDTH,
    height: WORKFLOW_NODE_HEIGHT,
  };

  const nodes: WorkflowGraphNode[] = [trigger];
  const rows = new Map<number, WorkflowGraphNode[]>([[0, [trigger]]]);
  plan.steps.forEach((step, index) => {
    const flow = flowById.get(step.id);
    const layer = layers.get(step.id) ?? 1;
    const node: WorkflowGraphNode = {
      id: step.id,
      kind: kindFor(step),
      title: flow?.title ?? step.id,
      detail: flow?.detail ?? '',
      layer,
      stepNumber: index + 1,
      x: 0,
      y: 0,
      width: WORKFLOW_NODE_WIDTH,
      height: WORKFLOW_NODE_HEIGHT,
    };
    nodes.push(node);
    const row = rows.get(layer);
    if (row) row.push(node);
    else rows.set(layer, [node]);
  });

  const layerNumbers = [...rows.keys()].sort((left, right) => left - right);
  const columnSizes = layerNumbers.map((layer) => rows.get(layer)?.length ?? 0);
  const tallestColumn = Math.max(1, ...columnSizes);
  const contentHeight =
    tallestColumn * WORKFLOW_NODE_HEIGHT + Math.max(0, tallestColumn - 1) * WORKFLOW_ROW_GAP;
  const lastLayer = layerNumbers[layerNumbers.length - 1] ?? 0;

  for (const layer of layerNumbers) {
    const column = rows.get(layer) ?? [];
    column.sort((left, right) => (left.stepNumber ?? -1) - (right.stepNumber ?? -1));
    const columnHeight =
      column.length * WORKFLOW_NODE_HEIGHT + Math.max(0, column.length - 1) * WORKFLOW_ROW_GAP;
    const startY = WORKFLOW_GRAPH_PADDING + (contentHeight - columnHeight) / 2;
    column.forEach((node, index) => {
      node.x = WORKFLOW_GRAPH_PADDING + layer * (WORKFLOW_NODE_WIDTH + WORKFLOW_COLUMN_GAP);
      node.y = startY + index * (WORKFLOW_NODE_HEIGHT + WORKFLOW_ROW_GAP);
    });
  }

  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  const edges: WorkflowGraphEdge[] = [];

  function addEdge(from: string, to: string, kind: WorkflowEdgeKind): void {
    const source = nodeById.get(from);
    const target = nodeById.get(to);
    if (!source || !target) return;

    const start = { x: source.x + source.width, y: source.y + source.height / 2 };
    const end = { x: target.x, y: target.y + target.height / 2 };
    const span = Math.max(36, Math.abs(end.x - start.x) * 0.45);
    const direction =
      target.y === source.y
        ? kind === 'true'
          ? 1
          : kind === 'false'
            ? -1
            : 0
        : Math.sign(target.y - source.y);
    const bend = kind === 'true' || kind === 'false' ? direction * 14 : 0;
    const first = { x: start.x + span, y: start.y + bend };
    const second = { x: end.x - span, y: end.y + bend };
    const labelPoint = cubicPoint(start, first, second, end, 0.45);

    edges.push({
      id: `${from}->${to}:${kind}`,
      from,
      to,
      kind,
      label: edgeLabel(kind),
      path: `M ${start.x} ${start.y} C ${first.x} ${first.y}, ${second.x} ${second.y}, ${end.x} ${end.y}`,
      labelX: labelPoint.x,
      labelY: labelPoint.y,
    });
  }

  addEdge(WORKFLOW_TRIGGER_NODE_ID, plan.start, 'start');
  for (const step of plan.steps) {
    if (step.type === 'condition') {
      addEdge(step.id, step.trueNext, 'true');
      addEdge(step.id, step.falseNext, 'false');
    } else if (step.type === 'mcp' || step.type === 'judge' || step.type === 'agent') {
      addEdge(step.id, step.next, 'next');
    }
  }

  return {
    nodes,
    edges,
    width:
      WORKFLOW_GRAPH_PADDING * 2 +
      (lastLayer + 1) * WORKFLOW_NODE_WIDTH +
      lastLayer * WORKFLOW_COLUMN_GAP,
    height: WORKFLOW_GRAPH_PADDING * 2 + contentHeight,
    nodeById,
    edgeById: new Map(edges.map((edge) => [edge.id, edge])),
  };
}

export function clampWorkflowScale(scale: number): number {
  if (!Number.isFinite(scale)) return 1;
  return Math.min(WORKFLOW_MAX_SCALE, Math.max(WORKFLOW_MIN_SCALE, scale));
}

export function workflowWorldPoint(
  view: WorkflowView,
  point: { x: number; y: number },
): { x: number; y: number } {
  return {
    x: (point.x - view.x) / view.scale,
    y: (point.y - view.y) / view.scale,
  };
}

/** Zoom about a viewport-local point, keeping that world point fixed. */
export function zoomWorkflowViewAt(
  view: WorkflowView,
  nextScale: number,
  point: { x: number; y: number },
): WorkflowView {
  const scale = clampWorkflowScale(nextScale);
  const world = workflowWorldPoint(view, point);
  return {
    scale,
    x: point.x - world.x * scale,
    y: point.y - world.y * scale,
  };
}

export function panWorkflowView(view: WorkflowView, dx: number, dy: number): WorkflowView {
  return { ...view, x: view.x + dx, y: view.y + dy };
}

export function fitWorkflowView(args: {
  graphWidth: number;
  graphHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  padding?: number;
  maxScale?: number;
  minScale?: number;
}): WorkflowView {
  const {
    graphWidth,
    graphHeight,
    viewportWidth,
    viewportHeight,
    padding = 32,
    maxScale = 1.1,
    minScale = WORKFLOW_MIN_SCALE,
  } = args;
  if (graphWidth <= 0 || graphHeight <= 0 || viewportWidth <= 0 || viewportHeight <= 0) {
    return { x: 0, y: 0, scale: 1 };
  }
  const usableWidth = Math.max(1, viewportWidth - padding * 2);
  const usableHeight = Math.max(1, viewportHeight - padding * 2);
  const fitted = clampWorkflowScale(
    Math.min(usableWidth / graphWidth, usableHeight / graphHeight, maxScale),
  );
  const minimum = clampWorkflowScale(minScale);
  if (fitted < minimum) {
    const scaledWidth = graphWidth * minimum;
    const scaledHeight = graphHeight * minimum;
    return {
      scale: minimum,
      x: scaledWidth > usableWidth ? padding : (viewportWidth - scaledWidth) / 2,
      y: scaledHeight > usableHeight ? padding : (viewportHeight - scaledHeight) / 2,
    };
  }
  return {
    scale: fitted,
    x: (viewportWidth - graphWidth * fitted) / 2,
    y: (viewportHeight - graphHeight * fitted) / 2,
  };
}

/** Reset to 100% with the graph centred in the viewport. */
export function resetWorkflowView(args: {
  graphWidth: number;
  graphHeight: number;
  viewportWidth: number;
  viewportHeight: number;
}): WorkflowView {
  const { graphWidth, graphHeight, viewportWidth, viewportHeight } = args;
  return {
    scale: 1,
    x: (viewportWidth - graphWidth) / 2,
    y: (viewportHeight - graphHeight) / 2,
  };
}
