import { describe, expect, it } from 'vitest';

import { buildWorkflowPlan, workflowPlanFlow } from '../../../convex/automations/workflowPlan';
import {
  buildWorkflowGraph,
  clampWorkflowScale,
  fitWorkflowView,
  panWorkflowView,
  resetWorkflowView,
  WORKFLOW_MAX_SCALE,
  WORKFLOW_MIN_SCALE,
  WORKFLOW_NARROW_MIN_SCALE,
  WORKFLOW_TRIGGER_NODE_ID,
  workflowWorldPoint,
  zoomWorkflowViewAt,
} from './workflow-graph';

const planResult = buildWorkflowPlan({
  instruction: 'Continue only for a reproducible problem.',
  modelConnectionId: 'model-1',
  read: {
    connectionId: 'read-1',
    toolName: 'search_records',
    arguments: [{ name: 'query', source: { kind: 'input' } }],
  },
  write: {
    connectionId: 'write-1',
    toolName: 'create_record',
    arguments: [
      { name: 'title', source: { kind: 'input' } },
      { name: 'summary', source: { kind: 'result_text', stepId: 's0' } },
    ],
  },
});
if (!planResult.ok) throw new Error(planResult.message);
const plan = planResult.value;
const flow = workflowPlanFlow(
  plan,
  new Map([
    ['model-1', 'Review model'],
    ['read-1', 'Search'],
    ['write-1', 'Tracker'],
  ]),
);

describe('workflow graph layout', () => {
  it('derives only the edges that exist in the plan', () => {
    const graph = buildWorkflowGraph(plan, flow);

    expect(graph.edges.map((edge) => `${edge.from}->${edge.to}:${edge.kind}`)).toEqual([
      `${WORKFLOW_TRIGGER_NODE_ID}->s0:start`,
      's0->s1:next',
      's1->s2:next',
      's2->s3:true',
      's2->s5:false',
      's3->s4:next',
    ]);
  });

  it('shows the processed trigger before the plan start', () => {
    const graph = buildWorkflowGraph(plan, flow);
    const trigger = graph.nodeById.get(WORKFLOW_TRIGGER_NODE_ID);

    expect(trigger?.kind).toBe('trigger');
    expect(trigger?.title).toBe('Session processed');
    expect(trigger?.stepNumber).toBeNull();
    expect(trigger?.layer).toBe(0);
    expect(graph.nodeById.get('s0')?.layer).toBe(1);
    expect(graph.edges[0]).toMatchObject({
      from: WORKFLOW_TRIGGER_NODE_ID,
      to: 's0',
      kind: 'start',
      label: 'Start',
    });
  });

  it('separates the true and false branches on the same layer', () => {
    const graph = buildWorkflowGraph(plan, flow);
    const condition = graph.nodeById.get('s2');
    const write = graph.nodeById.get('s3');
    const skip = graph.nodeById.get('s5');
    const trueEdge = graph.edgeById.get('s2->s3:true');
    const falseEdge = graph.edgeById.get('s2->s5:false');

    expect(condition?.kind).toBe('condition');
    expect(write?.layer).toBe(4);
    expect(skip?.layer).toBe(4);
    expect(write?.x).toBe(skip?.x);
    expect(write?.y).not.toBe(skip?.y);
    expect(trueEdge).toMatchObject({ to: 's3', label: 'True' });
    expect(falseEdge).toMatchObject({ to: 's5', label: 'False' });
    expect(trueEdge?.labelY).not.toBe(falseEdge?.labelY);
  });

  it('keeps the exact projection text for every step', () => {
    const graph = buildWorkflowGraph(plan, flow);

    for (const step of flow) {
      const node = graph.nodeById.get(step.id);
      expect(node?.title).toBe(step.title);
      expect(node?.detail).toBe(step.detail);
    }
  });

  it('does not invent an edge out of a stop step', () => {
    const graph = buildWorkflowGraph(plan, flow);

    expect(graph.edges.some((edge) => edge.from === 's4')).toBe(false);
    expect(graph.edges.some((edge) => edge.from === 's5')).toBe(false);
  });

  it('lays out the same graph deterministically', () => {
    const first = buildWorkflowGraph(plan, flow);
    const second = buildWorkflowGraph(plan, flow);

    expect(second.nodes).toEqual(first.nodes);
    expect(second.edges).toEqual(first.edges);
    expect(second.width).toBe(first.width);
    expect(second.height).toBe(first.height);
  });

  it('places every node inside the reported bounds', () => {
    const graph = buildWorkflowGraph(plan, flow);

    for (const node of graph.nodes) {
      expect(node.x).toBeGreaterThanOrEqual(0);
      expect(node.y).toBeGreaterThanOrEqual(0);
      expect(node.x + node.width).toBeLessThanOrEqual(graph.width);
      expect(node.y + node.height).toBeLessThanOrEqual(graph.height);
    }
  });
});

describe('workflow canvas view', () => {
  it('keeps the world point under the cursor fixed while zooming', () => {
    const view = { x: 24, y: -18, scale: 0.8 };
    const point = { x: 180, y: 120 };
    const before = workflowWorldPoint(view, point);
    const next = zoomWorkflowViewAt(view, 1.6, point);
    const after = workflowWorldPoint(next, point);

    expect(after.x).toBeCloseTo(before.x, 8);
    expect(after.y).toBeCloseTo(before.y, 8);
    expect(next.scale).toBe(1.6);
  });

  it('clamps zoom to the supported range', () => {
    expect(clampWorkflowScale(0.01)).toBe(WORKFLOW_MIN_SCALE);
    expect(clampWorkflowScale(10)).toBe(WORKFLOW_MAX_SCALE);
    expect(clampWorkflowScale(Number.NaN)).toBe(1);
  });

  it('fits the whole graph inside the viewport with padding', () => {
    const graph = { width: 900, height: 620 };
    const viewport = { width: 720, height: 480 };
    const view = fitWorkflowView({
      graphWidth: graph.width,
      graphHeight: graph.height,
      viewportWidth: viewport.width,
      viewportHeight: viewport.height,
      padding: 32,
    });

    expect(view.scale).toBeLessThan(1);
    expect(view.x).toBeGreaterThanOrEqual(0);
    expect(view.y).toBeGreaterThanOrEqual(0);
    expect(view.x + graph.width * view.scale).toBeLessThanOrEqual(viewport.width + 0.0001);
    expect(view.y + graph.height * view.scale).toBeLessThanOrEqual(viewport.height + 0.0001);
  });

  it('centres a reset view at 100%', () => {
    const view = resetWorkflowView({
      graphWidth: 400,
      graphHeight: 200,
      viewportWidth: 800,
      viewportHeight: 600,
    });

    expect(view).toEqual({ x: 200, y: 200, scale: 1 });
  });

  it('starts at a legible scale on a narrow viewport', () => {
    const view = fitWorkflowView({
      graphWidth: 1500,
      graphHeight: 400,
      viewportWidth: 330,
      viewportHeight: 440,
      padding: 32,
      minScale: WORKFLOW_NARROW_MIN_SCALE,
    });

    expect(view.scale).toBe(WORKFLOW_NARROW_MIN_SCALE);
    expect(view.x).toBe(32);
    expect(view.y).toBeGreaterThan(0);
  });

  it('pans without changing zoom', () => {
    const view = { x: 10, y: 20, scale: 0.75 };
    expect(panWorkflowView(view, -4, 8)).toEqual({ x: 6, y: 28, scale: 0.75 });
  });
});
