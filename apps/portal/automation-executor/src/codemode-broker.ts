/**
 * Generic plan broker bridge.
 *
 * The sandbox names only a logical step tool (`step.s0`). This bridge resolves
 * that name against the signed grant held in host-side props, then forwards the
 * Convex-discovered MCP alias. The Convex broker independently revalidates the
 * plan step, argument key/type shape, live connection, and write budget.
 *
 * There is no model path here; the plan broker's `judge` method is the only
 * model capability and it carries no tools.
 */

import { workflowPlanToolName } from '../../convex/automations/workflowPlan';
import { isPlainRecord } from './protocol';
import { toolFromBroker } from './broker';
import type { CodeModeBrokerProps, ExecutorEnv, ToolResult } from './types';

export async function codeModeToolFromBroker(
  env: Pick<ExecutorEnv, 'HIGHLITE_AUTOMATION_EXECUTOR_KEY' | 'HIGHLITE_AUTOMATION_BROKER_URL'>,
  props: CodeModeBrokerProps,
  name: unknown,
  args: unknown,
): Promise<ToolResult> {
  if (typeof name !== 'string' || !isPlainRecord(args) || !props.plan) {
    return { ok: false, uncertain: false };
  }
  const stepId = name.startsWith('step.') ? name.slice('step.'.length) : '';
  const step = props.plan.steps.find((entry) => entry.id === stepId);
  if (!step || step.type !== 'mcp') return { ok: false, uncertain: false };
  if (workflowPlanToolName(step.id) !== name) return { ok: false, uncertain: false };
  const tool = props.grant.tools.find((entry) => entry.name === name);
  if (!tool) return { ok: false, uncertain: false };
  if (step.mode === 'read' ? tool.readOnly !== true : tool.readOnly !== false) {
    return { ok: false, uncertain: false };
  }
  // The Convex broker sees the logical step name and resolves the live MCP
  // alias itself; the alias never crosses back into the sandbox.
  return toolFromBroker(env, props, name, args);
}
