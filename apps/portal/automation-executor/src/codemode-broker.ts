/**
 * CodeMode broker bridge.
 *
 * Read actions name only a logical tool (`issues.search`). This bridge resolves
 * that name against the grant held in host-side props, requires `readOnly`, and
 * only then forwards the Convex-discovered alias (`mcp_0_search_issues`) to the
 * existing operator broker.
 *
 * The reviewed write action has a different contract: the script may call only
 * `issues.create`, and this bridge ignores its arguments. It derives the
 * canonical destination/title/body from the signed destination and recording
 * text in host-side props, then forwards that fixed payload through the grant's
 * alias. A script cannot change the destination, title, body, alias, or tool.
 *
 * There is deliberately no `model` method: neither action can make a provider
 * request even if a script tries. A transport failure is uncertain. A rejected
 * or unknown tool is a clean failure because the host rejected it before the
 * broker saw a write.
 */

import { REVIEWED_ISSUE_ACTION, reviewedIssueArgs } from '../../convex/lib/reviewedActionPlan';
import { isPlainRecord } from './protocol';
import { toolFromBroker } from './broker';
import type { CodeModeBrokerProps, ExecutorEnv, ToolResult } from './types';

export async function codeModeToolFromBroker(
  env: Pick<ExecutorEnv, 'HIGHLITE_AUTOMATION_EXECUTOR_KEY' | 'HIGHLITE_AUTOMATION_BROKER_URL'>,
  props: CodeModeBrokerProps,
  name: unknown,
  args: unknown,
): Promise<ToolResult> {
  if (typeof name !== 'string' || !isPlainRecord(args)) {
    return { ok: false, uncertain: false };
  }

  if (props.write) {
    if (name !== REVIEWED_ISSUE_ACTION.tool) return { ok: false, uncertain: false };
    const tool = props.grant.tools.find((entry) => entry.name === name);
    if (!tool || tool.readOnly !== false) return { ok: false, uncertain: false };

    // Replace every script-supplied argument with the signed canonical plan.
    const canonical = reviewedIssueArgs(props.write.destination, props.write.input);
    if (canonical === null) return { ok: false, uncertain: false };
    return toolFromBroker(env, props, tool.alias, canonical);
  }

  const tool = props.grant.tools.find((entry) => entry.name === name);
  if (!tool || tool.readOnly !== true) return { ok: false, uncertain: false };
  return toolFromBroker(env, props, tool.alias, args);
}
